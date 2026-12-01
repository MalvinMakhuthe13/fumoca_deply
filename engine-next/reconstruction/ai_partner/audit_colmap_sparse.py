"""CPU-only audit of a COLMAP binary sparse model.

Usage:
  python -m ai_partner.audit_colmap_sparse /path/to/sparse/0 --json report.json

This deliberately does not import torch, gsplat, CUDA, or the FUMOCA trainer.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from .point_confidence import (
    parse_colmap_images_binary,
    parse_colmap_points3d_binary,
)


def audit_model(model_dir: str | Path) -> dict:
    root = Path(model_dir)
    images_path = root / "images.bin"
    points_path = root / "points3D.bin"
    cameras_path = root / "cameras.bin"
    missing = [p.name for p in (images_path, points_path, cameras_path) if not p.is_file()]
    if missing:
        raise FileNotFoundError(f"Missing COLMAP binary model files: {', '.join(missing)}")

    image_records = parse_colmap_images_binary(images_path)
    camera_centres = {image_id: centre for _name, image_id, _view, centre in image_records}
    packed = parse_colmap_points3d_binary(points_path, camera_centers=camera_centres)
    if not image_records:
        raise ValueError("COLMAP model contains no registered images")
    if len(packed) == 0:
        raise ValueError("COLMAP model contains no finite sparse points")

    xyz = packed[:, :3].astype(np.float64)
    weights = packed[:, 3].astype(np.float64)
    centre_values = np.asarray(list(camera_centres.values()), dtype=np.float64)
    median = np.median(xyz, axis=0)
    radial = np.linalg.norm(xyz - median, axis=1)
    radial_median = float(np.median(radial))
    radial_mad = float(np.median(np.abs(radial - radial_median)))
    robust_limit = radial_median + 6.0 * max(1.4826 * radial_mad, 1e-9)
    outlier_count = int(np.count_nonzero(radial > robust_limit))

    return {
        "model_dir": str(root.resolve()),
        "status": "ok",
        "registered_images": len(image_records),
        "unique_image_ids": len(camera_centres),
        "sparse_points": int(len(packed)),
        "camera_centres": {
            "min": centre_values.min(axis=0).tolist(),
            "max": centre_values.max(axis=0).tolist(),
            "axis_span": (centre_values.max(axis=0) - centre_values.min(axis=0)).tolist(),
        },
        "sparse_xyz": {
            "min": xyz.min(axis=0).tolist(),
            "max": xyz.max(axis=0).tolist(),
            "median": median.tolist(),
            "p95_abs_from_median": np.percentile(np.abs(xyz - median), 95, axis=0).tolist(),
            "p99_abs_from_median": np.percentile(np.abs(xyz - median), 99, axis=0).tolist(),
        },
        "confidence_weights": {
            "min": float(weights.min()),
            "median": float(np.median(weights)),
            "mean": float(weights.mean()),
            "p10": float(np.percentile(weights, 10)),
            "p90": float(np.percentile(weights, 90)),
            "max": float(weights.max()),
        },
        "robust_radial_outliers": {
            "count": outlier_count,
            "fraction": float(outlier_count / len(xyz)),
            "threshold": float(robust_limit),
            "note": "Diagnostic flag only; points are not deleted.",
        },
        "gpu_used": False,
        "training_performed": False,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit COLMAP sparse geometry on CPU.")
    parser.add_argument("model_dir", help="Directory containing cameras.bin, images.bin, points3D.bin")
    parser.add_argument("--json", dest="json_path", help="Optional path to write the JSON report")
    args = parser.parse_args()
    report = audit_model(args.model_dir)
    rendered = json.dumps(report, indent=2)
    print(rendered)
    if args.json_path:
        Path(args.json_path).write_text(rendered + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
