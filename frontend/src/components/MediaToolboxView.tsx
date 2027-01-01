import React, { useMemo, useRef, useState } from 'react';
import { api } from '../services/api';
import type {
  ConvertTargetFormat,
  MediaAsset,
  ToolkitTask,
  ToolkitToolId,
} from '../types';
import { formatBytes, formatDuration } from '../utils/formatters';
import { Switch } from './Switch';

interface MediaToolboxViewProps {
  mediaAssets: MediaAsset[];
  toolkitTasks: ToolkitTask[];
  outputDir: string;
  onTaskUpsert: (task: ToolkitTask) => void;
  onTaskRemoved: (taskId: string) => void;
  onAssetsImported: (assets: MediaAsset[]) => void;
  onOpenInEditor: (assetId?: string | null) => void;
}

const TOOL_CATALOG: Array<{
  id: ToolkitToolId;
  code: string;
  title: string;
  subtitle: string;
}> = [
  {
    id: 'convert',
    code: '01',
    title: 'Format Converter',
    subtitle: 'MP4, HEVC, MKV, MOV, WebM, FLAC, MP3',
  },
  {
    id: 'compress',
    code: '02',
    title: 'Smart Compressor',
    subtitle: 'Hit exact target MB size or CRF tier',
  },
  {
    id: 'extract_audio',
    code: '03',
    title: 'Audio Mastering',
    subtitle: 'Rip audio with -14 LUFS & FFT denoise',
  },
  {
    id: 'gif_maker',
    code: '04',
    title: 'GIF & WebP Loop',
    subtitle: '2-pass Lanczos palette loop generator',
  },
  {
    id: 'quick_trim',
    code: '05',
    title: 'Lossless Cutter',
    subtitle: 'Instant stream-copy trim, zero quality loss',
  },
  {
    id: 'speed_reverse',
    code: '06',
    title: 'Speed & Boomerang',
    subtitle: '0.25x–8x ramp, reverse, or loop bounce',
  },
  {
    id: 'contact_sheet',
    code: '07',
    title: 'Contact Sheet',
    subtitle: 'Multi-frame storyboard thumbnail PNG grid',
  },
  {
    id: 'clean_media',
    code: '08',
    title: 'Privacy Scrubber',
    subtitle: 'Strip EXIF/GPS metadata or mute stream',
  },
  {
    id: 'merge_clips',
    code: '09',
    title: 'Multi-Clip Merger',
    subtitle: 'Stitch 2+ video or audio clips into one file',
  },
  {
    id: 'watermark',
    code: '10',
    title: 'Brand Watermark',
    subtitle: 'Stamp corner text branding onto any video',
  },
];

function parseTimeSec(raw: string): number | null {
  const clean = raw.trim();
  if (!clean) return null;
  if (/^\d+(\.\d+)?$/.test(clean)) return Number(clean);
  const parts = clean.split(':').map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export const MediaToolboxView: React.FC<MediaToolboxViewProps> = ({
  mediaAssets,
  toolkitTasks,
  outputDir,
  onTaskUpsert,
  onTaskRemoved,
  onAssetsImported,
  onOpenInEditor,
}) => {
  const [activeTool, setActiveTool] = useState<ToolkitToolId>('convert');
  const [selectedAssetId, setSelectedAssetId] = useState<string>(mediaAssets[0]?.id ?? '');
  const [customFilePath, setCustomFilePath] = useState<string>('');
  const [importToBin, setImportToBin] = useState<boolean>(true);
  const [uploadingSource, setUploadingSource] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Tool 1: Converter state
  const [targetFormat, setTargetFormat] = useState<ConvertTargetFormat>('mp4_h264');
  const [scaleHeight, setScaleHeight] = useState<number | null>(null);

  // Tool 2: Compressor state
  const [compressMode, setCompressMode] = useState<'target_mb' | 'crf_quality'>('target_mb');
  const [targetSizeMb, setTargetSizeMb] = useState<number>(25);
  const [qualityTier, setQualityTier] = useState<'high' | 'balanced' | 'compact'>('balanced');

  // Tool 3: Audio Mastering state
  const [audioFormat, setAudioFormat] = useState<'mp3' | 'wav' | 'flac' | 'm4a'>('mp3');
  const [normalizeLoudness, setNormalizeLoudness] = useState<boolean>(true);
  const [denoiseAudio, setDenoiseAudio] = useState<boolean>(false);

  // Tool 4 & 5: Loop Maker / Quick Trim state
  const [loopFormat, setLoopFormat] = useState<'gif' | 'webp'>('gif');
  const [gifFps, setGifFps] = useState<number>(15);
  const [gifWidth, setGifWidth] = useState<number>(480);
  const [trimStartStr, setTrimStartStr] = useState<string>('00:00');
  const [trimEndStr, setTrimEndStr] = useState<string>('00:10');
  const [accurateReencode, setAccurateReencode] = useState<boolean>(false);

  // Tool 6: Speed / Reverse / Boomerang
  const [motionMode, setMotionMode] = useState<'speed' | 'reverse' | 'boomerang'>('speed');
  const [speedFactor, setSpeedFactor] = useState<number>(2.0);

  // Tool 7: Contact Sheet Grid
  const [gridCols, setGridCols] = useState<number>(3);
  const [gridRows, setGridRows] = useState<number>(3);

  // Tool 8: Privacy Scrubber
  const [stripMetadata, setStripMetadata] = useState<boolean>(true);
  const [stripAudio, setStripAudio] = useState<boolean>(false);

  // Tool 9: Multi-Clip Merger
  const [mergeAssetIds, setMergeAssetIds] = useState<string[]>([]);

  // Tool 10: Brand Watermark
  const [watermarkText, setWatermarkText] = useState<string>('OMNICUT STUDIO');
  const [watermarkPosition, setWatermarkPosition] = useState<
    'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'center'
  >('bottom_right');
  const [watermarkOpacity, setWatermarkOpacity] = useState<number>(0.75);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveAssetId = useMemo(() => {
    if (customFilePath) return '';
    if (selectedAssetId && mediaAssets.some((a) => a.id === selectedAssetId)) {
      return selectedAssetId;
    }
    return mediaAssets[0]?.id ?? '';
  }, [customFilePath, mediaAssets, selectedAssetId]);

  const selectedAsset = useMemo(
    () => mediaAssets.find((a) => a.id === effectiveAssetId) ?? null,
    [effectiveAssetId, mediaAssets]
  );

  const handleBrowseSourceFile = async () => {
    if (window.omnicutDesktop?.isElectron) {
      const chosen = await window.omnicutDesktop.selectMediaFiles();
      if (chosen.length > 0) {
        setCustomFilePath(chosen[0]);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const handleBrowserFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingSource(true);
    setErrorMsg(null);
    try {
      const asset = await api.uploadMediaFile(file);
      onAssetsImported([asset]);
      setCustomFilePath('');
      setSelectedAssetId(asset.id);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load local file');
    } finally {
      setUploadingSource(false);
      e.target.value = '';
    }
  };

  const handleRunTool = async () => {
    if (activeTool === 'merge_clips') {
      if (mergeAssetIds.length < 2) {
        setErrorMsg('Select at least 2 Media Bin items to merge.');
        return;
      }
    } else if (!effectiveAssetId && !customFilePath.trim()) {
      setErrorMsg('Select a Media Bin item or browse a local file first.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const startSec = parseTimeSec(trimStartStr) ?? 0;
      const endSec = parseTimeSec(trimEndStr);
      if (
        (activeTool === 'gif_maker' || activeTool === 'quick_trim') &&
        endSec !== null &&
        endSec <= startSec
      ) {
        throw new Error('End timestamp must be greater than Start timestamp.');
      }

      const task = await api.startToolkitJob({
        tool: activeTool,
        asset_id:
          activeTool === 'merge_clips' || customFilePath.trim() ? null : effectiveAssetId,
        file_path: activeTool === 'merge_clips' ? null : customFilePath.trim() || null,
        output_dir: outputDir.trim() ? `${outputDir.trim()}\\Toolkit` : null,
        import_to_bin: importToBin,
        target_format: targetFormat,
        scale_height: scaleHeight,
        compress_mode: compressMode,
        target_size_mb: targetSizeMb,
        quality_tier: qualityTier,
        audio_format: audioFormat,
        normalize_loudness: normalizeLoudness,
        denoise_audio: denoiseAudio,
        loop_format: loopFormat,
        gif_fps: gifFps,
        gif_width: gifWidth,
        trim_start_sec: startSec,
        trim_end_sec: endSec,
        accurate_reencode: accurateReencode,
        motion_mode: motionMode,
        speed_factor: speedFactor,
        grid_cols: gridCols,
        grid_rows: gridRows,
        strip_metadata: stripMetadata,
        strip_audio: stripAudio,
        merge_asset_ids: mergeAssetIds,
        watermark_text: watermarkText,
        watermark_position: watermarkPosition,
        watermark_opacity: watermarkOpacity,
      });
      onTaskUpsert(task);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start processing job');
    } finally {
      setSubmitting(false);
    }
  };

  const activeJobsCount = toolkitTasks.filter(
    (t) => t.status === 'queued' || t.status === 'processing'
  ).length;

  const activeToolMeta = TOOL_CATALOG.find((t) => t.id === activeTool)!;
  const hasSource =
    activeTool === 'merge_clips'
      ? mergeAssetIds.length >= 2
      : Boolean(effectiveAssetId || customFilePath.trim());

  return (
    <div className="h-full grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
      {/* Left Workstation: 8-Tool Grid + Contextual Property Sheet */}
      <section
        style={{ borderRight: '1px solid var(--oc-border)' }}
        className="lg:col-span-7 flex flex-col overflow-y-auto px-7 py-6 gap-6"
      >
        <div>
          <h1 className="text-base font-semibold tracking-tight">Media Toolkit</h1>
          <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-0.5">
            Hardware-accelerated local transcoding, target-MB compression, audio mastering, and
            instant lossless utilities.
          </p>
        </div>

        {/* 10-in-1 Editorial Tool Selector Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {TOOL_CATALOG.map((item) => {
            const active = activeTool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTool(item.id);
                  setErrorMsg(null);
                }}
                style={{
                  backgroundColor: active ? 'var(--oc-accent-soft)' : 'var(--oc-surface)',
                  borderColor: active ? 'var(--oc-accent)' : 'var(--oc-border)',
                }}
                className="p-3 rounded-lg border text-left transition-colors hover:border-[var(--oc-border-strong)]"
              >
                <div className="flex items-center justify-between">
                  <span
                    style={{ color: active ? 'var(--oc-accent)' : 'var(--oc-subtle)' }}
                    className="text-[10px] font-mono font-semibold"
                  >
                    {item.code}
                  </span>
                  {active && (
                    <span
                      style={{ backgroundColor: 'var(--oc-accent)' }}
                      className="w-1.5 h-1.5 rounded-full"
                    />
                  )}
                </div>
                <div className="text-xs font-semibold mt-1.5 truncate">{item.title}</div>
                <div
                  style={{ color: 'var(--oc-muted)' }}
                  className="text-[10.5px] leading-snug mt-0.5 line-clamp-2"
                >
                  {item.subtitle}
                </div>
              </button>
            );
          })}
        </div>

        {/* Source Input + Tool Property Sheet */}
        <div className="oc-panel rounded-lg divide-y" style={{ borderColor: 'var(--oc-border)' }}>
          {/* Source Selection Row */}
          <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-medium">Source Media</div>
                <div style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                  Choose any Media Bin clip or browse a file directly from disk
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {customFilePath && (
                  <button
                    type="button"
                    onClick={() => setCustomFilePath('')}
                    className="h-7 px-2 rounded text-[11px] oc-btn-ghost"
                  >
                    Use Bin
                  </button>
                )}
                <button
                  type="button"
                  disabled={uploadingSource}
                  onClick={handleBrowseSourceFile}
                  className="h-7 px-2.5 rounded-md text-[11px] font-medium oc-btn-secondary"
                >
                  {uploadingSource ? 'Loading...' : 'Browse File'}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/*,audio/*,image/*"
                  onChange={handleBrowserFileUpload}
                  className="hidden"
                />
              </div>
            </div>

            {customFilePath ? (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={customFilePath}
                  onChange={(e) => setCustomFilePath(e.target.value)}
                  className="flex-1 h-8 px-2.5 rounded-md text-xs font-mono oc-input"
                />
              </div>
            ) : mediaAssets.length > 0 ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <select
                  value={effectiveAssetId}
                  onChange={(e) => setSelectedAssetId(e.target.value)}
                  className="flex-1 h-8 px-2.5 rounded-md text-xs oc-input"
                >
                  {mediaAssets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.media_type.toUpperCase()} · {formatBytes(a.size_bytes)})
                    </option>
                  ))}
                </select>
                {selectedAsset && (
                  <span
                    style={{ color: 'var(--oc-muted)' }}
                    className="text-[11px] font-mono tabular-nums shrink-0"
                  >
                    {selectedAsset.width && selectedAsset.height
                      ? `${selectedAsset.width}×${selectedAsset.height} · `
                      : ''}
                    {selectedAsset.duration > 0 ? `${formatDuration(selectedAsset.duration)} · ` : ''}
                    {formatBytes(selectedAsset.size_bytes)}
                  </span>
                )}
              </div>
            ) : (
              <div style={{ color: 'var(--oc-muted)' }} className="text-xs py-1">
                Media Bin is empty — click Browse File to load any local video or audio file.
              </div>
            )}
          </div>

          {/* Tool 01: Format Converter Options */}
          {activeTool === 'convert' && (
            <>
              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <div className="text-xs font-medium">Target Container & Codec</div>
                  <div style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                    Uses NVIDIA NVENC hardware encoding automatically when supported
                  </div>
                </div>
                <select
                  value={targetFormat}
                  onChange={(e) => setTargetFormat(e.target.value as ConvertTargetFormat)}
                  className="sm:w-64 h-8 px-2.5 rounded-md text-xs font-mono oc-input"
                >
                  <optgroup label="Video Containers">
                    <option value="mp4_h264">MP4 · H.264 Universal</option>
                    <option value="mp4_hevc">MP4 · H.265 / HEVC High Efficiency</option>
                    <option value="mkv">MKV · Matroska H.264</option>
                    <option value="mov">MOV · QuickTime H.264</option>
                    <option value="webm_vp9">WebM · VP9 + Opus</option>
                  </optgroup>
                  <optgroup label="Pure Audio Formats">
                    <option value="mp3">MP3 · 320 kbps CBR</option>
                    <option value="flac">FLAC · Lossless Studio</option>
                    <option value="wav">WAV · 48 kHz 16-bit PCM</option>
                    <option value="m4a">M4A · AAC 256 kbps</option>
                  </optgroup>
                </select>
              </div>

              {!['mp3', 'flac', 'wav', 'm4a'].includes(targetFormat) && (
                <div
                  style={{ borderColor: 'var(--oc-border)' }}
                  className="px-4 py-3.5 flex items-center justify-between gap-3"
                >
                  <span className="text-xs font-medium">Resolution Scaling</span>
                  <div className="oc-segmented">
                    {(
                      [
                        { val: null, label: 'Original' },
                        { val: 1080, label: '1080p' },
                        { val: 720, label: '720p' },
                        { val: 480, label: '480p' },
                      ] as const
                    ).map((s) => (
                      <button
                        key={String(s.val)}
                        type="button"
                        data-active={scaleHeight === s.val}
                        onClick={() => setScaleHeight(s.val)}
                        className="oc-segmented-item h-7 px-2.5 font-mono"
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Tool 02: Smart Video Compressor Options */}
          {activeTool === 'compress' && (
            <>
              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex items-center justify-between gap-3"
              >
                <span className="text-xs font-medium">Compression Strategy</span>
                <div className="oc-segmented">
                  <button
                    type="button"
                    data-active={compressMode === 'target_mb'}
                    onClick={() => setCompressMode('target_mb')}
                    className="oc-segmented-item h-7 px-3"
                  >
                    Target Size (MB)
                  </button>
                  <button
                    type="button"
                    data-active={compressMode === 'crf_quality'}
                    onClick={() => setCompressMode('crf_quality')}
                    className="oc-segmented-item h-7 px-3"
                  >
                    Constant Quality
                  </button>
                </div>
              </div>

              {compressMode === 'target_mb' ? (
                <div
                  style={{ borderColor: 'var(--oc-border)' }}
                  className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-xs font-medium">Target File Budget</div>
                    <div style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                      Auto-computes video & audio bitrates for Discord, Email, or Telegram
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="oc-segmented">
                      {[10, 25, 50, 100].map((mb) => (
                        <button
                          key={mb}
                          type="button"
                          data-active={targetSizeMb === mb}
                          onClick={() => setTargetSizeMb(mb)}
                          className="oc-segmented-item h-7 px-2.5 font-mono"
                        >
                          {mb}MB
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={4000}
                      value={targetSizeMb}
                      onChange={(e) => setTargetSizeMb(Math.max(1, Number(e.target.value) || 10))}
                      className="w-20 h-7 px-2 rounded-md text-xs font-mono oc-input text-right"
                    />
                  </div>
                </div>
              ) : (
                <div
                  style={{ borderColor: 'var(--oc-border)' }}
                  className="px-4 py-3.5 flex items-center justify-between gap-3"
                >
                  <span className="text-xs font-medium">Visual Quality Tier</span>
                  <div className="oc-segmented">
                    {(
                      [
                        { id: 'high', label: 'High (CRF 22)' },
                        { id: 'balanced', label: 'Balanced (CRF 27)' },
                        { id: 'compact', label: 'Compact (CRF 32)' },
                      ] as const
                    ).map((q) => (
                      <button
                        key={q.id}
                        type="button"
                        data-active={qualityTier === q.id}
                        onClick={() => setQualityTier(q.id)}
                        className="oc-segmented-item h-7 px-2.5"
                      >
                        {q.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex items-center justify-between gap-3"
              >
                <span className="text-xs font-medium">Max Resolution Ceiling</span>
                <div className="oc-segmented">
                  {(
                    [
                      { val: null, label: 'Keep Original' },
                      { val: 1080, label: '1080p' },
                      { val: 720, label: '720p' },
                    ] as const
                  ).map((s) => (
                    <button
                      key={String(s.val)}
                      type="button"
                      data-active={scaleHeight === s.val}
                      onClick={() => setScaleHeight(s.val)}
                      className="oc-segmented-item h-7 px-2.5 font-mono"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* Tool 03: Audio Mastering Options */}
          {activeTool === 'extract_audio' && (
            <>
              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex items-center justify-between gap-3"
              >
                <span className="text-xs font-medium">Master Codec</span>
                <div className="oc-segmented">
                  {(['mp3', 'flac', 'wav', 'm4a'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      data-active={audioFormat === fmt}
                      onClick={() => setAudioFormat(fmt)}
                      className="oc-segmented-item h-7 px-3 uppercase font-mono"
                    >
                      {fmt}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5 space-y-3">
                <Switch
                  checked={normalizeLoudness}
                  onChange={setNormalizeLoudness}
                  label="Normalize broadcast loudness (-14 LUFS)"
                  description="EBU R128 true-peak mastering for YouTube, Spotify, and podcasts"
                />
                <Switch
                  checked={denoiseAudio}
                  onChange={setDenoiseAudio}
                  label="FFT voice background noise reduction"
                  description="Attenuate room hum, fan noise, and hiss via afftdn"
                />
              </div>
            </>
          )}

          {/* Tool 04: Studio GIF & Animated WebP Loop Maker */}
          {activeTool === 'gif_maker' && (
            <>
              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex items-center justify-between gap-3"
              >
                <span className="text-xs font-medium">Loop Output Type</span>
                <div className="oc-segmented">
                  <button
                    type="button"
                    data-active={loopFormat === 'gif'}
                    onClick={() => setLoopFormat('gif')}
                    className="oc-segmented-item h-7 px-3"
                  >
                    Palette GIF
                  </button>
                  <button
                    type="button"
                    data-active={loopFormat === 'webp'}
                    onClick={() => setLoopFormat('webp')}
                    className="oc-segmented-item h-7 px-3"
                  >
                    Animated WebP
                  </button>
                </div>
              </div>

              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 grid grid-cols-2 gap-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--oc-muted)' }} className="text-xs">
                    Start Time
                  </span>
                  <input
                    type="text"
                    value={trimStartStr}
                    onChange={(e) => setTrimStartStr(e.target.value)}
                    placeholder="00:00"
                    className="w-24 h-7 px-2 rounded-md text-xs font-mono oc-input text-right"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--oc-muted)' }} className="text-xs">
                    End Time
                  </span>
                  <input
                    type="text"
                    value={trimEndStr}
                    onChange={(e) => setTrimEndStr(e.target.value)}
                    placeholder="00:08"
                    className="w-24 h-7 px-2 rounded-md text-xs font-mono oc-input text-right"
                  />
                </div>
              </div>

              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2">
                  <span style={{ color: 'var(--oc-muted)' }} className="text-xs">
                    Width
                  </span>
                  <div className="oc-segmented">
                    {[320, 480, 640, 800].map((w) => (
                      <button
                        key={w}
                        type="button"
                        data-active={gifWidth === w}
                        onClick={() => setGifWidth(w)}
                        className="oc-segmented-item h-7 px-2 font-mono"
                      >
                        {w}px
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span style={{ color: 'var(--oc-muted)' }} className="text-xs">
                    FPS
                  </span>
                  <div className="oc-segmented">
                    {[10, 15, 20, 24].map((fps) => (
                      <button
                        key={fps}
                        type="button"
                        data-active={gifFps === fps}
                        onClick={() => setGifFps(fps)}
                        className="oc-segmented-item h-7 px-2 font-mono"
                      >
                        {fps}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* Tool 05: Lossless Quick Cutter */}
          {activeTool === 'quick_trim' && (
            <>
              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 grid grid-cols-2 gap-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">In Point (MM:SS)</span>
                  <input
                    type="text"
                    value={trimStartStr}
                    onChange={(e) => setTrimStartStr(e.target.value)}
                    placeholder="00:00"
                    className="w-28 h-7 px-2.5 rounded-md text-xs font-mono oc-input text-right"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium">Out Point (MM:SS)</span>
                  <input
                    type="text"
                    value={trimEndStr}
                    onChange={(e) => setTrimEndStr(e.target.value)}
                    placeholder="01:00"
                    className="w-28 h-7 px-2.5 rounded-md text-xs font-mono oc-input text-right"
                  />
                </div>
              </div>
              <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5">
                <Switch
                  checked={accurateReencode}
                  onChange={setAccurateReencode}
                  label="Frame-exact re-encode"
                  description="Leave off for instant sub-second lossless stream copy (-c copy)"
                />
              </div>
            </>
          )}

          {/* Tool 06: Speed, Reverse & Boomerang Lab */}
          {activeTool === 'speed_reverse' && (
            <>
              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex items-center justify-between gap-3"
              >
                <span className="text-xs font-medium">Motion Operation</span>
                <div className="oc-segmented">
                  {(
                    [
                      { id: 'speed', label: 'Speed Ramp' },
                      { id: 'reverse', label: 'Reverse' },
                      { id: 'boomerang', label: 'Boomerang Loop' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      data-active={motionMode === m.id}
                      onClick={() => setMotionMode(m.id)}
                      className="oc-segmented-item h-7 px-3"
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {motionMode === 'speed' && (
                <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium">Playback Multiplier</span>
                    <span className="text-xs font-mono tabular-nums">{speedFactor.toFixed(2)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={8.0}
                    step={0.25}
                    value={speedFactor}
                    onChange={(e) => setSpeedFactor(Number(e.target.value))}
                    className="w-full"
                  />
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {[0.5, 0.75, 1.25, 1.5, 2.0, 4.0, 8.0].map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => setSpeedFactor(sp)}
                        style={{
                          borderColor:
                            Math.abs(speedFactor - sp) < 0.01
                              ? 'var(--oc-accent)'
                              : 'var(--oc-border)',
                        }}
                        className="h-6 px-2 rounded border text-[11px] font-mono oc-btn-ghost"
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* Tool 07: Storyboard Contact Sheet Grid */}
          {activeTool === 'contact_sheet' && (
            <div
              style={{ borderColor: 'var(--oc-border)' }}
              className="px-4 py-3.5 flex items-center justify-between gap-3"
            >
              <div>
                <div className="text-xs font-medium">Storyboard Grid Layout</div>
                <div style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                  Samples {gridCols * gridRows} evenly distributed frames into one high-res PNG
                </div>
              </div>
              <div className="oc-segmented">
                {(
                  [
                    { c: 2, r: 2, label: '2×2' },
                    { c: 3, r: 3, label: '3×3' },
                    { c: 4, r: 3, label: '4×3' },
                    { c: 4, r: 4, label: '4×4' },
                  ] as const
                ).map((g) => (
                  <button
                    key={g.label}
                    type="button"
                    data-active={gridCols === g.c && gridRows === g.r}
                    onClick={() => {
                      setGridCols(g.c);
                      setGridRows(g.r);
                    }}
                    className="oc-segmented-item h-7 px-3 font-mono"
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Tool 08: Privacy Metadata & Audio Scrubber */}
          {activeTool === 'clean_media' && (
            <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5 space-y-3">
              <Switch
                checked={stripMetadata}
                onChange={setStripMetadata}
                label="Strip all EXIF, GPS, camera, and container metadata"
                description="Lossless bit-exact remuxing without re-encoding video"
              />
              <Switch
                checked={stripAudio}
                onChange={setStripAudio}
                label="Remove audio track completely (Silent B-Roll)"
                description="Drops all audio channels instantly using stream copy"
              />
            </div>
          )}

          {/* Tool 09: Multi-Clip Seamless Merger */}
          {activeTool === 'merge_clips' && (
            <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-medium">
                    Select Clips in Merge Order ({mergeAssetIds.length} chosen)
                  </div>
                  <div style={{ color: 'var(--oc-muted)' }} className="text-[11px]">
                    Click items below in the exact sequence you want them stitched
                  </div>
                </div>
                {mergeAssetIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setMergeAssetIds([])}
                    className="h-6 px-2 rounded text-[11px] oc-btn-ghost"
                  >
                    Clear order
                  </button>
                )}
              </div>

              <div className="max-h-44 overflow-y-auto space-y-1 pr-1">
                {mediaAssets.map((a) => {
                  const orderIdx = mergeAssetIds.indexOf(a.id);
                  const picked = orderIdx !== -1;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => {
                        setMergeAssetIds((prev) =>
                          prev.includes(a.id) ? prev.filter((x) => x !== a.id) : [...prev, a.id]
                        );
                      }}
                      style={{
                        borderColor: picked ? 'var(--oc-accent)' : 'var(--oc-border)',
                        backgroundColor: picked ? 'var(--oc-accent-soft)' : 'transparent',
                      }}
                      className="w-full px-3 py-1.5 rounded-md border flex items-center justify-between text-xs text-left"
                    >
                      <span className="truncate font-medium">
                        {picked ? `#${orderIdx + 1} · ` : ''}
                        {a.name}
                      </span>
                      <span style={{ color: 'var(--oc-muted)' }} className="font-mono text-[10.5px]">
                        {formatDuration(a.duration)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Tool 10: Brand Watermark Burn-In */}
          {activeTool === 'watermark' && (
            <>
              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <span className="text-xs font-medium">Watermark Text</span>
                <input
                  type="text"
                  value={watermarkText}
                  onChange={(e) => setWatermarkText(e.target.value)}
                  placeholder="@ChannelName"
                  className="sm:w-64 h-8 px-2.5 rounded-md text-xs oc-input"
                />
              </div>

              <div
                style={{ borderColor: 'var(--oc-border)' }}
                className="px-4 py-3.5 flex items-center justify-between gap-3"
              >
                <span className="text-xs font-medium">Corner Placement</span>
                <div className="oc-segmented">
                  {(
                    [
                      { id: 'top_left', label: 'TL' },
                      { id: 'top_right', label: 'TR' },
                      { id: 'center', label: 'Center' },
                      { id: 'bottom_left', label: 'BL' },
                      { id: 'bottom_right', label: 'BR' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      data-active={watermarkPosition === p.id}
                      onClick={() => setWatermarkPosition(p.id)}
                      className="oc-segmented-item h-7 px-2.5 font-mono"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5 space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="font-medium">Backdrop Opacity</span>
                  <span className="font-mono">{Math.round(watermarkOpacity * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={Math.round(watermarkOpacity * 100)}
                  onChange={(e) => setWatermarkOpacity(Number(e.target.value) / 100)}
                  className="w-full"
                />
              </div>
            </>
          )}

          {/* Common Auto-Import Switch */}
          <div style={{ borderColor: 'var(--oc-border)' }} className="px-4 py-3.5">
            <Switch
              checked={importToBin}
              onChange={setImportToBin}
              label="Auto-import output into Timeline Studio"
              description="Register processed media immediately in the project Media Bin"
            />
          </div>
        </div>

        {errorMsg && (
          <div className="px-3.5 py-2.5 rounded-lg border border-rose-500/25 bg-rose-500/10 text-xs text-rose-300">
            {errorMsg}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            disabled={!hasSource || submitting}
            onClick={handleRunTool}
            className="h-9 px-6 rounded-md text-xs font-semibold oc-btn-primary disabled:opacity-35"
          >
            {submitting ? 'Starting...' : `Run ${activeToolMeta.title}`}
          </button>
        </div>
      </section>

      {/* Right Pane: Processing Queue & File Size Comparison */}
      <section className="lg:col-span-5 flex flex-col overflow-hidden">
        <div
          style={{ borderBottom: '1px solid var(--oc-border)' }}
          className="h-12 px-5 flex items-center justify-between shrink-0"
        >
          <div className="flex items-center gap-2.5">
            <h2 className="text-xs font-semibold">Processed Outputs</h2>
            <span style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-mono">
              {activeJobsCount > 0 ? `${activeJobsCount} running` : `${toolkitTasks.length} jobs`}
            </span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {toolkitTasks.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-8">
              <p className="text-xs font-medium">No toolkit jobs yet</p>
              <p style={{ color: 'var(--oc-muted)' }} className="text-xs mt-1 max-w-[240px]">
                Select any tool on the left to transcode, compress, trim, or master files locally.
              </p>
            </div>
          ) : (
            toolkitTasks.map((task) => {
              const isRunning = task.status === 'queued' || task.status === 'processing';
              const savedPct =
                task.output_size_bytes &&
                task.original_size_bytes > 0 &&
                task.output_size_bytes < task.original_size_bytes
                  ? Math.round(
                      ((task.original_size_bytes - task.output_size_bytes) /
                        task.original_size_bytes) *
                        100
                    )
                  : null;

              return (
                <div key={task.task_id} className="oc-panel rounded-lg p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          style={{
                            backgroundColor: 'var(--oc-accent-soft)',
                            color: 'var(--oc-accent)',
                          }}
                          className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold"
                        >
                          {task.tool_label}
                        </span>
                        <h3 className="text-xs font-medium truncate" title={task.source_name}>
                          {task.source_name}
                        </h3>
                      </div>
                      <p style={{ color: 'var(--oc-muted)' }} className="text-[11px] font-mono mt-1">
                        {task.stage_text}
                      </p>
                    </div>

                    {isRunning ? (
                      <button
                        type="button"
                        onClick={() => api.cancelToolkitTask(task.task_id).then(onTaskUpsert)}
                        className="h-6 px-2 rounded text-[11px] oc-btn-secondary shrink-0"
                      >
                        Cancel
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          api
                            .deleteToolkitTask(task.task_id)
                            .then(() => onTaskRemoved(task.task_id))
                            .catch(() => onTaskRemoved(task.task_id))
                        }
                        className="h-6 px-2 rounded text-[11px] oc-btn-ghost shrink-0"
                      >
                        Dismiss
                      </button>
                    )}
                  </div>

                  {/* Progress & Before/After File Size Telemetry */}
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
                        {formatBytes(task.original_size_bytes)}
                        {task.output_size_bytes !== null && (
                          <>
                            {' → '}
                            <span className="text-[var(--oc-text)]">
                              {formatBytes(task.output_size_bytes)}
                            </span>
                          </>
                        )}
                      </span>
                      {savedPct !== null && savedPct > 0 ? (
                        <span className="text-emerald-400">-{savedPct}% saved</span>
                      ) : (
                        <span>{task.progress.toFixed(0)}%</span>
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
                      {task.imported_asset_id && (
                        <button
                          type="button"
                          onClick={() => onOpenInEditor(task.imported_asset_id)}
                          className="h-7 px-3 rounded-md text-[11px] font-semibold oc-btn-primary"
                        >
                          Open in Studio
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
