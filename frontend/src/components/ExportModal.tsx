import React, { useEffect, useState } from 'react';
import { api } from '../services/api';
import type {
  AspectRatio,
  ExportFormat,
  ExportResolution,
  ExportTask,
  FramingMode,
  MediaAsset,
  SubtitleCue,
  SubtitleStyle,
  SystemStatus,
  TimelineClip,
  TitleOverlay,
} from '../types';
import { formatTimecode } from '../utils/formatters';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectName: string;
  aspectRatio: AspectRatio;
  framingMode: FramingMode;
  defaultFps: 30 | 60;
  clips: TimelineClip[];
  titles: TitleOverlay[];
  subtitles: SubtitleCue[];
  subtitleStyle: SubtitleStyle;
  defaultBurnSubtitles: boolean;
  defaultNormalizeLoudness: boolean;
  systemStatus: SystemStatus | null;
  activeExportTask: ExportTask | null;
  onExportStarted: (task: ExportTask) => void;
  onExportImportedToBin: (assets: MediaAsset[]) => void;
}

function getDimensionsLabel(aspect: AspectRatio, res: ExportResolution): string {
  const base = res === '720p' ? 720 : res === '4k' ? 2160 : 1080;
  if (aspect === '16:9') return `${Math.round((base * 16) / 9)}×${base}`;
  if (aspect === '9:16') return `${base}×${Math.round((base * 16) / 9)}`;
  return `${base}×${base}`;
}

const FORMAT_OPTIONS: Array<{ id: ExportFormat; label: string; sub: string }> = [
  { id: 'mp4_h264', label: 'MP4 (H.264)', sub: 'Universal Video' },
  { id: 'mp4_hevc', label: 'MP4 (HEVC)', sub: 'High Efficiency' },
  { id: 'gif', label: 'Animated GIF', sub: '256-Color Palette' },
  { id: 'mp3', label: 'MP3 Audio', sub: '320 kbps Stereo' },
  { id: 'wav', label: 'WAV Master', sub: '48kHz 16-bit PCM' },
];

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  projectName,
  aspectRatio,
  framingMode,
  defaultFps,
  clips,
  titles,
  subtitles,
  subtitleStyle,
  defaultBurnSubtitles,
  defaultNormalizeLoudness,
  systemStatus,
  activeExportTask,
  onExportStarted,
  onExportImportedToBin,
}) => {
  const [name, setName] = useState(projectName || 'OmniCut_Export');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('mp4_h264');
  const [resolution, setResolution] = useState<ExportResolution>('1080p');
  const [fps, setFps] = useState<30 | 60>(defaultFps);
  const [burnSubs, setBurnSubs] = useState<boolean>(defaultBurnSubtitles);
  const [normalizeLoudness, setNormalizeLoudness] = useState<boolean>(defaultNormalizeLoudness);
  const [outputDir, setOutputDir] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importedToBin, setImportedToBin] = useState(false);

  useEffect(() => {
    setName(projectName || 'OmniCut_Export');
    setFps(defaultFps);
    setBurnSubs(defaultBurnSubtitles);
    setNormalizeLoudness(defaultNormalizeLoudness);
  }, [projectName, defaultFps, defaultBurnSubtitles, defaultNormalizeLoudness, isOpen]);

  useEffect(() => {
    if (systemStatus?.exports_dir && !outputDir) {
      setOutputDir(systemStatus.exports_dir);
    }
  }, [systemStatus?.exports_dir, outputDir]);

  if (!isOpen) return null;

  const isRendering =
    activeExportTask?.status === 'queued' || activeExportTask?.status === 'rendering';
  const isAudioOnly = exportFormat === 'mp3' || exportFormat === 'wav';
  const isGif = exportFormat === 'gif';

  const handleBrowseFolder = async () => {
    if (window.omnicutDesktop?.isElectron) {
      const selected = await window.omnicutDesktop.selectDirectory(outputDir || undefined);
      if (selected) setOutputDir(selected);
    }
  };

  const handleStartRender = async () => {
    setSubmitting(true);
    setError(null);
    setImportedToBin(false);
    try {
      const task = await api.startExport({
        project_name: name.trim() || 'OmniCut_Export',
        export_format: exportFormat,
        aspect_ratio: aspectRatio,
        framing_mode: framingMode,
        resolution,
        fps,
        output_dir: outputDir.trim() || null,
        clips,
        titles,
        subtitles,
        subtitle_style: subtitleStyle,
        burn_subtitles: burnSubs && subtitles.length > 0,
        normalize_loudness: normalizeLoudness,
      });
      onExportStarted(task);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start render');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelRender = async () => {
    if (!activeExportTask) return;
    try {
      const updated = await api.cancelExport(activeExportTask.task_id);
      onExportStarted(updated);
    } catch {
      // ignore
    }
  };

  const handleImportOutputToBin = async () => {
    if (!activeExportTask?.output_path) return;
    try {
      const assets = await api.importLocalPaths([activeExportTask.output_path], false);
      onExportImportedToBin(assets);
      setImportedToBin(true);
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="oc-panel rounded-lg w-full max-w-xl overflow-hidden shadow-2xl">
        {/* Header */}
        <div
          style={{ borderBottom: '1px solid var(--oc-border)' }}
          className="h-12 px-5 flex items-center justify-between"
        >
          <div className="text-xs font-mono uppercase tracking-[0.12em] font-semibold">
            Render & Master Sequence
          </div>
          <button
            type="button"
            disabled={isRendering}
            onClick={onClose}
            style={{ color: 'var(--oc-muted)' }}
            className="text-xs hover:opacity-80 disabled:opacity-30"
          >
            Close
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Multi-Format Selector */}
          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase tracking-[0.1em] mb-1.5"
            >
              Delivery Format
            </label>
            <div className="grid grid-cols-5 gap-1.5">
              {FORMAT_OPTIONS.map((fmt) => {
                const active = exportFormat === fmt.id;
                return (
                  <button
                    key={fmt.id}
                    type="button"
                    disabled={isRendering}
                    onClick={() => setExportFormat(fmt.id)}
                    style={{
                      borderColor: active ? '#38bdf8' : 'var(--oc-border)',
                      backgroundColor: active ? 'var(--oc-active)' : 'var(--oc-elevated)',
                    }}
                    className="p-2 rounded border text-left transition-colors disabled:opacity-50"
                  >
                    <div className="text-[11px] font-semibold truncate">{fmt.label}</div>
                    <div style={{ color: 'var(--oc-muted)' }} className="text-[9px] truncate mt-0.5">
                      {fmt.sub}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase tracking-[0.1em] mb-1.5"
            >
              Output Filename Prefix
            </label>
            <input
              type="text"
              disabled={isRendering}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full h-9 px-3 rounded text-xs font-mono oc-input disabled:opacity-50"
            />
          </div>

          {!isAudioOnly && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  style={{ color: 'var(--oc-muted)' }}
                  className="block text-[10px] font-mono uppercase tracking-[0.1em] mb-1.5"
                >
                  Resolution ({aspectRatio})
                </label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['720p', '1080p', '4k'] as const).map((res) => {
                    const active = resolution === res;
                    return (
                      <button
                        key={res}
                        type="button"
                        disabled={isRendering}
                        onClick={() => setResolution(res)}
                        style={{
                          borderColor: active ? '#38bdf8' : 'var(--oc-border)',
                          backgroundColor: active ? 'var(--oc-active)' : 'var(--oc-elevated)',
                        }}
                        className="h-9 rounded border text-xs font-mono uppercase transition-colors disabled:opacity-50"
                      >
                        {res}
                      </button>
                    );
                  })}
                </div>
                <div
                  style={{ color: 'var(--oc-subtle)' }}
                  className="text-[10px] font-mono mt-1 tabular-nums"
                >
                  Canvas: {getDimensionsLabel(aspectRatio, resolution)} px
                </div>
              </div>

              <div>
                <label
                  style={{ color: 'var(--oc-muted)' }}
                  className="block text-[10px] font-mono uppercase tracking-[0.1em] mb-1.5"
                >
                  Frame Rate
                </label>
                <div className="grid grid-cols-2 gap-1.5">
                  {([30, 60] as const).map((rate) => {
                    const active = fps === rate;
                    return (
                      <button
                        key={rate}
                        type="button"
                        disabled={isRendering}
                        onClick={() => setFps(rate)}
                        style={{
                          borderColor: active ? '#38bdf8' : 'var(--oc-border)',
                          backgroundColor: active ? 'var(--oc-active)' : 'var(--oc-elevated)',
                        }}
                        className="h-9 rounded border text-xs font-mono transition-colors disabled:opacity-50"
                      >
                        {isGif ? `${Math.min(20, rate)} FPS` : `${rate} FPS`}
                      </button>
                    );
                  })}
                </div>
                <div style={{ color: 'var(--oc-subtle)' }} className="text-[10px] font-mono mt-1">
                  Encoder:{' '}
                  {isGif
                    ? 'Lanczos Palette'
                    : systemStatus?.nvenc_available
                      ? exportFormat === 'mp4_hevc'
                        ? 'NVIDIA hevc_nvenc'
                        : 'NVIDIA h264_nvenc'
                      : exportFormat === 'mp4_hevc'
                        ? 'CPU libx265'
                        : 'CPU libx264'}
                </div>
              </div>
            </div>
          )}

          {/* Export Directory */}
          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase tracking-[0.1em] mb-1.5"
            >
              Export Destination
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                disabled={isRendering}
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
                className="flex-1 h-8 px-3 rounded text-xs font-mono oc-input disabled:opacity-50"
              />
              {window.omnicutDesktop?.isElectron && (
                <button
                  type="button"
                  disabled={isRendering}
                  onClick={handleBrowseFolder}
                  className="h-8 px-3 rounded text-xs font-medium oc-btn-secondary disabled:opacity-40"
                >
                  Browse
                </button>
              )}
            </div>
          </div>

          {/* Mastering Toggles */}
          <div className="flex flex-col gap-1.5">
            {!isAudioOnly && subtitles.length > 0 && (
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={isRendering}
                  checked={burnSubs}
                  onChange={(e) => setBurnSubs(e.target.checked)}
                  className="w-3.5 h-3.5 rounded accent-sky-500"
                />
                <span className="text-xs">
                  Burn {subtitles.length} .ass captions into rendered video
                  {titles.length > 0 ? ` (+ ${titles.length} T1 titles)` : ''}
                </span>
              </label>
            )}

            {!isGif && (
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  disabled={isRendering}
                  checked={normalizeLoudness}
                  onChange={(e) => setNormalizeLoudness(e.target.checked)}
                  className="w-3.5 h-3.5 rounded accent-sky-500"
                />
                <span className="text-xs">
                  Broadcast loudness normalization (-14 LUFS EBU R128)
                </span>
              </label>
            )}
          </div>

          {error && (
            <div className="p-2.5 rounded border border-rose-500/30 bg-rose-500/10 text-xs text-rose-300 break-words">
              {error}
            </div>
          )}

          {/* Live Render Progress */}
          {activeExportTask && (
            <div className="oc-card rounded p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="uppercase font-semibold">
                  {activeExportTask.status === 'rendering'
                    ? `Rendering (${activeExportTask.encoder})`
                    : activeExportTask.status.toUpperCase()}
                </span>
                <span className="tabular-nums">{activeExportTask.progress.toFixed(1)}%</span>
              </div>

              <div
                style={{ backgroundColor: 'var(--oc-input)' }}
                className="h-2 w-full rounded-sm overflow-hidden"
              >
                <div
                  className={`h-full transition-all duration-150 ${
                    activeExportTask.status === 'completed'
                      ? 'bg-emerald-500'
                      : activeExportTask.status === 'error'
                        ? 'bg-rose-500'
                        : 'bg-sky-500'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, activeExportTask.progress))}%` }}
                />
              </div>

              <div
                style={{ color: 'var(--oc-muted)' }}
                className="flex items-center justify-between text-[11px] font-mono tabular-nums"
              >
                <span>{activeExportTask.resolution_label}</span>
                <span>
                  {formatTimecode(activeExportTask.current_time_sec)} /{' '}
                  {formatTimecode(activeExportTask.total_duration_sec)}
                </span>
              </div>

              {activeExportTask.error && (
                <div className="p-2 rounded border border-rose-500/30 bg-rose-500/10 text-[11px] text-rose-300 break-words">
                  {activeExportTask.error}
                </div>
              )}

              {activeExportTask.status === 'completed' && activeExportTask.output_path && (
                <div
                  style={{ borderTop: '1px solid var(--oc-border)' }}
                  className="pt-2.5 flex items-center justify-between gap-2"
                >
                  <button
                    type="button"
                    onClick={() => api.revealPath(activeExportTask.output_path!)}
                    className="h-7 px-3 rounded text-xs font-medium oc-btn-secondary"
                  >
                    Reveal Exported File
                  </button>

                  <button
                    type="button"
                    disabled={importedToBin}
                    onClick={handleImportOutputToBin}
                    className="h-7 px-3 rounded text-xs font-medium oc-btn-secondary disabled:opacity-50"
                  >
                    {importedToBin ? 'Added to Media Bin' : 'Add to Media Bin'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{ borderTop: '1px solid var(--oc-border)' }}
          className="px-5 py-3.5 flex items-center justify-end gap-2.5"
        >
          {isRendering ? (
            <button
              type="button"
              onClick={handleCancelRender}
              className="h-8 px-4 rounded text-xs font-medium border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
            >
              Cancel Render
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="h-8 px-3.5 rounded text-xs font-medium oc-btn-secondary"
              >
                Close
              </button>
              <button
                type="button"
                disabled={submitting || (clips.length === 0 && titles.length === 0)}
                onClick={handleStartRender}
                className="h-8 px-5 rounded text-xs font-semibold oc-btn-primary disabled:opacity-40"
              >
                {submitting ? 'Starting...' : 'Render Output'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
