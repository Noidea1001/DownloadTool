"""OmniCut core configuration, workspace paths, and FFmpeg discovery."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Optional, Tuple

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND_DIR.parent
LOCAL_BIN_DIR = BACKEND_DIR / "bin"

WORKSPACE_DIR = Path(os.environ.get("OMNICUT_WORKSPACE", str(REPO_ROOT / "workspace"))).resolve()
DOWNLOADS_DIR = WORKSPACE_DIR / "downloads"
MEDIA_BIN_DIR = WORKSPACE_DIR / "media_bin"
PROJECTS_DIR = WORKSPACE_DIR / "projects"
EXPORTS_DIR = WORKSPACE_DIR / "exports"
TEMP_DIR = WORKSPACE_DIR / "temp"


def ensure_workspace_dirs() -> None:
    """Ensure all local workspace folders exist on disk."""
    for folder in (
        WORKSPACE_DIR,
        DOWNLOADS_DIR,
        MEDIA_BIN_DIR,
        PROJECTS_DIR,
        EXPORTS_DIR,
        TEMP_DIR,
        LOCAL_BIN_DIR,
    ):
        folder.mkdir(parents=True, exist_ok=True)


def resolve_ffmpeg_binaries() -> Tuple[Optional[str], Optional[str]]:
    """Locate ffmpeg and ffprobe from local bin, system PATH, or static-ffmpeg."""
    local_ffmpeg = LOCAL_BIN_DIR / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
    local_ffprobe = LOCAL_BIN_DIR / ("ffprobe.exe" if os.name == "nt" else "ffprobe")

    ffmpeg_path: Optional[str] = str(local_ffmpeg) if local_ffmpeg.is_file() else shutil.which("ffmpeg")
    ffprobe_path: Optional[str] = str(local_ffprobe) if local_ffprobe.is_file() else shutil.which("ffprobe")

    if not ffmpeg_path or not ffprobe_path:
        try:
            import static_ffmpeg  # type: ignore

            static_ffmpeg.add_paths()
            ffmpeg_path = ffmpeg_path or shutil.which("ffmpeg")
            ffprobe_path = ffprobe_path or shutil.which("ffprobe")
        except Exception:
            pass

    if ffmpeg_path:
        bin_folder = str(Path(ffmpeg_path).resolve().parent)
        curr_path = os.environ.get("PATH", "")
        if bin_folder.lower() not in curr_path.lower().split(os.pathsep):
            os.environ["PATH"] = f"{bin_folder}{os.pathsep}{curr_path}"

    return ffmpeg_path, ffprobe_path


def get_ffmpeg_version(ffmpeg_path: Optional[str]) -> Optional[str]:
    if not ffmpeg_path:
        return None
    try:
        proc = subprocess.run(
            [ffmpeg_path, "-version"],
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout.splitlines()[0].strip()
    except Exception:
        pass
    return None


def detect_nvenc_support(ffmpeg_path: Optional[str]) -> bool:
    """Test whether NVIDIA NVENC hardware encoding actually works on this machine."""
    if not ffmpeg_path:
        return False
    try:
        # Run a tiny 1-frame synthetic null encode with h264_nvenc to verify GPU + driver availability
        proc = subprocess.run(
            [
                ffmpeg_path,
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:d=0.04",
                "-frames:v",
                "1",
                "-c:v",
                "h264_nvenc",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            text=True,
            timeout=6,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        return proc.returncode == 0
    except Exception:
        return False
