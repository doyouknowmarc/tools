// Text → phoneme ids → WAV helpers for Chotu TTS v0.3 (KingNish/Chotu-TTS-v0.3, Apache-2.0).
// The pipeline mirrors the official in-browser demo (https://huggingface.co/spaces/KingNish/Chotu-TTS):
// normalise English text, phonemise it with eSpeak NG (en-us), map the IPA to Chotu's vocabulary
// and run the streaming ONNX model. Everything here is pure so it can be unit tested.

const MODEL_BASE_URL = 'https://huggingface.co/KingNish/Chotu-TTS-v0.3/resolve/main';

export const CHOTU_MODEL = {
  id: 'chotu_tts_v0_3',
  name: 'Chotu TTS v0.3',
  sizeLabel: '0.97 MB',
  modelUrl: `${MODEL_BASE_URL}/chotu_tts_v0_3_int8_all.onnx`,
  vocabUrl: `${MODEL_BASE_URL}/vocab.json`,
  voiceBaseUrl: `${MODEL_BASE_URL}/voices`,
  cacheName: 'helpful-tools-chotu-tts-v0.3',
  sampleRate: 24000,
  voiceDim: 224,
  encKvShape: [4, 2, 1, 4, 60, 24],
  decKvShape: [4, 2, 1, 4, 122, 40],
  stemBufShape: [1, 88, 3],
  convBufShape: [1, 120, 90],
  olaTailLen: 212,
};

export const CHOTU_VOICES = [
  { id: 'af_heart', label: 'Heart', accent: 'American', gender: 'female' },
  { id: 'af_bella', label: 'Bella', accent: 'American', gender: 'female' },
  { id: 'af_nicole', label: 'Nicole', accent: 'American', gender: 'female' },
  { id: 'am_michael', label: 'Michael', accent: 'American', gender: 'male' },
  { id: 'am_adam', label: 'Adam', accent: 'American', gender: 'male' },
  { id: 'am_fenrir', label: 'Fenrir', accent: 'American', gender: 'male' },
  { id: 'bf_emma', label: 'Emma', accent: 'British', gender: 'female' },
  { id: 'bm_lewis', label: 'Lewis', accent: 'British', gender: 'male' },
];

export const DEFAULT_VOICE_ID = 'af_heart';
export const MAX_TEXT_LENGTH = 5000;

// ---------------------------------------------------------------------------
// Text normalisation (numbers, money, titles, quotes)
// ---------------------------------------------------------------------------

function speakYearOrTime(match) {
  if (match.includes('.')) {
    return match;
  }

  if (match.includes(':')) {
    const [hours, minutes] = match.split(':').map(Number);
    if (minutes === 0) return `${hours} o'clock`;
    if (minutes < 10) return `${hours} oh ${minutes}`;
    return `${hours} ${minutes}`;
  }

  const year = parseInt(match.slice(0, 4), 10);
  if (year < 1100 || year % 1000 < 10) {
    return match;
  }

  const century = match.slice(0, 2);
  const rest = parseInt(match.slice(2, 4), 10);
  const plural = match.endsWith('s') ? 's' : '';

  if (year % 1000 >= 100 && year % 1000 <= 999) {
    if (rest === 0) return `${century} hundred${plural}`;
    if (rest < 10) return `${century} oh ${rest}${plural}`;
  }

  return `${century} ${rest}${plural}`;
}

function speakMoney(match) {
  const unit = match[0] === '$' ? 'dollar' : 'pound';
  const amount = match.slice(1);

  if (Number.isNaN(Number(amount))) {
    return `${amount} ${unit}s`;
  }

  if (!amount.includes('.')) {
    return `${amount} ${unit}${amount === '1' ? '' : 's'}`;
  }

  const [whole, fraction] = amount.split('.');
  const cents = parseInt(fraction.padEnd(2, '0'), 10);
  const centUnit =
    match[0] === '$' ? (cents === 1 ? 'cent' : 'cents') : cents === 1 ? 'penny' : 'pence';

  return `${whole} ${unit}${whole === '1' ? '' : 's'} and ${cents} ${centUnit}`;
}

function speakDecimal(match) {
  const [whole, fraction] = match.split('.');
  return `${whole} point ${fraction.split('').join(' ')}`;
}

export function normalizeText(text) {
  return text
    .replace(/[`']/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\(/g, '«')
    .replace(/\)/g, '»')
    .replace(/、/g, ', ')
    .replace(/。/g, '. ')
    .replace(/！/g, '! ')
    .replace(/，/g, ', ')
    .replace(/：/g, ': ')
    .replace(/；/g, '; ')
    .replace(/？/g, '? ')
    .replace(/\s+/g, ' ')
    .replace(/\bD[Rr]\.(?= [A-Z])/g, 'Doctor')
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, 'Mister')
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, 'Miss')
    .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, 'Mrs')
    .replace(/\betc\.(?! [A-Z])/gi, 'etc')
    .replace(/\b(y)eah?\b/gi, "$1e'a")
    .replace(/\d*\.\d+|\b\d{4}s?\b|(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, speakYearOrTime)
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(
      /[$£]\d+(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b|[$£]\d+\.\d\d?\b/gi,
      speakMoney
    )
    .replace(/\d*\.\d+/g, speakDecimal)
    .replace(/(?<=\d)-(?=\d)/g, ' to ')
    .replace(/(?<=\d)S/g, ' S')
    .replace(/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S")
    .replace(/(?<=X')S\b/g, 's')
    .replace(/(?:[A-Za-z]\.){2,} [a-z]/g, (match) => match.replace(/\./g, '-'))
    .replace(/(?<=[A-Z])\.(?=[A-Z])/gi, '-')
    .trim();
}

// ---------------------------------------------------------------------------
// Phonemisation helpers
// ---------------------------------------------------------------------------

const PUNCTUATION = ';:,.!?—…"“”(){}[]«»';
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const PUNCTUATION_RUN = new RegExp(`(\\s*[${escapeRegExp(PUNCTUATION)}]+\\s*)+`, 'g');

/** Splits text into punctuation runs (kept verbatim) and words (sent to eSpeak). */
export function splitByPunctuation(text) {
  const parts = [];
  let cursor = 0;

  for (const match of text.matchAll(PUNCTUATION_RUN)) {
    const value = match[0];
    if (cursor < match.index) {
      parts.push({ match: false, text: text.slice(cursor, match.index) });
    }
    if (value.length > 0) {
      parts.push({ match: true, text: value });
    }
    cursor = match.index + value.length;
  }

  if (cursor < text.length) {
    parts.push({ match: false, text: text.slice(cursor) });
  }

  return parts;
}

/** Cleans up eSpeak output the same way the reference demo does. */
export function cleanEspeakIpa(ipa) {
  return ipa
    .replace(/kəsekˈoːɹoʊ/g, 'kˈoʊkəɹoʊ')
    .replace(/kəsekˈoːɹəʊ/g, 'kˈəʊkəɹəʊ')
    .replace(/ʝ/g, 'j')
    .replace(/r/g, 'ɹ')
    .replace(/x/g, 'k')
    .replace(/ɬ/g, 'l')
    .replace(/(?<=[a-zɹ])(?=hˈʌndɹəd)/g, ' ')
    .replace(/ z(?=[;:,.!?—…"“” ]|$)/g, 'z')
    .replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di')
    .trim();
}

const IPA_REPLACEMENTS = [
  ['ʔˌn̩', 'ʔn'],
  ['ʔn̩', 'ʔn'],
  ['aɪ', 'I'],
  ['aʊ', 'W'],
  ['dʒ', 'ʤ'],
  ['eɪ', 'A'],
  ['e', 'A'],
  ['tʃ', 'ʧ'],
  ['ɔɪ', 'Y'],
  ['ʲo', 'jo'],
  ['ʲə', 'jə'],
  ['ʲ', ''],
  ['ɚ', 'əɹ'],
  ['r', 'ɹ'],
  ['x', 'k'],
  ['ç', 'k'],
  ['ɬ', 'l'],
  ['̃', ''],
];

/** Maps eSpeak IPA to the compact symbol set Chotu was trained on. */
export function toModelPhonemes(ipa) {
  let value = ipa;
  for (const [from, to] of IPA_REPLACEMENTS) {
    value = value.split(from).join(to);
  }

  value = value
    .replace(/(\S)̩/gu, 'ᵊ$1')
    .replace(/̩/g, '')
    .replace(/əl(?=[\s;:,.!?—…"“”()]|$)/gu, 'ᵊl')
    .replace(/ɐ(?![\s;:,.!?—…"“”()]|$)/gu, 'ə');

  value = value
    .split('oʊ').join('O')
    .split('ɜːɹ').join('ɜɹ')
    .split('ɜː').join('ɜɹ')
    .split('ɪə').join('iə')
    .split('ː').join('')
    .split('o').join('ɔ');

  return value.split('ɾ').join('T').split('ʔ').join('t');
}

/**
 * Full text → model phoneme string.
 * @param {string} text English input text
 * @param {(text: string, language: string) => Promise<string[]>} phonemizeFn eSpeak NG phonemizer
 */
export async function textToPhonemes(text, phonemizeFn) {
  if (!text || !text.trim()) {
    return '';
  }

  const parts = splitByPunctuation(normalizeText(text));
  const spoken = await Promise.all(
    parts.map(async ({ match, text: part }) => {
      if (match) return part;
      const trimmed = part.trim();
      if (!trimmed) return part;
      const lines = await phonemizeFn(trimmed, 'en-us');
      return lines.join(' ');
    })
  );

  return toModelPhonemes(cleanEspeakIpa(spoken.join('')));
}

/** Phoneme string → int64 ids wrapped in <BOS>/<EOS> (both id 0). Unknown symbols are skipped. */
export function phonemesToIds(phonemes, vocab) {
  const ids = [0n];
  for (const symbol of phonemes) {
    if (symbol in vocab) {
      ids.push(BigInt(vocab[symbol]));
    }
  }
  ids.push(0n);
  return BigInt64Array.from(ids);
}

/** Splits long input into sentence-sized pieces so progress can be shown and memory stays flat. */
export function splitIntoSentences(text, maxLength = 400) {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  const sentences = cleaned.match(/[^.!?…]+(?:[.!?…]+["”»)]*|$)/g) || [cleaned];
  const chunks = [];

  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;

    if (sentence.length <= maxLength) {
      chunks.push(sentence);
      continue;
    }

    let current = '';
    for (const word of sentence.split(' ')) {
      if ((current + ' ' + word).trim().length > maxLength && current) {
        chunks.push(current.trim());
        current = word;
      } else {
        current = `${current} ${word}`;
      }
    }
    if (current.trim()) chunks.push(current.trim());
  }

  return chunks;
}

// ---------------------------------------------------------------------------
// Audio helpers
// ---------------------------------------------------------------------------

export function concatFloat32(chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

/** Mono 16-bit PCM WAV. */
export function encodeWav(samples, sampleRate = CHOTU_MODEL.sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset, value) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let index = 0; index < samples.length; index += 1, offset += 2) {
    const sample = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(offset, sample < 0 ? sample * 32768 : sample * 32767, true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export function createSilence(seconds, sampleRate = CHOTU_MODEL.sampleRate) {
  return new Float32Array(Math.round(seconds * sampleRate));
}

/** Joins clips with a pause between them. */
export function joinWithPauses(clips, pauseSeconds, sampleRate = CHOTU_MODEL.sampleRate) {
  const parts = [];
  clips.forEach((clip, index) => {
    if (index > 0 && pauseSeconds > 0) parts.push(createSilence(pauseSeconds, sampleRate));
    parts.push(clip);
  });
  return concatFloat32(parts);
}

// ---------------------------------------------------------------------------
// Clips: splitting on ---, word counts, speed, waveforms
// ---------------------------------------------------------------------------

const BREAK_LINE = /^[ \t]*-{3,}[ \t]*$/m;
const BREAK_LINE_GLOBAL = /^[ \t]*-{3,}[ \t]*$/gm;

export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2;

/** Splits text into clips at lines that contain only --- (three or more dashes). */
export function parseSegments(text) {
  return text
    .split(new RegExp(BREAK_LINE.source, 'm'))
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

export function countBreaks(text) {
  return (text.match(BREAK_LINE_GLOBAL) || []).length;
}

export function countWords(text) {
  return text
    .replace(BREAK_LINE_GLOBAL, ' ')
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

export function clampSpeed(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(number * 100) / 100));
}

/**
 * Changes speed without changing pitch (WSOLA: overlap-add of short windows,
 * each shifted a little to line up with the previous one).
 * speed > 1 is faster and shorter, speed < 1 slower and longer.
 */
export function timeStretch(input, speed, sampleRate = CHOTU_MODEL.sampleRate) {
  const rate = clampSpeed(speed);
  if (Math.abs(rate - 1) < 0.005 || input.length === 0) {
    return Float32Array.from(input);
  }

  const frame = 2 * Math.round(0.02 * sampleRate); // 40 ms, even
  const hop = frame / 2;
  const tolerance = Math.round(0.01 * sampleRate);
  const targetLength = Math.round(input.length / rate);

  if (input.length < frame + 2 * tolerance) {
    // Too short to stretch nicely: plain resampling keeps the duration right.
    const output = new Float32Array(targetLength);
    for (let index = 0; index < targetLength; index += 1) {
      output[index] = input[Math.min(input.length - 1, Math.floor(index * rate))];
    }
    return output;
  }

  const window = new Float32Array(frame);
  for (let index = 0; index < frame; index += 1) {
    window[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / frame);
  }

  const output = new Float32Array(targetLength + frame);
  const weight = new Float32Array(targetLength + frame);
  let previous = -1;
  let outPosition = 0;

  for (let step = 0; outPosition < targetLength; step += 1) {
    const nominal = Math.round(step * hop * rate);
    if (nominal + frame > input.length) break;
    let position = nominal;

    if (previous >= 0) {
      // Find the shift whose start best continues the previous window.
      const natural = previous + hop;
      let bestScore = -Infinity;
      for (let shift = -tolerance; shift <= tolerance; shift += 1) {
        const candidate = nominal + shift;
        if (candidate < 0 || candidate + frame > input.length) continue;
        let score = 0;
        for (let index = 0; index < hop && natural + index < input.length; index += 2) {
          score += input[natural + index] * input[candidate + index];
        }
        if (score > bestScore) {
          bestScore = score;
          position = candidate;
        }
      }
    }

    for (let index = 0; index < frame; index += 1) {
      output[outPosition + index] += input[position + index] * window[index];
      weight[outPosition + index] += window[index];
    }

    previous = position;
    outPosition += hop;
  }

  const result = new Float32Array(targetLength);
  for (let index = 0; index < targetLength; index += 1) {
    const sample = weight[index] > 1e-3 ? output[index] / weight[index] : 0;
    result[index] = sample < -1 ? -1 : sample > 1 ? 1 : sample;
  }
  return result;
}

/** Normalised peak values (0–1) for drawing a waveform. */
export function extractWaveform(samples, bars = 64) {
  const peaks = new Array(bars).fill(0);
  if (samples.length === 0) return peaks;

  const block = samples.length / bars;
  for (let bar = 0; bar < bars; bar += 1) {
    const start = Math.floor(bar * block);
    const end = Math.max(start + 1, Math.floor((bar + 1) * block));
    let sum = 0;
    for (let index = start; index < end && index < samples.length; index += 1) {
      sum += Math.abs(samples[index]);
    }
    peaks[bar] = sum / (end - start);
  }

  const max = Math.max(...peaks, 1e-4);
  return peaks.map((value) => value / max);
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function formatSpeed(speed) {
  return `${Number(speed).toFixed(2).replace(/\.?0+$/, '')}×`;
}

export function clipFilename(index, voiceId, speed) {
  const voice = CHOTU_VOICES.find((option) => option.id === voiceId)?.label.toLowerCase() || voiceId;
  const speedLabel = String(Number(speed).toFixed(2)).replace(/\.?0+$/, '').replace('.', '_');
  return `${String(index).padStart(2, '0')}-${voice}-${speedLabel}x.wav`;
}
