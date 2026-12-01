"""Confidence scoring for COLMAP sparse-point Gaussian initialization.

Scores are sampling weights, not truth labels or deletion thresholds. Every
finite point remains eligible; weakly supported points simply have a lower
probability of being selected as an initial Gaussian centre.
"""
from __future__ import annotations

import numpy as np


def point_confidence_weights(
    track_lengths,
    reprojection_errors,
    triangulation_angles_degrees=None,
    *,
    min_weight: float = 0.08,
) -> np.ndarray:
    """Return finite positive per-point weights in [min_weight, 1].

    Track support increases confidence gradually. Reprojection error reduces
    confidence smoothly. If triangulation angles are supplied, larger angles
    increase confidence; absent angles are deliberately not guessed.
    """
    tracks = np.asarray(track_lengths, dtype=np.float64).reshape(-1)
    errors = np.asarray(reprojection_errors, dtype=np.float64).reshape(-1)
    if tracks.shape != errors.shape:
        raise ValueError("track_lengths and reprojection_errors must have equal length")
    if not 0.0 < min_weight <= 1.0:
        raise ValueError("min_weight must be in (0, 1]")
    if not np.all(np.isfinite(tracks)) or np.any(tracks < 1):
        raise ValueError("track lengths must be finite and >= 1")
    if not np.all(np.isfinite(errors)) or np.any(errors < 0):
        raise ValueError("reprojection errors must be finite and >= 0")

    support = 0.45 + 0.55 * (1.0 - np.exp(-np.maximum(tracks - 2.0, 0.0) / 3.0))
    reprojection = np.exp(-errors / 2.0)
    confidence = support * reprojection

    if triangulation_angles_degrees is not None:
        angles = np.asarray(triangulation_angles_degrees, dtype=np.float64).reshape(-1)
        if angles.shape != tracks.shape:
            raise ValueError("triangulation_angles_degrees must match point count")
        if not np.all(np.isfinite(angles)) or np.any(angles < 0):
            raise ValueError("triangulation angles must be finite and >= 0")
        parallax = 0.35 + 0.65 * (1.0 - np.exp(-angles / 4.0))
        confidence *= parallax

    return np.clip(confidence, min_weight, 1.0).astype(np.float32)


def weighted_sample_indices(weights, sample_count: int, rng=None) -> np.ndarray:
    """Sample point indices with replacement from positive confidence weights."""
    values = np.asarray(weights, dtype=np.float64).reshape(-1)
    if values.size == 0:
        raise ValueError("weights must not be empty")
    if not np.all(np.isfinite(values)) or np.any(values <= 0):
        raise ValueError("weights must be finite and strictly positive")
    if sample_count < 1:
        raise ValueError("sample_count must be >= 1")
    probabilities = values / values.sum()
    generator = rng if rng is not None else np.random.default_rng()
    return generator.choice(values.size, size=sample_count, replace=True, p=probabilities)
