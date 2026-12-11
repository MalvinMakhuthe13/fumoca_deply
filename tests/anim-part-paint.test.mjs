// Colour this part: schema, the shading-keeping recolour, and swatches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePart, normalizePaint, normalizeSwatches, paintColors, hexToRgb, rgbToOklab } from '../js/modules/part-animator.js';
const Lof = (a, i) => rgbToOklab(a[i * 3], a[i * 3 + 1], a[i * 3 + 2])[0];
const chromaOf = (a, i) => { const [, x, y] = rgbToOklab(a[i * 3], a[i * 3 + 1], a[i * 3 + 2]); return Math.hypot(x, y); };

const box = { min: [0, 0, 0], max: [1, 1, 1] };

test('paint and swatches survive normalisation; bad values are dropped', () => {
  const p = normalizePart({ id: 'a', box, paint: { hex: '#C81E1E', amount: 0.8 }, swatches: [{ name: 'Red', hex: '#c81e1e' }, { name: 'dup', hex: '#C81E1E' }, { name: '<b>Blue</b>', hex: '#1f4fd1' }, { hex: 'red' }] });
  assert.deepEqual(p.paint, { hex: '#c81e1e', amount: 0.8 });
  assert.deepEqual(p.swatches, [{ name: 'Red', hex: '#c81e1e' }, { name: 'bBlue/b', hex: '#1f4fd1' }]);
  assert.equal(normalizePart({ id: 'b', box, paint: { hex: 'javascript:alert(1)' } }).paint, undefined);
  assert.equal(normalizePaint({ hex: '#123456', amount: 0 }), null, 'zero strength = no paint');
  assert.equal(normalizeSwatches(new Array(20).fill(0).map((_, i) => ({ hex: '#0000' + String(i).padStart(2, '0') }))).length, 12);
});

test('recolour keeps the scan\'s shading and leaves other splats alone', () => {
  // three member splats: dark, mid, light grey; one non-member
  const base = Float32Array.from([0.1, 0.1, 0.1, 0.4, 0.4, 0.4, 0.7, 0.7, 0.7, 0.3, 0.6, 0.2]);
  const out = Float32Array.from(base);
  paintColors(out, base, [0, 1, 2], { hex: '#c81e1e', amount: 1 });
  const red = hexToRgb('#c81e1e');
  // the middle splat (average brightness) becomes the chosen colour
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(out[3 + k] - red[k]) < 0.02, `mid splat ≈ target (${out[3 + k]} vs ${red[k]})`);
  // shading order is kept: dark < mid < light (lightness, as the eye sees it)
  assert.ok(Lof(out, 0) < Lof(out, 1) && Lof(out, 1) < Lof(out, 2), 'dark < mid < light');
  // the bright splat is a reflection: lighter than the paint but less colourful, like gloss
  assert.ok(chromaOf(out, 2) < chromaOf(out, 1), 'reflection is washed out, not saturated');
  // it is red now
  assert.ok(out[3] > out[4] * 3 && out[3] > out[5] * 3, 'reddish');
  // the non-member is untouched
  assert.deepEqual([...out.slice(9)], [...base.slice(9)]);
});

test('strength blends with the scanned colour; highlights stay bright', () => {
  const base = Float32Array.from([0.4, 0.4, 0.4, 0.98, 0.98, 0.98]);
  const half = Float32Array.from(base);
  paintColors(half, base, [0], { hex: '#1f4fd1', amount: 0.5 });
  const full = Float32Array.from(base);
  paintColors(full, base, [0], { hex: '#1f4fd1', amount: 1 });
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(half[k] - (base[k] + full[k]) / 2) < 1e-6, 'half strength is halfway');
  const two = Float32Array.from(base);
  paintColors(two, base, [0, 1], { hex: '#1f4fd1', amount: 1 });
  assert.ok(two[3] > 0.6 && two[4] > 0.6, 'a near-white highlight stays light');
});

test('black paint still shows shape', () => {
  const base = Float32Array.from([0.2, 0.2, 0.2, 0.5, 0.5, 0.5, 0.8, 0.8, 0.8]);
  const out = Float32Array.from(base);
  paintColors(out, base, [0, 1, 2], { hex: '#141414', amount: 1 });
  assert.ok(out[6] - out[0] > 0.1, 'light and dark splats stay apart on black');
});

test('paint, not crayon: grime is smoothed out of the shading', () => {
  // a flat panel of mid-grey splats with a few dark grime specks
  const n = 400, pos = new Float32Array(n * 3), base = new Float32Array(n * 3), members = [];
  for (let k = 0; k < n; k++) {
    pos[k * 3] = (k % 20) * 0.05; pos[k * 3 + 1] = Math.floor(k / 20) * 0.05; pos[k * 3 + 2] = 0;
    const g = k % 37 === 0 ? 0.18 : 0.45; base[k * 3] = base[k * 3 + 1] = base[k * 3 + 2] = g; members.push(k);
  }
  const plain = paintColors(Float32Array.from(base), base, members, { hex: '#1f4fd1', amount: 1 });
  const smooth = paintColors(Float32Array.from(base), base, members, { hex: '#1f4fd1', amount: 1 }, pos);
  const speck = 37, panel = 1;
  const gapPlain = Lof(plain, panel) - Lof(plain, speck), gapSmooth = Lof(smooth, panel) - Lof(smooth, speck);
  assert.ok(gapSmooth < gapPlain * 0.6, `a grime speck stands out much less (${gapSmooth.toFixed(3)} vs ${gapPlain.toFixed(3)})`);
});

test('tyres and glass (far darker than the panel) stay close to the scan', () => {
  const base = Float32Array.from([0.5, 0.5, 0.5, 0.52, 0.52, 0.52, 0.48, 0.48, 0.48, 0.05, 0.05, 0.05]);
  const out = paintColors(Float32Array.from(base), base, [0, 1, 2, 3], { hex: '#c81e1e', amount: 1 });
  assert.ok(Math.abs(out[9] - 0.05) < 0.03 && Math.abs(out[10] - 0.05) < 0.03, 'tyre stays near-black, not dark red');
  assert.ok(out[3] > out[4] * 3, 'the panel is red');
});
