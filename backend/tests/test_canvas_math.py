"""Unit tests for canvas aspect-ratio dimension math and chained atempo audio speed filters."""

from __future__ import annotations

import unittest

from services.editor import build_atempo_chain, resolve_canvas_dimensions


class CanvasAndSpeedTests(unittest.TestCase):
    def test_landscape_1080p(self) -> None:
        self.assertEqual(resolve_canvas_dimensions("16:9", "1080p"), (1920, 1080))

    def test_vertical_9_16_720p(self) -> None:
        self.assertEqual(resolve_canvas_dimensions("9:16", "720p"), (720, 1280))

    def test_square_4k(self) -> None:
        self.assertEqual(resolve_canvas_dimensions("1:1", "4k"), (2160, 2160))

    def test_atempo_unity(self) -> None:
        self.assertEqual(build_atempo_chain(1.0), "")

    def test_atempo_chained_extremes(self) -> None:
        slow = build_atempo_chain(0.25)
        self.assertIn("atempo=0.5", slow)
        fast = build_atempo_chain(4.0)
        self.assertIn("atempo=2.0", fast)


if __name__ == "__main__":
    unittest.main()
