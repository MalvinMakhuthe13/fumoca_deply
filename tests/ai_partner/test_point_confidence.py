"""Tests for non-destructive COLMAP point confidence scoring."""
import importlib.util
import unittest
import struct
import tempfile
from pathlib import Path
import numpy as np

MODULE = (
    Path(__file__).resolve().parents[2]
    / "engine-next" / "reconstruction" / "ai_partner" / "point_confidence.py"
)
SPEC = importlib.util.spec_from_file_location("point_confidence", MODULE)
CONF = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(CONF)


class PointConfidenceTests(unittest.TestCase):
    def test_more_track_support_increases_weight(self):
        weights = CONF.point_confidence_weights([2, 3, 6], [0, 0, 0])
        self.assertTrue(weights[0] < weights[1] < weights[2])

    def test_higher_reprojection_error_reduces_weight(self):
        weights = CONF.point_confidence_weights([4, 4, 4], [0.1, 1.0, 3.0])
        self.assertTrue(weights[0] > weights[1] > weights[2])

    def test_parallax_increases_weight_without_hard_deletion(self):
        weights = CONF.point_confidence_weights(
            [3, 3, 3], [0, 0, 0], [0.1, 2.0, 12.0]
        )
        self.assertTrue(weights[0] < weights[1] < weights[2])
        self.assertTrue(np.all(weights > 0))

    def test_minimum_weight_preserves_weak_points(self):
        weights = CONF.point_confidence_weights([2], [100.0], [0.0])
        self.assertAlmostEqual(float(weights[0]), 0.08, places=6)

    def test_weighted_sampling_is_reproducible_and_prefers_high_weight(self):
        rng = np.random.default_rng(42)
        idx = CONF.weighted_sample_indices([0.05, 0.95], 10000, rng=rng)
        self.assertGreater(float(np.mean(idx == 1)), 0.93)

    def test_invalid_shapes_and_values_are_rejected(self):
        with self.assertRaises(ValueError):
            CONF.point_confidence_weights([2, 3], [0])
        with self.assertRaises(ValueError):
            CONF.weighted_sample_indices([1, 0], 10)

    def test_binary_images_parser_recovers_camera_centre(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "images.bin"
            with path.open("wb") as stream:
                stream.write(struct.pack("<Q", 1))
                stream.write(struct.pack("<I", 7))
                stream.write(struct.pack("<dddd", 1.0, 0.0, 0.0, 0.0))
                stream.write(struct.pack("<ddd", 1.0, 2.0, 3.0))
                stream.write(struct.pack("<I", 4))
                stream.write(b"frame_00000.jpg" + bytes([0]))
                stream.write(struct.pack("<Q", 0))

            records = CONF.parse_colmap_images_binary(path)
            self.assertEqual(len(records), 1)
            name, image_id, view, centre = records[0]
            self.assertEqual(name, "frame_00000.jpg")
            self.assertEqual(image_id, 7)
            self.assertTrue(np.allclose(view[:3, 3], [1.0, 2.0, 3.0]))
            self.assertTrue(np.allclose(centre, [-1.0, -2.0, -3.0]))

    def test_binary_colmap_parser_reads_track_error_and_parallax(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "points3D.bin"
            with path.open("wb") as stream:
                stream.write(struct.pack("<Q", 1))
                stream.write(struct.pack("<Q", 123))
                stream.write(struct.pack("<ddd", 0.0, 0.0, 5.0))
                stream.write(bytes([120, 130, 140]))
                stream.write(struct.pack("<d", 0.25))
                stream.write(struct.pack("<Q", 2))
                stream.write(struct.pack("<II", 10, 0))
                stream.write(struct.pack("<II", 11, 1))

            centres = {
                10: np.array([0.0, 0.0, 0.0]),
                11: np.array([1.0, 0.0, 0.0]),
            }
            rows = CONF.parse_colmap_points3d_binary(path, camera_centers=centres)
            self.assertEqual(rows.shape, (1, 4))
            self.assertTrue(np.allclose(rows[0, :3], [0.0, 0.0, 5.0]))
            expected = CONF.point_confidence_weights(
                [2], [0.25], [np.degrees(np.arctan(0.2))]
            )
            self.assertAlmostEqual(float(rows[0, 3]), float(expected[0]), places=6)


if __name__ == "__main__":
    unittest.main()
