import assert from 'node:assert/strict';
import { separateFromSupport } from '../js/modules/separate-object.js';
// a wooden table (brown, with grain) with a cap on it: under the cap the scan saw no table
const pos = [], col = [];
let s = 5; const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
for (let x = -50; x <= 50; x++) for (let z = -50; z <= 50; z++) { const X = x * 0.01, Z = z * 0.01; if (Math.hypot(X, Z) < 0.1) continue; pos.push(X, 0, Z); const g = 0.05 * Math.sin(X * 60); col.push(0.55 + g, 0.35 + g, 0.2 + g); }
const tableN = pos.length / 3;
for (let a = 0; a < 80; a++) for (let e = 0; e <= 20; e++) { const t = a / 80 * Math.PI * 2, ph = e / 20 * Math.PI / 2; pos.push(Math.cos(t) * Math.cos(ph) * 0.1, Math.sin(ph) * 0.08, Math.sin(t) * Math.cos(ph) * 0.1); col.push(0.1, 0.1, 0.12); }
const n = pos.length / 3;
const S = { positions: new Float32Array(pos), colors: new Float32Array(col), alive: new Uint8Array(n).fill(1), selected: new Uint8Array(n), opacity: new Float32Array(n).fill(1), scaleXYZ: new Float32Array(n * 3).fill(0.005), rotation: new Float32Array(n * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)) };
// the selection: the cap, plus a little of the table round it (a grow can catch some)
const sel = []; for (let i = 0; i < n; i++) { const x = pos[i * 3], z = pos[i * 3 + 2]; if (i >= tableN || Math.hypot(x, z) < 0.115) sel.push(i); }
const r = separateFromSupport(S, sel);
assert.ok(Math.abs(Math.abs(r.support.n[1]) - 1) < 0.01 && r.support.n[1] > 0, 'found the table, facing up');
assert.ok(r.toTable.filter(i => i < tableN).length > 20, 'table bits given back');
assert.ok(r.object.every(i => i >= tableN) && r.object.length >= n - tableN - 2 * 80, 'the cap is the object (all but the rim touching the table): ' + r.object.length);
assert.ok(r.added > 200, 'filled under it: ' + r.added);
// the new splats lie on the table, inside where the cap stood, in the table's colour
let inside = 0, flat = 0, brown = 0;
for (let k = n; k < S.alive.length; k++) {
  const x = S.positions[k * 3], y = S.positions[k * 3 + 1], z = S.positions[k * 3 + 2];
  if (Math.hypot(x, z) < 0.12) inside++; if (Math.abs(y) < 0.01) flat++;
  if (S.colors[k * 3] > 0.4 && S.colors[k * 3 + 2] < 0.3) brown++;
}
const added = S.alive.length - n;
assert.ok(inside > added * 0.9 && flat === added && brown > added * 0.95, JSON.stringify({ inside, flat, brown, added }));
console.log('anim-separate ok', { added, toTable: r.toTable.length });
