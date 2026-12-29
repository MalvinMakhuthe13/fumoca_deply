// Regression tests for the published cap.edited investigation (2 Dec 2026).
// Fixture: 64 rows sampled (every 2267th splat) from the original capture
// bytes of public asset b7b019fd (cap.edited) — the raw .splat that was
// stored at new/view_1794163296767.ply. Fixture SHA-256 is pinned below.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { encodeNif, decodeNif } from '../js/modules/nif-format.js';
import { inspectGaussianPly, nifGaussiansToPly, readGaussianPly, SH_C0 } from '../js/modules/gaussian-ply.js';
import { liftCanvasAboveBackground, liftLiveCanvasesAboveBackground } from '../js/modules/poster-viewport.js';

const b64 = await readFile(new URL('./fixtures/cap-edited-b7b019fd-64rows.splat.b64', import.meta.url), 'utf8');
const splat = new Uint8Array(Buffer.from(b64.replace(/\s+/g, ''), 'base64'));
assert.equal(createHash('sha256').update(splat).digest('hex'),
  '31b7aa911eca07c0897721e2ecd0b744ef6710234281ae41f55e61bac1b9946d', 'fixture bytes changed');
const N = splat.length / 32;
assert.equal(N, 64);
const dv = new DataView(splat.buffer, splat.byteOffset, splat.byteLength);
const sourceAlpha = Array.from({ length: N }, (_, i) => splat[i * 32 + 27] / 255);
// The real capture is low-opacity by nature (mean ≈ 0.14). This is the
// original data, not damage: the renderer must show it as-is.
const meanAlpha = sourceAlpha.reduce((a, b) => a + b, 0) / N;
assert.ok(Math.abs(meanAlpha * 255 - 36.5625) < 1e-9);

// 1. A raw .splat stored under a .ply key is rejected with a precise reason.
{
  const verdict = inspectGaussianPly(splat);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.kind, 'raw-splat');
  assert.match(verdict.reason, /no PLY header/);
  // Point-cloud PLYs, ASCII PLYs and truncated PLYs are not Spark companions.
  const enc = s => new TextEncoder().encode(s);
  assert.equal(inspectGaussianPly(enc('ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n' + 'x'.repeat(12))).kind, 'not-gaussian');
  assert.equal(inspectGaussianPly(enc('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nend_header\n0\n')).kind, 'bad-format');
  assert.equal(inspectGaussianPly(new Uint8Array(0)).kind, 'empty');
}

// 2. Opacity, colour, scale and rotation survive .splat → NIF → Gaussian PLY.
for (const compressed of [false, true]) {
  const nif = encodeNif({ sourceBuffer: splat, aliveIndices: Array.from({ length: N }, (_, i) => i), compressed });
  const decoded = await decodeNif(nif.buffer ? nif.buffer.slice(nif.byteOffset ?? 0, (nif.byteOffset ?? 0) + nif.byteLength) : nif);
  const g = decoded.gaussians;
  assert.equal(g.count, N);
  const ply = nifGaussiansToPly(g);
  const verdict = inspectGaussianPly(ply);
  assert.equal(verdict.ok, true, verdict.reason);
  assert.equal(verdict.vertexCount, N);
  assert.equal(verdict.format, 'binary_little_endian');
  assert.equal(ply.byteLength, verdict.headerBytes + N * verdict.stride, 'payload length must match header exactly');
  const back = readGaussianPly(ply);
  const opacityTol = compressed ? 1.5 / 255 : 1e-4;
  const colourTol = compressed ? 1.5 / 255 : 1e-4;
  for (let i = 0; i < N; i++) {
    // PLY opacity is exactly the NIF logit (no double sigmoid, no rescale).
    assert.equal(back.opacityLogit[i], g.data[i * 14 + 10]);
    const alpha = 1 / (1 + Math.exp(-back.opacityLogit[i]));
    assert.ok(Math.abs(alpha - sourceAlpha[i]) <= opacityTol, `opacity row ${i}: ${alpha} vs ${sourceAlpha[i]}`);
    for (let c = 0; c < 3; c++) {
      assert.ok(Math.abs(back.colors01[i * 3 + c] - splat[i * 32 + 24 + c] / 255) <= colourTol, `colour row ${i}`);
      assert.ok(Math.abs(back.positions[i * 3 + c] - dv.getFloat32(i * 32 + c * 4, true)) < 1e-3, `position row ${i}`);
      const linear = Math.exp(back.logScales[i * 3 + c]);
      const src = dv.getFloat32(i * 32 + 12 + c * 4, true);
      assert.ok(Math.abs(linear - src) / Math.max(src, 1e-6) < 0.05, `scale row ${i}: ${linear} vs ${src}`);
    }
    const q = [0, 1, 2, 3].map(k => (splat[i * 32 + 28 + k] - 128) / 128);
    const ql = Math.hypot(...q) || 1;
    const dot = Math.abs(q.reduce((s, v, k) => s + (v / ql) * back.rotations[i * 4 + k], 0));
    assert.ok(dot > 0.999, `rotation row ${i}: |dot|=${dot}`);
  }
  // DC colour must use the 3DGS SH constant, or Spark will tint the scan.
  assert.ok(Math.abs(SH_C0 - 0.28209479177387814) < 1e-15);
}

// 3. The poster background can no longer cover the legacy renderer canvas.
{
  const canvas = () => ({ tagName: 'CANVAS', id: '', style: { position: '', zIndex: '' } });
  const legacy = canvas();                                     // gaussian-splats-3d default
  const spark = canvas(); spark.style.position = 'absolute'; spark.style.zIndex = '2';
  const host = { children: [{ tagName: 'DIV', style: { position: 'absolute', zIndex: '0' } }, legacy, spark] };
  legacy.parentElement = host; spark.parentElement = host;
  assert.equal(liftLiveCanvasesAboveBackground(host), 1);
  assert.equal(legacy.style.position, 'relative');
  assert.equal(legacy.style.zIndex, '1');
  assert.equal(spark.style.position, 'absolute', 'Spark canvas keeps its own stacking');
  assert.equal(spark.style.zIndex, '2');
  assert.equal(liftLiveCanvasesAboveBackground(host), 0, 'idempotent');
  assert.equal(liftLiveCanvasesAboveBackground(host, { isStudioEditor: true }), 0, 'Studio layering untouched');
  const zero = canvas(); zero.style.position = 'absolute'; zero.style.zIndex = '0';
  assert.equal(liftCanvasAboveBackground(zero), true);
  assert.equal(zero.style.zIndex, '1');
}

// 4. The viewer and publisher both use the validator.
{
  const [viewer, publish, poster] = await Promise.all([
    readFile(new URL('../js/modules/viewer.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/modules/publish-to-fumoca.js', import.meta.url), 'utf8'),
    readFile(new URL('../js/modules/poster-viewport.js', import.meta.url), 'utf8'),
  ]);
  assert.match(viewer, /const companionCheck = \(splatRows \|\| !isPly\) \? \{ ok: true \} : inspectGaussianPly\(bytes\)/);
  assert.match(viewer, /inspectGaussianPly\(bytes\)/);
  assert.match(publish, /const companionCheck = inspectGaussianPly\(sourcePlyBytes\)/);
  const liftAt = poster.indexOf('liftLiveCanvasesAboveBackground(host');
  const earlyReturnAt = poster.indexOf('if (signature === lastSignature) return;');
  assert.ok(liftAt > 0 && liftAt < earlyReturnAt, 'canvas lift must run before the unchanged-layout early return');
}

console.log('Gaussian companion: raw .splat companions rejected; opacity/colour/scale/rotation preserved through NIF → PLY on real cap.edited rows; legacy canvas lifted above poster background.');
