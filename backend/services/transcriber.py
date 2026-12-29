"""Local faster-whisper transcription & CapCut-style .ass subtitle generator."""

from __future__ import annotations

import ctypes
import importlib.util
import logging
import os
import re
import subprocess
import threading
import time
import uuid
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Tuple

os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

from core.config import TEMP_DIR, ensure_workspace_dirs, resolve_ffmpeg_binaries
from core.ws_manager import ws_manager
from models.schemas import (
    SubtitleCue,
    SubtitleStyle,
    SubtitleWord,
    TimelineClip,
    TitleOverlay,
    TranscribeRequest,
    TranscribeTaskState,
)
from services.media_bin import media_bin_service

logger = logging.getLogger("omnicut.transcriber")


def hex_to_ass_bgr(hex_color: str, alpha: int = 0) -> str:
    """Convert #RRGGBB hex string into ASS &HAABBGGRR color code."""
    cleaned = hex_color.strip().lstrip("#")
    if len(cleaned) != 6 or not re.fullmatch(r"[0-9a-fA-F]{6}", cleaned):
        cleaned = "ffffff"
    r = cleaned[0:2].upper()
    g = cleaned[2:4].upper()
    b = cleaned[4:6].upper()
    aa = max(0, min(255, alpha))
    return f"&H{aa:02X}{b}{g}{r}"


def format_ass_timestamp(seconds: float) -> str:
    """Format seconds as H:MM:SS.cc for ASS Dialogue events."""
    s = max(0.0, seconds)
    total_cs = int(round(s * 100))
    hrs = total_cs // 360000
    rem = total_cs % 360000
    mins = rem // 6000
    rem %= 6000
    secs = rem // 100
    cs = rem % 100
    return f"{hrs:d}:{mins:02d}:{secs:02d}.{cs:02d}"


def format_srt_timestamp(seconds: float) -> str:
    """Format seconds as HH:MM:SS,mmm for SubRip (.srt) files."""
    s = max(0.0, seconds)
    total_ms = int(round(s * 1000))
    hrs = total_ms // 3600000
    rem = total_ms % 3600000
    mins = rem // 60000
    rem %= 60000
    secs = rem // 1000
    ms = rem % 1000
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{ms:03d}"


def generate_srt_subtitle_file(cues: List[SubtitleCue], uppercase: bool, output_path: Path) -> Path:
    blocks: List[str] = []
    idx = 1
    for cue in sorted(cues, key=lambda c: c.start):
        if cue.end <= cue.start + 0.02 or not cue.text.strip():
            continue
        txt = cue.text.strip().upper() if uppercase else cue.text.strip()
        blocks.append(
            f"{idx}\n{format_srt_timestamp(cue.start)} --> {format_srt_timestamp(cue.end)}\n{txt}\n"
        )
        idx += 1
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text("\n".join(blocks), encoding="utf-8")
    return output_path


def escape_ass_text(text: str) -> str:
    return (
        text.replace("\\", r"\\")
        .replace("{", r"\{")
        .replace("}", r"\}")
        .replace("\n", r"\N")
    )


def generate_ass_subtitle_file(
    *,
    cues: List[SubtitleCue],
    style: SubtitleStyle,
    canvas_width: int,
    canvas_height: int,
    output_path: Path,
    titles: Optional[List[TitleOverlay]] = None,
) -> Path:
    """Generate a multi-layer .ass file containing CapCut subtitles (Layer 0) and T1 Titles (Layer 1)."""
    short_edge = min(canvas_width, canvas_height)
    scale_factor = short_edge / 1080.0
    if canvas_width >= canvas_height:
        scaled_font_size = max(22, int(round(style.font_size * scale_factor)))
    else:
        scaled_font_size = max(24, int(round(style.font_size * scale_factor * 1.15)))

    primary_ass = hex_to_ass_bgr(style.primary_color, 0)
    highlight_ass = hex_to_ass_bgr(style.highlight_color, 0)
    outline_ass = hex_to_ass_bgr(style.outline_color, 0)
    shadow_ass = hex_to_ass_bgr("#000000", 96)

    if style.position == "top":
        alignment = 8
        margin_v = int(round(canvas_height * 0.08))
    elif style.position == "middle":
        alignment = 5
        margin_v = 0
    else:
        alignment = 2
        margin_v = int(round(canvas_height * 0.09))

    margin_h = int(round(canvas_width * 0.07))
    outline_px = round(style.outline_width * scale_factor, 2)
    shadow_px = round(style.shadow_depth * scale_factor, 2)
    font_name = style.font_family.replace(",", " ").strip() or "Arial"

    style_lines: List[str] = [
        f"Style: Default,{font_name},{scaled_font_size},{primary_ass},{highlight_ass},"
        f"{outline_ass},{shadow_ass},-1,0,0,0,100,100,0,0,1,{outline_px},{shadow_px},"
        f"{alignment},{margin_h},{margin_h},{margin_v},1"
    ]

    title_list = titles or []
    for t_idx, title in enumerate(title_list):
        t_font = title.font_family.replace(",", " ").strip() or "Arial"
        t_size = max(18, int(round(title.font_size * scale_factor)))
        t_primary = hex_to_ass_bgr(title.color, 0)
        bold_flag = -1 if title.bold else 0
        if title.bg_opacity > 0.02:
            # BorderStyle=3 draws an opaque/translucent box using OutlineColour + Outline padding
            ass_alpha = int(round((1.0 - max(0.0, min(1.0, title.bg_opacity))) * 255))
            box_color = hex_to_ass_bgr(title.bg_color, ass_alpha)
            box_pad = round(max(8.0, 16.0 * scale_factor), 1)
            style_lines.append(
                f"Style: Title_{t_idx},{t_font},{t_size},{t_primary},{t_primary},"
                f"{box_color},{box_color},{bold_flag},0,0,0,100,100,0,0,3,{box_pad},0,5,20,20,20,1"
            )
        else:
            t_outline = hex_to_ass_bgr("#000000", 0)
            t_out_w = round(max(1.5, 2.8 * scale_factor), 1)
            style_lines.append(
                f"Style: Title_{t_idx},{t_font},{t_size},{t_primary},{t_primary},"
                f"{t_outline},{shadow_ass},{bold_flag},0,0,0,100,100,0,0,1,{t_out_w},1.5,5,20,20,20,1"
            )

    lines: List[str] = [
        "[Script Info]",
        "Title: OmniCut Subtitles & Motion Titles",
        "ScriptType: v4.00+",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        f"PlayResX: {canvas_width}",
        f"PlayResY: {canvas_height}",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, "
        "Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        *style_lines,
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]

    for cue in sorted(cues, key=lambda c: c.start):
        if cue.end <= cue.start + 0.02 or not cue.text.strip():
            continue

        display_text = cue.text.upper() if style.uppercase else cue.text

        if style.word_highlight and cue.words:
            valid_words = [w for w in cue.words if w.word.strip()]
            if valid_words:
                for idx, w in enumerate(valid_words):
                    seg_start = cue.start if idx == 0 else max(cue.start, w.start)
                    seg_end = (
                        cue.end
                        if idx == len(valid_words) - 1
                        else max(seg_start + 0.02, valid_words[idx + 1].start)
                    )
                    seg_end = min(cue.end, seg_end)
                    if seg_end <= seg_start + 0.01:
                        continue

                    rendered_tokens: List[str] = []
                    for j, token_obj in enumerate(valid_words):
                        tok_raw = token_obj.word.strip()
                        if style.uppercase:
                            tok_raw = tok_raw.upper()
                        tok = escape_ass_text(tok_raw)
                        if j == idx:
                            rendered_tokens.append(
                                f"{{\\1c{highlight_ass}}}{tok}{{\\1c{primary_ass}}}"
                            )
                        else:
                            rendered_tokens.append(tok)

                    joined_line = " ".join(rendered_tokens)
                    lines.append(
                        f"Dialogue: 0,{format_ass_timestamp(seg_start)},"
                        f"{format_ass_timestamp(seg_end)},Default,,0,0,0,,{joined_line}"
                    )
                continue

        # Standard single-span subtitle line
        escaped = escape_ass_text(display_text.strip())
        lines.append(
            f"Dialogue: 0,{format_ass_timestamp(cue.start)},"
            f"{format_ass_timestamp(cue.end)},Default,,0,0,0,,{escaped}"
        )

    # Layer 1: Custom Positioned Motion Title Overlays (T1 Track)
    for t_idx, title in enumerate(title_list):
        if title.duration <= 0.05 or not title.text.strip():
            continue
        t_start = max(0.0, title.timeline_start)
        t_end = t_start + title.duration
        pos_x = int(round((title.x_pct / 100.0) * canvas_width))
        pos_y = int(round((title.y_pct / 100.0) * canvas_height))
        fi_ms = max(0, int(round(min(title.fade_in, title.duration * 0.5) * 1000)))
        fo_ms = max(0, int(round(min(title.fade_out, title.duration * 0.5) * 1000)))
        raw_txt = title.text.upper() if title.uppercase else title.text
        esc_txt = escape_ass_text(raw_txt.strip())
        fad_tag = f"\\fad({fi_ms},{fo_ms})" if (fi_ms > 0 or fo_ms > 0) else ""
        lines.append(
            f"Dialogue: 1,{format_ass_timestamp(t_start)},{format_ass_timestamp(t_end)},"
            f"Title_{t_idx},,0,0,0,,{{\\an5\\pos({pos_x},{pos_y}){fad_tag}}}{esc_txt}"
        )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text("\n".join(lines) + "\n", encoding="utf-8-sig")
    return output_path


def _build_atempo(speed: float) -> str:
    if abs(speed - 1.0) < 0.001:
        return ""
    parts: List[str] = []
    rem = speed
    while rem > 2.0:
        parts.append("atempo=2.0")
        rem /= 2.0
    while rem < 0.5:
        parts.append("atempo=0.5")
        rem /= 0.5
    parts.append(f"atempo={rem:.4f}")
    return "," + ",".join(parts)


class TranscriberService:
    def __init__(self) -> None:
        ensure_workspace_dirs()
        self._lock = threading.RLock()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="whisper_worker")
        self._tasks: Dict[str, TranscribeTaskState] = {}
        self._models: Dict[str, Tuple[object, str]] = {}

    def is_available(self) -> bool:
        return importlib.util.find_spec("faster_whisper") is not None

    def list_tasks(self) -> List[TranscribeTaskState]:
        with self._lock:
            return sorted(self._tasks.values(), key=lambda t: t.created_at, reverse=True)

    def _emit_task(self, task: TranscribeTaskState, *, force: bool = False) -> None:
        ws_manager.broadcast_from_thread(
            {"type": "transcribe_task", "task": task.model_dump()},
            throttle_key=f"tr_{task.task_id}",
            force=force,
        )

    def _can_use_cuda(self) -> bool:
        """Verify CUDA GPU and required CTranslate2 CUDA/cuDNN 9 runtime DLLs exist before init."""
        try:
            import ctranslate2  # type: ignore

            if ctranslate2.get_cuda_device_count() <= 0:
                return False

            if os.name == "nt":
                # Also register any pip-installed nvidia-*-cu12 bin folders if present
                try:
                    import site

                    for sp in site.getsitepackages():
                        nv_root = Path(sp) / "nvidia"
                        if nv_root.is_dir():
                            for bin_dir in nv_root.glob("*/bin"):
                                os.add_dll_directory(str(bin_dir))
                                os.environ["PATH"] = f"{bin_dir};{os.environ.get('PATH', '')}"
                except Exception:
                    pass

                for required_dll in ("cublas64_12.dll", "cudnn64_9.dll", "cudnn_ops64_9.dll"):
                    try:
                        ctypes.WinDLL(required_dll)
                    except OSError:
                        logger.info(
                            "CUDA GPU present, but %s not installed; using fast int8 CPU Whisper.",
                            required_dll,
                        )
                        return False
            return True
        except Exception:
            return False

    def _get_or_load_model(self, model_size: str) -> Tuple[object, str]:
        if model_size in self._models:
            return self._models[model_size]

        from faster_whisper import WhisperModel  # type: ignore

        if self._can_use_cuda():
            try:
                model = WhisperModel(model_size, device="cuda", compute_type="float16")
                self._models[model_size] = (model, "cuda")
                return model, "cuda"
            except Exception as exc:
                logger.warning("CUDA Whisper init fallback to CPU: %s", exc)

        model = WhisperModel(model_size, device="cpu", compute_type="int8")
        self._models[model_size] = (model, "cpu")
        return model, "cpu"

    def _render_sequence_audio_wav(self, clips: List[TimelineClip], out_wav: Path) -> float:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg is required to mix sequence audio for transcription.")

        audible: List[Tuple[TimelineClip, object]] = []
        for c in clips:
            if c.muted or c.volume <= 0.001:
                continue
            asset = media_bin_service.get_asset(c.asset_id)
            if asset and asset.has_audio and asset.media_type in ("video", "audio"):
                audible.append((c, asset))

        if not audible:
            raise ValueError("No audible clips found on the timeline to transcribe.")

        total_dur = max(
            c.timeline_start + max(0.05, (c.source_end - c.source_start) / c.speed)
            for (c, _) in audible
        )

        input_args: List[str] = []
        filter_parts: List[str] = [f"anullsrc=r=16000:cl=mono:d={total_dur:.4f}[abase]"]
        mix_labels = ["[abase]"]

        for idx, (clip, asset) in enumerate(audible):
            input_args.extend(["-i", asset.file_path])
            delay_ms = max(0, int(round(clip.timeline_start * 1000.0)))
            atempo = _build_atempo(clip.speed)
            delay_str = f",adelay={delay_ms}" if delay_ms > 0 else ""
            lbl = f"a{idx}"
            filter_parts.append(
                f"[{idx}:a]atrim=start={clip.source_start:.4f}:end={clip.source_end:.4f},"
                f"asetpts=PTS-STARTPTS{atempo},volume={clip.volume:.4f},"
                f"aresample=16000,aformat=sample_fmts=fltp:channel_layouts=mono"
                f"{delay_str}[{lbl}]"
            )
            mix_labels.append(f"[{lbl}]")

        filter_parts.append(
            f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:"
            f"duration=first:dropout_transition=0:normalize=0[aout]"
        )

        cmd = [
            ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            *input_args,
            "-filter_complex",
            ";".join(filter_parts),
            "-map",
            "[aout]",
            "-t",
            f"{total_dur:.4f}",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(out_wav),
        ]
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if proc.returncode != 0 or not out_wav.is_file():
            raise RuntimeError(proc.stderr.strip() or "Failed to extract timeline audio for Whisper.")
        return total_dur

    def _extract_asset_audio_wav(self, asset_id: str, out_wav: Path) -> float:
        asset = media_bin_service.get_asset(asset_id)
        if not asset or not Path(asset.file_path).is_file():
            raise FileNotFoundError("Selected media asset was not found.")
        if not asset.has_audio:
            raise ValueError("Selected media asset does not contain an audio stream.")

        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg is not available.")

        proc = subprocess.run(
            [
                ffmpeg_path,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                asset.file_path,
                "-vn",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-c:a",
                "pcm_s16le",
                str(out_wav),
            ],
            capture_output=True,
            text=True,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if proc.returncode != 0 or not out_wav.is_file():
            raise RuntimeError(proc.stderr.strip() or "Failed to decode audio stream.")
        return max(0.1, asset.duration)

    def start_transcription(self, req: TranscribeRequest) -> TranscribeTaskState:
        if not self.is_available():
            raise RuntimeError("faster-whisper is not installed in the backend environment.")
        if not req.asset_id and not req.clips:
            raise ValueError("Provide either an asset_id or timeline clips to transcribe.")

        task_id = uuid.uuid4().hex[:12]
        task = TranscribeTaskState(
            task_id=task_id,
            status="queued",
            progress=0.0,
            stage_text="Queued for transcription",
            created_at=time.time(),
        )
        with self._lock:
            self._tasks[task_id] = task

        self._emit_task(task, force=True)
        self._executor.submit(self._run_worker, task_id, req)
        return task

    def _group_words_into_cues(
        self,
        all_words: List[SubtitleWord],
        max_words: int,
    ) -> List[SubtitleCue]:
        cues: List[SubtitleCue] = []
        bucket: List[SubtitleWord] = []

        def flush_bucket() -> None:
            if not bucket:
                return
            start_t = round(max(0.0, bucket[0].start), 3)
            end_t = round(max(start_t + 0.15, bucket[-1].end), 3)
            text = " ".join(w.word.strip() for w in bucket if w.word.strip()).strip()
            if text:
                cues.append(
                    SubtitleCue(
                        id=f"sub_{uuid.uuid4().hex[:8]}",
                        start=start_t,
                        end=end_t,
                        text=text,
                        words=list(bucket),
                    )
                )
            bucket.clear()

        for w in all_words:
            tok = w.word.strip()
            if not tok:
                continue
            if bucket:
                pause = w.start - bucket[-1].end
                if pause > 0.55:
                    flush_bucket()

            bucket.append(SubtitleWord(word=tok, start=round(w.start, 3), end=round(w.end, 3)))
            ends_sentence = tok[-1] in ".?!;:"
            if len(bucket) >= max_words or ends_sentence:
                flush_bucket()

        flush_bucket()
        return cues

    def _run_worker(self, task_id: str, req: TranscribeRequest) -> None:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                return
            task.status = "processing"
            task.progress = 5.0
            task.stage_text = "Preparing 16kHz audio stream..."
            self._emit_task(task, force=True)

        temp_wav = TEMP_DIR / f"whisper_{task_id}.wav"
        try:
            if req.clips:
                total_dur = self._render_sequence_audio_wav(req.clips, temp_wav)
            else:
                assert req.asset_id is not None
                total_dur = self._extract_asset_audio_wav(req.asset_id, temp_wav)

            task.progress = 15.0
            task.stage_text = f"Loading faster-whisper ({req.model_size})..."
            self._emit_task(task, force=True)

            model, device = self._get_or_load_model(req.model_size)
            task.device = device
            task.progress = 25.0
            task.stage_text = f"Transcribing speech ({device.upper()})..."
            self._emit_task(task, force=True)

            import numpy as np  # type: ignore

            with wave.open(str(temp_wav), "rb") as wf:
                pcm_bytes = wf.readframes(wf.getnframes())
            audio_16k = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0

            def _transcribe_with(m_obj):
                return m_obj.transcribe(
                    audio_16k,
                    language=req.language or None,
                    word_timestamps=True,
                    vad_filter=True,
                )

            try:
                segments_iter, info = _transcribe_with(model)
                all_words: List[SubtitleWord] = []
                fallback_cues: List[SubtitleCue] = []

                for seg in segments_iter:
                    if total_dur > 0:
                        pct = 25.0 + min(70.0, (float(seg.end) / total_dur) * 70.0)
                        task.progress = round(max(task.progress, pct), 1)
                        self._emit_task(task, force=False)

                    seg_words = getattr(seg, "words", None) or []
                    if seg_words:
                        for sw in seg_words:
                            w_txt = (sw.word or "").strip()
                            if w_txt:
                                all_words.append(
                                    SubtitleWord(
                                        word=w_txt,
                                        start=float(sw.start),
                                        end=max(float(sw.start) + 0.04, float(sw.end)),
                                    )
                                )
                    elif (seg.text or "").strip():
                        fallback_cues.append(
                            SubtitleCue(
                                id=f"sub_{uuid.uuid4().hex[:8]}",
                                start=round(float(seg.start), 3),
                                end=round(max(float(seg.start) + 0.2, float(seg.end)), 3),
                                text=seg.text.strip(),
                            )
                        )
            except RuntimeError as cuda_err:
                if device == "cuda" and ("cublas" in str(cuda_err).lower() or "cudnn" in str(cuda_err).lower()):
                    logger.warning("CUDA runtime DLL missing (%s), retrying Whisper on CPU", cuda_err)
                    from faster_whisper import WhisperModel  # type: ignore

                    cpu_model = WhisperModel(req.model_size, device="cpu", compute_type="int8")
                    self._models[req.model_size] = (cpu_model, "cpu")
                    task.device = "cpu"
                    task.stage_text = "Transcribing speech (CPU fallback)..."
                    self._emit_task(task, force=True)

                    segments_iter, info = _transcribe_with(cpu_model)
                    all_words = []
                    fallback_cues = []
                    for seg in segments_iter:
                        for sw in getattr(seg, "words", None) or []:
                            w_txt = (sw.word or "").strip()
                            if w_txt:
                                all_words.append(
                                    SubtitleWord(
                                        word=w_txt,
                                        start=float(sw.start),
                                        end=max(float(sw.start) + 0.04, float(sw.end)),
                                    )
                                )
                else:
                    raise

            cues = (
                self._group_words_into_cues(all_words, req.max_words_per_cue)
                if all_words
                else fallback_cues
            )

            task.detected_language = getattr(info, "language", None)
            task.cues = cues
            task.progress = 100.0
            task.status = "completed"
            task.stage_text = f"Generated {len(cues)} caption cues"
            self._emit_task(task, force=True)

        except Exception as exc:
            logger.exception("Transcription task %s failed", task_id)
            task.status = "error"
            task.error = str(exc)[:400]
            task.stage_text = "Transcription failed"
            self._emit_task(task, force=True)
        finally:
            if temp_wav.is_file():
                try:
                    temp_wav.unlink()
                except Exception:
                    pass


transcriber_service = TranscriberService()
