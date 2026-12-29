"""Unit tests for FFmpeg visual filter presets, color grading chains, and spatial transforms."""

from __future__ import annotations

import unittest

from models.schemas import TimelineClip
from services.editor import (
    build_pre_transform_chain,
    build_visual_grade_chain,
    build_zoom_post_chain,
)


class FilterChainTests(unittest.TestCase):
    def test_neutral_grade_is_empty(self) -> None:
        chain = build_visual_grade_chain("none", 0.0, 1.0, 1.0, 0.0, 0.0, 4.0)
        self.assertEqual(chain, "")

    def test_cinematic_and_fades(self) -> None:
        chain = build_visual_grade_chain("cinematic", 0.05, 1.1, 1.2, 0.4, 0.5, 4.0)
        self.assertIn("colorbalance", chain)
        self.assertIn("fade=t=in:st=0:d=0.400", chain)
        self.assertIn("fade=t=out:st=3.500:d=0.500", chain)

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


if __name__ == "__main__":
    unittest.main()
