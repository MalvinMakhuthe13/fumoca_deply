# Capture-quality audit: first implementation slice

## Purpose

`engine-next/reconstruction/ai_partner/capture_quality_audit.py` is a CPU-only,
read-only preflight utility for an image capture and its exported COLMAP text
sparse model. It does not invoke AI, use a GPU, edit inputs, remove images,
modify camera parameters, retrain Gaussians, or overwrite a splat.

## Run

Export the COLMAP sparse model as text (the directory must contain
`cameras.txt`, `images.txt`, and `points3D.txt`), then run:

```bash
python -m pip install pillow numpy
python engine-next/reconstruction/ai_partner/capture_quality_audit.py \
  --images /path/to/original/images \
  --sparse /path/to/colmap/sparse/0 \
  --output /path/to/capture-quality-report.json
```

The input image folder is scanned for supported image files at its top level.
Keep the original image filenames: COLMAP registration is cross-checked against
the capture folder by filename.

## Report sections

- `image_quality`: dimensions, unreadable files, exact SHA-256 duplicates,
  difference-hash duplicates, relative Laplacian sharpness ranking and exposure
  clipping indicators.
- `colmap_sparse`: registered cameras/images, camera model/dimension counts,
  raw and resolution-normalized focal-length spread, track-length distribution,
  stored and independently recomputed pixel reprojection residuals, per-image
  residual rankings, triangulation-angle / low-parallax diagnostics, finite
  coordinate count and robust coordinate-outlier candidates.
- `image_registration`: source images not registered and COLMAP images that
  cannot be found in the supplied capture folder.
- `flags`: diagnostic issues with severity and count.
- `policy`: confirms that the report is read-only and no AI/GPU/retraining was
  used.

## Interpretation safeguards

- Sharpness is a relative ranking within this capture, not a universal blur
  threshold. Inspect flagged images before excluding any.
- Focal-length variation is a review signal, not proof of bad calibration:
  autofocus, optical zoom, digital zoom, and changing camera modules can alter
  the effective intrinsics.
- Coordinate outliers are statistical candidates, not points to delete
  automatically.
- Stored COLMAP point errors are reported, but are not trusted alone. For
  PINHOLE and SIMPLE_PINHOLE models the audit independently recomputes pixel
  reprojection residuals from 2D observations, camera poses and 3D points.
  Unsupported camera models are excluded and listed explicitly.
- Maximum triangulation angle is computed from each point's observing camera
  centres. Very small angles flag weak depth conditioning, not automatic
  deletion candidates.
- Shared-track counts approximate which registered cameras observe common
  reconstructed points. They are not a full image-space overlap or visibility
  computation.
- The report does not infer metric scale. COLMAP reconstruction scale remains
  arbitrary unless a valid calibration reference is supplied.

## Acceptance gates before pipeline integration

1. Unit tests cover COLMAP text parsing, including empty observation lines.
2. Run against the exact original 233-image capture and its matching sparse
   export; confirm the image registration match is complete.
3. Review low-sharpness and duplicate candidates manually.
4. Review camera intrinsics and sparse-point outliers without modifying source.
5. Save the JSON report alongside a new experiment/version; do not overwrite
   the original PLY/SPLAT or source capture.
6. Only after review, design a separate opt-in filtering/reconstruction step
   with a before/after comparison and rollback.

This utility is intentionally not wired into the production worker yet. The
first run is an observational baseline; no production processing behaviour is
changed by this branch.
