# OmniCut System Architecture

## Overview
OmniCut pairs an Electron + React + TypeScript desktop NLE workstation frontend with a local Python FastAPI + WebSocket media processing engine. All downloading, transcoding, AI stem separation, and speech transcription run 100% locally.

## Subsystem Boundaries
- **Electron Shell (`frontend/electron/`):** Manages native Windows titlebar overlays, folder/file dialogs, Explorer path reveal, and automatic lifecycle management of the FastAPI child process.
- **Workstation UI (`frontend/src/`):** Docked multi-pane interface with CSS custom-property surface theming (`--oc-bg`, `--oc-navbar`, `--oc-sidebar`), live multi-track HTML5 media synchronization, SVG waveform rendering, and 50-step Undo/Redo state management.
- **FastAPI & WebSocket Hub (`backend/main.py`, `backend/core/`):** Thread-safe event broadcaster streaming throttled real-time progress from worker pools (`yt-dlp`, `FFmpeg`, `faster-whisper`, `Demucs`) to connected clients.
- **Media & AI Services (`backend/services/`):**
  - `downloader.py`: `yt-dlp` stream analysis, concurrent isolated downloads, and partial time-range clipping.
  - `media_bin.py`: Persistent JSON asset catalog, `ffprobe` metadata inspection, thumbnail extraction, and cached PCM waveform peak computation.
  - `editor.py`: Multi-track FFmpeg `filter_complex` compositor (`h264_nvenc` / `hevc_nvenc` / `libx264` / `libx265` / `GIF` / `MP3` / `WAV`), `9:16` blur-backdrop framing, color grading, `afftdn` voice denoise, `-14 LUFS` loudness normalization, and `silencedetect` auto-cut.
  - `transcriber.py`: `faster-whisper` word-timestamp speech-to-text and multi-layer `.ass` / `.srt` generator.
  - `audio_sep.py`: Local `Demucs` (`htdemucs`) vocal and instrumental WAV stem isolation.
