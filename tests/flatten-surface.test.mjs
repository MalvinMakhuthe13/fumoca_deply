import assert from 'node:assert/strict';
import { planFlatten, applyFlatten, eigenSym3, quatFromBasis, quatAxis, flattenSettings } from '../js/modules/flatten-surface.js';

// eigen: diag
const e = eigenSym3([3, 0, 0, 1, 0, 2]);
assert.deepEqual(e.values.map(v => +v.toFixed(6)), [3, 2, 1]);
// basis -> quaternion -> axes round trip
const u = [0, 1, 0], v = [0, 0, 1], n = [1, 0, 0];
const q = quatFromBasis(u, v, n);
for (const [k, want] of [[0, u], [1, v], [2, n]]) quatAxis(q, k).forEach((c, i) => assert.ok(Math.abs(c - want[i]) < 1e-9));

// A tilted noisy plane of splats standing at random angles, plus a ball (a corner-free blob that is not planar)
let seed = 5; const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const N = 3000, B = 400, n0 = norm([0.3, 1, 0.2]);
function norm(a) { const l = Math.hypot(...a); return a.map(x => x / l); }
const positions = new Float32Array((N + B) * 3), scaleXYZ = new Float32Array((N + B) * 3), rotation = new Float32Array((N + B) * 4), alive = new Uint8Array(N + B).fill(1), opacity = new Float32Array(N + B).fill(0.9);
const t1 = norm([1, -0.3, 0]); const t2 = [n0[1] * t1[2] - n0[2] * t1[1], n0[2] * t1[0] - n0[0] * t1[2], n0[0] * t1[1] - n0[1] * t1[0]];
for (let i = 0; i < N; i++) {
  const a = (r() - 0.5) * 4, b = (r() - 0.5) * 4, h = (r() - 0.5) * 0.03;    // depth noise
  for (let k = 0; k < 3; k++) positions[i * 3 + k] = t1[k] * a + t2[k] * b + n0[k] * h;
  scaleXYZ.set([0.06, 0.004, 0.02], i * 3);                                    // needle-ish, random orientation
  const qq = norm([r() - .5, r() - .5, r() - .5, r() - .5]); rotation.set(qq, i * 4);
}
for (let i = N; i < N + B; i++) {
  const th = r() * Math.PI * 2, ph = Math.acos(2 * r() - 1), rad = 0.3;
  positions.set([5 + rad * Math.sin(ph) * Math.cos(th), 5 + rad * Math.sin(ph) * Math.sin(th), 5 + rad * Math.cos(ph)], i * 3);
  scaleXYZ.set([0.02, 0.02, 0.02], i * 3); rotation.set([1, 0, 0, 0], i * 4);
}
const state = { positions, scaleXYZ, rotation, alive, opacity, scale: new Float32Array(N + B) };
const depthRms = () => { let s = 0; for (let i = 0; i < N; i++) { const d = positions[i * 3] * n0[0] + positions[i * 3 + 1] * n0[1] + positions[i * 3 + 2] * n0[2]; s += d * d; } return Math.sqrt(s / N); };
const before = depthRms();

assert.equal(planFlatten(state, { strength: 0 }).pos.size, 0, 'strength 0 changes nothing');
const plan = planFlatten(state, { strength: 80 });
assert.ok(plan.ok && plan.stats.flattened > N * 0.8, `most surface splats flattened (${plan.stats.flattened})`);
const res = applyFlatten(state, plan);
assert.ok(depthRms() < before * 0.45, `surface noise reduced ${before.toFixed(4)} → ${depthRms().toFixed(4)}`);
let aligned = 0, checked = 0, ratioOk = 0;
const set = flattenSettings(80);
for (let i = 0; i < N; i++) {
  if (!plan.rot.has(i)) continue; checked++;
  const qq = [...rotation.subarray(i * 4, i * 4 + 4)];
  const sz = [scaleXYZ[i * 3], scaleXYZ[i * 3 + 1], scaleXYZ[i * 3 + 2]];
  const thinAxis = sz.indexOf(Math.min(...sz));
  if (Math.abs(quatAxis(qq, thinAxis).reduce((s, c, k) => s + c * n0[k], 0)) > 0.95) aligned++;
  const s = [...sz].sort((a, b) => b - a); if (s[0] <= s[1] * set.ratio + 1e-6 && s[2] <= s[1] * set.thin + 1e-6) ratioOk++;
}
assert.ok(aligned / checked > 0.9, `splats lie flat in the surface (${aligned}/${checked})`);
assert.equal(ratioOk, checked, 'every flattened splat is a proper disc (no needles)');
// a round shape keeps its shape: its splats lie tangent to the ball, the radius barely changes
let rsum = 0, tangent = 0, touched = 0;
for (let i = N; i < N + B; i++) {
  const d = [positions[i * 3] - 5, positions[i * 3 + 1] - 5, positions[i * 3 + 2] - 5]; const rr = Math.hypot(...d); rsum += rr;
  if (plan.rot.has(i)) { touched++; const qq = [...rotation.subarray(i * 4, i * 4 + 4)]; const sz = [scaleXYZ[i * 3], scaleXYZ[i * 3 + 1], scaleXYZ[i * 3 + 2]];
    if (Math.abs(quatAxis(qq, sz.indexOf(Math.min(...sz))).reduce((s2, c, k) => s2 + c * d[k] / rr, 0)) > 0.8) tangent++; }
}
assert.ok(Math.abs(rsum / B - 0.3) < 0.03, `ball keeps its radius (${(rsum / B).toFixed(3)})`);
assert.ok(!touched || tangent / touched > 0.8, `splats on a ball lie tangent to it (${tangent}/${touched})`);
assert.equal(res.edited.reduce((a, b) => a + b, 0), plan.scl.size);
console.log('flatten surfaces tests: all checks passed', plan.stats);
