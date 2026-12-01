# Confidence-aware Gaussian initialization

## What changes

The existing trainer initializes Gaussian centres by sampling COLMAP sparse XYZ points uniformly. The confidence-aware path carries a fourth value beside each XYZ point and uses it as a sampling weight.

The confidence score combines:

- **Track support:** points observed in more registered images receive a gradually higher score.
- **COLMAP reprojection error:** higher stored binary-model reprojection error reduces the score smoothly.
- **Triangulation parallax:** the maximum angle between rays from camera centres observing the point increases the score. Camera centres are derived from the COLMAP images.bin quaternion and translation; image IDs in each points3D.bin track connect the records.

The score is clamped to a positive floor. No point is removed and all finite points remain eligible for sampling.

## Compatibility

- Existing (M, 3) initial point arrays retain uniform sampling.
- The COLMAP parser returns (M, 4) as [x, y, z, confidence_weight].
- Synthetic-pose fallback does not use COLMAP point seeds.
- Gaussian training loss, densification, render settings, and export format are unchanged.

## Why this is conservative

A short track or small triangulation angle is evidence of uncertain depth, not proof that the point is false. Some two-view points can still describe useful silhouette or fine-detail structure. This implementation therefore changes sampling odds rather than applying a hard threshold.

## Validation required before production use

1. Confirm the runtime worker imports the helper module from engine-next/reconstruction/ai_partner.
2. Run a controlled A/B reconstruction on the same capture, same camera poses, same frame order, same training iterations, and same GPU/software versions.
3. Compare held-out-view PSNR/SSIM, point coverage, Gaussian opacity/scale distributions, mesh completeness, and visual detail around thin structures.
4. Preserve both outputs and the full input manifest.
5. Do not enable as a production default until the A/B result is repeatable.

The text-export audit previously supplied for the cap has zero stored points3D reprojection errors. The production parser intentionally reads the binary COLMAP model's error field, not that text export, and computes triangulation angles from the binary model's camera centres. These two inputs must not be conflated.


## A/B experiment controls

The feature is opt-in. Production behavior remains uniform unless the operator
sets:

- `FUMOCA_COLMAP_SEED_MODE=uniform` — baseline uniform sparse-point sampling
  (default).
- `FUMOCA_COLMAP_SEED_MODE=confidence` — confidence-weighted sparse-point
  sampling.
- `FUMOCA_RECON_SEED=1234` — optional common RNG seed for repeatable runs.
- `FUMOCA_SEED_SAMPLE_SEED=1234` — optional isolated sampling RNG seed; when
  omitted, FUMOCA_RECON_SEED is reused.

Both modes write the selected mode to reconstruction metadata as
`gaussian_seed_mode`. Run the same capture twice with the same seed, frame
sequence, GPU, software versions, Gaussian count, and iteration budget. Only
change the seed mode. Compare the resulting artifacts and held-out metrics.


## Same-job A/B mode

For a controlled comparison, set `FUMOCA_SEED_AB_COMPARE=1` on a COLMAP
reconstruction job. The worker then:

1. Trains the uniform baseline.
2. Resets the same RNG seed (defaults to 1337 if
   `FUMOCA_RECON_SEED` is unset).
3. Trains the confidence-weighted candidate using the exact same in-memory
   frames, poses, sparse points, masks, Gaussian count and iteration budget.
4. Stores the confidence candidate's packed geometry separately in R2 at
   `experiments/{user_id}/{job_id}/confidence-seed-candidate.geo`.
5. Records both held-out PSNR values, Gaussian counts, candidate key, and seed
   in the reconstruction job metadata.

The normal NIF continues to contain the uniform baseline. The worker does not
automatically choose the higher-PSNR candidate: PSNR alone is not a sufficient
measure of surface completeness, fine detail, or shape correctness. This mode
roughly doubles Gaussian-training work and should be enabled only for a
deliberate experiment. It does not run when COLMAP geometry is unavailable or
the sparse point count is below the trainer's 200-point seeding minimum.


The comparison resets NumPy and PyTorch RNG state before each training pass. This aligns initialization and stochastic choices as closely as practical, but GPU rasterization/training kernels may still have nondeterministic behavior; the seed is not a promise of bit-identical output across hardware or software versions.


## CPU-only sparse-model audit

Before starting any Gaussian training, inspect a COLMAP binary sparse model
using the standalone audit command. It requires Python and NumPy only; it does
not import PyTorch, gsplat, CUDA, or the training pipeline.

From `engine-next/reconstruction`:

```bash
python -m ai_partner.audit_colmap_sparse /path/to/sparse/0 --json sparse-audit.json
```

The report includes registered camera count, camera-centre bounds, sparse XYZ
bounds and robust percentiles, confidence-weight distribution, and a diagnostic
robust radial-outlier count. Outliers are reported, never deleted. The report
explicitly records that no GPU was used and no training was performed.

Use this first to catch broken or wildly distributed sparse geometry cheaply.
It does not prove that the dense reconstruction or final splat is correct.
