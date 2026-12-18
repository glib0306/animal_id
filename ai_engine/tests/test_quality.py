"""Unit tests for image validation and quality (no models needed).

Run from the ai_engine folder:  python -I -m unittest discover -s tests -t .
"""
import os
import sys
import unittest

import cv2
import numpy as np

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))
from abis_ai import quality  # noqa: E402


def encode(img):
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def textured(h=480, w=640, seed=0):
    rng = np.random.RandomState(seed)
    return (rng.rand(h, w, 3) * 200 + 25).astype(np.uint8)


class QualityTests(unittest.TestCase):
    def test_rejects_non_images(self):
        with self.assertRaises(quality.ImageError):
            quality.decode(b"not an image")
        with self.assertRaises(quality.ImageError):
            quality.decode(b"")

    def test_sharp_image_passes(self):
        q = quality.assess(quality.decode(encode(textured())))
        self.assertTrue(q["ok"], q)

    def test_blurred_image_rejected(self):
        img = cv2.GaussianBlur(textured(), (41, 41), 15)
        q = quality.assess(img)
        self.assertFalse(q["ok"])
        self.assertTrue(any("blur" in p for p in q["problems"]))

    def test_dark_and_small_rejected(self):
        dark = (textured() * 0.1).astype(np.uint8)
        self.assertIn("image too dark", quality.assess(dark)["problems"])
        small = textured(80, 100)
        self.assertTrue(any("resolution" in p for p in quality.assess(small)["problems"]))

    def test_dhash_detects_near_duplicates(self):
        def structured(seed):  # large shapes like a real photo, plus fine texture
            rng = np.random.RandomState(seed)
            coarse = (rng.rand(6, 8, 3) * 255).astype(np.uint8)
            img = cv2.resize(coarse, (640, 480), interpolation=cv2.INTER_CUBIC)
            return cv2.add(img, (rng.rand(480, 640, 3) * 20).astype(np.uint8))
        a = structured(1)
        b = cv2.convertScaleAbs(a, alpha=1.05, beta=3)   # slightly brighter copy
        c = structured(2)
        ha, hb, hc = quality.dhash(a), quality.dhash(b), quality.dhash(c)
        dist = lambda x, y: bin(int(x, 16) ^ int(y, 16)).count("1")
        self.assertLessEqual(dist(ha, hb), 4)
        self.assertGreater(dist(ha, hc), 10)


if __name__ == "__main__":
    unittest.main()
