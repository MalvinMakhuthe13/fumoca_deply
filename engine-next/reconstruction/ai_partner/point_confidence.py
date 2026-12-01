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


def parse_colmap_points3d_binary(points3d_path, camera_centers=None) -> np.ndarray:
    """Parse COLMAP points3D.bin into [x, y, z, confidence] float32 rows."""
    import math
    import struct

    points = []
    track_lengths = []
    reprojection_errors = []
    triangulation_angles = []

    with open(points3d_path, "rb") as stream:
        header = stream.read(8)
        if len(header) != 8:
            raise ValueError("Invalid COLMAP points3D.bin header")
        point_count = struct.unpack("<Q", header)[0]
        for _ in range(point_count):
            point_id_bytes = stream.read(8)
            if len(point_id_bytes) != 8:
                raise ValueError("Truncated COLMAP point3D id")
            xyz_bytes = stream.read(24)
            rgb_bytes = stream.read(3)
            error_bytes = stream.read(8)
            track_count_bytes = stream.read(8)
            if len(xyz_bytes) != 24 or len(rgb_bytes) != 3 or len(error_bytes) != 8 or len(track_count_bytes) != 8:
                raise ValueError("Truncated COLMAP point3D record")
            x, y, z = struct.unpack("<ddd", xyz_bytes)
            reprojection_error = struct.unpack("<d", error_bytes)[0]
            track_length = struct.unpack("<Q", track_count_bytes)[0]
            track = []
            for _track_idx in range(track_length):
                observation = stream.read(8)
                if len(observation) != 8:
                    raise ValueError("Truncated COLMAP point3D track")
                track.append(struct.unpack("<II", observation))

            if not (
                math.isfinite(x) and math.isfinite(y) and math.isfinite(z)
                and math.isfinite(reprojection_error) and reprojection_error >= 0
            ):
                continue

            xyz = np.array([x, y, z], dtype=np.float64)
            observed_centres = [
                np.asarray(camera_centers[image_id], dtype=np.float64)
                for image_id, _point2d_idx in track
                if camera_centers is not None and image_id in camera_centers
            ]
            max_angle = 0.0
            rays = [xyz - centre for centre in observed_centres]
            for ray_idx, ray_a in enumerate(rays):
                norm_a = np.linalg.norm(ray_a)
                if norm_a <= 1e-12:
                    continue
                for ray_b in rays[ray_idx + 1:]:
                    norm_b = np.linalg.norm(ray_b)
                    if norm_b <= 1e-12:
                        continue
                    cosine = np.clip(np.dot(ray_a, ray_b) / (norm_a * norm_b), -1.0, 1.0)
                    max_angle = max(max_angle, math.degrees(math.acos(float(cosine))))

            points.append((x, y, z))
            track_lengths.append(track_length)
            reprojection_errors.append(reprojection_error)
            triangulation_angles.append(max_angle)

    if not points:
        return np.empty((0, 4), dtype=np.float32)

    weights = point_confidence_weights(
        track_lengths, reprojection_errors, triangulation_angles
    )
    return np.column_stack([
        np.asarray(points, dtype=np.float32), weights
    ]).astype(np.float32)
