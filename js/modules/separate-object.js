/**
 * Separate an object from what it stands on (a cap from the table top):
 *  1. finds the surface it rests on (table, floor, shelf) around it
 *  2. gives the bits of that surface the selection caught back to the table
 *  3. fills the table where the object hid it — new splats in the table's own
 *     look (colour blended in from around, its grain borrowed from real splats)
 * Then the object can be made a part that's picked up and moved: no hole, no
 * leftover cap on the table. Pure apart from S (Studio's splat arrays).
 */
import { buildGrid, nearIndices, spacingOf, appendCopies } from './splat-repair.js';

const P = (S, i) => [S.positions[i * 3], S.positions[i * 3 + 1], S.positions[i * 3 + 2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

/** The plane under the object: most splats around it, with the object on one side of it. */
export function findSupport(S, objIdx, { seed = 3 } = {}) {
  const obj = new Set(objIdx);
  let c = [0, 0, 0]; for (const i of objIdx) { const p = P(S, i); c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; } c = c.map(v => v / objIdx.length);
  let R = 0; for (const i of objIdx) R = Math.max(R, Math.hypot(...sub(P(S, i), c)));
  const grid = buildGrid(S, Math.max(R / 8, 1e-6));
  const near = nearIndices(S, grid, c, R * 1.7).filter(i => !obj.has(i) && S.alive[i]);
  if (near.length < 30) throw new Error('Not enough surface around it: is the whole object selected, and the table in the scan?');
  const sp = spacingOf(S, near) || R / 40, tol = sp * 1.6;
  const r = rng(seed); let best = null;
  for (let it = 0; it < 260; it++) {
    const a = P(S, near[(r() * near.length) | 0]), b = P(S, near[(r() * near.length) | 0]), d = P(S, near[(r() * near.length) | 0]);
    const n0 = cross(sub(b, a), sub(d, a)); if (Math.hypot(...n0) < 1e-12) continue;
    let n = norm(n0); const h = dot(sub(c, a), n); if (h < 0) n = n.map(v => -v);
    if (Math.abs(h) < R * 0.12) continue;   // the object sits on it, not in it (a wall behind it is not the table)
    let cnt = 0; for (let k = 0; k < near.length; k += 2) if (Math.abs(dot(sub(P(S, near[k]), a), n)) < tol) cnt++;
    if (!best || cnt > best.cnt) best = { cnt, a, n };
  }
  if (!best || best.cnt < 15) throw new Error('Could not find the table / surface it stands on.');
  // tidy fit on the inliers
  const inl = near.filter(i => Math.abs(dot(sub(P(S, i), best.a), best.n)) < tol);
  let m = [0, 0, 0]; for (const i of inl) { const p = P(S, i); m[0] += p[0]; m[1] += p[1]; m[2] += p[2]; } m = m.map(v => v / inl.length);
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const i of inl) { const d = sub(P(S, i), m); xx += d[0] * d[0]; xy += d[0] * d[1]; xz += d[0] * d[2]; yy += d[1] * d[1]; yz += d[1] * d[2]; zz += d[2] * d[2]; }
  const t = xx + yy + zz + 1e-12; let n = best.n.slice();
  for (let k = 0; k < 30; k++) { const v = [(t - xx) * n[0] - xy * n[1] - xz * n[2], -xy * n[0] + (t - yy) * n[1] - yz * n[2], -xz * n[0] - yz * n[1] + (t - zz) * n[2]]; n = norm(v); }
  if (dot(sub(c, m), n) < 0) n = n.map(v => -v);
  const u = norm(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1])), v = cross(n, u);
  // how thick the table's own layer of splats is (the object's rim must not be taken for it)
  let rr = 0; for (const i of inl) rr += dot(sub(P(S, i), m), n) ** 2;
  const skin = Math.max(sp * 0.45, Math.sqrt(rr / inl.length) * 2.5);
  return { origin: m, n, u, v, sp, tol, skin, R, c, near };
}

/**
 * Split it off and fill under it. Returns { object (indices of the object now),
 * toTable (splats given back to the table), added (new table splats), support }.
 */
export function separateFromSupport(S, objIdx, { seed = 9, density = 1, shadow = true } = {}) {
  objIdx = objIdx.filter(i => S.alive[i]);
  if (objIdx.length < 20) throw new Error('Select the object first (sphere brush, then 🧲 Grow to the whole piece).');
  const sup = findSupport(S, objIdx);
  const { origin, n, u, v, sp, tol, skin } = sup;
  const h = (p) => dot(sub(p, origin), n), uv = (p) => { const d = sub(p, origin); return [dot(d, u), dot(d, v)]; };
  // 1. what the selection caught of the table goes back to the table
  const toTable = [], object = [];
  for (const i of objIdx) (h(P(S, i)) < skin ? toTable : object).push(i);
  if (object.length < 10) throw new Error('Everything selected lies flat on the table: select the object standing on it.');
  // 2. the footprint: where the object stands over the table (seen from above)
  const cell = sp * 1.3;
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  for (const i of object) { const [a, b] = uv(P(S, i)); u0 = Math.min(u0, a); v0 = Math.min(v0, b); u1 = Math.max(u1, a); v1 = Math.max(v1, b); }
  const pad = 4; u0 -= cell * pad; v0 -= cell * pad; u1 += cell * pad; v1 += cell * pad;
  const W = Math.max(4, Math.ceil((u1 - u0) / cell)), H = Math.max(4, Math.ceil((v1 - v0) / cell));
  if (W * H > 4e6) throw new Error('That object is very big for its detail: select less, or simplify the scan first.');
  const at = (a, b) => { const x = Math.floor((a - u0) / cell), y = Math.floor((b - v0) / cell); return x >= 0 && y >= 0 && x < W && y < H ? y * W + x : -1; };
  const foot = new Uint8Array(W * H);
  for (const i of object) { const ci = at(...uv(P(S, i))); if (ci >= 0) foot[ci] = 1; }
  // close small gaps (a ring-shaped brim leaves holes in its middle)
  const grown = foot.slice();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (!foot[y * W + x]) {
    let k = 0; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H && foot[yy * W + xx]) k++; }
    if (k >= 2) grown[y * W + x] = 1;
  }
  // fill enclosed holes: flood from the border over non-footprint cells; what's not reached is inside
  const outside = new Uint8Array(W * H), stack = [];
  for (let x = 0; x < W; x++) { stack.push(x, (H - 1) * W + x); } for (let y = 0; y < H; y++) { stack.push(y * W, y * W + W - 1); }
  while (stack.length) { const ci = stack.pop(); if (outside[ci] || grown[ci]) continue; outside[ci] = 1; const x = ci % W, y = (ci / W) | 0; if (x > 0) stack.push(ci - 1); if (x < W - 1) stack.push(ci + 1); if (y > 0) stack.push(ci - W); if (y < H - 1) stack.push(ci + W); }
  const mask = new Uint8Array(W * H); for (let ci = 0; ci < W * H; ci++) mask[ci] = outside[ci] ? 0 : 1;
  // 2b. the rest of the object down to the table: legs' feet, a shoe's sole in shadow — whatever
  // touches the object inside its footprint and stands above the table, whatever its colour
  let completed = 0;
  {
    const objSet0 = new Set(object), selSet0 = new Set(objIdx), c3 = sp * 2.2, key = (p) => Math.floor(p[0] / c3) + ',' + Math.floor(p[1] / c3) + ',' + Math.floor(p[2] / c3);
    let hiH = 0; for (const i of object) hiH = Math.max(hiH, h(P(S, i)));
    let oc = [0, 0, 0]; for (const i of object) { const p = P(S, i); oc[0] += p[0]; oc[1] += p[1]; oc[2] += p[2]; } oc = oc.map(x => x / object.length);
    const g2 = buildGrid(S, Math.max(sup.R / 8, 1e-6));
    const cand = new Map();
    for (const i of nearIndices(S, g2, oc, Math.hypot(u1 - u0, v1 - v0) * 0.75)) {
      if (!S.alive[i] || objSet0.has(i) || selSet0.has(i)) continue;
      const p = P(S, i), hh = h(p); if (hh < skin * 1.5 || hh > hiH) continue;
      const ci = at(...uv(p)); if (ci < 0 || !mask[ci]) continue;
      const k = key(p); (cand.get(k) || cand.set(k, []).get(k)).push(i);
    }
    const reached = new Set(), queue = [];
    for (const i of object) { const k = key(P(S, i)); if (!reached.has(k)) { reached.add(k); queue.push(k); } }
    while (queue.length) {
      const [x, y, z] = queue.pop().split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const k = (x + dx) + ',' + (y + dy) + ',' + (z + dz); if (reached.has(k) || !cand.has(k)) continue;
        reached.add(k); queue.push(k);
        for (const i of cand.get(k)) { object.push(i); completed++; }
      }
    }
  }
  // 3. the table as it is: its splats per cell and colour (the object's own splats don't count)
  const objSet = new Set(object), toTableSet = new Set(toTable);
  const grid = buildGrid(S, Math.max(sup.R / 8, 1e-6));
  let cc = [0, 0, 0]; for (const i of object) { const p = P(S, i); cc[0] += p[0]; cc[1] += p[1]; cc[2] += p[2]; } cc = cc.map(x => x / object.length);
  const table = nearIndices(S, grid, cc, Math.hypot(u1 - u0, v1 - v0) * 0.75).filter(i => S.alive[i] && !objSet.has(i) && Math.abs(h(P(S, i))) < tol);
  const count = new Float32Array(W * H), col = new Float32Array(W * H * 3), ring = [];
  const selSet = new Set(objIdx), ccount = new Float32Array(W * H);
  for (const i of table) {
    const ci = at(...uv(P(S, i))); if (ci < 0) continue;
    count[ci]++;
    // the table's colour only from what was never part of the selection (the object's rim is dark)
    if (selSet.has(i)) continue;
    ccount[ci]++; for (let k = 0; k < 3; k++) col[ci * 3 + k] += S.colors[i * 3 + k];
    if (!mask[ci]) ring.push(i);
  }
  if (ring.length < 10) throw new Error('Too little table around the object to copy its look from.');
  let per = 0, pc = 0; for (let ci = 0; ci < W * H; ci++) if (!mask[ci] && count[ci] > 0) { per += count[ci]; pc++; }
  per = pc ? per / pc : 1;
  // colour field: average where there is table, blended in towards the middle of the footprint
  const have = new Uint8Array(W * H), fld = new Float32Array(W * H * 3);
  for (let ci = 0; ci < W * H; ci++) if (ccount[ci] > 0 && !mask[ci]) { have[ci] = 1; for (let k = 0; k < 3; k++) fld[ci * 3 + k] = col[ci * 3 + k] / ccount[ci]; }
  for (let pass = 0; pass < W + H; pass++) {
    let changed = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const ci = y * W + x; if (have[ci]) continue;
      let r = 0, g = 0, b = 0, k = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (have[j] === 1) { r += fld[j * 3]; g += fld[j * 3 + 1]; b += fld[j * 3 + 2]; k++; } }
      if (k) { fld[ci * 3] = r / k; fld[ci * 3 + 1] = g / k; fld[ci * 3 + 2] = b / k; have[ci] = 2; changed++; }
    }
    for (let ci = 0; ci < W * H; ci++) if (have[ci] === 2) have[ci] = 1;
    if (!changed) break;
  }
  // the table's grain: how its real splats differ from their cell's average
  const grain = ring.map(i => { const ci = at(...uv(P(S, i))); return { i, d: [0, 1, 2].map(k => S.colors[i * 3 + k] - fld[ci * 3 + k]), h: h(P(S, i)) }; });
  // the bits given back to the table take the table's colour (no dark ring where the object stood)
  const C0 = 0.28209479177387814, sh = S.shCoefficients, attrs = S.shAttributes;
  const setDc = (i, c, val) => { if (!sh) return; const dc = (val - 0.5) / C0, attr = `f_dc_${c}`; if (sh[attr] && typeof sh[attr] === 'object') sh[attr][i] = dc; else if (Array.isArray(attrs)) { const a = attrs.indexOf(attr); if (a >= 0 && sh.length) sh[i * attrs.length + a] = dc; } };
  for (const i of toTable) { const ci = at(...uv(P(S, i))); if (ci < 0) continue; const g = grain[(i * 7919) % grain.length]; for (let k = 0; k < 3; k++) { S.colors[i * 3 + k] = Math.min(1, Math.max(0, fld[ci * 3 + k] + g.d[k] * 0.8)); setDc(i, k, S.colors[i * 3 + k]); } if (S.paintColors?.length === S.alive.length * 3) S.paintColors[i * 3] = S.paintColors[i * 3 + 1] = S.paintColors[i * 3 + 2] = -1; if (S.attrEdited) S.attrEdited[i] = 1; }
  // its shadow on the table goes with it: table splats under it that are darker than the table around get its colour
  let unshadowed = 0;
  if (shadow) for (const i of table) {
    if (selSet.has(i)) continue;
    const ci = at(...uv(P(S, i))); if (ci < 0 || !mask[ci]) continue;
    const L = S.colors[i * 3] * 0.3 + S.colors[i * 3 + 1] * 0.59 + S.colors[i * 3 + 2] * 0.11, Lf = fld[ci * 3] * 0.3 + fld[ci * 3 + 1] * 0.59 + fld[ci * 3 + 2] * 0.11;
    if (L > Lf * 0.85) continue;
    const g = grain[(i * 104729) % grain.length];
    for (let k = 0; k < 3; k++) { S.colors[i * 3 + k] = Math.min(1, Math.max(0, fld[ci * 3 + k] + g.d[k] * 0.8)); setDc(i, k, S.colors[i * 3 + k]); }
    if (S.paintColors?.length === S.alive.length * 3) S.paintColors[i * 3] = S.paintColors[i * 3 + 1] = S.paintColors[i * 3 + 2] = -1;
    if (S.attrEdited) S.attrEdited[i] = 1;
    unshadowed++;
  }
  // 4. fill: as many splats per cell as the table has, minus what's already there
  const r = rng(seed), src = [], pos = [], cols = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ci = y * W + x; if (!mask[ci]) continue;
    const want = Math.max(0, per * density - count[ci]);
    let k = Math.floor(want) + (r() < want - Math.floor(want) ? 1 : 0);
    while (k-- > 0) {
      const g = grain[(r() * grain.length) | 0];
      const a = u0 + (x + r()) * cell, b = v0 + (y + r()) * cell, hh = Math.max(-tol * 0.5, Math.min(tol * 0.5, g.h));
      src.push(g.i);
      pos.push(origin[0] + u[0] * a + v[0] * b + n[0] * hh, origin[1] + u[1] * a + v[1] * b + n[1] * hh, origin[2] + u[2] * a + v[2] * b + n[2] * hh);
      cols.push(...[0, 1, 2].map(q => Math.min(1, Math.max(0, fld[ci * 3 + q] + g.d[q] * 0.8))));
    }
  }
  const oldN = S.alive.length;
  if (src.length) {
    appendCopies(S, src, Float32Array.from(pos), { select: false });
    for (let k = 0; k < src.length; k++) for (let q = 0; q < 3; q++) S.colors[(oldN + k) * 3 + q] = cols[k * 3 + q];
    if (S.paintColors?.length === S.alive.length * 3) for (let k = oldN; k < S.alive.length; k++) S.paintColors[k * 3] = S.paintColors[k * 3 + 1] = S.paintColors[k * 3 + 2] = -1;
  }
  S.attrVersion = (S.attrVersion || 0) + 1;
  return { object, toTable, added: src.length, unshadowed, completed, support: { origin, n }, footprintCells: mask.reduce((a, b) => a + b, 0) };
}
