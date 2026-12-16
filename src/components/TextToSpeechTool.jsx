import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Download,
  FileArchive,
  Info,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  CHOTU_MODEL,
  CHOTU_VOICES,
  DEFAULT_VOICE_ID,
  MAX_SPEED,
  MAX_TEXT_LENGTH,
  MIN_SPEED,
  clampSpeed,
  clipFilename,
  countWords,
  encodeWav,
  extractWaveform,
  formatSpeed,
  formatTime,
  joinWithPauses,
  parseSegments,
} from '../utils/chotuTts';

const SAMPLE_TEXT = `Hi there! This voice is generated right here in your browser by a tiny model of about one megabyte.
---
Put three dashes on a line of their own, and every part becomes its own clip.`;

const PAUSE_OPTIONS = [0, 0.5, 1, 2];

const voiceGroups = [
  { label: 'American English', voices: CHOTU_VOICES.filter((voice) => voice.accent === 'American') },
  { label: 'British English', voices: CHOTU_VOICES.filter((voice) => voice.accent === 'British') },
];

const voiceLabel = (id) => CHOTU_VOICES.find((voice) => voice.id === id)?.label || id;

const fieldClass =
  'h-10 w-full appearance-none rounded-lg border border-gray-300 bg-white pl-3 pr-9 text-sm text-gray-900 focus:border-gray-900 focus:outline-none focus:ring-1 focus:ring-gray-900';

function SelectField({ id, value, onChange, children, className = '' }) {
  return (
    <div className={`relative ${className}`}>
      <select id={id} value={value} onChange={onChange} className={fieldClass}>
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-500"
        aria-hidden="true"
      />
    </div>
  );
}

function Waveform({ peaks, progress, duration, onSeek, label }) {
  const handleClick = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    onSeek(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * duration);
  };

  const handleKeyDown = (event) => {
    const step = event.shiftKey ? 5 : 1;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      onSeek(Math.min(duration, progress * duration + step));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onSeek(Math.max(0, progress * duration - step));
    }
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`Seek in ${label}`}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(progress * duration)}
      aria-valuetext={`${formatTime(progress * duration)} of ${formatTime(duration)}`}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className="group flex h-9 w-full cursor-pointer items-center gap-px rounded sm:gap-[2px] focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-2"
    >
      {peaks.map((peak, index) => {
        const played = (index + 0.5) / peaks.length <= progress;
        return (
          <span
            key={index}
            className={`min-w-0 flex-1 rounded-full transition-colors ${
              played ? 'bg-gray-900' : 'bg-gray-300 group-hover:bg-gray-400'
            }`}
            style={{ height: `${Math.max(12, peak * 100)}%` }}
          />
        );
      })}
    </div>
  );
}

function ClipRow({ clip, player, onToggle, onSeek, onRegenerate, onRemove, busy }) {
  const title = `Clip ${clip.index}`;

  if (clip.status === 'pending' || clip.status === 'generating') {
    return (
      <li className="flex items-center gap-4 rounded-lg bg-gray-50 p-3 sm:p-4">
        <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-gray-200">
          {clip.status === 'generating' && <Loader2 className="h-4 w-4 animate-spin text-gray-600" aria-hidden="true" />}
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <p className="truncate text-xs text-gray-500">
            <span className="font-medium text-gray-700">{title}</span> · {clip.text}
          </p>
          <div className="h-2 w-full animate-pulse rounded-full bg-gray-200" />
        </div>
        <span className="hidden text-xs text-gray-500 sm:block">
          {clip.status === 'generating' ? 'Generating…' : 'Waiting…'}
        </span>
      </li>
    );
  }

  if (clip.status === 'error') {
    return (
      <li className="flex items-center gap-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 sm:p-4">
        <span className="font-medium">{title}</span>
        <span className="min-w-0 flex-1 truncate">{clip.error}</span>
        <button
          type="button"
          onClick={() => onRemove(clip.id)}
          className="rounded p-1.5 text-red-500 hover:bg-red-100"
          aria-label={`Remove ${title}`}
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </li>
    );
  }

  const duration = clip.duration;
  const current = player.currentTime || 0;
  const progress = duration > 0 ? current / duration : 0;
  const waveform = (
    <Waveform
      peaks={clip.waveform}
      progress={progress}
      duration={duration}
      label={title}
      onSeek={(time) => onSeek(clip, time)}
    />
  );

  return (
    <li className="rounded-lg bg-gray-50 p-3 sm:p-4">
      <div className="flex items-center gap-3 sm:gap-4">
        <button
          type="button"
          onClick={() => onToggle(clip)}
          aria-label={player.isPlaying ? `Pause ${title}` : `Play ${title}`}
          className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-gray-900 text-white shadow-sm transition hover:bg-gray-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-gray-900 focus-visible:ring-offset-2"
        >
          {player.isPlaying ? (
            <Pause className="h-4 w-4" fill="currentColor" aria-hidden="true" />
          ) : (
            <Play className="ml-0.5 h-4 w-4" fill="currentColor" aria-hidden="true" />
          )}
        </button>

        <div className="min-w-0 flex-1">
          <p className="truncate text-xs text-gray-500 sm:mb-1" title={clip.text}>
            <span className="font-medium text-gray-700">{title}</span> · {clip.text}
          </p>
          <div className="hidden sm:block">{waveform}</div>
        </div>

        <div className="hidden w-24 flex-shrink-0 text-right sm:block">
          <p className="text-xs font-medium tabular-nums text-gray-800">
            {formatTime(current)} / {formatTime(duration)}
          </p>
          <p className="truncate text-[11px] text-gray-500">
            {voiceLabel(clip.voice)} · {formatSpeed(clip.speed)}
          </p>
        </div>

        <div className="flex flex-shrink-0 items-center">
          <button
            type="button"
            onClick={() => onRegenerate(clip)}
            disabled={busy}
            title="Regenerate with the current voice and speed"
            aria-label={`Regenerate ${title} with the current voice and speed`}
            className="rounded-md p-2 text-gray-500 hover:bg-gray-200 hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
          <a
            href={clip.url}
            download={clip.filename}
            title="Download WAV"
            aria-label={`Download ${title} as WAV`}
            className="rounded-md p-2 text-gray-500 hover:bg-gray-200 hover:text-gray-900"
          >
            <Download className="h-4 w-4" />
          </a>
        </div>
      </div>
      <div className="mt-2 sm:hidden">{waveform}</div>
      <p className="mt-1 text-xs tabular-nums text-gray-500 sm:hidden">
        {formatTime(current)} / {formatTime(duration)} · {voiceLabel(clip.voice)} · {formatSpeed(clip.speed)}
      </p>
    </li>
  );
}

function TextToSpeechTool() {
  const [text, setText] = useState(SAMPLE_TEXT);
  const [voice, setVoice] = useState(DEFAULT_VOICE_ID);
  const [speed, setSpeed] = useState(1);
  const [modelState, setModelState] = useState({ phase: 'idle', progress: 0, text: '' });
  const [isGenerating, setIsGenerating] = useState(false);
  const [clips, setClips] = useState([]);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');
  const [pauseSeconds, setPauseSeconds] = useState(0.5);
  const [players, setPlayers] = useState({});
  const [workerSupported] = useState(() => typeof Worker !== 'undefined');

  const workerRef = useRef(null);
  const audiosRef = useRef(new Map());
  const clipsRef = useRef(clips);
  const runRef = useRef(0);

  clipsRef.current = clips;

  const segments = useMemo(() => parseSegments(text), [text]);
  const wordCount = useMemo(() => countWords(text), [text]);
  const readyClips = clips.filter((clip) => clip.status === 'ready');
  const textTooLong = text.length > MAX_TEXT_LENGTH;
  const canGenerate = workerSupported && segments.length > 0 && !textTooLong && !isGenerating;

  const updatePlayer = useCallback((clipId, patch) => {
    setPlayers((previous) => ({ ...previous, [clipId]: { ...previous[clipId], ...patch } }));
  }, []);

  const disposeAudio = useCallback((clipId) => {
    const audio = audiosRef.current.get(clipId);
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      audiosRef.current.delete(clipId);
    }
    setPlayers((previous) => {
      const next = { ...previous };
      delete next[clipId];
      return next;
    });
  }, []);

  const pauseAll = useCallback((exceptId) => {
    for (const [clipId, audio] of audiosRef.current) {
      if (clipId !== exceptId && !audio.paused) audio.pause();
    }
  }, []);

  const getAudio = useCallback(
    (clip) => {
      let audio = audiosRef.current.get(clip.id);
      if (!audio) {
        audio = new Audio(clip.url);
        audio.preload = 'auto';
        // State always follows the element, so the button can never show the wrong action.
        audio.addEventListener('play', () => updatePlayer(clip.id, { isPlaying: true }));
        audio.addEventListener('pause', () => updatePlayer(clip.id, { isPlaying: false }));
        audio.addEventListener('ended', () => updatePlayer(clip.id, { isPlaying: false, currentTime: 0 }));
        audio.addEventListener('timeupdate', () => {
          if (!audio.ended) updatePlayer(clip.id, { currentTime: audio.currentTime });
        });
        audiosRef.current.set(clip.id, audio);
      }
      return audio;
    },
    [updatePlayer]
  );

  const togglePlay = useCallback(
    (clip) => {
      const audio = getAudio(clip);
      if (audio.paused) {
        pauseAll(clip.id);
        if (audio.ended || audio.currentTime >= clip.duration - 0.05) audio.currentTime = 0;
        audio.play().catch(() => updatePlayer(clip.id, { isPlaying: false }));
      } else {
        audio.pause();
      }
    },
    [getAudio, pauseAll, updatePlayer]
  );

  const seek = useCallback(
    (clip, time) => {
      const audio = getAudio(clip);
      audio.currentTime = Math.min(clip.duration, Math.max(0, time));
      updatePlayer(clip.id, { currentTime: audio.currentTime });
    },
    [getAudio, updatePlayer]
  );

  const revokeClip = useCallback(
    (clip) => {
      disposeAudio(clip.id);
      if (clip.url) URL.revokeObjectURL(clip.url);
    },
    [disposeAudio]
  );

  // Worker lifecycle
  useEffect(() => {
    if (!workerSupported) return undefined;

    const worker = new Worker(new URL('../workers/chotuTts.worker.js', import.meta.url), { type: 'module' });
    workerRef.current = worker;

    worker.onmessage = (event) => {
      const message = event.data;
      switch (message.status) {
        case 'loading':
          setModelState({ phase: 'loading', progress: message.progress, text: message.text });
          break;
        case 'ready':
          setModelState({ phase: 'ready', progress: 100, text: '' });
          break;
        case 'clip-start':
          setClips((previous) =>
            previous.map((clip) => (clip.id === message.clipId ? { ...clip, status: 'generating' } : clip))
          );
          break;
        case 'clip': {
          const target = clipsRef.current.find((clip) => clip.id === message.clipId);
          if (!target || target.status === 'ready') break;
          const blob = encodeWav(message.audio, CHOTU_MODEL.sampleRate);
          const ready = {
            ...target,
            status: 'ready',
            samples: message.audio,
            url: URL.createObjectURL(blob),
            duration: message.audio.length / CHOTU_MODEL.sampleRate,
            waveform: extractWaveform(message.audio, 72),
            voice: message.voice,
            speed: message.speed,
            filename: clipFilename(target.index, message.voice, message.speed),
          };
          setClips((previous) => previous.map((clip) => (clip.id === ready.id ? ready : clip)));
          break;
        }
        case 'clip-error':
          setClips((previous) =>
            previous.map((clip) =>
              clip.id === message.clipId ? { ...clip, status: 'error', error: message.error } : clip
            )
          );
          break;
        case 'complete':
          setIsGenerating(false);
          setSummary({ durationSec: message.durationSec, elapsedMs: message.elapsedMs });
          break;
        case 'error':
          setIsGenerating(false);
          setError(message.error || 'Something went wrong.');
          setClips((previous) =>
            previous.filter((clip) => clip.status !== 'pending' && clip.status !== 'generating')
          );
          break;
        default:
          break;
      }
    };

    worker.onerror = (event) => {
      setError(event.message || 'The speech engine could not start in this browser.');
      setIsGenerating(false);
    };

    worker.postMessage({ type: 'load' });

    const audios = audiosRef.current;
    return () => {
      worker.terminate();
      workerRef.current = null;
      for (const audio of audios.values()) audio.pause();
      audios.clear();
      for (const clip of clipsRef.current) {
        if (clip.url) URL.revokeObjectURL(clip.url);
      }
    };
  }, [workerSupported]);

  const startRun = useCallback(
    (items) => {
      setError('');
      setSummary(null);
      setIsGenerating(true);
      workerRef.current?.postMessage({
        type: 'generate',
        segments: items.map((item) => ({ id: item.id, text: item.text })),
        voice,
        speed: clampSpeed(speed),
      });
    },
    [voice, speed]
  );

  const generate = useCallback(() => {
    if (!canGenerate) return;
    pauseAll();
    clipsRef.current.forEach(revokeClip);

    const run = ++runRef.current;
    const next = segments.map((segment, index) => ({
      id: `run${run}-clip${index + 1}`,
      index: index + 1,
      text: segment,
      status: 'pending',
    }));
    setClips(next);
    clipsRef.current = next;
    startRun(next);
  }, [canGenerate, pauseAll, revokeClip, segments, startRun]);

  const regenerate = useCallback(
    (clip) => {
      if (isGenerating) return;
      revokeClip(clip);
      const run = ++runRef.current;
      const replacement = { id: `run${run}-clip${clip.index}`, index: clip.index, text: clip.text, status: 'pending' };
      const next = clipsRef.current.map((item) => (item.id === clip.id ? replacement : item));
      setClips(next);
      clipsRef.current = next;
      startRun([replacement]);
    },
    [isGenerating, revokeClip, startRun]
  );

  const cancel = useCallback(() => {
    workerRef.current?.postMessage({ type: 'stop' });
    setIsGenerating(false);
    setClips((previous) => previous.filter((clip) => clip.status === 'ready' || clip.status === 'error'));
  }, []);

  const removeClip = useCallback((clipId) => {
    setClips((previous) => previous.filter((clip) => clip.id !== clipId));
  }, []);

  const clearAll = useCallback(() => {
    clipsRef.current.forEach(revokeClip);
    setClips([]);
    setSummary(null);
  }, [revokeClip]);

  const downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const downloadCombined = () => {
    const samples = joinWithPauses(
      readyClips.map((clip) => clip.samples),
      pauseSeconds,
      CHOTU_MODEL.sampleRate
    );
    downloadBlob(encodeWav(samples, CHOTU_MODEL.sampleRate), 'text-to-speech-combined.wav');
  };

  const downloadZip = async () => {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    readyClips.forEach((clip) => zip.file(clip.filename, encodeWav(clip.samples, CHOTU_MODEL.sampleRate)));
    downloadBlob(await zip.generateAsync({ type: 'blob' }), 'text-to-speech-clips.zip');
  };

  const handleKeyDown = (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      generate();
    }
  };

  const generatingIndex = clips.findIndex((clip) => clip.status === 'generating');
  const clipLabel = segments.length === 1 ? 'clip' : 'clips';

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3 text-sm text-gray-700">
        <ShieldCheck className="mt-0.5 h-5 w-5 flex-shrink-0 text-gray-900" aria-hidden="true" />
        <p>
          <span className="font-medium text-gray-900">Runs entirely in your browser.</span> Your text never leaves
          this device. The {CHOTU_MODEL.sizeLabel} voice model is downloaded once and then cached. Works best with
          English text.
        </p>
      </div>

      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-4">
          <label htmlFor="tts-text" className="text-sm font-medium text-gray-900">
            Text
          </label>
          <p className="text-sm text-gray-500" aria-live="polite">
            <span className="font-medium text-gray-800">{wordCount}</span> {wordCount === 1 ? 'word' : 'words'}
            <span className="mx-2 text-gray-300">·</span>
            <span className="font-medium text-gray-800">{segments.length}</span> {clipLabel}
            {textTooLong && (
              <>
                <span className="mx-2 text-gray-300">·</span>
                <span className="font-medium text-red-600">
                  {text.length.toLocaleString('en-US')} / {MAX_TEXT_LENGTH.toLocaleString('en-US')} characters
                </span>
              </>
            )}
          </p>
        </div>
        <textarea
          id="tts-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={8}
          placeholder={'Type or paste English text…\n\nPut --- on a line of its own to split the text into separate clips.'}
          aria-describedby="tts-hint"
          className="w-full resize-y rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm leading-relaxed text-gray-900 placeholder-gray-400 focus:border-gray-900 focus:outline-none focus:ring-1 focus:ring-gray-900"
        />
        <p id="tts-hint" className="text-xs text-gray-500">
          Tip: put <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-gray-700">---</code> on a line of
          its own to split the text into separate clips. Press ⌘/Ctrl + Enter to generate.
        </p>
      </div>

      <div className="flex flex-col gap-4 border-t border-gray-100 pt-5 md:flex-row md:items-end">
        <div className="space-y-1.5 md:w-56">
          <label htmlFor="tts-voice" className="flex h-5 items-center text-sm font-medium text-gray-900">
            Voice
          </label>
          <SelectField id="tts-voice" value={voice} onChange={(event) => setVoice(event.target.value)}>
            {voiceGroups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.voices.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label} ({option.gender})
                  </option>
                ))}
              </optgroup>
            ))}
          </SelectField>
        </div>

        <div className="space-y-1.5 md:flex-1">
          <div className="flex h-5 items-center justify-between">
            <label htmlFor="tts-speed" className="text-sm font-medium text-gray-900">
              Speed
            </label>
            <button
              type="button"
              onClick={() => setSpeed(1)}
              className="text-xs tabular-nums text-gray-500 hover:text-gray-900"
              title="Reset to 1×"
            >
              {formatSpeed(speed)}
            </button>
          </div>
          <input
            id="tts-speed"
            type="range"
            min={MIN_SPEED}
            max={MAX_SPEED}
            step={0.05}
            value={speed}
            onChange={(event) => setSpeed(clampSpeed(event.target.value))}
            aria-valuetext={formatSpeed(speed)}
            className="block h-10 w-full cursor-pointer accent-gray-900"
          />
        </div>

        <button
          type="button"
          onClick={generate}
          disabled={!canGenerate}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-gray-900 px-6 text-sm font-medium text-white shadow-sm hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isGenerating ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          )}
          {isGenerating ? 'Generating…' : 'Generate'}
        </button>
      </div>

      <div role="status" aria-live="polite" className="min-h-[1.25rem] text-sm text-gray-600">
        {!workerSupported && 'This browser does not support Web Workers, which the speech engine needs.'}
        {workerSupported && modelState.phase === 'loading' && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>{modelState.text || 'Loading the voice model…'}</span>
            </div>
            {typeof modelState.progress === 'number' && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-200">
                <div
                  className="h-full rounded-full bg-gray-900 transition-all"
                  style={{ width: `${Math.max(4, modelState.progress)}%` }}
                />
              </div>
            )}
          </div>
        )}
        {modelState.phase !== 'loading' && isGenerating && (
          <span className="flex items-center gap-3">
            <span>
              Generating clip {Math.max(1, generatingIndex + 1)} of {clips.length}…
            </span>
            <button type="button" onClick={cancel} className="font-medium text-gray-900 underline underline-offset-2">
              Cancel
            </button>
          </span>
        )}
        {modelState.phase === 'ready' && !isGenerating && summary && (
          <span>
            {summary.durationSec.toFixed(1)} s of audio in {(summary.elapsedMs / 1000).toFixed(1)} s ·{' '}
            {Math.round(summary.durationSec / Math.max(summary.elapsedMs / 1000, 0.001))}× faster than real time
          </span>
        )}
        {modelState.phase === 'ready' && !isGenerating && !summary && clips.length === 0 && 'Model ready.'}
      </div>

      {error && <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      {clips.length > 0 && (
        <section aria-labelledby="tts-clips-title" className="space-y-4 rounded-xl border border-gray-200 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 id="tts-clips-title" className="text-base font-semibold text-gray-900">
              Clips
            </h2>
            <button
              type="button"
              onClick={clearAll}
              disabled={isGenerating}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Clear
            </button>
          </div>

          <ul className="space-y-2">
            {clips.map((clip) => (
              <ClipRow
                key={clip.id}
                clip={clip}
                player={players[clip.id] || {}}
                onToggle={togglePlay}
                onSeek={seek}
                onRegenerate={regenerate}
                onRemove={removeClip}
                busy={isGenerating}
              />
            ))}
          </ul>

          {readyClips.length > 1 && (
            <div className="flex flex-col gap-3 border-t border-gray-100 pt-4 sm:flex-row sm:items-center sm:justify-end">
              <div className="flex items-center gap-2">
                <label htmlFor="tts-pause" className="text-sm text-gray-600">
                  Pause between clips
                </label>
                <SelectField
                  id="tts-pause"
                  value={pauseSeconds}
                  onChange={(event) => setPauseSeconds(Number(event.target.value))}
                  className="w-24"
                >
                  {PAUSE_OPTIONS.map((value) => (
                    <option key={value} value={value}>
                      {value} s
                    </option>
                  ))}
                </SelectField>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  onClick={downloadCombined}
                  disabled={isGenerating}
                  className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-gray-800 disabled:opacity-40"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  Combined WAV
                </button>
                <button
                  type="button"
                  onClick={downloadZip}
                  disabled={isGenerating}
                  className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-900 shadow-sm hover:bg-gray-100 disabled:opacity-40"
                >
                  <FileArchive className="h-4 w-4" aria-hidden="true" />
                  All as ZIP
                </button>
              </div>
            </div>
          )}
        </section>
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
            by KingNish (Apache-2.0), a neural model of under one megabyte. Both run as WebAssembly in a background
            thread of this tab. Speed is applied afterwards without changing the pitch, so what you hear is what you
            download.
          </p>
          <p>
            The model, its vocabulary and the voices come from Hugging Face, and the runtime from jsDelivr. After the
            first visit they load from your browser cache. It is small and fast, not perfect: names, unusual words and
            other languages can sound off.
          </p>
        </div>
      </details>
    </div>
  );
}

export default TextToSpeechTool;
