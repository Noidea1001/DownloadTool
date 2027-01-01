import React, { useMemo, useState } from 'react';
import { api } from '../services/api';
import type {
  DownloadMode,
  DownloadTask,
  MediaMetadata,
  SearchMediaItem,
  SystemStatus,
} from '../types';
import { formatBytes, formatCompactCount, formatDuration } from '../utils/formatters';
import { Switch } from './Switch';

type InputTabMode = 'single' | 'search' | 'batch';

interface DownloaderViewProps {
  tasks: DownloadTask[];
  systemStatus: SystemStatus | null;
  outputDir: string;
  onChangeOutputDir: (dir: string) => void;
  onTaskCreated: (task: DownloadTask) => void;
  onTaskRemoved: (taskId: string) => void;
  onOpenInEditor: (assetId?: string | null) => void;
}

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

function isHttpUrl(val: string): boolean {
  const s = val.trim().toLowerCase();
  return s.startsWith('http://') || s.startsWith('https://');
}

export const DownloaderView: React.FC<DownloaderViewProps> = ({
  tasks,
  outputDir,
  onChangeOutputDir,
  onTaskCreated,
  onTaskRemoved,
  onOpenInEditor,
}) => {
  const [inputMode, setInputMode] = useState<InputTabMode>('single');
  const [url, setUrl] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [batchText, setBatchText] = useState('');

  const [analyzing, setAnalyzing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);

  const [metadata, setMetadata] = useState<MediaMetadata | null>(null);
  const [selectedPlaylistUrls, setSelectedPlaylistUrls] = useState<Set<string>>(new Set());
  const [searchResults, setSearchResults] = useState<SearchMediaItem[]>([]);
  const [quickQueueingId, setQuickQueueingId] = useState<string | null>(null);

  const [mode, setMode] = useState<DownloadMode>('mp4');
  const [selectedResolution, setSelectedResolution] = useState<number | null>(null);
  const [importToBin, setImportToBin] = useState<boolean>(true);
  const [rangeEnabled, setRangeEnabled] = useState<boolean>(false);
  const [rangeStartStr, setRangeStartStr] = useState<string>('00:00');
  const [rangeEndStr, setRangeEndStr] = useState<string>('01:00');
  const [submitting, setSubmitting] = useState(false);
  const [importingTaskId, setImportingTaskId] = useState<string | null>(null);

  const parsedBatchUrls = useMemo(() => {
    return Array.from(
      new Set(
        batchText
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => isHttpUrl(line))
      )
    );
  }, [batchText]);

  const handleSearch = async (rawQ?: string) => {
    const q = (rawQ ?? searchQuery).trim();
    if (!q) return;
    setSearching(true);
    setAnalyzeError(null);
    try {
      const res = await api.searchMedia(q, 8);
      setSearchResults(res.results);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Search query failed');
    } finally {
      setSearching(false);
    }
  };

  const handleAnalyze = async (targetUrl?: string) => {
    const clean = (targetUrl ?? url).trim();
    if (!clean) return;

    // Smart UX: if user typed keywords into the Single URL input instead of a link, switch to Search!
    if (!isHttpUrl(clean)) {
      setInputMode('search');
      setSearchQuery(clean);
      await handleSearch(clean);
      return;
    }

    setAnalyzing(true);
    setAnalyzeError(null);

    try {
      const data = await api.analyzeUrl(clean);
      setMetadata(data);
      if (data.is_playlist && data.playlist_items) {
        setSelectedPlaylistUrls(new Set(data.playlist_items.map((p) => p.url)));
      } else {
        setSelectedPlaylistUrls(new Set());
        const has1080 = data.formats.some((f) => f.resolution === 1080);
        setSelectedResolution(has1080 ? 1080 : data.formats[0]?.resolution ?? null);
      }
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

      if (inputMode === 'batch' || trimmed.includes('\n')) {
        if (inputMode !== 'batch' && trimmed.split(/\r?\n/).filter(Boolean).length > 1) {
          setInputMode('batch');
        }
        setBatchText((prev) => (prev ? `${prev}\n${trimmed}` : trimmed));
      } else {
        setInputMode('single');
        setUrl(trimmed);
        if (isHttpUrl(trimmed)) {
          await handleAnalyze(trimmed);
        }
      }
    } catch {
      setAnalyzeError('Clipboard access blocked. Press Ctrl+V inside the input box.');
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

  const handleQuickDownloadItem = async (item: {
    id: string;
    url: string;
    title: string;
    thumbnail: string | null;
  }) => {
    setQuickQueueingId(item.id);
    setAnalyzeError(null);
    try {
      const task = await api.startDownload({
        url: item.url,
        mode,
        resolution: mode === 'mp4' ? selectedResolution : null,
        output_dir: outputDir.trim() || null,
        import_to_bin: importToBin,
        title_hint: item.title,
        thumbnail_hint: item.thumbnail,
      });
      onTaskCreated(task);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'Failed to queue download');
    } finally {
      setQuickQueueingId(null);
    }
  };

  const handleStartDownload = async () => {
    setSubmitting(true);
    setAnalyzeError(null);

    try {
      if (inputMode === 'batch') {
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
      } else if (metadata?.is_playlist && metadata.playlist_items?.length) {
        const chosenItems = metadata.playlist_items.filter((p) => selectedPlaylistUrls.has(p.url));
        if (chosenItems.length === 0) return;
        for (const pItem of chosenItems) {
          const task = await api.startDownload({
            url: pItem.url,
            mode,
            resolution: mode === 'mp4' ? selectedResolution : null,
            output_dir: outputDir.trim() || null,
            import_to_bin: importToBin,
            title_hint: pItem.title,
            thumbnail_hint: pItem.thumbnail,
          });
          onTaskCreated(task);
        }
      } else {
        const clean = url.trim();
        if (!clean) return;
        const startSec = rangeEnabled ? parseTimestampSec(rangeStartStr) : null;
        const endSec = rangeEnabled ? parseTimestampSec(rangeEndStr) : null;
        if (rangeEnabled && startSec !== null && endSec !== null && endSec <= startSec) {
          throw new Error('Clip End time must be greater than Start time.');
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

  const isPlaylistReady = Boolean(metadata?.is_playlist && selectedPlaylistUrls.size > 0);
  const canSubmit =
    inputMode === 'batch'
      ? parsedBatchUrls.length > 0
      : inputMode === 'single'
        ? isPlaylistReady || isHttpUrl(url)
        : false;

  return (
    <div className="h-full grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
      {/* Left Pane: Media Acquisition Console */}
      <section
        style={{ borderRight: '1px solid var(--oc-border)' }}
        className="lg:col-span-7 flex flex-col overflow-y-auto px-7 py-6 gap-5"
      >
        {/* Header & 3-Mode Switch */}
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-base font-semibold tracking-tight">Media Acquisition</h1>
            <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-0.5">
              Fetch video, playlists, or lossless audio locally — or search online streams directly.
            </p>
          </div>

          <div className="oc-segmented shrink-0">
            {(
              [
                { id: 'single', label: 'URL / Playlist' },
                { id: 'search', label: 'Web Search' },
                { id: 'batch', label: 'Batch' },
              ] as Array<{ id: InputTabMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-active={inputMode === tab.id}
                onClick={() => setInputMode(tab.id)}
                className="oc-segmented-item h-7 px-3"
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Command Bar / Search / Batch Input */}
        <div className="space-y-2">
          {inputMode === 'batch' ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span style={{ color: 'var(--oc-muted)' }}>
                  Paste one URL per line ({parsedBatchUrls.length} valid)
                </span>
                <div className="flex items-center gap-2">
                  {batchText && (
                    <button
                      type="button"
                      onClick={() => setBatchText('')}
                      className="text-xs oc-btn-ghost px-2 py-0.5 rounded"
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handlePasteClipboard}
                    className="h-7 px-2.5 rounded-md text-xs font-medium oc-btn-secondary"
                  >
                    Paste
                  </button>
                </div>
              </div>
              <textarea
                rows={4}
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                placeholder={'https://www.youtube.com/watch?v=...\nhttps://www.tiktok.com/@.../video/...'}
                className="w-full p-3 rounded-lg text-xs font-mono oc-input resize-y"
              />
            </div>
          ) : inputMode === 'search' ? (
            <div
              style={{
                backgroundColor: 'var(--oc-input)',
                borderColor: 'var(--oc-border-strong)',
              }}
              className="flex items-center h-10 rounded-lg border pl-3.5 pr-1.5 gap-2 focus-within:border-[var(--oc-accent)] transition-colors"
            >
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSearch();
                  }
                }}
                placeholder="Search videos, music, sound effects, or B-roll keywords..."
                className="flex-1 bg-transparent text-xs outline-none border-none"
                style={{ color: 'var(--oc-text)' }}
              />

              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                  }}
                  className="h-7 px-2 rounded text-[11px] oc-btn-ghost"
                >
                  Clear
                </button>
              )}

              <button
                type="button"
                disabled={!searchQuery.trim() || searching}
                onClick={() => handleSearch()}
                className="h-7 px-3.5 rounded-md text-[11px] font-semibold oc-btn-primary disabled:opacity-40 shrink-0"
              >
                {searching ? 'Searching...' : 'Search'}
              </button>
            </div>
          ) : (
            <div
              style={{
                backgroundColor: 'var(--oc-input)',
                borderColor: 'var(--oc-border-strong)',
              }}
              className="flex items-center h-10 rounded-lg border pl-3.5 pr-1.5 gap-2 focus-within:border-[var(--oc-accent)] transition-colors"
            >
              <input
                type="text"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAnalyze();
                  }
                }}
                placeholder="Paste video/playlist URL (or type keywords and press Enter to search)..."
                className="flex-1 bg-transparent text-xs font-mono outline-none border-none"
                style={{ color: 'var(--oc-text)' }}
              />

              {url && (
                <button
                  type="button"
                  onClick={() => {
                    setUrl('');
                    setMetadata(null);
                    setAnalyzeError(null);
                  }}
                  className="h-7 px-2 rounded text-[11px] oc-btn-ghost"
                >
                  Clear
                </button>
              )}

              <button
                type="button"
                onClick={handlePasteClipboard}
                className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary shrink-0"
              >
                Paste
              </button>

              <button
                type="button"
                disabled={!url.trim() || analyzing}
                onClick={() => handleAnalyze()}
                className="h-7 px-3 rounded-md text-[11px] font-medium oc-btn-secondary disabled:opacity-40 shrink-0"
              >
                {analyzing ? 'Inspecting...' : 'Inspect'}
              </button>
            </div>
          )}

          {analyzeError && (
            <div className="px-3.5 py-2.5 rounded-lg border border-rose-500/25 bg-rose-500/10 text-xs text-rose-300 break-words">
              {analyzeError}
            </div>
          )}
        </div>

        {/* Local Web Search Results List */}
        {inputMode === 'search' && searchResults.length > 0 && (
          <div className="oc-panel rounded-lg overflow-hidden">
            <div
              style={{ borderBottom: '1px solid var(--oc-border)' }}
              className="px-4 py-2.5 flex items-center justify-between text-xs"
            >
              <span className="font-medium">
                Search Results{' '}
                <span style={{ color: 'var(--oc-muted)' }} className="font-mono">
                  ({searchResults.length})
                </span>
              </span>
              <span style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                Downloads use selected format ({mode.toUpperCase()})
              </span>
            </div>

            <div
              className="max-h-72 overflow-y-auto divide-y"
              style={{ borderColor: 'var(--oc-border)' }}
            >
              {searchResults.map((item) => (
                <div
                  key={item.id}
                  style={{ borderColor: 'var(--oc-border)' }}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[var(--oc-hover)] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div
                      style={{ borderColor: 'var(--oc-border)' }}
                      className="w-20 aspect-video rounded bg-black border overflow-hidden shrink-0 relative"
                    >
                      {item.thumbnail ? (
                        <img
                          src={item.thumbnail}
                          alt={item.title}
                          className="w-full h-full object-cover"
                        />
                      ) : null}
                      {item.duration !== null && (
                        <span className="absolute bottom-0.5 right-0.5 px-1 rounded-[2px] bg-black/80 text-[9px] font-mono text-neutral-100 tabular-nums">
                          {formatDuration(item.duration)}
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium truncate" title={item.title}>
                        {item.title}
                      </p>
                      <p style={{ color: 'var(--oc-muted)' }} className="text-[11px] truncate mt-0.5">
                        {item.uploader || 'Creator'}
                        {item.view_count !== null
                          ? ` · ${formatCompactCount(item.view_count)} views`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setInputMode('single');
                        setUrl(item.url);
                        handleAnalyze(item.url);
                      }}
                      className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary"
                    >
                      Inspect
                    </button>
                    <button
                      type="button"
                      disabled={quickQueueingId === item.id}
                      onClick={() => handleQuickDownloadItem(item)}
                      className="h-7 px-2.5 rounded-md text-[11px] font-semibold oc-btn-primary disabled:opacity-40"
                    >
                      {quickQueueingId === item.id ? 'Queued...' : mode.toUpperCase()}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Playlist Inspector Table */}
        {inputMode === 'single' && metadata?.is_playlist && metadata.playlist_items && (
          <div className="oc-panel rounded-lg overflow-hidden">
            <div
              style={{ borderBottom: '1px solid var(--oc-border)' }}
              className="px-4 py-2.5 flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <h2 className="text-xs font-semibold truncate">{metadata.title}</h2>
                <p style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-mono">
                  {selectedPlaylistUrls.size} of {metadata.playlist_items.length} items selected
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedPlaylistUrls(new Set(metadata.playlist_items!.map((p) => p.url)))
                  }
                  className="h-6 px-2 rounded text-[11px] oc-btn-ghost"
                >
                  Select all
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPlaylistUrls(new Set())}
                  className="h-6 px-2 rounded text-[11px] oc-btn-ghost"
                >
                  None
                </button>
              </div>
            </div>

            <div
              className="max-h-56 overflow-y-auto divide-y"
              style={{ borderColor: 'var(--oc-border)' }}
            >
              {metadata.playlist_items.map((pItem, idx) => {
                const checked = selectedPlaylistUrls.has(pItem.url);
                return (
                  <div
                    key={`${pItem.id}_${idx}`}
                    onClick={() => {
                      setSelectedPlaylistUrls((prev) => {
                        const next = new Set(prev);
                        if (next.has(pItem.url)) next.delete(pItem.url);
                        else next.add(pItem.url);
                        return next;
                      });
                    }}
                    style={{ borderColor: 'var(--oc-border)' }}
                    className="px-4 py-2 flex items-center justify-between gap-3 cursor-pointer hover:bg-[var(--oc-hover)] text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        style={{
                          borderColor: checked ? 'var(--oc-accent)' : 'var(--oc-border-strong)',
                          backgroundColor: checked ? 'var(--oc-accent)' : 'transparent',
                        }}
                        className="w-3.5 h-3.5 rounded-[3px] border shrink-0 transition-colors"
                      />
                      <span
                        style={{ color: 'var(--oc-muted)' }}
                        className="font-mono text-[10.5px] w-5 shrink-0"
                      >
                        {idx + 1}.
                      </span>
                      <span className="truncate font-medium">{pItem.title}</span>
                    </div>
                    {pItem.duration !== null && (
                      <span
                        style={{ color: 'var(--oc-muted)' }}
                        className="text-[11px] font-mono tabular-nums shrink-0"
                      >
                        {formatDuration(pItem.duration)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Single Stream Metadata Card */}
        {inputMode === 'single' && metadata && !metadata.is_playlist && (
          <div className="oc-panel rounded-lg p-3.5 flex flex-col sm:flex-row gap-4">
            <div
              style={{ borderColor: 'var(--oc-border)' }}
              className="w-full sm:w-44 aspect-video rounded-md border bg-black overflow-hidden shrink-0 relative"
            >
              {metadata.thumbnail ? (
                <img
                  src={metadata.thumbnail}
                  alt={metadata.title}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-[10px] font-mono text-neutral-500">
                  No Thumbnail
                </div>
              )}
              {metadata.duration !== null && (
                <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/80 text-[10px] font-mono text-neutral-100 tabular-nums">
                  {formatDuration(metadata.duration)}
                </span>
              )}
            </div>

            <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
              <div>
                <h2 className="text-[13px] font-semibold leading-snug line-clamp-2">
                  {metadata.title}
                </h2>
                {metadata.uploader && (
                  <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-0.5 truncate">
                    {metadata.uploader}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded oc-card">{metadata.extractor}</span>
                {metadata.formats.length > 0 && (
                  <span className="px-2 py-0.5 rounded oc-card">
                    Up to {metadata.formats[0].resolution}p
                  </span>
                )}
                {metadata.view_count !== null && (
                  <span style={{ color: 'var(--oc-muted)' }}>
                    {formatCompactCount(metadata.view_count)} views
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Clean Horizontal Property Sheet for Output Configuration */}
        <div className="oc-panel rounded-lg divide-y" style={{ borderColor: 'var(--oc-border)' }}>
          {/* Row 1: Format (Video + 4 Audio Codecs including Lossless FLAC & AAC M4A) */}
          <div
            style={{ borderColor: 'var(--oc-border)' }}
            className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div>
              <div className="text-xs font-medium">Output Format</div>
              <div style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                Muxed MP4 video or direct audio extraction
              </div>
            </div>

            <div className="oc-segmented self-start sm:self-auto">
              {(
                [
                  { id: 'mp4', label: 'MP4' },
                  { id: 'mp3', label: 'MP3' },
                  { id: 'flac', label: 'FLAC' },
                  { id: 'm4a', label: 'M4A' },
                  { id: 'wav', label: 'WAV' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  data-active={mode === opt.id}
                  onClick={() => setMode(opt.id)}
                  className="oc-segmented-item h-7 px-2.5"
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Row 2: Resolution (when MP4) */}
          {mode === 'mp4' && (
            <div
              style={{ borderColor: 'var(--oc-border)' }}
              className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div>
                <div className="text-xs font-medium">Quality Ceiling</div>
                <div style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                  Preferred vertical resolution tier
                </div>
              </div>

              <select
                value={selectedResolution ?? ''}
                onChange={(e) =>
                  setSelectedResolution(e.target.value ? Number(e.target.value) : null)
                }
                className="sm:w-64 h-8 px-2.5 rounded-md text-xs font-mono oc-input"
              >
                <option value="">Best Available (Auto)</option>
                {inputMode === 'single' &&
                !metadata?.is_playlist &&
                metadata?.formats &&
                metadata.formats.length > 0 ? (
                  metadata.formats.map((fmt) => (
                    <option key={fmt.resolution} value={fmt.resolution}>
                      {fmt.label}
                      {fmt.fps ? ` · ${Math.round(fmt.fps)}fps` : ''}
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

          {/* Row 3: Save Folder */}
          <div
            style={{ borderColor: 'var(--oc-border)' }}
            className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="shrink-0">
              <div className="text-xs font-medium">Save Location</div>
            </div>

            <div className="flex items-center gap-1.5 flex-1 sm:max-w-sm">
              <input
                type="text"
                value={outputDir}
                onChange={(e) => onChangeOutputDir(e.target.value)}
                placeholder="Select folder..."
                className="flex-1 h-8 px-2.5 rounded-md text-xs font-mono oc-input"
              />
              {window.omnicutDesktop?.isElectron && (
                <button
                  type="button"
                  onClick={handleChooseFolder}
                  className="h-8 px-2.5 rounded-md text-xs font-medium oc-btn-secondary shrink-0"
                >
                  Browse
                </button>
              )}
              {outputDir && (
                <button
                  type="button"
                  onClick={() => api.revealPath(outputDir)}
                  className="h-8 px-2.5 rounded-md text-xs font-medium oc-btn-secondary shrink-0"
                >
                  Open
                </button>
              )}
            </div>
          </div>

          {/* Row 4: Partial Time Range (Single URL Non-Playlist Mode) */}
          {inputMode === 'single' && !metadata?.is_playlist && (
            <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5 space-y-3">
              <Switch
                checked={rangeEnabled}
                onChange={setRangeEnabled}
                label="Clip partial time range"
                description="Download only a specific highlight section (MM:SS or seconds)"
              />

              {rangeEnabled && (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: 'var(--oc-muted)' }} className="text-xs">
                      Start
                    </span>
                    <input
                      type="text"
                      value={rangeStartStr}
                      onChange={(e) => setRangeStartStr(e.target.value)}
                      placeholder="00:00"
                      className="w-28 h-7 px-2.5 rounded-md text-xs font-mono oc-input text-right"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span style={{ color: 'var(--oc-muted)' }} className="text-xs">
                      End
                    </span>
                    <input
                      type="text"
                      value={rangeEndStr}
                      onChange={(e) => setRangeEndStr(e.target.value)}
                      placeholder="01:00"
                      className="w-28 h-7 px-2.5 rounded-md text-xs font-mono oc-input text-right"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Row 5: Auto-import Switch */}
          <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5">
            <Switch
              checked={importToBin}
              onChange={setImportToBin}
              label="Auto-import into Timeline Studio"
              description="Immediately register finished files in the project Media Bin"
            />
          </div>
        </div>

        {/* Primary Action */}
        {inputMode !== 'search' && (
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!canSubmit || submitting}
              onClick={handleStartDownload}
              className="h-9 px-6 rounded-md text-xs font-semibold oc-btn-primary disabled:opacity-35"
            >
              {submitting
                ? 'Queueing...'
                : inputMode === 'batch'
                  ? `Download ${parsedBatchUrls.length} ${mode.toUpperCase()} Items`
                  : metadata?.is_playlist
                    ? `Download ${selectedPlaylistUrls.size} Playlist Items (${mode.toUpperCase()})`
                    : `Download ${mode.toUpperCase()}`}
            </button>
          </div>
        )}
      </section>

      {/* Right Pane: Clean Transfer Queue */}
      <section className="lg:col-span-5 flex flex-col overflow-hidden">
        <div
          style={{ borderBottom: '1px solid var(--oc-border)' }}
          className="h-12 px-5 flex items-center justify-between shrink-0"
        >
          <div className="flex items-center gap-2.5">
            <h2 className="text-xs font-semibold">Transfers</h2>
            <span
              style={{ color: 'var(--oc-muted)' }}
              className="text-[11px] font-mono tabular-nums"
            >
              {activeCount > 0 ? `${activeCount} active` : `${completedCount} completed`}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {tasks.length > activeCount && (
              <button
                type="button"
                onClick={handleClearFinishedTasks}
                className="h-7 px-2 rounded text-[11px] oc-btn-ghost"
              >
                Clear finished
              </button>
            )}
            {outputDir && (
              <button
                type="button"
                onClick={() => api.revealPath(outputDir)}
                className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary"
              >
                Folder
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {tasks.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-8">
              <p className="text-xs font-medium">No active transfers</p>
              <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-1 max-w-[240px]">
                Queued downloads stream real-time throughput and file actions here.
              </p>
            </div>
          ) : (
            tasks.map((task) => {
              const isActive =
                task.status === 'queued' ||
                task.status === 'downloading' ||
                task.status === 'processing';

              return (
                <div key={task.task_id} className="oc-panel rounded-lg p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-xs font-medium truncate" title={task.title}>
                        {task.title}
                      </h3>
                      <div
                        style={{ color: 'var(--oc-muted)' }}
                        className="flex items-center gap-2 text-[11px] font-mono mt-0.5"
                      >
                        <span>{task.resolution_label}</span>
                        <span className="opacity-40">·</span>
                        <span
                          style={{
                            color:
                              task.status === 'completed'
                                ? '#10b981'
                                : task.status === 'error'
                                  ? '#f43f5e'
                                  : task.status === 'cancelled'
                                    ? '#f59e0b'
                                    : 'var(--oc-accent)',
                          }}
                        >
                          {task.status === 'completed'
                            ? 'Ready'
                            : task.status === 'processing'
                              ? 'Muxing'
                              : task.status}
                        </span>
                      </div>
                    </div>

                    {isActive ? (
                      <button
                        type="button"
                        onClick={() => handleCancelTask(task.task_id)}
                        className="h-6 px-2 rounded text-[11px] oc-btn-secondary shrink-0"
                      >
                        Cancel
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleRemoveTask(task.task_id)}
                        className="h-6 px-2 rounded text-[11px] oc-btn-ghost shrink-0"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>

                  {/* Thin Precision Progress Line */}
                  <div>
                    <div
                      style={{ backgroundColor: 'var(--oc-input)' }}
                      className="h-1 w-full rounded-full overflow-hidden"
                    >
                      <div
                        className="h-full transition-all duration-150 rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(0, task.progress))}%`,
                          backgroundColor:
                            task.status === 'completed'
                              ? '#10b981'
                              : task.status === 'error'
                                ? '#f43f5e'
                                : task.status === 'cancelled'
                                  ? '#f59e0b'
                                  : 'var(--oc-accent)',
                        }}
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
                          {task.eta_text !== '—' ? ` · ${task.eta_text}` : ''}
                        </span>
                      )}
                    </div>
                  </div>

                  {task.error && (
                    <div className="px-2.5 py-1.5 rounded border border-rose-500/25 bg-rose-500/10 text-[11px] text-rose-300 break-words">
                      {task.error}
                    </div>
                  )}

                  {task.status === 'completed' && task.output_path && (
                    <div
                      style={{ borderTop: '1px solid var(--oc-border)' }}
                      className="pt-2.5 flex items-center justify-end gap-2"
                    >
                      <button
                        type="button"
                        onClick={() => api.revealPath(task.output_path!)}
                        className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary"
                      >
                        Show File
                      </button>

                      {task.imported_asset_id ? (
                        <button
                          type="button"
                          onClick={() => onOpenInEditor(task.imported_asset_id)}
                          className="h-7 px-3 rounded-md text-[11px] font-semibold oc-btn-primary"
                        >
                          Open in Studio
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={importingTaskId === task.task_id}
                          onClick={() => handleManualImportToBin(task)}
                          className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary"
                        >
                          {importingTaskId === task.task_id ? 'Importing...' : 'Add to Studio'}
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
