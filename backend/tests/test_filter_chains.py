"""Unit tests for FFmpeg visual filters, Chroma Key, V2 PiP overlays, and v2.0 Media Toolkit commands."""

from __future__ import annotations

import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

from core.config import resolve_ffmpeg_binaries
from models.schemas import ExportRequest, TimelineClip, ToolkitJobRequest
from services.editor import (
    build_alpha_key_chain,
    build_pip_overlay_sub_graph,
    build_pre_transform_chain,
    build_visual_grade_chain,
    build_zoom_post_chain,
    editor_service,
)
from services.media_bin import media_bin_service
from services.toolkit import toolkit_service


class FilterChainTests(unittest.TestCase):
    def test_neutral_grade_is_empty(self) -> None:
        chain = build_visual_grade_chain("none", 0.0, 1.0, 1.0, 0.0, 0.0, 4.0)
        self.assertEqual(chain, "")

    def test_cinematic_fades_sharpen_and_alpha_fade(self) -> None:
        chain = build_visual_grade_chain(
            "cinematic",
            0.05,
            1.1,
            1.2,
            0.4,
            0.5,
            4.0,
            sharpen=0.75,
            alpha_fade=True,
        )
        self.assertIn("colorbalance", chain)
        self.assertIn("unsharp=5:5:0.75:5:5:0.0", chain)
        self.assertIn("fade=t=in:st=0:d=0.400:alpha=1", chain)
        self.assertIn("fade=t=out:st=3.500:d=0.500:alpha=1", chain)

    def test_spatial_transforms(self) -> None:
        clip = TimelineClip(
            id="c1",
            asset_id="a1",
            track="video",
            name="Test",
            source_end=3.0,
            flip_h=True,
            rotation=90,
            zoom=1.2,
        )
        orient = build_pre_transform_chain(clip)
        self.assertIn("hflip", orient)
        self.assertIn("transpose=1", orient)
        zoom_str = build_zoom_post_chain(clip.zoom, 1920, 1080)
        self.assertIn("crop=1920:1080", zoom_str)

    def test_chroma_key_and_opacity_chain(self) -> None:
        clip = TimelineClip(
            id="c2",
            asset_id="a1",
            track="overlay",
            name="GreenScreenCam",
            source_end=4.0,
            opacity=0.85,
            chroma_key_enabled=True,
            chroma_key_color="#00FF00",
            chroma_key_similarity=0.30,
            chroma_key_blend=0.10,
            pip_scale=0.35,
        )
        alpha = build_alpha_key_chain(clip)
        self.assertIn("format=rgba", alpha)
        self.assertIn("colorkey=0x00FF00:0.300:0.100", alpha)
        self.assertIn("colorchannelmixer=aa=0.850", alpha)

        pip_graph = build_pip_overlay_sub_graph(
            in_label="vpre1",
            out_label="vc1",
            clip=clip,
            canvas_width=1920,
            canvas_height=1080,
            extra_grade="",
            alpha_chain=alpha,
            t_start=1.5,
        )
        self.assertIn("scale=672:378:force_original_aspect_ratio=decrease", pip_graph)
        self.assertIn("colorkey=0x00FF00", pip_graph)

    def test_toolkit_command_builders(self) -> None:
        dummy_src = Path("sample.mp4")
        dummy_out = Path(".")

        comp_req = ToolkitJobRequest(
            tool="compress",
            compress_mode="target_mb",
            target_size_mb=10.0,
        )
        cmd, out_file, exp_dur, _ = toolkit_service._build_tool_command(
            ffmpeg_path="ffmpeg",
            use_nvenc=False,
            req=comp_req,
            src_path=dummy_src,
            out_dir=dummy_out,
            duration=20.0,
            has_video=True,
            has_audio=True,
        )
        self.assertEqual(out_file.suffix, ".mp4")
        self.assertEqual(exp_dur, 20.0)
        self.assertIn("-maxrate", cmd)

        sheet_req = ToolkitJobRequest(tool="contact_sheet", grid_cols=3, grid_rows=3)
        cmd_sheet, out_sheet, _, _ = toolkit_service._build_tool_command(
            ffmpeg_path="ffmpeg",
            use_nvenc=False,
            req=sheet_req,
            src_path=dummy_src,
            out_dir=dummy_out,
            duration=12.0,
            has_video=True,
            has_audio=False,
        )
        self.assertEqual(out_sheet.suffix, ".png")
        self.assertTrue(any("tile=3x3" in arg for arg in cmd_sheet))

    def test_v25_transitions_merge_and_watermark_end_to_end(self) -> None:
        ffmpeg_path, _ = resolve_ffmpeg_binaries()
        if not ffmpeg_path:
            self.skipTest("FFmpeg not installed")

        with tempfile.TemporaryDirectory(prefix="omnicut_v25_test_") as tmp:
            tmp_dir = Path(tmp)
            clip1 = tmp_dir / "shot1.mp4"
            clip2 = tmp_dir / "shot2.mp4"

            for out_p, col in [(clip1, "0x991b1b"), (clip2, "0x1d4ed8")]:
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
                        f"color=c={col}:s=640x360:r=30:d=1.4",
                        "-f",
                        "lavfi",
                        "-i",
                        "sine=frequency=440:duration=1.4",
                        "-c:v",
                        "libx264",
                        "-pix_fmt",
                        "yuv420p",
                        "-c:a",
                        "aac",
                        str(out_p),
                    ],
                    check=True,
                )

            a1 = media_bin_service.register_file(clip1, copy_to_workspace=False)
            a2 = media_bin_service.register_file(clip2, copy_to_workspace=False)

            try:
                # 1. Verify V1 Cross-Dissolve + Slide-Left Transition Export
                exp = editor_service.start_export(
                    ExportRequest(
                        project_name="Transitions_V25",
                        export_format="mp4_h264",
                        aspect_ratio="16:9",
                        framing_mode="fit",
                        resolution="720p",
                        fps=30,
                        output_dir=str(tmp_dir),
                        clips=[
                            TimelineClip(
                                id="s1",
                                asset_id=a1.id,
                                track="video",
                                name="Shot1",
                                timeline_start=0.0,
                                source_end=1.2,
                            ),
                            TimelineClip(
                                id="s2",
                                asset_id=a2.id,
                                track="video",
                                name="Shot2",
                                timeline_start=1.2,
                                source_end=1.2,
                                transition_in="dissolve",
                                transition_duration=0.4,
                            ),
                            TimelineClip(
                                id="s3",
                                asset_id=a1.id,
                                track="video",
                                name="Shot3",
                                timeline_start=2.4,
                                source_end=1.2,
                                transition_in="slide_left",
                                transition_duration=0.4,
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

                # 2. Verify Toolkit Tool 09 (Multi-Clip Merger) & Tool 10 (Brand Watermark)
                for req in [
                    ToolkitJobRequest(
                        tool="merge_clips",
                        merge_asset_ids=[a1.id, a2.id],
                        output_dir=str(tmp_dir),
                        import_to_bin=False,
                    ),
                    ToolkitJobRequest(
                        tool="watermark",
                        asset_id=a1.id,
                        watermark_text="@OMNICUT",
                        watermark_position="bottom_right",
                        output_dir=str(tmp_dir),
                        import_to_bin=False,
                    ),
                ]:
                    tk = toolkit_service.start_job(req)
                    done_tk = tk
                    for _ in range(120):
                        done_tk = next(
                            t for t in toolkit_service.list_tasks() if t.task_id == tk.task_id
                        )
                        if done_tk.status in ("completed", "error", "cancelled"):
                            break
                        time.sleep(0.25)
                    self.assertEqual(done_tk.status, "completed", done_tk.error)
                    self.assertTrue(done_tk.output_path and os.path.isfile(done_tk.output_path))
            finally:
                media_bin_service.remove_asset(a1.id)
                media_bin_service.remove_asset(a2.id)


if __name__ == "__main__":
    unittest.main()
