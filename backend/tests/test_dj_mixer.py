"""Unit and FFmpeg integration tests for DJ Studio Automix, MP4 Visualizer, Beat Detection & Auto-Ducking."""

from __future__ import annotations

import os
import subprocess
import tempfile
import time
import unittest
import wave
from pathlib import Path

import numpy as np

from core.config import resolve_ffmpeg_binaries
from models.schemas import (
    BeatDetectRequest,
    DJAutoMixRequest,
    DJDeckSpec,
    DJRemixRequest,
    DJVisualizerRequest,
    ExportRequest,
    GenerateSfxRequest,
    TimelineClip,
)
from services.dj_mixer import build_deck_audio_chain, dj_mixer_service
from services.editor import editor_service
from services.media_bin import media_bin_service


class DJMixerAndV22Tests(unittest.TestCase):
    def test_build_deck_audio_chain_eq_and_tempo(self) -> None:
        spec = DJDeckSpec(
            asset_id="a1",
            trim_start_sec=1.0,
            trim_end_sec=9.0,
            tempo=1.10,
            volume=0.95,
            eq_low_db=-12.0,
            eq_mid_db=2.5,
            eq_high_db=4.0,
        )
        chain, eff_dur = build_deck_audio_chain(
            input_idx=0,
            out_label="da",
            deck=spec,
            asset_duration=15.0,
        )
        self.assertAlmostEqual(eff_dur, 8.0 / 1.10, places=3)
        self.assertIn("atempo=1.1000", chain)
        self.assertIn("bass=g=-12.00", chain)
        self.assertIn("equalizer=f=1200", chain)
        self.assertIn("treble=g=4.00", chain)
        self.assertIn("volume=0.950", chain)

    def test_dj_automix_visualizer_beats_and_sidechain_ducking(self) -> None:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            self.skipTest("FFmpeg not installed")

        with tempfile.TemporaryDirectory(prefix="omnicut_v22_test_") as tmp:
            tmp_dir = Path(tmp)
            track_a = tmp_dir / "beat_120bpm.wav"
            track_b = tmp_dir / "voice_tone.wav"
            vid_v1 = tmp_dir / "video_v1.mp4"

            # Synthesize an exact 120 BPM percussive click/kick track (beat every 0.50s over 4.0s)
            sr = 16000
            dur_s = 4.0
            t = np.linspace(0, dur_s, int(sr * dur_s), endpoint=False)
            sig = np.zeros_like(t)
            for beat_t in np.arange(0.25, dur_s, 0.50):
                mask = (t >= beat_t) & (t < beat_t + 0.06)
                env = np.exp(-((t[mask] - beat_t) / 0.015))
                sig[mask] += 0.85 * np.sin(2 * np.pi * 110 * (t[mask] - beat_t)) * env
            pcm16 = np.clip(sig * 32767, -32768, 32767).astype(np.int16)
            with wave.open(str(track_a), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes(pcm16.tobytes())

            subprocess.run(
                [
                    ffmpeg_path,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=520:duration=3.0",
                    "-ac",
                    "2",
                    "-ar",
                    "48000",
                    str(track_b),
                ],
                check=True,
            )

            subprocess.run(
                [
                    ffmpeg_path,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=0x1e293b:s=640x360:r=30:d=3.0",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    str(vid_v1),
                ],
                check=True,
            )

            asset_a = media_bin_service.register_file(track_a, copy_to_workspace=False)
            asset_b = media_bin_service.register_file(track_b, copy_to_workspace=False)
            asset_v = media_bin_service.register_file(vid_v1, copy_to_workspace=False)
            created_ids = []
            created_files = []

            try:
                # 1. Beat Detection accuracy on 120 BPM click track
                beats = editor_service.detect_audio_beats(
                    BeatDetectRequest(asset_id=asset_a.id, every_n_beats=1, max_markers=32)
                )
                self.assertGreaterEqual(beats.beat_count, 5)
                self.assertTrue(114.0 <= beats.estimated_bpm <= 126.0, f"Got {beats.estimated_bpm}")

                # 2. DJ Crossfade & Mashup Automix
                for mode in ("crossfade", "mashup"):
                    res = dj_mixer_service.render_automix(
                        DJAutoMixRequest(
                            mix_name=f"UnitTest_{mode}",
                            mix_mode=mode,
                            crossfade_sec=1.2,
                            output_format="mp3",
                            normalize_loudness=True,
                            import_to_bin=True,
                            deck_a=DJDeckSpec(asset_id=asset_a.id, tempo=1.0),
                            deck_b=DJDeckSpec(asset_id=asset_b.id, tempo=1.0),
                        )
                    )
                    self.assertTrue(os.path.isfile(res.output_path))
                    created_files.append(res.output_path)
                    if res.asset:
                        created_ids.append(res.asset.id)

                # 3. DJ MP4 Spectrum Visualizer Video
                viz = dj_mixer_service.render_visualizer_video(
                    DJVisualizerRequest(
                        asset_id=asset_a.id,
                        title_text="OMNICUT LIVE SESSION",
                        style="spectrum_bars",
                        aspect_ratio="16:9",
                        resolution="720p",
                        accent_color="#06b6d4",
                        import_to_bin=True,
                    )
                )
                self.assertTrue(os.path.isfile(viz.output_path))
                created_files.append(viz.output_path)
                if viz.asset:
                    created_ids.append(viz.asset.id)

                # 4. Editor Sidechain Auto-Ducking Export (A1 music + VO voiceover)
                exp_task = editor_service.start_export(
                    ExportRequest(
                        project_name="Sidechain_Duck_Test",
                        export_format="mp4_h264",
                        aspect_ratio="16:9",
                        framing_mode="fit",
                        resolution="720p",
                        fps=30,
                        output_dir=str(tmp_dir),
                        auto_duck_music=True,
                        clips=[
                            TimelineClip(
                                id="cv1",
                                asset_id=asset_v.id,
                                track="video",
                                name="MainVid",
                                source_end=2.5,
                            ),
                            TimelineClip(
                                id="ca1",
                                asset_id=asset_a.id,
                                track="audio",
                                name="MusicBGM",
                                source_end=2.5,
                            ),
                            TimelineClip(
                                id="cvo",
                                asset_id=asset_b.id,
                                track="voiceover",
                                name="VoiceVO",
                                timeline_start=0.5,
                                source_end=1.5,
                            ),
                        ],
                    )
                )
                deadline = time.time() + 40.0
                done_exp = exp_task
                while time.time() < deadline:
                    done_exp = next(
                        t for t in editor_service.list_export_tasks() if t.task_id == exp_task.task_id
                    )
                    if done_exp.status in ("completed", "error", "cancelled"):
                        break
                    time.sleep(0.25)
                self.assertEqual(done_exp.status, "completed", done_exp.error)
                self.assertTrue(done_exp.output_path and os.path.isfile(done_exp.output_path))

            finally:
                for aid in [asset_a.id, asset_b.id, asset_v.id, *created_ids]:
                    media_bin_service.remove_asset(aid)
                for fp in created_files:
                    if os.path.isfile(fp):
                        try:
                            os.unlink(fp)
                        except Exception:
                            pass

    def test_v30_sfx_remix_motion_blur_and_range_export(self) -> None:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            self.skipTest("FFmpeg not installed")

        sfx_asset = editor_service.generate_procedural_sfx(
            GenerateSfxRequest(preset="whoosh_transition", duration_sec=1.5)
        )
        created_ids = [sfx_asset.id]
        created_files = [sfx_asset.file_path]

        with tempfile.TemporaryDirectory(prefix="omnicut_v30_test_") as tmp:
            tmp_dir = Path(tmp)
            vid_v1 = tmp_dir / "motion_blur_src.mp4"
            subprocess.run(
                [
                    ffmpeg_path,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc=s=640x360:r=30:d=2.4",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    str(vid_v1),
                ],
                check=True,
            )
            vid_asset = media_bin_service.register_file(vid_v1, copy_to_workspace=False)
            created_ids.append(vid_asset.id)

            try:
                self.assertTrue(os.path.isfile(sfx_asset.file_path))

                # Verify Slowed+Reverb & Custom Key-Shift Remixes
                for rx_req in [
                    DJRemixRequest(asset_id=sfx_asset.id, style="slowed_reverb"),
                    DJRemixRequest(
                        asset_id=sfx_asset.id,
                        style="custom",
                        pitch_semitones=3.0,
                        speed=1.0,
                    ),
                ]:
                    rx = dj_mixer_service.render_remix_fx(rx_req)
                    self.assertTrue(os.path.isfile(rx.output_path))
                    created_files.append(rx.output_path)
                    if rx.asset:
                        created_ids.append(rx.asset.id)

                # Verify Ken Burns Motion + Gaussian Privacy Blur Box + In/Out Sub-Sequence Range Export
                exp = editor_service.start_export(
                    ExportRequest(
                        project_name="V30_Motion_Blur_Range",
                        export_format="mp4_h264",
                        aspect_ratio="16:9",
                        framing_mode="fit",
                        resolution="720p",
                        fps=30,
                        output_dir=str(tmp_dir),
                        range_start_sec=0.3,
                        range_end_sec=1.6,
                        clips=[
                            TimelineClip(
                                id="cm1",
                                asset_id=vid_asset.id,
                                track="video",
                                name="MotionBlurShot",
                                source_end=2.2,
                                motion_preset="zoom_in",
                                blur_region_enabled=True,
                                blur_x_pct=50.0,
                                blur_y_pct=50.0,
                                blur_w_pct=30.0,
                                blur_h_pct=20.0,
                            ),
                            TimelineClip(
                                id="csfx",
                                asset_id=sfx_asset.id,
                                track="audio",
                                name="Whoosh",
                                timeline_start=0.2,
                                source_end=1.2,
                            ),
                        ],
                    )
                )
                done_exp = exp
                for _ in range(120):
                    done_exp = next(
                        t for t in editor_service.list_export_tasks() if t.task_id == exp.task_id
                    )
                    if done_exp.status in ("completed", "error", "cancelled"):
                        break
                    time.sleep(0.25)
                self.assertEqual(done_exp.status, "completed", done_exp.error)
                self.assertTrue(done_exp.output_path and os.path.isfile(done_exp.output_path))
            finally:
                for aid in created_ids:
                    media_bin_service.remove_asset(aid)
                for fp in created_files:
                    if os.path.isfile(fp):
                        try:
                            os.unlink(fp)
                        except Exception:
                            pass


if __name__ == "__main__":
    unittest.main()
