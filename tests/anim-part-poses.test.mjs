// States from scans: a part passes through measured poses along the true screw path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePart, partTransform, posesAt, screwBetween } from '../js/modules/part-animator.js';

const box = { min: [0, 0, 0], max: [1, 0.1, 1] };
const quat = (axis, deg) => { const n = Math.hypot(...axis), a = deg * Math.PI / 360, s = Math.sin(a); return [axis[0] / n * s, axis[1] / n * s, axis[2] / n * s, Math.cos(a)]; };
const rot = (q, v) => { const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]); return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)]; };
// a hinge about axis `a` through `c` by `deg` as a pose {q, t}: x' = R x + (c − R c)
const hingePose = (a, c, deg) => { const q = quat(a, deg), rc = rot(q, c); return { q, t: [c[0] - rc[0], c[1] - rc[1], c[2] - rc[2]] }; };
const near = (a, b, eps = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < eps);

test('a hinge given by its half and full scans is followed exactly in between', () => {
  const axis = [1, 0, 0], c = [0, 0, 1];   // a bin lid hinged along its back edge
  const half = hingePose(axis, c, -50), full = hingePose(axis, c, -100);
  const part = normalizePart({ id: 'lid', box, motion: { type: 'poses', poses: [{ at: 0.5, ...half }, { at: 1, ...full }] } });
  assert.equal(part.motion.type, 'poses');
  assert.equal(part.motion.poses.length, 2);
  const corner = [1, 0.1, 0];               // the front corner of the lid
  for (const [t, deg] of [[0.25, -25], [0.5, -50], [0.75, -75], [1, -100]]) {
    const want = hingePose(axis, c, deg), wp = rot(want.q, corner).map((v, i) => v + want.t[i]);
    const got = partTransform(part, t).apply(corner);
    assert.ok(near(got, wp, 1e-6), `t=${t}: ${got} vs ${wp}`);
  }
  // closed is exactly closed
  assert.ok(near(partTransform(part, 0).apply(corner), corner));
});

test('two different mechanisms in a row (flip phone: hinge, then slide) follow each step', () => {
  const step1 = hingePose([0, 0, 1], [0, 0, 0], 90);
  const step2 = { q: step1.q, t: [step1.t[0], step1.t[1] + 0.5, step1.t[2]] };   // then it slides up 0.5
  const part = normalizePart({ id: 'p', box, motion: { type: 'poses', poses: [{ at: 0.6, ...step1 }, { at: 1, ...step2 }] } });
  const p = [1, 0, 0];
  const mid = partTransform(part, 0.8).apply(p);
  const a = rot(step1.q, p).map((v, i) => v + step1.t[i]);
  assert.ok(near(mid, [a[0], a[1] + 0.25, a[2]], 1e-6), 'halfway through the slide');
});

test('screw of a pure translation is a slide; bad poses are dropped', () => {
  const sc = screwBetween({ q: [0, 0, 0, 1], t: [0, 0, 0] }, { q: [0, 0, 0, 1], t: [0, 2, 0] });
  assert.deepEqual(sc.slide, [0, 2, 0]);
  const part = normalizePart({ id: 'x', box, motion: { type: 'poses', poses: [{ at: 1, q: [0, 0, 0, 0], t: [0, 0, 0] }, { at: 'x', q: [0, 0, 0, 1], t: [1, 0, 0] }, null] } });
  assert.equal(part.motion.poses.length, 1);
  assert.equal(part.motion.poses[0].at, 1);
  assert.ok(near(posesAt(part.motion.poses, 0.5).t, [0.5, 0, 0]));
});
