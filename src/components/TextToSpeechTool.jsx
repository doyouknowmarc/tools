import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Info, Loader2, Play, ShieldCheck, Square } from 'lucide-react';
import {
  CHOTU_MODEL,
  CHOTU_VOICES,
  DEFAULT_VOICE_ID,
  MAX_TEXT_LENGTH,
  concatFloat32,
  encodeWav,
} from '../utils/chotuTts';

const SAMPLE_TEXT =
  'Hi there! This voice is generated right here in your browser by a tiny neural model of about one megabyte. Nothing you type is sent to a server.';

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5];

const voiceGroups = [
  { label: 'American English', voices: CHOTU_VOICES.filter((voice) => voice.accent === 'American') },
  { label: 'British English', voices: CHOTU_VOICES.filter((voice) => voice.accent === 'British') },
];

const formatSeconds = (value) => `${value.toFixed(value < 10 ? 1 : 0)} s`;

function TextToSpeechTool() {
  const [text, setText] = useState(SAMPLE_TEXT);
  const [voice, setVoice] = useState(DEFAULT_VOICE_ID);
  const [phase, setPhase] = useState('idle'); // idle | loading | ready | generating | error
  const [loadInfo, setLoadInfo] = useState({ progress: 0, text: '' });
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [workerSupported] = useState(() => typeof Worker !== 'undefined');

  const workerRef = useRef(null);
  const audioContextRef = useRef(null);
  const nextStartRef = useRef(0);
  const sourcesRef = useRef(new Set());
  const chunksRef = useRef([]);
  const activeIdRef = useRef(null);
  const audioElementRef = useRef(null);
  const resultUrlRef = useRef(null);

  const stopPlayback = useCallback(() => {
    for (const source of sourcesRef.current) {
      try {
        source.stop();
      } catch {
        // already stopped
      }
    }
    sourcesRef.current.clear();
    nextStartRef.current = 0;
  }, []);

  const scheduleChunk = useCallback((samples) => {
    const context = audioContextRef.current;
    if (!context || samples.length === 0) return;

    const buffer = context.createBuffer(1, samples.length, CHOTU_MODEL.sampleRate);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);

    const startAt = Math.max(context.currentTime + 0.04, nextStartRef.current);
    source.start(startAt);
    nextStartRef.current = startAt + buffer.duration;
    sourcesRef.current.add(source);
    source.onended = () => sourcesRef.current.delete(source);
  }, []);

  const replaceResult = useCallback((next) => {
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current);
    }
    resultUrlRef.current = next?.url || null;
    setResult(next);
  }, []);

  useEffect(() => {
    if (!workerSupported) return undefined;

    const worker = new Worker(new URL('../workers/chotuTts.worker.js', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    worker.onmessage = (event) => {
      const message = event.data;

      switch (message.status) {
        case 'loading':
          setPhase((current) => (current === 'generating' ? current : 'loading'));
          setLoadInfo({ progress: message.progress, text: message.text });
          break;
        case 'ready':
          setPhase((current) => (current === 'generating' ? current : 'ready'));
          break;
        case 'generating':
          if (message.id !== activeIdRef.current) {
            activeIdRef.current = message.id;
          }
          setPhase('generating');
          setProgress({ done: 0, total: message.total });
          break;
        case 'chunk':
          if (message.id !== activeIdRef.current) break;
          chunksRef.current.push(message.audio);
          scheduleChunk(message.audio);
          break;
        case 'progress':
          if (message.id !== activeIdRef.current) break;
          setProgress({ done: message.done, total: message.total });
          break;
        case 'complete': {
          if (message.id !== activeIdRef.current) break;
          const samples = concatFloat32(chunksRef.current);
          const blob = encodeWav(samples, CHOTU_MODEL.sampleRate);
          replaceResult({
            url: URL.createObjectURL(blob),
            durationSec: message.durationSec,
            elapsedMs: message.elapsedMs,
            firstAudioMs: message.firstAudioMs,
          });
          setPhase('ready');
          break;
        }
        case 'error':
          setError(message.error || 'Something went wrong.');
          setPhase('error');
          stopPlayback();
          break;
        default:
          break;
      }
    };

    worker.onerror = (event) => {
      setError(event.message || 'The speech engine could not start in this browser.');
      setPhase('error');
    };

    worker.postMessage({ type: 'load' });

    return () => {
      worker.terminate();
      workerRef.current = null;
      stopPlayback();
      audioContextRef.current?.close?.();
      audioContextRef.current = null;
      if (resultUrlRef.current) {
        URL.revokeObjectURL(resultUrlRef.current);
        resultUrlRef.current = null;
      }
    };
  }, [workerSupported, replaceResult, scheduleChunk, stopPlayback]);

  useEffect(() => {
    if (audioElementRef.current) {
      audioElementRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, result]);

  const speak = useCallback(() => {
    const worker = workerRef.current;
    const trimmed = text.trim();
    if (!worker || !trimmed) return;

    // The AudioContext has to be created or resumed inside the click.
    if (!audioContextRef.current) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      audioContextRef.current = AudioContextClass ? new AudioContextClass() : null;
    }
    audioContextRef.current?.resume?.();

    audioElementRef.current?.pause();
    stopPlayback();
    chunksRef.current = [];
    activeIdRef.current = null;
    setError('');
    replaceResult(null);
    setProgress({ done: 0, total: 0 });
    setPhase('generating');
    worker.postMessage({ type: 'generate', text: trimmed, voice });
  }, [text, voice, replaceResult, stopPlayback]);

  const stop = useCallback(() => {
    workerRef.current?.postMessage({ type: 'stop' });
    activeIdRef.current = -1;
    stopPlayback();
    setPhase('ready');
  }, [stopPlayback]);

  const handleKeyDown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (phase !== 'generating') speak();
    }
  };

  const isGenerating = phase === 'generating';
  const isLoading = phase === 'loading';
  const textTooLong = text.length > MAX_TEXT_LENGTH;
  const canSpeak = workerSupported && text.trim().length > 0 && !textTooLong && !isGenerating;

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
        <ShieldCheck className="mt-0.5 h-5 w-5 flex-shrink-0 text-gray-900" aria-hidden="true" />
        <p>
          <span className="font-medium text-gray-900">Runs entirely in your browser.</span> Your text
          never leaves this device. The {CHOTU_MODEL.sizeLabel} voice model is downloaded once and then
          cached. Works best with English text.
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between">
          <label htmlFor="tts-text" className="text-sm font-medium text-gray-900">
            Text to speak
          </label>
          <span className={textTooLong ? 'text-xs font-medium text-red-600' : 'text-xs text-gray-500'}>
            {text.length.toLocaleString()} / {MAX_TEXT_LENGTH.toLocaleString()}
          </span>
        </div>
        <textarea
          id="tts-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={7}
          placeholder="Type or paste English text…"
          className="w-full resize-y rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm leading-relaxed text-gray-900 placeholder-gray-400 focus:border-gray-900 focus:outline-none focus:ring-1 focus:ring-gray-900"
        />
      </div>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
        <div className="flex-1 space-y-2">
          <label htmlFor="tts-voice" className="text-sm font-medium text-gray-900">
            Voice
          </label>
          <select
            id="tts-voice"
            value={voice}
            onChange={(event) => setVoice(event.target.value)}
            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-gray-900 focus:outline-none focus:ring-1 focus:ring-gray-900"
          >
            {voiceGroups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.voices.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label} ({option.gender})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>

        {isGenerating ? (
          <button
            type="button"
            onClick={stop}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-5 py-2 text-sm font-medium text-gray-900 shadow-sm hover:bg-gray-100"
          >
            <Square className="h-4 w-4" aria-hidden="true" />
            Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={speak}
            disabled={!canSpeak}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-gray-900 px-5 py-2 text-sm font-medium text-white shadow-sm hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            Speak
          </button>
        )}
      </div>

      <div role="status" aria-live="polite" className="min-h-[1.5rem] text-sm text-gray-600">
        {!workerSupported && 'This browser does not support Web Workers, which the speech engine needs.'}
        {isLoading && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>{loadInfo.text || 'Loading the voice model…'}</span>
            </div>
            {typeof loadInfo.progress === 'number' && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-200">
                <div
                  className="h-full rounded-full bg-gray-900 transition-all"
                  style={{ width: `${Math.max(4, loadInfo.progress)}%` }}
                />
              </div>
            )}
          </div>
        )}
        {isGenerating && (
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {progress.total > 0
              ? `Speaking… sentence ${Math.min(progress.done + 1, progress.total)} of ${progress.total}`
              : 'Getting ready…'}
          </span>
        )}
        {phase === 'ready' && !result && 'Model ready. Press Speak or ⌘/Ctrl + Enter.'}
        {phase === 'ready' && result && (
          <span>
            {formatSeconds(result.durationSec)} of audio in {formatSeconds(result.elapsedMs / 1000)} · first
            sound after {Math.round(result.firstAudioMs)} ms ·{' '}
            {(result.durationSec / Math.max(result.elapsedMs / 1000, 0.001)).toFixed(1)}× real time
          </span>
        )}
      </div>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
      )}

      {result && (
        <div className="space-y-3 rounded-lg border border-gray-200 p-4">
          <audio ref={audioElementRef} controls src={result.url} className="w-full" />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-gray-700">
              <span>Playback speed</span>
              <div className="inline-flex overflow-hidden rounded-lg border border-gray-300">
                {PLAYBACK_RATES.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    aria-pressed={playbackRate === rate}
                    onClick={() => setPlaybackRate(rate)}
                    className={
                      playbackRate === rate
                        ? 'bg-gray-900 px-3 py-1 text-xs font-medium text-white'
                        : 'bg-white px-3 py-1 text-xs text-gray-700 hover:bg-gray-100'
                    }
                  >
                    {rate}×
                  </button>
                ))}
              </div>
            </div>
            <a
              href={result.url}
              download="text-to-speech.wav"
              className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 shadow-sm hover:bg-gray-100"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Download WAV
            </a>
          </div>
        </div>
      )}

      <details className="rounded-lg border border-gray-200 px-4 py-3 text-sm text-gray-600">
        <summary className="flex cursor-pointer items-center gap-2 font-medium text-gray-900">
          <Info className="h-4 w-4" aria-hidden="true" />
          How it works
        </summary>
        <div className="mt-3 space-y-2">
          <p>
            Your text is turned into phonemes with eSpeak NG and spoken by{' '}
            <a
              href="https://huggingface.co/KingNish/Chotu-TTS-v0.3"
              className="underline hover:text-gray-900"
              target="_blank"
              rel="noreferrer"
            >
              Chotu TTS v0.3
            </a>{' '}
            by KingNish (Apache-2.0), a neural model of under one megabyte. Both run as WebAssembly in a
            background thread of this tab, and the audio streams out while the rest is still being
            generated.
          </p>
          <p>
            The model, its vocabulary and the voices come from Hugging Face, and the runtime from jsDelivr.
            After the first visit they load from your browser cache. It is small and fast, not perfect: names,
            unusual words and other languages can sound off.
          </p>
        </div>
      </details>
    </div>
  );
}

export default TextToSpeechTool;
