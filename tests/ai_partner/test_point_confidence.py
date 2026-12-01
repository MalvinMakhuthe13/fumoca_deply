"""Tests for non-destructive COLMAP point confidence scoring."""
import importlib.util
import unittest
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


if __name__ == "__main__":
    unittest.main()
