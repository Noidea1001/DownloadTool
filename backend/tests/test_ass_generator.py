"""Unit tests for multi-layer .ASS and .SRT subtitle & motion title generation."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from models.schemas import SubtitleCue, SubtitleStyle, SubtitleWord, TitleOverlay
from services.transcriber import (
    generate_ass_subtitle_file,
    generate_srt_subtitle_file,
    hex_to_ass_bgr,
)


class SubtitleGeneratorTests(unittest.TestCase):
    def test_hex_to_ass_bgr(self) -> None:
        self.assertEqual(hex_to_ass_bgr("#38bdf8", 0), "&H00F8BD38")

    def test_ass_and_srt_generation(self) -> None:
        cues = [
            SubtitleCue(
                id="s1",
                start=0.0,
                end=1.2,
                text="Hello Studio",
                words=[
                    SubtitleWord(word="Hello", start=0.0, end=0.5),
                    SubtitleWord(word="Studio", start=0.5, end=1.2),
                ],
            )
        ]
        titles = [
            TitleOverlay(
                id="t1",
                text="HEADLINE",
                timeline_start=0.2,
                duration=2.0,
                x_pct=50.0,
                y_pct=20.0,
            )
        ]
        with tempfile.TemporaryDirectory() as tmp:
            ass_path = Path(tmp) / "out.ass"
            srt_path = Path(tmp) / "out.srt"
            generate_ass_subtitle_file(
                cues=cues,
                style=SubtitleStyle(),
                canvas_width=1080,
                canvas_height=1920,
                output_path=ass_path,
                titles=titles,
            )
            generate_srt_subtitle_file(cues, False, srt_path)

            ass_txt = ass_path.read_text(encoding="utf-8-sig")
            srt_txt = srt_path.read_text(encoding="utf-8")
            self.assertIn("Title_0", ass_txt)
            self.assertIn("\\pos(540,384)", ass_txt)
            self.assertIn("00:00:00,000 --> 00:00:01,200", srt_txt)


if __name__ == "__main__":
    unittest.main()
