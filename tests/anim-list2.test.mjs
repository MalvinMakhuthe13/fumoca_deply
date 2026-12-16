// Second list: camera path, before / after, whole-piece growth, effects, screen fit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCameraFile, normalizeCameraPath } from '../js/modules/camera-path.js';
import { packMask, unpackMask, findChanges, normalizeCompare } from '../js/modules/compare-scenes.js';
import { growPiece } from '../js/modules/piece-grow.js';
import { normalizeEffects } from '../js/modules/scene-fx.js';
import { boxFitDistance } from '../js/modules/view-settings.js';

test('camera path: COLMAP, 3DGS and Nerfstudio poses', () => {
  const colmap = parseCameraFile('# c\n1 1 0 0 0 0 0 5 1 a.jpg\n\n2 1 0 0 0 -1 0 5 1 b.jpg\n\n');
  assert.equal(colmap.length, 2); assert.deepEqual(colmap[0].p.map(v => v + 0), [0, 0, -5]); assert.deepEqual(colmap[1].p.map(v => v + 0), [1, 0, -5]);
  const gs = parseCameraFile(JSON.stringify([{ img_name: 'b', position: [1, 2, 3], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }, { img_name: 'a', position: [0, 0, 0], rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }]));
  assert.deepEqual(gs.map(p => p.p), [[0, 0, 0], [1, 2, 3]], 'sorted by image name');
  const ns = parseCameraFile(JSON.stringify({ frames: [{ file_path: 'x', transform_matrix: [[1, 0, 0, 4], [0, 1, 0, 5], [0, 0, 1, 6], [0, 0, 0, 1]] }, { file_path: 'y', transform_matrix: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] }] }));
  assert.deepEqual(ns[0].p, [4, 5, 6]); assert.deepEqual(ns[0].q, [0, 0, 0, 1]);
  assert.equal(normalizeCameraPath({ poses: [{ p: [0, 0, 0], q: [0, 0, 0, 1] }] }), null, 'a path needs two poses');
});

test('before / after: masks round-trip and changes are found', () => {
  const flags = Uint8Array.from([1, 0, 1, 1, 0, 0, 0, 1, 1]);
  assert.deepEqual([...unpackMask(packMask(flags), flags.length)], [...flags]);
  // two rows of points; the after scan has one extra point far away
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0, 0.01, 1, 0, 0.01, 2, 0, 0.01, 9, 9, 9]);
  const ch = findChanges(pos, [0, 1, 2], [3, 4, 5, 6], 0.1);
  assert.deepEqual([...ch], [6]);
  assert.equal(normalizeCompare({ before: 'AA==', after: 'AA==', count: 0 }), null);
});

test('whole piece: grows over the door, stops at the seam colour', () => {
  const P = [], C = [];
  for (let x = 0; x < 20; x++) for (let y = 0; y < 10; y++) { P.push(x * 0.1 + 0.05, y * 0.1 + 0.05, 0.05); C.push(...(x < 12 ? [0.8, 0.1, 0.1] : [0.1, 0.1, 0.8])); }
  const n = P.length / 3, alive = new Uint8Array(n).fill(1), sel = new Uint8Array(n); sel[0] = 1;
  const m = growPiece(new Float32Array(P), new Float32Array(C), alive, sel, { cell: 0.1, tolerance: 0.2 });
  let red = 0, blue = 0; for (let i = 0; i < n; i++) if (m[i]) { if (C[i * 3] > 0.5) red++; else blue++; }
  assert.equal(red, 120); assert.equal(blue, 0);
});

test('effects and fitting the subject to any screen', () => {
  const fx = normalizeEffects([{ kind: 'smoke', point: [0, 0, 0] }, { kind: 'nope', point: [0, 0, 0] }, { kind: 'bubbles', point: [1, 2, 3], start: 'part:cap' }]);
  assert.equal(fx.length, 2); assert.equal(fx[1].start, 'part:cap'); assert.equal(fx[0].start, 'always');
  const box = { min: [-1, -0.5, -0.6], max: [1, 0.5, 0.6] };
  const desk = boxFitDistance(box, [0, 0, 0], [0, 0, 1], [0, 1, 0], 50, 16 / 9), phone = boxFitDistance(box, [0, 0, 0], [0, 0, 1], [0, 1, 0], 50, 9 / 19.5);
  assert.ok(phone > desk * 2.5 && phone < desk * 3.5, `phone ${phone} vs desktop ${desk}`);
  const tall = { min: [-0.3, -1, -0.3], max: [0.3, 1, 0.3] };
  assert.ok(boxFitDistance(tall, [0, 0, 0], [0, 0, 1], [0, 1, 0], 50, 9 / 19.5) < boxFitDistance(tall, [0, 0, 0], [0, 0, 1], [0, 1, 0], 50, 16 / 9) * 1.4, 'a tall bottle needs little extra room on a phone');
});

test('bend: a chain curls from its root, the root stays put, quarter turn lands where a circle says', async () => {
  const { bendTransform, normalizePart } = await import('../js/modules/part-animator.js');
  const p = normalizePart({ id: 'lace', box: { min: [0, 0, 0], max: [1, 0.05, 0.05] }, motion: { type: 'bend', pivot: [0, 0, 0], axis: [1, 0, 0], bendDir: [0, 1, 0], length: 1, angle: 90 } });
  assert.equal(p.motion.type, 'bend');
  const tf = bendTransform(p.motion, 1);
  assert.deepEqual(tf.apply([0, 0, 0]), [0, 0, 0]);
  const end = tf.apply([1, 0, 0]), R = 2 / Math.PI;
  assert.ok(Math.abs(end[0] - R) < 1e-9 && Math.abs(end[1] - R) < 1e-9, `end ${end}`);
  const half = bendTransform(p.motion, 0).apply([0.5, 0, 0]); assert.deepEqual(half, [0.5, 0, 0], 'no bend at t = 0');
  const locked = normalizePart({ id: 'd', locked: true, box: { min: [0, 0, 0], max: [1, 1, 1] }, motion: { type: 'hinge' } });
  assert.equal(locked.locked, true);
  assert.equal(normalizePart({ id: 's', sway: 2, box: { min: [0, 0, 0], max: [1, 1, 1] }, motion: { type: 'bend' } }).sway, 2);
});
