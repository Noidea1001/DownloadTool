"""Universal Media Downloader powered by yt-dlp + FFmpeg + Local Search & Playlists."""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Optional

import yt_dlp

from core.config import DOWNLOADS_DIR, TEMP_DIR, ensure_workspace_dirs, resolve_ffmpeg_binaries
from core.ws_manager import ws_manager
from models.schemas import (
    DownloadTaskState,
    FormatOption,
    MediaMetadataResponse,
    PlaylistItem,
    SearchMediaItem,
    SearchMediaResponse,
    StartDownloadRequest,
)
from services.media_bin import media_bin_service

logger = logging.getLogger("omnicut.downloader")


class DownloadCancelledError(Exception):
    """Raised inside yt-dlp progress hook when the user cancels a task."""


def _format_bytes_speed(bps: Optional[float]) -> str:
    if not bps or bps <= 0:
        return "—"
    if bps >= 1024 * 1024:
        return f"{bps / (1024 * 1024):.1f} MB/s"
    if bps >= 1024:
        return f"{bps / 1024:.0f} KB/s"
    return f"{bps:.0f} B/s"


def _format_eta(seconds: Optional[int | float]) -> str:
    if seconds is None or seconds < 0:
        return "—"
    sec = int(seconds)
    if sec >= 3600:
        h, rem = divmod(sec, 3600)
        m, s = divmod(rem, 60)
        return f"{h:d}:{m:02d}:{s:02d}"
    m, s = divmod(sec, 60)
    return f"{m:02d}:{s:02d}"


def _resolution_tier_label(height: int) -> str:
    if height >= 2160:
        return f"{height}p (4K Ultra HD)"
    if height >= 1440:
        return f"{height}p (2K QHD)"
    if height >= 1080:
        return f"{height}p (Full HD)"
    if height >= 720:
        return f"{height}p (HD)"
    if height >= 480:
        return f"{height}p (SD)"
    return f"{height}p"


def _pick_thumbnail(entry: Dict[str, Any]) -> Optional[str]:
    thumb = entry.get("thumbnail")
    if thumb:
        return str(thumb)
    thumbs = entry.get("thumbnails")
    if isinstance(thumbs, list):
        urls = [t.get("url") for t in thumbs if isinstance(t, dict) and t.get("url")]
        if urls:
            return str(urls[-1])
    return None


class DownloaderService:
    def __init__(self) -> None:
        ensure_workspace_dirs()
        self._lock = threading.RLock()
        self._executor = ThreadPoolExecutor(max_workers=3, thread_name_prefix="ytdlp_worker")
        self._tasks: Dict[str, DownloadTaskState] = {}
        self._cancelled_ids: set[str] = set()

    def get_ytdlp_version(self) -> str:
        return getattr(yt_dlp.version, "__version__", "unknown")

    def list_tasks(self) -> List[DownloadTaskState]:
        with self._lock:
            return sorted(self._tasks.values(), key=lambda t: t.created_at, reverse=True)

    def remove_task(self, task_id: str) -> bool:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return False
            if task.status in ("queued", "downloading", "processing"):
                self._cancelled_ids.add(task_id)
            del self._tasks[task_id]
            return True

    def cancel_task(self, task_id: str) -> Optional[DownloadTaskState]:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return None
            self._cancelled_ids.add(task_id)
            if task.status == "queued":
                task.status = "cancelled"
                task.speed_text = "Cancelled"
                task.eta_text = "—"
                ws_manager.broadcast_from_thread(
                    {"type": "download_task", "task": task.model_dump()},
                    throttle_key=task_id,
                    force=True,
                )
            return task

    def search_media(self, query: str, max_results: int = 8) -> SearchMediaResponse:
        cleaned = query.strip()
        if not cleaned:
            return SearchMediaResponse(query="", results=[])

        limit = max(1, min(20, int(max_results)))
        ydl_opts: Dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "extract_flat": "in_playlist",
            "socket_timeout": 15,
        }

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(f"ytsearch{limit}:{cleaned}", download=False)
            entries = (info or {}).get("entries") or []
            results: List[SearchMediaItem] = []
            for e in entries:
                if not isinstance(e, dict):
                    continue
                vid_id = str(e.get("id") or "")
                raw_url = e.get("url") or e.get("webpage_url") or ""
                if vid_id and not str(raw_url).startswith("http"):
                    resolved_url = f"https://www.youtube.com/watch?v={vid_id}"
                else:
                    resolved_url = str(raw_url)
                if not resolved_url:
                    continue

                results.append(
                    SearchMediaItem(
                        id=vid_id or uuid.uuid4().hex[:8],
                        url=resolved_url,
                        title=str(e.get("title") or "Untitled Video"),
                        uploader=e.get("uploader") or e.get("channel") or e.get("creator"),
                        duration=float(e["duration"]) if e.get("duration") is not None else None,
                        thumbnail=_pick_thumbnail(e),
                        view_count=int(e["view_count"]) if e.get("view_count") is not None else None,
                    )
                )
            return SearchMediaResponse(query=cleaned, results=results)

    def extract_metadata(self, url: str) -> MediaMetadataResponse:
        cleaned_url = url.strip()

        # Fast flat probe first to detect multi-video playlists without hanging on 100 items
        flat_opts: Dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "extract_flat": "in_playlist",
            "playlistend": 50,
            "socket_timeout": 18,
        }
        with yt_dlp.YoutubeDL(flat_opts) as ydl_flat:
            flat_info = ydl_flat.extract_info(cleaned_url, download=False)
            if not flat_info:
                raise ValueError("Unable to extract metadata from the provided URL.")

            if flat_info.get("_type") == "playlist" and flat_info.get("entries"):
                raw_entries = [e for e in flat_info["entries"] if isinstance(e, dict)]
                if len(raw_entries) > 1 and "watch?v=" not in cleaned_url:
                    p_items: List[PlaylistItem] = []
                    for idx, entry in enumerate(raw_entries[:50]):
                        eid = str(entry.get("id") or f"item_{idx}")
                        eurl = entry.get("url") or entry.get("webpage_url") or ""
                        if eid and not str(eurl).startswith("http"):
                            eurl = f"https://www.youtube.com/watch?v={eid}"
                        if not eurl:
                            continue
                        p_items.append(
                            PlaylistItem(
                                id=eid,
                                url=str(eurl),
                                title=str(entry.get("title") or f"Item {idx + 1}"),
                                uploader=entry.get("uploader") or entry.get("channel"),
                                duration=(
                                    float(entry["duration"])
                                    if entry.get("duration") is not None
                                    else None
                                ),
                                thumbnail=_pick_thumbnail(entry),
                            )
                        )
                    if p_items:
                        return MediaMetadataResponse(
                            id=str(flat_info.get("id") or uuid.uuid4().hex[:8]),
                            url=cleaned_url,
                            webpage_url=str(flat_info.get("webpage_url") or cleaned_url),
                            title=str(flat_info.get("title") or f"Playlist ({len(p_items)} items)"),
                            uploader=flat_info.get("uploader") or flat_info.get("channel"),
                            extractor=str(
                                flat_info.get("extractor_key") or flat_info.get("extractor") or "Playlist"
                            ),
                            thumbnail=_pick_thumbnail(flat_info) or p_items[0].thumbnail,
                            is_playlist=True,
                            playlist_count=len(p_items),
                            playlist_items=p_items,
                            formats=[],
                        )

        # Single-item full stream & resolution inspection
        ydl_opts: Dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "skip_download": True,
            "extract_flat": False,
            "socket_timeout": 20,
        }

        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(cleaned_url, download=False)
            if not info:
                raise ValueError("Unable to extract metadata from the provided URL.")

            if "entries" in info and info["entries"]:
                entries = [e for e in info["entries"] if e]
                if not entries:
                    raise ValueError("No playable media items found at this URL.")
                info = entries[0]

            raw_formats = info.get("formats") or []

            best_audio_size = 0
            for f in raw_formats:
                if f.get("acodec") != "none" and f.get("vcodec") == "none":
                    sz = f.get("filesize") or f.get("filesize_approx") or 0
                    if sz > best_audio_size:
                        best_audio_size = int(sz)

            by_height: Dict[int, FormatOption] = {}
            for f in raw_formats:
                vcodec = f.get("vcodec")
                height = f.get("height")
                if not height or vcodec == "none":
                    continue
                height_int = int(height)
                if height_int < 144:
                    continue

                fps = f.get("fps")
                raw_size = f.get("filesize") or f.get("filesize_approx")
                approx_size: Optional[int] = None
                if raw_size:
                    approx_size = int(raw_size) + (best_audio_size if f.get("acodec") == "none" else 0)

                candidate = FormatOption(
                    format_id=str(f.get("format_id", height_int)),
                    resolution=height_int,
                    label=_resolution_tier_label(height_int),
                    ext="mp4",
                    fps=float(fps) if fps else None,
                    filesize_approx=approx_size,
                    vcodec=vcodec,
                )

                existing = by_height.get(height_int)
                if not existing:
                    by_height[height_int] = candidate
                else:
                    existing_score = (
                        existing.fps or 0.0,
                        1 if (existing.vcodec or "").startswith("avc") else 0,
                        existing.filesize_approx or 0,
                    )
                    candidate_score = (
                        candidate.fps or 0.0,
                        1 if (candidate.vcodec or "").startswith("avc") else 0,
                        candidate.filesize_approx or 0,
                    )
                    if candidate_score > existing_score:
                        by_height[height_int] = candidate

            sorted_formats = sorted(by_height.values(), key=lambda opt: opt.resolution, reverse=True)
            extractor_raw = info.get("extractor_key") or info.get("extractor") or "Web"

            return MediaMetadataResponse(
                id=str(info.get("id") or uuid.uuid4().hex[:8]),
                url=cleaned_url,
                webpage_url=str(info.get("webpage_url") or cleaned_url),
                title=str(info.get("title") or "Untitled Media"),
                uploader=info.get("uploader") or info.get("channel") or info.get("creator"),
                extractor=str(extractor_raw),
                duration=float(info["duration"]) if info.get("duration") is not None else None,
                thumbnail=_pick_thumbnail(info),
                view_count=int(info["view_count"]) if info.get("view_count") is not None else None,
                is_live=bool(info.get("is_live", False)),
                is_playlist=False,
                playlist_count=0,
                playlist_items=[],
                formats=sorted_formats,
            )

    def start_download(self, req: StartDownloadRequest) -> DownloadTaskState:
        target_dir = Path(req.output_dir).resolve() if req.output_dir else DOWNLOADS_DIR.resolve()
        target_dir.mkdir(parents=True, exist_ok=True)

        task_id = uuid.uuid4().hex[:12]
        if req.mode == "mp4":
            res_label = f"MP4 · {req.resolution}p" if req.resolution else "MP4 · Best Quality"
        elif req.mode == "mp3":
            res_label = "MP3 · 320 kbps"
        elif req.mode == "flac":
            res_label = "FLAC · Lossless"
        elif req.mode == "m4a":
            res_label = "M4A · AAC 256k"
        else:
            res_label = "WAV · 48kHz PCM"

        if req.clip_start_sec is not None or req.clip_end_sec is not None:
            s_lbl = f"{req.clip_start_sec or 0:.0f}s"
            e_lbl = f"{req.clip_end_sec:.0f}s" if req.clip_end_sec is not None else "end"
            res_label = f"{res_label} ({s_lbl}-{e_lbl})"

        task = DownloadTaskState(
            task_id=task_id,
            url=req.url.strip(),
            title=req.title_hint or req.url.strip(),
            thumbnail=req.thumbnail_hint,
            mode=req.mode,
            resolution_label=res_label,
            status="queued",
            progress=0.0,
            output_dir=str(target_dir),
            created_at=time.time(),
        )

        with self._lock:
            self._tasks[task_id] = task

        ws_manager.broadcast_from_thread(
            {"type": "download_task", "task": task.model_dump()},
            throttle_key=task_id,
            force=True,
        )

        self._executor.submit(self._run_download_worker, task_id, req, target_dir)
        return task

    def _emit_task(self, task: DownloadTaskState, *, force: bool = False) -> None:
        ws_manager.broadcast_from_thread(
            {"type": "download_task", "task": task.model_dump()},
            throttle_key=task.task_id,
            force=force,
        )

    def _run_download_worker(
        self,
        task_id: str,
        req: StartDownloadRequest,
        target_dir: Path,
    ) -> None:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return
            if task_id in self._cancelled_ids:
                task.status = "cancelled"
                self._emit_task(task, force=True)
                return
            task.status = "downloading"
            task.speed_text = "Connecting..."
            self._emit_task(task, force=True)

        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        postprocessed_paths: List[str] = []
        downloaded_candidates: List[str] = []

        def progress_hook(d: Dict[str, Any]) -> None:
            if task_id in self._cancelled_ids:
                raise DownloadCancelledError("Cancelled by user.")

            info_dict = d.get("info_dict") or {}
            if info_dict.get("title") and (task.title == task.url or not task.title):
                task.title = str(info_dict["title"])
            if info_dict.get("thumbnail") and not task.thumbnail:
                task.thumbnail = str(info_dict["thumbnail"])

            status = d.get("status")
            if status == "downloading":
                task.status = "downloading"
                dl_bytes = int(d.get("downloaded_bytes") or 0)
                total_bytes = d.get("total_bytes") or d.get("total_bytes_estimate")
                task.downloaded_bytes = dl_bytes
                task.total_bytes = int(total_bytes) if total_bytes else None

                if total_bytes and total_bytes > 0:
                    pct = min(98.5, max(0.0, (dl_bytes / float(total_bytes)) * 100.0))
                    task.progress = round(pct, 1)
                elif d.get("fragment_count") and d.get("fragment_index") is not None:
                    frag_pct = (float(d["fragment_index"]) / float(d["fragment_count"])) * 100.0
                    task.progress = round(min(98.5, max(task.progress, frag_pct)), 1)

                speed = d.get("speed")
                eta = d.get("eta")
                task.speed_bps = float(speed) if speed else None
                task.speed_text = _format_bytes_speed(task.speed_bps)
                task.eta_seconds = int(eta) if eta is not None else None
                task.eta_text = _format_eta(eta)
                self._emit_task(task, force=False)

            elif status == "finished":
                if d.get("filename"):
                    downloaded_candidates.append(str(d["filename"]))
                task.status = "processing"
                task.progress = 99.0
                task.speed_text = "Finalizing media..."
                task.eta_text = "00:01"
                self._emit_task(task, force=True)

        def postprocessor_hook(d: Dict[str, Any]) -> None:
            if task_id in self._cancelled_ids:
                raise DownloadCancelledError("Cancelled by user.")
            if d.get("status") == "finished":
                fp = (d.get("info_dict") or {}).get("filepath")
                if fp:
                    postprocessed_paths.append(str(fp))

        if req.mode == "mp4":
            variant_tag = f"-{req.resolution}p" if req.resolution else ""
        else:
            variant_tag = f"-{req.mode}"

        if req.clip_start_sec is not None or req.clip_end_sec is not None:
            variant_tag += f"-cut{int(req.clip_start_sec or 0)}_{int(req.clip_end_sec or 0)}"

        task_temp_dir = (TEMP_DIR / f"dl_{task_id}").resolve()
        task_temp_dir.mkdir(parents=True, exist_ok=True)

        outtmpl = f"%(title).115B [%(id)s{variant_tag}].%(ext)s"
        ydl_opts: Dict[str, Any] = {
            "paths": {
                "home": str(target_dir),
                "temp": str(task_temp_dir),
            },
            "outtmpl": outtmpl,
            "noplaylist": True,
            "windowsfilenames": True,
            "quiet": True,
            "no_warnings": True,
            "noprogress": True,
            "overwrites": True,
            "concurrent_fragment_downloads": 4,
            "progress_hooks": [progress_hook],
            "postprocessor_hooks": [postprocessor_hook],
        }

        if ffmpeg_path:
            ydl_opts["ffmpeg_location"] = str(Path(ffmpeg_path).parent)

        has_range = req.clip_start_sec is not None or req.clip_end_sec is not None
        start_s = float(req.clip_start_sec or 0.0)
        end_s = float(req.clip_end_sec) if req.clip_end_sec is not None else None

        if has_range:
            range_end_val = end_s if end_s is not None else float("inf")
            if range_end_val > start_s:
                ydl_opts["download_ranges"] = yt_dlp.utils.download_range_func(
                    None, [(start_s, range_end_val)]
                )
                ydl_opts["force_keyframes_at_cuts"] = True

        if req.mode == "mp4":
            if req.resolution:
                h = int(req.resolution)
                ydl_opts["format"] = (
                    f"bestvideo[height<={h}][ext=mp4]+bestaudio[ext=m4a]/"
                    f"bestvideo[height<={h}]+bestaudio/"
                    f"best[height<={h}][ext=mp4]/best[height<={h}]/best"
                )
            else:
                ydl_opts["format"] = (
                    "bestvideo[ext=mp4]+bestaudio[ext=m4a]/"
                    "bestvideo+bestaudio/"
                    "best[ext=mp4]/best"
                )
            ydl_opts["merge_output_format"] = "mp4"
        elif req.mode == "mp3":
            ydl_opts["format"] = "bestaudio/best"
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "mp3",
                    "preferredquality": "320",
                }
            ]
        elif req.mode == "flac":
            ydl_opts["format"] = "bestaudio/best"
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "flac",
                }
            ]
        elif req.mode == "m4a":
            ydl_opts["format"] = "bestaudio[ext=m4a]/bestaudio/best"
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "m4a",
                    "preferredquality": "256",
                }
            ]
        elif req.mode == "wav":
            ydl_opts["format"] = "bestaudio/best"
            ydl_opts["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": "wav",
                }
            ]

        try:
            needs_local_trim = False
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(task.url, download=True)
            except Exception as first_exc:
                if has_range and "download_ranges" in ydl_opts and task_id not in self._cancelled_ids:
                    logger.info(
                        "Remote server rejected HTTP range seek (%s); falling back to local FFmpeg trim",
                        first_exc,
                    )
                    ydl_fallback_opts = dict(ydl_opts)
                    ydl_fallback_opts.pop("download_ranges", None)
                    ydl_fallback_opts.pop("force_keyframes_at_cuts", None)
                    postprocessed_paths.clear()
                    downloaded_candidates.clear()
                    needs_local_trim = True
                    with yt_dlp.YoutubeDL(ydl_fallback_opts) as ydl:
                        info = ydl.extract_info(task.url, download=True)
                else:
                    raise

            with yt_dlp.YoutubeDL(ydl_opts) as ydl_helper:
                if not info:
                    raise RuntimeError("yt-dlp finished without returning media metadata.")
                if "entries" in info and info["entries"]:
                    info = next((e for e in info["entries"] if e), info)

                if info.get("title"):
                    task.title = str(info["title"])
                if info.get("thumbnail") and not task.thumbnail:
                    task.thumbnail = str(info["thumbnail"])

                final_path = self._resolve_final_path(
                    ydl=ydl_helper,
                    info=info,
                    target_dir=target_dir,
                    expected_ext=req.mode,
                    postprocessed_paths=postprocessed_paths,
                    downloaded_candidates=downloaded_candidates,
                )

                if not final_path or not final_path.is_file():
                    raise FileNotFoundError(
                        "Download completed, but output file could not be located on disk."
                    )

                if needs_local_trim and ffmpeg_path:
                    trimmed_tmp = task_temp_dir / f"trimmed_{final_path.name}"
                    trim_cmd = [
                        ffmpeg_path,
                        "-y",
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-ss",
                        f"{start_s:.3f}",
                    ]
                    if end_s is not None and end_s > start_s:
                        trim_cmd.extend(["-to", f"{end_s:.3f}"])
                    trim_cmd.extend(["-i", str(final_path)])
                    if req.mode == "mp4":
                        trim_cmd.extend(
                            ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac"]
                        )
                    elif req.mode == "mp3":
                        trim_cmd.extend(["-c:a", "libmp3lame", "-b:a", "320k"])
                    elif req.mode == "flac":
                        trim_cmd.extend(["-c:a", "flac"])
                    elif req.mode == "m4a":
                        trim_cmd.extend(["-c:a", "aac", "-b:a", "256k"])
                    else:
                        trim_cmd.extend(["-c:a", "pcm_s16le"])
                    trim_cmd.append(str(trimmed_tmp))
                    subprocess.run(
                        trim_cmd,
                        check=True,
                        capture_output=True,
                        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                    )
                    shutil.move(str(trimmed_tmp), str(final_path))

                file_size = final_path.stat().st_size
                task.output_path = str(final_path)
                task.downloaded_bytes = file_size
                task.total_bytes = file_size
                task.progress = 100.0
                task.status = "completed"
                task.speed_bps = None
                task.speed_text = "Completed"
                task.eta_seconds = 0
                task.eta_text = "00:00"

                if req.import_to_bin:
                    try:
                        asset = media_bin_service.register_file(
                            final_path,
                            name=final_path.name,
                            thumbnail=task.thumbnail,
                            source_url=task.url,
                            copy_to_workspace=False,
                        )
                        task.imported_asset_id = asset.id
                        ws_manager.broadcast_from_thread(
                            {"type": "media_bin_updated", "asset": asset.model_dump()},
                            force=True,
                        )
                    except Exception as import_exc:
                        logger.warning("Auto-import to Media Bin failed: %s", import_exc)

                self._emit_task(task, force=True)

        except DownloadCancelledError:
            task.status = "cancelled"
            task.speed_bps = None
            task.speed_text = "Cancelled"
            task.eta_text = "—"
            self._cleanup_partial_files(downloaded_candidates)
            self._emit_task(task, force=True)

        except Exception as exc:
            if task_id in self._cancelled_ids:
                task.status = "cancelled"
                task.speed_text = "Cancelled"
                task.eta_text = "—"
            else:
                logger.exception("Download task %s failed", task_id)
                task.status = "error"
                clean_msg = str(exc).replace("\x1b[0;31mERROR:\x1b[0m", "").strip()
                task.error = clean_msg[:400]
                task.speed_text = "Failed"
                task.eta_text = "—"
            self._emit_task(task, force=True)
        finally:
            shutil.rmtree(task_temp_dir, ignore_errors=True)

    def _resolve_final_path(
        self,
        *,
        ydl: yt_dlp.YoutubeDL,
        info: Dict[str, Any],
        target_dir: Path,
        expected_ext: str,
        postprocessed_paths: List[str],
        downloaded_candidates: List[str],
    ) -> Optional[Path]:
        candidates: List[Path] = []

        for p in reversed(postprocessed_paths):
            cand = Path(p)
            candidates.append(target_dir / cand.name)
            candidates.append(cand)

        req_downloads = info.get("requested_downloads") or []
        for item in req_downloads:
            if item.get("filepath"):
                cand = Path(item["filepath"])
                candidates.append(target_dir / cand.name)
                candidates.append(cand)

        if info.get("filepath"):
            cand = Path(info["filepath"])
            candidates.append(target_dir / cand.name)
            candidates.append(cand)

        try:
            prepared = Path(ydl.prepare_filename(info))
            candidates.append(target_dir / prepared.with_suffix(f".{expected_ext}").name)
            candidates.append(target_dir / prepared.name)
            candidates.append(prepared.with_suffix(f".{expected_ext}"))
            candidates.append(prepared)
        except Exception:
            pass

        for p in reversed(downloaded_candidates):
            cand = Path(p)
            candidates.append((target_dir / cand.name).with_suffix(f".{expected_ext}"))
            candidates.append(target_dir / cand.name)
            candidates.append(cand.with_suffix(f".{expected_ext}"))
            candidates.append(cand)

        for cand in candidates:
            if cand.is_file():
                return cand.resolve()

        return None

    def _cleanup_partial_files(self, candidates: List[str]) -> None:
        for raw in candidates:
            for suffix in ("", ".part", ".ytdl"):
                p = Path(f"{raw}{suffix}")
                if p.is_file():
                    try:
                        p.unlink()
                    except Exception:
                        pass


downloader_service = DownloaderService()
