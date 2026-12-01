#!/usr/bin/env python3
"""
FUMOCA capture-quality audit (CPU-only, read-only).

Audits an image set and an exported COLMAP text sparse model before Gaussian
training. It never edits images, COLMAP files, or trained splats.

Usage:
  python capture_quality_audit.py --images /path/to/images --sparse /path/to/sparse/0 \
      --output /path/to/capture-quality-report.json

Dependencies:
  Pillow and NumPy are required for image metrics. COLMAP parsing itself uses
  only the Python standard library.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import statistics
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterable

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".webp", ".bmp"}
CAMERA_MODELS = {
    "SIMPLE_PINHOLE": 3, "PINHOLE": 4, "SIMPLE_RADIAL": 4,
    "RADIAL": 5, "OPENCV": 8, "OPENCV_FISHEYE": 8,
    "FULL_OPENCV": 12, "FOV": 5, "SIMPLE_RADIAL_FISHEYE": 4,
    "RADIAL_FISHEYE": 5, "THIN_PRISM_FISHEYE": 12,
}


def _numbers(parts: Iterable[str]) -> list[float]:
    return [float(value) for value in parts]


def _median(values: list[float]) -> float | None:
    return float(statistics.median(values)) if values else None


def _percentile(values: list[float], fraction: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = (len(ordered) - 1) * fraction
    low = int(math.floor(index))
    high = int(math.ceil(index))
    if low == high:
        return float(ordered[low])
    return float(ordered[low] * (high - index) + ordered[high] * (index - low))


def _read_data_lines(path: Path) -> list[str]:
    if not path.is_file():
        raise FileNotFoundError(f"COLMAP text model is missing: {path}")
    return [
        line.strip() for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]


def parse_cameras(path: Path) -> dict[int, dict[str, Any]]:
    cameras: dict[int, dict[str, Any]] = {}
    for line in _read_data_lines(path):
        parts = line.split()
        if len(parts) < 5:
            raise ValueError(f"Malformed COLMAP camera row: {line}")
        camera_id, model = int(parts[0]), parts[1]
        width, height = int(parts[2]), int(parts[3])
        params = _numbers(parts[4:])
        if width <= 0 or height <= 0 or not params:
            raise ValueError(f"Invalid COLMAP camera dimensions/parameters: {line}")
        if model not in CAMERA_MODELS:
            # Preserve unknown model data but do not guess its intrinsics.
            focal = None
        elif model in {"SIMPLE_PINHOLE", "SIMPLE_RADIAL", "RADIAL",
                       "SIMPLE_RADIAL_FISHEYE", "RADIAL_FISHEYE"}:
            focal = params[0]
        else:
            focal = (params[0] + params[1]) / 2 if len(params) >= 2 else None
        cameras[camera_id] = {
            "camera_id": camera_id, "model": model, "width": width,
            "height": height, "params": params, "focal_px": focal,
        }
    return cameras


def parse_images(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        raise FileNotFoundError(f"COLMAP text model is missing: {path}")
    # Unlike cameras.txt and points3D.txt, images.txt is a two-line record
    # format. Its observation line may be intentionally empty, so preserve
    # blank lines while removing only comments.
    lines = [
        line.strip() for line in path.read_text(encoding="utf-8").splitlines()
        if not line.lstrip().startswith("#")
    ]
    images: list[dict[str, Any]] = []
    index = 0
    while index < len(lines):
        parts = lines[index].split(maxsplit=9)
        if len(parts) < 10:
            raise ValueError(f"Malformed COLMAP image row: {lines[index]}")
        image_id = int(parts[0])
        qvec = _numbers(parts[1:5])
        tvec = _numbers(parts[5:8])
        camera_id = int(parts[8])
        name = parts[9]
        if len(qvec) != 4 or len(tvec) != 3:
            raise ValueError(f"Invalid pose for COLMAP image {image_id}")
        # The following line contains x, y, POINT3D_ID triples. Empty is valid.
        index += 1
        if index >= len(lines):
            raise ValueError(f"Missing 2D observation line for image {image_id}")
        observations = []
        values = lines[index].split()
        if len(values) % 3:
            raise ValueError(f"Malformed 2D observations for image {image_id}")
        for offset in range(0, len(values), 3):
            x, y = float(values[offset]), float(values[offset + 1])
            point_id = int(values[offset + 2])
            if point_id >= 0:
                observations.append((x, y, point_id))
        images.append({
            "image_id": image_id, "name": name, "camera_id": camera_id,
            "qvec": qvec, "tvec": tvec, "observations": observations,
            "registered_points": [row[2] for row in observations],
        })
        index += 1
    return images


def _qvec_to_rotation(qvec: list[float]) -> list[list[float]]:
    qw, qx, qy, qz = qvec
    return [
        [1 - 2*qy*qy - 2*qz*qz, 2*qx*qy - 2*qz*qw, 2*qx*qz + 2*qy*qw],
        [2*qx*qy + 2*qz*qw, 1 - 2*qx*qx - 2*qz*qz, 2*qy*qz - 2*qx*qw],
        [2*qx*qz - 2*qy*qw, 2*qy*qz + 2*qx*qw, 1 - 2*qx*qx - 2*qy*qy],
    ]


def _camera_center(qvec: list[float], tvec: list[float]) -> list[float]:
    rotation = _qvec_to_rotation(qvec)
    return [
        -sum(rotation[j][i] * tvec[j] for j in range(3))
        for i in range(3)
    ]


def _parse_projection_intrinsics(camera: dict[str, Any]) -> tuple[float, float, float, float] | None:
    model, params = camera["model"], camera["params"]
    if model == "PINHOLE" and len(params) == 4:
        return params[0], params[1], params[2], params[3]
    if model == "SIMPLE_PINHOLE" and len(params) == 3:
        return params[0], params[0], params[1], params[2]
    return None


def parse_points3d(path: Path) -> list[dict[str, Any]]:
    points = []
    for line in _read_data_lines(path):
        parts = line.split()
        if len(parts) < 8:
            raise ValueError(f"Malformed COLMAP 3D point row: {line}")
        point_id = int(parts[0])
        xyz = _numbers(parts[1:4])
        error = float(parts[7])
        track_values = parts[8:]
        if len(track_values) % 2:
            raise ValueError(f"Malformed COLMAP track for point {point_id}")
        track = [
            (int(track_values[i]), int(track_values[i + 1]))
            for i in range(0, len(track_values), 2)
        ]
        points.append({
            "point_id": point_id, "xyz": xyz, "error": error, "track": track,
        })
    return points


def _image_metrics(image_paths: list[Path]) -> dict[str, Any]:
    try:
        import numpy as np
        from PIL import Image
    except ImportError as exc:
        raise RuntimeError(
            "Image analysis requires Pillow and NumPy. Install with: "
            "python -m pip install pillow numpy"
        ) from exc

    records = []
    exact_hashes: dict[str, list[str]] = defaultdict(list)
    dhashes: dict[int, list[str]] = defaultdict(list)
    for path in image_paths:
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        exact_hashes[digest].append(path.name)
        try:
            with Image.open(path) as source:
                source.load()
                width, height = source.size
                gray = source.convert("L")
                gray.thumbnail((512, 512), Image.Resampling.LANCZOS)
                arr = np.asarray(gray, dtype=np.float32)
                if arr.shape[0] >= 3 and arr.shape[1] >= 3:
                    lap = (
                        arr[1:-1, :-2] + arr[1:-1, 2:] +
                        arr[:-2, 1:-1] + arr[2:, 1:-1] -
                        4.0 * arr[1:-1, 1:-1]
                    )
                    sharpness = float(np.var(lap))
                else:
                    sharpness = 0.0
                pixels = np.asarray(gray, dtype=np.uint8)
                mean_luma = float(np.mean(pixels))
                dark_clip = float(np.mean(pixels <= 5))
                bright_clip = float(np.mean(pixels >= 250))
                # 64-bit difference hash: resize to 9x8 and compare neighbours.
                tiny = np.asarray(
                    gray.resize((9, 8), Image.Resampling.LANCZOS),
                    dtype=np.uint8,
                )
                bits = (tiny[:, 1:] > tiny[:, :-1]).flatten()
                dhash = 0
                for bit in bits:
                    dhash = (dhash << 1) | int(bit)
                dhashes[dhash].append(path.name)
                records.append({
                    "name": path.name, "width": width, "height": height,
                    "sha256": digest, "dhash64": f"{dhash:016x}",
                    "sharpness_laplacian_variance": sharpness,
                    "mean_luma_0_255": mean_luma,
                    "dark_clipped_fraction": dark_clip,
                    "bright_clipped_fraction": bright_clip,
                })
        except Exception as exc:
            records.append({"name": path.name, "error": f"{type(exc).__name__}: {exc}"})

    sharp_values = [
        row["sharpness_laplacian_variance"] for row in records
        if "sharpness_laplacian_variance" in row
    ]
    valid = [row for row in records if "width" in row]
    # Near-duplicate candidates are intentionally conservative: dHash distance
    # <= 4/64 is a review hint, never an automatic frame-removal instruction.
    hash_rows = [
        (row["name"], int(row["dhash64"], 16))
        for row in valid if "dhash64" in row
    ]
    near_duplicate_pairs = []
    for i, (left_name, left_hash) in enumerate(hash_rows):
        for right_name, right_hash in hash_rows[i + 1:]:
            distance = (left_hash ^ right_hash).bit_count()
            if 0 < distance <= 4:
                near_duplicate_pairs.append({
                    "image_a": left_name, "image_b": right_name,
                    "dhash_hamming_distance": distance,
                })
    p20 = _percentile(sharp_values, 0.20)
    # Relative flag only: blur thresholds are capture/device dependent.
    soft = [
        row["name"] for row in valid
        if p20 is not None and row["sharpness_laplacian_variance"] <= p20
    ]
    return {
        "image_count": len(image_paths),
        "readable_image_count": len(valid),
        "unreadable": [row for row in records if "error" in row],
        "dimensions": dict(Counter(
            f'{row["width"]}x{row["height"]}' for row in valid
        )),
        "sharpness": {
            "method": "variance_of_laplacian_on_grayscale_thumbnail",
            "p20": p20, "median": _median(sharp_values),
            "p80": _percentile(sharp_values, 0.80),
            "lowest_20_percent_names": soft,
            "warning": "Relative ranking only; not a universal blur threshold.",
        },
        "exposure": {
            "median_mean_luma": _median([
                row["mean_luma_0_255"] for row in valid
            ]),
            "high_dark_clipping_names": [
                row["name"] for row in valid
                if row["dark_clipped_fraction"] > 0.20
            ],
            "high_bright_clipping_names": [
                row["name"] for row in valid
                if row["bright_clipped_fraction"] > 0.20
            ],
        },
        "exact_duplicate_groups": [
            names for names in exact_hashes.values() if len(names) > 1
        ],
        "identical_dhash_groups": [
            names for names in dhashes.values() if len(names) > 1
        ],
        "near_duplicate_pairs_hamming_4_or_less": near_duplicate_pairs,
        "records": records,
    }


def _sparse_metrics(cameras_path: Path, images_path: Path,
                    points_path: Path) -> dict[str, Any]:
    cameras = parse_cameras(cameras_path)
    images = parse_images(images_path)
    points = parse_points3d(points_path)
    camera_ids = {row["camera_id"] for row in cameras.values()}
    unknown_camera_images = [
        row["name"] for row in images if row["camera_id"] not in camera_ids
    ]
    focal = [
        row["focal_px"] for row in cameras.values()
        if row["focal_px"] is not None and row["focal_px"] > 0
    ]
    normalized_focal = [
        row["focal_px"] / max(row["width"], row["height"])
        for row in cameras.values()
        if row["focal_px"] is not None and row["focal_px"] > 0
    ]
    tracks = [len(row["track"]) for row in points]
    errors = [row["error"] for row in points if math.isfinite(row["error"])]
    xyz = [row["xyz"] for row in points if all(math.isfinite(v) for v in row["xyz"])]
    coordinate_outliers = []
    if xyz:
        # Robust radial outlier screen around coordinate-wise medians.
        med = [statistics.median(p[i] for p in xyz) for i in range(3)]
        radii = [math.sqrt(sum((p[i] - med[i]) ** 2 for i in range(3))) for p in xyz]
        radius_q1 = _percentile(radii, 0.25) or 0.0
        radius_q3 = _percentile(radii, 0.75) or 0.0
        # Tukey outer fence is less prone than a zero-MAD threshold to
        # flagging ordinary points in highly quantized/clustered captures.
        threshold = radius_q3 + 3.0 * max(radius_q3 - radius_q1, 1e-9)
        coordinate_outliers = [
            row["point_id"] for row in points
            if all(math.isfinite(v) for v in row["xyz"]) and
            math.sqrt(sum((row["xyz"][i] - med[i]) ** 2 for i in range(3))) > threshold
        ]

    pair_counts: Counter[tuple[int, int]] = Counter()
    for point in points:
        ids = sorted({image_id for image_id, _ in point["track"]})
        for i, left in enumerate(ids):
            for right in ids[i + 1:]:
                pair_counts[(left, right)] += 1

    # Independently recompute image-space residuals; do not trust a stored
    # points3D error field if the export has zeroed it.
    point_by_id = {row["point_id"]: row for row in points}
    camera_centres = {
        row["image_id"]: _camera_center(row["qvec"], row["tvec"])
        for row in images
    }
    reprojection_errors: list[float] = []
    per_image_errors: dict[str, list[float]] = defaultdict(list)
    unsupported_projection_models = Counter()
    behind_camera_observations = 0
    for image in images:
        camera = cameras[image["camera_id"]]
        intrinsics = _parse_projection_intrinsics(camera)
        if intrinsics is None:
            unsupported_projection_models[camera["model"]] += len(image["observations"])
            continue
        fx, fy, cx, cy = intrinsics
        rotation = _qvec_to_rotation(image["qvec"])
        tx, ty, tz = image["tvec"]
        for observed_x, observed_y, point_id in image["observations"]:
            point = point_by_id.get(point_id)
            if point is None or not all(math.isfinite(v) for v in point["xyz"]):
                continue
            x, y, z = point["xyz"]
            xc = rotation[0][0]*x + rotation[0][1]*y + rotation[0][2]*z + tx
            yc = rotation[1][0]*x + rotation[1][1]*y + rotation[1][2]*z + ty
            zc = rotation[2][0]*x + rotation[2][1]*y + rotation[2][2]*z + tz
            if zc <= 1e-9:
                behind_camera_observations += 1
                continue
            projected_x = fx * xc / zc + cx
            projected_y = fy * yc / zc + cy
            residual = math.hypot(observed_x - projected_x, observed_y - projected_y)
            if math.isfinite(residual):
                reprojection_errors.append(residual)
                per_image_errors[image["name"]].append(residual)

    per_image_reprojection = [
        {
            "image": name,
            "observation_count": len(values),
            "median_px": _median(values),
            "p95_px": _percentile(values, 0.95),
        }
        for name, values in per_image_errors.items()
    ]
    per_image_reprojection.sort(
        key=lambda row: (row["p95_px"] or 0.0, row["median_px"] or 0.0),
        reverse=True,
    )

    # Maximum triangulation angle across cameras observing each 3D point.
    # Small angles indicate weak depth conditioning; they are review candidates.
    max_angles: list[float] = []
    low_parallax_counts = {0.1: 0, 0.25: 0, 0.5: 0, 1.0: 0, 2.0: 0}
    for point in points:
        xyz = point["xyz"]
        if not all(math.isfinite(v) for v in xyz):
            continue
        centres = [
            camera_centres[image_id]
            for image_id, _ in point["track"] if image_id in camera_centres
        ]
        max_angle = 0.0
        for left in range(len(centres)):
            a = [xyz[i] - centres[left][i] for i in range(3)]
            na = math.sqrt(sum(v*v for v in a))
            if na <= 1e-12:
                continue
            for right in range(left + 1, len(centres)):
                b = [xyz[i] - centres[right][i] for i in range(3)]
                nb = math.sqrt(sum(v*v for v in b))
                if nb <= 1e-12:
                    continue
                cosine = max(-1.0, min(1.0, sum(a[i]*b[i] for i in range(3))/(na*nb)))
                max_angle = max(max_angle, math.degrees(math.acos(cosine)))
        if len(centres) >= 2:
            max_angles.append(max_angle)
            for threshold in low_parallax_counts:
                if max_angle <= threshold:
                    low_parallax_counts[threshold] += 1

    zero_errors = sum(abs(value) <= 1e-12 for value in errors)
    return {
        "camera_count": len(cameras),
        "registered_image_count": len(images),
        "registered_image_names": [row["name"] for row in images],
        "images_with_unknown_camera_ids": unknown_camera_images,
        "camera_models": dict(Counter(row["model"] for row in cameras.values())),
        "camera_dimensions": dict(Counter(
            f'{row["width"]}x{row["height"]}' for row in cameras.values()
        )),
        "focal_length_px": {
            "min": min(focal) if focal else None,
            "median": _median(focal),
            "max": max(focal) if focal else None,
            "relative_spread": (
                (max(focal) - min(focal)) / statistics.median(focal)
                if len(focal) > 1 and statistics.median(focal) else None
            ),
        },
        "normalized_focal_fraction_of_longest_image_side": {
            "min": min(normalized_focal) if normalized_focal else None,
            "median": _median(normalized_focal),
            "max": max(normalized_focal) if normalized_focal else None,
            "relative_spread": (
                (max(normalized_focal) - min(normalized_focal)) / statistics.median(normalized_focal)
                if len(normalized_focal) > 1 and statistics.median(normalized_focal) else None
            ),
            "note": "Normalizes focal pixels by image dimensions so resolution changes are not mistaken for focal changes.",
        },
        "point_count": len(points),
        "track_length": {
            "observations_per_point_median": _median(tracks),
            "seen_in_2_images": sum(value == 2 for value in tracks),
            "seen_in_3_or_more_images": sum(value >= 3 for value in tracks),
            "seen_in_1_image": sum(value == 1 for value in tracks),
        },
        "computed_reprojection_error_px": {
            "observation_count": len(reprojection_errors),
            "median": _median(reprojection_errors),
            "p90": _percentile(reprojection_errors, 0.90),
            "p95": _percentile(reprojection_errors, 0.95),
            "p99": _percentile(reprojection_errors, 0.99),
            "max": max(reprojection_errors) if reprojection_errors else None,
            "above_1px_count": sum(value > 1.0 for value in reprojection_errors),
            "above_2px_count": sum(value > 2.0 for value in reprojection_errors),
            "behind_camera_observation_count": behind_camera_observations,
            "unsupported_camera_models": dict(unsupported_projection_models),
            "worst_images_by_p95": per_image_reprojection[:20],
            "note": "Recomputed from PINHOLE/SIMPLE_PINHOLE intrinsics, COLMAP poses and 2D observations; unsupported camera models are excluded.",
        },
        "triangulation_angle_degrees": {
            "point_count_with_two_or_more_views": len(max_angles),
            "median_max_angle": _median(max_angles),
            "p10_max_angle": _percentile(max_angles, 0.10),
            "points_at_or_below_threshold_degrees": {
                str(threshold): count for threshold, count in low_parallax_counts.items()
            },
            "note": "Maximum viewing-ray angle across a point's observing cameras; low angles indicate weak depth conditioning, not automatic invalidity.",
        },
        "reprojection_error_px": {
            "min": min(errors) if errors else None,
            "median": _median(errors),
            "p95": _percentile(errors, 0.95),
            "max": max(errors) if errors else None,
            "zero_count": zero_errors,
            "zero_fraction": zero_errors / len(errors) if errors else None,
            "warning": (
                "All stored points3D error values are zero; use the independently recomputed pixel residuals above instead."
                if errors and zero_errors == len(errors) else None
            ),
        },
        "finite_xyz_count": len(xyz),
        "non_finite_xyz_count": len(points) - len(xyz),
        "robust_coordinate_outlier_count": len(coordinate_outliers),
        "robust_coordinate_outlier_point_ids_sample": coordinate_outliers[:100],
        "co_observed_camera_pairs_count": len(pair_counts),
        "co_observed_camera_pairs_sample": [
            {"image_id_a": pair[0], "image_id_b": pair[1], "shared_points": count}
            for pair, count in pair_counts.most_common(50)
        ],
        "notes": [
            "Coordinate outliers are statistical flags, not automatic deletion candidates.",
            "Camera focal-length spread is not proof of bad calibration; zoom/focus changes may be real.",
            "COLMAP text model must come from the same capture job as the audited images.",
        ],
    }


def build_report(images_dir: Path, sparse_dir: Path) -> dict[str, Any]:
    if not images_dir.is_dir():
        raise NotADirectoryError(f"Images directory not found: {images_dir}")
    if not sparse_dir.is_dir():
        raise NotADirectoryError(f"COLMAP sparse directory not found: {sparse_dir}")
    image_paths = sorted(
        path for path in images_dir.iterdir()
        if path.is_file() and path.suffix.lower() in IMAGE_EXTENSIONS
    )
    if not image_paths:
        raise ValueError(f"No supported images found in {images_dir}")
    image_report = _image_metrics(image_paths)
    sparse_report = _sparse_metrics(
        sparse_dir / "cameras.txt",
        sparse_dir / "images.txt",
        sparse_dir / "points3D.txt",
    )
    source_names = {path.name for path in image_paths}
    registered_names = set(sparse_report["registered_image_names"])
    unregistered_source_names = sorted(source_names - registered_names)
    missing_source_names = sorted(registered_names - source_names)
    matched_registered_count = len(source_names & registered_names)
    flags = []
    if image_report["unreadable"]:
        flags.append({"severity": "error", "code": "unreadable_images",
                      "count": len(image_report["unreadable"])})
    if image_report["exact_duplicate_groups"]:
        flags.append({"severity": "warning", "code": "exact_duplicate_images",
                      "count": len(image_report["exact_duplicate_groups"])})
    if image_report["near_duplicate_pairs_hamming_4_or_less"]:
        flags.append({"severity": "review", "code": "near_duplicate_image_candidates",
                      "count": len(image_report["near_duplicate_pairs_hamming_4_or_less"])})
    if image_report["sharpness"]["lowest_20_percent_names"]:
        flags.append({"severity": "review", "code": "relative_low_sharpness",
                      "count": len(image_report["sharpness"]["lowest_20_percent_names"])})
    if unregistered_source_names:
        flags.append({"severity": "warning", "code": "source_images_not_registered",
                      "count": len(unregistered_source_names)})
    if missing_source_names:
        flags.append({"severity": "error", "code": "registered_images_missing_from_capture_folder",
                      "count": len(missing_source_names)})
    if sparse_report["images_with_unknown_camera_ids"]:
        flags.append({"severity": "error", "code": "images_reference_missing_cameras",
                      "count": len(sparse_report["images_with_unknown_camera_ids"])})
    if sparse_report["non_finite_xyz_count"]:
        flags.append({"severity": "error", "code": "non_finite_sparse_points",
                      "count": sparse_report["non_finite_xyz_count"]})
    if sparse_report["robust_coordinate_outlier_count"]:
        flags.append({"severity": "review", "code": "sparse_coordinate_outliers",
                      "count": sparse_report["robust_coordinate_outlier_count"]})
    if sparse_report["reprojection_error_px"]["warning"]:
        flags.append({"severity": "warning", "code": "reprojection_errors_all_zero",
                      "count": sparse_report["reprojection_error_px"]["zero_count"]})
    return {
        "schema": "fumoca.capture_quality_audit.v1",
        "read_only": True,
        "input": {"images_dir": str(images_dir), "colmap_sparse_dir": str(sparse_dir)},
        "summary": {
            "source_image_count": len(image_paths),
            "registered_image_count": sparse_report["registered_image_count"],
            "registered_fraction": matched_registered_count / len(image_paths),
            "source_images_not_registered_count": len(unregistered_source_names),
            "registered_images_missing_from_capture_folder_count": len(missing_source_names),
            "sparse_point_count": sparse_report["point_count"],
            "flag_count": len(flags),
        },
        "image_quality": image_report,
        "colmap_sparse": {
            key: value for key, value in sparse_report.items()
            if key != "registered_image_names"
        },
        "image_registration": {
            "matched_registered_count": matched_registered_count,
            "source_images_not_registered": unregistered_source_names,
            "registered_images_missing_from_capture_folder": missing_source_names,
        },
        "flags": flags,
        "policy": {
            "automatic_deletion": False,
            "automatic_retraining": False,
            "ai_used": False,
            "gpu_required": False,
            "interpretation": (
                "Diagnostic report only. Review flagged images/points and validate "
                "camera calibration before changing reconstruction settings."
            ),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--images", required=True, type=Path)
    parser.add_argument("--sparse", required=True, type=Path,
                        help="COLMAP text model directory containing cameras.txt, images.txt, points3D.txt")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        report = build_report(args.images, args.sparse)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(json.dumps(report["summary"], indent=2))
        print(f"Quality report written: {args.output}")
        return 0
    except Exception as exc:
        print(f"Capture quality audit failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
