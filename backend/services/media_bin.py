"""Local Media Bin & Workspace Asset Registry with FFprobe inspection."""

from __future__ import annotations

import json
import logging
import os
import shutil
import subprocess
import threading
import time
import uuid
from fractions import Fraction
from pathlib import Path
from typing import Dict, List, Literal, Optional

from core.config import MEDIA_BIN_DIR, TEMP_DIR, ensure_workspace_dirs, resolve_ffmpeg_binaries
from models.schemas import MediaAsset

logger = logging.getLogger("omnicut.media_bin")

VIDEO_EXTS = {".mp4", ".mkv", ".mov", ".webm", ".avi", ".m4v", ".ts"}
AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus"}
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


class MediaBinService:
    def __init__(self) -> None:
        ensure_workspace_dirs()
        self._lock = threading.RLock()
        self._catalog_path = MEDIA_BIN_DIR / "catalog.json"
        self._thumbs_dir = MEDIA_BIN_DIR / "thumbs"
        self._peaks_dir = MEDIA_BIN_DIR / "peaks"
        self._thumbs_dir.mkdir(parents=True, exist_ok=True)
        self._peaks_dir.mkdir(parents=True, exist_ok=True)
        self._assets: Dict[str, MediaAsset] = {}
        self._load_catalog()

    def _load_catalog(self) -> None:
        with self._lock:
            if not self._catalog_path.is_file():
                return
            try:
                raw = json.loads(self._catalog_path.read_text(encoding="utf-8"))
                for item in raw:
                    asset = MediaAsset(**item)
                    if Path(asset.file_path).is_file():
                        self._assets[asset.id] = asset
            except Exception as exc:
                logger.warning("Failed to load Media Bin catalog: %s", exc)

    def _save_catalog(self) -> None:
        with self._lock:
            data = [
                asset.model_dump()
                for asset in sorted(self._assets.values(), key=lambda a: a.created_at, reverse=True)
            ]
            tmp_file = TEMP_DIR / f"catalog_{uuid.uuid4().hex[:8]}.json"
            tmp_file.write_text(json.dumps(data, indent=2), encoding="utf-8")
            tmp_file.replace(self._catalog_path)

    def list_assets(self) -> List[MediaAsset]:
        with self._lock:
            # Prune files deleted externally on disk
            valid: List[MediaAsset] = []
            removed = False
            for asset_id, asset in list(self._assets.items()):
                if Path(asset.file_path).is_file():
                    valid.append(asset)
                else:
                    del self._assets[asset_id]
                    removed = True
            if removed:
                self._save_catalog()
            return sorted(valid, key=lambda a: a.created_at, reverse=True)

    def get_asset(self, asset_id: str) -> Optional[MediaAsset]:
        with self._lock:
            asset = self._assets.get(asset_id)
            if asset and Path(asset.file_path).is_file():
                return asset
            return None

    def get_thumb_path(self, asset_id: str) -> Optional[Path]:
        candidate = self._thumbs_dir / f"{asset_id}.jpg"
        return candidate if candidate.is_file() else None

    def get_waveform_peaks(self, asset_id: str, bins: int = 240) -> List[float]:
        """Compute or load cached normalized audio waveform peaks [0.0..1.0] for timeline rendering."""
        bins = max(32, min(1000, bins))
        cache_file = self._peaks_dir / f"{asset_id}_{bins}.json"
        if cache_file.is_file():
            try:
                return json.loads(cache_file.read_text(encoding="utf-8"))
            except Exception:
                pass

        asset = self.get_asset(asset_id)
        if not asset or not asset.has_audio or asset.media_type == "image":
            return [0.0] * bins

        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            return [0.0] * bins

        try:
            import numpy as np  # type: ignore

            proc = subprocess.run(
                [
                    ffmpeg_path,
                    "-v",
                    "quiet",
                    "-i",
                    asset.file_path,
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "2000",
                    "-f",
                    "s16le",
                    "-",
                ],
                capture_output=True,
                timeout=20,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            if proc.returncode != 0 or not proc.stdout:
                return [0.0] * bins

            samples = np.abs(np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32))
            if samples.size == 0:
                return [0.0] * bins

            # Pad or split into `bins` buckets and normalize peak envelope
            chunks = np.array_split(samples, bins)
            raw_peaks = np.array([float(c.max()) if c.size > 0 else 0.0 for c in chunks], dtype=np.float32)
            max_val = float(raw_peaks.max())
            if max_val > 1e-3:
                norm = np.clip(raw_peaks / max_val, 0.03, 1.0)
            else:
                norm = np.zeros(bins, dtype=np.float32)

            result = [round(float(x), 3) for x in norm]
            cache_file.write_text(json.dumps(result), encoding="utf-8")
            return result
        except Exception as exc:
            logger.debug("Waveform peak extraction failed for %s: %s", asset_id, exc)
            return [0.0] * bins

    def remove_asset(self, asset_id: str) -> bool:
        with self._lock:
            if asset_id not in self._assets:
                return False
            del self._assets[asset_id]
            thumb = self._thumbs_dir / f"{asset_id}.jpg"
            if thumb.is_file():
                try:
                    thumb.unlink()
                except Exception:
                    pass
            self._save_catalog()
            return True

    def _detect_media_type(self, path: Path) -> Literal["video", "audio", "image"]:
        ext = path.suffix.lower()
        if ext in AUDIO_EXTS:
            return "audio"
        if ext in IMAGE_EXTS:
            return "image"
        return "video"

    def _probe_media(self, path: Path) -> dict:
        _, ffprobe_path = resolve_ffmpeg_binaries()
        info = {
            "duration": 0.0,
            "width": None,
            "height": None,
            "fps": None,
            "has_audio": False,
            "has_video": False,
        }
        if not ffprobe_path:
            return info

        try:
            proc = subprocess.run(
                [
                    ffprobe_path,
                    "-v",
                    "quiet",
                    "-print_format",
                    "json",
                    "-show_format",
                    "-show_streams",
                    str(path),
                ],
                capture_output=True,
                text=True,
                timeout=12,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            if proc.returncode != 0 or not proc.stdout:
                return info

            payload = json.loads(proc.stdout)
            fmt = payload.get("format", {})
            if fmt.get("duration"):
                info["duration"] = round(float(fmt["duration"]), 3)

            for stream in payload.get("streams", []):
                codec_type = stream.get("codec_type")
                if codec_type == "video" and not info["has_video"]:
                    # Ignore attached album art covers on mp3 files when detecting video
                    disposition = stream.get("disposition") or {}
                    if disposition.get("attached_pic") == 1 and path.suffix.lower() in AUDIO_EXTS:
                        continue
                    info["has_video"] = True
                    info["width"] = stream.get("width")
                    info["height"] = stream.get("height")
                    fps_raw = stream.get("avg_frame_rate") or stream.get("r_frame_rate")
                    if fps_raw and fps_raw != "0/0":
                        try:
                            info["fps"] = round(float(Fraction(fps_raw)), 2)
                        except Exception:
                            pass
                    if not info["duration"] and stream.get("duration"):
                        info["duration"] = round(float(stream["duration"]), 3)
                elif codec_type == "audio":
                    info["has_audio"] = True
                    if not info["duration"] and stream.get("duration"):
                        info["duration"] = round(float(stream["duration"]), 3)
        except Exception as exc:
            logger.debug("ffprobe failed for %s: %s", path, exc)

        return info

    def _generate_local_thumbnail(self, asset_id: str, video_path: Path, duration: float) -> Optional[str]:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            return None
        thumb_file = self._thumbs_dir / f"{asset_id}.jpg"
        seek_sec = min(1.0, max(0.0, duration * 0.15)) if duration > 0 else 0.0
        try:
            proc = subprocess.run(
                [
                    ffmpeg_path,
                    "-y",
                    "-ss",
                    f"{seek_sec:.2f}",
                    "-i",
                    str(video_path),
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=480:-1",
                    "-q:v",
                    "4",
                    str(thumb_file),
                ],
                capture_output=True,
                timeout=10,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            if proc.returncode == 0 and thumb_file.is_file():
                return f"/api/media/thumb/{asset_id}"
        except Exception as exc:
            logger.debug("Thumbnail generation failed for %s: %s", video_path, exc)
        return None

    def register_file(
        self,
        file_path: str | Path,
        *,
        name: Optional[str] = None,
        thumbnail: Optional[str] = None,
        source_url: Optional[str] = None,
        copy_to_workspace: bool = False,
    ) -> MediaAsset:
        src = Path(file_path).resolve()
        if not src.is_file():
            raise FileNotFoundError(f"Media file not found: {src}")

        if copy_to_workspace and src.parent != MEDIA_BIN_DIR.resolve():
            dest = MEDIA_BIN_DIR / src.name
            if dest.exists():
                dest = MEDIA_BIN_DIR / f"{src.stem}_{uuid.uuid4().hex[:6]}{src.suffix}"
            shutil.copy2(src, dest)
            src = dest.resolve()

        with self._lock:
            # Reuse existing entry if exact path is already registered
            for existing in self._assets.values():
                if Path(existing.file_path).resolve() == src:
                    existing.size_bytes = src.stat().st_size
                    existing.created_at = time.time()
                    if thumbnail:
                        existing.thumbnail = thumbnail
                    self._save_catalog()
                    return existing

            asset_id = uuid.uuid4().hex[:12]

        probe = self._probe_media(src)
        media_type = self._detect_media_type(src)
        if media_type == "video" and not probe["has_video"] and probe["has_audio"]:
            media_type = "audio"

        resolved_thumb = thumbnail
        if not resolved_thumb and media_type == "video":
            resolved_thumb = self._generate_local_thumbnail(asset_id, src, probe["duration"])
        elif not resolved_thumb and media_type == "image":
            resolved_thumb = f"/api/media/stream/{asset_id}"

        asset = MediaAsset(
            id=asset_id,
            name=name or src.name,
            file_path=str(src),
            stream_url=f"/api/media/stream/{asset_id}",
            media_type=media_type,
            duration=probe["duration"],
            width=probe["width"],
            height=probe["height"],
            fps=probe["fps"],
            has_audio=probe["has_audio"] if media_type != "image" else False,
            size_bytes=src.stat().st_size,
            thumbnail=resolved_thumb,
            source_url=source_url,
            created_at=time.time(),
        )

        with self._lock:
            self._assets[asset.id] = asset
            self._save_catalog()

        return asset


media_bin_service = MediaBinService()
