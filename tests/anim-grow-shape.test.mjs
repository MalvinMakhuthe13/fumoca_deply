import assert from 'node:assert/strict';
import { growPiece } from '../js/modules/piece-grow.js';
// a white table with a white cup standing on it, a box on the far side (same colour)
const P = [], C = [];
const add = (x, y, z) => { P.push(x, y, z); C.push(0.9, 0.9, 0.9); };
for (let x = -60; x <= 60; x++) for (let z = -60; z <= 60; z++) { const X = x * 0.01, Z = z * 0.01; if (Math.hypot(X, Z) > 0.1) add(X, 0, Z); }
for (let a = 0; a < 90; a++) for (let h = 0; h <= 25; h++) { const t = a / 90 * Math.PI * 2; add(Math.cos(t) * 0.1, h * 0.01, Math.sin(t) * 0.1); }   // the cup wall
const n = P.length / 3, cupFrom = n - 90 * 26;
const pos = new Float32Array(P), col = new Float32Array(C), alive = new Uint8Array(n).fill(1), sel = new Uint8Array(n);
for (let i = cupFrom; i < n; i++) if (P[i * 3 + 1] > 0.15 && P[i * 3] > 0.08) sel[i] = 1;   // a dab on the cup
const cell = 0.022;
const colourOnly = growPiece(pos, col, alive, sel, { cell, tolerance: 0.1, shape: false });
let tableC = 0; for (let i = 0; i < cupFrom; i++) tableC += colourOnly[i];
assert.ok(tableC > cupFrom * 0.8, 'colour only spills onto the whole table: ' + tableC);
const m = growPiece(pos, col, alive, sel, { cell, tolerance: 0.1, shape: true, crease: 35, viewFrom: [0.3, 1.2, 1.5] });
let cup = 0, table = 0; for (let i = 0; i < n; i++) if (m[i]) (i >= cupFrom ? cup++ : table++);
assert.ok(cup > (n - cupFrom) * 0.85, 'the whole cup: ' + cup + '/' + (n - cupFrom));
let far = 0; for (let i = 0; i < cupFrom; i++) if (m[i] && Math.hypot(P[i*3], P[i*3+2]) > 0.16) far++;
console.log('leak', table, 'beyond the rim zone', far);
assert.ok(far < 20, 'nothing beyond the contact ring: ' + far);
console.log('anim-grow-shape ok', { cup, table });
// a white box on the white table: convex edges are crossed (all its faces), the table is not
{
  const P = [], add = (x, y, z) => P.push(x, y, z);
  for (let x = -60; x <= 60; x++) for (let z = -60; z <= 60; z++) { const X = x * 0.01, Z = z * 0.01; if (Math.abs(X) > 0.1 || Math.abs(Z) > 0.1) add(X, 0, Z); }
  const boxFrom = P.length / 3;
  for (let a = -10; a <= 10; a++) for (let b = -10; b <= 10; b++) {
    const A = a * 0.01, B = b * 0.01;
    add(A, 0.2, B);                                   // top
    if (b >= -10) { add(A, (B + 0.1), 0.1); add(A, (B + 0.1), -0.1); add(0.1, (B + 0.1), A); add(-0.1, (B + 0.1), A); }  // sides
  }
  const n = P.length / 3, pos = new Float32Array(P), col = new Float32Array(n * 3).fill(0.9), alive = new Uint8Array(n).fill(1), sel = new Uint8Array(n);
  for (let i = boxFrom; i < n; i++) if (Math.abs(P[i * 3 + 2] - 0.1) < 1e-6 && P[i * 3 + 1] > 0.08 && P[i * 3 + 1] < 0.14 && Math.abs(P[i * 3]) < 0.04) sel[i] = 1;
  const m = growPiece(pos, col, alive, sel, { cell: 0.022, tolerance: 0.1, shape: true, crease: 35, viewFrom: [0.6, 0.8, 1.0] });
  let box = 0, top = 0, back = 0, right = 0, far = 0;
  for (let i = 0; i < n; i++) if (m[i]) { if (i >= boxFrom) { box++; if (P[i * 3 + 1] === 0.2 || Math.abs(P[i*3+1] - 0.2) < 1e-6) top++; if (Math.abs(P[i * 3 + 2] + 0.1) < 1e-6) back++; if (Math.abs(P[i * 3] - 0.1) < 1e-6) right++; } else if (Math.max(Math.abs(P[i*3]), Math.abs(P[i*3+2])) > 0.16) far++; }
  const miss = {}; for (let i = boxFrom; i < n; i++) if (!m[i]) { const k = (P[i*3+1]).toFixed(2); miss[k] = (miss[k] || 0) + 1; }
  console.log('box', { box, of: n - boxFrom, top, right, back, far });
  assert.ok(top > 300 && right > 300, 'the faces you see, across its edges');
  assert.ok(far < 20, 'table stays');
}
console.log('anim-grow-shape box ok');
