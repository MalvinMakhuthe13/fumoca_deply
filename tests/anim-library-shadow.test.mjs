import assert from 'node:assert/strict';
import { packObject, placeObject } from '../js/modules/scene-library.js';
import { groundMap } from '../js/modules/contact-shadow.js';
// a little object (a 10 cm cube of splats) standing on y = 0.5, kept and dropped elsewhere
const pts = []; for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) for (let z = 0; z < 5; z++) pts.push(1 + x * 0.025, 0.5 + y * 0.025, 2 + z * 0.025);
const n = pts.length / 3;
const S = { positions: new Float32Array(pts), colors: new Float32Array(n * 3).fill(0.2), opacity: new Float32Array(n).fill(0.9), alive: new Uint8Array(n).fill(1), selected: new Uint8Array(n).fill(1), scaleXYZ: new Float32Array(n * 3).fill(0.01), rotation: new Float32Array(n * 4) };
const o = packObject(S, Array.from({ length: n }, (_, i) => i), { name: 'Cube' });
assert.equal(o.n, n); assert.ok(Math.abs(o.base[1] - 0.5) < 1e-6 && Math.abs(o.base[0] - 1.05) < 1e-6, 'its base: ' + o.base);
const idx = placeObject(S, o, [3, 0, 0]);
assert.equal(S.alive.length, 2 * n); assert.equal(idx.length, n); assert.equal(S.alive[idx[0]], 1); assert.equal(S.selected[idx[0]], 1);
let low = Infinity; for (const i of idx) low = Math.min(low, S.positions[i * 3 + 1]);
assert.ok(Math.abs(low) < 1e-6, 'stands on the spot: ' + low);
assert.ok(Math.abs(S.colors[idx[3] * 3] - 0.2) < 1e-6 && Math.abs(S.opacity[idx[3]] - 0.9) < 1e-6, 'keeps its look');
// the floor under things, seen from above
const fl = []; for (let x = 0; x < 40; x++) for (let z = 0; z < 40; z++) fl.push(x * 0.05, 0, z * 0.05);
for (let x = 0; x < 10; x++) for (let z = 0; z < 10; z++) fl.push(0.5 + x * 0.05, 0.4, 0.5 + z * 0.05);   // a table top at 0.4
const G = groundMap(new Float32Array(fl), fl.length / 3, { up: [0, 1, 0], cell: 0.05 });
assert.ok(Math.abs(G.under([1.5, 1, 1.5], 1) - 0) < 1e-6, 'floor');
assert.ok(Math.abs(G.under([0.7, 1, 0.7], 1) - 0.4) < 1e-6, 'the table under it');
assert.ok(Math.abs(G.under([0.7, 0.2, 0.7], 0.2) - 0) < 1e-6, 'under the table: the floor');
console.log('anim-library-shadow ok');
