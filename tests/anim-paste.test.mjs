import assert from 'node:assert/strict';
import { copyPiece, placePiece, pasteLook, pasteSplats } from '../js/modules/splat-repair.js';
// a floor: a crisp red patch on the left, a blurry grey stain on the right
const pos = [], col = [], sc = [], op = [];
for (let x = 0; x < 40; x++) for (let z = 0; z < 20; z++) { pos.push(x * 0.05, 0, z * 0.05); const red = x >= 4 && x < 12 && z >= 6 && z < 14; col.push(red ? 1 : 0.5, red ? 0 : 0.5, red ? 0 : 0.5); sc.push(...(x < 20 ? [0.02, 0.002, 0.02] : [0.08, 0.02, 0.08])); op.push(x < 20 ? 1 : 0.4); }
const n = pos.length / 3;
const mk = () => ({ count: n, positions: new Float32Array(pos), colors: new Float32Array(col), scaleXYZ: new Float32Array(sc), opacity: new Float32Array(op), alive: new Uint8Array(n).fill(1), selected: new Uint8Array(n) });
const sel = []; for (let i = 0; i < n; i++) { const x = Math.round(pos[i * 3] / 0.05), z = Math.round(pos[i * 3 + 2] / 0.05); if (x >= 4 && x < 12 && z >= 6 && z < 14) sel.push(i); }
// paint the look: nothing moves, nothing is added, the stain turns red and crisp
let S = mk(); const before = S.positions.slice();
const piece = copyPiece(S, sel);
assert.ok(Math.abs(Math.abs(piece.n[1]) - 1) < 1e-3, 'floor normal');
const target = [1.5, 0, 0.5], placed = placePiece(piece, target, [0, 1, 0], 0);
const r = pasteLook(S, piece, placed, {});
assert.ok(r.changed > 30, 'changed ' + r.changed);
assert.deepEqual([...S.positions], [...before]);
const i = 30 * 20 + 10;

assert.ok(S.colors[i * 3] > 0.9 && S.colors[i * 3 + 1] < 0.1 && S.scaleXYZ[i * 3] < 0.03, 'red and crisp');
assert.ok(S.colors[(38 * 20 + 10) * 3 + 1] > 0.4, 'outside the drop is untouched');
// spun 90°: still lands on the floor
const p2 = placePiece(piece, target, [0, 1, 0], 90);
for (let k = 0; k < sel.length; k++) assert.ok(Math.abs(p2.pos[k * 3 + 1]) < 1e-6);
// drop real copies, replacing what's under them
S = mk(); const pc = copyPiece(S, sel), res = pasteSplats(S, pc, placePiece(pc, target, [0, 1, 0], 0), {});
assert.equal(res.added, sel.length); assert.ok(res.removed > 30 && res.removed <= sel.length + 20, 'removed ' + res.removed);
assert.equal(S.alive.length, n + sel.length);
console.log('anim-paste ok');
