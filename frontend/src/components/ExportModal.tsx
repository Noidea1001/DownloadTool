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
import { Switch } from './Switch';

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
  defaultAutoDuckMusic?: boolean;
  inPointSec?: number | null;
  outPointSec?: number | null;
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

const FORMAT_OPTIONS: Array<{ id: ExportFormat; label: string }> = [
  { id: 'mp4_h264', label: 'H.264 MP4' },
  { id: 'mp4_hevc', label: 'HEVC MP4' },
  { id: 'gif', label: 'GIF' },
  { id: 'mp3', label: 'MP3' },
  { id: 'wav', label: 'WAV' },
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
  defaultAutoDuckMusic = false,
  inPointSec = null,
  outPointSec = null,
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
  const [autoDuckMusic, setAutoDuckMusic] = useState<boolean>(defaultAutoDuckMusic);
  const [exportRangeOnly, setExportRangeOnly] = useState<boolean>(
    inPointSec !== null || outPointSec !== null
  );
  const [outputDir, setOutputDir] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importedToBin, setImportedToBin] = useState(false);

  useEffect(() => {
    setName(projectName || 'OmniCut_Export');
    setFps(defaultFps);
    setBurnSubs(defaultBurnSubtitles);
    setNormalizeLoudness(defaultNormalizeLoudness);
    setAutoDuckMusic(defaultAutoDuckMusic);
    setExportRangeOnly(inPointSec !== null || outPointSec !== null);
  }, [
    projectName,
    defaultFps,
    defaultBurnSubtitles,
    defaultNormalizeLoudness,
    defaultAutoDuckMusic,
    inPointSec,
    outPointSec,
    isOpen,
  ]);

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
        auto_duck_music: autoDuckMusic,
        range_start_sec: exportRangeOnly ? inPointSec ?? 0 : null,
        range_end_sec: exportRangeOnly ? outPointSec ?? null : null,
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
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="oc-panel rounded-xl w-full max-w-lg overflow-hidden shadow-2xl">
        {/* Header */}
        <div
          style={{ borderBottom: '1px solid var(--oc-border)' }}
          className="h-12 px-5 flex items-center justify-between"
        >
          <div className="text-sm font-semibold">Export Sequence</div>
          <button
            type="button"
            disabled={isRendering}
            onClick={onClose}
            className="h-7 px-2.5 rounded-md text-xs oc-btn-ghost disabled:opacity-30"
          >
            Close
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 text-xs">
          {/* Format Bar */}
          <div className="space-y-1.5">
            <span style={{ color: 'var(--oc-muted)' }} className="block text-xs font-medium">
              Format
            </span>
            <div className="oc-segmented w-full grid grid-cols-5">
              {FORMAT_OPTIONS.map((fmt) => (
                <button
                  key={fmt.id}
                  type="button"
                  disabled={isRendering}
                  data-active={exportFormat === fmt.id}
                  onClick={() => setExportFormat(fmt.id)}
                  className="oc-segmented-item h-7 text-center"
                >
                  {fmt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Filename */}
          <div className="flex items-center justify-between gap-4">
            <span style={{ color: 'var(--oc-muted)' }} className="text-xs font-medium shrink-0">
              File Prefix
            </span>
            <input
              type="text"
              disabled={isRendering}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-64 h-8 px-2.5 rounded-md text-xs font-mono oc-input disabled:opacity-50"
            />
          </div>

          {/* Resolution & FPS */}
          {!isAudioOnly && (
            <>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <span style={{ color: 'var(--oc-muted)' }} className="text-xs font-medium">
                    Resolution
                  </span>
                  <span
                    style={{ color: 'var(--oc-subtle)' }}
                    className="block text-[11px] font-mono tabular-nums"
                  >
                    {getDimensionsLabel(aspectRatio, resolution)} ({aspectRatio})
                  </span>
                </div>

                <div className="oc-segmented">
                  {(['720p', '1080p', '4k'] as const).map((res) => (
                    <button
                      key={res}
                      type="button"
                      disabled={isRendering}
                      data-active={resolution === res}
                      onClick={() => setResolution(res)}
                      className="oc-segmented-item h-7 px-3 uppercase font-mono"
                    >
                      {res}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-4">
                <div>
                  <span style={{ color: 'var(--oc-muted)' }} className="text-xs font-medium">
                    Frame Rate
                  </span>
                  <span style={{ color: 'var(--oc-subtle)' }} className="block text-[11px] font-mono">
                    {isGif
                      ? 'Lanczos 256-color palette'
                      : systemStatus?.nvenc_available
                        ? 'NVIDIA NVENC Hardware GPU'
                        : 'Software CPU Encoder'}
                  </span>
                </div>

                <div className="oc-segmented">
                  {([30, 60] as const).map((rate) => (
                    <button
                      key={rate}
                      type="button"
                      disabled={isRendering}
                      data-active={fps === rate}
                      onClick={() => setFps(rate)}
                      className="oc-segmented-item h-7 px-3 font-mono"
                    >
                      {isGif ? `${Math.min(20, rate)} fps` : `${rate} fps`}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* Destination */}
          <div className="flex items-center justify-between gap-3">
            <span style={{ color: 'var(--oc-muted)' }} className="text-xs font-medium shrink-0">
              Destination
            </span>
            <div className="flex items-center gap-1.5 flex-1 max-w-xs">
              <input
                type="text"
                disabled={isRendering}
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
                className="flex-1 h-8 px-2.5 rounded-md text-xs font-mono oc-input disabled:opacity-50"
              />
              {window.omnicutDesktop?.isElectron && (
                <button
                  type="button"
                  disabled={isRendering}
                  onClick={handleBrowseFolder}
                  className="h-8 px-2.5 rounded-md text-xs font-medium oc-btn-secondary disabled:opacity-40"
                >
                  Browse
                </button>
              )}
            </div>
          </div>

          {/* Mastering Options */}
          <div
            style={{ borderTop: '1px solid var(--oc-border)' }}
            className="pt-3.5 space-y-2.5"
          >
            {(inPointSec !== null || outPointSec !== null) && (
              <Switch
                checked={exportRangeOnly}
                onChange={setExportRangeOnly}
                disabled={isRendering}
                label={`Export marked In/Out range only (${formatTimecode(inPointSec ?? 0)} → ${
                  outPointSec !== null ? formatTimecode(outPointSec) : 'End'
                })`}
              />
            )}

            {!isAudioOnly && subtitles.length > 0 && (
              <Switch
                checked={burnSubs}
                onChange={setBurnSubs}
                disabled={isRendering}
                label={`Burn captions (${subtitles.length} cues)`}
              />
            )}

            {!isGif && (
              <>
                <Switch
                  checked={autoDuckMusic}
                  onChange={setAutoDuckMusic}
                  disabled={isRendering}
                  label="Auto-duck A1 music under voiceover (Sidechain)"
                />
                <Switch
                  checked={normalizeLoudness}
                  onChange={setNormalizeLoudness}
                  disabled={isRendering}
                  label="Normalize loudness (-14 LUFS)"
                />
              </>
            )}
          </div>

          {error && (
            <div className="px-3 py-2 rounded-lg border border-rose-500/25 bg-rose-500/10 text-xs text-rose-300 break-words">
              {error}
            </div>
          )}

          {/* Live Render Progress */}
          {activeExportTask && (
            <div className="oc-card rounded-lg p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium">
                  {activeExportTask.status === 'rendering'
                    ? `Rendering via ${activeExportTask.encoder}`
                    : activeExportTask.status === 'completed'
                      ? 'Export Complete'
                      : activeExportTask.status}
                </span>
                <span className="font-mono tabular-nums">
                  {activeExportTask.progress.toFixed(1)}%
                </span>
              </div>

              <div
                style={{ backgroundColor: 'var(--oc-input)' }}
                className="h-1.5 w-full rounded-full overflow-hidden"
              >
                <div
                  className="h-full transition-all duration-150 rounded-full"
                  style={{
                    width: `${Math.min(100, Math.max(0, activeExportTask.progress))}%`,
                    backgroundColor:
                      activeExportTask.status === 'completed'
                        ? '#10b981'
                        : activeExportTask.status === 'error'
                          ? '#f43f5e'
                          : 'var(--oc-accent)',
                  }}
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
                <div className="p-2 rounded border border-rose-500/25 bg-rose-500/10 text-[11px] text-rose-300 break-words">
                  {activeExportTask.error}
                </div>
              )}

              {activeExportTask.status === 'completed' && activeExportTask.output_path && (
                <div
                  style={{ borderTop: '1px solid var(--oc-border)' }}
                  className="pt-2.5 flex items-center justify-end gap-2"
                >
                  <button
                    type="button"
                    disabled={importedToBin}
                    onClick={handleImportOutputToBin}
                    className="h-7 px-2.5 rounded-md text-xs font-medium oc-btn-secondary disabled:opacity-50"
                  >
                    {importedToBin ? 'In Media Bin' : 'Add to Bin'}
                  </button>
                  <button
                    type="button"
                    onClick={() => api.revealPath(activeExportTask.output_path!)}
                    className="h-7 px-3 rounded-md text-xs font-semibold oc-btn-primary"
                  >
                    Show File
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          style={{ borderTop: '1px solid var(--oc-border)' }}
          className="px-5 py-3.5 flex items-center justify-end gap-2"
        >
          {isRendering ? (
            <button
              type="button"
              onClick={handleCancelRender}
              className="h-8 px-4 rounded-md text-xs font-medium border border-rose-500/35 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25"
            >
              Cancel Render
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="h-8 px-3.5 rounded-md text-xs font-medium oc-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting || (clips.length === 0 && titles.length === 0)}
                onClick={handleStartRender}
                className="h-8 px-5 rounded-md text-xs font-semibold oc-btn-primary disabled:opacity-35"
              >
                {submitting ? 'Starting...' : 'Start Export'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
