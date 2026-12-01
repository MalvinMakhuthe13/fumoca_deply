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
