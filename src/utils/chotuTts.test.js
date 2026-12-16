import { describe, expect, it } from 'vitest';
import {
  CHOTU_VOICES,
  clampSpeed,
  clipFilename,
  countBreaks,
  countWords,
  extractWaveform,
  formatSpeed,
  formatTime,
  joinWithPauses,
  parseSegments,
  timeStretch,
  DEFAULT_VOICE_ID,
  cleanEspeakIpa,
  concatFloat32,
  encodeWav,
  normalizeText,
  phonemesToIds,
  splitByPunctuation,
  splitIntoSentences,
  textToPhonemes,
  toModelPhonemes,
} from './chotuTts';

describe('normalizeText', () => {
  it('spells out money, years, times and decimals', () => {
    expect(normalizeText('It costs $5.')).toBe('It costs 5 dollars.');
    expect(normalizeText('Only $1.50 today')).toBe('Only 1 dollar and 50 cents today');
    expect(normalizeText('Back in 1984')).toBe('Back in 19 84');
    expect(normalizeText('See you at 3:00')).toBe("See you at 3 o'clock");
    expect(normalizeText('Pi is 3.14')).toBe('Pi is 3 point 1 4');
  });

  it('expands titles and number ranges', () => {
    expect(normalizeText('Dr. Smith and Mr. Jones')).toBe('Doctor Smith and Mister Jones');
    expect(normalizeText('pages 5-7')).toBe('pages 5 to 7');
  });

  it('collapses whitespace and normalises quotes', () => {
    expect(normalizeText('  “Hello”   world  ')).toBe('"Hello" world');
  });
});

describe('splitByPunctuation', () => {
  it('keeps punctuation runs separate from words', () => {
    expect(splitByPunctuation('Hello, world!')).toEqual([
      { match: false, text: 'Hello' },
      { match: true, text: ', ' },
      { match: false, text: 'world' },
      { match: true, text: '!' },
    ]);
  });
});

describe('phoneme mapping', () => {
  it('maps diphthongs to the compact model symbols', () => {
    expect(toModelPhonemes('maɪ haʊs eɪt')).toBe('mI hWs At');
    expect(toModelPhonemes('ɡoʊ')).toBe('ɡO');
    expect(toModelPhonemes('tʃɪp dʒɑːb')).toBe('ʧɪp ʤɑb');
  });

  it('cleans up eSpeak specifics', () => {
    expect(cleanEspeakIpa('rɛd ')).toBe('ɹɛd');
  });

  it('wraps ids in BOS/EOS and drops unknown symbols', () => {
    const ids = phonemesToIds('ab?', { a: 5, b: 7 });
    expect(Array.from(ids)).toEqual([0n, 5n, 7n, 0n]);
  });

  it('runs the full pipeline with an injected phonemizer', async () => {
    const calls = [];
    const fakePhonemize = async (text, language) => {
      calls.push([text, language]);
      return [text === 'Hello' ? 'həloʊ' : 'wɜːld'];
    };

    await expect(textToPhonemes('Hello, world!', fakePhonemize)).resolves.toBe('həlO, wɜɹld!');
    expect(calls).toEqual([
      ['Hello', 'en-us'],
      ['world', 'en-us'],
    ]);
  });
});

describe('splitIntoSentences', () => {
  it('splits on sentence punctuation', () => {
    expect(splitIntoSentences('One. Two!  Three? Four')).toEqual(['One.', 'Two!', 'Three?', 'Four']);
  });

  it('breaks very long sentences on word boundaries', () => {
    const long = Array.from({ length: 50 }, (_, index) => `word${index}`).join(' ');
    const chunks = splitIntoSentences(long, 60);
    expect(chunks.length).toBeGreaterThan(1);
    chunks.forEach((chunk) => expect(chunk.length).toBeLessThanOrEqual(60));
    expect(chunks.join(' ')).toBe(long);
  });

  it('returns nothing for blank input', () => {
    expect(splitIntoSentences('   ')).toEqual([]);
  });
});

describe('audio helpers', () => {
  it('concatenates chunks', () => {
    const joined = concatFloat32([new Float32Array([1, 2]), new Float32Array([3])]);
    expect(Array.from(joined)).toEqual([1, 2, 3]);
  });

  it('writes a mono 16-bit WAV header', async () => {
    const blob = encodeWav(new Float32Array([0, 1, -1]), 24000);
    const view = new DataView(await blob.arrayBuffer());
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + 3 * 2);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getInt16(46, true)).toBe(32767);
    expect(view.getInt16(48, true)).toBe(-32768);
  });
});

describe('voices', () => {
  it('offers the eight v0.3 voices with a valid default', () => {
    expect(CHOTU_VOICES).toHaveLength(8);
    expect(CHOTU_VOICES.some((voice) => voice.id === DEFAULT_VOICE_ID)).toBe(true);
  });
});

describe('clips', () => {
  const text = 'First part, here.\n---\nSecond part.\n  ----  \nThird — with an em dash.';

  it('splits on lines that contain only dashes', () => {
    expect(parseSegments(text)).toEqual(['First part, here.', 'Second part.', 'Third — with an em dash.']);
    expect(parseSegments('No break --- inside a line.')).toEqual(['No break --- inside a line.']);
    expect(parseSegments('\n---\n\n---\n')).toEqual([]);
  });

  it('counts breaks and words without the dashes', () => {
    expect(countBreaks(text)).toBe(2);
    expect(countWords(text)).toBe(10);
    expect(countWords('   ')).toBe(0);
  });

  it('joins clips with a pause', () => {
    const joined = joinWithPauses([new Float32Array([1]), new Float32Array([2])], 1, 4);
    expect(Array.from(joined)).toEqual([1, 0, 0, 0, 0, 2]);
  });

  it('names files by index, voice and speed', () => {
    expect(clipFilename(1, 'af_heart', 1)).toBe('01-heart-1x.wav');
    expect(clipFilename(12, 'bm_lewis', 1.25)).toBe('12-lewis-1_25x.wav');
  });

  it('formats time and speed', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65.9)).toBe('1:05');
    expect(formatTime(Number.NaN)).toBe('0:00');
    expect(formatSpeed(1)).toBe('1×');
    expect(formatSpeed(1.25)).toBe('1.25×');
    expect(formatSpeed(1.5)).toBe('1.5×');
  });

  it('clamps speed to the supported range', () => {
    expect(clampSpeed(5)).toBe(2);
    expect(clampSpeed(0.1)).toBe(0.5);
    expect(clampSpeed('abc')).toBe(1);
    expect(clampSpeed('1.234')).toBe(1.23);
  });

  it('normalises waveform peaks', () => {
    const peaks = extractWaveform(new Float32Array([0, 0, 0.5, 0.5]), 2);
    expect(peaks).toEqual([0, 1]);
    expect(extractWaveform(new Float32Array(0), 3)).toEqual([0, 0, 0]);
  });
});

describe('timeStretch', () => {
  const sampleRate = 24000;
  const sine = (seconds, frequency) =>
    Float32Array.from({ length: seconds * sampleRate }, (_, index) =>
      0.5 * Math.sin((2 * Math.PI * frequency * index) / sampleRate)
    );
  const zeroCrossingsPerSecond = (samples) => {
    let crossings = 0;
    for (let index = 1; index < samples.length; index += 1) {
      if ((samples[index - 1] < 0) !== (samples[index] < 0)) crossings += 1;
    }
    return crossings / (samples.length / sampleRate);
  };

  it('returns a copy at 1×', () => {
    const input = sine(1, 200);
    const output = timeStretch(input, 1, sampleRate);
    expect(output).not.toBe(input);
    expect(output.length).toBe(input.length);
  });

  it.each([0.75, 1.25, 1.5])('changes duration but keeps pitch at %s×', (speed) => {
    const input = sine(2, 220);
    const output = timeStretch(input, speed, sampleRate);
    expect(output.length).toBe(Math.round(input.length / speed));
    const ratio = zeroCrossingsPerSecond(output) / zeroCrossingsPerSecond(input);
    expect(ratio).toBeGreaterThan(0.95);
    expect(ratio).toBeLessThan(1.05);
  });

  it('handles very short input', () => {
    expect(timeStretch(new Float32Array(100), 2, sampleRate).length).toBe(50);
  });
});
