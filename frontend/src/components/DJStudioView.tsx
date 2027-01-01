import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, resolveBackendMediaUrl } from '../services/api';
import type {
  AspectRatio,
  AudioSeparateTask,
  DJRemixStyle,
  DJVisualizerStyle,
  MediaAsset,
} from '../types';
import { formatDuration } from '../utils/formatters';

interface DJStudioViewProps {
  mediaAssets: MediaAsset[];
  deckAAssetId: string | null;
  deckBAssetId: string | null;
  audioSepTasks?: AudioSeparateTask[];
  onAudioSepTaskUpsert?: (task: AudioSeparateTask) => void;
  onChangeDeckA: (assetId: string | null) => void;
  onChangeDeckB: (assetId: string | null) => void;
  onAssetsImported: (assets: MediaAsset[]) => void;
  onSendAssetToEditor: (assetId: string) => void;
}

interface DeckControlState {
  playing: boolean;
  currentTime: number;
  duration: number;
  tempo: number; // 0.80 .. 1.20
  volume: number; // 0.0 .. 1.25
  eqLow: number; // -24 .. +12 dB
  eqMid: number;
  eqHigh: number;
  killLow: boolean;
  killMid: boolean;
  killHigh: boolean;
  filterSweep: number; // -100 (LPF) .. 0 (Bypass) .. +100 (HPF)
  hotCues: Array<number | null>; // 4 hot cues
  loopStart: number | null;
  loopEnd: number | null;
  baseBpm: number;
}

const INITIAL_DECK_STATE: DeckControlState = {
  playing: false,
  currentTime: 0,
  duration: 0,
  tempo: 1.0,
  volume: 1.0,
  eqLow: 0,
  eqMid: 0,
  eqHigh: 0,
  killLow: false,
  killMid: false,
  killHigh: false,
  filterSweep: 0,
  hotCues: [null, null, null, null],
  loopStart: null,
  loopEnd: null,
  baseBpm: 120,
};

interface DeckAudioNodes {
  source: MediaElementAudioSourceNode;
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  sweep: BiquadFilterNode;
  gain: GainNode;
  analyser: AnalyserNode;
}

interface AudioGraphRef {
  ctx: AudioContext;
  deckA: DeckAudioNodes;
  deckB: DeckAudioNodes;
  masterGain: GainNode;
  masterAnalyser: AnalyserNode;
  recordDest: MediaStreamAudioDestinationNode;
}

type SynthFxId =
  | 'sub_drop'
  | 'air_horn'
  | 'noise_riser'
  | 'laser'
  | 'siren'
  | 'impact'
  | 'snare_roll'
  | 'chord_stab';

const FX_PADS: Array<{ id: SynthFxId; code: string; label: string }> = [
  { id: 'sub_drop', code: 'FX1', label: 'Sub Drop' },
  { id: 'air_horn', code: 'FX2', label: 'Air Horn' },
  { id: 'noise_riser', code: 'FX3', label: 'Noise Riser' },
  { id: 'laser', code: 'FX4', label: 'Laser Zap' },
  { id: 'siren', code: 'FX5', label: 'Dub Siren' },
  { id: 'impact', code: 'FX6', label: 'Club Impact' },
  { id: 'snare_roll', code: 'FX7', label: 'Snare Roll' },
  { id: 'chord_stab', code: 'FX8', label: 'Chord Stab' },
];

type DrumVoiceId = 'kick' | 'snare' | 'hat' | 'clap';

const DRUM_ROWS: Array<{ id: DrumVoiceId; label: string; color: string }> = [
  { id: 'kick', label: 'KICK', color: '#06b6d4' },
  { id: 'snare', label: 'SNARE', color: '#f59e0b' },
  { id: 'hat', label: 'HI-HAT', color: '#10b981' },
  { id: 'clap', label: 'CLAP', color: '#a855f7' },
];

type DrumPattern = Record<DrumVoiceId, boolean[]>;

function makeSteps(activeIndices: number[]): boolean[] {
  return Array.from({ length: 16 }, (_, idx) => activeIndices.includes(idx));
}

const DRUM_PRESETS: Record<string, { label: string; bpm: number; pattern: DrumPattern }> = {
  house: {
    label: 'House 4×4',
    bpm: 124,
    pattern: {
      kick: makeSteps([0, 4, 8, 12]),
      snare: makeSteps([4, 12]),
      hat: makeSteps([2, 6, 10, 14, 15]),
      clap: makeSteps([4, 12]),
    },
  },
  trap: {
    label: 'Trap 808',
    bpm: 140,
    pattern: {
      kick: makeSteps([0, 7, 10]),
      snare: makeSteps([4, 12]),
      hat: makeSteps([0, 1, 2, 3, 4, 6, 8, 9, 10, 11, 12, 14, 15]),
      clap: makeSteps([12]),
    },
  },
  boombap: {
    label: 'Boom Bap',
    bpm: 94,
    pattern: {
      kick: makeSteps([0, 3, 8, 10]),
      snare: makeSteps([4, 12]),
      hat: makeSteps([0, 2, 4, 6, 8, 10, 12, 14]),
      clap: makeSteps([]),
    },
  },
  breakbeat: {
    label: 'Breakbeat',
    bpm: 132,
    pattern: {
      kick: makeSteps([0, 2, 10]),
      snare: makeSteps([4, 7, 9, 12, 15]),
      hat: makeSteps([0, 2, 4, 6, 8, 10, 12, 14]),
      clap: makeSteps([4, 12]),
    },
  },
};

function estimateBpmFromPeaks(peaks: number[], durationSec: number): number {
  if (!peaks.length || durationSec < 4) return 120;
  const binDur = durationSec / peaks.length;
  const threshold = 0.52;
  const onsets: number[] = [];
  for (let i = 1; i < peaks.length - 1; i++) {
    if (peaks[i] > threshold && peaks[i] >= peaks[i - 1] && peaks[i] >= peaks[i + 1]) {
      const t = i * binDur;
      if (onsets.length === 0 || t - onsets[onsets.length - 1] >= 0.28) {
        onsets.push(t);
      }
    }
  }
  if (onsets.length < 4) return 122;

  const intervals: number[] = [];
  for (let i = 1; i < onsets.length; i++) {
    const dt = onsets[i] - onsets[i - 1];
    if (dt >= 0.32 && dt <= 1.0) intervals.push(dt);
  }
  if (!intervals.length) return 124;
  intervals.sort((a, b) => a - b);
  const medianDt = intervals[Math.floor(intervals.length / 2)];
  let bpm = 60 / medianDt;
  while (bpm < 82) bpm *= 2;
  while (bpm > 168) bpm /= 2;
  return Math.round(bpm);
}

function formatDeckClock(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}

function computeSweepFilterParams(sweep: number): {
  type: BiquadFilterType;
  freq: number;
  q: number;
} {
  if (Math.abs(sweep) < 2) {
    return { type: 'lowpass', freq: 20000, q: 0.7 };
  }
  if (sweep < 0) {
    // -100 .. -2 => LPF 140 Hz .. 18000 Hz
    const norm = Math.max(0, Math.min(1, (100 + sweep) / 100));
    const freq = 140 * Math.pow(18000 / 140, norm);
    return { type: 'lowpass', freq, q: 2.1 };
  }
  // +2 .. +100 => HPF 25 Hz .. 3800 Hz
  const norm = Math.max(0, Math.min(1, sweep / 100));
  const freq = 25 * Math.pow(3800 / 25, norm);
  return { type: 'highpass', freq, q: 2.1 };
}

const LedMeterColumn: React.FC<{ level: number; label: string; accent: string }> = ({
  level,
  label,
  accent,
}) => {
  const segments = 14;
  const activeCount = Math.round(Math.max(0, Math.min(1, level)) * segments);

  return (
    <div className="flex flex-col items-center gap-1">
      <div
        style={{
          backgroundColor: 'var(--oc-input)',
          border: '1px solid var(--oc-border)',
        }}
        className="w-3.5 p-0.5 rounded flex flex-col-reverse gap-[2px]"
      >
        {Array.from({ length: segments }).map((_, idx) => {
          const lit = idx < activeCount;
          const segColor =
            idx >= 12 ? '#f43f5e' : idx >= 9 ? '#f59e0b' : accent;
          return (
            <span
              key={idx}
              style={{
                backgroundColor: lit ? segColor : 'rgba(255,255,255,0.06)',
              }}
              className="w-full h-[5px] rounded-[1px] transition-colors duration-75"
            />
          );
        })}
      </div>
      <span style={{ color: 'var(--oc-subtle)' }} className="text-[9px] font-mono">
        {label}
      </span>
    </div>
  );
};

const DeckWaveformBar: React.FC<{
  deckCode: 'A' | 'B';
  accent: string;
  trackName: string;
  peaks: number[];
  currentTime: number;
  duration: number;
  hotCues: Array<number | null>;
  loopStart: number | null;
  loopEnd: number | null;
  onSeek: (sec: number) => void;
}> = ({
  deckCode,
  accent,
  trackName,
  peaks,
  currentTime,
  duration,
  hotCues,
  loopStart,
  loopEnd,
  onSeek,
}) => {
  const barRef = useRef<HTMLDivElement | null>(null);
  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!barRef.current || duration <= 0) return;
    const rect = barRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  return (
    <div
      ref={barRef}
      onClick={handleClick}
      style={{
        backgroundColor: 'var(--oc-input)',
        borderColor: 'var(--oc-border)',
      }}
      className="relative h-12 rounded-md border overflow-hidden cursor-ew-resize select-none"
    >
      {/* Deck Label & Time Overlay */}
      <div className="absolute top-1 left-2 z-20 flex items-center gap-2 pointer-events-none">
        <span
          style={{ backgroundColor: `${accent}26`, color: accent }}
          className="px-1.5 py-0.2 rounded text-[9.5px] font-mono font-bold"
        >
          DECK {deckCode}
        </span>
        <span className="text-[11px] font-medium truncate max-w-[260px]">{trackName}</span>
      </div>

      <div
        style={{ color: 'var(--oc-muted)' }}
        className="absolute top-1 right-2.5 z-20 text-[10.5px] font-mono tabular-nums pointer-events-none"
      >
        {formatDeckClock(currentTime)} / {formatDeckClock(duration)}
      </div>

      {/* Active Beat Loop Highlight */}
      {loopStart !== null && loopEnd !== null && duration > 0 && (
        <div
          style={{
            left: `${(loopStart / duration) * 100}%`,
            width: `${Math.max(0.5, ((loopEnd - loopStart) / duration) * 100)}%`,
            backgroundColor: `${accent}28`,
            borderLeft: `1.5px solid ${accent}`,
            borderRight: `1.5px solid ${accent}`,
          }}
          className="absolute inset-y-0 z-10 pointer-events-none"
        />
      )}

      {/* Peak Waveform SVG */}
      {peaks.length > 0 ? (
        <svg
          viewBox={`0 0 ${peaks.length * 3} 40`}
          preserveAspectRatio="none"
          className="absolute inset-x-0 bottom-0 h-[78%] w-full pointer-events-none"
        >
          {peaks.map((amp, idx) => {
            const pct = (idx / peaks.length) * 100;
            const played = pct <= progressPct;
            const h = Math.max(3, Math.round(amp * 34));
            return (
              <rect
                key={idx}
                x={idx * 3}
                y={20 - h / 2}
                width={1.8}
                height={h}
                rx={0.6}
                fill={played ? accent : 'rgba(148,163,184,0.28)'}
              />
            );
          })}
        </svg>
      ) : (
        <div
          style={{ color: 'var(--oc-subtle)' }}
          className="h-full flex items-center justify-center text-[11px] font-mono"
        >
          Load an audio or video track onto Deck {deckCode}
        </div>
      )}

      {/* Hot Cue Pins */}
      {duration > 0 &&
        hotCues.map((cueSec, idx) =>
          cueSec !== null ? (
            <div
              key={idx}
              style={{ left: `${(cueSec / duration) * 100}%` }}
              className="absolute top-0 bottom-0 w-[1.5px] bg-emerald-400 z-20 pointer-events-none"
            >
              <span className="px-1 rounded-[2px] bg-emerald-400 text-black text-[8px] font-mono font-bold">
                C{idx + 1}
              </span>
            </div>
          ) : null
        )}

      {/* Playhead Needle */}
      {duration > 0 && (
        <div
          style={{ left: `${progressPct}%` }}
          className="absolute inset-y-0 w-[1.5px] bg-white shadow-[0_0_6px_#fff] z-20 pointer-events-none"
        />
      )}
    </div>
  );
};

export const DJStudioView: React.FC<DJStudioViewProps> = ({
  mediaAssets,
  deckAAssetId,
  deckBAssetId,
  audioSepTasks = [],
  onAudioSepTaskUpsert,
  onChangeDeckA,
  onChangeDeckB,
  onAssetsImported,
  onSendAssetToEditor,
}) => {
  const playableAssets = useMemo(
    () => mediaAssets.filter((a) => a.has_audio && (a.media_type === 'audio' || a.media_type === 'video')),
    [mediaAssets]
  );

  // Auto-populate Deck A & Deck B with first available playable tracks if empty
  useEffect(() => {
    if (!deckAAssetId && playableAssets[0]) {
      onChangeDeckA(playableAssets[0].id);
    }
    if (!deckBAssetId && playableAssets[1]) {
      onChangeDeckB(playableAssets[1].id);
    }
  }, [deckAAssetId, deckBAssetId, onChangeDeckA, onChangeDeckB, playableAssets]);

  const assetA = useMemo(
    () => playableAssets.find((a) => a.id === deckAAssetId) ?? null,
    [deckAAssetId, playableAssets]
  );
  const assetB = useMemo(
    () => playableAssets.find((a) => a.id === deckBAssetId) ?? null,
    [deckBAssetId, playableAssets]
  );

  const [deckA, setDeckA] = useState<DeckControlState>(INITIAL_DECK_STATE);
  const [deckB, setDeckB] = useState<DeckControlState>({ ...INITIAL_DECK_STATE, baseBpm: 124 });

  const [peaksA, setPeaksA] = useState<number[]>([]);
  const [peaksB, setPeaksB] = useState<number[]>([]);

  // Master Mixer State
  const [crossfader, setCrossfader] = useState<number>(0); // -1.0 (Full A) .. 0.0 (Center) .. +1.0 (Full B)
  const [xfadeCurve, setXfadeCurve] = useState<'blend' | 'cut'>('blend');
  const [masterVolume, setMasterVolume] = useState<number>(1.0);
  const [clearCueMode, setClearCueMode] = useState<boolean>(false);

  // Real-time VU Meter Levels (60fps)
  const [meters, setMeters] = useState({ a: 0, b: 0, mstL: 0, mstR: 0 });

  // Live DJ Set Recording State
  const [isRecordingMix, setIsRecordingMix] = useState<boolean>(false);
  const [recordSeconds, setRecordSeconds] = useState<number>(0);
  const [savingRecording, setSavingRecording] = useState<boolean>(false);
  const [lastSavedMixAsset, setLastSavedMixAsset] = useState<MediaAsset | null>(null);

  // Offline FFmpeg Studio Automix State
  const [automixMode, setAutomixMode] = useState<'crossfade' | 'mashup'>('crossfade');
  const [renderingAutomix, setRenderingAutomix] = useState<boolean>(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // MP4 Music Visualizer Studio State
  const [vizStyle, setVizStyle] = useState<DJVisualizerStyle>('spectrum_bars');
  const [vizAspect, setVizAspect] = useState<AspectRatio>('16:9');
  const [vizAccent, setVizAccent] = useState<string>('#06b6d4');
  const [vizTitle, setVizTitle] = useState<string>('');
  const [vizBgImageId, setVizBgImageId] = useState<string>('');
  const [vizSourceId, setVizSourceId] = useState<string>('');
  const [renderingViz, setRenderingViz] = useState<boolean>(false);
  const [lastVizVideoAsset, setLastVizVideoAsset] = useState<MediaAsset | null>(null);

  // Viral Remix & Key Transpose Studio State (Slowed + Reverb / Nightcore / Semitone Shift)
  const [remixSourceId, setRemixSourceId] = useState<string>('');
  const [remixStyle, setRemixStyle] = useState<DJRemixStyle>('slowed_reverb');
  const [remixSemitones, setRemixSemitones] = useState<number>(2);
  const [renderingRemix, setRenderingRemix] = useState<boolean>(false);
  const [lastRemixAsset, setLastRemixAsset] = useState<MediaAsset | null>(null);
  const [splittingDeckStems, setSplittingDeckStems] = useState<'A' | 'B' | null>(null);

  // 16-Step Synthesized Drum & Beat Sequencer State
  const [seqPlaying, setSeqPlaying] = useState<boolean>(false);
  const [seqBpm, setSeqBpm] = useState<number>(124);
  const [seqVolume, setSeqVolume] = useState<number>(0.75);
  const [seqStep, setSeqStep] = useState<number>(0);
  const [seqPattern, setSeqPattern] = useState<DrumPattern>(() => ({
    kick: [...DRUM_PRESETS.house.pattern.kick],
    snare: [...DRUM_PRESETS.house.pattern.snare],
    hat: [...DRUM_PRESETS.house.pattern.hat],
    clap: [...DRUM_PRESETS.house.pattern.clap],
  }));
  const seqPatternRef = useRef<DrumPattern>(seqPattern);
  seqPatternRef.current = seqPattern;
  const seqVolumeRef = useRef<number>(seqVolume);
  seqVolumeRef.current = seqVolume;
  const seqStepRef = useRef<number>(0);

  const imageAssets = useMemo(
    () => mediaAssets.filter((a) => a.media_type === 'image'),
    [mediaAssets]
  );

  const [importingTrack, setImportingTrack] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tapTimesRef = useRef<{ A: number[]; B: number[] }>({ A: [], B: [] });
  const glideTimerRef = useRef<number | null>(null);

  const audioARef = useRef<HTMLAudioElement | null>(null);
  const audioBRef = useRef<HTMLAudioElement | null>(null);
  const graphRef = useRef<AudioGraphRef | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  // Initialize Web Audio DSP Graph lazily on first audio interaction
  const ensureAudioGraph = useCallback((): AudioGraphRef | null => {
    if (graphRef.current) {
      if (graphRef.current.ctx.state === 'suspended') {
        graphRef.current.ctx.resume().catch(() => {});
      }
      return graphRef.current;
    }

    const elA = audioARef.current;
    const elB = audioBRef.current;
    if (!elA || !elB) return null;

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();

    const buildChain = (el: HTMLAudioElement): DeckAudioNodes => {
      const source = ctx.createMediaElementSource(el);
      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 220;

      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1200;
      mid.Q.value = 1.0;

      const high = ctx.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 4200;

      const sweep = ctx.createBiquadFilter();
      sweep.type = 'lowpass';
      sweep.frequency.value = 20000;

      const gain = ctx.createGain();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;

      source.connect(low);
      low.connect(mid);
      mid.connect(high);
      high.connect(sweep);
      sweep.connect(gain);
      gain.connect(analyser);

      return { source, low, mid, high, sweep, gain, analyser };
    };

    const nodesA = buildChain(elA);
    const nodesB = buildChain(elB);

    const masterGain = ctx.createGain();
    const masterAnalyser = ctx.createAnalyser();
    masterAnalyser.fftSize = 256;
    const recordDest = ctx.createMediaStreamDestination();

    nodesA.analyser.connect(masterGain);
    nodesB.analyser.connect(masterGain);

    masterGain.connect(masterAnalyser);
    masterAnalyser.connect(ctx.destination);
    masterGain.connect(recordDest);

    graphRef.current = {
      ctx,
      deckA: nodesA,
      deckB: nodesB,
      masterGain,
      masterAnalyser,
      recordDest,
    };
    return graphRef.current;
  }, []);

  // Load Waveform Peaks + Auto-BPM for Deck A
  useEffect(() => {
    setDeckA((prev) => ({
      ...prev,
      playing: false,
      currentTime: 0,
      duration: assetA?.duration || 0,
      hotCues: [null, null, null, null],
      loopStart: null,
      loopEnd: null,
    }));
    if (!assetA) {
      setPeaksA([]);
      return;
    }
    api
      .getWaveformPeaks(assetA.id, 220)
      .then((res) => {
        setPeaksA(res.peaks);
        const est = estimateBpmFromPeaks(res.peaks, assetA.duration || 120);
        setDeckA((prev) => ({ ...prev, baseBpm: est }));
      })
      .catch(() => setPeaksA([]));
  }, [assetA]);

  // Load Waveform Peaks + Auto-BPM for Deck B
  useEffect(() => {
    setDeckB((prev) => ({
      ...prev,
      playing: false,
      currentTime: 0,
      duration: assetB?.duration || 0,
      hotCues: [null, null, null, null],
      loopStart: null,
      loopEnd: null,
    }));
    if (!assetB) {
      setPeaksB([]);
      return;
    }
    api
      .getWaveformPeaks(assetB.id, 220)
      .then((res) => {
        setPeaksB(res.peaks);
        const est = estimateBpmFromPeaks(res.peaks, assetB.duration || 120);
        setDeckB((prev) => ({ ...prev, baseBpm: est }));
      })
      .catch(() => setPeaksB([]));
  }, [assetB]);

  // Sync Web Audio DSP parameters (EQ, Kill switches, Filter Sweep, Channel Faders, Crossfader, Master Gain)
  useEffect(() => {
    if (audioARef.current) {
      audioARef.current.playbackRate = deckA.tempo;
    }
    if (audioBRef.current) {
      audioBRef.current.playbackRate = deckB.tempo;
    }

    const g = graphRef.current;
    if (!g) return;

    // Crossfader equal-power vs sharp scratch cut curve
    let xGainA = 1;
    let xGainB = 1;
    if (xfadeCurve === 'blend') {
      const norm = (crossfader + 1) / 2; // 0 .. 1
      xGainA = Math.cos(norm * Math.PI * 0.5);
      xGainB = Math.sin(norm * Math.PI * 0.5);
    } else {
      xGainA = crossfader > 0.85 ? 0 : crossfader > 0.4 ? (0.85 - crossfader) / 0.45 : 1;
      xGainB = crossfader < -0.85 ? 0 : crossfader < -0.4 ? (crossfader + 0.85) / 0.45 : 1;
    }

    const applyDeckDsp = (nodes: DeckAudioNodes, st: DeckControlState, xfGain: number) => {
      nodes.low.gain.value = st.killLow ? -42 : st.eqLow;
      nodes.mid.gain.value = st.killMid ? -42 : st.eqMid;
      nodes.high.gain.value = st.killHigh ? -42 : st.eqHigh;

      const sw = computeSweepFilterParams(st.filterSweep);
      nodes.sweep.type = sw.type;
      nodes.sweep.frequency.value = sw.freq;
      nodes.sweep.Q.value = sw.q;

      nodes.gain.gain.value = Math.max(0, st.volume * xfGain);
    };

    applyDeckDsp(g.deckA, deckA, xGainA);
    applyDeckDsp(g.deckB, deckB, xGainB);
    g.masterGain.gain.value = masterVolume;
  }, [crossfader, deckA, deckB, masterVolume, xfadeCurve]);

  // 60fps Animation Loop: Timecode, Seamless Beat-Looping & Live LED VU Meters
  useEffect(() => {
    let rafId = 0;
    const bufA = new Uint8Array(128);
    const bufB = new Uint8Array(128);
    const bufM = new Uint8Array(128);

    const calcRms = (arr: Uint8Array): number => {
      let sum = 0;
      for (let i = 0; i < arr.length; i++) {
        const v = (arr[i] - 128) / 128;
        sum += v * v;
      }
      return Math.min(1, Math.sqrt(sum / arr.length) * 3.1);
    };

    const tick = () => {
      const elA = audioARef.current;
      const elB = audioBRef.current;

      if (elA) {
        if (
          deckA.loopStart !== null &&
          deckA.loopEnd !== null &&
          elA.currentTime >= deckA.loopEnd
        ) {
          elA.currentTime = deckA.loopStart;
        }
        if (!elA.paused || Math.abs(elA.currentTime - deckA.currentTime) > 0.04) {
          setDeckA((p) =>
            Math.abs(p.currentTime - elA.currentTime) > 0.03
              ? {
                  ...p,
                  currentTime: elA.currentTime,
                  duration: Number.isFinite(elA.duration) && elA.duration > 0 ? elA.duration : p.duration,
                  playing: !elA.paused,
                }
              : p
          );
        }
      }

      if (elB) {
        if (
          deckB.loopStart !== null &&
          deckB.loopEnd !== null &&
          elB.currentTime >= deckB.loopEnd
        ) {
          elB.currentTime = deckB.loopStart;
        }
        if (!elB.paused || Math.abs(elB.currentTime - deckB.currentTime) > 0.04) {
          setDeckB((p) =>
            Math.abs(p.currentTime - elB.currentTime) > 0.03
              ? {
                  ...p,
                  currentTime: elB.currentTime,
                  duration: Number.isFinite(elB.duration) && elB.duration > 0 ? elB.duration : p.duration,
                  playing: !elB.paused,
                }
              : p
          );
        }
      }

      const g = graphRef.current;
      if (g) {
        g.deckA.analyser.getByteTimeDomainData(bufA);
        g.deckB.analyser.getByteTimeDomainData(bufB);
        g.masterAnalyser.getByteTimeDomainData(bufM);
        const lvA = calcRms(bufA);
        const lvB = calcRms(bufB);
        const lvM = calcRms(bufM);
        setMeters({
          a: lvA,
          b: lvB,
          mstL: lvM,
          mstR: Math.min(1, lvM * 0.96 + (lvB - lvA) * 0.08),
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [deckA.currentTime, deckA.loopEnd, deckA.loopStart, deckB.currentTime, deckB.loopEnd, deckB.loopStart]);

  // Live Mix Recording Timer
  useEffect(() => {
    if (!isRecordingMix) return;
    const id = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [isRecordingMix]);

  // Synthesize Individual Drum Voice directly into Master Mixer & Live Recorder
  const triggerDrumVoice = useCallback(
    (voice: DrumVoiceId) => {
      const g = ensureAudioGraph();
      if (!g) return;
      const { ctx, masterGain } = g;
      const now = ctx.currentTime;
      const vol = Math.max(0.02, seqVolumeRef.current);

      const mkNoise = (dur: number): AudioBuffer => {
        const len = Math.floor(ctx.sampleRate * dur);
        const b = ctx.createBuffer(1, len, ctx.sampleRate);
        const ch = b.getChannelData(0);
        for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
        return b;
      };

      if (voice === 'kick') {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(150, now);
        osc.frequency.exponentialRampToValueAtTime(42, now + 0.075);
        gain.gain.setValueAtTime(0.85 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(now);
        osc.stop(now + 0.3);
      } else if (voice === 'snare') {
        const osc = ctx.createOscillator();
        const oGain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(190, now);
        osc.frequency.exponentialRampToValueAtTime(105, now + 0.08);
        oGain.gain.setValueAtTime(0.35 * vol, now);
        oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
        osc.connect(oGain);
        oGain.connect(masterGain);
        osc.start(now);
        osc.stop(now + 0.12);

        const nSrc = ctx.createBufferSource();
        nSrc.buffer = mkNoise(0.16);
        const bp = ctx.createBiquadFilter();
        bp.type = 'highpass';
        bp.frequency.value = 1100;
        const nGain = ctx.createGain();
        nGain.gain.setValueAtTime(0.45 * vol, now);
        nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
        nSrc.connect(bp);
        bp.connect(nGain);
        nGain.connect(masterGain);
        nSrc.start(now);
      } else if (voice === 'hat') {
        const nSrc = ctx.createBufferSource();
        nSrc.buffer = mkNoise(0.06);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 7200;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.28 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
        nSrc.connect(hp);
        hp.connect(gain);
        gain.connect(masterGain);
        nSrc.start(now);
      } else if (voice === 'clap') {
        for (const offset of [0, 0.011, 0.023]) {
          const nSrc = ctx.createBufferSource();
          nSrc.buffer = mkNoise(0.12);
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = 1450;
          bp.Q.value = 1.6;
          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.24 * vol, now + offset);
          gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.11);
          nSrc.connect(bp);
          bp.connect(gain);
          gain.connect(masterGain);
          nSrc.start(now + offset);
        }
      }
    },
    [ensureAudioGraph]
  );

  // 16th-Note Step Clock for Drum Machine
  useEffect(() => {
    if (!seqPlaying) return;
    ensureAudioGraph();
    const stepMs = (60 / Math.max(60, Math.min(190, seqBpm)) / 4) * 1000;

    const fireStep = (idx: number) => {
      const pat = seqPatternRef.current;
      if (pat.kick[idx]) triggerDrumVoice('kick');
      if (pat.snare[idx]) triggerDrumVoice('snare');
      if (pat.hat[idx]) triggerDrumVoice('hat');
      if (pat.clap[idx]) triggerDrumVoice('clap');
    };

    fireStep(seqStepRef.current);
    const id = window.setInterval(() => {
      seqStepRef.current = (seqStepRef.current + 1) % 16;
      setSeqStep(seqStepRef.current);
      fireStep(seqStepRef.current);
    }, stepMs);

    return () => clearInterval(id);
  }, [ensureAudioGraph, seqBpm, seqPlaying, triggerDrumVoice]);

  // Cleanup on unmount
  useEffect(() => {
    const aEl = audioARef.current;
    const bEl = audioBRef.current;
    return () => {
      aEl?.pause();
      bEl?.pause();
      if (glideTimerRef.current) clearInterval(glideTimerRef.current);
    };
  }, []);

  const toggleDeckPlay = (which: 'A' | 'B') => {
    ensureAudioGraph();
    const el = which === 'A' ? audioARef.current : audioBRef.current;
    const setter = which === 'A' ? setDeckA : setDeckB;
    if (!el || !el.src) return;

    if (el.paused) {
      el.play()
        .then(() => setter((p) => ({ ...p, playing: true })))
        .catch(() => {});
    } else {
      el.pause();
      setter((p) => ({ ...p, playing: false }));
    }
  };

  const seekDeck = (which: 'A' | 'B', targetSec: number) => {
    const el = which === 'A' ? audioARef.current : audioBRef.current;
    const setter = which === 'A' ? setDeckA : setDeckB;
    if (!el) return;
    const clamped = Math.max(0, Math.min(el.duration || 3600, targetSec));
    try {
      el.currentTime = clamped;
      setter((p) => ({ ...p, currentTime: clamped }));
    } catch {
      // ignore before metadata ready
    }
  };

  const handleHotCue = (which: 'A' | 'B', idx: number, forceClear = false) => {
    ensureAudioGraph();
    const st = which === 'A' ? deckA : deckB;
    const setter = which === 'A' ? setDeckA : setDeckB;
    const existing = st.hotCues[idx];

    if (forceClear || clearCueMode) {
      setter((p) => {
        const next = [...p.hotCues];
        next[idx] = null;
        return { ...p, hotCues: next };
      });
      return;
    }

    if (existing === null) {
      setter((p) => {
        const next = [...p.hotCues];
        next[idx] = Number(p.currentTime.toFixed(3));
        return { ...p, hotCues: next };
      });
    } else {
      seekDeck(which, existing);
      const el = which === 'A' ? audioARef.current : audioBRef.current;
      if (el && el.paused) {
        el.play()
          .then(() => setter((p) => ({ ...p, playing: true })))
          .catch(() => {});
      }
    }
  };

  const handleBeatLoop = (which: 'A' | 'B', seconds: number | null) => {
    const setter = which === 'A' ? setDeckA : setDeckB;
    if (seconds === null) {
      setter((p) => ({ ...p, loopStart: null, loopEnd: null }));
      return;
    }
    setter((p) => {
      const start = p.currentTime;
      const end = Math.min(p.duration || start + seconds, start + seconds);
      return { ...p, loopStart: start, loopEnd: Math.max(start + 0.15, end) };
    });
  };

  const handleTapBpm = (which: 'A' | 'B') => {
    const now = performance.now();
    const arr = tapTimesRef.current[which];
    if (arr.length > 0 && now - arr[arr.length - 1] > 2200) {
      arr.length = 0;
    }
    arr.push(now);
    if (arr.length >= 3) {
      const diffs: number[] = [];
      for (let i = 1; i < arr.length; i++) diffs.push(arr[i] - arr[i - 1]);
      const avgMs = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      const bpm = Math.max(65, Math.min(190, Math.round(60000 / avgMs)));
      const setter = which === 'A' ? setDeckA : setDeckB;
      setter((p) => ({ ...p, baseBpm: bpm }));
    }
  };

  const handleSyncDeck = (which: 'A' | 'B') => {
    if (which === 'B') {
      const targetLiveBpm = deckA.baseBpm * deckA.tempo;
      const nextTempo = Math.max(0.8, Math.min(1.2, targetLiveBpm / Math.max(60, deckB.baseBpm)));
      setDeckB((p) => ({ ...p, tempo: Number(nextTempo.toFixed(3)) }));
    } else {
      const targetLiveBpm = deckB.baseBpm * deckB.tempo;
      const nextTempo = Math.max(0.8, Math.min(1.2, targetLiveBpm / Math.max(60, deckA.baseBpm)));
      setDeckA((p) => ({ ...p, tempo: Number(nextTempo.toFixed(3)) }));
    }
  };

  const handleAutoCrossfade = (targetSide: -1 | 1) => {
    if (glideTimerRef.current) clearInterval(glideTimerRef.current);
    const steps = 48;
    const durationMs = 3600;
    const startVal = crossfader;
    let step = 0;
    glideTimerRef.current = window.setInterval(() => {
      step += 1;
      const ratio = Math.min(1, step / steps);
      setCrossfader(Number((startVal + (targetSide - startVal) * ratio).toFixed(3)));
      if (ratio >= 1 && glideTimerRef.current) {
        clearInterval(glideTimerRef.current);
        glideTimerRef.current = null;
      }
    }, durationMs / steps);
  };

  // Zero-File Mathematical Web Audio Synthesizer for 8 Performance DJ FX Pads
  const triggerSynthFx = (fx: SynthFxId) => {
    const g = ensureAudioGraph();
    if (!g) return;
    const { ctx, masterGain } = g;
    const now = ctx.currentTime;

    const createNoiseBuffer = (durSec: number): AudioBuffer => {
      const len = Math.floor(ctx.sampleRate * durSec);
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
      return buf;
    };

    if (fx === 'sub_drop') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(96, now);
      osc.frequency.exponentialRampToValueAtTime(28, now + 1.25);
      gain.gain.setValueAtTime(0.65, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.3);
      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(now);
      osc.stop(now + 1.32);
    } else if (fx === 'air_horn') {
      for (const [startOff, dur] of [
        [0, 0.14],
        [0.18, 0.14],
        [0.36, 0.42],
      ]) {
        for (const freq of [392, 468, 587.3]) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(freq * 0.96, now + startOff);
          osc.frequency.linearRampToValueAtTime(freq, now + startOff + 0.04);
          gain.gain.setValueAtTime(0.12, now + startOff);
          gain.gain.exponentialRampToValueAtTime(0.001, now + startOff + dur);
          osc.connect(gain);
          gain.connect(masterGain);
          osc.start(now + startOff);
          osc.stop(now + startOff + dur + 0.02);
        }
      }
    } else if (fx === 'noise_riser') {
      const src = ctx.createBufferSource();
      src.buffer = createNoiseBuffer(1.6);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.Q.value = 4.5;
      bp.frequency.setValueAtTime(240, now);
      bp.frequency.exponentialRampToValueAtTime(5800, now + 1.55);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.05, now);
      gain.gain.linearRampToValueAtTime(0.45, now + 1.45);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.6);
      src.connect(bp);
      bp.connect(gain);
      gain.connect(masterGain);
      src.start(now);
    } else if (fx === 'laser') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1600, now);
      osc.frequency.exponentialRampToValueAtTime(90, now + 0.28);
      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(now);
      osc.stop(now + 0.31);
    } else if (fx === 'siren') {
      const osc = ctx.createOscillator();
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(660, now);
      lfo.frequency.setValueAtTime(4.5, now);
      lfoGain.gain.setValueAtTime(210, now);
      lfo.connect(lfoGain);
      lfoGain.connect(osc.frequency);
      gain.gain.setValueAtTime(0.28, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
      osc.connect(gain);
      gain.connect(masterGain);
      lfo.start(now);
      osc.start(now);
      lfo.stop(now + 0.96);
      osc.stop(now + 0.96);
    } else if (fx === 'impact') {
      const osc = ctx.createOscillator();
      const oGain = ctx.createGain();
      osc.frequency.setValueAtTime(140, now);
      osc.frequency.exponentialRampToValueAtTime(34, now + 0.45);
      oGain.gain.setValueAtTime(0.65, now);
      oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
      osc.connect(oGain);
      oGain.connect(masterGain);
      osc.start(now);
      osc.stop(now + 0.52);

      const noise = ctx.createBufferSource();
      noise.buffer = createNoiseBuffer(0.9);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1800, now);
      lp.frequency.exponentialRampToValueAtTime(180, now + 0.85);
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.32, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.88);
      noise.connect(lp);
      lp.connect(nGain);
      nGain.connect(masterGain);
      noise.start(now);
    } else if (fx === 'snare_roll') {
      for (let i = 0; i < 8; i++) {
        const t = now + i * 0.095;
        const src = ctx.createBufferSource();
        src.buffer = createNoiseBuffer(0.08);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 950;
        const gain = ctx.createGain();
        const vel = 0.1 + (i / 8) * 0.3;
        gain.gain.setValueAtTime(vel, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
        src.connect(hp);
        hp.connect(gain);
        gain.connect(masterGain);
        src.start(t);
      }
    } else if (fx === 'chord_stab') {
      for (const freq of [261.63, 311.13, 392.0, 466.16]) {
        const osc = ctx.createOscillator();
        const lp = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.value = freq;
        lp.type = 'lowpass';
        lp.Q.value = 3.2;
        lp.frequency.setValueAtTime(3400, now);
        lp.frequency.exponentialRampToValueAtTime(320, now + 0.55);
        gain.gain.setValueAtTime(0.11, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
        osc.connect(lp);
        lp.connect(gain);
        gain.connect(masterGain);
        osc.start(now);
        osc.stop(now + 0.6);
      }
    }
  };

  // Live DJ Set Recorder (records both Decks + EQ + Crossfader + Synth FX Pads!)
  const handleToggleMixRecording = async () => {
    if (isRecordingMix) {
      mediaRecorderRef.current?.stop();
      setIsRecordingMix(false);
      return;
    }

    const g = ensureAudioGraph();
    if (!g) return;

    recordedChunksRef.current = [];
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : 'audio/webm';
    const recorder = new MediaRecorder(g.recordDest.stream, { mimeType });

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
    };

    recorder.onstop = async () => {
      if (!recordedChunksRef.current.length) return;
      setSavingRecording(true);
      try {
        const blob = new Blob(recordedChunksRef.current, { type: mimeType });
        const wavAsset = await api.uploadDjRecordingBlob(blob, '.webm');
        onAssetsImported([wavAsset]);
        setLastSavedMixAsset(wavAsset);
        setStatusNotice(`Saved Live DJ Set: ${wavAsset.name}`);
      } catch (err) {
        setStatusNotice(err instanceof Error ? err.message : 'Failed to save DJ set');
      } finally {
        setSavingRecording(false);
      }
    };

    mediaRecorderRef.current = recorder;
    setRecordSeconds(0);
    recorder.start(250);
    setIsRecordingMix(true);
  };

  // Offline FFmpeg Studio Automix (Crossfade or Stem Mashup)
  const handleRenderAutomix = async () => {
    if (!assetA || !assetB) {
      setStatusNotice('Load tracks onto both Deck A and Deck B first.');
      return;
    }
    setRenderingAutomix(true);
    setStatusNotice(null);
    try {
      const res = await api.renderDjAutomix({
        mix_name: `${assetA.name.slice(0, 20)}_x_${assetB.name.slice(0, 20)}`,
        mix_mode: automixMode,
        crossfade_sec: 6.0,
        output_format: 'mp3',
        normalize_loudness: true,
        import_to_bin: true,
        deck_a: {
          asset_id: assetA.id,
          tempo: deckA.tempo,
          volume: deckA.volume,
          eq_low_db: deckA.killLow ? -24 : deckA.eqLow,
          eq_mid_db: deckA.killMid ? -24 : deckA.eqMid,
          eq_high_db: deckA.killHigh ? -24 : deckA.eqHigh,
        },
        deck_b: {
          asset_id: assetB.id,
          tempo: deckB.tempo,
          volume: deckB.volume,
          eq_low_db: deckB.killLow ? -24 : deckB.eqLow,
          eq_mid_db: deckB.killMid ? -24 : deckB.eqMid,
          eq_high_db: deckB.killHigh ? -24 : deckB.eqHigh,
        },
      });
      if (res.asset) {
        onAssetsImported([res.asset]);
        setLastSavedMixAsset(res.asset);
        setVizSourceId(res.asset.id);
      }
      setStatusNotice(`Rendered ${automixMode === 'mashup' ? 'Stem Mashup' : 'Crossfade Mix'} (${res.duration_sec}s)`);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : 'Automix render failed');
    } finally {
      setRenderingAutomix(false);
    }
  };

  const handleRenderVisualizerVideo = async () => {
    const targetAudioId = vizSourceId || lastSavedMixAsset?.id || assetA?.id || assetB?.id;
    if (!targetAudioId) {
      setStatusNotice('Select an audio track or record a DJ mix first.');
      return;
    }
    setRenderingViz(true);
    setStatusNotice(null);
    try {
      const res = await api.renderDjVisualizer({
        asset_id: targetAudioId,
        title_text: vizTitle.trim(),
        style: vizStyle,
        aspect_ratio: vizAspect,
        resolution: '720p',
        accent_color: vizAccent,
        bg_image_asset_id: vizBgImageId || null,
        import_to_bin: true,
      });
      if (res.asset) {
        onAssetsImported([res.asset]);
        setLastVizVideoAsset(res.asset);
      }
      setStatusNotice(`Rendered Visualizer MP4 (${res.duration_sec}s)`);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : 'Visualizer render failed');
    } finally {
      setRenderingViz(false);
    }
  };

  const handleRenderRemixFx = async () => {
    const targetId = remixSourceId || assetA?.id || assetB?.id || lastSavedMixAsset?.id;
    if (!targetId) {
      setStatusNotice('Select a track to remix first.');
      return;
    }
    setRenderingRemix(true);
    setStatusNotice(null);
    try {
      const res = await api.renderDjRemix({
        asset_id: targetId,
        style: remixStyle,
        pitch_semitones: remixSemitones,
        speed: 1.0,
        reverb_amount: 0.25,
        bass_boost_db: 0,
        output_format: 'mp3',
        import_to_bin: true,
      });
      if (res.asset) {
        onAssetsImported([res.asset]);
        setLastRemixAsset(res.asset);
      }
      setStatusNotice(`Mastered ${res.style.replace('_', ' ')} (${res.duration_sec}s)`);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : 'Remix FX render failed');
    } finally {
      setRenderingRemix(false);
    }
  };

  const handleSplitDeckStems = async (which: 'A' | 'B', assetId: string) => {
    setSplittingDeckStems(which);
    setStatusNotice(null);
    try {
      const task = await api.startAudioSeparation(assetId, 'htdemucs');
      onAudioSepTaskUpsert?.(task);
      setStatusNotice(`Demucs Stem Split running for Deck ${which}...`);
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : 'Failed to start Demucs stem split');
    } finally {
      setSplittingDeckStems(null);
    }
  };

  const handleImportTrackFile = async () => {
    if (window.omnicutDesktop?.isElectron) {
      const paths = await window.omnicutDesktop.selectMediaFiles();
      if (!paths.length) return;
      setImportingTrack(true);
      try {
        const imported = await api.importLocalPaths(paths, false);
        onAssetsImported(imported);
        if (imported[0]) {
          if (!deckAAssetId) onChangeDeckA(imported[0].id);
          else onChangeDeckB(imported[0].id);
        }
      } finally {
        setImportingTrack(false);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setImportingTrack(true);
    try {
      const list: MediaAsset[] = [];
      for (const f of files) {
        list.push(await api.uploadMediaFile(f));
      }
      onAssetsImported(list);
      if (list[0]) {
        if (!deckAAssetId) onChangeDeckA(list[0].id);
        else onChangeDeckB(list[0].id);
      }
    } finally {
      setImportingTrack(false);
      e.target.value = '';
    }
  };

  const renderDeckUnit = (
    which: 'A' | 'B',
    asset: MediaAsset | null,
    state: DeckControlState,
    setState: React.Dispatch<React.SetStateAction<DeckControlState>>,
    accent: string,
    onSelectAsset: (id: string | null) => void
  ) => {
    const liveBpm = (state.baseBpm * state.tempo).toFixed(1);
    const pitchPct = ((state.tempo - 1) * 100).toFixed(1);
    const platterAngleDeg = (state.currentTime * 198) % 360;
    const remainingSec = Math.max(0, state.duration - state.currentTime);

    return (
      <div className="oc-panel rounded-lg p-4 flex flex-col justify-between gap-3.5">
        {/* Top Deck Selector & BPM / Sync Header */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                style={{ backgroundColor: `${accent}24`, color: accent }}
                className="px-2 py-0.5 rounded text-[11px] font-mono font-bold"
              >
                DECK {which}
              </span>
              <span className="font-mono text-xs font-semibold tabular-nums">{liveBpm} BPM</span>
              <span style={{ color: 'var(--oc-muted)' }} className="font-mono text-[10.5px]">
                ({Number(pitchPct) >= 0 ? `+${pitchPct}%` : `${pitchPct}%`})
              </span>
            </div>

            <div className="flex items-center gap-1">
              {asset && (
                <button
                  type="button"
                  disabled={splittingDeckStems === which}
                  onClick={() => handleSplitDeckStems(which, asset.id)}
                  className="h-6 px-2 rounded text-[10px] font-mono oc-btn-secondary"
                  title="Isolate Vocals & Instrumental Stems via local Demucs AI"
                >
                  {splittingDeckStems === which ? 'AI...' : 'STEMS'}
                </button>
              )}
              <button
                type="button"
                onClick={() => handleTapBpm(which)}
                className="h-6 px-2 rounded text-[10.5px] font-mono oc-btn-secondary"
                title="Tap 3+ times on beat to calibrate BPM"
              >
                TAP
              </button>
              <button
                type="button"
                onClick={() => handleSyncDeck(which)}
                style={{ borderColor: accent, color: accent }}
                className="h-6 px-2.5 rounded border text-[10.5px] font-mono font-semibold hover:opacity-90"
                title={`Match Deck ${which} BPM to Deck ${which === 'A' ? 'B' : 'A'}`}
              >
                SYNC
              </button>
            </div>
          </div>

          {asset &&
            (() => {
              const sep = audioSepTasks.find((t) => t.asset_id === asset.id);
              if (!sep) return null;
              if (sep.status === 'queued' || sep.status === 'processing') {
                return (
                  <div
                    style={{ color: 'var(--oc-muted)' }}
                    className="text-[10.5px] font-mono flex items-center justify-between"
                  >
                    <span>Demucs AI Stems: {sep.stage_text}</span>
                    <span>{sep.progress.toFixed(0)}%</span>
                  </div>
                );
              }
              if (
                sep.status === 'completed' &&
                sep.vocals_asset_id &&
                sep.instrumental_asset_id
              ) {
                return (
                  <div className="flex items-center justify-between gap-1.5 text-[10.5px]">
                    <span className="font-mono text-emerald-400">Stems Ready</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onSelectAsset(sep.vocals_asset_id)}
                        className="h-5 px-2 rounded text-[10px] font-mono oc-btn-secondary"
                      >
                        Vocals
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectAsset(sep.instrumental_asset_id)}
                        className="h-5 px-2 rounded text-[10px] font-mono oc-btn-secondary"
                      >
                        Beat
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onChangeDeckA(sep.vocals_asset_id);
                          onChangeDeckB(sep.instrumental_asset_id);
                        }}
                        className="h-5 px-2 rounded text-[10px] font-mono oc-btn-primary"
                        title="Load isolated Vocals on Deck A and Instrumental Beat on Deck B"
                      >
                        Vox A · Beat B
                      </button>
                    </div>
                  </div>
                );
              }
              return null;
            })()}

          <select
            value={asset?.id ?? ''}
            onChange={(e) => onSelectAsset(e.target.value || null)}
            className="w-full h-8 px-2.5 rounded-md text-xs oc-input"
          >
            <option value="">Select track or stem for Deck {which}...</option>
            {playableAssets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({formatDuration(a.duration)})
              </option>
            ))}
          </select>
        </div>

        {/* Center Architectural Rotating Jog Platter + Pitch Fader */}
        <div className="flex items-center justify-between gap-4 py-1">
          {/* Precision Vector Jog Wheel */}
          <div className="flex-1 flex flex-col items-center">
            <div
              onClick={() => toggleDeckPlay(which)}
              title="Click platter to Play / Pause"
              style={{
                borderColor: state.playing ? accent : 'var(--oc-border-strong)',
                boxShadow: state.playing ? `0 0 24px ${accent}22` : 'none',
              }}
              className="relative w-36 h-36 rounded-full border-2 bg-[#090b0f] flex items-center justify-center cursor-pointer select-none transition-shadow"
            >
              {/* Vinyl Grooves */}
              <div className="absolute inset-2.5 rounded-full border border-white/[0.06]" />
              <div className="absolute inset-5 rounded-full border border-white/[0.05]" />
              <div className="absolute inset-8 rounded-full border border-white/[0.06]" />

              {/* Rotating Phase Needle Ring */}
              <div
                style={{ transform: `rotate(${platterAngleDeg}deg)` }}
                className="absolute inset-1 rounded-full pointer-events-none"
              >
                <span
                  style={{ backgroundColor: accent }}
                  className="absolute top-1 left-1/2 -translate-x-1/2 w-1.5 h-5 rounded-full"
                />
              </div>

              {/* Center Spindle Display */}
              <div
                style={{
                  backgroundColor: 'var(--oc-surface)',
                  borderColor: 'var(--oc-border-strong)',
                }}
                className="relative z-10 w-16 h-16 rounded-full border flex flex-col items-center justify-center"
              >
                <span style={{ color: accent }} className="text-[11px] font-mono font-bold">
                  {state.playing ? 'ON AIR' : `DECK ${which}`}
                </span>
                <span
                  style={{ color: 'var(--oc-muted)' }}
                  className="text-[9.5px] font-mono tabular-nums mt-0.5"
                >
                  -{formatDeckClock(remainingSec).slice(0, 5)}
                </span>
              </div>
            </div>
          </div>

          {/* Tempo / Pitch Control Strip */}
          <div className="w-28 space-y-2">
            <div className="flex items-center justify-between text-[10.5px]">
              <span style={{ color: 'var(--oc-muted)' }}>TEMPO</span>
              <button
                type="button"
                onClick={() => setState((p) => ({ ...p, tempo: 1.0 }))}
                className="font-mono text-[10px] oc-btn-ghost px-1 rounded"
              >
                0.0%
              </button>
            </div>
            <input
              type="range"
              min={80}
              max={120}
              step={0.5}
              value={state.tempo * 100}
              onChange={(e) =>
                setState((p) => ({ ...p, tempo: Number(e.target.value) / 100 }))
              }
              className="w-full"
            />
            <div className="grid grid-cols-2 gap-1 pt-1">
              <button
                type="button"
                onClick={() => seekDeck(which, state.currentTime - 0.12)}
                className="h-6 rounded text-[10px] font-mono oc-btn-secondary"
                title="Nudge Back"
              >
                -Nudge
              </button>
              <button
                type="button"
                onClick={() => seekDeck(which, state.currentTime + 0.12)}
                className="h-6 rounded text-[10px] font-mono oc-btn-secondary"
                title="Nudge Forward"
              >
                +Nudge
              </button>
            </div>
          </div>
        </div>

        {/* Transport, Hot Cues & Beat Loops */}
        <div className="space-y-2.5">
          {/* Primary Play / Cue Transport */}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              disabled={!asset}
              onClick={() => toggleDeckPlay(which)}
              style={{
                backgroundColor: state.playing ? accent : undefined,
                color: state.playing ? '#05070a' : undefined,
              }}
              className={`col-span-2 h-8 rounded-md text-xs font-mono font-bold transition-colors disabled:opacity-35 ${
                state.playing ? '' : 'oc-btn-primary'
              }`}
            >
              {state.playing ? 'PAUSE' : 'PLAY'}
            </button>
            <button
              type="button"
              disabled={!asset}
              onClick={() => {
                const el = which === 'A' ? audioARef.current : audioBRef.current;
                el?.pause();
                seekDeck(which, 0);
                setState((p) => ({ ...p, playing: false }));
              }}
              className="h-8 rounded-md text-xs font-mono font-semibold oc-btn-secondary disabled:opacity-35"
            >
              CUE
            </button>
          </div>

          {/* 4 Tactile Hot Cue Pads */}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px]">
              <span style={{ color: 'var(--oc-muted)' }} className="font-mono">
                HOT CUES
              </span>
              <span style={{ color: 'var(--oc-subtle)' }} className="font-mono">
                {clearCueMode ? 'Click pad to clear' : 'Right-click to clear'}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {state.hotCues.map((cueSec, idx) => (
                <button
                  key={idx}
                  type="button"
                  disabled={!asset}
                  onClick={() => handleHotCue(which, idx)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    handleHotCue(which, idx, true);
                  }}
                  style={{
                    borderColor: cueSec !== null ? '#10b981' : 'var(--oc-border)',
                    backgroundColor:
                      cueSec !== null ? 'rgba(16, 185, 129, 0.14)' : 'var(--oc-elevated)',
                  }}
                  className="h-7 rounded border text-[10px] font-mono font-semibold disabled:opacity-35"
                >
                  {cueSec !== null ? formatDeckClock(cueSec).slice(0, 5) : `C${idx + 1}`}
                </button>
              ))}
            </div>
          </div>

          {/* Beat Loop Strip */}
          <div className="space-y-1">
            <span style={{ color: 'var(--oc-muted)' }} className="block text-[10px] font-mono">
              BEAT LOOP
            </span>
            <div className="grid grid-cols-6 gap-1">
              {[0.5, 1, 2, 4, 8].map((sec) => {
                const isLoopingThis =
                  state.loopStart !== null &&
                  state.loopEnd !== null &&
                  Math.abs(state.loopEnd - state.loopStart - sec) < 0.08;
                return (
                  <button
                    key={sec}
                    type="button"
                    disabled={!asset}
                    onClick={() => handleBeatLoop(which, isLoopingThis ? null : sec)}
                    style={{
                      borderColor: isLoopingThis ? accent : 'var(--oc-border)',
                      backgroundColor: isLoopingThis ? `${accent}26` : 'transparent',
                    }}
                    className="h-6 rounded border text-[10px] font-mono oc-btn-ghost disabled:opacity-35"
                  >
                    {sec === 0.5 ? '1/2' : `${sec}s`}
                  </button>
                );
              })}
              <button
                type="button"
                disabled={state.loopStart === null}
                onClick={() => handleBeatLoop(which, null)}
                className="h-6 rounded text-[10px] font-mono oc-btn-secondary disabled:opacity-30"
              >
                EXIT
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col overflow-y-auto px-5 py-4 gap-3.5">
      {/* Hidden CORS-Ready Audio Elements for Web Audio DSP Routing */}
      <audio
        ref={audioARef}
        crossOrigin="anonymous"
        preload="auto"
        src={assetA ? resolveBackendMediaUrl(assetA.stream_url) || undefined : undefined}
        onEnded={() => setDeckA((p) => ({ ...p, playing: false }))}
      />
      <audio
        ref={audioBRef}
        crossOrigin="anonymous"
        preload="auto"
        src={assetB ? resolveBackendMediaUrl(assetB.stream_url) || undefined : undefined}
        onEnded={() => setDeckB((p) => ({ ...p, playing: false }))}
      />

      {/* Top DJ Studio Command Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-sm font-semibold tracking-tight">DJ Place · Dual-Deck Console</h1>
            {statusNotice && (
              <span
                style={{
                  backgroundColor: 'var(--oc-accent-soft)',
                  color: 'var(--oc-accent)',
                }}
                className="px-2 py-0.5 rounded text-[11px] font-mono"
              >
                {statusNotice}
              </span>
            )}
          </div>
          <p style={{ color: 'var(--oc-muted)' }} className="text-[11.5px]">
            Mix tracks or Demucs Vocal/Instrumental stems live with 3-Band EQ, Filter Sweeps, FX
            Pads, and Live Set Recording.
          </p>
        </div>

        {/* Live Mix Recorder + FFmpeg Studio Automix Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={importingTrack}
            onClick={handleImportTrackFile}
            className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary"
          >
            {importingTrack ? 'Loading...' : 'Import Audio'}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="audio/*,video/*"
            onChange={handleBrowserUpload}
            className="hidden"
          />

          <div className="oc-segmented">
            <button
              type="button"
              data-active={automixMode === 'crossfade'}
              onClick={() => setAutomixMode('crossfade')}
              className="oc-segmented-item h-7 px-2.5 text-[11px]"
            >
              Crossfade
            </button>
            <button
              type="button"
              data-active={automixMode === 'mashup'}
              onClick={() => setAutomixMode('mashup')}
              className="oc-segmented-item h-7 px-2.5 text-[11px]"
            >
              Stem Mashup
            </button>
          </div>

          <button
            type="button"
            disabled={!assetA || !assetB || renderingAutomix}
            onClick={handleRenderAutomix}
            className="h-7 px-3 rounded-md text-[11px] font-medium oc-btn-secondary disabled:opacity-35"
            title="Render instant mastered MP3 of Deck A + Deck B via FFmpeg"
          >
            {renderingAutomix ? 'Mastering...' : 'Render Automix'}
          </button>

          <button
            type="button"
            disabled={savingRecording}
            onClick={handleToggleMixRecording}
            className={`h-7 px-3.5 rounded-md text-[11px] font-mono font-semibold transition-colors ${
              isRecordingMix
                ? 'bg-rose-500 text-white'
                : 'oc-btn-primary'
            }`}
          >
            {savingRecording
              ? 'Saving WAV...'
              : isRecordingMix
                ? `STOP REC · ${formatDuration(recordSeconds)}`
                : 'REC LIVE MIX'}
          </button>

          {lastSavedMixAsset && (
            <button
              type="button"
              onClick={() => onSendAssetToEditor(lastSavedMixAsset.id)}
              className="h-7 px-3 rounded-md text-[11px] font-semibold border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
            >
              Use Mix in Editor Place
            </button>
          )}
        </div>
      </div>

      {/* Stacked Dual-Deck Phase Waveforms */}
      <div className="space-y-1.5">
        <DeckWaveformBar
          deckCode="A"
          accent="#06b6d4"
          trackName={assetA?.name || 'Empty Deck A'}
          peaks={peaksA}
          currentTime={deckA.currentTime}
          duration={deckA.duration}
          hotCues={deckA.hotCues}
          loopStart={deckA.loopStart}
          loopEnd={deckA.loopEnd}
          onSeek={(s) => seekDeck('A', s)}
        />
        <DeckWaveformBar
          deckCode="B"
          accent="#f59e0b"
          trackName={assetB?.name || 'Empty Deck B'}
          peaks={peaksB}
          currentTime={deckB.currentTime}
          duration={deckB.duration}
          hotCues={deckB.hotCues}
          loopStart={deckB.loopStart}
          loopEnd={deckB.loopEnd}
          onSeek={(s) => seekDeck('B', s)}
        />
      </div>

      {/* Main 3-Column DJ Hardware Console: Deck A | Master Mixer | Deck B */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
        {/* Left: Deck A */}
        <div className="lg:col-span-4">
          {renderDeckUnit('A', assetA, deckA, setDeckA, '#06b6d4', onChangeDeckA)}
        </div>

        {/* Center: 2-Channel Isolator EQ + VU Meter Bridge + Crossfader + Synth FX Pads */}
        <div className="lg:col-span-4 oc-panel rounded-lg p-4 flex flex-col justify-between gap-3.5">
          {/* Top Mixer Header */}
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-mono font-semibold">MASTER MIXER</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setClearCueMode((v) => !v)}
                style={{
                  borderColor: clearCueMode ? '#f43f5e' : 'var(--oc-border)',
                  color: clearCueMode ? '#fda4af' : 'var(--oc-muted)',
                }}
                className="h-5 px-2 rounded border text-[10px] font-mono"
              >
                {clearCueMode ? 'CLEAR CUE: ON' : 'CLEAR CUE'}
              </button>
              <div className="oc-segmented">
                <button
                  type="button"
                  data-active={xfadeCurve === 'blend'}
                  onClick={() => setXfadeCurve('blend')}
                  className="oc-segmented-item h-5 px-2 text-[10px]"
                >
                  Blend
                </button>
                <button
                  type="button"
                  data-active={xfadeCurve === 'cut'}
                  onClick={() => setXfadeCurve('cut')}
                  className="oc-segmented-item h-5 px-2 text-[10px]"
                >
                  Cut
                </button>
              </div>
            </div>
          </div>

          {/* 3-Band EQ + Filter Sweep + Center Segmented LED VU Meters */}
          <div className="grid grid-cols-11 gap-2 items-center">
            {/* Channel A EQ & Filter */}
            <div className="col-span-4 space-y-2">
              {(
                [
                  { key: 'eqHigh', killKey: 'killHigh', lbl: 'HI' },
                  { key: 'eqMid', killKey: 'killMid', lbl: 'MID' },
                  { key: 'eqLow', killKey: 'killLow', lbl: 'LOW' },
                ] as const
              ).map((band) => (
                <div key={band.lbl} className="space-y-0.5">
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span style={{ color: 'var(--oc-muted)' }}>{band.lbl}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDeckA((p) => ({ ...p, [band.killKey]: !p[band.killKey] }))
                      }
                      style={{
                        backgroundColor: deckA[band.killKey] ? '#f43f5e' : 'transparent',
                        color: deckA[band.killKey] ? '#fff' : 'var(--oc-subtle)',
                        borderColor: deckA[band.killKey] ? '#f43f5e' : 'var(--oc-border)',
                      }}
                      className="px-1 rounded border text-[9px]"
                    >
                      KILL
                    </button>
                  </div>
                  <input
                    type="range"
                    min={-24}
                    max={12}
                    value={deckA[band.key]}
                    onDoubleClick={() => setDeckA((p) => ({ ...p, [band.key]: 0 }))}
                    onChange={(e) =>
                      setDeckA((p) => ({ ...p, [band.key]: Number(e.target.value) }))
                    }
                    className="w-full"
                  />
                </div>
              ))}

              {/* Bi-Directional Filter Sweep A */}
              <div className="space-y-0.5 pt-0.5">
                <div className="flex justify-between text-[9.5px] font-mono">
                  <span className="text-cyan-400">FILTER</span>
                  <button
                    type="button"
                    onClick={() => setDeckA((p) => ({ ...p, filterSweep: 0 }))}
                    style={{ color: 'var(--oc-subtle)' }}
                  >
                    {deckA.filterSweep < -2
                      ? 'LPF'
                      : deckA.filterSweep > 2
                        ? 'HPF'
                        : '0'}
                  </button>
                </div>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  value={deckA.filterSweep}
                  onChange={(e) =>
                    setDeckA((p) => ({ ...p, filterSweep: Number(e.target.value) }))
                  }
                  className="w-full"
                />
              </div>
            </div>

            {/* Center 4-Column Live LED VU Meter Bridge */}
            <div className="col-span-3 flex items-center justify-center gap-1.5">
              <LedMeterColumn level={meters.a} label="A" accent="#06b6d4" />
              <LedMeterColumn level={meters.mstL} label="L" accent="#10b981" />
              <LedMeterColumn level={meters.mstR} label="R" accent="#10b981" />
              <LedMeterColumn level={meters.b} label="B" accent="#f59e0b" />
            </div>

            {/* Channel B EQ & Filter */}
            <div className="col-span-4 space-y-2">
              {(
                [
                  { key: 'eqHigh', killKey: 'killHigh', lbl: 'HI' },
                  { key: 'eqMid', killKey: 'killMid', lbl: 'MID' },
                  { key: 'eqLow', killKey: 'killLow', lbl: 'LOW' },
                ] as const
              ).map((band) => (
                <div key={band.lbl} className="space-y-0.5">
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span style={{ color: 'var(--oc-muted)' }}>{band.lbl}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setDeckB((p) => ({ ...p, [band.killKey]: !p[band.killKey] }))
                      }
                      style={{
                        backgroundColor: deckB[band.killKey] ? '#f43f5e' : 'transparent',
                        color: deckB[band.killKey] ? '#fff' : 'var(--oc-subtle)',
                        borderColor: deckB[band.killKey] ? '#f43f5e' : 'var(--oc-border)',
                      }}
                      className="px-1 rounded border text-[9px]"
                    >
                      KILL
                    </button>
                  </div>
                  <input
                    type="range"
                    min={-24}
                    max={12}
                    value={deckB[band.key]}
                    onDoubleClick={() => setDeckB((p) => ({ ...p, [band.key]: 0 }))}
                    onChange={(e) =>
                      setDeckB((p) => ({ ...p, [band.key]: Number(e.target.value) }))
                    }
                    className="w-full"
                  />
                </div>
              ))}

              {/* Bi-Directional Filter Sweep B */}
              <div className="space-y-0.5 pt-0.5">
                <div className="flex justify-between text-[9.5px] font-mono">
                  <span className="text-amber-400">FILTER</span>
                  <button
                    type="button"
                    onClick={() => setDeckB((p) => ({ ...p, filterSweep: 0 }))}
                    style={{ color: 'var(--oc-subtle)' }}
                  >
                    {deckB.filterSweep < -2
                      ? 'LPF'
                      : deckB.filterSweep > 2
                        ? 'HPF'
                        : '0'}
                  </button>
                </div>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  value={deckB.filterSweep}
                  onChange={(e) =>
                    setDeckB((p) => ({ ...p, filterSweep: Number(e.target.value) }))
                  }
                  className="w-full"
                />
              </div>
            </div>
          </div>

          {/* Channel Faders + Crossfader + Auto-Glide */}
          <div
            style={{ borderTop: '1px solid var(--oc-border)' }}
            className="pt-2.5 space-y-2.5"
          >
            <div className="grid grid-cols-3 gap-2.5 text-[10px] font-mono">
              <div>
                <div className="flex justify-between mb-0.5">
                  <span className="text-cyan-400">VOL A</span>
                  <span>{Math.round(deckA.volume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={125}
                  value={Math.round(deckA.volume * 100)}
                  onChange={(e) =>
                    setDeckA((p) => ({ ...p, volume: Number(e.target.value) / 100 }))
                  }
                  className="w-full"
                />
              </div>

              <div>
                <div className="flex justify-between mb-0.5">
                  <span style={{ color: 'var(--oc-muted)' }}>MASTER</span>
                  <span>{Math.round(masterVolume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={130}
                  value={Math.round(masterVolume * 100)}
                  onChange={(e) => setMasterVolume(Number(e.target.value) / 100)}
                  className="w-full"
                />
              </div>

              <div>
                <div className="flex justify-between mb-0.5">
                  <span className="text-amber-400">VOL B</span>
                  <span>{Math.round(deckB.volume * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={125}
                  value={Math.round(deckB.volume * 100)}
                  onChange={(e) =>
                    setDeckB((p) => ({ ...p, volume: Number(e.target.value) / 100 }))
                  }
                  className="w-full"
                />
              </div>
            </div>

            {/* Crossfader Rail */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono">
                <button
                  type="button"
                  onClick={() => handleAutoCrossfade(-1)}
                  className="px-1.5 py-0.5 rounded oc-btn-secondary text-cyan-400"
                  title="Smooth 4s auto-glide to Deck A"
                >
                  ← Glide A
                </button>
                <button
                  type="button"
                  onClick={() => setCrossfader(0)}
                  style={{ color: 'var(--oc-muted)' }}
                  className="hover:underline"
                >
                  CROSSFADER
                </button>
                <button
                  type="button"
                  onClick={() => handleAutoCrossfade(1)}
                  className="px-1.5 py-0.5 rounded oc-btn-secondary text-amber-400"
                  title="Smooth 4s auto-glide to Deck B"
                >
                  Glide B →
                </button>
              </div>
              <input
                type="range"
                min={-100}
                max={100}
                value={Math.round(crossfader * 100)}
                onChange={(e) => setCrossfader(Number(e.target.value) / 100)}
                className="w-full"
              />
            </div>
          </div>

          {/* 8-Pad Performance Synth FX Bank */}
          <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-2.5 space-y-1.5">
            <span style={{ color: 'var(--oc-muted)' }} className="block text-[10px] font-mono">
              PERFORMANCE SYNTH FX PADS
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {FX_PADS.map((pad) => (
                <button
                  key={pad.id}
                  type="button"
                  onMouseDown={() => triggerSynthFx(pad.id)}
                  className="h-9 rounded-md border px-1.5 flex flex-col items-start justify-center oc-btn-secondary active:scale-95 transition-transform"
                >
                  <span
                    style={{ color: 'var(--oc-accent)' }}
                    className="text-[8.5px] font-mono font-bold leading-none"
                  >
                    {pad.code}
                  </span>
                  <span className="text-[10px] font-medium truncate w-full text-left mt-0.5">
                    {pad.label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right: Deck B */}
        <div className="lg:col-span-4">
          {renderDeckUnit('B', assetB, deckB, setDeckB, '#f59e0b', onChangeDeckB)}
        </div>
      </div>

      {/* 16-Step Synthesized Drum & Beat Sequencer */}
      <div className="oc-panel rounded-lg p-3.5 space-y-2.5 shrink-0 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-mono font-semibold text-[11px]">16-STEP BEAT SEQUENCER</span>

            <button
              type="button"
              onClick={() => {
                if (!seqPlaying) {
                  seqStepRef.current = 0;
                  setSeqStep(0);
                }
                setSeqPlaying((p) => !p);
              }}
              className={`h-7 px-3 rounded-md text-[11px] font-mono font-semibold ${
                seqPlaying ? 'bg-emerald-500 text-black' : 'oc-btn-primary'
              }`}
            >
              {seqPlaying ? 'STOP BEAT' : 'PLAY BEAT'}
            </button>

            <div className="flex items-center gap-1.5">
              <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-mono">
                BPM
              </span>
              <input
                type="number"
                min={65}
                max={185}
                value={seqBpm}
                onChange={(e) => setSeqBpm(Math.max(65, Math.min(185, Number(e.target.value) || 120)))}
                className="w-16 h-7 px-2 rounded-md text-xs font-mono oc-input text-right"
              />
              <button
                type="button"
                onClick={() => setSeqBpm(Math.round(deckA.baseBpm * deckA.tempo))}
                className="h-7 px-2 rounded-md text-[10.5px] font-mono oc-btn-secondary"
                title="Lock Beat Sequencer BPM to Deck A"
              >
                Lock A
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <span style={{ color: 'var(--oc-muted)' }} className="text-[10.5px] font-mono">
                LVL
              </span>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(seqVolume * 100)}
                onChange={(e) => setSeqVolume(Number(e.target.value) / 100)}
                className="w-20"
              />
            </div>
          </div>

          {/* Genre Groove Presets */}
          <div className="flex items-center gap-1.5">
            {Object.entries(DRUM_PRESETS).map(([key, preset]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setSeqBpm(preset.bpm);
                  setSeqPattern({
                    kick: [...preset.pattern.kick],
                    snare: [...preset.pattern.snare],
                    hat: [...preset.pattern.hat],
                    clap: [...preset.pattern.clap],
                  });
                }}
                className="h-6 px-2 rounded text-[10.5px] font-medium oc-btn-secondary"
              >
                {preset.label}
              </button>
            ))}
            <button
              type="button"
              onClick={() =>
                setSeqPattern({
                  kick: makeSteps([]),
                  snare: makeSteps([]),
                  hat: makeSteps([]),
                  clap: makeSteps([]),
                })
              }
              className="h-6 px-2 rounded text-[10.5px] oc-btn-ghost"
            >
              Clear
            </button>
          </div>
        </div>

        {/* 4 Voices × 16 Steps Tactile Matrix */}
        <div className="space-y-1">
          {DRUM_ROWS.map((row) => (
            <div key={row.id} className="flex items-center gap-2">
              <button
                type="button"
                onMouseDown={() => triggerDrumVoice(row.id)}
                style={{ color: row.color }}
                className="w-14 text-left text-[10px] font-mono font-bold shrink-0 hover:opacity-80"
                title={`Audition ${row.label}`}
              >
                {row.label}
              </button>

              <div className="flex-1 grid grid-cols-16 gap-1" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
                {seqPattern[row.id].map((on, stepIdx) => {
                  const isCurrentStep = seqPlaying && seqStep === stepIdx;
                  const isDownbeat = stepIdx % 4 === 0;
                  return (
                    <button
                      key={stepIdx}
                      type="button"
                      onClick={() =>
                        setSeqPattern((prev) => {
                          const nextRow = [...prev[row.id]];
                          nextRow[stepIdx] = !nextRow[stepIdx];
                          return { ...prev, [row.id]: nextRow };
                        })
                      }
                      style={{
                        backgroundColor: on
                          ? row.color
                          : isDownbeat
                            ? 'rgba(255,255,255,0.08)'
                            : 'var(--oc-input)',
                        borderColor: isCurrentStep
                          ? '#ffffff'
                          : on
                            ? row.color
                            : 'var(--oc-border)',
                        opacity: on ? 0.95 : 1,
                      }}
                      className="h-5 rounded-[3px] border transition-colors"
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Viral Remix & Key Transpose Studio (Slowed + Reverb / Nightcore / Key Shift) */}
      <div className="oc-panel rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-mono font-semibold text-[11px]">REMIX & KEY LAB</span>

          <select
            value={remixSourceId || assetA?.id || lastSavedMixAsset?.id || ''}
            onChange={(e) => setRemixSourceId(e.target.value)}
            className="h-7 px-2 rounded-md text-xs oc-input max-w-[180px]"
          >
            {playableAssets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>

          <div className="oc-segmented">
            {(
              [
                { id: 'slowed_reverb', label: 'Slowed + Reverb' },
                { id: 'nightcore', label: 'Nightcore' },
                { id: 'bass_boost', label: 'Bass Boost' },
                { id: 'vocal_echo', label: 'Dub Echo' },
                { id: 'custom', label: 'Key Shift' },
              ] as Array<{ id: DJRemixStyle; label: string }>
            ).map((rx) => (
              <button
                key={rx.id}
                type="button"
                data-active={remixStyle === rx.id}
                onClick={() => setRemixStyle(rx.id)}
                className="oc-segmented-item h-7 px-2.5 text-[11px]"
              >
                {rx.label}
              </button>
            ))}
          </div>

          {remixStyle === 'custom' && (
            <div className="flex items-center gap-2">
              <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-mono">
                {remixSemitones >= 0 ? `+${remixSemitones} st` : `${remixSemitones} st`}
              </span>
              <input
                type="range"
                min={-8}
                max={8}
                step={1}
                value={remixSemitones}
                onChange={(e) => setRemixSemitones(Number(e.target.value))}
                className="w-24"
              />
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={playableAssets.length === 0 || renderingRemix}
            onClick={handleRenderRemixFx}
            className="h-7 px-3.5 rounded-md text-[11px] font-semibold oc-btn-primary disabled:opacity-35"
          >
            {renderingRemix ? 'Mastering...' : 'Render Remix MP3'}
          </button>

          {lastRemixAsset && (
            <>
              <button
                type="button"
                onClick={() => onChangeDeckA(lastRemixAsset.id)}
                className="h-7 px-2.5 rounded-md text-[11px] font-mono oc-btn-secondary text-cyan-400"
              >
                Load A
              </button>
              <button
                type="button"
                onClick={() => onSendAssetToEditor(lastRemixAsset.id)}
                className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary text-emerald-400"
              >
                Editor →
              </button>
            </>
          )}
        </div>
      </div>

      {/* MP4 Music Spectrum Visualizer Video Generator */}
      <div className="oc-panel rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-mono font-semibold text-[11px]">MP4 VISUALIZER</span>

          <select
            value={vizSourceId || lastSavedMixAsset?.id || assetA?.id || ''}
            onChange={(e) => setVizSourceId(e.target.value)}
            className="h-7 px-2 rounded-md text-xs oc-input max-w-[180px]"
          >
            {playableAssets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>

          <div className="oc-segmented">
            {(
              [
                { id: 'spectrum_bars', label: 'Spectrum' },
                { id: 'center_wave', label: 'Waveform' },
                { id: 'vectorscope', label: 'Scope' },
              ] as Array<{ id: DJVisualizerStyle; label: string }>
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                data-active={vizStyle === st.id}
                onClick={() => setVizStyle(st.id)}
                className="oc-segmented-item h-7 px-2.5 text-[11px]"
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="oc-segmented">
            {(['16:9', '9:16', '1:1'] as AspectRatio[]).map((ar) => (
              <button
                key={ar}
                type="button"
                data-active={vizAspect === ar}
                onClick={() => setVizAspect(ar)}
                className="oc-segmented-item h-7 px-2 font-mono text-[10.5px]"
              >
                {ar}
              </button>
            ))}
          </div>

          <input
            type="color"
            value={vizAccent}
            onChange={(e) => setVizAccent(e.target.value)}
            title="Spectrum Accent Color"
            className="w-7 h-7 rounded border-0 p-0 cursor-pointer bg-transparent"
          />

          <input
            type="text"
            value={vizTitle}
            onChange={(e) => setVizTitle(e.target.value)}
            placeholder="Optional Title Banner..."
            className="h-7 w-40 px-2.5 rounded-md text-xs oc-input"
          />

          {imageAssets.length > 0 && (
            <select
              value={vizBgImageId}
              onChange={(e) => setVizBgImageId(e.target.value)}
              className="h-7 px-2 rounded-md text-xs oc-input max-w-[140px]"
            >
              <option value="">Dark Backdrop</option>
              {imageAssets.map((img) => (
                <option key={img.id} value={img.id}>
                  Cover: {img.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={playableAssets.length === 0 || renderingViz}
            onClick={handleRenderVisualizerVideo}
            className="h-7 px-3.5 rounded-md text-[11px] font-semibold oc-btn-primary disabled:opacity-35"
          >
            {renderingViz ? 'Rendering MP4...' : 'Export Visualizer MP4'}
          </button>

          {lastVizVideoAsset && (
            <button
              type="button"
              onClick={() => onSendAssetToEditor(lastVizVideoAsset.id)}
              className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary text-emerald-400"
            >
              Open Video in Editor →
            </button>
          )}
        </div>
      </div>

      {/* Bottom DJ Crate / Media Library Quick-Loader */}
      <div className="oc-panel rounded-lg overflow-hidden shrink-0">
        <div
          style={{ borderBottom: '1px solid var(--oc-border)' }}
          className="h-8 px-4 flex items-center justify-between text-xs"
        >
          <span className="font-medium">
            Track Crate & Stems{' '}
            <span style={{ color: 'var(--oc-muted)' }} className="font-mono text-[11px]">
              ({playableAssets.length})
            </span>
          </span>
          <span style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
            Load any song, downloaded audio, or Demucs Vocals/Instrumental stem onto Deck A or B
          </span>
        </div>

        {playableAssets.length === 0 ? (
          <div style={{ color: 'var(--oc-muted)' }} className="p-4 text-center text-xs">
            No audio or video tracks in Media Bin yet — click Import Audio above or download songs
            in Downloader.
          </div>
        ) : (
          <div
            className="max-h-40 overflow-y-auto divide-y"
            style={{ borderColor: 'var(--oc-border)' }}
          >
            {playableAssets.map((item) => {
              const onA = item.id === deckAAssetId;
              const onB = item.id === deckBAssetId;
              return (
                <div
                  key={item.id}
                  style={{ borderColor: 'var(--oc-border)' }}
                  className="px-4 py-2 flex items-center justify-between gap-3 text-xs hover:bg-[var(--oc-hover)]"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      style={{ color: 'var(--oc-muted)' }}
                      className="font-mono text-[10px] uppercase w-11 shrink-0"
                    >
                      {item.media_type}
                    </span>
                    <span className="font-medium truncate">{item.name}</span>
                    {onA && (
                      <span className="px-1.5 py-0.2 rounded text-[9.5px] font-mono bg-cyan-500/20 text-cyan-400">
                        DECK A
                      </span>
                    )}
                    {onB && (
                      <span className="px-1.5 py-0.2 rounded text-[9.5px] font-mono bg-amber-500/20 text-amber-400">
                        DECK B
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      style={{ color: 'var(--oc-muted)' }}
                      className="font-mono text-[11px] tabular-nums mr-1"
                    >
                      {formatDuration(item.duration)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onChangeDeckA(item.id)}
                      className="h-6 px-2 rounded text-[10.5px] font-mono oc-btn-secondary text-cyan-400"
                    >
                      Load A
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeDeckB(item.id)}
                      className="h-6 px-2 rounded text-[10.5px] font-mono oc-btn-secondary text-amber-400"
                    >
                      Load B
                    </button>
                    <button
                      type="button"
                      onClick={() => onSendAssetToEditor(item.id)}
                      className="h-6 px-2 rounded text-[10.5px] oc-btn-ghost"
                      title="Open in Editor Place"
                    >
                      Editor →
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
