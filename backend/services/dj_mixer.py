"""DJ Studio ('DJ Place') FFmpeg Automix, Crossfade Transition & Stem Mashup Engine."""

from __future__ import annotations

import os
import re
import subprocess
import time
import uuid
from pathlib import Path
from typing import List, Tuple

from core.config import (
    EXPORTS_DIR,
    MEDIA_BIN_DIR,
    TEMP_DIR,
    detect_nvenc_support,
    resolve_ffmpeg_binaries,
)
from models.schemas import (
    DJAutoMixRequest,
    DJAutoMixResponse,
    DJDeckSpec,
    DJRemixRequest,
    DJRemixResponse,
    DJVisualizerRequest,
    DJVisualizerResponse,
    MediaAsset,
    SubtitleStyle,
    TitleOverlay,
)
from services.editor import build_atempo_chain, escape_ffmpeg_filter_path, resolve_canvas_dimensions
from services.media_bin import media_bin_service
from services.transcriber import generate_ass_subtitle_file


def build_deck_audio_chain(
    *,
    input_idx: int,
    out_label: str,
    deck: DJDeckSpec,
    asset_duration: float,
) -> Tuple[str, float]:
    """Build per-deck FFmpeg audio trim, tempo, 3-band isolator EQ, and gain stage."""
    start_s = max(0.0, min(deck.trim_start_sec, max(0.0, asset_duration - 0.1)))
    end_s = (
        min(asset_duration, deck.trim_end_sec)
        if deck.trim_end_sec is not None and deck.trim_end_sec > start_s
        else asset_duration
    )
    raw_dur = max(0.25, end_s - start_s)
    eff_dur = raw_dur / max(0.5, min(2.0, deck.tempo))

    stages: List[str] = [
        f"atrim=start={start_s:.4f}:end={end_s:.4f}",
        "asetpts=PTS-STARTPTS",
    ]

    atempo_str = build_atempo_chain(deck.tempo).lstrip(",")
    if atempo_str:
        stages.append(atempo_str)

    if abs(deck.eq_low_db) > 0.15:
        stages.append(f"bass=g={deck.eq_low_db:.2f}:f=220:w=0.6")
    if abs(deck.eq_mid_db) > 0.15:
        stages.append(f"equalizer=f=1200:t=q:w=1.0:g={deck.eq_mid_db:.2f}")
    if abs(deck.eq_high_db) > 0.15:
        stages.append(f"treble=g={deck.eq_high_db:.2f}:f=4200:w=0.6")

    if abs(deck.volume - 1.0) > 0.01:
        stages.append(f"volume={deck.volume:.3f}")

    stages.append("aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo")
    return f"[{input_idx}:a]{','.join(stages)}[{out_label}]", eff_dur


class DJMixerService:
    def render_automix(self, req: DJAutoMixRequest) -> DJAutoMixResponse:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg binary is required for DJ Automix rendering.")

        asset_a = media_bin_service.get_asset(req.deck_a.asset_id)
        asset_b = media_bin_service.get_asset(req.deck_b.asset_id)
        if not asset_a or not Path(asset_a.file_path).is_file():
            raise FileNotFoundError("Deck A track could not be found on disk.")
        if not asset_b or not Path(asset_b.file_path).is_file():
            raise FileNotFoundError("Deck B track could not be found on disk.")
        if not asset_a.has_audio or not asset_b.has_audio:
            raise ValueError("Both Deck A and Deck B must have audio streams.")

        dur_a = max(0.5, asset_a.duration or 10.0)
        dur_b = max(0.5, asset_b.duration or 10.0)

        chain_a, eff_a = build_deck_audio_chain(
            input_idx=0,
            out_label="da",
            deck=req.deck_a,
            asset_duration=dur_a,
        )
        chain_b, eff_b = build_deck_audio_chain(
            input_idx=1,
            out_label="db",
            deck=req.deck_b,
            asset_duration=dur_b,
        )

        norm_tail = ",loudnorm=I=-14:TP=-1.2:LRA=11" if req.normalize_loudness else ""

        if req.mix_mode == "mashup":
            # Layer Deck A & Deck B simultaneously (e.g. Vocals over Instrumental Beat)
            mix_stage = (
                f"[da][db]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0"
                f"{norm_tail}[aout]"
            )
            est_total = max(eff_a, eff_b)
        else:
            # Seamless Equal-Power DJ Crossfade Transition from Deck A -> Deck B
            xfade_d = min(req.crossfade_sec, eff_a * 0.48, eff_b * 0.48)
            if xfade_d >= 0.25:
                mix_stage = f"[da][db]acrossfade=d={xfade_d:.3f}:c1=qsin:c2=qsin{norm_tail}[aout]"
                est_total = max(0.25, eff_a + eff_b - xfade_d)
            else:
                mix_stage = f"[da][db]concat=n=2:v=0:a=1{norm_tail}[aout]"
                est_total = eff_a + eff_b

        filter_complex = f"{chain_a};{chain_b};{mix_stage}"

        out_dir = (EXPORTS_DIR / "dj_mixes").resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        safe_stem = re.sub(r'[<>:"/\\|?*]', "_", req.mix_name)[:60].strip() or "DJ_Mix"
        stamp = time.strftime("%Y%m%d_%H%M%S")
        uid = uuid.uuid4().hex[:4]
        ext = req.output_format
        out_file = out_dir / f"{safe_stem}_{req.mix_mode}_{stamp}_{uid}.{ext}"

        codec_args = (
            ["-c:a", "libmp3lame", "-b:a", "320k"]
            if ext == "mp3"
            else ["-c:a", "pcm_s16le", "-ar", "48000"]
        )

        cmd = [
            ffmpeg_path,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            asset_a.file_path,
            "-i",
            asset_b.file_path,
            "-filter_complex",
            filter_complex,
            "-map",
            "[aout]",
            *codec_args,
            str(out_file),
        ]

        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=180,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if proc.returncode != 0 or not out_file.is_file():
            raise RuntimeError(proc.stderr.strip() or "DJ Automix FFmpeg render failed.")

        registered_asset = None
        if req.import_to_bin:
            registered_asset = media_bin_service.register_file(
                out_file,
                name=f"DJ {req.mix_mode.title()} · {safe_stem}.{ext}",
                copy_to_workspace=False,
            )

        return DJAutoMixResponse(
            output_path=str(out_file),
            duration_sec=round(
                registered_asset.duration if registered_asset and registered_asset.duration > 0 else est_total,
                2,
            ),
            mix_mode=req.mix_mode,
            asset=registered_asset,
        )

    def save_live_dj_recording(self, raw_bytes: bytes, raw_ext: str) -> MediaAsset:
        """Normalize a live Web Audio DJ set recording into 48kHz stereo PCM WAV in Media Bin."""
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg is required to master live DJ recordings.")

        dj_dir = MEDIA_BIN_DIR / "dj_sets"
        dj_dir.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d_%H%M%S")
        uid = uuid.uuid4().hex[:5]
        raw_tmp = TEMP_DIR / f"dj_raw_{uid}{raw_ext}"
        out_wav = dj_dir / f"DJ_LiveSet_{stamp}_{uid}.wav"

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
                raise RuntimeError(proc.stderr.strip() or "Failed to transcode live DJ set.")

            return media_bin_service.register_file(
                out_wav,
                name=f"DJ Live Set {stamp}.wav",
                copy_to_workspace=False,
            )
        finally:
            if raw_tmp.is_file():
                try:
                    raw_tmp.unlink()
                except Exception:
                    pass

    def render_visualizer_video(self, req: DJVisualizerRequest) -> DJVisualizerResponse:
        """Render an audio track or DJ set into an MP4 Spectrum / Waveform Visualizer Video."""
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg is required to render DJ Visualizer videos.")

        audio_asset = media_bin_service.get_asset(req.asset_id)
        if not audio_asset or not Path(audio_asset.file_path).is_file():
            raise FileNotFoundError("Selected audio track could not be found on disk.")
        if not audio_asset.has_audio:
            raise ValueError("Selected media asset does not contain an audio stream.")

        dur = max(0.5, audio_asset.duration or 10.0)
        width, height = resolve_canvas_dimensions(req.aspect_ratio, req.resolution)
        hex_clean = re.sub(r"[^0-9a-fA-F]", "", req.accent_color or "06b6d4")
        if len(hex_clean) != 6:
            hex_clean = "06b6d4"

        viz_h = max(180, int(round(height * 0.42)))
        viz_h += viz_h % 2

        out_dir = (EXPORTS_DIR / "dj_visualizers").resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        safe_stem = re.sub(r'[<>:"/\\|?*]', "_", Path(audio_asset.name).stem)[:48].strip() or "Visualizer"
        stamp = time.strftime("%Y%m%d_%H%M%S")
        uid = uuid.uuid4().hex[:4]
        out_mp4 = out_dir / f"Visualizer_{safe_stem}_{stamp}_{uid}.mp4"
        ass_tmp = TEMP_DIR / f"viz_title_{uid}.ass"

        bg_asset = (
            media_bin_service.get_asset(req.bg_image_asset_id)
            if req.bg_image_asset_id
            else None
        )
        has_bg_img = bool(
            bg_asset
            and bg_asset.media_type == "image"
            and Path(bg_asset.file_path).is_file()
        )

        input_args: List[str] = ["-i", audio_asset.file_path]
        filter_parts: List[str] = []

        if has_bg_img and bg_asset:
            input_args.extend(["-loop", "1", "-t", f"{dur:.4f}", "-i", bg_asset.file_path])
            filter_parts.append(
                f"[1:v]scale={width}:{height}:force_original_aspect_ratio=increase,"
                f"crop={width}:{height},gblur=sigma=18,eq=brightness=-0.28:saturation=1.15,"
                f"fps=30,format=yuv420p[vbg]"
            )
        else:
            filter_parts.append(f"color=c=0x0b0e14:s={width}x{height}:r=30:d={dur:.4f}[vbg]")

        if req.style == "center_wave":
            filter_parts.append(
                f"[0:a]showwaves=s={width}x{viz_h}:mode=cline:rate=30:scale=sqrt:"
                f"colors=0x{hex_clean},format=rgba,colorkey=0x000000:0.04:0.05[vviz]"
            )
            overlay_y = "(H-h)/2"
        elif req.style == "vectorscope":
            scope_sz = min(width, height, int(round(min(width, height) * 0.68)))
            scope_sz += scope_sz % 2
            filter_parts.append(
                f"[0:a]avectorscope=s={scope_sz}x{scope_sz}:rate=30:zoom=1.3,"
                f"format=rgba,colorkey=0x000000:0.05:0.06[vviz]"
            )
            overlay_y = "(H-h)/2"
        else:
            filter_parts.append(
                f"[0:a]showfreqs=s={width}x{viz_h}:mode=bar:ascale=log:fscale=log:"
                f"colors=0x{hex_clean},fps=30,format=rgba,colorkey=0x000000:0.04:0.05[vviz]"
            )
            overlay_y = "H-h-40"

        filter_parts.append(
            f"[vbg][vviz]overlay=x=(W-w)/2:y={overlay_y}:format=auto,format=yuv420p[vcomp]"
        )
        last_v = "vcomp"

        title_clean = (req.title_text or "").strip()
        if title_clean:
            generate_ass_subtitle_file(
                cues=[],
                style=SubtitleStyle(),
                canvas_width=width,
                canvas_height=height,
                output_path=ass_tmp,
                titles=[
                    TitleOverlay(
                        id="viz_ttl",
                        text=title_clean,
                        timeline_start=0.0,
                        duration=dur,
                        x_pct=50.0,
                        y_pct=16.0,
                        font_family="Segoe UI",
                        font_size=54,
                        color="#ffffff",
                        bg_color="#000000",
                        bg_opacity=0.45,
                        bold=True,
                        uppercase=True,
                        fade_in=0.5,
                        fade_out=0.5,
                    )
                ],
            )
            escaped_ass = escape_ffmpeg_filter_path(ass_tmp)
            filter_parts.append(f"[{last_v}]ass=filename='{escaped_ass}'[vout]")
            last_v = "vout"

        filter_complex = ";".join(filter_parts)
        use_nvenc = detect_nvenc_support(ffmpeg_path)

        def _build_cmd(nvenc: bool) -> List[str]:
            v_enc = (
                ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", "21", "-pix_fmt", "yuv420p"]
                if nvenc
                else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p"]
            )
            return [
                ffmpeg_path,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                *input_args,
                "-filter_complex",
                filter_complex,
                "-map",
                f"[{last_v}]",
                "-map",
                "0:a",
                "-t",
                f"{dur:.4f}",
                *v_enc,
                "-c:a",
                "aac",
                "-b:a",
                "192k",
                "-movflags",
                "+faststart",
                str(out_mp4),
            ]

        try:
            proc = subprocess.run(
                _build_cmd(use_nvenc),
                capture_output=True,
                text=True,
                timeout=240,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
            if proc.returncode != 0 and use_nvenc:
                proc = subprocess.run(
                    _build_cmd(False),
                    capture_output=True,
                    text=True,
                    timeout=240,
                    creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
                )
            if proc.returncode != 0 or not out_mp4.is_file():
                raise RuntimeError(proc.stderr.strip() or "Failed to render Visualizer MP4.")

            reg_asset = None
            if req.import_to_bin:
                reg_asset = media_bin_service.register_file(
                    out_mp4,
                    name=f"Visualizer · {safe_stem}.mp4",
                    copy_to_workspace=False,
                )

            return DJVisualizerResponse(
                output_path=str(out_mp4),
                duration_sec=round(dur, 2),
                style=req.style,
                asset=reg_asset,
            )
        finally:
            if ass_tmp.is_file():
                try:
                    ass_tmp.unlink()
                except Exception:
                    pass

    def render_remix_fx(self, req: DJRemixRequest) -> DJRemixResponse:
        """Render Slowed+Reverb, Nightcore, Bass-Boost, Vocal Echo, or Semitone Key-Shifted Remix."""
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            raise RuntimeError("FFmpeg is required for DJ Remix FX rendering.")

        src_asset = media_bin_service.get_asset(req.asset_id)
        if not src_asset or not Path(src_asset.file_path).is_file():
            raise FileNotFoundError("Selected track could not be found on disk.")
        if not src_asset.has_audio:
            raise ValueError("Selected media asset has no audio stream.")

        orig_dur = max(0.5, src_asset.duration or 10.0)
        chain: List[str] = ["aresample=48000"]

        if req.style == "slowed_reverb":
            ratio = 2.0 ** (-2.5 / 12.0)  # ~0.865x natural tape slow + pitch drop
            chain.append(f"asetrate=48000*{ratio:.5f},aresample=48000")
            chain.append("bass=g=2.5:f=120:w=0.6")
            chain.append("aecho=0.8:0.88:55|115:0.34|0.22")
            est_dur = orig_dur / ratio
            label_tag = "Slowed+Reverb"
        elif req.style == "nightcore":
            ratio = 2.0 ** (3.5 / 12.0)  # ~1.224x pitch + energetic speed boost
            chain.append(f"asetrate=48000*{ratio:.5f},aresample=48000")
            chain.append("treble=g=2.0:f=5000:w=0.6")
            est_dur = orig_dur / ratio
            label_tag = "Nightcore"
        elif req.style == "bass_boost":
            chain.append("bass=g=8.0:f=110:w=0.5")
            est_dur = orig_dur
            label_tag = "BassBoost"
        elif req.style == "vocal_echo":
            chain.append("aecho=0.8:0.86:220|440:0.32|0.18")
            est_dur = orig_dur
            label_tag = "DubEcho"
        else:
            # Independent Semitone Key Transpose + Tempo + Reverb + Bass
            pitch_ratio = 2.0 ** (req.pitch_semitones / 12.0)
            tempo_comp = req.speed / pitch_ratio
            if abs(req.pitch_semitones) > 0.05:
                chain.append(f"asetrate=48000*{pitch_ratio:.5f},aresample=48000")
            atempo_str = build_atempo_chain(tempo_comp).lstrip(",")
            if atempo_str:
                chain.append(atempo_str)
            if abs(req.bass_boost_db) > 0.15:
                chain.append(f"bass=g={req.bass_boost_db:.2f}:f=115:w=0.6")
            if req.reverb_amount > 0.03:
                d1 = round(min(0.75, req.reverb_amount), 2)
                d2 = round(min(0.55, req.reverb_amount * 0.62), 2)
                chain.append(f"aecho=0.8:0.88:60|125:{d1}|{d2}")
            est_dur = orig_dur / max(0.5, req.speed)
            st_lbl = f"{req.pitch_semitones:+.0f}st"
            label_tag = f"KeyShift_{st_lbl}"

        chain.append("loudnorm=I=-14:TP=-1.2:LRA=11")
        af_str = ",".join(chain)

        out_dir = (EXPORTS_DIR / "dj_remixes").resolve()
        out_dir.mkdir(parents=True, exist_ok=True)
        safe_stem = re.sub(r'[<>:"/\\|?*]', "_", Path(src_asset.name).stem)[:46].strip() or "Track"
        stamp = time.strftime("%Y%m%d_%H%M%S")
        uid = uuid.uuid4().hex[:4]
        ext = req.output_format
        out_file = out_dir / f"{safe_stem}_{label_tag}_{stamp}_{uid}.{ext}"

        codec_args = (
            ["-c:a", "libmp3lame", "-b:a", "320k"]
            if ext == "mp3"
            else ["-c:a", "pcm_s16le", "-ar", "48000"]
        )

        proc = subprocess.run(
            [
                ffmpeg_path,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                src_asset.file_path,
                "-vn",
                "-af",
                af_str,
                *codec_args,
                str(out_file),
            ],
            capture_output=True,
            text=True,
            timeout=180,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        if proc.returncode != 0 or not out_file.is_file():
            raise RuntimeError(proc.stderr.strip() or "Failed to render DJ Remix FX.")

        reg_asset = None
        if req.import_to_bin:
            reg_asset = media_bin_service.register_file(
                out_file,
                name=f"{label_tag} · {safe_stem}.{ext}",
                copy_to_workspace=False,
            )

        return DJRemixResponse(
            output_path=str(out_file),
            duration_sec=round(
                reg_asset.duration if reg_asset and reg_asset.duration > 0 else est_dur,
                2,
            ),
            style=req.style,
            asset=reg_asset,
        )


dj_mixer_service = DJMixerService()
