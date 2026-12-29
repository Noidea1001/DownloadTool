"""Pydantic schemas for OmniCut REST & WebSocket APIs."""

from __future__ import annotations

from typing import List, Literal, Optional
from pydantic import BaseModel, Field


class SystemStatusResponse(BaseModel):
    status: Literal["ok"] = "ok"
    app_name: str = "OmniCut Local Engine"
    version: str = "1.5.0"
    ffmpeg_available: bool
    ffprobe_available: bool
    ffmpeg_path: Optional[str] = None
    ffmpeg_version: Optional[str] = None
    nvenc_available: bool = False
    video_encoder: str = "libx264"
    ytdlp_version: str
    whisper_available: bool = False
    demucs_available: bool = False
    workspace_dir: str
    downloads_dir: str
    exports_dir: str


class AnalyzeUrlRequest(BaseModel):
    url: str = Field(..., min_length=4, description="Media URL to inspect via yt-dlp")


class FormatOption(BaseModel):
    format_id: str
    resolution: int = Field(..., description="Vertical resolution height, e.g. 1080")
    label: str = Field(..., description="Display label, e.g. 1080p Full HD")
    ext: str = "mp4"
    fps: Optional[float] = None
    filesize_approx: Optional[int] = None
    vcodec: Optional[str] = None


class MediaMetadataResponse(BaseModel):
    id: str
    url: str
    webpage_url: str
    title: str
    uploader: Optional[str] = None
    extractor: str = "Web"
    duration: Optional[float] = None
    thumbnail: Optional[str] = None
    view_count: Optional[int] = None
    is_live: bool = False
    formats: List[FormatOption] = Field(default_factory=list)


DownloadMode = Literal["mp4", "mp3", "wav"]
TaskStatus = Literal["queued", "downloading", "processing", "completed", "error", "cancelled"]


class StartDownloadRequest(BaseModel):
    url: str = Field(..., min_length=4)
    mode: DownloadMode = "mp4"
    resolution: Optional[int] = Field(
        default=None,
        description="Max vertical height in pixels (e.g. 2160, 1080, 720). None = Best available.",
    )
    output_dir: Optional[str] = Field(
        default=None,
        description="Custom local directory to save the file. Defaults to workspace/downloads.",
    )
    import_to_bin: bool = Field(
        default=True,
        description="Automatically add completed media to the Editor Media Bin.",
    )
    clip_start_sec: Optional[float] = Field(
        default=None,
        ge=0.0,
        description="Optional partial download start timestamp in seconds.",
    )
    clip_end_sec: Optional[float] = Field(
        default=None,
        gt=0.0,
        description="Optional partial download end timestamp in seconds.",
    )
    title_hint: Optional[str] = None
    thumbnail_hint: Optional[str] = None


class DownloadTaskState(BaseModel):
    task_id: str
    url: str
    title: str
    thumbnail: Optional[str] = None
    mode: DownloadMode
    resolution_label: str
    status: TaskStatus
    progress: float = 0.0
    downloaded_bytes: int = 0
    total_bytes: Optional[int] = None
    speed_bps: Optional[float] = None
    speed_text: str = "—"
    eta_seconds: Optional[int] = None
    eta_text: str = "—"
    output_dir: str
    output_path: Optional[str] = None
    imported_asset_id: Optional[str] = None
    error: Optional[str] = None
    created_at: float


class MediaAsset(BaseModel):
    id: str
    name: str
    file_path: str
    stream_url: str
    media_type: Literal["video", "audio", "image"]
    duration: float = 0.0
    width: Optional[int] = None
    height: Optional[int] = None
    fps: Optional[float] = None
    has_audio: bool = True
    size_bytes: int = 0
    thumbnail: Optional[str] = None
    source_url: Optional[str] = None
    created_at: float


class WaveformPeaksResponse(BaseModel):
    asset_id: str
    bins: int
    peaks: List[float]


class ImportPathsRequest(BaseModel):
    file_paths: List[str]
    copy_to_workspace: bool = False


class RevealPathRequest(BaseModel):
    path: str


# ---------------------------------------------------------------------------
# Timeline, Titles, Transforms, Audio DSP, Subtitles & Multi-Format Export
# ---------------------------------------------------------------------------

TrackKind = Literal["video", "audio", "voiceover"]
AspectRatio = Literal["16:9", "9:16", "1:1"]
FramingMode = Literal["fit", "fill", "blur_bg"]
ExportFormat = Literal["mp4_h264", "mp4_hevc", "gif", "mp3", "wav"]
VisualFilterId = Literal[
    "none",
    "cinematic",
    "vibrant",
    "bw_noir",
    "warm_vintage",
    "cool_matte",
    "vignette",
    "soft_blur",
]
ExportResolution = Literal["720p", "1080p", "4k"]
SubtitlePosition = Literal["bottom", "middle", "top"]
SubtitlePresetId = Literal["capcut_pop", "clean_cinema", "amber_bold", "minimal_mono"]


class TimelineClip(BaseModel):
    id: str
    asset_id: str
    track: TrackKind
    name: str
    timeline_start: float = Field(default=0.0, ge=0.0)
    source_start: float = Field(default=0.0, ge=0.0)
    source_end: float = Field(..., gt=0.0)
    speed: float = Field(default=1.0, ge=0.25, le=4.0)
    volume: float = Field(default=1.0, ge=0.0, le=2.0)
    muted: bool = False
    # Visual Grading & Fade Controls
    filter_preset: VisualFilterId = "none"
    brightness: float = Field(default=0.0, ge=-0.5, le=0.5)
    contrast: float = Field(default=1.0, ge=0.5, le=2.0)
    saturation: float = Field(default=1.0, ge=0.0, le=2.0)
    fade_in: float = Field(default=0.0, ge=0.0, le=10.0)
    fade_out: float = Field(default=0.0, ge=0.0, le=10.0)
    # Phase 5 Spatial Transform & Voice Audio DSP
    zoom: float = Field(default=1.0, ge=0.5, le=2.5)
    flip_h: bool = False
    rotation: Literal[0, 90, 180, 270] = 0
    denoise: bool = False


class TitleOverlay(BaseModel):
    id: str
    text: str = "Title Text"
    timeline_start: float = Field(default=0.0, ge=0.0)
    duration: float = Field(default=4.0, gt=0.1)
    x_pct: float = Field(default=50.0, ge=0.0, le=100.0)
    y_pct: float = Field(default=20.0, ge=0.0, le=100.0)
    font_family: str = "Arial"
    font_size: int = Field(default=64, ge=18, le=160)
    color: str = "#ffffff"
    bg_color: str = "#000000"
    bg_opacity: float = Field(default=0.55, ge=0.0, le=1.0)
    bold: bool = True
    uppercase: bool = False
    fade_in: float = Field(default=0.25, ge=0.0, le=5.0)
    fade_out: float = Field(default=0.25, ge=0.0, le=5.0)


class SubtitleWord(BaseModel):
    word: str
    start: float = Field(..., ge=0.0)
    end: float = Field(..., ge=0.0)


class SubtitleCue(BaseModel):
    id: str
    start: float = Field(..., ge=0.0)
    end: float = Field(..., gt=0.0)
    text: str
    words: List[SubtitleWord] = Field(default_factory=list)


class SubtitleStyle(BaseModel):
    preset: SubtitlePresetId = "capcut_pop"
    font_family: str = "Arial"
    font_size: int = Field(default=54, ge=20, le=120)
    primary_color: str = "#ffffff"
    highlight_color: str = "#38bdf8"
    outline_color: str = "#000000"
    outline_width: float = Field(default=3.0, ge=0.0, le=10.0)
    shadow_depth: float = Field(default=1.5, ge=0.0, le=8.0)
    position: SubtitlePosition = "bottom"
    word_highlight: bool = True
    uppercase: bool = False


class ProjectState(BaseModel):
    id: str
    name: str = "Untitled Sequence"
    aspect_ratio: AspectRatio = "16:9"
    framing_mode: FramingMode = "fit"
    fps: Literal[30, 60] = 30
    clips: List[TimelineClip] = Field(default_factory=list)
    titles: List[TitleOverlay] = Field(default_factory=list)
    subtitles: List[SubtitleCue] = Field(default_factory=list)
    subtitle_style: SubtitleStyle = Field(default_factory=SubtitleStyle)
    burn_subtitles: bool = True
    normalize_loudness: bool = False
    updated_at: float = 0.0


class ProjectSummary(BaseModel):
    id: str
    name: str
    aspect_ratio: AspectRatio
    clip_count: int
    updated_at: float


class ExportRequest(BaseModel):
    project_name: str = "OmniCut_Export"
    export_format: ExportFormat = "mp4_h264"
    aspect_ratio: AspectRatio = "16:9"
    framing_mode: FramingMode = "fit"
    resolution: ExportResolution = "1080p"
    fps: Literal[30, 60] = 30
    output_dir: Optional[str] = None
    clips: List[TimelineClip] = Field(default_factory=list)
    titles: List[TitleOverlay] = Field(default_factory=list)
    subtitles: List[SubtitleCue] = Field(default_factory=list)
    subtitle_style: SubtitleStyle = Field(default_factory=SubtitleStyle)
    burn_subtitles: bool = True
    normalize_loudness: bool = False


ExportStatus = Literal["queued", "rendering", "completed", "error", "cancelled"]


class ExportTaskState(BaseModel):
    task_id: str
    project_name: str
    status: ExportStatus
    progress: float = 0.0
    encoder: str = "libx264"
    resolution_label: str
    current_time_sec: float = 0.0
    total_duration_sec: float = 0.0
    output_path: Optional[str] = None
    error: Optional[str] = None
    created_at: float


WhisperModelSize = Literal["tiny", "base", "small"]


class TranscribeRequest(BaseModel):
    asset_id: Optional[str] = None
    clips: Optional[List[TimelineClip]] = None
    model_size: WhisperModelSize = "base"
    language: Optional[str] = None
    max_words_per_cue: int = Field(default=5, ge=1, le=14)


class TranscribeTaskState(BaseModel):
    task_id: str
    status: Literal["queued", "processing", "completed", "error"]
    progress: float = 0.0
    stage_text: str = "Queued"
    device: str = "cpu"
    detected_language: Optional[str] = None
    cues: List[SubtitleCue] = Field(default_factory=list)
    error: Optional[str] = None
    created_at: float


class AudioSeparateRequest(BaseModel):
    asset_id: str
    model_name: str = "htdemucs"


class AudioSeparateTaskState(BaseModel):
    task_id: str
    asset_id: str
    source_name: str
    status: Literal["queued", "processing", "completed", "error"]
    progress: float = 0.0
    stage_text: str = "Queued"
    device: str = "cpu"
    vocals_asset_id: Optional[str] = None
    instrumental_asset_id: Optional[str] = None
    error: Optional[str] = None
    created_at: float


class SilenceDetectRequest(BaseModel):
    asset_id: str
    source_start: float = Field(default=0.0, ge=0.0)
    source_end: float = Field(..., gt=0.0)
    noise_db: float = Field(default=-32.0, ge=-60.0, le=-10.0)
    min_silence_sec: float = Field(default=0.4, ge=0.15, le=5.0)
    padding_sec: float = Field(default=0.07, ge=0.0, le=0.5)


class SpeechSpan(BaseModel):
    source_start: float
    source_end: float


class SilenceDetectResponse(BaseModel):
    asset_id: str
    original_duration: float
    kept_duration: float
    removed_gaps: int
    spans: List[SpeechSpan]


class SnapshotRequest(BaseModel):
    asset_id: str
    source_time_sec: float = Field(default=0.0, ge=0.0)


class SubtitleFileExportRequest(BaseModel):
    project_name: str = "Subtitles"
    format: Literal["srt", "ass"] = "srt"
    aspect_ratio: AspectRatio = "16:9"
    subtitles: List[SubtitleCue]
    subtitle_style: SubtitleStyle = Field(default_factory=SubtitleStyle)


class SubtitleFileExportResponse(BaseModel):
    output_path: str
    format: str
    cue_count: int
