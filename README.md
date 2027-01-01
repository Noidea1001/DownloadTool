# OmniCut v3.0 — Local-First Multi-Studio Media Workstation

OmniCut is a 100% local, zero-cost Windows desktop workstation combining **Editor Place** (Multi-Track NLE Video Studio), **DJ Place** (Dual-Deck Live Audio, Beat Sequencer & Stem Mixing Console), **Capture Place** (Screen, System Audio & Facecam PiP Recorder), a **Universal Downloader & Local Web Search**, and a **10-in-1 FFmpeg Media Toolkit** — with zero paid APIs or cloud subscriptions.

## Studio Places & Core Capabilities

- **Editor Place (Multi-Track Video NLE):**
  - `T1 Titles`, `V2 Overlay (PiP)`, `V1 Video`, `A1 Audio/SFX`, `VO Voiceover`, and `CC Captions` tracks with SVG waveforms, magnetic snapping, `M` Timeline Markers, and `I` / `O` sub-sequence range loop & export.
  - Draggable `V2` Picture-in-Picture overlays, RGBA Chroma Key (green/blue screen removal), 6 non-desyncing Video Cut Transitions (`Cross Dissolve`, `Slide`, `Flash White`, `Dip Black`), Ken Burns Camera Motion (`Zoom In/Out`, `Pan Left/Right`), and draggable Gaussian **Privacy Blur / Censor Regions**.
  - Live **RGB Parade Scope**, `3×3` & `9:16` Social Safe-Zone Guides, AI RGB `scdet` Scene Cut Detection, `silencedetect` Pause Removal, PCM Onset **Music Beat Detection → Markers**, 2s Freeze Frame, Sidechain **Auto-Ducking** (`A1` music under `VO` speech), 6-preset Procedural 48kHz Stereo SFX Generator, and local **`faster-whisper`** word-highlight captions.
- **DJ Place (Dual-Deck Web Audio & FFmpeg Remix Console):**
  - Dual Decks (`A` & `B`) with rotating vector jog platters, stacked phase waveforms, auto-BPM estimation, `TAP` & `SYNC`, 3-Band Isolator EQs + `KILL` switches, bi-directional `LPF`/`HPF` filter sweeps, 60fps LED VU meters, auto-glide crossfader, 4 Hot Cues, Beat Loops, and 8 synthesized DJ FX pads.
  - Built-in **16-Step Drum & Beat Sequencer** (`KICK`, `SNARE`, `HI-HAT`, `CLAP` with `House`, `Trap`, `Boom Bap`, and `Breakbeat` presets), **`REC LIVE MIX`** (48kHz WAV), per-deck **Demucs AI Stem Split (`Vox A · Beat B`)**, FFmpeg **Studio Automix** (`Crossfade` & `Stem Mashup`), **Remix & Key Lab** (`Slowed + Reverb`, `Nightcore`, `-8..+8 st` Key Transpose), and **MP4 Spectrum Visualizer Video Generator**.
- **Capture Place (Screen, Loopback Audio & Facecam PiP Studio):**
  - Record desktop monitors or app windows with native Windows loopback system audio, microphone narration, and live 1080p rounded corner Facecam PiP compositing directly to faststart H.264 `.mp4`.
- **Universal Downloader & Zero-API Web Search:**
  - Single URL & Playlist selective queue, built-in local keyword **Web Search** (`yt-dlp`), multi-URL Batch mode, partial time-range clipping, and `MP4`, `MP3`, `FLAC`, `M4A`, and `WAV` outputs.
- **10-in-1 Local Media Toolkit:**
  - Format Converter, Target-MB Smart Compressor (`10 / 25 / 50 / 100 MB`), Audio Mastering (`-14 LUFS` + FFT Denoise), Palette GIF & Animated WebP Loop Maker, Sub-Second Lossless Cutter (`-c copy`), Speed/Reverse/Boomerang Lab, Storyboard Contact Sheet Grid, Privacy Metadata Scrubber, Multi-Clip Merger, and Brand Watermark.
- **4-Color Customizable Workstation Theme & `Ctrl+K` Command Palette:**
  - Live customization of **Background**, **Navbar** (synced with Windows Electron `titleBarOverlay`), **Sidebar**, and **Accent** colors across 6 studio presets, accessible anytime via **`Ctrl+K`**.

## Quick Start (Windows PowerShell)

1. **Setup Environment (Python venv, local FFmpeg, AI packages & Node deps):**
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1 -IncludeAI
   ```
2. **Launch OmniCut Desktop:**
   ```powershell
   npm run dev
   ```
3. **Package Windows Desktop App:**
   ```powershell
   npm run package:win
   ```
