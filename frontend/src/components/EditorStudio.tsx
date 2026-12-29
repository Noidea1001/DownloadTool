import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, resolveBackendMediaUrl } from '../services/api';
import type {
  AspectRatio,
  AudioSeparateTask,
  ExportTask,
  FramingMode,
  MediaAsset,
  ProjectState,
  ProjectSummary,
  SubtitleCue,
  SubtitleStyle,
  SystemStatus,
  TimelineClip,
  TitleOverlay,
  TrackKind,
  TranscribeTask,
  VisualFilterId,
} from '../types';
import { formatBytes, formatDuration, formatTimecode } from '../utils/formatters';
import { ExportModal } from './ExportModal';
import { computeClipPreviewStyles, FiltersPanel } from './FiltersPanel';
import { DEFAULT_SUBTITLE_STYLE, SubtitlesPanel } from './SubtitlesPanel';
import { getClipTimelineDuration, TimelinePanel } from './TimelinePanel';
import { TitlesPanel } from './TitlesPanel';
import { VoiceAudioPanel } from './VoiceAudioPanel';

type RightStudioTab = 'inspector' | 'filters' | 'titles' | 'audio' | 'captions';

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
}

function makeId(prefix = 'c'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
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
    subtitle_style: { ...DEFAULT_SUBTITLE_STYLE },
    burn_subtitles: true,
    normalize_loudness: false,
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
}) => {
  const [project, setProjectRaw] = useState<ProjectState>(createBlankProject);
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

  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedTitleId, setSelectedTitleId] = useState<string | null>(null);
  const [draggingMonitorTitleId, setDraggingMonitorTitleId] = useState<string | null>(null);

  const [playhead, setPlayhead] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [exportModalOpen, setExportModalOpen] = useState<boolean>(false);
  const [activeExportTaskId, setActiveExportTaskId] = useState<string | null>(null);
  const [activeTranscribeId, setActiveTranscribeId] = useState<string | null>(null);
  const appliedTranscribeIdsRef = useRef<Set<string>>(new Set());

  const [cuttingSilence, setCuttingSilence] = useState(false);
  const [silenceNotice, setSilenceNotice] = useState<string | null>(null);
  const [capturingSnap, setCapturingSnap] = useState(false);
  const [snapNotice, setSnapNotice] = useState<string | null>(null);

  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [importingFiles, setImportingFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const programVideoRef = useRef<HTMLVideoElement | null>(null);
  const blurBgVideoRef = useRef<HTMLVideoElement | null>(null);
  const audioElementsRef = useRef<Record<string, HTMLAudioElement>>({});
  const playheadRef = useRef<number>(0);
  playheadRef.current = playhead;

  const assetsById = useMemo(() => {
    const map: Record<string, MediaAsset> = {};
    for (const a of mediaAssets) map[a.id] = a;
    return map;
  }, [mediaAssets]);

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
    () => project.clips.filter((c) => c.track === 'video').length,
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

  const activeVideoClip = useMemo(() => {
    const matches = project.clips.filter((c) => {
      if (c.track !== 'video') return false;
      const end = c.timeline_start + getClipTimelineDuration(c);
      return playhead >= c.timeline_start && playhead < end;
    });
    return matches.length > 0 ? matches[matches.length - 1] : null;
  }, [playhead, project.clips]);

  const activeVideoAsset = activeVideoClip ? assetsById[activeVideoClip.asset_id] ?? null : null;

  const activeClipVisualStyles = useMemo(() => {
    if (!activeVideoClip) {
      return { filterCss: 'none', opacity: 1, hasVignette: false, transformCss: 'none' };
    }
    const elapsed = Math.max(0, playhead - activeVideoClip.timeline_start);
    const dur = getClipTimelineDuration(activeVideoClip);
    const base = computeClipPreviewStyles(activeVideoClip, elapsed, dur);

    const transforms: string[] = [];
    const z = activeVideoClip.zoom ?? 1;
    if (Math.abs(z - 1) > 0.01) transforms.push(`scale(${z.toFixed(2)})`);
    if (activeVideoClip.flip_h) transforms.push('scaleX(-1)');
    if (activeVideoClip.rotation) transforms.push(`rotate(${activeVideoClip.rotation}deg)`);

    return {
      ...base,
      transformCss: transforms.length > 0 ? transforms.join(' ') : 'none',
    };
  }, [activeVideoClip, playhead]);

  const activeTitles = useMemo(() => {
    return project.titles.filter(
      (t) => playhead >= t.timeline_start && playhead <= t.timeline_start + t.duration
    );
  }, [playhead, project.titles]);

  const activeSubtitleCue = useMemo(() => {
    return project.subtitles.find((cue) => playhead >= cue.start && playhead <= cue.end) ?? null;
  }, [playhead, project.subtitles]);

  // Interactive drag-to-position for Title Overlays directly inside Program Monitor
  useEffect(() => {
    if (!draggingMonitorTitleId) return;

    const onMove = (e: MouseEvent) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const xPct = Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100));
      const yPct = Math.max(5, Math.min(95, ((e.clientY - rect.top) / rect.height) * 100));

      commitProjectChange((prev) => ({
        ...prev,
        titles: prev.titles.map((t) =>
          t.id === draggingMonitorTitleId
            ? { ...t, x_pct: Number(xPct.toFixed(1)), y_pct: Number(yPct.toFixed(1)) }
            : t
        ),
      }));
    };

    const onUp = () => setDraggingMonitorTitleId(null);

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [commitProjectChange, draggingMonitorTitleId]);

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
  }, [isPlaying, sequenceDuration]);

  // Sync Program Monitor <video>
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
      };

      commitProjectChange((prev) => ({
        ...prev,
        clips: [...prev.clips, newClip],
      }));
      setSelectedTitleId(null);
      setSelectedClipId(newClip.id);
    },
    [commitProjectChange, project.clips]
  );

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
                bg_color: '#0284c7',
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
        clips: prev.clips.map((c) => (c.track === 'video' ? { ...c, filter_preset: preset } : c)),
      }));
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
        setSilenceNotice('No silent pauses detected');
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
      setSilenceNotice(`Cut ${res.removed_gaps} pauses (-${savedSec.toFixed(1)}s)`);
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
      setSnapNotice('Snapshot Saved');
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
    handleDeleteSelected,
    handleDuplicateSelected,
    handleRedo,
    handleSaveProject,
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

  // Live Program Monitor Title Overlays Renderer (Interactive Drag-to-Position!)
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
          title="Drag to reposition title overlay"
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
            outline: isSelected ? '1.5px dashed #38bdf8' : 'none',
            outlineOffset: '3px',
          }}
          className="absolute z-30 px-3 py-1 rounded-sm cursor-move select-none whitespace-pre-line text-center max-w-[88%]"
        >
          {displayTxt}
        </div>
      );
    });
  };

  // Live Program Monitor Subtitle Overlay Renderer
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
        className={`absolute left-[7%] right-[7%] ${posClass} pointer-events-none text-center z-20 select-none`}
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

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Studio Sequence Top Bar */}
      <div
        style={{
          backgroundColor: 'var(--oc-surface)',
          borderBottom: '1px solid var(--oc-border)',
        }}
        className="h-10 px-4 flex items-center justify-between gap-3 shrink-0"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <input
            type="text"
            value={project.name}
            onChange={(e) => commitProjectChange((p) => ({ ...p, name: e.target.value }))}
            className="h-7 w-36 px-2.5 rounded text-xs font-medium oc-input"
            title="Sequence Name"
          />

          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            title="Undo (Ctrl+Z)"
            className="h-7 px-2 rounded text-[11px] font-medium oc-btn-secondary disabled:opacity-35"
          >
            Undo
          </button>

          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            title="Redo (Ctrl+Y)"
            className="h-7 px-2 rounded text-[11px] font-medium oc-btn-secondary disabled:opacity-35"
          >
            Redo
          </button>

          <button
            type="button"
            disabled={savingProject}
            onClick={handleSaveProject}
            className="h-7 px-2.5 rounded text-[11px] font-medium oc-btn-secondary"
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
            className="h-7 px-2 rounded text-[11px] font-medium oc-btn-secondary"
          >
            New
          </button>

          {savedProjects.length > 0 && (
            <select
              value=""
              onChange={(e) => handleLoadProject(e.target.value)}
              className="h-7 px-2 rounded text-[11px] oc-input max-w-[130px]"
            >
              <option value="">Open...</option>
              {savedProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.clip_count})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => handleAddTitle('headline')}
            className="hidden md:inline-flex items-center h-7 px-2.5 rounded text-[11px] font-medium oc-btn-secondary"
          >
            + Title
          </button>

          <div
            className="flex items-center rounded overflow-hidden border"
            style={{ borderColor: 'var(--oc-border)' }}
            title="Sequence Aspect Ratio"
          >
            {(['16:9', '9:16', '1:1'] as AspectRatio[]).map((ratio) => {
              const active = project.aspect_ratio === ratio;
              return (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => commitProjectChange((p) => ({ ...p, aspect_ratio: ratio }))}
                  style={{
                    backgroundColor: active ? 'var(--oc-active)' : 'transparent',
                    color: active ? '#38bdf8' : 'var(--oc-muted)',
                  }}
                  className="h-7 px-2 text-[11px] font-mono transition-colors"
                >
                  {ratio}
                </button>
              );
            })}
          </div>

          <div
            className="hidden sm:flex items-center rounded overflow-hidden border"
            style={{ borderColor: 'var(--oc-border)' }}
            title="Aspect Ratio Framing Mode"
          >
            {(
              [
                { id: 'fit', label: 'Fit' },
                { id: 'fill', label: 'Crop Fill' },
                { id: 'blur_bg', label: 'Blur BG' },
              ] as Array<{ id: FramingMode; label: string }>
            ).map((fm) => {
              const active = project.framing_mode === fm.id;
              return (
                <button
                  key={fm.id}
                  type="button"
                  onClick={() => commitProjectChange((p) => ({ ...p, framing_mode: fm.id }))}
                  style={{
                    backgroundColor: active ? 'var(--oc-active)' : 'transparent',
                    color: active ? '#38bdf8' : 'var(--oc-muted)',
                  }}
                  className="h-7 px-2 text-[11px] font-medium transition-colors"
                >
                  {fm.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={project.clips.length === 0 && project.titles.length === 0}
            onClick={() => {
              setIsPlaying(false);
              setExportModalOpen(true);
            }}
            className="h-7 px-3.5 rounded text-xs font-semibold oc-btn-primary disabled:opacity-40"
          >
            Export
          </button>
        </div>
      </div>

      {/* Upper 3-Pane NLE Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden">
        {/* 1. Left Pane: Media Bin (3 cols) */}
        <section
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingFiles(true);
          }}
          onDragLeave={() => setIsDraggingFiles(false)}
          onDrop={handleBinDrop}
          style={{
            borderRight: '1px solid var(--oc-border)',
            outline: isDraggingFiles ? '2px solid #38bdf8' : 'none',
            outlineOffset: '-2px',
          }}
          className="lg:col-span-3 flex flex-col min-h-0 overflow-hidden"
        >
          <div
            style={{ borderBottom: '1px solid var(--oc-border)' }}
            className="h-9 px-3 flex items-center justify-between shrink-0"
          >
            <span
              className="text-[10px] font-mono uppercase tracking-[0.1em]"
              style={{ color: 'var(--oc-muted)' }}
            >
              Media Bin ({mediaAssets.length})
            </span>
            <button
              type="button"
              disabled={importingFiles}
              onClick={handleNativeOrBrowserImport}
              className="h-6 px-2.5 rounded text-[11px] font-medium oc-btn-secondary"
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

          <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
            {mediaAssets.length === 0 ? (
              <div
                style={{ borderColor: 'var(--oc-border)', color: 'var(--oc-muted)' }}
                className="h-full rounded border border-dashed flex items-center justify-center text-center p-4 text-xs"
              >
                Drop video, audio, or image files here to start editing.
              </div>
            ) : (
              mediaAssets.map((asset) => {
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
                      borderColor: isSelected ? '#38bdf8' : 'var(--oc-border)',
                      backgroundColor: isSelected ? 'var(--oc-active)' : 'var(--oc-surface)',
                    }}
                    className="group rounded border p-2 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center gap-2.5">
                      <div
                        style={{ borderColor: 'var(--oc-border)' }}
                        className="w-16 aspect-video rounded-sm bg-black border overflow-hidden shrink-0 flex items-center justify-center relative"
                      >
                        {thumbSrc ? (
                          <img src={thumbSrc} alt={asset.name} className="w-full h-full object-cover" />
                        ) : (
                          <span className="text-[9px] font-mono uppercase text-neutral-500">
                            {asset.media_type}
                          </span>
                        )}
                        {asset.duration > 0 && (
                          <span className="absolute bottom-0.5 right-0.5 px-1 rounded-sm bg-black/80 text-[9px] font-mono text-neutral-200 tabular-nums">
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
                          className="text-[10px] font-mono tabular-nums mt-0.5"
                        >
                          {asset.width && asset.height ? `${asset.width}×${asset.height} · ` : ''}
                          {formatBytes(asset.size_bytes)}
                        </p>
                      </div>
                    </div>

                    <div
                      className="mt-2 pt-1.5 flex items-center justify-between gap-1.5"
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                    >
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            addAssetToTrack(asset);
                          }}
                          className="h-5 px-2 rounded-sm text-[10px] font-medium oc-btn-primary"
                        >
                          + {asset.media_type === 'audio' ? 'A1 Track' : 'V1 Track'}
                        </button>

                        {asset.media_type === 'video' && asset.has_audio && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              addAssetToTrack(asset, 'audio');
                            }}
                            className="h-5 px-1.5 rounded-sm text-[10px] font-mono oc-btn-secondary"
                            title="Place audio stream onto A1 Audio Track"
                          >
                            + A1
                          </button>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          api.deleteMediaAsset(asset.id).then(() => onAssetDeleted(asset.id));
                        }}
                        style={{ color: 'var(--oc-subtle)' }}
                        className="text-[10px] hover:text-rose-400"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* 2. Center Pane: Program Monitor (6 cols) */}
        <section
          style={{ borderRight: '1px solid var(--oc-border)' }}
          className="lg:col-span-6 flex flex-col min-h-0 overflow-hidden bg-black"
        >
          <div
            style={{
              backgroundColor: 'var(--oc-surface)',
              borderBottom: '1px solid var(--oc-border)',
            }}
            className="h-9 px-3 flex items-center justify-between shrink-0 text-[11px] font-mono"
          >
            <span style={{ color: 'var(--oc-muted)' }} className="uppercase tracking-[0.1em]">
              Program · {project.aspect_ratio} · {project.framing_mode.toUpperCase()}
            </span>

            <div className="flex items-center gap-2.5">
              {activeVideoClip && activeVideoAsset?.media_type === 'video' && (
                <button
                  type="button"
                  disabled={capturingSnap}
                  onClick={handleCaptureSnapshot}
                  className="h-6 px-2 rounded text-[10px] font-sans font-medium oc-btn-secondary"
                  title="Extract lossless PNG still frame at playhead"
                >
                  {capturingSnap ? 'Saving...' : snapNotice || 'Snapshot PNG'}
                </button>
              )}
              <span className="tabular-nums">{formatTimecode(playhead)}</span>
            </div>
          </div>

          <div className="flex-1 min-h-0 flex items-center justify-center p-3 overflow-hidden">
            <div
              ref={stageRef}
              style={stageAspectStyle}
              className="relative bg-neutral-950 border border-neutral-800 overflow-hidden flex items-center justify-center shadow-lg"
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
                <div className="text-center px-4">
                  <div className="text-[11px] font-mono uppercase tracking-widest text-neutral-500">
                    {project.clips.length === 0 && project.titles.length === 0
                      ? 'Sequence Empty'
                      : 'Black Frame'}
                  </div>
                  {project.clips.length === 0 && project.titles.length === 0 && (
                    <div className="text-xs text-neutral-600 mt-1">
                      Double-click or drag an item from the Media Bin onto the timeline below
                    </div>
                  )}
                </div>
              )}

              {/* Live Draggable T1 Motion Title Overlays */}
              {renderLiveTitleOverlays()}

              {/* Live CapCut-Style Subtitle Overlay */}
              {activeSubtitleCue &&
                renderLiveSubtitleOverlay(activeSubtitleCue, project.subtitle_style)}
            </div>
          </div>
        </section>

        {/* 3. Right Pane: Studio Tools (Clip | Color | Titles | Audio | Subs) (3 cols) */}
        <section className="lg:col-span-3 flex flex-col min-h-0 overflow-hidden">
          <div
            style={{ borderBottom: '1px solid var(--oc-border)' }}
            className="h-9 px-1 grid grid-cols-5 gap-0.5 items-center shrink-0"
          >
            {(
              [
                { id: 'inspector', label: 'Clip' },
                { id: 'filters', label: 'Color' },
                { id: 'titles', label: 'Titles' },
                { id: 'audio', label: 'Audio' },
                { id: 'captions', label: 'Subs' },
              ] as const
            ).map((tab) => {
              const active = rightTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRightTab(tab.id)}
                  style={{
                    backgroundColor: active ? 'var(--oc-active)' : 'transparent',
                    color: active ? 'var(--oc-text)' : 'var(--oc-muted)',
                  }}
                  className="h-7 rounded text-[10px] font-medium truncate transition-colors"
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-3.5 text-xs">
            {rightTab === 'filters' && (
              <FiltersPanel
                selectedClip={selectedClip}
                videoClipCount={videoClipCount}
                onUpdateClip={updateClip}
                onApplyPresetToAllVideo={handleApplyFilterPresetToAllVideo}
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
                    <div>
                      <label
                        style={{ color: 'var(--oc-muted)' }}
                        className="block text-[10px] font-mono uppercase mb-1"
                      >
                        Clip Label
                      </label>
                      <input
                        type="text"
                        value={selectedClip.name}
                        onChange={(e) => updateClip(selectedClip.id, { name: e.target.value })}
                        className="w-full h-8 px-2.5 rounded text-xs oc-input"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label
                          style={{ color: 'var(--oc-muted)' }}
                          className="block text-[10px] font-mono uppercase mb-1"
                        >
                          Timeline Start (s)
                        </label>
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
                          className="w-full h-8 px-2.5 rounded text-xs font-mono oc-input"
                        />
                      </div>

                      <div>
                        <label
                          style={{ color: 'var(--oc-muted)' }}
                          className="block text-[10px] font-mono uppercase mb-1"
                        >
                          Track Lane
                        </label>
                        <select
                          value={selectedClip.track}
                          onChange={(e) =>
                            updateClip(selectedClip.id, { track: e.target.value as TrackKind })
                          }
                          className="w-full h-8 px-2 rounded text-xs font-mono oc-input"
                        >
                          <option value="video">V1 · Video</option>
                          <option value="audio">A1 · Audio</option>
                          <option value="voiceover">VO · Voiceover</option>
                        </select>
                      </div>
                    </div>

                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3 grid grid-cols-2 gap-2.5"
                    >
                      <div>
                        <label
                          style={{ color: 'var(--oc-muted)' }}
                          className="block text-[10px] font-mono uppercase mb-1"
                        >
                          Trim In (s)
                        </label>
                        <input
                          type="number"
                          min={0}
                          step={0.1}
                          value={selectedClip.source_start}
                          onChange={(e) => {
                            const val = Math.max(
                              0,
                              Math.min(selectedClip.source_end - 0.1, Number(e.target.value) || 0)
                            );
                            updateClip(selectedClip.id, { source_start: Number(val.toFixed(3)) });
                          }}
                          className="w-full h-8 px-2.5 rounded text-xs font-mono oc-input"
                        />
                      </div>

                      <div>
                        <label
                          style={{ color: 'var(--oc-muted)' }}
                          className="block text-[10px] font-mono uppercase mb-1"
                        >
                          Trim Out (s)
                        </label>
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
                          className="w-full h-8 px-2.5 rounded text-xs font-mono oc-input"
                        />
                      </div>
                    </div>

                    {/* Spatial Transform (Video Clips) */}
                    {selectedClip.track === 'video' && (
                      <div
                        style={{ borderTop: '1px solid var(--oc-border)' }}
                        className="pt-3 space-y-2"
                      >
                        <div className="flex items-center justify-between">
                          <span
                            style={{ color: 'var(--oc-muted)' }}
                            className="text-[10px] font-mono uppercase"
                          >
                            Scale / Zoom
                          </span>
                          <span className="text-[11px] font-mono tabular-nums">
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
                          className="w-full accent-sky-500 cursor-pointer"
                        />

                        <div className="grid grid-cols-4 gap-1">
                          <button
                            type="button"
                            onClick={() => updateClip(selectedClip.id, { zoom: 1.0 })}
                            className="h-6 rounded text-[10px] font-mono oc-btn-secondary"
                          >
                            100%
                          </button>
                          <button
                            type="button"
                            onClick={() => updateClip(selectedClip.id, { zoom: 1.18 })}
                            className="h-6 rounded text-[10px] font-mono oc-btn-secondary"
                            title="118% Punch-in jump cut"
                          >
                            118%
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              updateClip(selectedClip.id, { flip_h: !selectedClip.flip_h })
                            }
                            style={{
                              borderColor: selectedClip.flip_h ? '#38bdf8' : 'var(--oc-border)',
                            }}
                            className="h-6 rounded border text-[10px] font-mono oc-btn-secondary"
                          >
                            Flip H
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
                            className="h-6 rounded text-[10px] font-mono oc-btn-secondary"
                          >
                            {selectedClip.rotation ?? 0}°
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Playback Speed */}
                    <div style={{ borderTop: '1px solid var(--oc-border)' }} className="pt-3">
                      <div className="flex items-center justify-between mb-1.5">
                        <span
                          style={{ color: 'var(--oc-muted)' }}
                          className="text-[10px] font-mono uppercase"
                        >
                          Playback Speed
                        </span>
                        <span className="text-[11px] font-mono">{selectedClip.speed}x</span>
                      </div>
                      <div className="grid grid-cols-6 gap-1">
                        {[0.5, 0.75, 1, 1.25, 1.5, 2].map((spd) => (
                          <button
                            key={spd}
                            type="button"
                            onClick={() => updateClip(selectedClip.id, { speed: spd })}
                            style={{
                              borderColor:
                                selectedClip.speed === spd ? '#38bdf8' : 'var(--oc-border)',
                              backgroundColor:
                                selectedClip.speed === spd
                                  ? 'var(--oc-active)'
                                  : 'var(--oc-elevated)',
                            }}
                            className="h-7 rounded border text-[10px] font-mono"
                          >
                            {spd}x
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Audio Gain, Mute & FFT Voice Denoise */}
                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3 space-y-2"
                    >
                      <div className="flex items-center justify-between">
                        <span
                          style={{ color: 'var(--oc-muted)' }}
                          className="text-[10px] font-mono uppercase"
                        >
                          Audio Gain & DSP
                        </span>
                        <span className="text-[11px] font-mono tabular-nums">
                          {selectedClip.muted
                            ? 'MUTED'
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
                        className="w-full accent-sky-500 cursor-pointer"
                      />

                      <div className="flex flex-col gap-1.5">
                        <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={selectedClip.muted}
                            onChange={(e) =>
                              updateClip(selectedClip.id, { muted: e.target.checked })
                            }
                            className="w-3.5 h-3.5 rounded accent-sky-500"
                          />
                          <span className="text-xs">Mute clip audio</span>
                        </label>

                        <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedClip.denoise)}
                            onChange={(e) =>
                              updateClip(selectedClip.id, { denoise: e.target.checked })
                            }
                            className="w-3.5 h-3.5 rounded accent-sky-500"
                          />
                          <span className="text-xs">FFT Voice Noise Reduction (afftdn)</span>
                        </label>
                      </div>
                    </div>

                    {/* Smart AI / FFmpeg Clip Actions */}
                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3 space-y-2"
                    >
                      <button
                        type="button"
                        disabled={cuttingSilence}
                        onClick={handleAutoCutSilence}
                        className="w-full h-8 rounded text-[11px] font-semibold oc-btn-secondary disabled:opacity-40"
                        title="Detect silent pauses via FFmpeg and ripple-cut dead air"
                      >
                        {cuttingSilence
                          ? 'Analyzing Audio Pauses...'
                          : silenceNotice || 'Auto-Cut Silent Pauses'}
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleSplitAtPlayhead}
                          className="flex-1 h-7 rounded text-[11px] font-medium oc-btn-secondary"
                        >
                          Split (Ctrl+B)
                        </button>
                        <button
                          type="button"
                          onClick={handleDeleteSelected}
                          className="h-7 px-3 rounded text-[11px] font-medium border border-rose-500/30 text-rose-300 hover:bg-rose-500/10"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="space-y-4">
                    <div className="space-y-2 text-xs">
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Aspect & Framing</span>
                        <span className="font-mono">
                          {project.aspect_ratio} ({project.framing_mode})
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Timeline Duration</span>
                        <span className="font-mono tabular-nums">
                          {formatTimecode(sequenceDuration)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>Media Clips</span>
                        <span className="font-mono tabular-nums">{project.clips.length}</span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>T1 Motion Titles</span>
                        <span className="font-mono tabular-nums">{project.titles.length}</span>
                      </div>
                      <div className="flex justify-between">
                        <span style={{ color: 'var(--oc-muted)' }}>SUB Captions</span>
                        <span className="font-mono tabular-nums">{project.subtitles.length}</span>
                      </div>
                    </div>

                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-3 space-y-1.5"
                    >
                      <div
                        style={{ color: 'var(--oc-muted)' }}
                        className="text-[10px] font-mono uppercase tracking-[0.1em] mb-2"
                      >
                        Studio Modules
                      </div>
                      <button
                        type="button"
                        onClick={() => setRightTab('titles')}
                        className="w-full h-7 px-2.5 rounded text-left text-[11px] font-medium oc-btn-secondary"
                      >
                        Motion Titles & Lower-Thirds (T1)
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('filters')}
                        className="w-full h-7 px-2.5 rounded text-left text-[11px] font-medium oc-btn-secondary"
                      >
                        Color Grading & Fade Transitions
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('audio')}
                        className="w-full h-7 px-2.5 rounded text-left text-[11px] font-medium oc-btn-secondary"
                      >
                        Voiceover Recorder & Demucs AI Split
                      </button>
                      <button
                        type="button"
                        onClick={() => setRightTab('captions')}
                        className="w-full h-7 px-2.5 rounded text-left text-[11px] font-medium oc-btn-secondary"
                      >
                        Auto-Subtitles (faster-whisper)
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Lower Multi-Track NLE Timeline Dock */}
      <TimelinePanel
        clips={project.clips}
        titles={project.titles}
        subtitles={project.subtitles}
        assetsById={assetsById}
        playhead={playhead}
        isPlaying={isPlaying}
        sequenceDuration={sequenceDuration}
        selectedClipId={selectedClipId}
        selectedTitleId={selectedTitleId}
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
        onDeleteSelected={handleDeleteSelected}
        onDuplicateSelected={handleDuplicateSelected}
        onUpdateClip={updateClip}
        onUpdateTitle={updateTitle}
        onDropAssetOnTrack={(assetId, track, startSec) => {
          const asset = assetsById[assetId];
          if (asset) addAssetToTrack(asset, track, startSec);
        }}
      />

      {/* Multi-Format Hardware-Accelerated Export Modal */}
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
