// Measurements and the matched video: saved data and pure helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMeasure, formatLength, boxItems } from '../js/modules/measure-3d.js';
import { normalizeVideoMatch } from '../js/modules/video-match.js';

test('measurements: cleaned, formatted, box gives L × W × H', () => {
  assert.equal(normalizeMeasure(null), null);
  const m = normalizeMeasure({ unit: 'm', scale: 0.5, items: [{ a: [0, 0, 0], b: [2, 0, 0], label: 'Wheel' }, { a: [0, 'x', 0], b: [1, 1, 1] }] });
  assert.equal(m.items.length, 1); assert.equal(m.unit, 'm'); assert.equal(m.scale, 0.5);
  assert.equal(formatLength(2, m), '1.00 m'); assert.equal(formatLength(250, { unit: 'cm', scale: 1 }), '250 cm');
  const b = boxItems([0, 0, 0], [4, 1.5, 2]);
  assert.deepEqual(b.map(i => i.label), ['Length', 'Width', 'Height']);
  assert.equal(Math.hypot(...b[0].a.map((v, k) => v - b[0].b[k])), 4);
  assert.equal(normalizeMeasure({ unit: 'parsecs' }).unit, 'units');
});

test('video match: only safe links, a locked camera and a complete depth grid', () => {
  assert.equal(normalizeVideoMatch({ url: 'javascript:alert(1)' }), null);
  const cam = { position: [0, 0, 2], quaternion: [0, 0, 0, 1], fov: 50, aspect: 16 / 9 };
  const ok = normalizeVideoMatch({ url: 'https://x.test/a.mp4', cam, grid: { w: 2, h: 2, depth: [1, 1, null, 2] } });
  assert.ok(ok.cam && ok.grid); assert.equal(ok.grid.depth[2], null);
  assert.equal(normalizeVideoMatch({ url: 'https://x.test/a.mp4', cam, grid: { w: 2, h: 2, depth: [1] } }).grid, null, 'wrong size grid dropped');
  assert.equal(normalizeVideoMatch({ url: 'https://x.test/a.mp4', cam: { ...cam, fov: 500 } }).cam.fov, 150);
});
