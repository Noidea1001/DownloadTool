"""8-in-1 Local Media Toolkit Engine powered by FFmpeg + NVENC + WebSocket progress."""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from core.config import (
    EXPORTS_DIR,
    TEMP_DIR,
    detect_nvenc_support,
    ensure_workspace_dirs,
    resolve_ffmpeg_binaries,
)
from core.ws_manager import ws_manager
from models.schemas import (
    SubtitleStyle,
    TitleOverlay,
    ToolkitJobRequest,
    ToolkitTaskState,
    ToolkitToolId,
)
from services.editor import escape_ffmpeg_filter_path
from services.media_bin import media_bin_service
from services.transcriber import generate_ass_subtitle_file

logger = logging.getLogger("omnicut.toolkit")

TOOL_LABELS: Dict[ToolkitToolId, str] = {
    "convert": "Format Converter",
    "compress": "Smart Compressor",
    "extract_audio": "Audio Mastering",
    "gif_maker": "GIF & WebP Loop",
    "quick_trim": "Lossless Cutter",
    "speed_reverse": "Speed & Boomerang",
    "contact_sheet": "Contact Sheet Grid",
    "clean_media": "Metadata & Audio Scrubber",
    "merge_clips": "Multi-Clip Merger",
    "watermark": "Brand Watermark",
}


def _build_atempo_filter_list(speed: float) -> List[str]:
    if abs(speed - 1.0) < 0.001:
        return []
    parts: List[str] = []
    rem = speed
    while rem > 2.0:
        parts.append("atempo=2.0")
        rem /= 2.0
    while rem < 0.5:
        parts.append("atempo=0.5")
        rem /= 0.5
    parts.append(f"atempo={rem:.4f}")
    return parts


def _probe_file_info(ffprobe_path: Optional[str], file_path: Path) -> Tuple[float, bool, bool]:
    """Return (duration_sec, has_video, has_audio) for an arbitrary media file."""
    if not ffprobe_path:
        return 10.0, True, True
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
                str(file_path),
            ],
            capture_output=True,
            text=True,
            timeout=15,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        data = json.loads(proc.stdout or "{}")
        fmt = data.get("format") or {}
        dur = float(fmt.get("duration") or 0.0)
        streams = data.get("streams") or []
        has_v = any(s.get("codec_type") == "video" for s in streams)
        has_a = any(s.get("codec_type") == "audio" for s in streams)
        if dur <= 0:
            for s in streams:
                if s.get("duration"):
                    dur = max(dur, float(s["duration"]))
        return max(0.1, dur), has_v, has_a
    except Exception:
        return 10.0, True, True


class ToolkitService:
    def __init__(self) -> None:
        ensure_workspace_dirs()
        self._lock = threading.RLock()
        self._executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="toolkit_worker")
        self._tasks: Dict[str, ToolkitTaskState] = {}
        self._active_procs: Dict[str, subprocess.Popen] = {}
        self._cancelled_ids: set[str] = set()
        self._nvenc_checked = False
        self._nvenc_supported = False

    def _has_nvenc(self, ffmpeg_path: str) -> bool:
        if not self._nvenc_checked:
            self._nvenc_supported = detect_nvenc_support(ffmpeg_path)
            self._nvenc_checked = True
        return self._nvenc_supported

    def list_tasks(self) -> List[ToolkitTaskState]:
        with self._lock:
            return sorted(self._tasks.values(), key=lambda t: t.created_at, reverse=True)

    def remove_task(self, task_id: str) -> bool:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return False
            if task.status in ("queued", "processing"):
                self._cancelled_ids.add(task_id)
                proc = self._active_procs.get(task_id)
                if proc and proc.poll() is None:
                    try:
                        proc.terminate()
                    except Exception:
                        pass
            del self._tasks[task_id]
            return True

    def cancel_task(self, task_id: str) -> Optional[ToolkitTaskState]:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return None
            self._cancelled_ids.add(task_id)
            proc = self._active_procs.get(task_id)
            if proc and proc.poll() is None:
                try:
                    proc.terminate()
                except Exception:
                    pass
            if task.status == "queued":
                task.status = "cancelled"
                task.stage_text = "Cancelled"
                self._emit(task, force=True)
            return task

    def _emit(self, task: ToolkitTaskState, *, force: bool = False) -> None:
        ws_manager.broadcast_from_thread(
            {"type": "toolkit_task", "task": task.model_dump()},
            throttle_key=f"tk_{task.task_id}",
            force=force,
        )

    def _resolve_input_file(self, req: ToolkitJobRequest) -> Tuple[Path, str]:
        if req.tool == "merge_clips":
            if len(req.merge_asset_ids) < 2:
                raise ValueError("Select at least 2 Media Bin items to merge.")
            first_asset = media_bin_service.get_asset(req.merge_asset_ids[0])
            if not first_asset or not Path(first_asset.file_path).is_file():
                raise FileNotFoundError("First merge clip could not be found on disk.")
            return (
                Path(first_asset.file_path).resolve(),
                f"{len(req.merge_asset_ids)} Clips Merged",
            )
        if req.asset_id:
            asset = media_bin_service.get_asset(req.asset_id)
            if not asset or not Path(asset.file_path).is_file():
                raise FileNotFoundError("Selected Media Bin asset could not be found on disk.")
            return Path(asset.file_path).resolve(), asset.name
        if req.file_path:
            p = Path(req.file_path).resolve()
            if not p.is_file():
                raise FileNotFoundError(f"File not found: {p}")
            return p, p.name
        raise ValueError("Please select a Media Bin item or local file first.")

    def start_job(self, req: ToolkitJobRequest) -> ToolkitTaskState:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg binary is not available.")

        src_path, src_name = self._resolve_input_file(req)
        if req.tool == "merge_clips":
            orig_bytes = 0
            for aid in req.merge_asset_ids:
                a = media_bin_service.get_asset(aid)
                if a and Path(a.file_path).is_file():
                    orig_bytes += Path(a.file_path).stat().st_size
        else:
            orig_bytes = src_path.stat().st_size

        task_id = uuid.uuid4().hex[:12]
        task = ToolkitTaskState(
            task_id=task_id,
            tool=req.tool,
            tool_label=TOOL_LABELS.get(req.tool, req.tool),
            source_name=src_name,
            status="queued",
            progress=0.0,
            stage_text="Queued",
            original_size_bytes=orig_bytes,
            created_at=time.time(),
        )

        with self._lock:
            self._tasks[task_id] = task

        self._emit(task, force=True)
        self._executor.submit(self._run_worker, task_id, req, src_path)
        return task

    def _execute_ffmpeg_with_progress(
        self,
        task: ToolkitTaskState,
        cmd: List[str],
        expected_dur: float,
    ) -> Tuple[int, str]:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        with self._lock:
            self._active_procs[task.task_id] = proc

        try:
            if proc.stdout:
                for raw in proc.stdout:
                    if task.task_id in self._cancelled_ids:
                        proc.terminate()
                        break
                    line = raw.strip()
                    if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                        val = line.split("=", 1)[1].strip()
                        if val.lstrip("-").isdigit() and expected_dur > 0:
                            cur_sec = max(0.0, int(val) / 1_000_000.0)
                            pct = min(99.0, (cur_sec / expected_dur) * 100.0)
                            task.progress = round(max(task.progress, pct), 1)
                            self._emit(task, force=False)
                    elif line == "progress=end":
                        task.progress = 99.5
                        self._emit(task, force=True)
            stderr_txt = proc.stderr.read() if proc.stderr else ""
            ret = proc.wait()
            return ret, stderr_txt
        finally:
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()
            with self._lock:
                self._active_procs.pop(task.task_id, None)

    def _build_tool_command(
        self,
        *,
        ffmpeg_path: str,
        use_nvenc: bool,
        req: ToolkitJobRequest,
        src_path: Path,
        out_dir: Path,
        duration: float,
        has_video: bool,
        has_audio: bool,
    ) -> Tuple[List[str], Path, float, str]:
        """Return (cmd, output_path, expected_out_duration, stage_text)."""
        safe_stem = re.sub(r'[<>:"/\\|?*]', "_", src_path.stem)[:64].strip() or "Media"
        stamp = time.strftime("%Y%m%d_%H%M%S")
        uid = uuid.uuid4().hex[:4]

        base_cmd = [
            ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-progress",
            "pipe:1",
            "-nostats",
        ]

        # 1. Universal Format Converter
        if req.tool == "convert":
            fmt = req.target_format
            ext_map = {
                "mp4_h264": "mp4",
                "mp4_hevc": "mp4",
                "mkv": "mkv",
                "mov": "mov",
                "webm_vp9": "webm",
                "mp3": "mp3",
                "wav": "wav",
                "flac": "flac",
                "m4a": "m4a",
            }
            ext = ext_map[fmt]
            out_file = out_dir / f"{safe_stem}_converted_{stamp}_{uid}.{ext}"
            cmd = [*base_cmd, "-i", str(src_path)]

            if fmt in ("mp3", "wav", "flac", "m4a"):
                if not has_audio:
                    raise ValueError("Source file does not contain an audio track.")
                cmd.append("-vn")
                if fmt == "mp3":
                    cmd.extend(["-c:a", "libmp3lame", "-b:a", "320k"])
                elif fmt == "wav":
                    cmd.extend(["-c:a", "pcm_s16le", "-ar", "48000"])
                elif fmt == "flac":
                    cmd.extend(["-c:a", "flac"])
                else:
                    cmd.extend(["-c:a", "aac", "-b:a", "256k"])
                cmd.append(str(out_file))
                return cmd, out_file, duration, f"Transcoding to {fmt.upper()}..."

            if not has_video:
                raise ValueError("Source file has no video stream for video container conversion.")

            if req.scale_height and req.scale_height >= 240:
                cmd.extend(["-vf", f"scale=-2:'min({int(req.scale_height)},ih)'"])

            if fmt == "webm_vp9":
                cmd.extend(["-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-pix_fmt", "yuv420p"])
                if has_audio:
                    cmd.extend(["-c:a", "libopus", "-b:a", "160k"])
            elif fmt == "mp4_hevc":
                if use_nvenc:
                    cmd.extend(["-c:v", "hevc_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "23", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"])
                else:
                    cmd.extend(["-c:v", "libx265", "-preset", "fast", "-crf", "23", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"])
                if has_audio:
                    cmd.extend(["-c:a", "aac", "-b:a", "192k"])
                cmd.extend(["-movflags", "+faststart"])
            else:
                if use_nvenc:
                    cmd.extend(["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "21", "-pix_fmt", "yuv420p"])
                else:
                    cmd.extend(["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"])
                if has_audio:
                    cmd.extend(["-c:a", "aac", "-b:a", "192k"])
                if ext in ("mp4", "mov"):
                    cmd.extend(["-movflags", "+faststart"])

            cmd.append(str(out_file))
            return cmd, out_file, duration, f"Converting to {ext.upper()}..."

        # 2. Smart Video Compressor (Target Size MB or Quality CRF)
        if req.tool == "compress":
            if not has_video:
                raise ValueError("Video Compressor requires a video file.")
            out_file = out_dir / f"{safe_stem}_compressed_{stamp}_{uid}.mp4"
            cmd = [*base_cmd, "-i", str(src_path)]

            if req.scale_height and req.scale_height >= 240:
                cmd.extend(["-vf", f"scale=-2:'min({int(req.scale_height)},ih)'"])

            if req.compress_mode == "target_mb":
                # Calculate exact video & audio bitrate budget with 5% container muxing headroom
                target_bits = req.target_size_mb * 8.0 * 1024.0 * 1024.0 * 0.94
                total_kbps = max(180.0, (target_bits / max(1.0, duration)) / 1000.0)
                audio_kbps = 96.0 if total_kbps < 550 else 128.0
                if not has_audio:
                    audio_kbps = 0.0
                video_kbps = int(max(120.0, total_kbps - audio_kbps))
                maxrate_kbps = int(video_kbps * 1.35)
                bufsize_kbps = int(video_kbps * 2.0)

                if use_nvenc:
                    cmd.extend(
                        [
                            "-c:v",
                            "h264_nvenc",
                            "-preset",
                            "p4",
                            "-rc",
                            "vbr",
                            "-b:v",
                            f"{video_kbps}k",
                            "-maxrate",
                            f"{maxrate_kbps}k",
                            "-bufsize",
                            f"{bufsize_kbps}k",
                            "-pix_fmt",
                            "yuv420p",
                        ]
                    )
                else:
                    cmd.extend(
                        [
                            "-c:v",
                            "libx264",
                            "-preset",
                            "medium",
                            "-b:v",
                            f"{video_kbps}k",
                            "-maxrate",
                            f"{maxrate_kbps}k",
                            "-bufsize",
                            f"{bufsize_kbps}k",
                            "-pix_fmt",
                            "yuv420p",
                        ]
                    )
                if has_audio:
                    cmd.extend(["-c:a", "aac", "-b:a", f"{int(audio_kbps)}k"])
                stage = f"Compressing to ~{req.target_size_mb:.0f} MB ({video_kbps} kbps)..."
            else:
                crf_map = {"high": 22, "balanced": 27, "compact": 32}
                crf = crf_map.get(req.quality_tier, 27)
                if use_nvenc:
                    cmd.extend(["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", str(crf), "-pix_fmt", "yuv420p"])
                else:
                    cmd.extend(["-c:v", "libx264", "-preset", "fast", "-crf", str(crf), "-pix_fmt", "yuv420p"])
                if has_audio:
                    cmd.extend(["-c:a", "aac", "-b:a", "128k"])
                stage = f"Compressing ({req.quality_tier.title()} CRF {crf})..."

            cmd.extend(["-movflags", "+faststart", str(out_file)])
            return cmd, out_file, duration, stage

        # 3. Audio Extractor & Mastering
        if req.tool == "extract_audio":
            if not has_audio:
                raise ValueError("Source media has no audio stream to extract.")
            ext = req.audio_format
            out_file = out_dir / f"{safe_stem}_master_{stamp}_{uid}.{ext}"
            cmd = [*base_cmd, "-i", str(src_path), "-vn"]

            afilters: List[str] = []
            if req.denoise_audio:
                afilters.append("afftdn=nf=-25")
            if req.normalize_loudness:
                afilters.append("loudnorm=I=-14:TP=-1.5:LRA=11")
            if afilters:
                cmd.extend(["-af", ",".join(afilters)])

            if ext == "mp3":
                cmd.extend(["-c:a", "libmp3lame", "-b:a", "320k"])
            elif ext == "wav":
                cmd.extend(["-c:a", "pcm_s16le", "-ar", "48000"])
            elif ext == "flac":
                cmd.extend(["-c:a", "flac"])
            else:
                cmd.extend(["-c:a", "aac", "-b:a", "256k"])

            cmd.append(str(out_file))
            return cmd, out_file, duration, f"Extracting {ext.upper()} Master..."

        # 4. Studio GIF & Animated WebP Loop Maker
        if req.tool == "gif_maker":
            if not has_video:
                raise ValueError("GIF / WebP Maker requires a video file.")
            start_s = max(0.0, min(req.trim_start_sec, max(0.0, duration - 0.1)))
            end_s = (
                min(duration, req.trim_end_sec)
                if req.trim_end_sec is not None and req.trim_end_sec > start_s
                else min(duration, start_s + 15.0)
            )
            seg_dur = max(0.2, end_s - start_s)
            ext = req.loop_format
            out_file = out_dir / f"{safe_stem}_loop_{stamp}_{uid}.{ext}"

            cmd = [
                *base_cmd,
                "-ss",
                f"{start_s:.3f}",
                "-t",
                f"{seg_dur:.3f}",
                "-i",
                str(src_path),
                "-an",
            ]

            if ext == "webp":
                cmd.extend(
                    [
                        "-vf",
                        f"fps={req.gif_fps},scale={req.gif_width}:-1:flags=lanczos",
                        "-c:v",
                        "libwebp_anim",
                        "-loop",
                        "0",
                        "-quality",
                        "80",
                        str(out_file),
                    ]
                )
            else:
                cmd.extend(
                    [
                        "-vf",
                        (
                            f"fps={req.gif_fps},scale={req.gif_width}:-1:flags=lanczos,"
                            f"split[s0][s1];[s0]palettegen=stats_mode=diff[p];"
                            f"[s1][p]paletteuse=dither=bayer:bayer_scale=5"
                        ),
                        "-loop",
                        "0",
                        str(out_file),
                    ]
                )
            return cmd, out_file, seg_dur, f"Rendering {req.gif_width}px {ext.upper()} Loop..."

        # 5. Lossless Instant Cutter (Stream Copy or Frame-Accurate)
        if req.tool == "quick_trim":
            start_s = max(0.0, min(req.trim_start_sec, max(0.0, duration - 0.1)))
            end_s = (
                min(duration, req.trim_end_sec)
                if req.trim_end_sec is not None and req.trim_end_sec > start_s
                else duration
            )
            seg_dur = max(0.1, end_s - start_s)
            ext = src_path.suffix.lstrip(".") or ("mp4" if has_video else "mp3")
            out_file = out_dir / f"{safe_stem}_trim_{stamp}_{uid}.{ext}"

            if not req.accurate_reencode:
                cmd = [
                    *base_cmd,
                    "-ss",
                    f"{start_s:.3f}",
                    "-i",
                    str(src_path),
                    "-t",
                    f"{seg_dur:.3f}",
                    "-c",
                    "copy",
                    "-avoid_negative_ts",
                    "make_zero",
                    str(out_file),
                ]
                return cmd, out_file, seg_dur, "Lossless stream-copy cutting..."

            cmd = [
                *base_cmd,
                "-ss",
                f"{start_s:.3f}",
                "-t",
                f"{seg_dur:.3f}",
                "-i",
                str(src_path),
            ]
            if has_video:
                if use_nvenc:
                    cmd.extend(["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "20", "-pix_fmt", "yuv420p"])
                else:
                    cmd.extend(["-c:v", "libx264", "-preset", "fast", "-crf", "19", "-pix_fmt", "yuv420p"])
            if has_audio:
                cmd.extend(["-c:a", "aac", "-b:a", "192k"] if has_video else ["-c:a", "libmp3lame", "-b:a", "320k"])
            cmd.append(str(out_file))
            return cmd, out_file, seg_dur, "Frame-accurate re-encode cutting..."

        # 6. Speed, Reverse & Boomerang Lab
        if req.tool == "speed_reverse":
            ext = "mp4" if has_video else "wav"
            out_file = out_dir / f"{safe_stem}_{req.motion_mode}_{stamp}_{uid}.{ext}"
            cmd = [*base_cmd]

            # Safety cap for reverse/boomerang RAM buffering (reverse buffers decoded frames in memory)
            if req.motion_mode in ("reverse", "boomerang") and duration > 25.0:
                cmd.extend(["-t", "25.0"])
                eff_in_dur = 25.0
            else:
                eff_in_dur = duration
            cmd.extend(["-i", str(src_path)])

            if req.motion_mode == "reverse":
                if has_video:
                    cmd.extend(["-vf", "reverse"])
                if has_audio:
                    cmd.extend(["-af", "areverse"])
                expected_out = eff_in_dur
                stage = "Reversing playback stream..."
            elif req.motion_mode == "boomerang":
                if not has_video:
                    raise ValueError("Boomerang requires a video asset.")
                if has_audio:
                    fc = (
                        "[0:v]split=2[vf][vr];[vr]reverse[vrev];[vf][vrev]concat=n=2:v=1:a=0[vout];"
                        "[0:a]asplit=2[af][ar];[ar]areverse[arev];[af][arev]concat=n=2:v=0:a=1[aout]"
                    )
                    cmd.extend(["-filter_complex", fc, "-map", "[vout]", "-map", "[aout]"])
                else:
                    fc = "[0:v]split=2[vf][vr];[vr]reverse[vrev];[vf][vrev]concat=n=2:v=1:a=0[vout]"
                    cmd.extend(["-filter_complex", fc, "-map", "[vout]"])
                expected_out = eff_in_dur * 2.0
                stage = "Building seamless forward-reverse Boomerang..."
            else:
                spd = max(0.25, min(8.0, req.speed_factor))
                if has_video:
                    cmd.extend(["-vf", f"setpts=PTS/{spd:.4f}"])
                if has_audio:
                    atempo_list = _build_atempo_filter_list(spd)
                    if atempo_list:
                        cmd.extend(["-af", ",".join(atempo_list)])
                expected_out = max(0.1, eff_in_dur / spd)
                stage = f"Ramping speed to {spd:.2f}x..."

            if has_video:
                if use_nvenc:
                    cmd.extend(["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "21", "-pix_fmt", "yuv420p"])
                else:
                    cmd.extend(["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"])
                if has_audio:
                    cmd.extend(["-c:a", "aac", "-b:a", "192k"])
                cmd.extend(["-movflags", "+faststart"])
            else:
                cmd.extend(["-c:a", "pcm_s16le"])

            cmd.append(str(out_file))
            return cmd, out_file, expected_out, stage

        # 7. Storyboard Contact Sheet Grid PNG
        if req.tool == "contact_sheet":
            if not has_video:
                raise ValueError("Contact Sheet requires a video file.")
            cols = max(2, min(6, req.grid_cols))
            rows = max(2, min(6, req.grid_rows))
            total_tiles = cols * rows
            sample_fps = (total_tiles + 0.35) / max(0.4, duration)
            tile_w = 480 if cols <= 4 else 360
            out_file = out_dir / f"{safe_stem}_sheet_{cols}x{rows}_{stamp}_{uid}.png"

            vf = (
                f"fps={sample_fps:.6f},scale={tile_w}:-1:flags=lanczos,"
                f"tile={cols}x{rows}:padding=8:margin=12:color=0x0d0f13"
            )
            cmd = [
                *base_cmd,
                "-i",
                str(src_path),
                "-vf",
                vf,
                "-frames:v",
                "1",
                str(out_file),
            ]
            return cmd, out_file, duration, f"Compositing {cols}×{rows} Storyboard Grid..."

        # 9. Multi-Clip Seamless Merger (Video + Audio or Pure Audio)
        if req.tool == "merge_clips":
            _, ffprobe_path = resolve_ffmpeg_binaries()
            items = []
            for aid in req.merge_asset_ids:
                a = media_bin_service.get_asset(aid)
                if not a or not Path(a.file_path).is_file():
                    raise FileNotFoundError("One of the selected merge clips is missing on disk.")
                p = Path(a.file_path).resolve()
                d_sec, hv, ha = _probe_file_info(ffprobe_path, p)
                if a.media_type == "image":
                    d_sec = 4.0
                    hv = True
                    ha = False
                items.append((a, p, d_sec, hv, ha))

            any_video = any(it[3] for it in items)
            total_merge_dur = sum(it[2] for it in items)

            if not any_video:
                out_file = out_dir / f"Merged_Audio_{stamp}_{uid}.mp3"
                cmd = [*base_cmd]
                fc_parts: List[str] = []
                concat_in = ""
                for idx, (_, p, _, _, _) in enumerate(items):
                    cmd.extend(["-i", str(p)])
                    fc_parts.append(
                        f"[{idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a{idx}]"
                    )
                    concat_in += f"[a{idx}]"
                fc_parts.append(f"{concat_in}concat=n={len(items)}:v=0:a=1[aout]")
                cmd.extend(
                    [
                        "-filter_complex",
                        ";".join(fc_parts),
                        "-map",
                        "[aout]",
                        "-c:a",
                        "libmp3lame",
                        "-b:a",
                        "320k",
                        str(out_file),
                    ]
                )
                return cmd, out_file, total_merge_dur, f"Merging {len(items)} audio tracks..."

            # Determine target canvas resolution from first video/image asset (default 1920x1080)
            first_v = next(it[0] for it in items if it[0].width and it[0].height) if any(
                it[0].width and it[0].height for it in items
            ) else None
            tw = (first_v.width if first_v and first_v.width else 1920)
            th = (first_v.height if first_v and first_v.height else 1080)
            tw += tw % 2
            th += th % 2

            out_file = out_dir / f"Merged_Sequence_{stamp}_{uid}.mp4"
            cmd = [*base_cmd]
            fc_parts = []
            concat_pairs = ""
            for idx, (asset_obj, p, d_sec, _, ha) in enumerate(items):
                if asset_obj.media_type == "image":
                    cmd.extend(["-loop", "1", "-t", f"{d_sec:.3f}", "-i", str(p)])
                else:
                    cmd.extend(["-i", str(p)])
                fc_parts.append(
                    f"[{idx}:v]scale={tw}:{th}:force_original_aspect_ratio=decrease,"
                    f"pad={tw}:{th}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v{idx}]"
                )
                if ha:
                    fc_parts.append(
                        f"[{idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a{idx}]"
                    )
                else:
                    fc_parts.append(f"anullsrc=r=48000:cl=stereo:d={d_sec:.3f}[a{idx}]")
                concat_pairs += f"[v{idx}][a{idx}]"

            fc_parts.append(f"{concat_pairs}concat=n={len(items)}:v=1:a=1[vout][aout]")
            v_enc = (
                ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "21", "-pix_fmt", "yuv420p"]
                if use_nvenc
                else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"]
            )
            cmd.extend(
                [
                    "-filter_complex",
                    ";".join(fc_parts),
                    "-map",
                    "[vout]",
                    "-map",
                    "[aout]",
                    *v_enc,
                    "-c:a",
                    "aac",
                    "-b:a",
                    "192k",
                    "-movflags",
                    "+faststart",
                    str(out_file),
                ]
            )
            return cmd, out_file, total_merge_dur, f"Merging {len(items)} clips ({tw}×{th})..."

        # 10. Brand Watermark Burn-In
        if req.tool == "watermark":
            if not has_video:
                raise ValueError("Watermark tool requires a video file.")
            pos_coords = {
                "top_left": (15.0, 10.0),
                "top_right": (85.0, 10.0),
                "bottom_left": (15.0, 90.0),
                "bottom_right": (85.0, 90.0),
                "center": (50.0, 50.0),
            }
            xp, yp = pos_coords.get(req.watermark_position, (85.0, 90.0))
            wm_text = (req.watermark_text or "OMNICUT STUDIO").strip()
            ass_wm = TEMP_DIR / f"tk_wm_{stamp}_{uid}.ass"
            generate_ass_subtitle_file(
                cues=[],
                style=SubtitleStyle(),
                canvas_width=1920,
                canvas_height=1080,
                output_path=ass_wm,
                titles=[
                    TitleOverlay(
                        id="wm_ttl",
                        text=wm_text,
                        timeline_start=0.0,
                        duration=max(1.0, duration),
                        x_pct=xp,
                        y_pct=yp,
                        font_family="Segoe UI",
                        font_size=36,
                        color="#ffffff",
                        bg_color="#000000",
                        bg_opacity=round(max(0.0, min(0.85, req.watermark_opacity * 0.55)), 2),
                        bold=True,
                        uppercase=False,
                        fade_in=0.2,
                        fade_out=0.2,
                    )
                ],
            )
            escaped_wm = escape_ffmpeg_filter_path(ass_wm)
            out_file = out_dir / f"{safe_stem}_watermarked_{stamp}_{uid}.mp4"
            v_enc = (
                ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "21", "-pix_fmt", "yuv420p"]
                if use_nvenc
                else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"]
            )
            cmd = [
                *base_cmd,
                "-i",
                str(src_path),
                "-vf",
                f"ass=filename='{escaped_wm}'",
                *v_enc,
            ]
            if has_audio:
                cmd.extend(["-c:a", "copy"])
            cmd.extend(["-movflags", "+faststart", str(out_file)])
            return cmd, out_file, duration, f"Stamping watermark '{wm_text[:20]}'..."

        # 8. Clean Metadata & Mute Stream Scrubber
        ext = src_path.suffix.lstrip(".") or ("mp4" if has_video else "mp3")
        out_file = out_dir / f"{safe_stem}_clean_{stamp}_{uid}.{ext}"
        cmd = [*base_cmd, "-i", str(src_path)]
        if req.strip_metadata:
            cmd.extend(["-map_metadata", "-1", "-map_chapters", "-1"])
        if req.strip_audio:
            cmd.append("-an")
        cmd.extend(["-c", "copy"])
        if ext in ("mp4", "mov"):
            cmd.extend(["-movflags", "+faststart"])
        cmd.append(str(out_file))
        return cmd, out_file, duration, "Scrubbing container metadata & streams..."

    def _run_worker(self, task_id: str, req: ToolkitJobRequest, src_path: Path) -> None:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return
            if task_id in self._cancelled_ids:
                task.status = "cancelled"
                task.stage_text = "Cancelled"
                self._emit(task, force=True)
                return
            task.status = "processing"

        ffmpeg_path, ffprobe_path = resolve_ffmpeg_binaries()
        assert ffmpeg_path is not None

        out_dir = Path(req.output_dir).resolve() if req.output_dir else (EXPORTS_DIR / "toolkit").resolve()
        out_dir.mkdir(parents=True, exist_ok=True)

        try:
            duration, has_video, has_audio = _probe_file_info(ffprobe_path, src_path)
            prefer_nvenc = self._has_nvenc(ffmpeg_path)

            cmd, out_file, expected_dur, stage_text = self._build_tool_command(
                ffmpeg_path=ffmpeg_path,
                use_nvenc=prefer_nvenc,
                req=req,
                src_path=src_path,
                out_dir=out_dir,
                duration=duration,
                has_video=has_video,
                has_audio=has_audio,
            )
            task.stage_text = stage_text
            self._emit(task, force=True)

            ret, err_txt = self._execute_ffmpeg_with_progress(task, cmd, expected_dur)

            # Automatic CPU libx264/libx265 fallback if NVENC driver session limit hit
            if ret != 0 and prefer_nvenc and task_id not in self._cancelled_ids:
                cmd_cpu, out_file, expected_dur, _ = self._build_tool_command(
                    ffmpeg_path=ffmpeg_path,
                    use_nvenc=False,
                    req=req,
                    src_path=src_path,
                    out_dir=out_dir,
                    duration=duration,
                    has_video=has_video,
                    has_audio=has_audio,
                )
                task.progress = 0.0
                self._emit(task, force=True)
                ret, err_txt = self._execute_ffmpeg_with_progress(task, cmd_cpu, expected_dur)

            if task_id in self._cancelled_ids:
                task.status = "cancelled"
                task.stage_text = "Cancelled"
                if out_file.is_file():
                    try:
                        out_file.unlink()
                    except Exception:
                        pass
                self._emit(task, force=True)
                return

            if ret != 0 or not out_file.is_file():
                raise RuntimeError(err_txt.strip() or f"FFmpeg exited with code {ret}")

            out_bytes = out_file.stat().st_size
            task.output_path = str(out_file)
            task.output_size_bytes = out_bytes
            task.progress = 100.0
            task.status = "completed"
            task.stage_text = "Completed"

            if req.import_to_bin:
                try:
                    asset = media_bin_service.register_file(
                        out_file,
                        name=out_file.name,
                        copy_to_workspace=False,
                    )
                    task.imported_asset_id = asset.id
                    ws_manager.broadcast_from_thread(
                        {"type": "media_bin_updated", "asset": asset.model_dump()},
                        force=True,
                    )
                except Exception as exc:
                    logger.warning("Toolkit auto-import failed: %s", exc)

            self._emit(task, force=True)

        except Exception as exc:
            logger.exception("Toolkit job %s failed", task_id)
            task.status = "error"
            task.stage_text = "Failed"
            task.error = str(exc)[:420]
            self._emit(task, force=True)


toolkit_service = ToolkitService()
