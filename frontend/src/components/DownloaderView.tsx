import React, { useMemo, useState } from 'react';
import { api } from '../services/api';
import type {
  DownloadMode,
  DownloadTask,
  MediaMetadata,
  SystemStatus,
} from '../types';
import { formatBytes, formatCompactCount, formatDuration } from '../utils/formatters';

interface DownloaderViewProps {
  tasks: DownloadTask[];
  systemStatus: SystemStatus | null;
  outputDir: string;
  onChangeOutputDir: (dir: string) => void;
  onTaskCreated: (task: DownloadTask) => void;
  onTaskRemoved: (taskId: string) => void;
  onOpenInEditor: (assetId?: string | null) => void;
}

export const DownloaderView: React.FC<DownloaderViewProps> = ({
  tasks,
  outputDir,
  onChangeOutputDir,
  onTaskCreated,
  onTaskRemoved,
  onOpenInEditor,
}) => {
  const [batchMode, setBatchMode] = useState<boolean>(false);
  const [url, setUrl] = useState('');
  const [batchText, setBatchText] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<MediaMetadata | null>(null);

  const [mode, setMode] = useState<DownloadMode>('mp4');
  const [selectedResolution, setSelectedResolution] = useState<number | null>(null);
  const [importToBin, setImportToBin] = useState<boolean>(true);
  const [rangeEnabled, setRangeEnabled] = useState<boolean>(false);
  const [rangeStartStr, setRangeStartStr] = useState<string>('00:00');
  const [rangeEndStr, setRangeEndStr] = useState<string>('01:00');
  const [submitting, setSubmitting] = useState(false);
  const [importingTaskId, setImportingTaskId] = useState<string | null>(null);

  function parseTimestampSec(raw: string): number | null {
    const clean = raw.trim();
    if (!clean) return null;
    if (/^\d+(\.\d+)?$/.test(clean)) return Number(clean);
    const parts = clean.split(':').map((p) => Number(p));
    if (parts.some((n) => Number.isNaN(n) || n < 0)) return null;
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }

  const parsedBatchUrls = useMemo(() => {
    return Array.from(
      new Set(
        batchText
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.startsWith('http://') || line.startsWith('https://'))
      )
    );
  }, [batchText]);

  const handleAnalyze = async (targetUrl?: string) => {
    const clean = (targetUrl ?? url).trim();
    if (!clean) return;
    setAnalyzing(true);
    setAnalyzeError(null);

    try {
      const data = await api.analyzeUrl(clean);
      setMetadata(data);
      const has1080 = data.formats.some((f) => f.resolution === 1080);
      setSelectedResolution(has1080 ? 1080 : data.formats[0]?.resolution ?? null);
    } catch (err) {
      setMetadata(null);
      setAnalyzeError(err instanceof Error ? err.message : 'Failed to inspect URL');
    } finally {
      setAnalyzing(false);
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) return;
      const trimmed = text.trim();

      if (batchMode || trimmed.includes('\n')) {
        if (!batchMode && trimmed.split(/\r?\n/).filter(Boolean).length > 1) {
          setBatchMode(true);
        }
        setBatchText((prev) => (prev ? `${prev}\n${trimmed}` : trimmed));
      } else {
        setUrl(trimmed);
        if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
          await handleAnalyze(trimmed);
        }
      }
    } catch {
      setAnalyzeError('Clipboard access blocked. Press Ctrl+V inside the URL input.');
    }
  };

  const handleChooseFolder = async () => {
    if (window.omnicutDesktop?.isElectron) {
      const chosen = await window.omnicutDesktop.selectDirectory(outputDir || undefined);
      if (chosen) {
        onChangeOutputDir(chosen);
      }
    }
  };

  const handleStartDownload = async () => {
    setSubmitting(true);
    setAnalyzeError(null);

    try {
      if (batchMode) {
        if (parsedBatchUrls.length === 0) return;
        for (const itemUrl of parsedBatchUrls) {
          const task = await api.startDownload({
            url: itemUrl,
            mode,
            resolution: mode === 'mp4' ? selectedResolution : null,
            output_dir: outputDir.trim() || null,
            import_to_bin: importToBin,
          });
          onTaskCreated(task);
        }
        setBatchText('');
      } else {
        const clean = url.trim();
        if (!clean) return;
        const startSec = rangeEnabled ? parseTimestampSec(rangeStartStr) : null;
        const endSec = rangeEnabled ? parseTimestampSec(rangeEndStr) : null;
        if (
          rangeEnabled &&
          startSec !== null &&
          endSec !== null &&
          endSec <= startSec
        ) {
          throw new Error('Clip range End time must be greater than Start time.');
        }

        const task = await api.startDownload({
          url: clean,
          mode,
          resolution: mode === 'mp4' ? selectedResolution : null,
          output_dir: outputDir.trim() || null,
          import_to_bin: importToBin,
          clip_start_sec: rangeEnabled ? startSec : null,
          clip_end_sec: rangeEnabled ? endSec : null,
          title_hint: metadata?.url === clean ? metadata.title : null,
          thumbnail_hint: metadata?.url === clean ? metadata.thumbnail : null,
        });
        onTaskCreated(task);
      }
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Failed to start download');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelTask = async (taskId: string) => {
    try {
      const updated = await api.cancelDownload(taskId);
      onTaskCreated(updated);
    } catch {
      // ignore
    }
  };

  const handleRemoveTask = async (taskId: string) => {
    try {
      await api.deleteDownloadTask(taskId);
      onTaskRemoved(taskId);
    } catch {
      onTaskRemoved(taskId);
    }
  };

  const handleClearFinishedTasks = async () => {
    const finished = tasks.filter(
      (t) => t.status === 'completed' || t.status === 'cancelled' || t.status === 'error'
    );
    for (const t of finished) {
      await handleRemoveTask(t.task_id);
    }
  };

  const handleManualImportToBin = async (task: DownloadTask) => {
    if (!task.output_path) return;
    setImportingTaskId(task.task_id);
    try {
      const assets = await api.importLocalPaths([task.output_path], false);
      if (assets[0]) {
        onOpenInEditor(assets[0].id);
      }
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Failed to import file into Media Bin');
    } finally {
      setImportingTaskId(null);
    }
  };

  const activeCount = tasks.filter(
    (t) => t.status === 'queued' || t.status === 'downloading' || t.status === 'processing'
  ).length;
  const completedCount = tasks.filter((t) => t.status === 'completed').length;
  const canSubmit = batchMode ? parsedBatchUrls.length > 0 : Boolean(url.trim());

  return (
    <div className="h-full grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
      {/* Left Docked Workstation Pane: Source Inspector & Output Parameters */}
      <section
        style={{ borderRight: '1px solid var(--oc-border)' }}
        className="lg:col-span-7 flex flex-col overflow-y-auto p-6 gap-5"
      >
        {/* Pane Header */}
        <div
          style={{ borderBottom: '1px solid var(--oc-border)' }}
          className="pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div>
            <h1 className="text-sm font-semibold tracking-tight">Source Acquisition</h1>
            <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-0.5">
              YouTube · TikTok · Instagram · X · Facebook · Vimeo · SoundCloud · Direct Streams
            </p>
          </div>

          {/* Single vs Batch URL Switcher */}
          <div
            className="flex items-center rounded overflow-hidden border shrink-0"
            style={{ borderColor: 'var(--oc-border)' }}
          >
            <button
              type="button"
              onClick={() => setBatchMode(false)}
              style={{
                backgroundColor: !batchMode ? 'var(--oc-active)' : 'transparent',
                color: !batchMode ? '#38bdf8' : 'var(--oc-muted)',
              }}
              className="h-7 px-3 text-[11px] font-medium transition-colors"
            >
              Single URL
            </button>
            <button
              type="button"
              onClick={() => setBatchMode(true)}
              style={{
                backgroundColor: batchMode ? 'var(--oc-active)' : 'transparent',
                color: batchMode ? '#38bdf8' : 'var(--oc-muted)',
              }}
              className="h-7 px-3 text-[11px] font-medium transition-colors"
            >
              Batch Queue
            </button>
          </div>
        </div>

        {/* Source URL Control (Single or Multi-line Batch) */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="text-[10px] font-mono uppercase tracking-[0.1em]"
            >
              {batchMode
                ? `Batch URLs (${parsedBatchUrls.length} valid links)`
                : 'Media URL'}
            </label>
            <div className="flex items-center gap-2">
              {(batchMode ? batchText : url) && (
                <button
                  type="button"
                  onClick={() => {
                    if (batchMode) {
                      setBatchText('');
                    } else {
                      setUrl('');
                      setMetadata(null);
                    }
                    setAnalyzeError(null);
                  }}
                  style={{ color: 'var(--oc-muted)' }}
                  className="text-[11px] hover:underline"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={handlePasteClipboard}
                className="px-2 py-0.5 rounded text-[11px] font-medium oc-btn-secondary"
              >
                Paste Clipboard
              </button>
            </div>
          </div>

          {batchMode ? (
            <textarea
              rows={5}
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder={'https://www.youtube.com/watch?v=...\nhttps://www.tiktok.com/@.../video/...'}
              className="w-full p-3 rounded text-xs font-mono oc-input resize-y"
            />
          ) : (
            <div className="flex gap-2">
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAnalyze();
                  }
                }}
                placeholder="https://..."
                className="flex-1 h-9 px-3 rounded text-xs font-mono oc-input"
              />
              <button
                type="button"
                disabled={!url.trim() || analyzing}
                onClick={() => handleAnalyze()}
                className="h-9 px-4 rounded text-xs font-medium oc-btn-secondary disabled:opacity-40 shrink-0"
              >
                {analyzing ? 'Inspecting...' : 'Inspect Stream'}
              </button>
            </div>
          )}

          {analyzeError && (
            <div className="p-3 rounded border border-rose-500/30 bg-rose-500/10 text-xs text-rose-300 break-words">
              {analyzeError}
            </div>
          )}
        </div>

        {/* Stream Metadata Specification Box (Single URL Mode) */}
        {!batchMode && (
          <div className="oc-panel rounded-md p-4">
            <div
              style={{ color: 'var(--oc-muted)' }}
              className="text-[10px] font-mono uppercase tracking-[0.1em] mb-3"
            >
              Stream Metadata
            </div>

            {metadata ? (
              <div className="flex flex-col sm:flex-row gap-4">
                <div
                  style={{ borderColor: 'var(--oc-border)' }}
                  className="w-full sm:w-52 aspect-video rounded border bg-black overflow-hidden shrink-0 relative"
                >
                  {metadata.thumbnail ? (
                    <img
                      src={metadata.thumbnail}
                      alt={metadata.title}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[11px] font-mono text-neutral-500">
                      NO PREVIEW
                    </div>
                  )}
                  {metadata.duration !== null && (
                    <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/85 text-[10px] font-mono text-neutral-100 tabular-nums">
                      {formatDuration(metadata.duration)}
                    </span>
                  )}
                </div>

                <div className="flex-1 min-w-0 flex flex-col justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold leading-snug line-clamp-2">
                      {metadata.title}
                    </h2>
                    {metadata.uploader && (
                      <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-1 truncate">
                        {metadata.uploader}
                      </p>
                    )}
                  </div>

                  <div
                    style={{ borderTop: '1px solid var(--oc-border)' }}
                    className="pt-2.5 grid grid-cols-3 gap-2 text-[11px] font-mono"
                  >
                    <div>
                      <div style={{ color: 'var(--oc-subtle)' }} className="text-[10px]">
                        SOURCE
                      </div>
                      <div className="truncate uppercase">{metadata.extractor}</div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--oc-subtle)' }} className="text-[10px]">
                        PEAK QUALITY
                      </div>
                      <div>
                        {metadata.formats.length > 0
                          ? `${metadata.formats[0].resolution}p`
                          : 'Auto'}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--oc-subtle)' }} className="text-[10px]">
                        VIEWS
                      </div>
                      <div>
                        {metadata.view_count !== null
                          ? formatCompactCount(metadata.view_count)
                          : '—'}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ color: 'var(--oc-muted)' }} className="py-3 text-xs">
                Paste a URL and click <span className="font-medium">Inspect Stream</span> to preview
                title, duration, and exact resolutions, or download directly using the output
                profile below.
              </div>
            )}
          </div>
        )}

        {/* Encoding & Destination Parameters */}
        <div className="oc-panel rounded-md p-4 space-y-4">
          <div
            style={{ color: 'var(--oc-muted)' }}
            className="text-[10px] font-mono uppercase tracking-[0.1em]"
          >
            Output Profile
          </div>

          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'mp4', title: 'MP4 Video', spec: 'H.264 / Best Mux' },
                { id: 'mp3', title: 'MP3 Audio', spec: '320 kbps CBR' },
                { id: 'wav', title: 'WAV Master', spec: 'Uncompressed PCM' },
              ] as const
            ).map((opt) => {
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMode(opt.id)}
                  style={{
                    borderColor: active ? '#38bdf8' : 'var(--oc-border)',
                    backgroundColor: active ? 'var(--oc-active)' : 'var(--oc-elevated)',
                  }}
                  className="p-2.5 rounded border text-left transition-colors"
                >
                  <div className="text-xs font-semibold">{opt.title}</div>
                  <div style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-mono mt-0.5">
                    {opt.spec}
                  </div>
                </button>
              );
            })}
          </div>

          {mode === 'mp4' && (
            <div>
              <label
                style={{ color: 'var(--oc-muted)' }}
                className="block text-[10px] font-mono uppercase tracking-[0.1em] mb-1.5"
              >
                Resolution Ceiling
              </label>
              <select
                value={selectedResolution ?? ''}
                onChange={(e) =>
                  setSelectedResolution(e.target.value ? Number(e.target.value) : null)
                }
                className="w-full h-9 px-3 rounded text-xs font-mono oc-input"
              >
                <option value="">Best Available Stream (Auto)</option>
                {!batchMode && metadata?.formats && metadata.formats.length > 0 ? (
                  metadata.formats.map((fmt) => (
                    <option key={fmt.resolution} value={fmt.resolution}>
                      {fmt.label}
                      {fmt.fps ? ` · ${Math.round(fmt.fps)} fps` : ''}
                      {fmt.filesize_approx ? ` · ~${formatBytes(fmt.filesize_approx)}` : ''}
                    </option>
                  ))
                ) : (
                  <>
                    <option value="2160">2160p (4K Ultra HD)</option>
                    <option value="1440">1440p (2K QHD)</option>
                    <option value="1080">1080p (Full HD)</option>
                    <option value="720">720p (HD)</option>
                    <option value="480">480p (SD)</option>
                  </>
                )}
              </select>
            </div>
          )}

          <div>
            <label
              style={{ color: 'var(--oc-muted)' }}
              className="block text-[10px] font-mono uppercase tracking-[0.1em] mb-1.5"
            >
              Destination Folder
            </label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={outputDir}
                onChange={(e) => onChangeOutputDir(e.target.value)}
                placeholder="Select output directory..."
                className="flex-1 h-8 px-3 rounded text-xs font-mono oc-input"
              />
              {window.omnicutDesktop?.isElectron && (
                <button
                  type="button"
                  onClick={handleChooseFolder}
                  className="h-8 px-3 rounded text-xs font-medium oc-btn-secondary shrink-0"
                >
                  Browse
                </button>
              )}
              {outputDir && (
                <button
                  type="button"
                  onClick={() => api.revealPath(outputDir)}
                  className="h-8 px-3 rounded text-xs font-medium oc-btn-secondary shrink-0"
                >
                  Open
                </button>
              )}
            </div>
          </div>

          {/* Partial Time-Range Clipping (Single URL Mode) */}
          {!batchMode && (
            <div className="space-y-2">
              <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rangeEnabled}
                  onChange={(e) => setRangeEnabled(e.target.checked)}
                  className="w-3.5 h-3.5 rounded accent-sky-500"
                />
                <span className="text-xs font-medium">
                  Download partial time section only (e.g. 01:15 to 02:30)
                </span>
              </label>

              {rangeEnabled && (
                <div className="grid grid-cols-2 gap-3 pl-6">
                  <div>
                    <label
                      style={{ color: 'var(--oc-muted)' }}
                      className="block text-[10px] font-mono uppercase mb-1"
                    >
                      Start (MM:SS or sec)
                    </label>
                    <input
                      type="text"
                      value={rangeStartStr}
                      onChange={(e) => setRangeStartStr(e.target.value)}
                      placeholder="00:00"
                      className="w-full h-8 px-2.5 rounded text-xs font-mono oc-input"
                    />
                  </div>
                  <div>
                    <label
                      style={{ color: 'var(--oc-muted)' }}
                      className="block text-[10px] font-mono uppercase mb-1"
                    >
                      End (MM:SS or sec)
                    </label>
                    <input
                      type="text"
                      value={rangeEndStr}
                      onChange={(e) => setRangeEndStr(e.target.value)}
                      placeholder="01:00"
                      className="w-full h-8 px-2.5 rounded text-xs font-mono oc-input"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <div
            style={{ borderTop: '1px solid var(--oc-border)' }}
            className="pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <label className="inline-flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={importToBin}
                onChange={(e) => setImportToBin(e.target.checked)}
                className="w-3.5 h-3.5 rounded accent-sky-500"
              />
              <span className="text-xs font-medium">
                Register completed files in Media Studio Bin
              </span>
            </label>

            <button
              type="button"
              disabled={!canSubmit || submitting}
              onClick={handleStartDownload}
              className="h-9 px-5 rounded text-xs font-semibold tracking-wide oc-btn-primary disabled:opacity-40 shrink-0"
            >
              {submitting
                ? 'Queueing...'
                : batchMode
                  ? `Queue ${parsedBatchUrls.length} ${mode.toUpperCase()} Downloads`
                  : `Download ${mode.toUpperCase()}${importToBin ? ' + Import' : ''}`}
            </button>
          </div>
        </div>
      </section>

      {/* Right Docked Workstation Pane: Live Transfer Queue */}
      <section className="lg:col-span-5 flex flex-col overflow-hidden">
        <div
          style={{ borderBottom: '1px solid var(--oc-border)' }}
          className="h-14 px-5 flex items-center justify-between shrink-0"
        >
          <div className="flex items-center gap-3">
            <h2 className="text-xs font-mono uppercase tracking-[0.1em]">Transfer Queue</h2>
            <span
              style={{ color: 'var(--oc-muted)' }}
              className="text-[11px] font-mono tabular-nums"
            >
              {activeCount} active · {completedCount} done
            </span>
          </div>

          <div className="flex items-center gap-2">
            {tasks.length > activeCount && (
              <button
                type="button"
                onClick={handleClearFinishedTasks}
                style={{ color: 'var(--oc-muted)' }}
                className="text-[11px] hover:underline"
              >
                Clear Done
              </button>
            )}
            {outputDir && (
              <button
                type="button"
                onClick={() => api.revealPath(outputDir)}
                className="h-7 px-2.5 rounded text-[11px] font-medium oc-btn-secondary"
              >
                Open Folder
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {tasks.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6">
              <p className="text-xs font-medium">Queue Idle</p>
              <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-1 max-w-xs">
                Active and completed transfers appear here with real-time throughput and ETA.
              </p>
            </div>
          ) : (
            tasks.map((task) => {
              const isActive =
                task.status === 'queued' ||
                task.status === 'downloading' ||
                task.status === 'processing';

              return (
                <div key={task.task_id} className="oc-panel rounded-md p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-xs font-semibold truncate" title={task.title}>
                        {task.title}
                      </h3>
                      <div
                        style={{ color: 'var(--oc-muted)' }}
                        className="flex items-center gap-2 text-[11px] font-mono mt-0.5"
                      >
                        <span>{task.resolution_label}</span>
                        <span>·</span>
                        <span
                          className={
                            task.status === 'completed'
                              ? 'text-emerald-400'
                              : task.status === 'error'
                                ? 'text-rose-400'
                                : task.status === 'cancelled'
                                  ? 'text-amber-400'
                                  : 'text-sky-400'
                          }
                        >
                          {task.status.toUpperCase()}
                        </span>
                      </div>
                    </div>

                    {isActive ? (
                      <button
                        type="button"
                        onClick={() => handleCancelTask(task.task_id)}
                        className="px-2 py-0.5 rounded text-[11px] font-medium oc-btn-secondary shrink-0"
                      >
                        Cancel
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleRemoveTask(task.task_id)}
                        style={{ color: 'var(--oc-muted)' }}
                        className="text-[11px] hover:underline shrink-0"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>

                  <div>
                    <div
                      style={{ backgroundColor: 'var(--oc-input)' }}
                      className="h-1.5 w-full rounded-sm overflow-hidden"
                    >
                      <div
                        className={`h-full transition-all duration-150 ${
                          task.status === 'completed'
                            ? 'bg-emerald-500'
                            : task.status === 'error'
                              ? 'bg-rose-500'
                              : task.status === 'cancelled'
                                ? 'bg-amber-500/70'
                                : 'bg-sky-500'
                        }`}
                        style={{ width: `${Math.min(100, Math.max(0, task.progress))}%` }}
                      />
                    </div>

                    <div
                      style={{ color: 'var(--oc-muted)' }}
                      className="flex items-center justify-between text-[11px] font-mono tabular-nums mt-1.5"
                    >
                      <span>
                        {task.progress.toFixed(1)}%
                        {task.downloaded_bytes > 0 && (
                          <>
                            {' · '}
                            {formatBytes(task.downloaded_bytes)}
                            {task.total_bytes ? ` / ${formatBytes(task.total_bytes)}` : ''}
                          </>
                        )}
                      </span>
                      {isActive && (
                        <span>
                          {task.speed_text}
                          {task.eta_text !== '—' ? ` · ETA ${task.eta_text}` : ''}
                        </span>
                      )}
                    </div>
                  </div>

                  {task.error && (
                    <div className="p-2 rounded border border-rose-500/30 bg-rose-500/10 text-[11px] text-rose-300 break-words">
                      {task.error}
                    </div>
                  )}

                  {task.status === 'completed' && task.output_path && (
                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-2.5 flex items-center justify-between gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => api.revealPath(task.output_path!)}
                        className="h-7 px-2.5 rounded text-[11px] font-medium oc-btn-secondary"
                      >
                        Reveal File
                      </button>

                      {task.imported_asset_id ? (
                        <button
                          type="button"
                          onClick={() => onOpenInEditor(task.imported_asset_id)}
                          className="h-7 px-3 rounded text-[11px] font-semibold oc-btn-primary"
                        >
                          Open in Studio
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={importingTaskId === task.task_id}
                          onClick={() => handleManualImportToBin(task)}
                          className="h-7 px-2.5 rounded text-[11px] font-medium oc-btn-secondary"
                        >
                          {importingTaskId === task.task_id ? 'Importing...' : 'Import to Bin'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
};
