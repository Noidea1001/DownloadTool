export type WorkspaceTab = 'downloader' | 'editor' | 'dj' | 'capture' | 'toolbox' | 'settings';

export interface UIThemeSettings {
  bgColor: string;
  navbarColor: string;
  sidebarColor: string;
  accentColor: string;
}

export type DownloadMode = 'mp4' | 'mp3' | 'wav' | 'flac' | 'm4a';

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

export interface SearchMediaItem {
  id: string;
  url: string;
  title: string;
  uploader: string | null;
  duration: number | null;
  thumbnail: string | null;
  view_count: number | null;
}

export interface SearchMediaResponse {
  query: string;
  results: SearchMediaItem[];
}

export interface PlaylistItem {
  id: string;
  url: string;
  title: string;
  uploader: string | null;
  duration: number | null;
  thumbnail: string | null;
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
  is_playlist?: boolean;
  playlist_count?: number;
  playlist_items?: PlaylistItem[];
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

// Timeline, V2 PiP Overlay, Chroma Key, Markers, Subtitles & Multi-Format Export Types
export type TrackKind = 'video' | 'overlay' | 'audio' | 'voiceover';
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
export type TransitionType =
  | 'none'
  | 'dissolve'
  | 'slide_left'
  | 'slide_right'
  | 'slide_up'
  | 'flash_white'
  | 'dip_black';
export type MotionPresetId = 'none' | 'zoom_in' | 'zoom_out' | 'pan_left' | 'pan_right';
export type SfxPresetId =
  | 'cinematic_boom'
  | 'whoosh_transition'
  | 'cyber_riser'
  | 'censor_beep'
  | 'lofi_vinyl'
  | 'glass_chime';
export type DJRemixStyle =
  | 'slowed_reverb'
  | 'nightcore'
  | 'bass_boost'
  | 'vocal_echo'
  | 'custom';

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
  // v2.0 Opacity, Sharpen, Chroma Key & V2 PiP Overlay Controls
  opacity?: number;
  sharpen?: number;
  chroma_key_enabled?: boolean;
  chroma_key_color?: string;
  chroma_key_similarity?: number;
  chroma_key_blend?: number;
  pip_x_pct?: number;
  pip_y_pct?: number;
  pip_scale?: number;
  // v2.5 Video Entrance Transitions
  transition_in?: TransitionType;
  transition_duration?: number;
  // v3.0 Ken Burns Camera Motion & Draggable Privacy Blur Region
  motion_preset?: MotionPresetId;
  blur_region_enabled?: boolean;
  blur_x_pct?: number;
  blur_y_pct?: number;
  blur_w_pct?: number;
  blur_h_pct?: number;
}

export interface TimelineMarker {
  id: string;
  time_sec: number;
  label: string;
  color: string;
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
  markers: TimelineMarker[];
  subtitle_style: SubtitleStyle;
  burn_subtitles: boolean;
  normalize_loudness: boolean;
  auto_duck_music?: boolean;
  in_point_sec?: number | null;
  out_point_sec?: number | null;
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
  auto_duck_music?: boolean;
  range_start_sec?: number | null;
  range_end_sec?: number | null;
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

export interface SceneSpan {
  source_start: number;
  source_end: number;
}

export interface SceneDetectResponse {
  asset_id: string;
  scene_count: number;
  cut_times: number[];
  spans: SceneSpan[];
}

export interface SubtitleFileExportResponse {
  output_path: string;
  format: string;
  cue_count: number;
}

// ---------------------------------------------------------------------------
// 8-in-1 Local Media Toolkit Types
// ---------------------------------------------------------------------------

export type ToolkitToolId =
  | 'convert'
  | 'compress'
  | 'extract_audio'
  | 'gif_maker'
  | 'quick_trim'
  | 'speed_reverse'
  | 'contact_sheet'
  | 'clean_media'
  | 'merge_clips'
  | 'watermark';

export type ConvertTargetFormat =
  | 'mp4_h264'
  | 'mp4_hevc'
  | 'mkv'
  | 'mov'
  | 'webm_vp9'
  | 'mp3'
  | 'wav'
  | 'flac'
  | 'm4a';

export interface ToolkitJobPayload {
  tool: ToolkitToolId;
  asset_id?: string | null;
  file_path?: string | null;
  output_dir?: string | null;
  import_to_bin?: boolean;
  target_format?: ConvertTargetFormat;
  scale_height?: number | null;
  compress_mode?: 'target_mb' | 'crf_quality';
  target_size_mb?: number;
  quality_tier?: 'high' | 'balanced' | 'compact';
  audio_format?: 'mp3' | 'wav' | 'flac' | 'm4a';
  normalize_loudness?: boolean;
  denoise_audio?: boolean;
  loop_format?: 'gif' | 'webp';
  gif_fps?: number;
  gif_width?: number;
  trim_start_sec?: number;
  trim_end_sec?: number | null;
  accurate_reencode?: boolean;
  motion_mode?: 'speed' | 'reverse' | 'boomerang';
  speed_factor?: number;
  grid_cols?: number;
  grid_rows?: number;
  strip_metadata?: boolean;
  strip_audio?: boolean;
  merge_asset_ids?: string[];
  watermark_text?: string;
  watermark_position?: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'center';
  watermark_opacity?: number;
}

export interface ToolkitTask {
  task_id: string;
  tool: ToolkitToolId;
  tool_label: string;
  source_name: string;
  status: 'queued' | 'processing' | 'completed' | 'error' | 'cancelled';
  progress: number;
  stage_text: string;
  original_size_bytes: number;
  output_size_bytes: number | null;
  output_path: string | null;
  imported_asset_id: string | null;
  error: string | null;
  created_at: number;
}

// ---------------------------------------------------------------------------
// DJ Studio ("DJ Place") Types
// ---------------------------------------------------------------------------

export interface DJDeckSpec {
  asset_id: string;
  trim_start_sec?: number;
  trim_end_sec?: number | null;
  tempo: number;
  volume: number;
  eq_low_db: number;
  eq_mid_db: number;
  eq_high_db: number;
}

export interface DJAutoMixPayload {
  mix_name: string;
  mix_mode: 'crossfade' | 'mashup';
  crossfade_sec: number;
  output_format: 'mp3' | 'wav';
  normalize_loudness: boolean;
  import_to_bin: boolean;
  deck_a: DJDeckSpec;
  deck_b: DJDeckSpec;
}

export interface DJAutoMixResponse {
  output_path: string;
  duration_sec: number;
  mix_mode: string;
  asset: MediaAsset | null;
}

export type DJVisualizerStyle = 'spectrum_bars' | 'center_wave' | 'vectorscope';

export interface DJVisualizerPayload {
  asset_id: string;
  title_text?: string;
  style: DJVisualizerStyle;
  aspect_ratio: AspectRatio;
  resolution: '720p' | '1080p';
  accent_color: string;
  bg_image_asset_id?: string | null;
  import_to_bin?: boolean;
}

export interface DJVisualizerResponse {
  output_path: string;
  duration_sec: number;
  style: DJVisualizerStyle;
  asset: MediaAsset | null;
}

export interface DJRemixPayload {
  asset_id: string;
  style: DJRemixStyle;
  pitch_semitones?: number;
  speed?: number;
  reverb_amount?: number;
  bass_boost_db?: number;
  output_format?: 'mp3' | 'wav';
  import_to_bin?: boolean;
}

export interface DJRemixResponse {
  output_path: string;
  duration_sec: number;
  style: string;
  asset: MediaAsset | null;
}

export interface BeatDetectResponse {
  asset_id: string;
  estimated_bpm: number;
  beat_count: number;
  beat_times: number[];
}

export interface DesktopCaptureSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnailDataUrl: string | null;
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
  listCaptureSources?: () => Promise<DesktopCaptureSource[]>;
  setPreferredCaptureSource?: (sourceId: string | null) => Promise<boolean>;
  getPathForFile: (file: File) => string;
}

declare global {
  interface Window {
    omnicutDesktop?: OmniCutDesktopBridge;
  }
}
