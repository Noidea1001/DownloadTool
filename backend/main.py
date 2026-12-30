"""OmniCut v2.0 Local FastAPI + WebSocket Media Engine."""

from __future__ import annotations

import asyncio
import logging
import os
import subprocess
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List

from fastapi import FastAPI, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from core.config import (
    DOWNLOADS_DIR,
    EXPORTS_DIR,
    MEDIA_BIN_DIR,
    TEMP_DIR,
    WORKSPACE_DIR,
    ensure_workspace_dirs,
    resolve_ffmpeg_binaries,
)
from core.ws_manager import ws_manager
from models.schemas import (
    AnalyzeUrlRequest,
    AudioSeparateRequest,
    AudioSeparateTaskState,
    BeatDetectRequest,
    BeatDetectResponse,
    DJAutoMixRequest,
    DJAutoMixResponse,
    DJRemixRequest,
    DJRemixResponse,
    DJVisualizerRequest,
    DJVisualizerResponse,
    DownloadTaskState,
    ExportRequest,
    ExportTaskState,
    GenerateSfxRequest,
    ImportPathsRequest,
    MediaAsset,
    MediaMetadataResponse,
    ProjectState,
    ProjectSummary,
    RevealPathRequest,
    SceneDetectRequest,
    SceneDetectResponse,
    SearchMediaRequest,
    SearchMediaResponse,
    SilenceDetectRequest,
    SilenceDetectResponse,
    SnapshotRequest,
    StartDownloadRequest,
    SubtitleFileExportRequest,
    SubtitleFileExportResponse,
    SystemStatusResponse,
    ToolkitJobRequest,
    ToolkitTaskState,
    TranscribeRequest,
    TranscribeTaskState,
    WaveformPeaksResponse,
)
from services.audio_sep import audio_sep_service
from services.dj_mixer import dj_mixer_service
from services.downloader import downloader_service
from services.editor import editor_service, resolve_canvas_dimensions
from services.media_bin import media_bin_service
from services.projects import project_service
from services.toolkit import toolkit_service
from services.transcriber import (
    generate_ass_subtitle_file,
    generate_srt_subtitle_file,
    transcriber_service,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("omnicut.api")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_workspace_dirs()
    ws_manager.set_event_loop(asyncio.get_running_loop())
    await asyncio.to_thread(editor_service.refresh_capabilities)
    logger.info("OmniCut local backend v2.0 ready at %s", WORKSPACE_DIR)
    yield


app = FastAPI(
    title="OmniCut Local Media Engine",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health", response_model=SystemStatusResponse)
async def get_health() -> SystemStatusResponse:
    caps = editor_service.get_capabilities()
    return SystemStatusResponse(
        ffmpeg_available=caps["ffmpeg_available"],
        ffprobe_available=caps["ffprobe_available"],
        ffmpeg_path=caps["ffmpeg_path"],
        ffmpeg_version=caps["ffmpeg_version"],
        nvenc_available=caps["nvenc_available"],
        video_encoder=caps["video_encoder"],
        ytdlp_version=downloader_service.get_ytdlp_version(),
        whisper_available=transcriber_service.is_available(),
        demucs_available=audio_sep_service.is_available(),
        workspace_dir=str(WORKSPACE_DIR),
        downloads_dir=str(DOWNLOADS_DIR),
        exports_dir=str(EXPORTS_DIR),
    )


# ---------------------------------------------------------------------------
# Universal Downloader & Zero-API Local Video Search Endpoints
# ---------------------------------------------------------------------------


@app.post("/api/downloader/search", response_model=SearchMediaResponse)
async def search_online_media(req: SearchMediaRequest) -> SearchMediaResponse:
    try:
        return await asyncio.to_thread(downloader_service.search_media, req.query, req.max_results)
    except Exception as exc:
        clean_err = str(exc).replace("\x1b[0;31mERROR:\x1b[0m", "").strip()
        raise HTTPException(status_code=400, detail=clean_err or "Search query failed.") from exc


@app.post("/api/downloader/analyze", response_model=MediaMetadataResponse)
async def analyze_url(req: AnalyzeUrlRequest) -> MediaMetadataResponse:
    try:
        return await asyncio.to_thread(downloader_service.extract_metadata, req.url)
    except Exception as exc:
        clean_err = str(exc).replace("\x1b[0;31mERROR:\x1b[0m", "").strip()
        raise HTTPException(status_code=400, detail=clean_err or "Failed to fetch URL metadata.") from exc


@app.post("/api/downloader/start", response_model=DownloadTaskState)
async def start_download(req: StartDownloadRequest) -> DownloadTaskState:
    try:
        return downloader_service.start_download(req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/downloader/tasks", response_model=List[DownloadTaskState])
async def list_download_tasks() -> List[DownloadTaskState]:
    return downloader_service.list_tasks()


@app.post("/api/downloader/cancel/{task_id}", response_model=DownloadTaskState)
async def cancel_download(task_id: str) -> DownloadTaskState:
    task = downloader_service.cancel_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Download task not found.")
    return task


@app.delete("/api/downloader/tasks/{task_id}")
async def delete_download_task(task_id: str) -> dict:
    removed = downloader_service.remove_task(task_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Download task not found.")
    return {"removed": True, "task_id": task_id}


# ---------------------------------------------------------------------------
# Media Bin & Local File Streaming Endpoints
# ---------------------------------------------------------------------------


@app.get("/api/media", response_model=List[MediaAsset])
async def list_media_bin() -> List[MediaAsset]:
    return await asyncio.to_thread(media_bin_service.list_assets)


@app.post("/api/media/import-paths", response_model=List[MediaAsset])
async def import_local_paths(req: ImportPathsRequest) -> List[MediaAsset]:
    imported: List[MediaAsset] = []
    for raw_path in req.file_paths:
        p = Path(raw_path)
        if not p.is_file():
            continue
        asset = await asyncio.to_thread(
            media_bin_service.register_file,
            p,
            copy_to_workspace=req.copy_to_workspace,
        )
        imported.append(asset)
        await ws_manager.broadcast({"type": "media_bin_updated", "asset": asset.model_dump()})
    return imported


@app.post("/api/media/upload", response_model=MediaAsset)
async def upload_media_file(file: UploadFile = File(...)) -> MediaAsset:
    safe_name = Path(file.filename or f"upload_{uuid.uuid4().hex[:8]}").name
    dest = MEDIA_BIN_DIR / safe_name
    if dest.exists():
        dest = MEDIA_BIN_DIR / f"{dest.stem}_{uuid.uuid4().hex[:6]}{dest.suffix}"

    content = await file.read()
    await asyncio.to_thread(dest.write_bytes, content)

    asset = await asyncio.to_thread(media_bin_service.register_file, dest)
    await ws_manager.broadcast({"type": "media_bin_updated", "asset": asset.model_dump()})
    return asset


@app.delete("/api/media/{asset_id}")
async def delete_media_asset(asset_id: str) -> dict:
    removed = media_bin_service.remove_asset(asset_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Media asset not found.")
    await ws_manager.broadcast({"type": "media_bin_removed", "asset_id": asset_id})
    return {"removed": True, "asset_id": asset_id}


@app.get("/api/media/stream/{asset_id}")
async def stream_media_asset(asset_id: str) -> FileResponse:
    asset = media_bin_service.get_asset(asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="Media file not found.")
    return FileResponse(path=asset.file_path, filename=asset.name)


@app.get("/api/media/thumb/{asset_id}")
async def get_media_thumbnail(asset_id: str) -> FileResponse:
    thumb = media_bin_service.get_thumb_path(asset_id)
    if not thumb:
        raise HTTPException(status_code=404, detail="Thumbnail not found.")
    return FileResponse(path=str(thumb), media_type="image/jpeg")


@app.get("/api/media/peaks/{asset_id}", response_model=WaveformPeaksResponse)
async def get_media_waveform_peaks(asset_id: str, bins: int = 240) -> WaveformPeaksResponse:
    asset = media_bin_service.get_asset(asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail="Media asset not found.")
    peaks = await asyncio.to_thread(media_bin_service.get_waveform_peaks, asset_id, bins)
    return WaveformPeaksResponse(asset_id=asset_id, bins=len(peaks), peaks=peaks)


# ---------------------------------------------------------------------------
# Voiceover Recording, Demucs Stem Separation & Whisper Subtitles
# ---------------------------------------------------------------------------


def _convert_voiceover_to_wav(raw_bytes: bytes, raw_ext: str) -> MediaAsset:
    ffmpeg_path, _ = resolve_ffmpeg_binaries()
    if not ffmpeg_path:
        raise RuntimeError("FFmpeg is required to normalize voiceover recordings.")

    vo_dir = MEDIA_BIN_DIR / "voiceovers"
    vo_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    uid = uuid.uuid4().hex[:6]
    raw_tmp = TEMP_DIR / f"vo_raw_{uid}{raw_ext}"
    out_wav = vo_dir / f"Voiceover_{stamp}_{uid}.wav"

    raw_tmp.write_bytes(raw_bytes)
    try:
        proc = subprocess.run(
            [
                ffmpeg_path,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(raw_tmp),
                "-vn",
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "pcm_s16le",
                str(out_wav),
            ],
            capture_output=True,
            text=True,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if proc.returncode != 0 or not out_wav.is_file():
            raise RuntimeError(proc.stderr.strip() or "Failed to transcode microphone recording.")

        return media_bin_service.register_file(
            out_wav,
            name=f"Voiceover {stamp}.wav",
        )
    finally:
        if raw_tmp.is_file():
            try:
                raw_tmp.unlink()
            except Exception:
                pass


@app.post("/api/audio/voiceover", response_model=MediaAsset)
async def save_voiceover_recording(file: UploadFile = File(...)) -> MediaAsset:
    ext = Path(file.filename or "recording.webm").suffix or ".webm"
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty audio recording received.")
    try:
        asset = await asyncio.to_thread(_convert_voiceover_to_wav, raw_bytes, ext)
        await ws_manager.broadcast({"type": "media_bin_updated", "asset": asset.model_dump()})
        return asset
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/audio/separate", response_model=AudioSeparateTaskState)
async def start_audio_separation(req: AudioSeparateRequest) -> AudioSeparateTaskState:
    try:
        return audio_sep_service.start_separation(req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/audio/separations", response_model=List[AudioSeparateTaskState])
async def list_audio_separations() -> List[AudioSeparateTaskState]:
    return audio_sep_service.list_tasks()


@app.post("/api/audio/generate-sfx", response_model=MediaAsset)
async def generate_studio_sfx(req: GenerateSfxRequest) -> MediaAsset:
    try:
        asset = await asyncio.to_thread(editor_service.generate_procedural_sfx, req)
        await ws_manager.broadcast({"type": "media_bin_updated", "asset": asset.model_dump()})
        return asset
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/subtitles/transcribe", response_model=TranscribeTaskState)
async def start_subtitle_transcription(req: TranscribeRequest) -> TranscribeTaskState:
    try:
        return transcriber_service.start_transcription(req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/subtitles/tasks", response_model=List[TranscribeTaskState])
async def list_subtitle_tasks() -> List[TranscribeTaskState]:
    return transcriber_service.list_tasks()


@app.post("/api/subtitles/export-file", response_model=SubtitleFileExportResponse)
async def export_subtitle_file(req: SubtitleFileExportRequest) -> SubtitleFileExportResponse:
    if not req.subtitles:
        raise HTTPException(status_code=400, detail="No subtitle cues to export.")
    import re

    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    safe_stem = re.sub(r'[<>:"/\\|?*]', "_", req.project_name).strip() or "Subtitles"
    stamp = time.strftime("%Y%m%d_%H%M%S")
    out_file = EXPORTS_DIR / f"{safe_stem}_{stamp}.{req.format}"

    if req.format == "srt":
        await asyncio.to_thread(
            generate_srt_subtitle_file,
            req.subtitles,
            req.subtitle_style.uppercase,
            out_file,
        )
    else:
        w, h = resolve_canvas_dimensions(req.aspect_ratio, "1080p")
        await asyncio.to_thread(
            generate_ass_subtitle_file,
            cues=req.subtitles,
            style=req.subtitle_style,
            canvas_width=w,
            canvas_height=h,
            output_path=out_file,
        )

    return SubtitleFileExportResponse(
        output_path=str(out_file),
        format=req.format,
        cue_count=len(req.subtitles),
    )


# ---------------------------------------------------------------------------
# Silence Auto-Cut, Scene Cut Detection & Frame Snapshots
# ---------------------------------------------------------------------------


@app.post("/api/editor/detect-speech", response_model=SilenceDetectResponse)
async def detect_speech_spans(req: SilenceDetectRequest) -> SilenceDetectResponse:
    try:
        return await asyncio.to_thread(editor_service.detect_speech_spans, req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/editor/detect-scenes", response_model=SceneDetectResponse)
async def detect_scene_cuts(req: SceneDetectRequest) -> SceneDetectResponse:
    try:
        return await asyncio.to_thread(editor_service.detect_scene_cuts, req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/editor/detect-beats", response_model=BeatDetectResponse)
async def detect_audio_beats(req: BeatDetectRequest) -> BeatDetectResponse:
    try:
        return await asyncio.to_thread(editor_service.detect_audio_beats, req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/editor/snapshot", response_model=MediaAsset)
async def capture_frame_snapshot(req: SnapshotRequest) -> MediaAsset:
    try:
        asset = await asyncio.to_thread(
            editor_service.capture_frame_snapshot,
            req.asset_id,
            req.source_time_sec,
        )
        await ws_manager.broadcast({"type": "media_bin_updated", "asset": asset.model_dump()})
        return asset
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# 8-in-1 Local Media Toolkit Endpoints
# ---------------------------------------------------------------------------


@app.post("/api/toolkit/start", response_model=ToolkitTaskState)
async def start_toolkit_job(req: ToolkitJobRequest) -> ToolkitTaskState:
    try:
        return toolkit_service.start_job(req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/toolkit/tasks", response_model=List[ToolkitTaskState])
async def list_toolkit_tasks() -> List[ToolkitTaskState]:
    return toolkit_service.list_tasks()


@app.post("/api/toolkit/cancel/{task_id}", response_model=ToolkitTaskState)
async def cancel_toolkit_task(task_id: str) -> ToolkitTaskState:
    task = toolkit_service.cancel_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Toolkit task not found.")
    return task


@app.delete("/api/toolkit/tasks/{task_id}")
async def delete_toolkit_task(task_id: str) -> dict:
    removed = toolkit_service.remove_task(task_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Toolkit task not found.")
    return {"removed": True, "task_id": task_id}


# ---------------------------------------------------------------------------
# DJ Studio ("DJ Place") Live Mix Recording & Offline Automix Endpoints
# ---------------------------------------------------------------------------


@app.post("/api/dj/automix", response_model=DJAutoMixResponse)
async def render_dj_automix(req: DJAutoMixRequest) -> DJAutoMixResponse:
    try:
        res = await asyncio.to_thread(dj_mixer_service.render_automix, req)
        if res.asset:
            await ws_manager.broadcast({"type": "media_bin_updated", "asset": res.asset.model_dump()})
        return res
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/dj/recording", response_model=MediaAsset)
async def save_dj_live_recording(file: UploadFile = File(...)) -> MediaAsset:
    ext = Path(file.filename or "dj_mix.webm").suffix or ".webm"
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty DJ mix recording received.")
    try:
        asset = await asyncio.to_thread(dj_mixer_service.save_live_dj_recording, raw_bytes, ext)
        await ws_manager.broadcast({"type": "media_bin_updated", "asset": asset.model_dump()})
        return asset
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/dj/visualizer", response_model=DJVisualizerResponse)
async def render_dj_visualizer(req: DJVisualizerRequest) -> DJVisualizerResponse:
    try:
        res = await asyncio.to_thread(dj_mixer_service.render_visualizer_video, req)
        if res.asset:
            await ws_manager.broadcast({"type": "media_bin_updated", "asset": res.asset.model_dump()})
        return res
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/dj/remix", response_model=DJRemixResponse)
async def render_dj_remix(req: DJRemixRequest) -> DJRemixResponse:
    try:
        res = await asyncio.to_thread(dj_mixer_service.render_remix_fx, req)
        if res.asset:
            await ws_manager.broadcast({"type": "media_bin_updated", "asset": res.asset.model_dump()})
        return res
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/capture/save", response_model=MediaAsset)
async def save_screen_capture(file: UploadFile = File(...), prefix: str = "Capture") -> MediaAsset:
    ext = Path(file.filename or "capture.webm").suffix or ".webm"
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Empty capture recording received.")
    try:
        asset = await asyncio.to_thread(
            editor_service.save_screen_capture_recording,
            raw_bytes,
            ext,
            prefix,
        )
        await ws_manager.broadcast({"type": "media_bin_updated", "asset": asset.model_dump()})
        return asset
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Project Workspace & FFmpeg Multi-Track Export Endpoints
# ---------------------------------------------------------------------------


@app.get("/api/projects", response_model=List[ProjectSummary])
async def list_projects() -> List[ProjectSummary]:
    return await asyncio.to_thread(project_service.list_projects)


@app.post("/api/projects/save", response_model=ProjectState)
async def save_project(project: ProjectState) -> ProjectState:
    return await asyncio.to_thread(project_service.save_project, project)


@app.get("/api/projects/{project_id}", response_model=ProjectState)
async def get_project(project_id: str) -> ProjectState:
    proj = await asyncio.to_thread(project_service.load_project, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail="Project not found.")
    return proj


@app.delete("/api/projects/{project_id}")
async def delete_project(project_id: str) -> dict:
    removed = await asyncio.to_thread(project_service.delete_project, project_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Project not found.")
    return {"removed": True, "project_id": project_id}


@app.post("/api/editor/export", response_model=ExportTaskState)
async def start_timeline_export(req: ExportRequest) -> ExportTaskState:
    try:
        return editor_service.start_export(req)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/editor/exports", response_model=List[ExportTaskState])
async def list_timeline_exports() -> List[ExportTaskState]:
    return editor_service.list_export_tasks()


@app.post("/api/editor/cancel/{task_id}", response_model=ExportTaskState)
async def cancel_timeline_export(task_id: str) -> ExportTaskState:
    task = editor_service.cancel_export(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Export task not found.")
    return task


# ---------------------------------------------------------------------------
# System Helper Endpoints (Explorer Reveal Fallback)
# ---------------------------------------------------------------------------


@app.post("/api/system/reveal")
async def reveal_in_explorer(req: RevealPathRequest) -> dict:
    target = Path(req.path).resolve()
    if not target.exists():
        raise HTTPException(status_code=404, detail="Path does not exist on disk.")
    if os.name == "nt":
        if target.is_file():
            subprocess.Popen(["explorer.exe", f"/select,{target}"])
        else:
            subprocess.Popen(["explorer.exe", str(target)])
    return {"opened": True, "path": str(target)}


# ---------------------------------------------------------------------------
# Real-time WebSocket Progress & Event Bridge
# ---------------------------------------------------------------------------


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    await ws_manager.connect(websocket)
    try:
        await websocket.send_json(
            {
                "type": "snapshot",
                "tasks": [t.model_dump() for t in downloader_service.list_tasks()],
                "exports": [e.model_dump() for e in editor_service.list_export_tasks()],
                "transcriptions": [t.model_dump() for t in transcriber_service.list_tasks()],
                "separations": [s.model_dump() for s in audio_sep_service.list_tasks()],
                "toolkit_tasks": [k.model_dump() for k in toolkit_service.list_tasks()],
                "media_count": len(media_bin_service.list_assets()),
            }
        )
        while True:
            data = await websocket.receive_json()
            if isinstance(data, dict) and data.get("type") == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception:
        ws_manager.disconnect(websocket)
