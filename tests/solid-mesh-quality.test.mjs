// Solid mesh quality: loose fuzz must not become crust/holes, depth spikes are
// cleaned, and a room meshed "from inside" keeps what's in the room.
import assert from 'node:assert/strict';
import { gaussiansToSolidMesh, filterDepth, interiorCameras, robustBounds } from '../js/modules/solid-mesh.js';

let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function makeSet(points) {
  const n = points.length;
  const g = { count: n, positions: new Float32Array(n * 3), colors: new Float32Array(n * 3).fill(0.7), opacities: new Float32Array(n), scales: new Float32Array(n * 3), rotations: new Float32Array(n * 4) };
  points.forEach((p, i) => { g.positions.set(p.pos, i * 3); g.opacities[i] = p.op; g.scales.set([p.s, p.s, p.s], i * 3); g.rotations[i * 4] = 1; });
  return g;
}
function holes(mesh) {
  const I = mesh.indices, P = mesh.positions, nv = P.length / 3, map = new Map(), id = new Uint32Array(nv);
  for (let v = 0; v < nv; v++) { const k = [0, 1, 2].map(a => Math.round(P[v * 3 + a] * 1e5)).join(); if (!map.has(k)) map.set(k, map.size); id[v] = map.get(k); }
  const e = new Map();
  for (let f = 0; f < I.length; f += 3) for (let j = 0; j < 3; j++) { const a = id[I[f + j]], b = id[I[f + (j + 1) % 3]]; const k = a < b ? a * 1e7 + b : b * 1e7 + a; e.set(k, (e.get(k) || 0) + 1); }
  let open = 0; for (const c of e.values()) if (c === 1) open++;
  return open;
}

// 1. A sphere skin with faint haze around it: the haze must not leave crust.
const pts = [];
for (let i = 0; i < 9000; i++) { const u = rnd() * 2 - 1, t = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u); pts.push({ pos: [s * Math.cos(t), s * Math.sin(t), u], op: 0.9, s: 0.04 }); }
for (let i = 0; i < 2500; i++) { const r = 1.3 + rnd() * 0.6, u = rnd() * 2 - 1, t = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u); pts.push({ pos: [r * s * Math.cos(t), r * s * Math.sin(t), r * u], op: 0.12 + rnd() * 0.2, s: 0.05 }); }
const g = makeSet(pts);
const opts = { views: 18, viewSize: 192, resolution: 72, atlasSize: 1024 };
const cleaned = await gaussiansToSolidMesh(g, opts);
const raw = await gaussiansToSolidMesh(g, { ...opts, clean: false, fillHoles: false });
const far = (m) => { let n = 0; for (let v = 0; v < m.positions.length; v += 3) if (Math.hypot(m.positions[v], m.positions[v + 1], m.positions[v + 2]) > 1.2) n++; return n / (m.positions.length / 3); };
assert.ok(far(cleaned) < 0.02, `haze became mesh: ${(100 * far(cleaned)).toFixed(1)}% of vertices are outside the object`);
assert.ok(holes(cleaned) <= holes(raw), `cleaning/filling should not add holes (${holes(cleaned)} vs ${holes(raw)})`);

// 2. Depth clean-up removes a lone spike and keeps a flat patch.
const W = 9, H = 9, d = new Float32Array(W * H).fill(2); d[4 * W + 4] = 3; d[0] = NaN;
const lonely = new Float32Array(W * H).fill(NaN); lonely[40] = 2;
const f = filterDepth(d, W, H, 0.1);
assert.equal(f[4 * W + 4], 2, 'spike pulled back to its neighbours');
assert.ok(Number.isNaN(filterDepth(lonely, W, H, 0.1)[40]), 'an isolated reading is dropped');

// 3. Room mode: cameras stand inside the room's box.
const roomPts = [];
for (let i = 0; i < 12000; i++) { const face = i % 6, a = rnd() * 2 - 1, b = rnd() * 2 - 1, p = [a * 3, b * 1.2, (rnd() * 2 - 1) * 2]; p[[0, 1, 2][face >> 1]] = (face & 1 ? 1 : -1) * [3, 1.2, 2][face >> 1]; roomPts.push({ pos: p, op: 0.9, s: 0.06 }); }
for (let i = 0; i < 3000; i++) roomPts.push({ pos: [(rnd() - 0.5) * 0.8, -1.2 + rnd() * 0.8, (rnd() - 0.5) * 0.8], op: 0.95, s: 0.04 });   // a table in the middle
const rg = makeSet(roomPts), rb = robustBounds(rg.positions, rg.count);
for (const c of interiorCameras(rb)) assert.ok([0, 1, 2].every(k => c.eye[k] > rb.min[k] && c.eye[k] < rb.max[k]), 'room camera inside the room');
const room = await gaussiansToSolidMesh(rg, { ...opts, scene: 'room' });
let middle = 0; for (let v = 0; v < room.positions.length; v += 3) if (Math.abs(room.positions[v]) < 0.6 && Math.abs(room.positions[v + 2]) < 0.6 && room.positions[v + 1] < -0.3) middle++;
assert.ok(middle > 30, 'meshed from inside, the table in the middle of the room is kept');
assert.equal(room.stats.interior, true);

console.log('Solid mesh quality: haze not meshed, depth spikes cleaned, room meshed from inside — all pass');
