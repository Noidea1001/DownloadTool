import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, resolveBackendMediaUrl } from '../services/api';
import type {
  AspectRatio,
  AudioSeparateTask,
  ExportTask,
  FramingMode,
  MediaAsset,
  MotionPresetId,
  ProjectState,
  ProjectSummary,
  SubtitleCue,
  SubtitleStyle,
  SystemStatus,
  TimelineClip,
  TimelineMarker,
  TitleOverlay,
  TrackKind,
  TranscribeTask,
  TransitionType,
  VisualFilterId,
} from '../types';
import { formatBytes, formatDuration, formatTimecode } from '../utils/formatters';
import { ExportModal } from './ExportModal';
import { computeClipPreviewStyles, FiltersPanel } from './FiltersPanel';
import { DEFAULT_SUBTITLE_STYLE, SubtitlesPanel } from './SubtitlesPanel';
import { Switch } from './Switch';
import { getClipTimelineDuration, TimelinePanel } from './TimelinePanel';
import { TitlesPanel } from './TitlesPanel';
import { VoiceAudioPanel } from './VoiceAudioPanel';

type RightStudioTab = 'inspector' | 'filters' | 'titles' | 'audio' | 'captions';
type MonitorGuideMode = 'off' | 'grid' | 'safe';

interface EditorStudioProps {
  mediaAssets: MediaAsset[];
  selectedBinAssetId: string | null;
  onSelectBinAsset: (assetId: string | null) => void;
  onAssetsImported: (assets: MediaAsset[]) => void;
  onAssetDeleted: (assetId: string) => void;
  systemStatus: SystemStatus | null;
  exportTasks: ExportTask[];
  onExportTaskUpsert: (task: ExportTask) => void;
  transcribeTasks: TranscribeTask[];
  onTranscribeTaskUpsert: (task: TranscribeTask) => void;
  audioSepTasks: AudioSeparateTask[];
  onAudioSepTaskUpsert: (task: AudioSeparateTask) => void;
  onSendToDjDeck?: (assetId: string) => void;
  onOpenDjPlace?: () => void;
}

function makeId(prefix = 'c'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

const AUTOSAVE_STORAGE_KEY = 'omnicut.autosave.project.v2';

function loadInitialProjectState(): ProjectState {
  try {
    const raw = localStorage.getItem(AUTOSAVE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as ProjectState;
      if (parsed && parsed.id && Array.isArray(parsed.clips)) {
        return {
          ...createBlankProject(),
          ...parsed,
          titles: parsed.titles || [],
          subtitles: parsed.subtitles || [],
          markers: parsed.markers || [],
        };
      }
    }
  } catch {
    // ignore corrupt draft
  }
  return createBlankProject();
}
function hexToRgba(hex: string, opacity: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(0,0,0,${opacity})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

function createBlankProject(): ProjectState {
  return {
    id: makeId('proj'),
    name: 'Untitled Sequence',
    aspect_ratio: '16:9',
    framing_mode: 'fit',
    fps: 30,
    clips: [],
    titles: [],
    subtitles: [],
    markers: [],
    subtitle_style: { ...DEFAULT_SUBTITLE_STYLE },
    burn_subtitles: true,
    normalize_loudness: false,
    auto_duck_music: false,
    in_point_sec: null,
    out_point_sec: null,
    updated_at: 0,
  };
}

export const EditorStudio: React.FC<EditorStudioProps> = ({
  mediaAssets,
  selectedBinAssetId,
  onSelectBinAsset,
  onAssetsImported,
  onAssetDeleted,
  systemStatus,
  exportTasks,
  onExportTaskUpsert,
  transcribeTasks,
  onTranscribeTaskUpsert,
  audioSepTasks,
  onAudioSepTaskUpsert,
  onSendToDjDeck,
  onOpenDjPlace,
}) => {
  const [project, setProjectRaw] = useState<ProjectState>(loadInitialProjectState);
  const [undoStack, setUndoStack] = useState<ProjectState[]>([]);
  const [redoStack, setRedoStack] = useState<ProjectState[]>([]);
  const lastHistoryPushTsRef = useRef<number>(0);

  const commitProjectChange = useCallback(
    (updater: (prev: ProjectState) => ProjectState, skipHistory = false) => {
      setProjectRaw((prev) => {
        const next = updater(prev);
        if (next === prev) return prev;
        if (!skipHistory) {
          const now = performance.now();
          if (now - lastHistoryPushTsRef.current > 300) {
            setUndoStack((stack) => [...stack.slice(-49), prev]);
            lastHistoryPushTsRef.current = now;
          }
          setRedoStack([]);
        }
        return next;
      });
    },
    []
  );

  const handleUndo = useCallback(() => {
    setUndoStack((stack) => {
      if (stack.length === 0) return stack;
      const previous = stack[stack.length - 1];
      setProjectRaw((curr) => {
        setRedoStack((r) => [...r.slice(-49), curr]);
        return previous;
      });
      return stack.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((stack) => {
      if (stack.length === 0) return stack;
      const restored = stack[stack.length - 1];
      setProjectRaw((curr) => {
        setUndoStack((u) => [...u.slice(-49), curr]);
        return restored;
      });
      return stack.slice(0, -1);
    });
  }, []);

  const [savedProjects, setSavedProjects] = useState<ProjectSummary[]>([]);
  const [savingProject, setSavingProject] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<RightStudioTab>('inspector');
  const [binFilterQuery, setBinFilterQuery] = useState<string>('');
  const [guideMode, setGuideMode] = useState<MonitorGuideMode>('off');
  const [showScopes, setShowScopes] = useState<boolean>(false);
  const jsonImportRef = useRef<HTMLInputElement | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedTitleId, setSelectedTitleId] = useState<string | null>(null);
  const [draggingMonitorTitleId, setDraggingMonitorTitleId] = useState<string | null>(null);
  const [draggingPipClipId, setDraggingPipClipId] = useState<string | null>(null);
  const [draggingBlurClipId, setDraggingBlurClipId] = useState<string | null>(null);

  const [playhead, setPlayhead] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [exportModalOpen, setExportModalOpen] = useState<boolean>(false);
  const [activeExportTaskId, setActiveExportTaskId] = useState<string | null>(null);
  const [activeTranscribeId, setActiveTranscribeId] = useState<string | null>(null);
  const appliedTranscribeIdsRef = useRef<Set<string>>(new Set());

  const [cuttingSilence, setCuttingSilence] = useState(false);
  const [silenceNotice, setSilenceNotice] = useState<string | null>(null);
  const [detectingScenes, setDetectingScenes] = useState(false);
  const [sceneNotice, setSceneNotice] = useState<string | null>(null);
  const [detectingBeats, setDetectingBeats] = useState(false);
  const [beatNotice, setBeatNotice] = useState<string | null>(null);
  const [freezingFrame, setFreezingFrame] = useState(false);
  const [capturingSnap, setCapturingSnap] = useState(false);
  const [snapNotice, setSnapNotice] = useState<string | null>(null);

  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [importingFiles, setImportingFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const programVideoRef = useRef<HTMLVideoElement | null>(null);
  const blurBgVideoRef = useRef<HTMLVideoElement | null>(null);
  const pipVideoRef = useRef<HTMLVideoElement | null>(null);
  const audioElementsRef = useRef<Record<string, HTMLAudioElement>>({});
  const playheadRef = useRef<number>(0);
  playheadRef.current = playhead;

  const assetsById = useMemo(() => {
    const map: Record<string, MediaAsset> = {};
    for (const a of mediaAssets) map[a.id] = a;
    return map;
  }, [mediaAssets]);

  const filteredMediaAssets = useMemo(() => {
    const q = binFilterQuery.trim().toLowerCase();
    if (!q) return mediaAssets;
    return mediaAssets.filter(
      (a) => a.name.toLowerCase().includes(q) || a.media_type.toLowerCase().includes(q)
    );
  }, [binFilterQuery, mediaAssets]);

  const sequenceDuration = useMemo(() => {
    const maxClipEnd =
      project.clips.length > 0
        ? Math.max(...project.clips.map((c) => c.timeline_start + getClipTimelineDuration(c)))
        : 0;
    const maxTitleEnd =
      project.titles.length > 0
        ? Math.max(...project.titles.map((t) => t.timeline_start + t.duration))
        : 0;
    const maxSubEnd =
      project.subtitles.length > 0 ? Math.max(...project.subtitles.map((s) => s.end)) : 0;
    return Math.max(maxClipEnd, maxTitleEnd, maxSubEnd);
  }, [project.clips, project.subtitles, project.titles]);

  const selectedClip = useMemo(
    () => project.clips.find((c) => c.id === selectedClipId) ?? null,
    [project.clips, selectedClipId]
  );

  const selectedTitle = useMemo(
    () => project.titles.find((t) => t.id === selectedTitleId) ?? null,
    [project.titles, selectedTitleId]
  );

  const videoClipCount = useMemo(
    () => project.clips.filter((c) => c.track === 'video' || c.track === 'overlay').length,
    [project.clips]
  );

  const activeExportTask = useMemo(
    () => exportTasks.find((t) => t.task_id === activeExportTaskId) ?? exportTasks[0] ?? null,
    [activeExportTaskId, exportTasks]
  );

  const activeTranscribeTask = useMemo(
    () =>
      transcribeTasks.find((t) => t.task_id === activeTranscribeId) ?? transcribeTasks[0] ?? null,
    [activeTranscribeId, transcribeTasks]
  );

  useEffect(() => {
    if (!activeTranscribeId) return;
    const match = transcribeTasks.find((t) => t.task_id === activeTranscribeId);
    if (
      match &&
      match.status === 'completed' &&
      !appliedTranscribeIdsRef.current.has(match.task_id)
    ) {
      appliedTranscribeIdsRef.current.add(match.task_id);
      commitProjectChange((prev) => ({
        ...prev,
        subtitles: match.cues,
      }));
    }
  }, [activeTranscribeId, commitProjectChange, transcribeTasks]);

  const refreshProjectsList = useCallback(async () => {
    try {
      const list = await api.listProjects();
      setSavedProjects(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    refreshProjectsList();
  }, [refreshProjectsList]);

  // Continuous Local Auto-Save Draft Protection
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(AUTOSAVE_STORAGE_KEY, JSON.stringify(project));
      } catch {
        // ignore quota errors
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [project]);

  const handleExportProjectJson = () => {
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const urlObj = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = (project.name || 'OmniCut_Project').replace(/[^a-zA-Z0-9_-]/g, '_');
    a.href = urlObj;
    a.download = `${safeName}.omnicut.json`;
    a.click();
    URL.revokeObjectURL(urlObj);
  };

  const handleImportProjectJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as ProjectState;
        if (parsed && Array.isArray(parsed.clips)) {
          setIsPlaying(false);
          setProjectRaw({
            ...createBlankProject(),
            ...parsed,
            titles: parsed.titles || [],
            subtitles: parsed.subtitles || [],
            markers: parsed.markers || [],
          });
          setUndoStack([]);
          setRedoStack([]);
          setPlayhead(0);
          setSaveNotice('Loaded JSON');
          window.setTimeout(() => setSaveNotice(null), 2200);
        }
      } catch {
        // ignore invalid file
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Live RGB & Luma Histogram Scope Sampler (Resolve-style reference scope)
  useEffect(() => {
    if (!showScopes) return;
    const offscreen = document.createElement('canvas');
    offscreen.width = 96;
    offscreen.height = 54;
    const offCtx = offscreen.getContext('2d', { willReadFrequently: true });

    const sampleScope = () => {
      const dst = scopeCanvasRef.current;
      const vid = programVideoRef.current;
      if (!dst || !offCtx) return;
      const dCtx = dst.getContext('2d');
      if (!dCtx) return;

      dCtx.clearRect(0, 0, dst.width, dst.height);
      dCtx.fillStyle = 'rgba(7, 9, 13, 0.84)';
      dCtx.fillRect(0, 0, dst.width, dst.height);

      if (!vid || vid.readyState < 2) return;
      try {
        offCtx.drawImage(vid, 0, 0, 96, 54);
        const img = offCtx.getImageData(0, 0, 96, 54).data;
        const bins = 48;
        const histR = new Uint32Array(bins);
        const histG = new Uint32Array(bins);
        const histB = new Uint32Array(bins);

        for (let i = 0; i < img.length; i += 4) {
          histR[Math.min(bins - 1, (img[i] * bins) >> 8)] += 1;
          histG[Math.min(bins - 1, (img[i + 1] * bins) >> 8)] += 1;
          histB[Math.min(bins - 1, (img[i + 2] * bins) >> 8)] += 1;
        }

        let maxCount = 1;
        for (let b = 0; b < bins; b++) {
          maxCount = Math.max(maxCount, histR[b], histG[b], histB[b]);
        }

        const drawCurve = (arr: Uint32Array, stroke: string) => {
          dCtx.strokeStyle = stroke;
          dCtx.lineWidth = 1.3;
          dCtx.beginPath();
          for (let b = 0; b < bins; b++) {
            const x = (b / (bins - 1)) * dst.width;
            const y = dst.height - 3 - (arr[b] / maxCount) * (dst.height - 10);
            if (b === 0) dCtx.moveTo(x, y);
            else dCtx.lineTo(x, y);
          }
          dCtx.stroke();
        };

        drawCurve(histR, 'rgba(244, 63, 94, 0.88)');
        drawCurve(histG, 'rgba(16, 185, 129, 0.88)');
        drawCurve(histB, 'rgba(56, 189, 248, 0.92)');
      } catch {
        // ignore tainted frame
      }
    };

    sampleScope();
    const id = window.setInterval(sampleScope, 90);
    return () => clearInterval(id);
  }, [playhead, showScopes]);

  const activeVideoClip = useMemo(() => {
    const matches = project.clips.filter((c) => {
      if (c.track !== 'video') return false;
      const end = c.timeline_start + getClipTimelineDuration(c);
      return playhead >= c.timeline_start && playhead < end;
    });
    return matches.length > 0 ? matches[matches.length - 1] : null;
  }, [playhead, project.clips]);

  const activeVideoAsset = activeVideoClip ? assetsById[activeVideoClip.asset_id] ?? null : null;

  const activeOverlayClip = useMemo(() => {
    const matches = project.clips.filter((c) => {
      if (c.track !== 'overlay') return false;
      const end = c.timeline_start + getClipTimelineDuration(c);
      return playhead >= c.timeline_start && playhead < end;
    });
    return matches.length > 0 ? matches[matches.length - 1] : null;
  }, [playhead, project.clips]);

  const activeOverlayAsset = activeOverlayClip
    ? assetsById[activeOverlayClip.asset_id] ?? null
    : null;

  const activeClipVisualStyles = useMemo(() => {
    if (!activeVideoClip) {
      return {
        filterCss: 'none',
        opacity: 1,
        hasVignette: false,
        transformCss: 'none',
        flashWhiteAlpha: 0,
      };
    }
    const elapsed = Math.max(0, playhead - activeVideoClip.timeline_start);
    const dur = getClipTimelineDuration(activeVideoClip);
    const base = computeClipPreviewStyles(activeVideoClip, elapsed, dur);

    const transforms: string[] = [];
    const trType = activeVideoClip.transition_in || 'none';
    const trDur = Math.min(activeVideoClip.transition_duration ?? 0.45, dur * 0.75);
    let trOpacity = base.opacity;
    let flashWhiteAlpha = 0;

    if (trType !== 'none' && trDur > 0.04 && elapsed < trDur) {
      const p = Math.max(0, Math.min(1, elapsed / trDur));
      const inv = 1 - p;
      if (trType === 'dissolve' || trType === 'dip_black') {
        trOpacity *= p;
      } else if (trType === 'slide_left') {
        transforms.push(`translateX(${(inv * 100).toFixed(1)}%)`);
      } else if (trType === 'slide_right') {
        transforms.push(`translateX(-${(inv * 100).toFixed(1)}%)`);
      } else if (trType === 'slide_up') {
        transforms.push(`translateY(${(inv * 100).toFixed(1)}%)`);
      } else if (trType === 'flash_white') {
        flashWhiteAlpha = inv * 0.88;
      }
    }

    const z = activeVideoClip.zoom ?? 1;
    if (Math.abs(z - 1) > 0.01) transforms.push(`scale(${z.toFixed(2)})`);

    // Live 60fps Ken Burns Motion Preset interpolation
    const motion = activeVideoClip.motion_preset || 'none';
    if (motion !== 'none' && dur > 0.1) {
      const prog = Math.max(0, Math.min(1, elapsed / dur));
      if (motion === 'zoom_in') {
        transforms.push(`scale(${(1 + 0.16 * prog).toFixed(3)})`);
      } else if (motion === 'zoom_out') {
        transforms.push(`scale(${(1.16 - 0.16 * prog).toFixed(3)})`);
      } else if (motion === 'pan_left') {
        transforms.push(`scale(1.14) translateX(${(6.0 - 12.0 * prog).toFixed(2)}%)`);
      } else if (motion === 'pan_right') {
        transforms.push(`scale(1.14) translateX(${(-6.0 + 12.0 * prog).toFixed(2)}%)`);
      }
    }

    if (activeVideoClip.flip_h) transforms.push('scaleX(-1)');
    if (activeVideoClip.rotation) transforms.push(`rotate(${activeVideoClip.rotation}deg)`);

    return {
      ...base,
      opacity: trOpacity,
      transformCss: transforms.length > 0 ? transforms.join(' ') : 'none',
      flashWhiteAlpha,
    };
  }, [activeVideoClip, playhead]);

  const activeOverlayVisualStyles = useMemo(() => {
    if (!activeOverlayClip) {
      return { filterCss: 'none', opacity: 1, transformCss: 'none' };
    }
    const elapsed = Math.max(0, playhead - activeOverlayClip.timeline_start);
    const dur = getClipTimelineDuration(activeOverlayClip);
    const base = computeClipPreviewStyles(activeOverlayClip, elapsed, dur);

    const transforms: string[] = [];
    if (activeOverlayClip.flip_h) transforms.push('scaleX(-1)');
    if (activeOverlayClip.rotation) transforms.push(`rotate(${activeOverlayClip.rotation}deg)`);

    return {
      filterCss: base.filterCss,
      opacity: base.opacity,
      transformCss: transforms.length > 0 ? transforms.join(' ') : 'none',
    };
  }, [activeOverlayClip, playhead]);

  const activeTitles = useMemo(() => {
    return project.titles.filter(
      (t) => playhead >= t.timeline_start && playhead <= t.timeline_start + t.duration
    );
  }, [playhead, project.titles]);

  const activeSubtitleCue = useMemo(() => {
    return project.subtitles.find((cue) => playhead >= cue.start && playhead <= cue.end) ?? null;
  }, [playhead, project.subtitles]);

  // Interactive drag-to-position for Title Overlays, V2 PiP Clips & Privacy Blur Box inside Monitor
  useEffect(() => {
    if (!draggingMonitorTitleId && !draggingPipClipId && !draggingBlurClipId) return;

    const onMove = (e: MouseEvent) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const xPct = Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100));
      const yPct = Math.max(5, Math.min(95, ((e.clientY - rect.top) / rect.height) * 100));

      if (draggingMonitorTitleId) {
        commitProjectChange((prev) => ({
          ...prev,
          titles: prev.titles.map((t) =>
            t.id === draggingMonitorTitleId
              ? { ...t, x_pct: Number(xPct.toFixed(1)), y_pct: Number(yPct.toFixed(1)) }
              : t
          ),
        }));
      } else if (draggingPipClipId) {
        commitProjectChange((prev) => ({
          ...prev,
          clips: prev.clips.map((c) =>
            c.id === draggingPipClipId
              ? {
                  ...c,
                  pip_x_pct: Number(xPct.toFixed(1)),
                  pip_y_pct: Number(yPct.toFixed(1)),
                }
              : c
          ),
        }));
      } else if (draggingBlurClipId) {
        commitProjectChange((prev) => ({
          ...prev,
          clips: prev.clips.map((c) =>
            c.id === draggingBlurClipId
              ? {
                  ...c,
                  blur_x_pct: Number(xPct.toFixed(1)),
                  blur_y_pct: Number(yPct.toFixed(1)),
                }
              : c
          ),
        }));
      }
    };

    const onUp = () => {
      setDraggingMonitorTitleId(null);
      setDraggingPipClipId(null);
      setDraggingBlurClipId(null);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [commitProjectChange, draggingBlurClipId, draggingMonitorTitleId, draggingPipClipId]);

  // Master playback loop
  useEffect(() => {
    if (!isPlaying) return;
    if (sequenceDuration <= 0) {
      setIsPlaying(false);
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;

      const nextTime = playheadRef.current + dt;
      const loopIn = project.in_point_sec ?? null;
      const loopOut = project.out_point_sec ?? null;
      if (
        loopIn !== null &&
        loopOut !== null &&
        loopOut > loopIn + 0.15 &&
        playheadRef.current <= loopOut + 0.1 &&
        nextTime >= loopOut
      ) {
        setPlayhead(loopIn);
        rafId = requestAnimationFrame(tick);
        return;
      }
      if (nextTime >= sequenceDuration) {
        setPlayhead(sequenceDuration);
        setIsPlaying(false);
        return;
      }
      setPlayhead(nextTime);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, project.in_point_sec, project.out_point_sec, sequenceDuration]);

  // Sync V1 Program Monitor <video>
  useEffect(() => {
    const videoEl = programVideoRef.current;
    const bgEl = blurBgVideoRef.current;

    if (!activeVideoClip || !activeVideoAsset || activeVideoAsset.media_type !== 'video') {
      if (videoEl && !videoEl.paused) videoEl.pause();
      if (bgEl && !bgEl.paused) bgEl.pause();
      return;
    }

    const elapsed = Math.max(0, playhead - activeVideoClip.timeline_start);
    const expectedSourceTime = activeVideoClip.source_start + elapsed * activeVideoClip.speed;
    const clipDur = getClipTimelineDuration(activeVideoClip);

    let fadeGain = 1;
    const fi = activeVideoClip.fade_in ?? 0;
    const fo = activeVideoClip.fade_out ?? 0;
    if (fi > 0.02 && elapsed < fi) fadeGain = Math.min(1, elapsed / fi);
    if (fo > 0.02 && elapsed > clipDur - fo) {
      fadeGain = Math.min(fadeGain, Math.max(0, (clipDur - elapsed) / fo));
    }

    if (videoEl) {
      videoEl.playbackRate = activeVideoClip.speed;
      videoEl.muted = activeVideoClip.muted;
      videoEl.volume = activeVideoClip.muted
        ? 0
        : Math.min(1, Math.max(0, activeVideoClip.volume * fadeGain));

      if (Math.abs(videoEl.currentTime - expectedSourceTime) > (isPlaying ? 0.22 : 0.03)) {
        try {
          videoEl.currentTime = expectedSourceTime;
        } catch {
          // metadata loading
        }
      }

      if (isPlaying && videoEl.paused) {
        videoEl.play().catch(() => {});
      } else if (!isPlaying && !videoEl.paused) {
        videoEl.pause();
      }
    }

    if (bgEl) {
      bgEl.playbackRate = activeVideoClip.speed;
      bgEl.muted = true;
      if (Math.abs(bgEl.currentTime - expectedSourceTime) > (isPlaying ? 0.28 : 0.05)) {
        try {
          bgEl.currentTime = expectedSourceTime;
        } catch {
          // metadata loading
        }
      }
      if (isPlaying && bgEl.paused) {
        bgEl.play().catch(() => {});
      } else if (!isPlaying && !bgEl.paused) {
        bgEl.pause();
      }
    }
  }, [activeVideoAsset, activeVideoClip, isPlaying, playhead]);

  // Sync V2 PiP Overlay <video>
  useEffect(() => {
    const pipEl = pipVideoRef.current;
    if (!activeOverlayClip || !activeOverlayAsset || activeOverlayAsset.media_type !== 'video') {
      if (pipEl && !pipEl.paused) pipEl.pause();
      return;
    }

    const elapsed = Math.max(0, playhead - activeOverlayClip.timeline_start);
    const expectedSourceTime = activeOverlayClip.source_start + elapsed * activeOverlayClip.speed;
    const clipDur = getClipTimelineDuration(activeOverlayClip);

    let fadeGain = 1;
    const fi = activeOverlayClip.fade_in ?? 0;
    const fo = activeOverlayClip.fade_out ?? 0;
    if (fi > 0.02 && elapsed < fi) fadeGain = Math.min(1, elapsed / fi);
    if (fo > 0.02 && elapsed > clipDur - fo) {
      fadeGain = Math.min(fadeGain, Math.max(0, (clipDur - elapsed) / fo));
    }

    if (pipEl) {
      pipEl.playbackRate = activeOverlayClip.speed;
      pipEl.muted = activeOverlayClip.muted;
      pipEl.volume = activeOverlayClip.muted
        ? 0
        : Math.min(1, Math.max(0, activeOverlayClip.volume * fadeGain));

      if (Math.abs(pipEl.currentTime - expectedSourceTime) > (isPlaying ? 0.22 : 0.04)) {
        try {
          pipEl.currentTime = expectedSourceTime;
        } catch {
          // metadata loading
        }
      }

      if (isPlaying && pipEl.paused) {
        pipEl.play().catch(() => {});
      } else if (!isPlaying && !pipEl.paused) {
        pipEl.pause();
      }
    }
  }, [activeOverlayAsset, activeOverlayClip, isPlaying, playhead]);

  // Sync overlapping A1 & VO audio tracks
  useEffect(() => {
    const audioClips = project.clips.filter((c) => c.track === 'audio' || c.track === 'voiceover');
    const activeIds = new Set<string>();

    for (const clip of audioClips) {
      const asset = assetsById[clip.asset_id];
      if (!asset || !asset.has_audio) continue;

      const dur = getClipTimelineDuration(clip);
      const inRange = playhead >= clip.timeline_start && playhead < clip.timeline_start + dur;
      if (!inRange) continue;

      activeIds.add(clip.id);
      let el = audioElementsRef.current[clip.id];
      const streamUrl = resolveBackendMediaUrl(asset.stream_url) || '';
      if (!el) {
        el = new Audio(streamUrl);
        el.preload = 'auto';
        audioElementsRef.current[clip.id] = el;
      } else if (el.src !== streamUrl && streamUrl) {
        el.src = streamUrl;
      }

      const elapsed = Math.max(0, playhead - clip.timeline_start);
      let fadeGain = 1;
      const fi = clip.fade_in ?? 0;
      const fo = clip.fade_out ?? 0;
      if (fi > 0.02 && elapsed < fi) fadeGain = Math.min(1, elapsed / fi);
      if (fo > 0.02 && elapsed > dur - fo) {
        fadeGain = Math.min(fadeGain, Math.max(0, (dur - elapsed) / fo));
      }

      const targetTime = clip.source_start + elapsed * clip.speed;
      el.playbackRate = clip.speed;
      el.muted = clip.muted;
      el.volume = clip.muted ? 0 : Math.min(1, Math.max(0, clip.volume * fadeGain));

      if (Math.abs(el.currentTime - targetTime) > (isPlaying ? 0.25 : 0.05)) {
        try {
          el.currentTime = targetTime;
        } catch {
          // ignore
        }
      }

      if (isPlaying && el.paused) {
        el.play().catch(() => {});
      } else if (!isPlaying && !el.paused) {
        el.pause();
      }
    }

    for (const [cid, el] of Object.entries(audioElementsRef.current)) {
      if (!activeIds.has(cid) && !el.paused) {
        el.pause();
      }
    }
  }, [assetsById, isPlaying, playhead, project.clips]);

  useEffect(() => {
    const mapRef = audioElementsRef;
    return () => {
      Object.values(mapRef.current).forEach((el) => el.pause());
    };
  }, []);

  // Timeline & Title Editing Operations
  const addAssetToTrack = useCallback(
    (asset: MediaAsset, targetTrack?: TrackKind, explicitStartSec?: number) => {
      const resolvedTrack: TrackKind =
        targetTrack ?? (asset.media_type === 'audio' ? 'audio' : 'video');

      const trackClips = project.clips.filter((c) => c.track === resolvedTrack);
      const trackEnd =
        trackClips.length > 0
          ? Math.max(...trackClips.map((c) => c.timeline_start + getClipTimelineDuration(c)))
          : 0;

      const defaultDuration =
        asset.media_type === 'image' ? 5.0 : Math.max(0.5, asset.duration || 5.0);

      const newClip: TimelineClip = {
        id: makeId('clip'),
        asset_id: asset.id,
        track: resolvedTrack,
        name: asset.name,
        timeline_start:
          explicitStartSec !== undefined
            ? Number(Math.max(0, explicitStartSec).toFixed(3))
            : resolvedTrack === 'overlay'
              ? Number(playhead.toFixed(3))
              : Number(trackEnd.toFixed(3)),
        source_start: 0,
        source_end: Number(defaultDuration.toFixed(3)),
        speed: 1.0,
        volume: 1.0,
        muted: false,
        filter_preset: 'none',
        brightness: 0,
        contrast: 1,
        saturation: 1,
        fade_in: 0,
        fade_out: 0,
        zoom: 1.0,
        flip_h: false,
        rotation: 0,
        denoise: false,
        opacity: 1.0,
        sharpen: 0.0,
        chroma_key_enabled: false,
        chroma_key_color: '#00ff00',
        chroma_key_similarity: 0.28,
        chroma_key_blend: 0.08,
        pip_x_pct: 76.0,
        pip_y_pct: 74.0,
        pip_scale: 0.34,
      };

      commitProjectChange((prev) => ({
        ...prev,
        clips: [...prev.clips, newClip],
      }));
      setSelectedTitleId(null);
      setSelectedClipId(newClip.id);
    },
    [commitProjectChange, playhead, project.clips]
  );

  const handleAddMarker = useCallback(() => {
    const markerNum = (project.markers?.length || 0) + 1;
    const newMarker: TimelineMarker = {
      id: makeId('mk'),
      time_sec: Number(playhead.toFixed(3)),
      label: `M${markerNum}`,
      color: '#f59e0b',
    };
    commitProjectChange((prev) => ({
      ...prev,
      markers: [...(prev.markers || []), newMarker],
    }));
  }, [commitProjectChange, playhead, project.markers]);

  const handleRemoveMarker = useCallback(
    (markerId: string) => {
      commitProjectChange((prev) => ({
        ...prev,
        markers: (prev.markers || []).filter((m) => m.id !== markerId),
      }));
    },
    [commitProjectChange]
  );

  const handleCloseGaps = useCallback(() => {
    commitProjectChange((prev) => {
      const targetTracks: TrackKind[] = selectedClip
        ? [selectedClip.track]
        : ['video', 'audio', 'voiceover'];
      const updatedClips = [...prev.clips];

      for (const trk of targetTracks) {
        const sorted = updatedClips
          .filter((c) => c.track === trk)
          .sort((a, b) => a.timeline_start - b.timeline_start);
        let cursor = 0;
        for (const item of sorted) {
          const idx = updatedClips.findIndex((c) => c.id === item.id);
          if (idx !== -1) {
            updatedClips[idx] = {
              ...updatedClips[idx],
              timeline_start: Number(cursor.toFixed(3)),
            };
            cursor += getClipTimelineDuration(updatedClips[idx]);
          }
        }
      }
      return { ...prev, clips: updatedClips };
    });
  }, [commitProjectChange, selectedClip]);

  const handleDetachAudio = useCallback(() => {
    if (!selectedClip) return;
    const asset = assetsById[selectedClip.asset_id];
    if (!asset || !asset.has_audio) return;

    const detachedAudio: TimelineClip = {
      id: makeId('clip'),
      asset_id: asset.id,
      track: 'audio',
      name: `${selectedClip.name} (Audio)`,
      timeline_start: selectedClip.timeline_start,
      source_start: selectedClip.source_start,
      source_end: selectedClip.source_end,
      speed: selectedClip.speed,
      volume: selectedClip.volume,
      muted: false,
      fade_in: selectedClip.fade_in ?? 0,
      fade_out: selectedClip.fade_out ?? 0,
      denoise: selectedClip.denoise ?? false,
    };

    commitProjectChange((prev) => ({
      ...prev,
      clips: [
        ...prev.clips.map((c) => (c.id === selectedClip.id ? { ...c, muted: true } : c)),
        detachedAudio,
      ],
    }));
    setSelectedClipId(detachedAudio.id);
  }, [assetsById, commitProjectChange, selectedClip]);

  const handleFreezeFrameAtPlayhead = useCallback(async () => {
    const targetClip = activeVideoClip;
    const targetAsset = activeVideoAsset;
    if (!targetClip || !targetAsset || targetAsset.media_type !== 'video') return;

    setFreezingFrame(true);
    setIsPlaying(false);
    try {
      const elapsed = Math.max(0, playhead - targetClip.timeline_start);
      const sourceTime = targetClip.source_start + elapsed * targetClip.speed;
      const pngAsset = await api.captureSnapshot(targetAsset.id, sourceTime);
      onAssetsImported([pngAsset]);

      const freezeDuration = 2.0;
      const clipEnd = targetClip.timeline_start + getClipTimelineDuration(targetClip);
      const splitInside =
        playhead > targetClip.timeline_start + 0.08 && playhead < clipEnd - 0.08;

      const freezeClip: TimelineClip = {
        id: makeId('clip'),
        asset_id: pngAsset.id,
        track: 'video',
        name: `Freeze · ${targetClip.name}`,
        timeline_start: Number(playhead.toFixed(3)),
        source_start: 0,
        source_end: freezeDuration,
        speed: 1.0,
        volume: 1.0,
        muted: true,
        filter_preset: targetClip.filter_preset,
        brightness: targetClip.brightness,
        contrast: targetClip.contrast,
        saturation: targetClip.saturation,
        zoom: targetClip.zoom,
        flip_h: targetClip.flip_h,
        rotation: targetClip.rotation,
      };

      commitProjectChange((prev) => {
        const nextClips: TimelineClip[] = [];
        for (const c of prev.clips) {
          if (c.id === targetClip.id && splitInside) {
            const leftClip: TimelineClip = {
              ...c,
              source_end: Number(sourceTime.toFixed(3)),
              fade_out: 0,
            };
            const rightClip: TimelineClip = {
              ...c,
              id: makeId('clip'),
              timeline_start: Number((playhead + freezeDuration).toFixed(3)),
              source_start: Number(sourceTime.toFixed(3)),
              fade_in: 0,
            };
            nextClips.push(leftClip, freezeClip, rightClip);
          } else if (c.id === targetClip.id) {
            freezeClip.timeline_start = Number(clipEnd.toFixed(3));
            nextClips.push(c, freezeClip);
          } else if (c.track === 'video' && c.timeline_start >= playhead - 0.02) {
            nextClips.push({
              ...c,
              timeline_start: Number((c.timeline_start + freezeDuration).toFixed(3)),
            });
          } else {
            nextClips.push(c);
          }
        }
        return { ...prev, clips: nextClips };
      });
      setSelectedClipId(freezeClip.id);
    } catch {
      // ignore
    } finally {
      setFreezingFrame(false);
    }
  }, [activeVideoAsset, activeVideoClip, commitProjectChange, onAssetsImported, playhead]);

  const handleDetectSceneCuts = useCallback(async () => {
    if (!selectedClip) return;
    const asset = assetsById[selectedClip.asset_id];
    if (!asset || asset.media_type !== 'video') return;

    setDetectingScenes(true);
    setSceneNotice(null);
    try {
      const res = await api.detectSceneCuts({
        asset_id: selectedClip.asset_id,
        source_start: selectedClip.source_start,
        source_end: selectedClip.source_end,
        threshold: 10.0,
        min_scene_sec: 0.6,
      });

      if (res.scene_count <= 1 || res.spans.length <= 1) {
        setSceneNotice('Single continuous shot');
        window.setTimeout(() => setSceneNotice(null), 2500);
        return;
      }

      let cursor = selectedClip.timeline_start;
      const generated: TimelineClip[] = res.spans.map((span, idx) => {
        const segDur = (span.source_end - span.source_start) / selectedClip.speed;
        const shotClip: TimelineClip = {
          ...selectedClip,
          id: idx === 0 ? selectedClip.id : makeId('clip'),
          name: `${selectedClip.name} · S${idx + 1}`,
          timeline_start: Number(cursor.toFixed(3)),
          source_start: span.source_start,
          source_end: span.source_end,
        };
        cursor += segDur;
        return shotClip;
      });

      commitProjectChange((prev) => ({
        ...prev,
        clips: prev.clips.flatMap((c) => (c.id === selectedClip.id ? generated : [c])),
      }));
      setSceneNotice(`Split into ${res.scene_count} scenes`);
      window.setTimeout(() => setSceneNotice(null), 3000);
    } catch (err) {
      setSceneNotice(err instanceof Error ? err.message : 'Scene analysis failed');
    } finally {
      setDetectingScenes(false);
    }
  }, [assetsById, commitProjectChange, selectedClip]);

  const handleDetectAudioBeats = useCallback(async () => {
    if (!selectedClip) return;
    const asset = assetsById[selectedClip.asset_id];
    if (!asset || !asset.has_audio) return;

    setDetectingBeats(true);
    setBeatNotice(null);
    try {
      const res = await api.detectAudioBeats({
        asset_id: selectedClip.asset_id,
        every_n_beats: 2,
        max_markers: 64,
      });

      const inClipRange = res.beat_times.filter(
        (bt) => bt >= selectedClip.source_start && bt <= selectedClip.source_end
      );
      if (inClipRange.length === 0) {
        setBeatNotice(`${res.estimated_bpm} BPM · No beats in trim`);
        window.setTimeout(() => setBeatNotice(null), 2600);
        return;
      }

      const beatMarkers: TimelineMarker[] = inClipRange.map((srcBeat, idx) => ({
        id: makeId('bm'),
        time_sec: Number(
          (
            selectedClip.timeline_start +
            (srcBeat - selectedClip.source_start) / selectedClip.speed
          ).toFixed(3)
        ),
        label: `B${idx + 1}`,
        color: '#06b6d4',
      }));

      commitProjectChange((prev) => ({
        ...prev,
        markers: [
          ...(prev.markers || []).filter((m) => !m.label.startsWith('B')),
          ...beatMarkers,
        ],
      }));
      setBeatNotice(`${res.estimated_bpm} BPM · +${beatMarkers.length} markers`);
      window.setTimeout(() => setBeatNotice(null), 3200);
    } catch (err) {
      setBeatNotice(err instanceof Error ? err.message : 'Beat detection failed');
    } finally {
      setDetectingBeats(false);
    }
  }, [assetsById, commitProjectChange, selectedClip]);

  const handleAddTitle = useCallback(
    (preset: 'headline' | 'lower_third' | 'watermark') => {
      const start = Number(playhead.toFixed(2));
      const newTitle: TitleOverlay =
        preset === 'lower_third'
          ? {
              id: makeId('ttl'),
              text: 'Speaker Name — Studio Producer',
              timeline_start: start,
              duration: 4.5,
              x_pct: 28,
              y_pct: 82,
              font_family: 'Segoe UI',
              font_size: 44,
              color: '#ffffff',
              bg_color: '#0f172a',
              bg_opacity: 0.78,
              bold: true,
              uppercase: false,
              fade_in: 0.3,
              fade_out: 0.3,
            }
          : preset === 'watermark'
            ? {
                id: makeId('ttl'),
                text: 'OMNICUT STUDIO',
                timeline_start: start,
                duration: Math.max(5.0, Number((sequenceDuration - start || 5.0).toFixed(2))),
                x_pct: 84,
                y_pct: 10,
                font_family: 'Consolas',
                font_size: 30,
                color: '#e2e8f0',
                bg_color: '#000000',
                bg_opacity: 0.35,
                bold: true,
                uppercase: true,
                fade_in: 0.2,
                fade_out: 0.2,
              }
            : {
                id: makeId('ttl'),
                text: 'MAIN HEADLINE',
                timeline_start: start,
                duration: 3.5,
                x_pct: 50,
                y_pct: 22,
                font_family: 'Arial Black',
                font_size: 68,
                color: '#ffffff',
                bg_color: '#2563eb',
                bg_opacity: 0.85,
                bold: true,
                uppercase: true,
                fade_in: 0.25,
                fade_out: 0.25,
              };

      commitProjectChange((prev) => ({
        ...prev,
        titles: [...prev.titles, newTitle],
      }));
      setSelectedClipId(null);
      setSelectedTitleId(newTitle.id);
      setRightTab('titles');
    },
    [commitProjectChange, playhead, sequenceDuration]
  );

  const updateTitle = useCallback(
    (titleId: string, patch: Partial<TitleOverlay>) => {
      commitProjectChange((prev) => ({
        ...prev,
        titles: prev.titles.map((t) => (t.id === titleId ? { ...t, ...patch } : t)),
      }));
    },
    [commitProjectChange]
  );

  const deleteTitle = useCallback(
    (titleId: string) => {
      commitProjectChange((prev) => ({
        ...prev,
        titles: prev.titles.filter((t) => t.id !== titleId),
      }));
      setSelectedTitleId((curr) => (curr === titleId ? null : curr));
    },
    [commitProjectChange]
  );

  const updateClip = useCallback(
    (clipId: string, patch: Partial<TimelineClip>) => {
      commitProjectChange((prev) => ({
        ...prev,
        clips: prev.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
      }));
    },
    [commitProjectChange]
  );

  const handleApplyFilterPresetToAllVideo = useCallback(
    (preset: VisualFilterId) => {
      commitProjectChange((prev) => ({
        ...prev,
        clips: prev.clips.map((c) =>
          c.track === 'video' || c.track === 'overlay' ? { ...c, filter_preset: preset } : c
        ),
      }));
    },
    [commitProjectChange]
  );

  const handleApplyTransitionToAllCuts = useCallback(
    (transition: TransitionType, duration: number) => {
      commitProjectChange((prev) => {
        const sortedV1Ids = prev.clips
          .filter((c) => c.track === 'video')
          .sort((a, b) => a.timeline_start - b.timeline_start)
          .map((c) => c.id);
        const firstId = sortedV1Ids[0];
        return {
          ...prev,
          clips: prev.clips.map((c) =>
            c.track === 'video' && c.id !== firstId
              ? { ...c, transition_in: transition, transition_duration: duration }
              : c
          ),
        };
      });
    },
    [commitProjectChange]
  );

  const handleDeleteSelected = useCallback(() => {
    if (selectedTitleId) {
      deleteTitle(selectedTitleId);
      return;
    }
    if (!selectedClipId) return;
    commitProjectChange((prev) => ({
      ...prev,
      clips: prev.clips.filter((c) => c.id !== selectedClipId),
    }));
    if (audioElementsRef.current[selectedClipId]) {
      audioElementsRef.current[selectedClipId].pause();
      delete audioElementsRef.current[selectedClipId];
    }
    setSelectedClipId(null);
  }, [commitProjectChange, deleteTitle, selectedClipId, selectedTitleId]);

  const handleDuplicateSelected = useCallback(() => {
    if (selectedTitle) {
      const copyTitle: TitleOverlay = {
        ...selectedTitle,
        id: makeId('ttl'),
        timeline_start: Number((selectedTitle.timeline_start + selectedTitle.duration).toFixed(3)),
      };
      commitProjectChange((prev) => ({
        ...prev,
        titles: [...prev.titles, copyTitle],
      }));
      setSelectedTitleId(copyTitle.id);
      return;
    }
    if (!selectedClip) return;
    const dur = getClipTimelineDuration(selectedClip);
    const copy: TimelineClip = {
      ...selectedClip,
      id: makeId('clip'),
      timeline_start: Number((selectedClip.timeline_start + dur).toFixed(3)),
    };
    commitProjectChange((prev) => ({
      ...prev,
      clips: [...prev.clips, copy],
    }));
    setSelectedClipId(copy.id);
  }, [commitProjectChange, selectedClip, selectedTitle]);

  const handleSplitAtPlayhead = useCallback(() => {
    if (
      selectedTitle &&
      playhead > selectedTitle.timeline_start + 0.1 &&
      playhead < selectedTitle.timeline_start + selectedTitle.duration - 0.1
    ) {
      const leftDur = Number((playhead - selectedTitle.timeline_start).toFixed(3));
      const rightDur = Number((selectedTitle.duration - leftDur).toFixed(3));
      const leftT: TitleOverlay = { ...selectedTitle, duration: leftDur, fade_out: 0 };
      const rightT: TitleOverlay = {
        ...selectedTitle,
        id: makeId('ttl'),
        timeline_start: Number(playhead.toFixed(3)),
        duration: rightDur,
        fade_in: 0,
      };
      commitProjectChange((prev) => ({
        ...prev,
        titles: prev.titles.flatMap((t) => (t.id === selectedTitle.id ? [leftT, rightT] : [t])),
      }));
      setSelectedTitleId(rightT.id);
      return;
    }

    const candidates = project.clips.filter((c) => {
      const end = c.timeline_start + getClipTimelineDuration(c);
      return playhead > c.timeline_start + 0.08 && playhead < end - 0.08;
    });
    if (candidates.length === 0) return;

    const target =
      candidates.find((c) => c.id === selectedClipId) ?? candidates[candidates.length - 1];

    const offsetTimeline = playhead - target.timeline_start;
    const splitSourcePoint = Number(
      (target.source_start + offsetTimeline * target.speed).toFixed(3)
    );

    const leftClip: TimelineClip = {
      ...target,
      source_end: splitSourcePoint,
      fade_out: 0,
    };

    const rightClip: TimelineClip = {
      ...target,
      id: makeId('clip'),
      timeline_start: Number(playhead.toFixed(3)),
      source_start: splitSourcePoint,
      fade_in: 0,
    };

    commitProjectChange((prev) => ({
      ...prev,
      clips: prev.clips.flatMap((c) => (c.id === target.id ? [leftClip, rightClip] : [c])),
    }));
    setSelectedClipId(rightClip.id);
  }, [commitProjectChange, playhead, project.clips, selectedClipId, selectedTitle]);

  const handleAutoCutSilence = useCallback(async () => {
    if (!selectedClip) return;
    setCuttingSilence(true);
    setSilenceNotice(null);
    try {
      const res = await api.detectSpeechSpans({
        asset_id: selectedClip.asset_id,
        source_start: selectedClip.source_start,
        source_end: selectedClip.source_end,
        noise_db: -32.0,
        min_silence_sec: 0.4,
        padding_sec: 0.07,
      });

      if (res.removed_gaps === 0 || res.spans.length === 0) {
        setSilenceNotice('No silent pauses found');
        window.setTimeout(() => setSilenceNotice(null), 2500);
        return;
      }

      let cursor = selectedClip.timeline_start;
      const generated: TimelineClip[] = res.spans.map((span, i) => {
        const segDur = (span.source_end - span.source_start) / selectedClip.speed;
        const sub: TimelineClip = {
          ...selectedClip,
          id: i === 0 ? selectedClip.id : makeId('clip'),
          timeline_start: Number(cursor.toFixed(3)),
          source_start: span.source_start,
          source_end: span.source_end,
        };
        cursor += segDur;
        return sub;
      });

      commitProjectChange((prev) => ({
        ...prev,
        clips: prev.clips.flatMap((c) => (c.id === selectedClip.id ? generated : [c])),
      }));

      const savedSec = Math.max(0, res.original_duration - res.kept_duration);
      setSilenceNotice(`Trimmed ${res.removed_gaps} pauses (-${savedSec.toFixed(1)}s)`);
      window.setTimeout(() => setSilenceNotice(null), 3000);
    } catch (err) {
      setSilenceNotice(err instanceof Error ? err.message : 'Silence analysis failed');
    } finally {
      setCuttingSilence(false);
    }
  }, [commitProjectChange, selectedClip]);

  const handleCaptureSnapshot = useCallback(async () => {
    if (!activeVideoClip || !activeVideoAsset || activeVideoAsset.media_type !== 'video') return;
    setCapturingSnap(true);
    try {
      const sourceTime =
        activeVideoClip.source_start +
        (playhead - activeVideoClip.timeline_start) * activeVideoClip.speed;
      const pngAsset = await api.captureSnapshot(activeVideoAsset.id, sourceTime);
      onAssetsImported([pngAsset]);
      setSnapNotice('Saved PNG');
      window.setTimeout(() => setSnapNotice(null), 2200);
    } catch {
      // ignore
    } finally {
      setCapturingSnap(false);
    }
  }, [activeVideoAsset, activeVideoClip, onAssetsImported, playhead]);

  const handleTogglePlay = useCallback(() => {
    if (sequenceDuration <= 0) return;
    if (!isPlaying && playhead >= sequenceDuration - 0.05) {
      setPlayhead(0);
    }
    setIsPlaying((p) => !p);
  }, [isPlaying, playhead, sequenceDuration]);

  const handleSaveProject = useCallback(async () => {
    setSavingProject(true);
    try {
      const saved = await api.saveProject(project);
      setProjectRaw(saved);
      await refreshProjectsList();
      setSaveNotice('Saved');
      window.setTimeout(() => setSaveNotice(null), 2000);
    } finally {
      setSavingProject(false);
    }
  }, [project, refreshProjectsList]);

  const handleLoadProject = async (projectId: string) => {
    if (!projectId) return;
    setIsPlaying(false);
    try {
      const loaded = await api.loadProject(projectId);
      setProjectRaw({
        ...loaded,
        framing_mode: loaded.framing_mode || 'fit',
        titles: loaded.titles || [],
        markers: loaded.markers || [],
        subtitle_style: loaded.subtitle_style || { ...DEFAULT_SUBTITLE_STYLE },
        burn_subtitles: loaded.burn_subtitles ?? true,
        normalize_loudness: loaded.normalize_loudness ?? false,
      });
      setUndoStack([]);
      setRedoStack([]);
      setPlayhead(0);
      setSelectedClipId(null);
      setSelectedTitleId(null);
    } catch {
      // ignore
    }
  };

  const handleVoiceoverRecorded = useCallback(
    (asset: MediaAsset, startSec: number) => {
      onAssetsImported([asset]);
      addAssetToTrack(asset, 'voiceover', startSec);
    },
    [addAssetToTrack, onAssetsImported]
  );

  const handleSfxGenerated = useCallback(
    (asset: MediaAsset, startSec: number) => {
      onAssetsImported([asset]);
      addAssetToTrack(asset, 'audio', startSec);
    },
    [addAssetToTrack, onAssetsImported]
  );

  const handleSetInPoint = useCallback(() => {
    const pt = Number(playhead.toFixed(3));
    commitProjectChange((p) => ({
      ...p,
      in_point_sec: pt,
      out_point_sec:
        p.out_point_sec !== null && p.out_point_sec !== undefined && p.out_point_sec <= pt
          ? null
          : p.out_point_sec,
    }));
  }, [commitProjectChange, playhead]);

  const handleSetOutPoint = useCallback(() => {
    const pt = Number(playhead.toFixed(3));
    commitProjectChange((p) => ({
      ...p,
      out_point_sec: pt,
      in_point_sec:
        p.in_point_sec !== null && p.in_point_sec !== undefined && p.in_point_sec >= pt
          ? 0
          : p.in_point_sec,
    }));
  }, [commitProjectChange, playhead]);

  const handleClearInOut = useCallback(() => {
    commitProjectChange((p) => ({ ...p, in_point_sec: null, out_point_sec: null }));
  }, [commitProjectChange]);

  const handlePlaceStemOnTrack = useCallback(
    (assetId: string, track: TrackKind, alignToClip?: TimelineClip | null) => {
      const asset = assetsById[assetId];
      if (!asset) return;
      if (alignToClip && alignToClip.asset_id !== assetId) {
        const syncedClip: TimelineClip = {
          id: makeId('clip'),
          asset_id: asset.id,
          track,
          name: asset.name,
          timeline_start: alignToClip.timeline_start,
          source_start: alignToClip.source_start,
          source_end: Math.min(asset.duration || alignToClip.source_end, alignToClip.source_end),
          speed: alignToClip.speed,
          volume: 1.0,
          muted: false,
        };
        commitProjectChange((prev) => ({
          ...prev,
          clips: [...prev.clips, syncedClip],
        }));
        setSelectedClipId(syncedClip.id);
      } else {
        addAssetToTrack(asset, track);
      }
    },
    [addAssetToTrack, assetsById, commitProjectChange]
  );

  const handleSplitClipToStems = useCallback(
    (clip: TimelineClip, vocalsAssetId: string, instAssetId: string) => {
      const vAsset = assetsById[vocalsAssetId];
      const iAsset = assetsById[instAssetId];
      if (!vAsset || !iAsset) return;

      const voClip: TimelineClip = {
        id: makeId('clip'),
        asset_id: vAsset.id,
        track: 'voiceover',
        name: vAsset.name,
        timeline_start: clip.timeline_start,
        source_start: clip.source_start,
        source_end: Math.min(vAsset.duration || clip.source_end, clip.source_end),
        speed: clip.speed,
        volume: clip.volume,
        muted: false,
      };
      const instClip: TimelineClip = {
        id: makeId('clip'),
        asset_id: iAsset.id,
        track: 'audio',
        name: iAsset.name,
        timeline_start: clip.timeline_start,
        source_start: clip.source_start,
        source_end: Math.min(iAsset.duration || clip.source_end, clip.source_end),
        speed: clip.speed,
        volume: clip.volume,
        muted: false,
      };

      commitProjectChange((prev) => ({
        ...prev,
        clips: [
          ...prev.clips.map((c) => (c.id === clip.id ? { ...c, muted: true } : c)),
          voClip,
          instClip,
        ],
      }));
      setSelectedClipId(voClip.id);
    },
    [assetsById, commitProjectChange]
  );

  // Global Studio Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        handleSplitAtPlayhead();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        if (selectedClipId || selectedTitleId) {
          e.preventDefault();
          handleDuplicateSelected();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        handleSaveProject();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        handleAddMarker();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        handleSetInPoint();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        handleSetOutPoint();
      } else if (e.altKey && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        handleClearInOut();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        const step = e.shiftKey ? 1.0 : 0.1;
        setPlayhead((t) => Math.max(0, Number((t - step).toFixed(3))));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        const step = e.shiftKey ? 1.0 : 0.1;
        setPlayhead((t) =>
          Math.min(Math.max(sequenceDuration, t + step), Number((t + step).toFixed(3)))
        );
      } else if (e.key === 'Home') {
        e.preventDefault();
        setIsPlaying(false);
        setPlayhead(0);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedClipId || selectedTitleId) {
          e.preventDefault();
          handleDeleteSelected();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleAddMarker,
    handleClearInOut,
    handleDeleteSelected,
    handleDuplicateSelected,
    handleRedo,
    handleSaveProject,
    handleSetInPoint,
    handleSetOutPoint,
    handleSplitAtPlayhead,
    handleTogglePlay,
    handleUndo,
    selectedClipId,
    selectedTitleId,
    sequenceDuration,
  ]);

  // Media Bin File Import Handlers
  const handleNativeOrBrowserImport = async () => {
    if (window.omnicutDesktop?.isElectron) {
      const paths = await window.omnicutDesktop.selectMediaFiles();
      if (!paths.length) return;
      setImportingFiles(true);
      try {
        const imported = await api.importLocalPaths(paths, false);
        onAssetsImported(imported);
        if (imported[0]) onSelectBinAsset(imported[0].id);
      } finally {
        setImportingFiles(false);
      }
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setImportingFiles(true);
    try {
      const uploaded: MediaAsset[] = [];
      for (const file of files) {
        const asset = await api.uploadMediaFile(file);
        uploaded.push(asset);
      }
      onAssetsImported(uploaded);
      if (uploaded[0]) onSelectBinAsset(uploaded[0].id);
    } finally {
      setImportingFiles(false);
      e.target.value = '';
    }
  };

  const handleBinDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;

    setImportingFiles(true);
    try {
      if (window.omnicutDesktop?.isElectron) {
        const paths = files
          .map((f) => window.omnicutDesktop?.getPathForFile(f) || '')
          .filter(Boolean);
        if (paths.length > 0) {
          const imported = await api.importLocalPaths(paths, false);
          onAssetsImported(imported);
          return;
        }
      }
      const uploaded: MediaAsset[] = [];
      for (const file of files) {
        const asset = await api.uploadMediaFile(file);
        uploaded.push(asset);
      }
      onAssetsImported(uploaded);
    } finally {
      setImportingFiles(false);
    }
  };

  const stageAspectStyle: React.CSSProperties = useMemo(() => {
    if (project.aspect_ratio === '9:16') {
      return { aspectRatio: '9 / 16', height: '100%', maxHeight: '100%' };
    }
    if (project.aspect_ratio === '1:1') {
      return { aspectRatio: '1 / 1', height: '100%', maxHeight: '100%' };
    }
    return { aspectRatio: '16 / 9', width: '100%', maxHeight: '100%' };
  }, [project.aspect_ratio]);

  // Live Program Monitor Draggable V2 Picture-in-Picture Overlay
  const renderLivePipOverlay = () => {
    if (!activeOverlayClip || !activeOverlayAsset) return null;
    const xPct = activeOverlayClip.pip_x_pct ?? 76;
    const yPct = activeOverlayClip.pip_y_pct ?? 74;
    const scalePct = Math.max(10, Math.min(100, (activeOverlayClip.pip_scale ?? 0.34) * 100));
    const isSelected = activeOverlayClip.id === selectedClipId;

    return (
      <div
        onMouseDown={(e) => {
          e.stopPropagation();
          setSelectedTitleId(null);
          setSelectedClipId(activeOverlayClip.id);
          setDraggingPipClipId(activeOverlayClip.id);
        }}
        title="V2 Overlay — Drag to reposition Picture-in-Picture"
        style={{
          left: `${xPct}%`,
          top: `${yPct}%`,
          width: `${scalePct}%`,
          maxHeight: `${scalePct}%`,
          transform: 'translate(-50%, -50%)',
          opacity: activeOverlayVisualStyles.opacity,
          outline: isSelected ? '1.5px solid #06b6d4' : '1px solid rgba(255,255,255,0.16)',
        }}
        className="absolute z-20 rounded-[3px] overflow-hidden cursor-move shadow-xl bg-black/40 flex items-center justify-center"
      >
        {activeOverlayAsset.media_type === 'video' ? (
          <video
            ref={pipVideoRef}
            src={resolveBackendMediaUrl(activeOverlayAsset.stream_url) || undefined}
            playsInline
            style={{
              filter: activeOverlayVisualStyles.filterCss,
              transform: activeOverlayVisualStyles.transformCss,
            }}
            className="w-full h-full object-contain pointer-events-none"
          />
        ) : (
          <img
            src={resolveBackendMediaUrl(activeOverlayAsset.stream_url) || undefined}
            alt={activeOverlayClip.name}
            style={{
              filter: activeOverlayVisualStyles.filterCss,
              transform: activeOverlayVisualStyles.transformCss,
            }}
            className="w-full h-full object-contain pointer-events-none"
          />
        )}
      </div>
    );
  };

  // Live Program Monitor Draggable Title Overlays
  const renderLiveTitleOverlays = () => {
    return activeTitles.map((t) => {
      const elapsed = Math.max(0, playhead - t.timeline_start);
      let opacity = 1;
      if (t.fade_in > 0.02 && elapsed < t.fade_in) {
        opacity = Math.min(1, elapsed / t.fade_in);
      }
      if (t.fade_out > 0.02 && elapsed > t.duration - t.fade_out) {
        opacity = Math.min(opacity, Math.max(0, (t.duration - elapsed) / t.fade_out));
      }

      const previewPx = Math.max(12, Math.round(t.font_size * 0.42));
      const isSelected = t.id === selectedTitleId;
      const displayTxt = t.uppercase ? t.text.toUpperCase() : t.text;

      return (
        <div
          key={t.id}
          onMouseDown={(e) => {
            e.stopPropagation();
            setSelectedClipId(null);
            setSelectedTitleId(t.id);
            setRightTab('titles');
            setDraggingMonitorTitleId(t.id);
          }}
          title="Drag to reposition"
          style={{
            left: `${t.x_pct}%`,
            top: `${t.y_pct}%`,
            transform: 'translate(-50%, -50%)',
            opacity,
            fontFamily: t.font_family,
            fontSize: `${previewPx}px`,
            fontWeight: t.bold ? 700 : 400,
            color: t.color,
            backgroundColor:
              t.bg_opacity > 0.02 ? hexToRgba(t.bg_color, t.bg_opacity) : 'transparent',
            textShadow:
              t.bg_opacity <= 0.02 ? '0 2px 6px rgba(0,0,0,0.85), 0 0 2px #000' : 'none',
            outline: isSelected ? '1.5px solid var(--oc-accent)' : 'none',
            outlineOffset: '3px',
          }}
          className="absolute z-30 px-3 py-1 rounded cursor-move select-none whitespace-pre-line text-center max-w-[88%]"
        >
          {displayTxt}
        </div>
      );
    });
  };

  // Live Program Monitor Subtitle Overlay
  const renderLiveSubtitleOverlay = (cue: SubtitleCue, style: SubtitleStyle) => {
    const posClass =
      style.position === 'top'
        ? 'top-[8%]'
        : style.position === 'middle'
          ? 'top-1/2 -translate-y-1/2'
          : 'bottom-[9%]';

    const previewFontPx = Math.max(14, Math.round(style.font_size * 0.42));
    const strokePx = Math.max(1, Math.round(style.outline_width * 0.65));
    const textShadow = `
      -${strokePx}px -${strokePx}px 0 ${style.outline_color},
       ${strokePx}px -${strokePx}px 0 ${style.outline_color},
      -${strokePx}px  ${strokePx}px 0 ${style.outline_color},
       ${strokePx}px  ${strokePx}px 0 ${style.outline_color},
       0px 2px 6px rgba(0,0,0,0.75)
    `;

    const words = cue.words && cue.words.length > 0 ? cue.words : null;
    let activeWordIdx = -1;
    if (style.word_highlight && words) {
      for (let i = 0; i < words.length; i++) {
        const wStart = i === 0 ? cue.start : words[i].start;
        const wEnd = i === words.length - 1 ? cue.end : words[i + 1].start;
        if (playhead >= wStart && playhead < wEnd) {
          activeWordIdx = i;
          break;
        }
      }
      if (activeWordIdx === -1 && playhead >= words[words.length - 1].start) {
        activeWordIdx = words.length - 1;
      }
    }

    return (
      <div
        className={`absolute left-[7%] right-[7%] ${posClass} pointer-events-none text-center z-25 select-none`}
        style={{
          fontFamily: style.font_family,
          fontSize: `${previewFontPx}px`,
          fontWeight: 700,
          lineHeight: 1.25,
          textShadow,
        }}
      >
        {style.word_highlight && words ? (
          <span>
            {words.map((w, idx) => {
              const raw = style.uppercase ? w.word.toUpperCase() : w.word;
              return (
                <span
                  key={`${w.start}_${idx}`}
                  style={{
                    color: idx === activeWordIdx ? style.highlight_color : style.primary_color,
                  }}
                >
                  {raw}
                  {idx < words.length - 1 ? ' ' : ''}
                </span>
              );
            })}
          </span>
        ) : (
          <span style={{ color: style.primary_color }}>
            {style.uppercase ? cue.text.toUpperCase() : cue.text}
          </span>
        )}
      </div>
    );
  };

  // Rule-of-Thirds & Social 9:16 UI Safe-Zone Overlay
  const renderMonitorGuides = () => {
    if (guideMode === 'off') return null;
    if (guideMode === 'grid') {
      return (
        <div className="absolute inset-0 z-40 pointer-events-none">
          <div className="absolute left-1/3 top-0 bottom-0 w-[1px] bg-white/20" />
          <div className="absolute left-2/3 top-0 bottom-0 w-[1px] bg-white/20" />
          <div className="absolute top-1/3 left-0 right-0 h-[1px] bg-white/20" />
          <div className="absolute top-2/3 left-0 right-0 h-[1px] bg-white/20" />
        </div>
      );
    }
    return (
      <div className="absolute inset-0 z-40 pointer-events-none">
        <div className="absolute inset-[6%] border border-dashed border-cyan-400/45" />
        {project.aspect_ratio === '9:16' && (
          <>
            <div className="absolute right-1.5 bottom-[16%] top-[42%] w-[14%] rounded border border-rose-400/40 bg-rose-500/10 flex items-center justify-center">
              <span className="text-[8px] font-mono text-rose-200 -rotate-90 whitespace-nowrap">
                SOCIAL UI
              </span>
            </div>
            <div className="absolute left-1.5 right-[17%] bottom-1.5 h-[14%] rounded border border-amber-400/40 bg-amber-500/10 flex items-center justify-center">
              <span className="text-[8px] font-mono text-amber-200">CAPTION EXCLUSION</span>
            </div>
          </>
        )}
      </div>
    );
  };

  const selectedClipAsset = selectedClip ? assetsById[selectedClip.asset_id] ?? null : null;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Uncluttered Sequence Header Bar */}
      <div
        style={{
          backgroundColor: 'var(--oc-surface)',
          borderBottom: '1px solid var(--oc-border)',
        }}
        className="h-10 px-4 flex items-center justify-between gap-3 shrink-0"
      >
        {/* Left: Seamless Inline Title + Project Actions + Undo/Redo */}
        <div className="flex items-center gap-2 min-w-0">
          <input
            type="text"
            value={project.name}
            onChange={(e) => commitProjectChange((p) => ({ ...p, name: e.target.value }))}
            className="h-7 w-40 px-2 rounded-md text-xs font-semibold bg-transparent border border-transparent hover:border-[var(--oc-border)] focus:border-[var(--oc-accent)] focus:bg-[var(--oc-input)] outline-none transition-colors"
            title="Rename sequence"
          />

          <div
            style={{
              backgroundColor: 'var(--oc-input)',
              border: '1px solid var(--oc-border)',
            }}
            className="inline-flex items-center rounded-md p-0.5"
          >
            <button
              type="button"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              title="Undo (Ctrl+Z)"
              className="h-5 px-2 rounded text-[11px] oc-btn-ghost disabled:opacity-30"
            >
              Undo
            </button>
            <button
              type="button"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              title="Redo (Ctrl+Y)"
              className="h-5 px-2 rounded text-[11px] oc-btn-ghost disabled:opacity-30"
            >
              Redo
            </button>
          </div>

          <button
            type="button"
            disabled={savingProject}
            onClick={handleSaveProject}
            className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-ghost"
          >
            {savingProject ? 'Saving...' : saveNotice || 'Save'}
          </button>

          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setProjectRaw(createBlankProject());
              setUndoStack([]);
              setRedoStack([]);
              setPlayhead(0);
              setSelectedClipId(null);
              setSelectedTitleId(null);
            }}
            className="h-7 px-2 rounded-md text-[11px] font-medium oc-btn-ghost"
          >
            New
          </button>

          <button
            type="button"
            onClick={handleExportProjectJson}
            className="h-7 px-2 rounded-md text-[11px] font-mono oc-btn-ghost"
            title="Export portable .omnicut.json project file"
          >
            JSON↓
          </button>

          <button
            type="button"
            onClick={() => jsonImportRef.current?.click()}
            className="h-7 px-2 rounded-md text-[11px] font-mono oc-btn-ghost"
            title="Import portable .omnicut.json project file"
          >
            JSON↑
          </button>
          <input
            ref={jsonImportRef}
            type="file"
            accept=".json,application/json"
            onChange={handleImportProjectJson}
            className="hidden"
          />

          {savedProjects.length > 0 && (
            <select
              value=""
              onChange={(e) => handleLoadProject(e.target.value)}
              className="h-7 px-2 rounded-md text-[11px] oc-input max-w-[116px]"
            >
              <option value="">Projects...</option>
              {savedProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Center/Right: Canvas Aspect, Framing & Export */}
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="oc-segmented">
            {(['16:9', '9:16', '1:1'] as AspectRatio[]).map((ratio) => (
              <button
                key={ratio}
                type="button"
                data-active={project.aspect_ratio === ratio}
                onClick={() => commitProjectChange((p) => ({ ...p, aspect_ratio: ratio }))}
                className="oc-segmented-item h-6 px-2.5 font-mono"
              >
                {ratio}
              </button>
            ))}
          </div>

          <div className="hidden sm:inline-flex oc-segmented">
            {(
              [
                { id: 'fit', label: 'Fit' },
                { id: 'fill', label: 'Fill' },
                { id: 'blur_bg', label: 'Blur' },
              ] as Array<{ id: FramingMode; label: string }>
            ).map((fm) => (
              <button
                key={fm.id}
                type="button"
                data-active={project.framing_mode === fm.id}
                onClick={() => commitProjectChange((p) => ({ ...p, framing_mode: fm.id }))}
                className="oc-segmented-item h-6 px-2.5"
              >
                {fm.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={project.clips.length === 0 && project.titles.length === 0}
            onClick={() => {
              setIsPlaying(false);
              setExportModalOpen(true);
            }}
            className="h-7 px-4 rounded-md text-xs font-semibold oc-btn-primary disabled:opacity-35"
          >
            Export
          </button>
        </div>
      </div>

      {/* Upper 3-Pane NLE Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden">
        {/* 1. Left Pane: Clean Hover-Action Media Bin with Search & V2 Quick-PiP (3 cols) */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingFiles(true);
          }}
          onDragLeave={() => setIsDraggingFiles(false)}
          onDrop={handleBinDrop}
          style={{
            borderRight: '1px solid var(--oc-border)',
            outline: isDraggingFiles ? '2px solid var(--oc-accent)' : 'none',
            outlineOffset: '-2px',
          }}
          className="lg:col-span-3 flex flex-col min-h-0 overflow-hidden"
        >
          <div
            style={{ borderBottom: '1px solid var(--oc-border)' }}
            className="h-9 px-3 flex items-center justify-between gap-2 shrink-0"
          >
            <span className="text-xs font-medium shrink-0">
              Media{' '}
              <span style={{ color: 'var(--oc-muted)' }} className="font-mono text-[11px]">
                {mediaAssets.length}
              </span>
            </span>

            {mediaAssets.length > 2 && (
              <input
                type="text"
                value={binFilterQuery}
                onChange={(e) => setBinFilterQuery(e.target.value)}
                placeholder="Filter..."
                className="h-6 w-24 px-2 rounded text-[11px] oc-input"
              />
            )}

            <button
              type="button"
              disabled={importingFiles}
              onClick={handleNativeOrBrowserImport}
              className="h-6 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary shrink-0"
            >
              {importingFiles ? 'Loading...' : 'Import'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,audio/*,image/*"
              onChange={handleFileInputChange}
              className="hidden"
            />
          </div>

          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {mediaAssets.length === 0 ? (
              <div
                style={{ borderColor: 'var(--oc-border)', color: 'var(--oc-muted)' }}
                className="h-full rounded-lg border border-dashed flex items-center justify-center text-center p-5 text-xs"
              >
                Drop video, audio, or image files here, or double-click items to add to timeline.
              </div>
            ) : (
              filteredMediaAssets.map((asset) => {
                const isSelected = selectedBinAssetId === asset.id;
                const thumbSrc = resolveBackendMediaUrl(asset.thumbnail);

                return (
                  <div
                    key={asset.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/x-omnicut-asset', asset.id);
                    }}
                    onClick={() => onSelectBinAsset(asset.id)}
                    onDoubleClick={() => addAssetToTrack(asset)}
                    style={{
                      backgroundColor: isSelected ? 'var(--oc-active)' : 'transparent',
                      borderColor: isSelected ? 'var(--oc-border-strong)' : 'transparent',
                    }}
                    className="group relative rounded-md border p-1.5 flex items-center gap-2.5 cursor-pointer hover:bg-[var(--oc-hover)] transition-colors"
                  >
                    <div
                      style={{ borderColor: 'var(--oc-border)' }}
                      className="w-14 aspect-video rounded bg-black border overflow-hidden shrink-0 flex items-center justify-center relative"
                    >
                      {thumbSrc ? (
                        <img
                          src={thumbSrc}
                          alt={asset.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span className="text-[8.5px] font-mono uppercase text-neutral-500">
                          {asset.media_type}
                        </span>
                      )}
                      {asset.duration > 0 && (
                        <span className="absolute bottom-0.5 right-0.5 px-1 rounded-[2px] bg-black/80 text-[8.5px] font-mono text-neutral-200 tabular-nums">
                          {formatDuration(asset.duration)}
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium truncate" title={asset.name}>
                        {asset.name}
                      </p>
                      <p
                        style={{ color: 'var(--oc-muted)' }}
                        className="text-[10.5px] font-mono tabular-nums mt-0.5"
                      >
                        {asset.width && asset.height ? `${asset.width}×${asset.height} · ` : ''}
                        {formatBytes(asset.size_bytes)}
                      </p>
                    </div>

                    {/* Hover-Only Clean Quick Actions (V1 Add, V2 PiP, A1 Audio, Remove) */}
                    <div
                      style={{ backgroundColor: 'var(--oc-elevated)' }}
                      className="opacity-0 group-hover:opacity-100 flex items-center gap-1 px-1 py-0.5 rounded shadow-sm transition-opacity shrink-0"
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          addAssetToTrack(asset);
                        }}
                        title="Append to Primary Track"
                        className="h-5 px-1.5 rounded text-[10px] font-semibold oc-btn-primary"
                      >
                        Add
                      </button>
                      {(asset.media_type === 'video' || asset.media_type === 'image') && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            addAssetToTrack(asset, 'overlay');
                          }}
                          title="Place on V2 Picture-in-Picture Overlay track at playhead"
                          className="h-5 px-1.5 rounded text-[10px] font-mono oc-btn-secondary"
                        >
                          V2
                        </button>
                      )}
                      {asset.media_type === 'video' && asset.has_audio && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            addAssetToTrack(asset, 'audio');
                          }}
                          title="Add audio only to A1"
                          className="h-5 px-1.5 rounded text-[10px] font-mono oc-btn-secondary"
                        >
                          A1
                        </button>
                      )}
                      {asset.has_audio && onSendToDjDeck && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSendToDjDeck(asset.id);
                          }}
                          title="Load track into DJ Place Dual-Deck Mixer"
                          className="h-5 px-1.5 rounded text-[10px] font-mono oc-btn-secondary text-cyan-400"
                        >
                          DJ
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          api.deleteMediaAsset(asset.id).then(() => onAssetDeleted(asset.id));
                        }}
                        title="Remove from Bin"
                        className="h-5 px-1.5 rounded text-[10px] oc-btn-ghost hover:text-rose-400"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* 2. Center Pane: Reference Program Monitor + Guides + Live PiP (6 cols) */}
        <section
          style={{ borderRight: '1px solid var(--oc-border)' }}
          className="lg:col-span-6 flex flex-col min-h-0 overflow-hidden bg-[#07080a]"
        >
          <div
            style={{
              backgroundColor: 'var(--oc-surface)',
              borderBottom: '1px solid var(--oc-border)',
            }}
            className="h-9 px-3.5 flex items-center justify-between shrink-0 text-xs"
          >
            <span style={{ color: 'var(--oc-muted)' }} className="font-medium">
              Program Monitor
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowScopes((s) => !s)}
                style={{
                  color: showScopes ? 'var(--oc-accent)' : 'var(--oc-muted)',
                }}
                className="h-6 px-2 rounded-md text-[11px] font-medium oc-btn-ghost"
                title="Toggle Live RGB Histogram Scope"
              >
                Scopes
              </button>

              <button
                type="button"
                onClick={() =>
                  setGuideMode((curr) =>
                    curr === 'off' ? 'grid' : curr === 'grid' ? 'safe' : 'off'
                  )
                }
                style={{
                  color: guideMode !== 'off' ? 'var(--oc-accent)' : 'var(--oc-muted)',
                }}
                className="h-6 px-2 rounded-md text-[11px] font-medium oc-btn-ghost"
                title="Cycle Canvas Guides: Off / 3x3 Grid / Safe Zone"
              >
                {guideMode === 'off'
                  ? 'Guides'
                  : guideMode === 'grid'
                    ? 'Guides: 3×3'
                    : 'Guides: Safe'}
              </button>

              {activeVideoClip && activeVideoAsset?.media_type === 'video' && (
                <button
                  type="button"
                  disabled={capturingSnap}
                  onClick={handleCaptureSnapshot}
                  className="h-6 px-2 rounded-md text-[11px] font-medium oc-btn-ghost"
                  title="Save lossless PNG frame at playhead"
                >
                  {capturingSnap ? 'Saving...' : snapNotice || 'Frame PNG'}
                </button>
              )}
              <span className="font-mono text-[11px] tabular-nums">{formatTimecode(playhead)}</span>
            </div>
          </div>

          <div className="flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden">
            <div
              ref={stageRef}
              style={stageAspectStyle}
              className="relative bg-black border border-white/[0.08] overflow-hidden flex items-center justify-center shadow-2xl"
            >
              {activeVideoClip && activeVideoAsset ? (
                <>
                  {project.framing_mode === 'blur_bg' &&
                    (activeVideoAsset.media_type === 'video' ? (
                      <video
                        ref={blurBgVideoRef}
                        src={resolveBackendMediaUrl(activeVideoAsset.stream_url) || undefined}
                        playsInline
                        muted
                        style={{ opacity: activeClipVisualStyles.opacity }}
                        className="absolute inset-0 w-full h-full object-cover scale-110 blur-xl brightness-75 pointer-events-none"
                      />
                    ) : (
                      <img
                        src={resolveBackendMediaUrl(activeVideoAsset.stream_url) || undefined}
                        alt=""
                        style={{ opacity: activeClipVisualStyles.opacity }}
                        className="absolute inset-0 w-full h-full object-cover scale-110 blur-xl brightness-75 pointer-events-none"
                      />
                    ))}

                  {activeVideoAsset.media_type === 'video' ? (
                    <video
                      ref={programVideoRef}
                      crossOrigin="anonymous"
                      src={resolveBackendMediaUrl(activeVideoAsset.stream_url) || undefined}
                      playsInline
                      style={{
                        filter: activeClipVisualStyles.filterCss,
                        opacity: activeClipVisualStyles.opacity,
                        transform: activeClipVisualStyles.transformCss,
                      }}
                      className={`relative z-10 w-full h-full ${
                        project.framing_mode === 'fill' ? 'object-cover' : 'object-contain'
                      }`}
                    />
                  ) : (
                    <img
                      src={resolveBackendMediaUrl(activeVideoAsset.stream_url) || undefined}
                      alt={activeVideoClip.name}
                      style={{
                        filter: activeClipVisualStyles.filterCss,
                        opacity: activeClipVisualStyles.opacity,
                        transform: activeClipVisualStyles.transformCss,
                      }}
                      className={`relative z-10 w-full h-full ${
                        project.framing_mode === 'fill' ? 'object-cover' : 'object-contain'
                      }`}
                    />
                  )}

                  {activeClipVisualStyles.flashWhiteAlpha > 0.01 && (
                    <div
                      style={{
                        backgroundColor: `rgba(255,255,255,${activeClipVisualStyles.flashWhiteAlpha.toFixed(3)})`,
                      }}
                      className="absolute inset-0 z-20 pointer-events-none"
                    />
                  )}

                  {activeClipVisualStyles.hasVignette && (
                    <div
                      style={{
                        background:
                          'radial-gradient(circle, rgba(0,0,0,0) 52%, rgba(0,0,0,0.68) 100%)',
                      }}
                      className="absolute inset-0 z-10 pointer-events-none"
                    />
                  )}
                </>
              ) : (
                !activeOverlayClip && (
                  <div className="text-center px-6">
                    <div className="text-xs font-medium text-neutral-400">
                      {project.clips.length === 0 && project.titles.length === 0
                        ? 'No clips in sequence'
                        : 'Empty frame'}
                    </div>
                    {project.clips.length === 0 && project.titles.length === 0 && (
                      <div className="text-[11px] text-neutral-600 mt-1">
                        Double-click or drag media onto V1, V2, A1, or VO below
                      </div>
                    )}
                  </div>
                )
              )}

              {activeVideoClip && activeVideoClip.blur_region_enabled && (
                <div
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setSelectedTitleId(null);
                    setSelectedClipId(activeVideoClip.id);
                    setDraggingBlurClipId(activeVideoClip.id);
                  }}
                  title="Privacy Blur Region — Drag to reposition"
                  style={{
                    left: `${activeVideoClip.blur_x_pct ?? 50}%`,
                    top: `${activeVideoClip.blur_y_pct ?? 50}%`,
                    width: `${activeVideoClip.blur_w_pct ?? 28}%`,
                    height: `${activeVideoClip.blur_h_pct ?? 18}%`,
                    transform: 'translate(-50%, -50%)',
                    backdropFilter: 'blur(15px)',
                    WebkitBackdropFilter: 'blur(15px)',
                    border:
                      activeVideoClip.id === selectedClipId
                        ? '1.5px dashed rgba(56, 189, 248, 0.85)'
                        : '1px solid rgba(255,255,255,0.12)',
                  }}
                  className="absolute z-20 rounded-[3px] cursor-move bg-white/[0.03]"
                />
              )}

              {renderLivePipOverlay()}
              {renderLiveTitleOverlays()}
              {activeSubtitleCue &&
                renderLiveSubtitleOverlay(activeSubtitleCue, project.subtitle_style)}
              {renderMonitorGuides()}

              {showScopes && (
                <div className="absolute top-2.5 left-2.5 z-40 rounded-md border border-white/15 overflow-hidden shadow-lg pointer-events-none">
                  <div className="px-2 py-0.5 bg-black/85 text-[8.5px] font-mono text-neutral-300 flex justify-between">
                    <span>RGB PARADE</span>
                    <span className="text-cyan-400">REC.709</span>
                  </div>
                  <canvas ref={scopeCanvasRef} width={136} height={54} className="block" />
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 3. Right Pane: Underline-Tabbed Studio Inspector (3 cols) */}
        <section className="lg:col-span-3 flex flex-col min-h-0 overflow-hidden">
          <div
            style={{ borderBottom: '1px solid var(--oc-border)' }}
            className="h-9 px-2 flex items-center justify-between shrink-0"
          >
            {(
              [
                { id: 'inspector', label: 'Clip' },
                { id: 'filters', label: 'Color' },
                { id: 'titles', label: 'Titles' },
                { id: 'audio', label: 'Audio' },
                { id: 'captions', label: 'Captions' },
              ] as const
            ).map((tab) => {
              const active = rightTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRightTab(tab.id)}
                  style={{
                    color: active ? 'var(--oc-text)' : 'var(--oc-muted)',
                    borderBottom: active
                      ? '2px solid var(--oc-accent)'
                      : '2px solid transparent',
                  }}
                  className="h-full px-2 text-[11.5px] font-medium transition-colors"
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-4 text-xs">
            {rightTab === 'filters' && (
              <FiltersPanel
                selectedClip={selectedClip}
                videoClipCount={videoClipCount}
                onUpdateClip={updateClip}
                onApplyPresetToAllVideo={handleApplyFilterPresetToAllVideo}
                onApplyTransitionToAllCuts={handleApplyTransitionToAllCuts}
              />
            )}

            {rightTab === 'titles' && (
              <TitlesPanel
                titles={project.titles}
                selectedTitleId={selectedTitleId}
                playhead={playhead}
                onSelectTitle={(tid) => {
                  setSelectedClipId(null);
                  setSelectedTitleId(tid);
                }}
                onAddTitle={handleAddTitle}
                onUpdateTitle={updateTitle}
                onDeleteTitle={deleteTitle}
                onSeek={(sec) => {
                  setIsPlaying(false);
                  setPlayhead(sec);
                }}
              />
            )}

            {rightTab === 'audio' && (
              <VoiceAudioPanel
                mediaAssets={mediaAssets}
                selectedClip={selectedClip}
                selectedBinAssetId={selectedBinAssetId}
                playhead={playhead}
                audioSepTasks={audioSepTasks}
                onAudioSepTaskUpsert={onAudioSepTaskUpsert}
                onVoiceoverRecorded={handleVoiceoverRecorded}
                onSfxGenerated={handleSfxGenerated}
                onPlaceStemOnTrack={handlePlaceStemOnTrack}
                onSplitClipToStems={handleSplitClipToStems}
                onSetPlayingForDub={(play) => {
                  if (play && sequenceDuration > 0) setIsPlaying(true);
                  if (!play) setIsPlaying(false);
                }}
              />
            )}

            {rightTab === 'captions' && (
              <SubtitlesPanel
                projectName={project.name}
                aspectRatio={project.aspect_ratio}
                mediaAssets={mediaAssets}
                clips={project.clips}
                subtitles={project.subtitles}
                style={project.subtitle_style}
                burnSubtitles={project.burn_subtitles}
                playhead={playhead}
                activeTask={activeTranscribeTask}
                onTranscribeStarted={(task) => {
                  setActiveTranscribeId(task.task_id);
                  onTranscribeTaskUpsert(task);
                }}
                onChangeSubtitles={(cues) =>
                  commitProjectChange((p) => ({ ...p, subtitles: cues }))
                }
                onChangeStyle={(patch) =>
                  commitProjectChange((p) => ({
                    ...p,
                    subtitle_style: { ...p.subtitle_style, ...patch },
                  }))
                }
                onChangeBurnSubtitles={(burn) =>
                  commitProjectChange((p) => ({ ...p, burn_subtitles: burn }))
                }
                onSeek={(sec) => {
                  setIsPlaying(false);
                  setPlayhead(sec);
                }}
              />
            )}

            {rightTab === 'inspector' && (
              <div className="space-y-4">
                {selectedClip ? (
                  <>
                    {/* Figma-Style Aligned Property Rows */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <span style={{ color: 'var(--oc-muted)' }}>Name</span>
                        <input
                          type="text"
                          value={selectedClip.name}
                          onChange={(e) => updateClip(selectedClip.id, { name: e.target.value })}
                          className="w-40 h-7 px-2 rounded-md text-xs oc-input"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <span style={{ color: 'var(--oc-muted)' }}>Track</span>
                        <select
                          value={selectedClip.track}
                          onChange={(e) =>
                            updateClip(selectedClip.id, { track: e.target.value as TrackKind })
                          }
                          className="w-40 h-7 px-2 rounded-md text-xs oc-input"
                        >
                          <option value="overlay">V2 · Overlay (PiP)</option>
                          <option value="video">V1 · Video</option>
                          <option value="audio">A1 · Audio</option>
                          <option value="voiceover">VO · Voice</option>
                        </select>
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <span style={{ color: 'var(--oc-muted)' }}>Position (s)</span>
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          value={selectedClip.timeline_start}
                          onChange={(e) =>
                            updateClip(selectedClip.id, {
                              timeline_start: Math.max(0, Number(e.target.value) || 0),
                            })
                          }
                          className="w-28 h-7 px-2 rounded-md text-xs font-mono oc-input text-right"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <span style={{ color: 'var(--oc-muted)' }}>Trim In / Out</span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={0}
                            step={0.1}
                            value={selectedClip.source_start}
                            onChange={(e) => {
                              const val = Math.max(
                                0,
                                Math.min(
                                  selectedClip.source_end - 0.1,
                                  Number(e.target.value) || 0
                                )
                              );
                              updateClip(selectedClip.id, { source_start: Number(val.toFixed(3)) });
                            }}
                            className="w-[62px] h-7 px-1.5 rounded-md text-xs font-mono oc-input text-right"
                          />
                          <input
                            type="number"
                            min={selectedClip.source_start + 0.1}
                            step={0.1}
                            value={selectedClip.source_end}
                            onChange={(e) => {
                              const asset = assetsById[selectedClip.asset_id];
                              const maxD =
                                asset && asset.media_type !== 'image' && asset.duration > 0
                                  ? asset.duration
                                  : 3600;
                              const val = Math.max(
                                selectedClip.source_start + 0.1,
                                Math.min(maxD, Number(e.target.value) || selectedClip.source_end)
                              );
                              updateClip(selectedClip.id, { source_end: Number(val.toFixed(3)) });
                            }}
                            className="w-[62px] h-7 px-1.5 rounded-md text-xs font-mono oc-input text-right"
                          />
                        </div>
                      </div>
                    </div>

                    {/* V2 Picture-in-Picture Layout Controls */}
                    {selectedClip.track === 'overlay' && (
                      <div
                        style={{ borderTop: '1px solid var(--oc-border)' }}
                        className="pt-3.5 space-y-2.5"
                      >
                        <div className="flex items-center justify-between">
                          <span style={{ color: 'var(--oc-muted)' }}>PiP Size</span>
                          <span className="font-mono tabular-nums">
                            {Math.round((selectedClip.pip_scale ?? 0.34) * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={12}
                          max={100}
                          value={Math.round((selectedClip.pip_scale ?? 0.34) * 100)}
                          onChange={(e) =>
                            updateClip(selectedClip.id, {
                              pip_scale: Number(e.target.value) / 100,
                            })
                          }
                          className="w-full"
                        />

                        <div className="grid grid-cols-5 gap-1">
                          {(
                            [
                              { label: 'TL', x: 22, y: 22 },
                              { label: 'TR', x: 78, y: 22 },
                              { label: 'Center', x: 50, y: 50 },
                              { label: 'BL', x: 22, y: 76 },
                              { label: 'BR', x: 78, y: 76 },
                            ] as const
                          ).map((pos) => (
                            <button
                              key={pos.label}
                              type="button"
                              onClick={() =>
                                updateClip(selectedClip.id, {
                                  pip_x_pct: pos.x,
                                  pip_y_pct: pos.y,
                                })
                              }
                              className="h-6 rounded text-[10px] font-mono oc-btn-secondary"
                            >
                              {pos.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Spatial Transform (V1 & V2) */}
                    {(selectedClip.track === 'video' || selectedClip.track === 'overlay') && (
                      <div
                        style={{ borderTop: '1px solid var(--oc-border)' }}
                        className="pt-3.5 space-y-2.5"
                      >
                        <div className="flex items-center justify-between">
                          <span style={{ color: 'var(--oc-muted)' }}>Zoom / Orientation</span>
                          <span className="font-mono tabular-nums">
                            {Math.round((selectedClip.zoom ?? 1) * 100)}%
                          </span>
                        </div>

                        <input
                          type="range"
                          min={50}
                          max={220}
                          value={Math.round((selectedClip.zoom ?? 1) * 100)}
                          onChange={(e) =>
                            updateClip(selectedClip.id, { zoom: Number(e.target.value) / 100 })
                          }
                          className="w-full"
                        />

                        <div className="grid grid-cols-4 gap-1.5">
                          <button
                            type="button"
                            onClick={() => updateClip(selectedClip.id, { zoom: 1.0 })}
                            className="h-6 rounded-md text-[10.5px] font-mono oc-btn-secondary"
                          >
                            100%
                          </button>
                          <button
                            type="button"
                            onClick={() => updateClip(selectedClip.id, { zoom: 1.18 })}
                            className="h-6 rounded-md text-[10.5px] font-mono oc-btn-secondary"
                          >
                            118%
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateClip(selectedClip.id, { flip_h: !selectedClip.flip_h })
                            }
                            style={{
                              borderColor: selectedClip.flip_h
                                ? 'var(--oc-accent)'
                                : 'var(--oc-border)',
                            }}
                            className="h-6 rounded-md border text-[10.5px] oc-btn-secondary"
                          >
                            Mirror
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const nextRot = (((selectedClip.rotation ?? 0) + 90) % 360) as
                                | 0
                                | 90
                                | 180
                                | 270;
                              updateClip(selectedClip.id, { rotation: nextRot });
                            }}
                            className="h-6 rounded-md text-[10.5px] font-mono oc-btn-secondary"
                          >
                            {selectedClip.rotation ?? 0}°
                          </button>
                        </div>

                        {selectedClip.track === 'video' && (
                          <>
                            <div className="flex items-center justify-between gap-2 pt-1">
                              <span style={{ color: 'var(--oc-muted)' }}>Camera Motion</span>
                              <select
                                value={selectedClip.motion_preset || 'none'}
                                onChange={(e) =>
                                  updateClip(selectedClip.id, {
                                    motion_preset: e.target.value as MotionPresetId,
                                  })
                                }
                                className="w-36 h-7 px-2 rounded-md text-xs oc-input"
                              >
                                <option value="none">Static (None)</option>
                                <option value="zoom_in">Slow Zoom In</option>
                                <option value="zoom_out">Slow Zoom Out</option>
                                <option value="pan_left">Pan Right → Left</option>
                                <option value="pan_right">Pan Left → Right</option>
                              </select>
                            </div>

                            <div className="pt-1 space-y-2">
                              <Switch
                                checked={Boolean(selectedClip.blur_region_enabled)}
                                onChange={(v) =>
                                  updateClip(selectedClip.id, { blur_region_enabled: v })
                                }
                                label="Privacy blur / censor region"
                              />

                              {selectedClip.blur_region_enabled && (
                                <div className="grid grid-cols-2 gap-2">
                                  <div>
                                    <div className="flex justify-between text-[10.5px]">
                                      <span style={{ color: 'var(--oc-muted)' }}>Box W</span>
                                      <span className="font-mono">
                                        {Math.round(selectedClip.blur_w_pct ?? 28)}%
                                      </span>
                                    </div>
                                    <input
                                      type="range"
                                      min={6}
                                      max={90}
                                      value={Math.round(selectedClip.blur_w_pct ?? 28)}
                                      onChange={(e) =>
                                        updateClip(selectedClip.id, {
                                          blur_w_pct: Number(e.target.value),
                                        })
                                      }
                                      className="w-full"
                                    />
                                  </div>
                                  <div>
                                    <div className="flex justify-between text-[10.5px]">
                                      <span style={{ color: 'var(--oc-muted)' }}>Box H</span>
                                      <span className="font-mono">
                                        {Math.round(selectedClip.blur_h_pct ?? 18)}%
                                      </span>
                                    </div>
                                    <input
                                      type="range"
                                      min={6}
                                      max={90}
                                      value={Math.round(selectedClip.blur_h_pct ?? 18)}
                                      onChange={(e) =>
                                        updateClip(selectedClip.id, {
                                          blur_h_pct: Number(e.target.value),
                                        })
                                      }
                                      className="w-full"
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {/* Speed */}
                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Speed</span>
                        <span className="font-mono">{selectedClip.speed}x</span>
                      </div>
                      <div className="oc-segmented w-full grid grid-cols-6">
                        {[0.5, 0.75, 1, 1.25, 1.5, 2].map((spd) => (
                          <button
                            key={spd}
                            type="button"
                            data-active={selectedClip.speed === spd}
                            onClick={() => updateClip(selectedClip.id, { speed: spd })}
                            className="oc-segmented-item h-6 font-mono text-[10.5px]"
                          >
                            {spd}x
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Audio Level & Switches */}
                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3.5 space-y-3"
                    >
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <span style={{ color: 'var(--oc-muted)' }}>Volume</span>
                          <span className="font-mono tabular-nums">
                            {selectedClip.muted
                              ? 'Muted'
                              : `${Math.round(selectedClip.volume * 100)}%`}
                          </span>
                        </div>

                        <input
                          type="range"
                          min={0}
                          max={200}
                          value={Math.round(selectedClip.volume * 100)}
                          onChange={(e) =>
                            updateClip(selectedClip.id, {
                              volume: Number(e.target.value) / 100,
                              muted: false,
                            })
                          }
                          className="w-full"
                        />
                      </div>

                      <Switch
                        checked={selectedClip.muted}
                        onChange={(v) => updateClip(selectedClip.id, { muted: v })}
                        label="Mute audio"
                      />

                      <Switch
                        checked={Boolean(selectedClip.denoise)}
                        onChange={(v) => updateClip(selectedClip.id, { denoise: v })}
                        label="Voice noise reduction"
                      />
                    </div>

                    {/* Smart AI & NLE Clip Operations */}
                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3.5 space-y-2"
                    >
                      <button
                        type="button"
                        disabled={cuttingSilence}
                        onClick={handleAutoCutSilence}
                        className="w-full h-7 rounded-md text-xs font-medium oc-btn-secondary disabled:opacity-40"
                      >
                        {cuttingSilence
                          ? 'Detecting pauses...'
                          : silenceNotice || 'Remove Silent Pauses'}
                      </button>

                      {selectedClipAsset?.has_audio && (
                        <button
                          type="button"
                          disabled={detectingBeats}
                          onClick={handleDetectAudioBeats}
                          className="w-full h-7 rounded-md text-xs font-medium oc-btn-secondary disabled:opacity-40"
                          title="Analyze music beat transients and place magnetic snap markers on timeline"
                        >
                          {detectingBeats
                            ? 'Analyzing rhythm...'
                            : beatNotice || 'Detect Music Beats → Markers'}
                        </button>
                      )}

                      {selectedClipAsset?.media_type === 'video' && (
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            disabled={detectingScenes}
                            onClick={handleDetectSceneCuts}
                            className="h-7 rounded-md text-[11.5px] font-medium oc-btn-secondary disabled:opacity-40"
                            title="Split clip automatically at every camera cut (FFmpeg scdet)"
                          >
                            {detectingScenes ? 'Scanning...' : sceneNotice || 'Detect Scenes'}
                          </button>

                          <button
                            type="button"
                            disabled={!selectedClipAsset.has_audio || selectedClip.muted}
                            onClick={handleDetachAudio}
                            className="h-7 rounded-md text-[11.5px] font-medium oc-btn-secondary disabled:opacity-35"
                            title="Extract audio onto A1 track and mute video clip"
                          >
                            Detach Audio
                          </button>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={handleSplitAtPlayhead}
                          className="h-7 rounded-md text-xs font-medium oc-btn-secondary"
                        >
                          Split Clip
                        </button>
                        <button
                          type="button"
                          onClick={handleDeleteSelected}
                          className="h-7 rounded-md text-xs font-medium border border-rose-500/25 text-rose-400 hover:bg-rose-500/10"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Canvas</span>
                        <span className="font-mono">
                          {project.aspect_ratio} · {project.framing_mode}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Duration</span>
                        <span className="font-mono tabular-nums">
                          {formatTimecode(sequenceDuration)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Media Clips</span>
                        <span className="font-mono tabular-nums">{project.clips.length}</span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Markers</span>
                        <span className="font-mono tabular-nums">
                          {project.markers?.length || 0}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Titles / Captions</span>
                        <span className="font-mono tabular-nums">
                          {project.titles.length} / {project.subtitles.length}
                        </span>
                      </div>
                    </div>

                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3 space-y-2.5"
                    >
                      <Switch
                        checked={Boolean(project.auto_duck_music)}
                        onChange={(v) => commitProjectChange((p) => ({ ...p, auto_duck_music: v }))}
                        label="Auto-duck A1 music under voice"
                        description="Sidechain ducks music whenever VO/V1 speaks"
                      />
                    </div>

                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3.5 space-y-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => handleAddTitle('headline')}
                        className="w-full h-7 px-2.5 rounded-md text-left text-xs font-medium oc-btn-secondary"
                      >
                        Add Title Overlay
                      </button>
                      <button
                        type="button"
                        onClick={handleAddMarker}
                        className="w-full h-7 px-2.5 rounded-md text-left text-xs font-medium oc-btn-secondary"
                      >
                        Drop Timeline Marker (M)
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('audio')}
                        className="w-full h-7 px-2.5 rounded-md text-left text-xs font-medium oc-btn-secondary"
                      >
                        Record Voiceover / Separate Stems
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('captions')}
                        className="w-full h-7 px-2.5 rounded-md text-left text-xs font-medium oc-btn-secondary"
                      >
                        Generate Auto-Captions
                      </button>
                      {onOpenDjPlace && (
                        <button
                          type="button"
                          onClick={onOpenDjPlace}
                          className="w-full h-7 px-2.5 rounded-md text-left text-xs font-medium oc-btn-secondary text-cyan-400"
                        >
                          Open DJ Place · Dual-Deck Mixer
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Multi-Track Timeline */}
      <TimelinePanel
        clips={project.clips}
        titles={project.titles}
        subtitles={project.subtitles}
        markers={project.markers || []}
        assetsById={assetsById}
        playhead={playhead}
        isPlaying={isPlaying}
        sequenceDuration={sequenceDuration}
        selectedClipId={selectedClipId}
        selectedTitleId={selectedTitleId}
        freezingFrame={freezingFrame}
        inPointSec={project.in_point_sec ?? null}
        outPointSec={project.out_point_sec ?? null}
        onSetInPoint={handleSetInPoint}
        onSetOutPoint={handleSetOutPoint}
        onClearInOut={handleClearInOut}
        onSelectClip={(cid) => {
          setSelectedClipId(cid);
          if (cid && rightTab === 'titles') setRightTab('inspector');
        }}
        onSelectTitle={(tid) => {
          setSelectedTitleId(tid);
          if (tid) setRightTab('titles');
        }}
        onSeek={(t) => {
          setIsPlaying(false);
          setPlayhead(t);
        }}
        onTogglePlay={handleTogglePlay}
        onSplitAtPlayhead={handleSplitAtPlayhead}
        onFreezeFrame={handleFreezeFrameAtPlayhead}
        onCloseGaps={handleCloseGaps}
        onAddMarker={handleAddMarker}
        onRemoveMarker={handleRemoveMarker}
        onDeleteSelected={handleDeleteSelected}
        onDuplicateSelected={handleDuplicateSelected}
        onUpdateClip={updateClip}
        onUpdateTitle={updateTitle}
        onDropAssetOnTrack={(assetId, track, startSec) => {
          const asset = assetsById[assetId];
          if (asset) addAssetToTrack(asset, track, startSec);
        }}
      />

      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        projectName={project.name}
        aspectRatio={project.aspect_ratio}
        framingMode={project.framing_mode}
        defaultFps={project.fps}
        clips={project.clips}
        titles={project.titles}
        subtitles={project.subtitles}
        subtitleStyle={project.subtitle_style}
        defaultBurnSubtitles={project.burn_subtitles}
        defaultNormalizeLoudness={project.normalize_loudness}
        defaultAutoDuckMusic={Boolean(project.auto_duck_music)}
        inPointSec={project.in_point_sec ?? null}
        outPointSec={project.out_point_sec ?? null}
        systemStatus={systemStatus}
        activeExportTask={activeExportTask}
        onExportStarted={(task) => {
          setActiveExportTaskId(task.task_id);
          onExportTaskUpsert(task);
        }}
        onExportImportedToBin={onAssetsImported}
      />
    </div>
  );
};
