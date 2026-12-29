"""FFmpeg NLE renderer with Titles, Transforms, Audio DSP, 9:16 Blur-BG, and Multi-Format Export."""

from __future__ import annotations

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
    detect_nvenc_support,
    ensure_workspace_dirs,
    get_ffmpeg_version,
    resolve_ffmpeg_binaries,
)
from core.ws_manager import ws_manager
from models.schemas import (
    AspectRatio,
    ExportFormat,
    ExportRequest,
    ExportResolution,
    ExportTaskState,
    FramingMode,
    MediaAsset,
    SilenceDetectRequest,
    SilenceDetectResponse,
    SpeechSpan,
    TimelineClip,
    VisualFilterId,
)
from services.media_bin import media_bin_service
from services.transcriber import generate_ass_subtitle_file

logger = logging.getLogger("omnicut.editor")


def resolve_canvas_dimensions(aspect: AspectRatio, resolution: ExportResolution) -> Tuple[int, int]:
    base_map = {"720p": 720, "1080p": 1080, "4k": 2160}
    base = base_map.get(resolution, 1080)

    if aspect == "16:9":
        w = int(round(base * 16 / 9))
        h = base
    elif aspect == "9:16":
        w = base
        h = int(round(base * 16 / 9))
    else:
        w = base
        h = base

    w += w % 2
    h += h % 2
    return w, h


def build_atempo_chain(speed: float) -> str:
    if abs(speed - 1.0) < 0.001:
        return ""
    filters: List[str] = []
    rem = speed
    while rem > 2.0:
        filters.append("atempo=2.0")
        rem /= 2.0
    while rem < 0.5:
        filters.append("atempo=0.5")
        rem /= 0.5
    filters.append(f"atempo={rem:.4f}")
    return "," + ",".join(filters)


def escape_ffmpeg_filter_path(path: Path) -> str:
    forward = str(path.resolve()).replace("\\", "/")
    escaped = forward.replace(":", r"\:").replace("'", r"\'")
    return escaped


def build_pre_transform_chain(clip: TimelineClip) -> str:
    """Build spatial orientation filters (horizontal mirror flip and 90/180/270 rotation)."""
    ops: List[str] = []
    if clip.flip_h:
        ops.append("hflip")
    if clip.rotation == 90:
        ops.append("transpose=1")
    elif clip.rotation == 180:
        ops.append("hflip,vflip")
    elif clip.rotation == 270:
        ops.append("transpose=2")
    return ("," + ",".join(ops)) if ops else ""


def build_zoom_post_chain(zoom: float, width: int, height: int) -> str:
    """Apply punch-in zoom (>1.0) or picture-in-frame zoom-out (<1.0) on (width, height)."""
    if abs(zoom - 1.0) <= 0.01:
        return ""
    zw = max(16, int(round(width * zoom)))
    zh = max(16, int(round(height * zoom)))
    zw += zw % 2
    zh += zh % 2
    if zoom > 1.0:
        return f",scale={zw}:{zh},crop={width}:{height}"
    return f",scale={zw}:{zh},pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black"


def build_visual_grade_chain(
    preset: VisualFilterId,
    brightness: float,
    contrast: float,
    saturation: float,
    fade_in: float,
    fade_out: float,
    clip_dur: float,
) -> str:
    chain: List[str] = []

    if preset == "cinematic":
        chain.append("eq=contrast=1.14:brightness=-0.02:saturation=0.90")
        chain.append("colorbalance=rs=-0.05:gs=-0.01:bs=0.06:rh=0.05:gh=0.02:bh=-0.04")
    elif preset == "vibrant":
        chain.append("eq=contrast=1.08:saturation=1.38:brightness=0.02")
    elif preset == "bw_noir":
        chain.append("hue=s=0,eq=contrast=1.24:brightness=-0.02")
    elif preset == "warm_vintage":
        chain.append("eq=contrast=0.96:brightness=0.03:saturation=0.88")
        chain.append("colorbalance=rm=0.08:gm=0.03:bm=-0.07")
    elif preset == "cool_matte":
        chain.append("eq=contrast=1.05:saturation=0.84")
        chain.append("colorbalance=rm=-0.05:gm=0.01:bm=0.08")
    elif preset == "vignette":
        chain.append("vignette=PI/4")
    elif preset == "soft_blur":
        chain.append("gblur=sigma=7")

    if (
        abs(brightness) > 0.005
        or abs(contrast - 1.0) > 0.005
        or abs(saturation - 1.0) > 0.005
    ):
        chain.append(
            f"eq=brightness={brightness:.3f}:contrast={contrast:.3f}:saturation={saturation:.3f}"
        )

    if fade_in > 0.02:
        fi = min(fade_in, clip_dur * 0.5)
        chain.append(f"fade=t=in:st=0:d={fi:.3f}")
    if fade_out > 0.02:
        fo = min(fade_out, clip_dur * 0.5)
        st = max(0.0, clip_dur - fo)
        chain.append(f"fade=t=out:st={st:.3f}:d={fo:.3f}")

    return ("," + ",".join(chain)) if chain else ""


def build_framing_sub_graph(
    *,
    in_label: str,
    out_label: str,
    stage_idx: int,
    width: int,
    height: int,
    framing: FramingMode,
    zoom_chain: str,
    extra_grade: str,
    t_start: float,
) -> List[str]:
    if framing == "fill":
        return [
            f"[{in_label}]scale={width}:{height}:force_original_aspect_ratio=increase,"
            f"crop={width}:{height},setsar=1,format=yuv420p{zoom_chain}{extra_grade},"
            f"setpts=PTS+{t_start:.4f}/TB[{out_label}]"
        ]

    if framing == "blur_bg":
        bg = f"vbg_{stage_idx}"
        fg = f"vfg_{stage_idx}"
        bg_ready = f"vbgr_{stage_idx}"
        fg_ready = f"vfgr_{stage_idx}"
        return [
            f"[{in_label}]split=2[{bg}][{fg}]",
            f"[{bg}]scale={width}:{height}:force_original_aspect_ratio=increase,"
            f"crop={width}:{height},gblur=sigma=24,eq=brightness=-0.12,"
            f"setsar=1,format=yuv420p[{bg_ready}]",
            f"[{fg}]scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"setsar=1,format=yuv420p[{fg_ready}]",
            f"[{bg_ready}][{fg_ready}]overlay=(W-w)/2:(H-h)/2,format=yuv420p{zoom_chain}{extra_grade},"
            f"setpts=PTS+{t_start:.4f}/TB[{out_label}]",
        ]

    return [
        f"[{in_label}]scale={width}:{height}:force_original_aspect_ratio=decrease,"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:black,"
        f"setsar=1,format=yuv420p{zoom_chain}{extra_grade},"
        f"setpts=PTS+{t_start:.4f}/TB[{out_label}]"
    ]


def _resolve_ext_and_label(
    fmt: ExportFormat,
    width: int,
    height: int,
    fps: int,
    nvenc: bool,
) -> Tuple[str, str, str]:
    if fmt == "mp3":
        return "mp3", "libmp3lame", "MP3 · 320 kbps Master"
    if fmt == "wav":
        return "wav", "pcm_s16le", "WAV · 48kHz 16-bit PCM"
    if fmt == "gif":
        return "gif", "palettegen", f"GIF · {min(fps, 20)}fps Palette"
    if fmt == "mp4_hevc":
        enc = "hevc_nvenc" if nvenc else "libx265"
        return "mp4", enc, f"HEVC {width}x{height} · {fps}fps"
    enc = "h264_nvenc" if nvenc else "libx264"
    return "mp4", enc, f"H.264 {width}x{height} · {fps}fps"


class EditorService:
    def __init__(self) -> None:
        ensure_workspace_dirs()
        self._lock = threading.RLock()
        self._executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="ffmpeg_render")
        self._nvenc_checked: bool = False
        self._nvenc_supported: bool = False
        self._ffmpeg_version: Optional[str] = None
        self._tasks: Dict[str, ExportTaskState] = {}
        self._active_procs: Dict[str, subprocess.Popen] = {}
        self._cancelled_ids: set[str] = set()

    def refresh_capabilities(self) -> dict:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        self._ffmpeg_version = get_ffmpeg_version(ffmpeg_path)
        self._nvenc_supported = detect_nvenc_support(ffmpeg_path) if ffmpeg_path else False
        self._nvenc_checked = True
        return self.get_capabilities()

    def get_capabilities(self) -> dict:
        ffmpeg_path, ffprobe_path = resolve_ffmpeg_binaries()
        if not self._nvenc_checked and ffmpeg_path:
            self._ffmpeg_version = get_ffmpeg_version(ffmpeg_path)
            self._nvenc_supported = detect_nvenc_support(ffmpeg_path)
            self._nvenc_checked = True

        return {
            "ffmpeg_available": bool(ffmpeg_path),
            "ffprobe_available": bool(ffprobe_path),
            "ffmpeg_path": ffmpeg_path,
            "ffmpeg_version": self._ffmpeg_version,
            "nvenc_available": self._nvenc_supported,
            "video_encoder": "h264_nvenc" if self._nvenc_supported else "libx264",
        }

    def list_export_tasks(self) -> List[ExportTaskState]:
        with self._lock:
            return sorted(self._tasks.values(), key=lambda t: t.created_at, reverse=True)

    def cancel_export(self, task_id: str) -> Optional[ExportTaskState]:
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
            return task

    def detect_speech_spans(self, req: SilenceDetectRequest) -> SilenceDetectResponse:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg binary is not available.")

        asset = media_bin_service.get_asset(req.asset_id)
        if not asset or not Path(asset.file_path).is_file():
            raise FileNotFoundError("Media asset not found.")
        if not asset.has_audio:
            raise ValueError("Selected clip does not have an audio stream for silence analysis.")

        seg_dur = max(0.1, req.source_end - req.source_start)
        proc = subprocess.run(
            [
                ffmpeg_path,
                "-hide_banner",
                "-ss",
                f"{req.source_start:.4f}",
                "-t",
                f"{seg_dur:.4f}",
                "-i",
                asset.file_path,
                "-vn",
                "-af",
                f"silencedetect=noise={req.noise_db:.1f}dB:d={req.min_silence_sec:.3f}",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            text=True,
            timeout=45,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )

        log_text = proc.stderr or ""
        starts = [float(m) for m in re.findall(r"silence_start:\s*([0-9.]+)", log_text)]
        ends = [float(m) for m in re.findall(r"silence_end:\s*([0-9.]+)", log_text)]

        silences: List[Tuple[float, float]] = []
        for idx, s_val in enumerate(starts):
            e_val = ends[idx] if idx < len(ends) else seg_dur
            s_clamped = max(0.0, min(seg_dur, s_val))
            e_clamped = max(s_clamped, min(seg_dur, e_val))
            if e_clamped - s_clamped >= req.min_silence_sec * 0.8:
                silences.append((s_clamped, e_clamped))

        if not silences:
            return SilenceDetectResponse(
                asset_id=asset.id,
                original_duration=round(seg_dur, 3),
                kept_duration=round(seg_dur, 3),
                removed_gaps=0,
                spans=[
                    SpeechSpan(
                        source_start=round(req.source_start, 3),
                        source_end=round(req.source_end, 3),
                    )
                ],
            )

        speech_rel: List[Tuple[float, float]] = []
        cursor = 0.0
        for s_start, s_end in silences:
            if s_start - cursor > 0.08:
                speech_rel.append((cursor, s_start))
            cursor = s_end
        if seg_dur - cursor > 0.08:
            speech_rel.append((cursor, seg_dur))

        padded_spans: List[SpeechSpan] = []
        for r_start, r_end in speech_rel:
            p_start = max(0.0, r_start - req.padding_sec)
            p_end = min(seg_dur, r_end + req.padding_sec)
            abs_start = round(req.source_start + p_start, 3)
            abs_end = round(req.source_start + p_end, 3)
            if padded_spans and abs_start <= padded_spans[-1].source_end + 0.04:
                padded_spans[-1].source_end = max(padded_spans[-1].source_end, abs_end)
            elif abs_end - abs_start >= 0.12:
                padded_spans.append(SpeechSpan(source_start=abs_start, source_end=abs_end))

        if not padded_spans:
            padded_spans = [
                SpeechSpan(
                    source_start=round(req.source_start, 3),
                    source_end=round(req.source_end, 3),
                )
            ]

        kept = sum(s.source_end - s.source_start for s in padded_spans)
        return SilenceDetectResponse(
            asset_id=asset.id,
            original_duration=round(seg_dur, 3),
            kept_duration=round(kept, 3),
            removed_gaps=len(silences),
            spans=padded_spans,
        )

    def capture_frame_snapshot(self, asset_id: str, source_time_sec: float) -> MediaAsset:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg binary is not available.")

        asset = media_bin_service.get_asset(asset_id)
        if not asset or not Path(asset.file_path).is_file():
            raise FileNotFoundError("Media asset not found.")

        EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d_%H%M%S")
        uid = uuid.uuid4().hex[:5]
        safe_stem = re.sub(r'[<>:"/\\|?*]', "_", Path(asset.name).stem)[:60] or "Frame"
        out_png = EXPORTS_DIR / f"Snapshot_{safe_stem}_{stamp}_{uid}.png"

        seek_t = max(
            0.0,
            min(source_time_sec, max(0.0, asset.duration - 0.04))
            if asset.duration > 0
            else source_time_sec,
        )
        proc = subprocess.run(
            [
                ffmpeg_path,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-ss",
                f"{seek_t:.3f}",
                "-i",
                asset.file_path,
                "-frames:v",
                "1",
                str(out_png),
            ],
            capture_output=True,
            text=True,
            timeout=15,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if proc.returncode != 0 or not out_png.is_file():
            raise RuntimeError(proc.stderr.strip() or "Failed to capture video frame snapshot.")

        return media_bin_service.register_file(out_png, name=out_png.name)

    def start_export(self, req: ExportRequest) -> ExportTaskState:
        if not req.clips and not req.titles:
            raise ValueError("Timeline has no clips or titles to export.")

        caps = self.get_capabilities()
        if not caps["ffmpeg_available"] or not caps["ffmpeg_path"]:
            raise RuntimeError("FFmpeg binary is not available.")

        max_clip_end = (
            max(
                c.timeline_start + max(0.04, (c.source_end - c.source_start) / c.speed)
                for c in req.clips
            )
            if req.clips
            else 0.0
        )
        max_title_end = (
            max(t.timeline_start + t.duration for t in req.titles) if req.titles else 0.0
        )
        total_dur = max(max_clip_end, max_title_end)
        if total_dur <= 0.04:
            raise ValueError("Timeline duration is too short to render.")

        width, height = resolve_canvas_dimensions(req.aspect_ratio, req.resolution)
        _, enc_name, res_label = _resolve_ext_and_label(
            req.export_format, width, height, req.fps, caps["nvenc_available"]
        )
        task_id = uuid.uuid4().hex[:12]

        task = ExportTaskState(
            task_id=task_id,
            project_name=req.project_name.strip() or "OmniCut_Export",
            status="queued",
            progress=0.0,
            encoder=enc_name,
            resolution_label=res_label,
            total_duration_sec=round(total_dur, 3),
            created_at=time.time(),
        )

        with self._lock:
            self._tasks[task_id] = task

        self._emit_task(task, force=True)
        self._executor.submit(self._run_export_worker, task_id, req, width, height, total_dur)
        return task

    def _emit_task(self, task: ExportTaskState, *, force: bool = False) -> None:
        ws_manager.broadcast_from_thread(
            {"type": "export_task", "task": task.model_dump()},
            throttle_key=f"exp_{task.task_id}",
            force=force,
        )

    def _build_ffmpeg_command(
        self,
        *,
        ffmpeg_path: str,
        req: ExportRequest,
        width: int,
        height: int,
        total_dur: float,
        output_file: Path,
        ass_file: Optional[Path],
        use_nvenc: bool,
    ) -> List[str]:
        audio_only = req.export_format in ("mp3", "wav")
        gif_only = req.export_format == "gif"

        input_args: List[str] = []
        filter_parts: List[str] = []

        if not audio_only:
            filter_parts.append(f"color=c=black:s={width}x{height}:r={req.fps}:d={total_dur:.4f}[vbase]")
        if not gif_only:
            filter_parts.append(f"anullsrc=r=48000:cl=stereo:d={total_dur:.4f}[abase]")

        resolved_clips: List[Tuple[TimelineClip, object]] = []
        for clip in req.clips:
            asset = media_bin_service.get_asset(clip.asset_id)
            if not asset or not Path(asset.file_path).is_file():
                raise FileNotFoundError(f"Missing media asset on disk for clip '{clip.name}'.")
            resolved_clips.append((clip, asset))

        input_idx = 0
        last_v_label = "vbase"

        # 1. Video Composition + Transforms + Framing + Visual Grading + Fades + Titles/Subtitles
        if not audio_only:
            video_entries = [
                (c, a)
                for (c, a) in resolved_clips
                if c.track == "video" and a.media_type in ("video", "image")
            ]
            video_entries.sort(key=lambda pair: pair[0].timeline_start)

            for stage_i, (clip, asset) in enumerate(video_entries):
                dur = max(0.04, (clip.source_end - clip.source_start) / clip.speed)
                t_start = max(0.0, clip.timeline_start)
                t_end = t_start + dur

                orient_chain = build_pre_transform_chain(clip)
                zoom_chain = build_zoom_post_chain(clip.zoom, width, height)
                grade_chain = build_visual_grade_chain(
                    preset=clip.filter_preset,
                    brightness=clip.brightness,
                    contrast=clip.contrast,
                    saturation=clip.saturation,
                    fade_in=clip.fade_in,
                    fade_out=clip.fade_out,
                    clip_dur=dur,
                )

                pre_label = f"vpre{stage_i}"
                vc_label = f"vc{stage_i}"

                if asset.media_type == "image":
                    input_args.extend(["-loop", "1", "-t", f"{dur:.4f}", "-i", asset.file_path])
                    filter_parts.append(
                        f"[{input_idx}:v]fps={req.fps},setpts=PTS-STARTPTS{orient_chain}[{pre_label}]"
                    )
                else:
                    input_args.extend(["-i", asset.file_path])
                    filter_parts.append(
                        f"[{input_idx}:v]trim=start={clip.source_start:.4f}:end={clip.source_end:.4f},"
                        f"setpts=(PTS-STARTPTS)/{clip.speed:.4f},fps={req.fps}{orient_chain}[{pre_label}]"
                    )

                filter_parts.extend(
                    build_framing_sub_graph(
                        in_label=pre_label,
                        out_label=vc_label,
                        stage_idx=stage_i,
                        width=width,
                        height=height,
                        framing=req.framing_mode,
                        zoom_chain=zoom_chain,
                        extra_grade=grade_chain,
                        t_start=t_start,
                    )
                )

                next_v_label = f"vstage{stage_i}"
                filter_parts.append(
                    f"[{last_v_label}][{vc_label}]overlay=x=0:y=0:eof_action=pass:"
                    f"enable='between(t,{t_start:.4f},{t_end:.4f})'[{next_v_label}]"
                )
                last_v_label = next_v_label
                input_idx += 1

            # Burn in Layer 0 Subtitles + Layer 1 Motion Titles via libass
            if ass_file and ass_file.is_file():
                escaped_ass = escape_ffmpeg_filter_path(ass_file)
                filter_parts.append(f"[{last_v_label}]ass=filename='{escaped_ass}'[vsub]")
                last_v_label = "vsub"

            # Palette-optimized GIF post-stage
            if gif_only:
                gif_fps = min(req.fps, 20)
                gif_w = min(width, 640) if width >= height else min(width, 480)
                filter_parts.append(
                    f"[{last_v_label}]fps={gif_fps},scale={gif_w}:-1:flags=lanczos,"
                    f"split[g0][g1];[g0]palettegen=stats_mode=diff[gp];"
                    f"[g1][gp]paletteuse=dither=bayer:bayer_scale=5[vgif]"
                )
                last_v_label = "vgif"

        # 2. Multi-Track Audio Mixing + Per-Clip Denoise + Broadcast Loudness Normalization
        final_a_label = "abase"
        if not gif_only:
            audio_entries = [
                (c, a)
                for (c, a) in resolved_clips
                if not c.muted and c.volume > 0.001 and a.has_audio and a.media_type in ("video", "audio")
            ]

            audio_mix_labels = ["[abase]"]
            for aud_i, (clip, asset) in enumerate(audio_entries):
                input_args.extend(["-i", asset.file_path])
                dur = max(0.04, (clip.source_end - clip.source_start) / clip.speed)
                delay_ms = max(0, int(round(clip.timeline_start * 1000.0)))
                atempo_str = build_atempo_chain(clip.speed)
                denoise_str = ",afftdn=nf=-25" if clip.denoise else ""
                delay_str = f",adelay={delay_ms}|{delay_ms}" if delay_ms > 0 else ""

                afade_parts: List[str] = []
                if clip.fade_in > 0.02:
                    afi = min(clip.fade_in, dur * 0.5)
                    afade_parts.append(f"afade=t=in:st=0:d={afi:.3f}")
                if clip.fade_out > 0.02:
                    afo = min(clip.fade_out, dur * 0.5)
                    ast = max(0.0, dur - afo)
                    afade_parts.append(f"afade=t=out:st={ast:.3f}:d={afo:.3f}")
                afade_str = ("," + ",".join(afade_parts)) if afade_parts else ""

                alabel = f"ac{aud_i}"
                filter_parts.append(
                    f"[{input_idx}:a]atrim=start={clip.source_start:.4f}:end={clip.source_end:.4f},"
                    f"asetpts=PTS-STARTPTS{atempo_str}{denoise_str},"
                    f"volume={clip.volume:.4f}{afade_str},"
                    f"aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo"
                    f"{delay_str}[{alabel}]"
                )
                audio_mix_labels.append(f"[{alabel}]")
                input_idx += 1

            if len(audio_mix_labels) > 1:
                mix_inputs = "".join(audio_mix_labels)
                norm_post = ",loudnorm=I=-14:TP=-1.5:LRA=11" if req.normalize_loudness else ""
                filter_parts.append(
                    f"{mix_inputs}amix=inputs={len(audio_mix_labels)}:"
                    f"duration=first:dropout_transition=0:normalize=0{norm_post}[aout]"
                )
                final_a_label = "aout"

        filter_complex = ";".join(filter_parts)

        # 3. Output Format & Codec Selection
        map_and_codec_args: List[str] = []
        if req.export_format == "mp3":
            map_and_codec_args = [
                "-map",
                f"[{final_a_label}]",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "320k",
            ]
        elif req.export_format == "wav":
            map_and_codec_args = [
                "-map",
                f"[{final_a_label}]",
                "-c:a",
                "pcm_s16le",
                "-ar",
                "48000",
            ]
        elif req.export_format == "gif":
            map_and_codec_args = [
                "-map",
                f"[{last_v_label}]",
                "-loop",
                "0",
            ]
        elif req.export_format == "mp4_hevc":
            v_args = (
                ["-c:v", "hevc_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "23", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"]
                if use_nvenc
                else ["-c:v", "libx265", "-preset", "fast", "-crf", "23", "-pix_fmt", "yuv420p", "-tag:v", "hvc1"]
            )
            map_and_codec_args = [
                "-map",
                f"[{last_v_label}]",
                "-map",
                f"[{final_a_label}]",
                *v_args,
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
            ]
        else:
            v_args = (
                ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "21", "-pix_fmt", "yuv420p"]
                if use_nvenc
                else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p"]
            )
            map_and_codec_args = [
                "-map",
                f"[{last_v_label}]",
                "-map",
                f"[{final_a_label}]",
                *v_args,
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
            ]

        cmd = [
            ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-progress",
            "pipe:1",
            "-nostats",
            *input_args,
            "-filter_complex",
            filter_complex,
            "-t",
            f"{total_dur:.4f}",
            *map_and_codec_args,
            str(output_file),
        ]
        return cmd

    def _execute_render_attempt(
        self,
        *,
        task: ExportTaskState,
        cmd: List[str],
        total_dur: float,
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
                for raw_line in proc.stdout:
                    if task.task_id in self._cancelled_ids:
                        proc.terminate()
                        break
                    line = raw_line.strip()
                    if line.startswith("out_time_us=") or line.startswith("out_time_ms="):
                        val_str = line.split("=", 1)[1].strip()
                        if val_str.lstrip("-").isdigit():
                            cur_sec = max(0.0, int(val_str) / 1_000_000.0)
                            task.current_time_sec = round(min(total_dur, cur_sec), 2)
                            pct = min(99.0, (cur_sec / total_dur) * 100.0)
                            task.progress = round(max(task.progress, pct), 1)
                            self._emit_task(task, force=False)
                    elif line == "progress=end":
                        task.progress = 99.5
                        self._emit_task(task, force=True)

            stderr_text = proc.stderr.read() if proc.stderr else ""
            ret = proc.wait()
            return ret, stderr_text
        finally:
            with self._lock:
                self._active_procs.pop(task.task_id, None)

    def _run_export_worker(
        self,
        task_id: str,
        req: ExportRequest,
        width: int,
        height: int,
        total_dur: float,
    ) -> None:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return
            if task_id in self._cancelled_ids:
                task.status = "cancelled"
                self._emit_task(task, force=True)
                return
            task.status = "rendering"
            self._emit_task(task, force=True)

        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        assert ffmpeg_path is not None

        out_dir = Path(req.output_dir).resolve() if req.output_dir else EXPORTS_DIR.resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        safe_stem = re.sub(r'[<>:"/\\|?*]', "_", task.project_name).strip() or "OmniCut_Export"
        timestamp = time.strftime("%Y%m%d_%H%M%S")

        ext, enc_name, _ = _resolve_ext_and_label(
            req.export_format, width, height, req.fps, self._nvenc_supported
        )
        suffix_res = req.resolution if req.export_format in ("mp4_h264", "mp4_hevc", "gif") else req.export_format
        output_file = out_dir / f"{safe_stem}_{suffix_res}_{timestamp}.{ext}"

        ass_file: Optional[Path] = None
        has_subs = req.burn_subtitles and bool(req.subtitles)
        has_titles = bool(req.titles)
        if req.export_format not in ("mp3", "wav") and (has_subs or has_titles):
            ass_candidate = out_dir / f"{safe_stem}_{suffix_res}_{timestamp}.ass"
            generate_ass_subtitle_file(
                cues=req.subtitles if has_subs else [],
                style=req.subtitle_style,
                canvas_width=width,
                canvas_height=height,
                output_path=ass_candidate,
                titles=req.titles,
            )
            ass_file = ass_candidate

        try:
            prefer_nvenc = self._nvenc_supported and req.export_format in ("mp4_h264", "mp4_hevc")
            task.encoder = enc_name
            cmd = self._build_ffmpeg_command(
                ffmpeg_path=ffmpeg_path,
                req=req,
                width=width,
                height=height,
                total_dur=total_dur,
                output_file=output_file,
                ass_file=ass_file,
                use_nvenc=prefer_nvenc,
            )
            ret, err_text = self._execute_render_attempt(task=task, cmd=cmd, total_dur=total_dur)

            if ret != 0 and prefer_nvenc and task_id not in self._cancelled_ids:
                fallback_enc = "libx265" if req.export_format == "mp4_hevc" else "libx264"
                logger.warning("NVENC render failed (%s), falling back to %s", err_text.strip(), fallback_enc)
                task.encoder = fallback_enc
                task.progress = 0.0
                self._emit_task(task, force=True)
                cmd_cpu = self._build_ffmpeg_command(
                    ffmpeg_path=ffmpeg_path,
                    req=req,
                    width=width,
                    height=height,
                    total_dur=total_dur,
                    output_file=output_file,
                    ass_file=ass_file,
                    use_nvenc=False,
                )
                ret, err_text = self._execute_render_attempt(task=task, cmd=cmd_cpu, total_dur=total_dur)

            if task_id in self._cancelled_ids:
                task.status = "cancelled"
                for f in (output_file, ass_file):
                    if f and f.is_file():
                        try:
                            f.unlink()
                        except Exception:
                            pass
                self._emit_task(task, force=True)
                return

            if ret != 0 or not output_file.is_file():
                raise RuntimeError(err_text.strip() or f"FFmpeg exited with code {ret}")

            task.output_path = str(output_file)
            task.current_time_sec = round(total_dur, 2)
            task.progress = 100.0
            task.status = "completed"
            self._emit_task(task, force=True)

        except Exception as exc:
            logger.exception("Export task %s failed", task_id)
            task.status = "error"
            task.error = str(exc)[:450]
            self._emit_task(task, force=True)


editor_service = EditorService()
