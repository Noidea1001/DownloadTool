import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../services/api';
import type {
  MediaAsset,
  SubtitleCue,
  TimelineClip,
  TitleOverlay,
  TrackKind,
} from '../types';
import { formatTimecode } from '../utils/formatters';

interface TimelinePanelProps {
  clips: TimelineClip[];
  titles: TitleOverlay[];
  subtitles: SubtitleCue[];
  assetsById: Record<string, MediaAsset>;
  playhead: number;
  isPlaying: boolean;
  sequenceDuration: number;
  selectedClipId: string | null;
  selectedTitleId: string | null;
  onSelectClip: (clipId: string | null) => void;
  onSelectTitle: (titleId: string | null) => void;
  onSeek: (timeSec: number) => void;
  onTogglePlay: () => void;
  onSplitAtPlayhead: () => void;
  onDeleteSelected: () => void;
  onDuplicateSelected: () => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  onUpdateTitle: (titleId: string, patch: Partial<TitleOverlay>) => void;
  onDropAssetOnTrack: (assetId: string, track: TrackKind, timelineStart: number) => void;
}

const HEADER_WIDTH = 136;

const TRACK_DEFS: Array<{
  id: TrackKind;
  code: string;
  label: string;
  accent: string;
}> = [
  { id: 'video', code: 'V1', label: 'Video', accent: '#0284c7' },
  { id: 'audio', code: 'A1', label: 'Audio / SFX', accent: '#059669' },
  { id: 'voiceover', code: 'VO', label: 'Voiceover', accent: '#7c3aed' },
];

type DragMode =
  | {
      kind: 'move';
      clipId: string;
      startX: number;
      origTimelineStart: number;
      clipDuration: number;
    }
  | {
      kind: 'trim-left';
      clipId: string;
      startX: number;
      origTimelineStart: number;
      origSourceStart: number;
      origSourceEnd: number;
      speed: number;
    }
  | {
      kind: 'trim-right';
      clipId: string;
      startX: number;
      origSourceStart: number;
      origSourceEnd: number;
      maxAssetDuration: number;
      speed: number;
    }
  | {
      kind: 'title-move';
      titleId: string;
      startX: number;
      origStart: number;
      duration: number;
    }
  | {
      kind: 'title-trim-left';
      titleId: string;
      startX: number;
      origStart: number;
      origDuration: number;
    }
  | {
      kind: 'title-trim-right';
      titleId: string;
      startX: number;
      origDuration: number;
    }
  | {
      kind: 'scrub';
    };

export function getClipTimelineDuration(clip: TimelineClip): number {
  return Math.max(0.05, (clip.source_end - clip.source_start) / clip.speed);
}

const ClipWaveformSvg: React.FC<{
  peaks: number[];
  assetDuration: number;
  sourceStart: number;
  sourceEnd: number;
  widthPx: number;
  color: string;
}> = React.memo(({ peaks, assetDuration, sourceStart, sourceEnd, widthPx, color }) => {
  if (!peaks.length || assetDuration <= 0 || widthPx < 24) return null;

  const startRatio = Math.max(0, Math.min(1, sourceStart / assetDuration));
  const endRatio = Math.max(startRatio, Math.min(1, sourceEnd / assetDuration));
  const startIdx = Math.floor(startRatio * peaks.length);
  const endIdx = Math.max(startIdx + 1, Math.ceil(endRatio * peaks.length));
  const slice = peaks.slice(startIdx, endIdx);
  if (slice.length === 0) return null;

  const barCount = Math.max(6, Math.min(160, Math.floor(widthPx / 4)));
  const bars: number[] = [];
  for (let i = 0; i < barCount; i++) {
    const idx = Math.min(slice.length - 1, Math.floor((i / barCount) * slice.length));
    bars.push(slice[idx]);
  }

  return (
    <svg
      viewBox={`0 0 ${barCount * 3} 28`}
      preserveAspectRatio="none"
      className="absolute inset-x-0 bottom-0 h-[72%] w-full pointer-events-none opacity-25"
    >
      {bars.map((amp, i) => {
        const h = Math.max(2, Math.round(amp * 26));
        return (
          <rect
            key={i}
            x={i * 3}
            y={28 - h}
            width={1.8}
            height={h}
            fill={color}
          />
        );
      })}
    </svg>
  );
});

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  clips,
  titles,
  subtitles,
  assetsById,
  playhead,
  isPlaying,
  sequenceDuration,
  selectedClipId,
  selectedTitleId,
  onSelectClip,
  onSelectTitle,
  onSeek,
  onTogglePlay,
  onSplitAtPlayhead,
  onDeleteSelected,
  onDuplicateSelected,
  onUpdateClip,
  onUpdateTitle,
  onDropAssetOnTrack,
}) => {
  const [pxPerSec, setPxPerSec] = useState<number>(64);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [dragState, setDragState] = useState<DragMode | null>(null);
  const [peaksByAsset, setPeaksByAsset] = useState<Record<string, number[]>>({});
  const requestedPeaksRef = useRef<Set<string>>(new Set());
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Lazy-fetch audio waveform peaks for any audible asset used on the timeline
  useEffect(() => {
    const uniqueAssetIds = Array.from(new Set(clips.map((c) => c.asset_id)));
    for (const aid of uniqueAssetIds) {
      if (requestedPeaksRef.current.has(aid)) continue;
      const asset = assetsById[aid];
      if (!asset || !asset.has_audio || asset.media_type === 'image') continue;
      requestedPeaksRef.current.add(aid);
      api
        .getWaveformPeaks(aid, 240)
        .then((res) => {
          setPeaksByAsset((prev) => ({ ...prev, [aid]: res.peaks }));
        })
        .catch(() => {});
    }
  }, [assetsById, clips]);

  const totalCanvasSeconds = Math.max(20, Math.ceil(sequenceDuration + 10));
  const trackWidthPx = Math.max(760, totalCanvasSeconds * pxPerSec);

  const getSnappedTime = useCallback(
    (candidateSec: number, ignoreId: string, durationOffset = 0): number => {
      if (!snapEnabled) return Math.max(0, candidateSec);
      const thresholdSec = 8 / pxPerSec;
      const targets: number[] = [0, playhead];
      for (const c of clips) {
        if (c.id === ignoreId) continue;
        targets.push(c.timeline_start);
        targets.push(c.timeline_start + getClipTimelineDuration(c));
      }
      for (const t of titles) {
        if (t.id === ignoreId) continue;
        targets.push(t.timeline_start);
        targets.push(t.timeline_start + t.duration);
      }

      let best = candidateSec;
      let bestDist = thresholdSec;
      for (const t of targets) {
        const distStart = Math.abs(candidateSec - t);
        if (distStart < bestDist) {
          bestDist = distStart;
          best = t;
        }
        if (durationOffset > 0) {
          const distEnd = Math.abs(candidateSec + durationOffset - t);
          if (distEnd < bestDist) {
            bestDist = distEnd;
            best = Math.max(0, t - durationOffset);
          }
        }
      }
      return Math.max(0, Number(best.toFixed(3)));
    },
    [clips, playhead, pxPerSec, snapEnabled, titles]
  );

  const clientXToTimelineSec = useCallback(
    (clientX: number): number => {
      const scroller = scrollContainerRef.current;
      if (!scroller) return 0;
      const rect = scroller.getBoundingClientRect();
      const offsetInTrack = clientX - rect.left + scroller.scrollLeft - HEADER_WIDTH;
      return Math.max(0, Number((offsetInTrack / pxPerSec).toFixed(3)));
    },
    [pxPerSec]
  );

  useEffect(() => {
    if (!dragState) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (dragState.kind === 'scrub') {
        onSeek(clientXToTimelineSec(e.clientX));
        return;
      }

      const deltaSec = (e.clientX - dragState.startX) / pxPerSec;

      if (dragState.kind === 'move') {
        const rawStart = Math.max(0, dragState.origTimelineStart + deltaSec);
        const snapped = getSnappedTime(rawStart, dragState.clipId, dragState.clipDuration);
        onUpdateClip(dragState.clipId, { timeline_start: snapped });
      } else if (dragState.kind === 'trim-left') {
        const maxSourceShift = dragState.origSourceEnd - dragState.origSourceStart - 0.1;
        const minSourceShift = -dragState.origSourceStart;
        const minTimelineShift = -dragState.origTimelineStart;

        let timelineShift = Math.max(deltaSec, minTimelineShift);
        let sourceShift = timelineShift * dragState.speed;
        sourceShift = Math.max(minSourceShift, Math.min(maxSourceShift, sourceShift));
        const actualTimelineShift = sourceShift / dragState.speed;

        onUpdateClip(dragState.clipId, {
          timeline_start: Number((dragState.origTimelineStart + actualTimelineShift).toFixed(3)),
          source_start: Number((dragState.origSourceStart + sourceShift).toFixed(3)),
        });
      } else if (dragState.kind === 'trim-right') {
        const sourceDelta = deltaSec * dragState.speed;
        const nextEnd = Math.max(
          dragState.origSourceStart + 0.1,
          Math.min(dragState.maxAssetDuration, dragState.origSourceEnd + sourceDelta)
        );
        onUpdateClip(dragState.clipId, {
          source_end: Number(nextEnd.toFixed(3)),
        });
      } else if (dragState.kind === 'title-move') {
        const rawStart = Math.max(0, dragState.origStart + deltaSec);
        const snapped = getSnappedTime(rawStart, dragState.titleId, dragState.duration);
        onUpdateTitle(dragState.titleId, { timeline_start: snapped });
      } else if (dragState.kind === 'title-trim-left') {
        const shift = Math.max(
          -dragState.origStart,
          Math.min(dragState.origDuration - 0.2, deltaSec)
        );
        onUpdateTitle(dragState.titleId, {
          timeline_start: Number((dragState.origStart + shift).toFixed(3)),
          duration: Number((dragState.origDuration - shift).toFixed(3)),
        });
      } else if (dragState.kind === 'title-trim-right') {
        const nextDur = Math.max(0.2, dragState.origDuration + deltaSec);
        onUpdateTitle(dragState.titleId, {
          duration: Number(nextDur.toFixed(3)),
        });
      }
    };

    const handleMouseUp = () => {
      setDragState(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [
    clientXToTimelineSec,
    dragState,
    getSnappedTime,
    onSeek,
    onUpdateClip,
    onUpdateTitle,
    pxPerSec,
  ]);

  const rulerStepSec = useMemo(() => {
    if (pxPerSec >= 120) return 1;
    if (pxPerSec >= 55) return 2;
    if (pxPerSec >= 30) return 5;
    return 10;
  }, [pxPerSec]);

  const rulerTicks = useMemo(() => {
    const ticks: number[] = [];
    for (let s = 0; s <= totalCanvasSeconds; s += rulerStepSec) {
      ticks.push(s);
    }
    return ticks;
  }, [rulerStepSec, totalCanvasSeconds]);

  const handleFitZoom = () => {
    const scroller = scrollContainerRef.current;
    if (!scroller || sequenceDuration <= 1) {
      setPxPerSec(64);
      return;
    }
    const usable = Math.max(300, scroller.clientWidth - HEADER_WIDTH - 48);
    const ideal = Math.floor(usable / sequenceDuration);
    setPxPerSec(Math.max(16, Math.min(180, ideal)));
  };

  const hasSelection = Boolean(selectedClipId || selectedTitleId);

  return (
    <section
      style={{
        backgroundColor: 'var(--oc-surface)',
        borderTop: '1px solid var(--oc-border)',
      }}
      className="h-72 shrink-0 flex flex-col select-none overflow-hidden"
    >
      {/* Timeline Action & Transport Toolbar */}
      <div
        style={{ borderBottom: '1px solid var(--oc-border)' }}
        className="h-9 px-3 flex items-center justify-between gap-4 shrink-0 text-xs"
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onSeek(0)}
            className="h-6 px-2 rounded text-[11px] font-mono oc-btn-secondary"
            title="Return playhead to start (Home)"
          >
            00:00
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            className="h-6 px-3 rounded text-[11px] font-semibold oc-btn-primary min-w-[58px]"
          >
            {isPlaying ? 'Pause' : 'Play'}
          </button>
          <div className="px-2.5 py-0.5 rounded font-mono text-[11px] tabular-nums oc-card">
            <span>{formatTimecode(playhead)}</span>
            <span style={{ color: 'var(--oc-subtle)' }}> / {formatTimecode(sequenceDuration)}</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onSplitAtPlayhead}
            disabled={clips.length === 0 && titles.length === 0}
            className="h-6 px-2.5 rounded text-[11px] font-medium oc-btn-secondary disabled:opacity-35"
            title="Split clip or title at playhead (Ctrl+B)"
          >
            Split
          </button>
          <button
            type="button"
            onClick={onDuplicateSelected}
            disabled={!hasSelection}
            className="h-6 px-2.5 rounded text-[11px] font-medium oc-btn-secondary disabled:opacity-35"
            title="Duplicate selected item (Ctrl+D)"
          >
            Duplicate
          </button>
          <button
            type="button"
            onClick={onDeleteSelected}
            disabled={!hasSelection}
            className="h-6 px-2.5 rounded text-[11px] font-medium oc-btn-secondary disabled:opacity-35"
            title="Delete selected item (Delete)"
          >
            Delete
          </button>
          <button
            type="button"
            onClick={() => setSnapEnabled((s) => !s)}
            style={{
              borderColor: snapEnabled ? '#38bdf8' : 'var(--oc-border)',
              color: snapEnabled ? '#38bdf8' : 'var(--oc-muted)',
            }}
            className="h-6 px-2.5 rounded text-[11px] font-mono border transition-colors"
          >
            Snap {snapEnabled ? 'ON' : 'OFF'}
          </button>
        </div>

        <div className="flex items-center gap-2">
          <span style={{ color: 'var(--oc-muted)' }} className="text-[10px] font-mono uppercase">
            Zoom
          </span>
          <input
            type="range"
            min={16}
            max={180}
            value={pxPerSec}
            onChange={(e) => setPxPerSec(Number(e.target.value))}
            className="w-24 accent-sky-500 cursor-pointer"
          />
          <button
            type="button"
            onClick={handleFitZoom}
            className="h-6 px-2 rounded text-[10px] font-mono oc-btn-secondary"
          >
            Fit
          </button>
        </div>
      </div>

      {/* Scrollable Multi-Track Canvas */}
      <div
        ref={scrollContainerRef}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            onSelectClip(null);
            onSelectTitle(null);
          }
        }}
        className="flex-1 overflow-auto relative"
      >
        <div
          style={{ width: `${HEADER_WIDTH + trackWidthPx}px` }}
          className="min-h-full relative flex flex-col"
        >
          {/* Timecode Ruler Row */}
          <div
            style={{
              borderBottom: '1px solid var(--oc-border)',
              backgroundColor: 'var(--oc-bg)',
            }}
            className="h-6 flex sticky top-0 z-20"
          >
            <div
              style={{
                width: `${HEADER_WIDTH}px`,
                backgroundColor: 'var(--oc-surface)',
                borderRight: '1px solid var(--oc-border)',
                color: 'var(--oc-subtle)',
              }}
              className="shrink-0 sticky left-0 z-30 px-3 flex items-center text-[10px] font-mono uppercase"
            >
              TIMECODE
            </div>

            <div
              onMouseDown={(e) => {
                e.preventDefault();
                onSeek(clientXToTimelineSec(e.clientX));
                setDragState({ kind: 'scrub' });
              }}
              className="flex-1 relative cursor-ew-resize"
            >
              {rulerTicks.map((sec) => (
                <div
                  key={sec}
                  style={{ left: `${sec * pxPerSec}px` }}
                  className="absolute top-0 bottom-0 flex items-end pb-1 pointer-events-none"
                >
                  <span
                    style={{ backgroundColor: 'var(--oc-border-strong)' }}
                    className="w-[1px] h-2.5 mr-1"
                  />
                  <span
                    style={{ color: 'var(--oc-subtle)' }}
                    className="text-[10px] font-mono tabular-nums leading-none"
                  >
                    {formatTimecode(sec).slice(0, 5)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* T1 · Motion Titles Overlay Track */}
          <div
            style={{ borderBottom: '1px solid var(--oc-border)' }}
            className="h-9 flex relative"
          >
            <div
              style={{
                width: `${HEADER_WIDTH}px`,
                backgroundColor: 'var(--oc-surface)',
                borderRight: '1px solid var(--oc-border)',
              }}
              className="shrink-0 sticky left-0 z-20 px-3 flex items-center gap-2"
            >
              <span className="w-1 h-3.5 rounded-sm bg-pink-500" />
              <span className="text-[11px] font-mono font-semibold">T1</span>
              <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] truncate">
                Titles
              </span>
            </div>

            <div
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) {
                  onSelectClip(null);
                  onSelectTitle(null);
                  onSeek(clientXToTimelineSec(e.clientX));
                }
              }}
              style={{ backgroundColor: 'var(--oc-bg)' }}
              className="flex-1 relative"
            >
              {titles.map((title) => {
                const leftPx = title.timeline_start * pxPerSec;
                const widthPx = Math.max(18, title.duration * pxPerSec);
                const isSelected = title.id === selectedTitleId;

                return (
                  <div
                    key={title.id}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      onSelectClip(null);
                      onSelectTitle(title.id);
                      setDragState({
                        kind: 'title-move',
                        titleId: title.id,
                        startX: e.clientX,
                        origStart: title.timeline_start,
                        duration: title.duration,
                      });
                    }}
                    style={{
                      left: `${leftPx}px`,
                      width: `${widthPx}px`,
                      backgroundColor: 'var(--oc-elevated)',
                      borderColor: isSelected ? '#38bdf8' : '#ec4899',
                      borderLeftWidth: '3px',
                    }}
                    className="absolute top-1 bottom-1 rounded-sm border overflow-hidden cursor-grab active:cursor-grabbing flex items-center px-2"
                  >
                    <div
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        onSelectClip(null);
                        onSelectTitle(title.id);
                        setDragState({
                          kind: 'title-trim-left',
                          titleId: title.id,
                          startX: e.clientX,
                          origStart: title.timeline_start,
                          origDuration: title.duration,
                        });
                      }}
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-pink-400/40 z-10"
                    />
                    <span className="text-[10px] font-medium truncate pointer-events-none">
                      {title.text}
                    </span>
                    <div
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        onSelectClip(null);
                        onSelectTitle(title.id);
                        setDragState({
                          kind: 'title-trim-right',
                          titleId: title.id,
                          startX: e.clientX,
                          origDuration: title.duration,
                        });
                      }}
                      className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-pink-400/40 z-10"
                    />
                  </div>
                );
              })}
            </div>
          </div>

          {/* Media Track Lanes (V1, A1, VO) with Live Audio Waveforms */}
          {TRACK_DEFS.map((trackDef) => {
            const trackClips = clips.filter((c) => c.track === trackDef.id);

            return (
              <div
                key={trackDef.id}
                style={{ borderBottom: '1px solid var(--oc-border)' }}
                className="h-12 flex relative"
              >
                <div
                  style={{
                    width: `${HEADER_WIDTH}px`,
                    backgroundColor: 'var(--oc-surface)',
                    borderRight: '1px solid var(--oc-border)',
                  }}
                  className="shrink-0 sticky left-0 z-20 px-3 flex items-center justify-between"
                >
                  <div className="flex items-center gap-2">
                    <span
                      style={{ backgroundColor: trackDef.accent }}
                      className="w-1 h-4 rounded-sm"
                    />
                    <span className="text-[11px] font-mono font-semibold">{trackDef.code}</span>
                    <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] truncate">
                      {trackDef.label}
                    </span>
                  </div>
                </div>

                <div
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('application/x-omnicut-asset')) {
                      e.preventDefault();
                    }
                  }}
                  onDrop={(e) => {
                    const assetId = e.dataTransfer.getData('application/x-omnicut-asset');
                    if (assetId) {
                      e.preventDefault();
                      const dropSec = clientXToTimelineSec(e.clientX);
                      onDropAssetOnTrack(assetId, trackDef.id, dropSec);
                    }
                  }}
                  onMouseDown={(e) => {
                    if (e.target === e.currentTarget) {
                      onSelectClip(null);
                      onSelectTitle(null);
                      onSeek(clientXToTimelineSec(e.clientX));
                    }
                  }}
                  style={{ backgroundColor: 'var(--oc-bg)' }}
                  className="flex-1 relative"
                >
                  {trackClips.map((clip) => {
                    const dur = getClipTimelineDuration(clip);
                    const leftPx = clip.timeline_start * pxPerSec;
                    const widthPx = Math.max(18, dur * pxPerSec);
                    const isSelected = clip.id === selectedClipId;
                    const asset = assetsById[clip.asset_id];
                    const maxDur =
                      asset && asset.media_type !== 'image' && asset.duration > 0
                        ? asset.duration
                        : 3600;
                    const peaks = peaksByAsset[clip.asset_id];

                    return (
                      <div
                        key={clip.id}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          onSelectTitle(null);
                          onSelectClip(clip.id);
                          setDragState({
                            kind: 'move',
                            clipId: clip.id,
                            startX: e.clientX,
                            origTimelineStart: clip.timeline_start,
                            clipDuration: dur,
                          });
                        }}
                        style={{
                          left: `${leftPx}px`,
                          width: `${widthPx}px`,
                          backgroundColor: 'var(--oc-elevated)',
                          borderColor: isSelected ? '#38bdf8' : trackDef.accent,
                          borderLeftWidth: '3px',
                        }}
                        className={`absolute top-1.5 bottom-1.5 rounded-sm border overflow-hidden cursor-grab active:cursor-grabbing flex items-center px-2 ${
                          clip.muted ? 'opacity-50' : ''
                        }`}
                      >
                        {/* Live Audio Waveform Silhouette */}
                        {peaks && asset && asset.duration > 0 && !clip.muted && (
                          <ClipWaveformSvg
                            peaks={peaks}
                            assetDuration={asset.duration}
                            sourceStart={clip.source_start}
                            sourceEnd={clip.source_end}
                            widthPx={widthPx}
                            color={isSelected ? '#38bdf8' : trackDef.accent}
                          />
                        )}

                        <div
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            onSelectTitle(null);
                            onSelectClip(clip.id);
                            setDragState({
                              kind: 'trim-left',
                              clipId: clip.id,
                              startX: e.clientX,
                              origTimelineStart: clip.timeline_start,
                              origSourceStart: clip.source_start,
                              origSourceEnd: clip.source_end,
                              speed: clip.speed,
                            });
                          }}
                          title="Drag to trim clip In-point"
                          className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-sky-400/40 z-10"
                        />

                        <div className="relative z-10 min-w-0 flex-1 flex items-center justify-between gap-2 pointer-events-none">
                          <span className="text-[11px] font-medium truncate">{clip.name}</span>
                          {widthPx > 85 && (
                            <span
                              style={{ color: 'var(--oc-muted)' }}
                              className="text-[10px] font-mono tabular-nums shrink-0"
                            >
                              {clip.muted
                                ? 'MUTE'
                                : clip.filter_preset && clip.filter_preset !== 'none'
                                  ? `${clip.filter_preset.toUpperCase()} · ${dur.toFixed(1)}s`
                                  : clip.speed !== 1
                                    ? `${clip.speed}x`
                                    : `${dur.toFixed(1)}s`}
                            </span>
                          )}
                        </div>

                        <div
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            onSelectTitle(null);
                            onSelectClip(clip.id);
                            setDragState({
                              kind: 'trim-right',
                              clipId: clip.id,
                              startX: e.clientX,
                              origSourceStart: clip.source_start,
                              origSourceEnd: clip.source_end,
                              maxAssetDuration: maxDur,
                              speed: clip.speed,
                            });
                          }}
                          title="Drag to trim clip Out-point"
                          className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-sky-400/40 z-10"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* SUB · Auto-Captions Lane */}
          <div
            style={{ borderBottom: '1px solid var(--oc-border)' }}
            className="h-8 flex relative"
          >
            <div
              style={{
                width: `${HEADER_WIDTH}px`,
                backgroundColor: 'var(--oc-surface)',
                borderRight: '1px solid var(--oc-border)',
              }}
              className="shrink-0 sticky left-0 z-20 px-3 flex items-center gap-2"
            >
              <span className="w-1 h-3.5 rounded-sm bg-amber-500" />
              <span className="text-[11px] font-mono font-semibold">SUB</span>
              <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] truncate">
                Captions
              </span>
            </div>

            <div style={{ backgroundColor: 'var(--oc-bg)' }} className="flex-1 relative">
              {subtitles.map((cue) => (
                <div
                  key={cue.id}
                  onClick={() => onSeek(cue.start)}
                  style={{
                    left: `${cue.start * pxPerSec}px`,
                    width: `${Math.max(16, (cue.end - cue.start) * pxPerSec)}px`,
                    backgroundColor: 'var(--oc-elevated)',
                    borderColor: '#f59e0b',
                  }}
                  className="absolute top-1 bottom-1 rounded-sm border px-1.5 flex items-center text-[10px] truncate cursor-pointer"
                >
                  {cue.text}
                </div>
              ))}
            </div>
          </div>

          {/* Vertical Red NLE Playhead Line */}
          <div
            style={{
              left: `${HEADER_WIDTH + playhead * pxPerSec}px`,
            }}
            className="absolute top-0 bottom-0 w-[1.5px] bg-rose-500 pointer-events-none z-30"
          >
            <div className="w-2.5 h-2.5 -ml-[4px] bg-rose-500 rounded-b-sm" />
          </div>
        </div>
      </div>
    </section>
  );
};
