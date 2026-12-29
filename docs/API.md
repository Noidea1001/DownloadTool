# OmniCut Local REST & WebSocket API Reference

## Base Endpoints
- **REST Base:** `http://127.0.0.1:18765`
- **WebSocket Bridge:** `ws://127.0.0.1:18765/ws`

## Health & System
- `GET /api/health` — Returns FFmpeg/FFprobe availability, NVIDIA NVENC support, `yt-dlp` version, `faster-whisper` & `Demucs` readiness, and active workspace directories.
- `POST /api/system/reveal` — Opens Windows Explorer highlighting the requested file or folder.

## Universal Downloader
- `POST /api/downloader/analyze` — Extracts URL title, uploader, duration, thumbnail, and deduplicated resolution tiers.
- `POST /api/downloader/start` — Queues an MP4, MP3, or WAV download (supports optional `clip_start_sec` / `clip_end_sec` partial range).
- `GET /api/downloader/tasks` — Lists active and completed transfer tasks.
- `POST /api/downloader/cancel/{task_id}` — Cancels an active transfer.
- `DELETE /api/downloader/tasks/{task_id}` — Dismisses a transfer entry.

## Media Bin & Waveforms
- `GET /api/media` — Lists registered Media Bin assets.
- `POST /api/media/import-paths` — Registers local file paths into the Media Bin.
- `POST /api/media/upload` — Multipart file upload fallback.
- `GET /api/media/stream/{asset_id}` — HTTP Range-capable local media stream.
- `GET /api/media/thumb/{asset_id}` — Serves generated JPEG video thumbnails.
- `GET /api/media/peaks/{asset_id}?bins=240` — Returns cached normalized audio waveform peaks.

## Studio AI, Projects & Rendering
- `POST /api/audio/voiceover` — Normalizes recorded microphone audio to 48kHz stereo PCM WAV.
- `POST /api/audio/separate` — Starts local Demucs vocal/instrumental stem separation.
- `POST /api/subtitles/transcribe` — Starts `faster-whisper` word-timestamp transcription.
- `POST /api/subtitles/export-file` — Exports standalone `.srt` or `.ass` subtitle files.
- `POST /api/editor/detect-speech` — Detects non-silent speech intervals via FFmpeg `silencedetect`.
- `POST /api/editor/snapshot` — Extracts a lossless PNG frame at the given timestamp.
- `POST /api/editor/export` — Renders multi-track sequence to `mp4_h264`, `mp4_hevc`, `gif`, `mp3`, or `wav`.
- `GET /api/projects` / `POST /api/projects/save` / `GET /api/projects/{id}` — Local JSON project persistence.
