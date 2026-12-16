import assert from 'node:assert/strict';
import { cloneLook } from '../js/modules/splat-repair.js';
// a flat floor: left half crisp red, right half blurry grey
const pos = [], col = [], sc = [], op = [];
for (let x = 0; x < 40; x++) for (let z = 0; z < 20; z++) {
  pos.push(x * 0.05, 0, z * 0.05);
  const left = x < 20; col.push(left ? 1 : 0.5, left ? 0 : 0.5, left ? 0 : 0.5); sc.push(...(left ? [0.02, 0.002, 0.02] : [0.08, 0.02, 0.08])); op.push(left ? 1 : 0.4);
}
const n = pos.length, S = { count: n, positions: new Float32Array(pos), colors: new Float32Array(col), scaleXYZ: new Float32Array(sc), opacity: new Float32Array(op), alive: new Uint8Array(n).fill(1) };
const before = S.positions.slice();
const r = cloneLook(S, [0.5, 0, 0.5], [1.5, 0, 0.5], 0.3, { strength: 1 });
assert.ok(r.changed > 20, 'changed ' + r.changed);
assert.deepEqual([...S.positions], [...before], 'nothing moved');
const i = 30 * 20 + 10;   // in the middle of the brush
assert.ok(S.colors[i * 3] > 0.9 && S.colors[i * 3 + 1] < 0.1, 'took the red');
assert.ok(S.scaleXYZ[i * 3] < 0.03 && S.opacity[i] > 0.9, 'crisper');
assert.equal(S.count, n);
console.log('anim-clonelook ok');
