export type WorkspaceTab = 'downloader' | 'editor' | 'settings';

export interface UIThemeSettings {
  bgColor: string;
  navbarColor: string;
  sidebarColor: string;
}

export type DownloadMode = 'mp4' | 'mp3' | 'wav';

export type TaskStatus =
  | 'queued'
  | 'downloading'
  | 'processing'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface SystemStatus {
  status: 'ok';
  app_name: string;
  version: string;
  ffmpeg_available: boolean;
  ffprobe_available: boolean;
  ffmpeg_path: string | null;
  ffmpeg_version: string | null;
  nvenc_available: boolean;
  video_encoder: string;
  ytdlp_version: string;
  whisper_available: boolean;
  demucs_available: boolean;
  workspace_dir: string;
  downloads_dir: string;
  exports_dir: string;
}

export interface FormatOption {
  format_id: string;
  resolution: number;
  label: string;
  ext: string;
  fps: number | null;
  filesize_approx: number | null;
  vcodec: string | null;
}

export interface MediaMetadata {
  id: string;
  url: string;
  webpage_url: string;
  title: string;
  uploader: string | null;
  extractor: string;
  duration: number | null;
  thumbnail: string | null;
  view_count: number | null;
  is_live: boolean;
  formats: FormatOption[];
}

export interface StartDownloadPayload {
  url: string;
  mode: DownloadMode;
  resolution: number | null;
  output_dir?: string | null;
  import_to_bin: boolean;
  clip_start_sec?: number | null;
  clip_end_sec?: number | null;
  title_hint?: string | null;
  thumbnail_hint?: string | null;
}

export interface DownloadTask {
  task_id: string;
  url: string;
  title: string;
  thumbnail: string | null;
  mode: DownloadMode;
  resolution_label: string;
  status: TaskStatus;
  progress: number;
  downloaded_bytes: number;
  total_bytes: number | null;
  speed_bps: number | null;
  speed_text: string;
  eta_seconds: number | null;
  eta_text: string;
  output_dir: string;
  output_path: string | null;
  imported_asset_id: string | null;
  error: string | null;
  created_at: number;
}

export interface MediaAsset {
  id: string;
  name: string;
  file_path: string;
  stream_url: string;
  media_type: 'video' | 'audio' | 'image';
  duration: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  has_audio: boolean;
  size_bytes: number;
  thumbnail: string | null;
  source_url: string | null;
  created_at: number;
}

export interface WaveformPeaksResponse {
  asset_id: string;
  bins: number;
  peaks: number[];
}

// Timeline, Titles, Transforms, Audio DSP, Subtitles & Multi-Format Export Types
export type TrackKind = 'video' | 'audio' | 'voiceover';
export type AspectRatio = '16:9' | '9:16' | '1:1';
export type FramingMode = 'fit' | 'fill' | 'blur_bg';
export type ExportFormat = 'mp4_h264' | 'mp4_hevc' | 'gif' | 'mp3' | 'wav';
export type VisualFilterId =
  | 'none'
  | 'cinematic'
  | 'vibrant'
  | 'bw_noir'
  | 'warm_vintage'
  | 'cool_matte'
  | 'vignette'
  | 'soft_blur';
export type ExportResolution = '720p' | '1080p' | '4k';
export type ExportStatus = 'queued' | 'rendering' | 'completed' | 'error' | 'cancelled';
export type SubtitlePosition = 'bottom' | 'middle' | 'top';
export type SubtitlePresetId = 'capcut_pop' | 'clean_cinema' | 'amber_bold' | 'minimal_mono';
export type WhisperModelSize = 'tiny' | 'base' | 'small';

export interface TimelineClip {
  id: string;
  asset_id: string;
  track: TrackKind;
  name: string;
  timeline_start: number;
  source_start: number;
  source_end: number;
  speed: number;
  volume: number;
  muted: boolean;
  filter_preset?: VisualFilterId;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  fade_in?: number;
  fade_out?: number;
  zoom?: number;
  flip_h?: boolean;
  rotation?: 0 | 90 | 180 | 270;
  denoise?: boolean;
}

export interface TitleOverlay {
  id: string;
  text: string;
  timeline_start: number;
  duration: number;
  x_pct: number;
  y_pct: number;
  font_family: string;
  font_size: number;
  color: string;
  bg_color: string;
  bg_opacity: number;
  bold: boolean;
  uppercase: boolean;
  fade_in: number;
  fade_out: number;
}

export interface SubtitleWord {
  word: string;
  start: number;
  end: number;
}

export interface SubtitleCue {
  id: string;
  start: number;
  end: number;
  text: string;
  words?: SubtitleWord[];
}

export interface SubtitleStyle {
  preset: SubtitlePresetId;
  font_family: string;
  font_size: number;
  primary_color: string;
  highlight_color: string;
  outline_color: string;
  outline_width: number;
  shadow_depth: number;
  position: SubtitlePosition;
  word_highlight: boolean;
  uppercase: boolean;
}

export interface ProjectState {
  id: string;
  name: string;
  aspect_ratio: AspectRatio;
  framing_mode: FramingMode;
  fps: 30 | 60;
  clips: TimelineClip[];
  titles: TitleOverlay[];
  subtitles: SubtitleCue[];
  subtitle_style: SubtitleStyle;
  burn_subtitles: boolean;
  normalize_loudness: boolean;
  updated_at: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  aspect_ratio: AspectRatio;
  clip_count: number;
  updated_at: number;
}

export interface ExportRequestPayload {
  project_name: string;
  export_format: ExportFormat;
  aspect_ratio: AspectRatio;
  framing_mode: FramingMode;
  resolution: ExportResolution;
  fps: 30 | 60;
  output_dir?: string | null;
  clips: TimelineClip[];
  titles: TitleOverlay[];
  subtitles: SubtitleCue[];
  subtitle_style: SubtitleStyle;
  burn_subtitles: boolean;
  normalize_loudness: boolean;
}

export interface ExportTask {
  task_id: string;
  project_name: string;
  status: ExportStatus;
  progress: number;
  encoder: string;
  resolution_label: string;
  current_time_sec: number;
  total_duration_sec: number;
  output_path: string | null;
  error: string | null;
  created_at: number;
}

export interface TranscribeRequestPayload {
  asset_id?: string | null;
  clips?: TimelineClip[] | null;
  model_size: WhisperModelSize;
  language?: string | null;
  max_words_per_cue: number;
}

export interface TranscribeTask {
  task_id: string;
  status: 'queued' | 'processing' | 'completed' | 'error';
  progress: number;
  stage_text: string;
  device: string;
  detected_language: string | null;
  cues: SubtitleCue[];
  error: string | null;
  created_at: number;
}

export interface AudioSeparateTask {
  task_id: string;
  asset_id: string;
  source_name: string;
  status: 'queued' | 'processing' | 'completed' | 'error';
  progress: number;
  stage_text: string;
  device: string;
  vocals_asset_id: string | null;
  instrumental_asset_id: string | null;
  error: string | null;
  created_at: number;
}

export interface SpeechSpan {
  source_start: number;
  source_end: number;
}

export interface SilenceDetectResponse {
  asset_id: string;
  original_duration: number;
  kept_duration: number;
  removed_gaps: number;
  spans: SpeechSpan[];
}

export interface SubtitleFileExportResponse {
  output_path: string;
  format: string;
  cue_count: number;
}

export interface OmniCutDesktopBridge {
  isElectron: boolean;
  platform: string;
  selectDirectory: (defaultPath?: string) => Promise<string | null>;
  selectMediaFiles: () => Promise<string[]>;
  revealInExplorer: (targetPath: string) => Promise<boolean>;
  setTitleBarOverlay?: (options: {
    color: string;
    symbolColor: string;
    bgColor?: string;
  }) => Promise<boolean>;
  getPathForFile: (file: File) => string;
}

declare global {
  interface Window {
    omnicutDesktop?: OmniCutDesktopBridge;
  }
}
