// Runs Chotu TTS v0.3 entirely in this browser tab: eSpeak NG (WASM) for phonemes,
// ONNX Runtime Web (WASM SIMD) for the ~1 MB neural model. Text never leaves the device;
// only the model, its vocabulary and the voice files are downloaded once and then cached.
// Must come before 'phonemizer': fixes a silent hang in Safari before 26 (iOS 18).
import './streamAsyncIterator';
import * as ort from 'onnxruntime-web-chotu/wasm';
import { phonemize } from 'phonemizer';
import {
  CHOTU_MODEL,
  concatFloat32,
  createSilence,
  phonemesToIds,
  splitIntoSentences,
  textToPhonemes,
  timeStretch,
} from '../utils/chotuTts';

const ORT_VERSION = '1.30.0';
const SENTENCE_GAP_SECONDS = 0.12;
const ENGINE_TIMEOUT_MS = 30000;

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
ort.env.wasm.proxy = false;

let session = null;
let sessionPromise = null;
let vocab = null;
const voiceCache = new Map();
let generationId = 0;
// ONNX sessions must not run concurrently.
let runQueue = Promise.resolve();

const post = (message, transfer) => self.postMessage(message, transfer || []);

function queueRun(feeds) {
  const next = runQueue.then(() => session.run(feeds));
  runQueue = next.catch(() => {});
  return next;
}

async function openCache() {
  try {
    return await caches.open(CHOTU_MODEL.cacheName);
  } catch {
    return null;
  }
}

async function fetchWithCache(url, { onProgress, label } = {}) {
  const cache = await openCache();
  if (cache) {
    const cached = await cache.match(url);
    if (cached) {
      onProgress?.(100, `${label} loaded from browser cache`);
      return cached.arrayBuffer();
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not download ${label} (${response.status} ${response.statusText}).`);
  }

  const total = Number(response.headers.get('content-length')) || 0;
  const reader = response.body.getReader();
  const parts = [];
  let received = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.length;
    if (onProgress) {
      const percent = total ? Math.round((received / total) * 100) : null;
      const megabytes = (received / 1048576).toFixed(2);
      onProgress(percent, `Downloading ${label}: ${megabytes} MB`);
    }
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }

  if (cache) {
    try {
      await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
    } catch {
      // Storage may be full or unavailable (private mode); the tool still works without it.
    }
  }

  return bytes.buffer;
}

async function loadVocab() {
  if (vocab) return vocab;
  const buffer = await fetchWithCache(CHOTU_MODEL.vocabUrl, { label: 'vocabulary' });
  const json = JSON.parse(new TextDecoder().decode(buffer));
  vocab = json.vocab || json;
  return vocab;
}

async function loadVoice(voiceId) {
  if (voiceCache.has(voiceId)) return voiceCache.get(voiceId);
  const buffer = await fetchWithCache(`${CHOTU_MODEL.voiceBaseUrl}/${voiceId}.bin`, {
    label: `voice ${voiceId}`,
  });
  const vector = new Float32Array(buffer);
  if (vector.length !== CHOTU_MODEL.voiceDim) {
    throw new Error(`Voice "${voiceId}" has an unexpected size.`);
  }
  voiceCache.set(voiceId, vector);
  return vector;
}

function product(shape) {
  return shape.reduce((total, value) => total * value, 1);
}

function createInitialState() {
  const { encKvShape, decKvShape, stemBufShape, convBufShape, olaTailLen } = CHOTU_MODEL;
  return {
    enc_kv: new ort.Tensor('float32', new Float32Array(product(encKvShape)), encKvShape),
    dec_kv: new ort.Tensor('float32', new Float32Array(product(decKvShape)), decKvShape),
    enc_pos: new ort.Tensor('int64', new BigInt64Array([0n]), [1]),
    dec_pos: new ort.Tensor('int64', new BigInt64Array([0n]), [1]),
    stem_buf: new ort.Tensor('float32', new Float32Array(product(stemBufShape)), stemBufShape),
    conv_buf: new ort.Tensor('float32', new Float32Array(product(convBufShape)), convBufShape),
    phase_state: new ort.Tensor('float32', new Float32Array(1), [1]),
    ola_tail: new ort.Tensor('float32', new Float32Array(olaTailLen), [1, olaTailLen]),
    noise_pos: new ort.Tensor('int64', new BigInt64Array([0n]), [1]),
  };
}

function disposeAll(tensors) {
  if (!tensors) return;
  for (const tensor of Object.values(tensors)) {
    try {
      tensor?.dispose?.();
    } catch {
      // ignore
    }
  }
}

async function ensureSession() {
  if (session) return session;
  if (sessionPromise) return sessionPromise;

  sessionPromise = (async () => {
    post({ status: 'loading', progress: 0, text: 'Preparing the model…' });

    // eSpeak NG starts in parallel with the download; it needs no network.
    const engineReady = withTimeout(
      phonemize('hi', 'en-us'),
      ENGINE_TIMEOUT_MS,
      'The speech engine (eSpeak NG) did not start in this browser.'
    );
    engineReady.catch(() => {});

    const [modelBuffer] = await Promise.all([
      fetchWithCache(CHOTU_MODEL.modelUrl, {
        label: `${CHOTU_MODEL.name} (${CHOTU_MODEL.sizeLabel})`,
        onProgress: (progress, text) => post({ status: 'loading', progress, text }),
      }),
      loadVocab(),
    ]);

    post({ status: 'loading', progress: 92, text: 'Starting the speech engine…' });
    await engineReady;

    post({ status: 'loading', progress: 95, text: 'Compiling the model for WebAssembly…' });
    session = await ort.InferenceSession.create(new Uint8Array(modelBuffer), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
      enableCpuMemArena: false,
      enableMemPattern: false,
    });

    // One tiny warm-up pass so the first real request starts instantly.
    const warmVoice = new ort.Tensor('float32', new Float32Array(CHOTU_MODEL.voiceDim), [1, CHOTU_MODEL.voiceDim]);
    const warmIds = new ort.Tensor('int64', new BigInt64Array([50n, 156n, 25n, 16n, 50n, 156n, 25n, 4n]), [1, 8]);
    const warmCommit = new ort.Tensor('int64', new BigInt64Array([4n]), [1]);
    const state = createInitialState();
    try {
      const output = await queueRun({ phoneme_chunk: warmIds, voice_vec: warmVoice, commit_len: warmCommit, ...state });
      disposeAll(output);
    } catch (error) {
      console.warn('Chotu warm-up skipped:', error);
    } finally {
      disposeAll(state);
      warmVoice.dispose();
      warmIds.dispose();
      warmCommit.dispose();
    }

    post({ status: 'ready' });
    return session;
  })();

  try {
    return await sessionPromise;
  } catch (error) {
    sessionPromise = null;
    session = null;
    throw error;
  }
}

/** Streams one sentence through the model, posting each audio chunk as soon as it exists. */
async function synthesizeSentence(ids, voiceVector, id, onChunk) {
  const tokenCount = ids.length;
  const voiceTensor = new ort.Tensor('float32', voiceVector, [1, CHOTU_MODEL.voiceDim]);
  let state = createInitialState();
  let cursor = 0;
  let step = 0;

  try {
    while (cursor < tokenCount) {
      // Yield so a "stop" message can be handled between steps.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (id !== generationId) return false;

      const commit = Math.min(step === 0 ? 4 : 64, tokenCount - cursor);
      const lookahead = step === 0 ? 4 : 8;
      const end = Math.min(tokenCount, cursor + commit + lookahead);
      const chunkTensor = new ort.Tensor('int64', ids.subarray(cursor, end), [1, end - cursor]);
      const commitTensor = new ort.Tensor('int64', new BigInt64Array([BigInt(commit)]), [1]);
      const previousState = state;
      let output;

      try {
        output = await queueRun({
          phoneme_chunk: chunkTensor,
          voice_vec: voiceTensor,
          commit_len: commitTensor,
          ...previousState,
        });
      } finally {
        chunkTensor.dispose();
        commitTensor.dispose();
      }

      state = {
        enc_kv: output.new_enc_kv,
        dec_kv: output.new_dec_kv,
        enc_pos: output.new_enc_pos,
        dec_pos: output.new_dec_pos,
        stem_buf: output.new_stem_buf,
        conv_buf: output.new_conv_buf,
        phase_state: output.new_phase_state,
        ola_tail: output.new_ola_tail,
        noise_pos: output.new_noise_pos,
      };
      disposeAll(previousState);

      const raw = output.audio_chunk.data;
      const audio = new Float32Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) {
        const sample = raw[index];
        audio[index] = sample < -1 ? -1 : sample > 1 ? 1 : sample;
      }
      output.audio_chunk.dispose();

      if (id !== generationId) return false;
      onChunk(audio);

      cursor += commit;
      step += 1;
    }
  } finally {
    disposeAll(state);
    voiceTensor.dispose();
  }

  return true;
}


/**
 * Generates one audio clip per segment. Clips are posted one by one as they finish,
 * already at the requested speed, so playback and download always match.
 */
async function generate({ segments, voice, speed = 1 }) {
  const id = ++generationId;
  const startedAt = performance.now();

  try {
    await ensureSession();
    const [voiceVector, vocabulary] = await Promise.all([loadVoice(voice), loadVocab()]);
    if (id !== generationId) return;

    post({ status: 'generating', id, total: segments.length });
    let totalSamples = 0;

    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      const segment = segments[segmentIndex];
      const clipStartedAt = performance.now();
      post({ status: 'clip-start', id, clipId: segment.id });

      const sentences = splitIntoSentences(segment.text);
      const parts = [];

      for (let index = 0; index < sentences.length; index += 1) {
        const phonemes = await textToPhonemes(sentences[index], phonemize);
        const ids = phonemesToIds(phonemes, vocabulary);
        if (id !== generationId) return;
        if (ids.length <= 2) continue;

        if (parts.length > 0) parts.push(createSilence(SENTENCE_GAP_SECONDS));
        const finished = await synthesizeSentence(ids, voiceVector, id, (audio) => parts.push(audio));
        if (!finished) return;
      }

      if (parts.length === 0) {
        post({ status: 'clip-error', id, clipId: segment.id, error: 'No speakable English text in this clip.' });
        continue;
      }

      const audio = timeStretch(concatFloat32(parts), speed, CHOTU_MODEL.sampleRate);
      totalSamples += audio.length;
      post(
        {
          status: 'clip',
          id,
          clipId: segment.id,
          audio,
          voice,
          speed,
          elapsedMs: performance.now() - clipStartedAt,
        },
        [audio.buffer]
      );
    }

    if (id !== generationId) return;
    post({
      status: 'complete',
      id,
      durationSec: totalSamples / CHOTU_MODEL.sampleRate,
      elapsedMs: performance.now() - startedAt,
    });
  } catch (error) {
    if (id !== generationId) return;
    post({ status: 'error', id, error: error?.message || String(error) });
  }
}

self.addEventListener('message', (event) => {
  const message = event.data || {};

  if (message.type === 'load') {
    ensureSession().catch((error) => post({ status: 'load-error', error: error?.message || String(error) }));
  } else if (message.type === 'generate') {
    generate(message);
  } else if (message.type === 'stop') {
    generationId += 1;
    post({ status: 'stopped' });
  }
});
