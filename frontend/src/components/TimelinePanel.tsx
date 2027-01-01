import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../services/api';
import type {
  MediaAsset,
  SubtitleCue,
  TimelineClip,
  TimelineMarker,
  TitleOverlay,
  TrackKind,
} from '../types';
import { formatTimecode } from '../utils/formatters';

interface TimelinePanelProps {
  clips: TimelineClip[];
  titles: TitleOverlay[];
  subtitles: SubtitleCue[];
  markers: TimelineMarker[];
  assetsById: Record<string, MediaAsset>;
  playhead: number;
  isPlaying: boolean;
  sequenceDuration: number;
  selectedClipId: string | null;
  selectedTitleId: string | null;
  freezingFrame?: boolean;
  inPointSec?: number | null;
  outPointSec?: number | null;
  onSetInPoint?: () => void;
  onSetOutPoint?: () => void;
  onClearInOut?: () => void;
  onSelectClip: (clipId: string | null) => void;
  onSelectTitle: (titleId: string | null) => void;
  onSeek: (timeSec: number) => void;
  onTogglePlay: () => void;
  onSplitAtPlayhead: () => void;
  onFreezeFrame: () => void;
  onCloseGaps: () => void;
  onAddMarker: () => void;
  onRemoveMarker: (markerId: string) => void;
  onDeleteSelected: () => void;
  onDuplicateSelected: () => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  onUpdateTitle: (titleId: string, patch: Partial<TitleOverlay>) => void;
  onDropAssetOnTrack: (assetId: string, track: TrackKind, timelineStart: number) => void;
}

const HEADER_WIDTH = 132;

const TRACK_DEFS: Array<{
  id: TrackKind;
  code: string;
  label: string;
  accent: string;
}> = [
  { id: 'overlay', code: 'V2', label: 'Overlay', accent: '#06b6d4' },
  { id: 'video', code: 'V1', label: 'Video', accent: '#3b82f6' },
  { id: 'audio', code: 'A1', label: 'Audio', accent: '#10b981' },
  { id: 'voiceover', code: 'VO', label: 'Voice', accent: '#8b5cf6' },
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
      className="absolute inset-x-0 bottom-0 h-[68%] w-full pointer-events-none opacity-25"
    >
      {bars.map((amp, i) => {
        const h = Math.max(2, Math.round(amp * 25));
        return <rect key={i} x={i * 3} y={28 - h} width={1.7} height={h} rx={0.5} fill={color} />;
      })}
    </svg>
  );
});

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  clips,
  titles,
  subtitles,
  markers,
  assetsById,
  playhead,
  isPlaying,
  sequenceDuration,
  selectedClipId,
  selectedTitleId,
  freezingFrame,
  inPointSec = null,
  outPointSec = null,
  onSetInPoint,
  onSetOutPoint,
  onClearInOut,
  onSelectClip,
  onSelectTitle,
  onSeek,
  onTogglePlay,
  onSplitAtPlayhead,
  onFreezeFrame,
  onCloseGaps,
  onAddMarker,
  onRemoveMarker,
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
      for (const m of markers) {
        targets.push(m.time_sec);
      }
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
    [clips, markers, playhead, pxPerSec, snapEnabled, titles]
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

        const timelineShift = Math.max(deltaSec, minTimelineShift);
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

    const handleMouseUp = () => setDragState(null);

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
  const gridBgStyle: React.CSSProperties = {
    backgroundColor: 'var(--oc-bg)',
    backgroundImage: 'linear-gradient(to right, var(--oc-grid) 1px, transparent 1px)',
    backgroundSize: `${pxPerSec * rulerStepSec}px 100%`,
  };

  return (
    <section
      style={{
        backgroundColor: 'var(--oc-surface)',
        borderTop: '1px solid var(--oc-border)',
      }}
      className="h-[296px] shrink-0 flex flex-col select-none overflow-hidden"
    >
      {/* Clean NLE Transport & Editing Strip */}
      <div
        style={{ borderBottom: '1px solid var(--oc-border)' }}
        className="h-9 px-3.5 flex items-center justify-between gap-3 shrink-0 text-xs"
      >
        {/* Left: Transport & Timecode */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            className="h-6 px-3.5 rounded-md text-[11px] font-semibold oc-btn-primary min-w-[60px]"
          >
            {isPlaying ? 'Pause' : 'Play'}
          </button>

          <button
            type="button"
            onClick={() => onSeek(0)}
            className="h-6 px-2 rounded-md text-[11px] oc-btn-ghost"
            title="Return to 00:00 (Home)"
          >
            Reset
          </button>

          <div
            style={{
              backgroundColor: 'var(--oc-input)',
              border: '1px solid var(--oc-border)',
            }}
            className="px-2.5 py-0.5 rounded-md font-mono text-[11px] tabular-nums"
          >
            <span>{formatTimecode(playhead)}</span>
            <span style={{ color: 'var(--oc-subtle)' }}> / {formatTimecode(sequenceDuration)}</span>
          </div>
        </div>

        {/* Center: Unified Cut, Freeze, Ripple & Marker Action Group */}
        <div className="flex items-center gap-2">
          <div
            style={{
              backgroundColor: 'var(--oc-input)',
              border: '1px solid var(--oc-border)',
            }}
            className="inline-flex items-center rounded-md p-0.5 gap-0.5"
          >
            <button
              type="button"
              onClick={onSplitAtPlayhead}
              disabled={clips.length === 0 && titles.length === 0}
              className="h-5 px-2 rounded text-[11px] font-medium oc-btn-ghost disabled:opacity-30"
              title="Split at Playhead (Ctrl+B)"
            >
              Split
            </button>
            <button
              type="button"
              onClick={onFreezeFrame}
              disabled={clips.length === 0 || freezingFrame}
              className="h-5 px-2 rounded text-[11px] font-medium oc-btn-ghost disabled:opacity-30"
              title="Insert 2s Freeze Frame at Playhead"
            >
              {freezingFrame ? 'Freezing...' : 'Freeze'}
            </button>
            <button
              type="button"
              onClick={onDuplicateSelected}
              disabled={!hasSelection}
              className="h-5 px-2 rounded text-[11px] font-medium oc-btn-ghost disabled:opacity-30"
              title="Duplicate (Ctrl+D)"
            >
              Duplicate
            </button>
            <button
              type="button"
              onClick={onCloseGaps}
              disabled={clips.length < 2}
              className="h-5 px-2 rounded text-[11px] font-medium oc-btn-ghost disabled:opacity-30"
              title="Ripple pack sequential clips flush (remove gaps)"
            >
              Close Gaps
            </button>
            <button
              type="button"
              onClick={onDeleteSelected}
              disabled={!hasSelection}
              className="h-5 px-2 rounded text-[11px] font-medium oc-btn-ghost disabled:opacity-30"
              title="Delete (Del)"
            >
              Delete
            </button>
          </div>

          <button
            type="button"
            onClick={onAddMarker}
            className="h-6 px-2 rounded-md text-[11px] font-medium oc-btn-secondary"
            title="Drop Marker at Playhead (M)"
          >
            + Marker
          </button>

          {onSetInPoint && onSetOutPoint && (
            <div
              style={{
                backgroundColor: 'var(--oc-input)',
                border: '1px solid var(--oc-border)',
              }}
              className="hidden sm:inline-flex items-center rounded-md p-0.5 gap-0.5"
            >
              <button
                type="button"
                onClick={onSetInPoint}
                className="h-5 px-1.5 rounded text-[10.5px] font-mono oc-btn-ghost"
                title="Mark Range In at Playhead (I)"
              >
                [ In
              </button>
              <button
                type="button"
                onClick={onSetOutPoint}
                className="h-5 px-1.5 rounded text-[10.5px] font-mono oc-btn-ghost"
                title="Mark Range Out at Playhead (O)"
              >
                Out ]
              </button>
              {(inPointSec !== null || outPointSec !== null) && onClearInOut && (
                <button
                  type="button"
                  onClick={onClearInOut}
                  className="h-5 px-1.5 rounded text-[10px] font-mono text-cyan-400 oc-btn-ghost"
                  title="Clear In/Out Range (Alt+X)"
                >
                  ×
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setSnapEnabled((s) => !s)}
            style={{
              borderColor: snapEnabled ? 'var(--oc-accent)' : 'var(--oc-border)',
              backgroundColor: snapEnabled ? 'var(--oc-accent-soft)' : 'transparent',
              color: snapEnabled ? 'var(--oc-text)' : 'var(--oc-muted)',
            }}
            className="h-6 px-2.5 rounded-md text-[11px] font-medium border transition-colors"
          >
            Snap
          </button>
        </div>

        {/* Right: Timeline Scale */}
        <div className="flex items-center gap-2">
          <span style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
            Scale
          </span>
          <input
            type="range"
            min={16}
            max={180}
            value={pxPerSec}
            onChange={(e) => setPxPerSec(Number(e.target.value))}
            className="w-24"
          />
          <button
            type="button"
            onClick={handleFitZoom}
            className="h-6 px-2 rounded-md text-[11px] oc-btn-ghost"
          >
            Fit
          </button>
        </div>
      </div>

      {/* Multi-Track Scrollable Canvas */}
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
          {/* Time Ruler + Interactive Beat/Chapter Markers */}
          <div
            style={{
              borderBottom: '1px solid var(--oc-border)',
              backgroundColor: 'var(--oc-surface)',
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
              className="shrink-0 sticky left-0 z-30 px-3 flex items-center justify-between text-[10px] font-medium"
            >
              <span>Tracks</span>
              {markers.length > 0 && (
                <span className="font-mono text-amber-400">{markers.length}M</span>
              )}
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
                    className="w-[1px] h-2 mr-1.5"
                  />
                  <span
                    style={{ color: 'var(--oc-subtle)' }}
                    className="text-[10px] font-mono tabular-nums leading-none"
                  >
                    {formatTimecode(sec).slice(0, 5)}
                  </span>
                </div>
              ))}

              {/* Active In / Out Export & Loop Range Highlight */}
              {(inPointSec !== null || outPointSec !== null) && (
                <div
                  style={{
                    left: `${(inPointSec ?? 0) * pxPerSec}px`,
                    width: `${Math.max(
                      4,
                      ((outPointSec ?? sequenceDuration) - (inPointSec ?? 0)) * pxPerSec
                    )}px`,
                    backgroundColor: 'rgba(6, 182, 212, 0.18)',
                    borderLeft: '2px solid #06b6d4',
                    borderRight: '2px solid #06b6d4',
                  }}
                  className="absolute inset-y-0 pointer-events-none z-10"
                />
              )}

              {/* Chapter / Beat Marker Flags */}
              {markers.map((m) => (
                <div
                  key={m.id}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (e.altKey) {
                      onRemoveMarker(m.id);
                    } else {
                      onSeek(m.time_sec);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onRemoveMarker(m.id);
                  }}
                  title={`${m.label} (${formatTimecode(m.time_sec)}) — Click to seek, Right-click to remove`}
                  style={{
                    left: `${m.time_sec * pxPerSec}px`,
                    backgroundColor: m.color || '#f59e0b',
                  }}
                  className="absolute top-0.5 -translate-x-1/2 px-1.5 py-0.2 rounded-[3px] text-[9px] font-mono font-bold text-black cursor-pointer z-20 shadow"
                >
                  {m.label}
                </div>
              ))}
            </div>
          </div>

          {/* T1 · Titles Track */}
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
              <span className="px-1.5 py-0.2 rounded text-[10px] font-mono font-semibold bg-pink-500/15 text-pink-400">
                T1
              </span>
              <span style={{ color: 'var(--oc-muted)' }} className="text-[11.5px] truncate">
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
              style={gridBgStyle}
              className="flex-1 relative"
            >
              {titles.map((title) => {
                const leftPx = title.timeline_start * pxPerSec;
                const widthPx = Math.max(20, title.duration * pxPerSec);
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
                      borderColor: isSelected ? 'var(--oc-accent)' : 'var(--oc-border-strong)',
                      boxShadow: isSelected ? '0 0 0 1px var(--oc-accent)' : 'none',
                    }}
                    className="group absolute top-1 bottom-1 rounded-[5px] border overflow-hidden cursor-grab active:cursor-grabbing flex items-center px-2.5"
                  >
                    <span className="w-1 h-full absolute left-0 top-0 bg-pink-500/80" />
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
                      className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize z-10"
                    />
                    <span className="text-[11px] font-medium truncate pointer-events-none">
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
                      className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize z-10"
                    />
                  </div>
                );
              })}
            </div>
          </div>

          {/* Media Tracks: V2 (Overlay/PiP), V1 (Primary Video), A1 (Audio), VO (Voice) */}
          {TRACK_DEFS.map((trackDef) => {
            const trackClips = clips.filter((c) => c.track === trackDef.id);

            return (
              <div
                key={trackDef.id}
                style={{ borderBottom: '1px solid var(--oc-border)' }}
                className="h-11 flex relative"
              >
                <div
                  style={{
                    width: `${HEADER_WIDTH}px`,
                    backgroundColor: 'var(--oc-surface)',
                    borderRight: '1px solid var(--oc-border)',
                  }}
                  className="shrink-0 sticky left-0 z-20 px-3 flex items-center gap-2"
                >
                  <span
                    style={{
                      backgroundColor: `${trackDef.accent}22`,
                      color: trackDef.accent,
                    }}
                    className="px-1.5 py-0.2 rounded text-[10px] font-mono font-semibold"
                  >
                    {trackDef.code}
                  </span>
                  <span style={{ color: 'var(--oc-muted)' }} className="text-[11.5px] truncate">
                    {trackDef.label}
                  </span>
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
                  style={gridBgStyle}
                  className="flex-1 relative"
                >
                  {trackClips.map((clip) => {
                    const dur = getClipTimelineDuration(clip);
                    const leftPx = clip.timeline_start * pxPerSec;
                    const widthPx = Math.max(20, dur * pxPerSec);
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
                          borderColor: isSelected ? 'var(--oc-accent)' : 'var(--oc-border-strong)',
                          boxShadow: isSelected ? '0 0 0 1px var(--oc-accent)' : 'none',
                        }}
                        className={`group absolute top-1 bottom-1 rounded-[5px] border overflow-hidden cursor-grab active:cursor-grabbing flex items-center px-2.5 ${
                          clip.muted ? 'opacity-45' : ''
                        }`}
                      >
                        <span
                          style={{ backgroundColor: trackDef.accent }}
                          className="w-[3px] h-full absolute left-0 top-0"
                        />

                        {peaks && asset && asset.duration > 0 && !clip.muted && (
                          <ClipWaveformSvg
                            peaks={peaks}
                            assetDuration={asset.duration}
                            sourceStart={clip.source_start}
                            sourceEnd={clip.source_end}
                            widthPx={widthPx}
                            color={isSelected ? 'var(--oc-accent)' : trackDef.accent}
                          />
                        )}

                        {/* Left Edge Trim Handle */}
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
                          title="Trim In-point"
                          className="absolute left-0 top-0 bottom-0 w-2.5 cursor-ew-resize flex items-center justify-center z-10"
                        >
                          <span className="opacity-0 group-hover:opacity-80 w-[2px] h-3.5 rounded-full bg-white/60 transition-opacity" />
                        </div>

                        <div className="relative z-10 min-w-0 flex-1 flex items-center justify-between gap-2 pointer-events-none">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {clip.transition_in && clip.transition_in !== 'none' && (
                              <span className="px-1 rounded-[2px] bg-cyan-500/25 text-cyan-300 text-[8.5px] font-mono font-bold shrink-0">
                                TR
                              </span>
                            )}
                            <span className="text-[11.5px] font-medium truncate">{clip.name}</span>
                          </div>
                          {widthPx > 90 && (
                            <span
                              style={{ color: 'var(--oc-muted)' }}
                              className="text-[10px] font-mono tabular-nums shrink-0"
                            >
                              {clip.chroma_key_enabled
                                ? 'KEY'
                                : clip.muted
                                  ? 'Muted'
                                  : clip.speed !== 1
                                    ? `${clip.speed}x`
                                    : `${dur.toFixed(1)}s`}
                            </span>
                          )}
                        </div>

                        {/* Right Edge Trim Handle */}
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
                          title="Trim Out-point"
                          className="absolute right-0 top-0 bottom-0 w-2.5 cursor-ew-resize flex items-center justify-center z-10"
                        >
                          <span className="opacity-0 group-hover:opacity-80 w-[2px] h-3.5 rounded-full bg-white/60 transition-opacity" />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* CC · Captions Track */}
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
              <span className="px-1 py-0.2 rounded text-[9.5px] font-mono font-semibold bg-amber-500/15 text-amber-400">
                CC
              </span>
              <span style={{ color: 'var(--oc-muted)' }} className="text-[11.5px] truncate">
                Captions
              </span>
            </div>

            <div style={gridBgStyle} className="flex-1 relative">
              {subtitles.map((cue) => (
                <div
                  key={cue.id}
                  onClick={() => onSeek(cue.start)}
                  style={{
                    left: `${cue.start * pxPerSec}px`,
                    width: `${Math.max(18, (cue.end - cue.start) * pxPerSec)}px`,
                    backgroundColor: 'var(--oc-elevated)',
                    borderColor: 'rgba(245, 158, 11, 0.45)',
                  }}
                  className="absolute top-1 bottom-1 rounded-[4px] border px-2 flex items-center text-[10.5px] truncate cursor-pointer"
                >
                  {cue.text}
                </div>
              ))}
            </div>
          </div>

          {/* Vertical Marker Hairlines */}
          {markers.map((m) => (
            <div
              key={`line_${m.id}`}
              style={{
                left: `${HEADER_WIDTH + m.time_sec * pxPerSec}px`,
                backgroundColor: m.color || '#f59e0b',
              }}
              className="absolute top-6 bottom-0 w-[1px] opacity-35 pointer-events-none z-10"
            />
          ))}

          {/* Precision Playhead Needle */}
          <div
            style={{
              left: `${HEADER_WIDTH + playhead * pxPerSec}px`,
            }}
            className="absolute top-0 bottom-0 w-[1.5px] bg-rose-500 pointer-events-none z-30"
          >
            <div className="w-[9px] h-[11px] -ml-[3.75px] bg-rose-500 [clip-path:polygon(0_0,100%_0,100%_65%,50%_100%,0_65%)]" />
          </div>
        </div>
      </div>
    </section>
  );
};
