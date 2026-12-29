# FUMOCA Spark

FUMOCA's rendering layer on top of vendored **Spark 2.5.0**.

The browser import map points `@sparkjsdev/spark` at this folder
(`vendor/fumoca-spark/index.js`). That file re-exports the upstream
`vendor/sparkjsdev-spark/2.5.0/dist/spark.module.js` build and adds FUMOCA
quality shaders and named modes.

## Why a wrap, not a rebuild

The repo vendors Spark's published `dist/` only. There is no Spark TypeScript
source tree here, so a maintainable fork is a thin wrap:

1. Keep upstream Spark 2.5.0 untouched under `vendor/sparkjsdev-spark/2.5.0/`.
2. Load it through `vendor/fumoca-spark/`.
3. Pass FUMOCA shaders and uniforms through Spark's public
   `vertexShader` / `fragmentShader` / `extraUniforms` options.

Upgrading Spark later means replacing the 2.5.0 vendor tree, regenerating
`shaders.js` from the new default splat shaders, and re-checking this list.

## Divergences from upstream Spark 2.5.0

| Area | Upstream 2.5.0 | FUMOCA Spark |
|---|---|---|
| Entry | `dist/spark.module.js` | `vendor/fumoca-spark/index.js` re-exports upstream and adds helpers |
| Vertex shader | Default `splatVertex` | Same projection, plus optional needle and floater discard (`fumocaNeedleRatio`, `fumocaFloaterPx`, `fumocaFloaterAlpha`) |
| Fragment shader | Default `splatFragment` | Same Gaussian falloff and `encodeLinear` path, plus ordered dither (`fumocaDither`) to break 8-bit banding |
| Quality modes | Caller sets Spark options | Named modes: `classic` (default), `antialiased`, `crisp`, `mobile` |
| Classic kernel | Caller-defined | Matches FUMOCA Phase 2: `preBlurAmount 0.3`, `blurAmount 0`, `maxStdDev √8`, `focalAdjustment 1`, `sortRadial false` |
| Antialiased | `blurAmount` available | Mip-Splatting-style: `blurAmount 0.3`, `preBlurAmount 0` |
| Crisp product | Caller-defined | Tighter footprint, higher `minAlpha`, needle/floater cull |
| Mobile | Caller-defined | Classic kernel, `sortPrecision 16`, lower pixel-ratio cap, LoD on large scenes |
| Colour | `encodeLinear` when the target is not sRGB | Pages keep `outputColorSpace = SRGBColorSpace` and `NoToneMapping` so splat colours stay display-referred |
| SH | `maxSh` defaults to 3 | Load paths call `setMaxSh(3)` so view-dependent colour is used when the file has it |
| LoD | Renderer LoD defaults on; FUMOCA meshes had `enableLod: false` | Studio stays full-detail while editing. Viewer / mobile enable LoD above the platform budget |
| Deleted splats | Drawn only if opacity survives `minAlpha` | Editor writes opacity 0 **and** zero scale so the vertex shader returns before sort-visible quads are built |

Everything else — PackedSplats, SplatMesh, workers, dyno, SplatEdit — is
upstream Spark 2.5.0.

## Files

- `index.js` — import-map entry
- `shaders.js` — patched splat vertex/fragment strings
- `quality.js` — mode table and `applyQualityMode`
- `README.md` — this file

## Regenerating shaders after a Spark bump

Extract `splatVertex_default` and `splatFragment_default` from the new
`spark.module.js`, re-apply the uniform and cull/dither patches listed above,
and write `shaders.js`. Then run the Phase 3 quality browser test.
