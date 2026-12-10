import assert from 'node:assert/strict';
import { PartAnimator, normalizeParts, normalizePart } from '../js/modules/part-animator.js';

class V3 { set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
class Q4 { set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } }
class C3 { setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; } }
const THREE = { Vector3: V3, Quaternion: Q4, Color: C3 };
globalThis.requestAnimationFrame ??= (f) => setTimeout(() => f(performance.now()), 4);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);
const frames = [];
globalThis.CustomEvent ??= class { constructor(t, o) { this.type = t; this.detail = o?.detail; } };
globalThis.dispatchEvent = (e) => { if (e.type === 'fumoca:partFrame') frames.push(1); return true; };

// a shoe-like object: sole (bottom), upper (middle), a lace block (top front)
const rows = [], add = (n, f) => { const s = rows.length; for (let i = 0; i < n; i++) rows.push({ c: f(i), s: [0.01, 0.01, 0.01], q: [0, 0, 0, 1], a: 1, col: [1, 1, 1] }); return [s, rows.length]; };
const sole = add(300, i => [(i % 20) / 20 - 0.5, 0.0 + (i % 3) * 0.01, Math.floor(i / 20) / 15 * 0.4 - 0.2]);
const upper = add(300, i => [(i % 20) / 20 - 0.5, 0.2 + (i % 5) * 0.02, Math.floor(i / 20) / 15 * 0.3 - 0.15]);
const laces = add(100, i => [(i % 10) / 10 * 0.2 - 0.1, 0.4 + (i % 3) * 0.01, 0.1 + Math.floor(i / 10) / 10 * 0.05]);
const rest = rows.map(r => r.c.slice());
const mesh = { packedSplats: { numSplats: rows.length,
  forEachSplat(cb) { rows.forEach((r, i) => cb(i, { x: r.c[0], y: r.c[1], z: r.c[2] }, { x: 0.01, y: 0.01, z: 0.01 }, { x: 0, y: 0, z: 0, w: 1 }, 1, { r: 1, g: 1, b: 1 })); },
  setSplat(i, c) { rows[i] = { ...rows[i], c: [c.x, c.y, c.z] }; } } };
const box = (a, b) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = a; i < b; i++) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], rest[i][k] - 1e-4); hi[k] = Math.max(hi[k], rest[i][k] + 1e-4); } return { min: lo, max: hi }; };
const parts = normalizeParts([
  { id: 'sole', name: 'Sole', box: box(...sole), motion: { type: 'slide', axis: [0, 1, 0], distance: 0 } },
  { id: 'upper', name: 'Upper', box: box(...upper), motion: { type: 'slide', axis: [0, 1, 0], distance: 0 } },
  { id: 'laces', name: 'Laces', box: box(...laces), explode: { dir: [0, 0, 1], dist: 0.5 }, motion: { type: 'slide', axis: [0, 1, 0], distance: 0 } },
]);
assert.deepEqual(parts[2].explode, { dir: [0, 0, 1], dist: 0.5 }, 'explode settings kept');
assert.equal(normalizePart({ box: { min: [0, 0, 0], max: [1, 1, 1] }, explode: { dir: ['x'] } }).explode, undefined, 'bad settings dropped');

const a = new PartAnimator(THREE, mesh, parts);
const mid = (r) => { const c = [0, 0, 0]; for (let i = r[0]; i < r[1]; i++) for (let k = 0; k < 3; k++) c[k] += rows[i].c[k]; return c.map(v => v / (r[1] - r[0])); };
const sole0 = mid(sole), upper0 = mid(upper), laces0 = mid(laces);

// 1. half way: staggered (the first part is further along than the last)
a.setExplode(0.5);
const sDone = Math.hypot(...mid(sole).map((v, k) => v - sole0[k])) / Math.hypot(...a.explodeVector([...a.parts.values()][0]));
const lDone = Math.hypot(...mid(laces).map((v, k) => v - laces0[k])) / Math.hypot(...a.explodeVector([...a.parts.values()][2]));
assert.ok(sDone > lDone + 0.1, `staggered: sole ${sDone.toFixed(2)} vs laces ${lDone.toFixed(2)}`);

// 2. fully exploded: sole goes down, upper up, laces forward by their own setting
await a.explode('open', { duration: 0.05 });
assert.ok(mid(sole)[1] < sole0[1] - 0.05, 'sole flies down (away from the middle)');
assert.ok(mid(upper)[1] > upper0[1] + 0.02 || Math.hypot(...mid(upper).map((v, k) => v - upper0[k])) > 0.05, 'upper moves out');
const lz = mid(laces)[2] - laces0[2];
assert.ok(Math.abs(lz - 0.5 * a._objectFrame().size) < 1e-3, 'laces forward by their distance: ' + lz);
assert.ok(Math.abs(mid(laces)[0] - laces0[0]) < 1e-6 && Math.abs(mid(laces)[1] - laces0[1]) < 1e-6, 'only forward');
assert.equal(a.exploded, true);
assert.ok(frames.length > 0, 'frames announced (lighting and shadows follow)');

// 3. back together: every splat exactly where it was
await a.explode('toggle', { duration: 0.05 });
assert.equal(a.exploded, false);
let worst = 0; rows.forEach((r, i) => { worst = Math.max(worst, Math.hypot(r.c[0] - rest[i][0], r.c[1] - rest[i][1], r.c[2] - rest[i][2])); });
assert.ok(worst < 1e-6, 'assembled exactly (float precision): ' + worst);

// 4. spread scales the distance
a.setExplode(1, 2);
assert.ok(Math.abs(mid(laces)[2] - laces0[2] - 2 * 0.5 * a._objectFrame().size) < 1e-3, 'spread ×2');
a.setExplode(0, 1);
a.dispose();
console.log('exploded-view: all tests passed');
