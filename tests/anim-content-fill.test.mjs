// Content-Aware Fill (no AI, no GPU): the picture fill, and the fill on a scanned surface.
import test from 'node:test';
import assert from 'node:assert/strict';
import { contentAwareFill, growMask } from '../js/modules/content-fill.js';
import { surfaceFill } from '../js/modules/splat-repair.js';

test('a brick wall keeps its mortar lines through the hole', () => {
  const W = 160, H = 110, img = new Uint8ClampedArray(W * H * 4), truth = new Uint8ClampedArray(W * H * 4);
  let s = 3; const n = () => ((s = (s * 1103515245 + 12345) >>> 0) % 21) - 10;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const row = Math.floor(y / 11), off = row % 2 ? 12 : 0;
    const mortar = y % 11 < 2 || (x + off) % 24 < 2;
    const c = mortar ? [210, 205, 195] : [150 + n(), 70 + n(), 50 + n()];
    for (let k = 0; k < 3; k++) truth[(y * W + x) * 4 + k] = c[k]; truth[(y * W + x) * 4 + 3] = 255;
  }
  img.set(truth);
  const mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((x - 80) ** 2 / 600 + (y - 55) ** 2 / 400 < 1) mask[y * W + x] = 1;
  for (let i = 0; i < W * H; i++) if (mask[i]) { img[i * 4] = 255; img[i * 4 + 1] = 0; img[i * 4 + 2] = 255; }
  const out = contentAwareFill(img, W, H, mask);
  // mortar rows run across the hole: pixels on a mortar row inside the hole are light
  let onRow = 0, light = 0, err = 0, cnt = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x; if (!mask[i]) continue;
    const lum = (out[i * 4] + out[i * 4 + 1] + out[i * 4 + 2]) / 3;
    if (y % 11 === 0 || y % 11 === 1) { onRow++; if (lum > 150) light++; }
    for (let k = 0; k < 3; k++) err += Math.abs(out[i * 4 + k] - truth[i * 4 + k]); cnt += 3;
  }
  assert.ok(light / onRow > 0.7, `mortar rows carried through (${Math.round(light / onRow * 100)}%)`);
  assert.ok(err / cnt < 40, `close to the real wall (mean error ${(err / cnt).toFixed(1)})`);
  // nothing outside the hole changed
  for (let i = 0; i < W * H; i++) if (!mask[i]) { assert.equal(out[i * 4], img[i * 4]); }
  // where each filled pixel came from is reported (used to copy real splats)
  assert.ok(out.source instanceof Int32Array && out.source.filter(v => v >= 0).length > 0);
});

test('growMask fills what a ring encloses', () => {
  const W = 20, H = 20, m = new Uint8Array(W * H);
  for (let a = 0; a < 64; a++) { const x = Math.round(10 + 6 * Math.cos(a / 10.2)), y = Math.round(10 + 6 * Math.sin(a / 10.2)); m[y * W + x] = 1; }
  const g = growMask(m, W, H, 0);
  assert.equal(g[10 * W + 10], 1, 'the inside of the ring is part of the area');
  assert.equal(g[0], 0);
});

test('a printed logo goes; the surface stays; the lining behind is untouched', async () => {
  // fabric: a flat sheet of grey splats with a little noise, a red "logo" in the middle,
  // and a dark lining 0.08 below it (a thin shell, like a cap)
  const pos = [], col = [], n0 = [];
  let r = 5; const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) {
    const x = i / 59, z = j / 59, logo = (x - 0.5) ** 2 + (z - 0.5) ** 2 < 0.03;
    pos.push(x + (rnd() - 0.5) * 0.004, (rnd() - 0.5) * 0.002, z + (rnd() - 0.5) * 0.004);
    const g = 0.55 + (rnd() - 0.5) * 0.08; col.push(...(logo ? [0.85, 0.1, 0.1] : [g, g, g])); n0.push(logo);
  }
  const lining = pos.length / 3;
  for (let i = 0; i < 30; i++) for (let j = 0; j < 30; j++) { pos.push(i / 29, -0.08, j / 29); col.push(0.05, 0.05, 0.05); }
  const N = pos.length / 3;
  const S = { positions: Float32Array.from(pos), colors: Float32Array.from(col), alive: new Uint8Array(N).fill(1), selected: new Uint8Array(N), opacity: new Float32Array(N).fill(0.6), scaleXYZ: new Float32Array(N * 3).fill(0.01), rotation: (() => { const q = new Float32Array(N * 4); for (let i = 0; i < N; i++) q[i * 4] = 1; return q; })() };
  const sel = []; for (let i = 0; i < lining; i++) if (n0[i]) sel.push(i);
  const liningBefore = S.colors.slice(lining * 3);
  const r1 = await surfaceFill(S, sel, { viewDir: [0, -1, 0] });   // looking down at the fabric
  assert.ok(r1.repainted >= sel.length, `every logo splat repainted (${r1.repainted})`);
  // the logo is gone: the old logo splats are fabric grey now
  let red = 0; for (const i of sel) if (S.colors[i * 3] > S.colors[i * 3 + 1] + 0.15) red++;
  assert.equal(red, 0, 'no red left');
  const g = sel.reduce((a, i) => a + S.colors[i * 3 + 1], 0) / sel.length;
  assert.ok(Math.abs(g - 0.55) < 0.06, `fabric grey (${g.toFixed(3)})`);
  // the lining is exactly as it was
  assert.deepEqual([...S.colors.slice(lining * 3, N * 3)], [...liningBefore]);
});

test('Patch copies a clean area over a sticker: real splats, light matched, lining untouched', async () => {
  const { patchFromSource, findPatchSource } = await import('../js/modules/splat-repair.js');
  // a flat striped "fabric" 2×1 with a blue sticker on the left half, a dark lining below
  const pos = [], col = [], isSticker = [];
  let r = 9; const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 120; i++) for (let j = 0; j < 60; j++) {
    const x = i / 59, z = j / 59, st = (x - 0.5) ** 2 + (z - 0.5) ** 2 < 0.02;
    pos.push(x + (rnd() - 0.5) * 0.004, (rnd() - 0.5) * 0.002, z + (rnd() - 0.5) * 0.004);
    const g = (j % 6 < 3 ? 0.5 : 0.62) + (rnd() - 0.5) * 0.04;   // stripes along x
    col.push(...(st ? [0.1, 0.2, 0.9] : [g, g, g])); isSticker.push(st);
  }
  const lining = pos.length / 3;
  for (let i = 0; i < 40; i++) for (let j = 0; j < 20; j++) { pos.push(i / 19.5, -0.08, j / 19); col.push(0.05, 0.05, 0.05); }
  const N = pos.length / 3;
  const S = { positions: Float32Array.from(pos), colors: Float32Array.from(col), alive: new Uint8Array(N).fill(1), selected: new Uint8Array(N), opacity: new Float32Array(N).fill(0.6), scaleXYZ: new Float32Array(N * 3).fill(0.01), rotation: (() => { const q = new Float32Array(N * 4); for (let i = 0; i < N; i++) q[i * 4] = 1; return q; })() };
  const sel = []; for (let i = 0; i < lining; i++) if (isSticker[i]) sel.push(i);
  const liningBefore = S.colors.slice(lining * 3, N * 3);
  const spot = findPatchSource(S, sel, { viewDir: [0, -1, 0] });
  assert.ok(Math.hypot(spot.from[0] - 0.5, spot.from[2] - 0.5) > 0.2, 'the spot is away from the sticker');
  const res = patchFromSource(S, sel, spot.from, { viewDir: [0, -1, 0] });
  assert.ok(res.copied >= res.removed * 0.85, `as dense as before (${res.copied} for ${res.removed})`);
  // no blue left on the live surface near the sticker
  let blue = 0; for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && S.positions[i * 3 + 1] > -0.04 && S.colors[i * 3 + 2] > S.colors[i * 3] + 0.2) blue++;
  assert.equal(blue, 0, 'the sticker is gone');
  // the stripes carry through: copied splats are stripe greys
  const greys = []; for (let i = lining * 0 + (N); i < S.alive.length; i++) greys.push(S.colors[i * 3]);
  assert.ok(greys.every(g => g > 0.4 && g < 0.72), 'copies are the striped fabric');
  assert.deepEqual([...S.colors.slice(lining * 3, N * 3)], [...liningBefore], 'lining untouched');
});
