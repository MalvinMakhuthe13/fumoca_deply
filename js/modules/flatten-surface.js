/**
 * Flatten surfaces — makes a Gaussian scan read as clean, flat surfaces.
 *
 * Why scans look spiky: a splat is an ellipsoid. On a real surface it should
 * lie flat in the surface like a coin on a table. Badly trained splats stand
 * up at an angle, so from the side they show as sharp lines (spikes), and
 * splats sitting a little in front of or behind the surface make it bumpy.
 *
 * For every splat with enough neighbours this:
 *   1. fits the local surface (plane through its neighbours, robust PCA),
 *   2. turns the splat to lie flat in that plane (its thin axis = normal),
 *   3. pulls it onto the plane (removes the depth noise),
 *   4. keeps it a proper disc: long ≤ `ratio` × middle, thin ≤ `thin` × middle.
 * Corners, edges and thin parts (no clear plane) are left alone.
 *
 * Pure functions on plain arrays. Rotation layout is FUMOCA's [w, x, y, z].
 */

const lerp = (a, b, t) => a + (b - a) * t;

/** Settings for strength 0..100. */
export function flattenSettings(strengthPct) {
  const s = Math.max(0, Math.min(100, Number(strengthPct) || 0)) / 100;
  return {
    s,
    pull: lerp(0, 0.9, s),            // how far onto the plane
    turn: lerp(0, 1, Math.min(1, s * 1.4)),  // how much to lay flat (full from ~70 %)
    ratio: lerp(8, 2.5, s),          // long ÷ middle allowed
    thin: lerp(0.6, 0.12, s),        // thin ÷ middle allowed
    planar: lerp(0.18, 0.5, s),      // how flat the neighbourhood must be (thickness ÷ spread)
  };
}

/** Symmetric 3x3 eigen-decomposition (Jacobi). Returns { values:[l0,l1,l2] desc, vectors:[[..],[..],[..]] }. */
export function eigenSym3(m) {
  const a = [[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 12; sweep++) {
    let off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-18) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[p][q]) < 1e-20) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[k][p], akq = a[k][q];
        a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p][k], aqk = a[q][k];
        a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k][p], vkq = v[k][q];
        v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq;
      }
    }
  }
  const idx = [0, 1, 2].sort((i, j) => a[j][j] - a[i][i]);
  return { values: idx.map(i => a[i][i]), vectors: idx.map(i => [v[0][i], v[1][i], v[2][i]]) };
}

/** Quaternion [w,x,y,z] from an orthonormal basis given as columns u, v, n. */
export function quatFromBasis(u, v, n) {
  const m00 = u[0], m01 = v[0], m02 = n[0];
  const m10 = u[1], m11 = v[1], m12 = n[1];
  const m20 = u[2], m21 = v[2], m22 = n[2];
  const tr = m00 + m11 + m22;
  let w, x, y, z;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2; w = 0.25 * s; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2; w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2; w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2; w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s;
  }
  const len = Math.hypot(w, x, y, z) || 1;
  return [w / len, x / len, y / len, z / len];
}

/** Local axis k (0,1,2) of quaternion [w,x,y,z] in world space. */
export function quatAxis(q, k) {
  const [w, x, y, z] = q;
  if (k === 0) return [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
  if (k === 1) return [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
  return [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Spherical-linear blend of two unit quaternions [w,x,y,z]. */
function slerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const bb = d < 0 ? b.map(v => -v) : b; d = Math.abs(d);
  if (d > 0.9995) return norm4(a.map((v, i) => v + (bb[i] - v) * t));
  const th = Math.acos(Math.min(1, d)), s = Math.sin(th);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return norm4(a.map((v, i) => v * wa + bb[i] * wb));
}
function norm4(q) { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return q.map(v => v / l); }

/** Integer-keyed uniform grid (fast neighbour lookups). */
function makeGrid(positions, alive, ok, cell) {
  const map = new Map();
  const key = (x, y, z) => (x * 73856093) ^ (y * 19349663) ^ (z * 83492791);
  for (let i = 0; i < alive.length; i++) {
    if (!alive[i] || !ok[i]) continue;
    const k = key(Math.floor(positions[i * 3] / cell), Math.floor(positions[i * 3 + 1] / cell), Math.floor(positions[i * 3 + 2] / cell));
    let b = map.get(k); if (!b) map.set(k, b = []); b.push(i);
  }
  return { map, key, cell };
}

function neighbours(i, positions, grid, radius, out, cap = 32) {
  const { map, key, cell } = grid;
  const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
  const r2 = radius * radius, cr = Math.max(1, Math.ceil(radius / cell));
  const kx = Math.floor(x / cell), ky = Math.floor(y / cell), kz = Math.floor(z / cell);
  out.length = 0;
  for (let dx = -cr; dx <= cr; dx++) for (let dy = -cr; dy <= cr; dy++) for (let dz = -cr; dz <= cr; dz++) {
    const b = map.get(key(kx + dx, ky + dy, kz + dz)); if (!b) continue;
    for (let n = 0; n < b.length; n++) {
      const j = b[n]; if (j === i) continue;
      const ex = positions[j * 3] - x, ey = positions[j * 3 + 1] - y, ez = positions[j * 3 + 2] - z;
      if (ex * ex + ey * ey + ez * ez <= r2) { out.push(j); if (out.length >= cap * 3) return out; }
    }
  }
  return out;
}

/**
 * Plan. state: { positions, alive, scaleXYZ, rotation, opacity }.
 * Returns { ok, pos: Map<i,[x,y,z]>, rot: Map<i,[w,x,y,z]>, scl: Map<i,[sx,sy,sz]>, stats }.
 */
export function planFlatten(state, opts = {}) {
  const t0 = Date.now();
  const { positions, alive, scaleXYZ, rotation, opacity } = state || {};
  const empty = { ok: false, pos: new Map(), rot: new Map(), scl: new Map(), stats: null };
  if (!positions || !alive || !scaleXYZ || !rotation) return { ...empty, error: 'Needs a Gaussian splat with sizes and rotations (.ply / .splat / .nif).' };
  const set = flattenSettings(opts.strength ?? 70);
  const n = alive.length;
  const pos = new Map(), rot = new Map(), scl = new Map();
  if (set.s <= 0) return { ok: true, pos, rot, scl, stats: { flattened: 0, skipped: 0, ms: 0 } };

  // neighbourhood size from the scene's typical splat spacing
  const ok = new Uint8Array(n);
  const sizes = [];
  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    if ((opacity?.[i] ?? 1) < 0.08) continue;           // haze does not define a surface
    ok[i] = 1;
    if (i % 7 === 0) sizes.push(Math.max(scaleXYZ[i * 3], scaleXYZ[i * 3 + 1], scaleXYZ[i * 3 + 2]));
  }
  sizes.sort((a, b) => a - b);
  const median = sizes.length ? sizes[sizes.length >> 1] : 0.01;
  const radius = Math.max(median * 3, 1e-6);
  const grid = makeGrid(positions, alive, ok, radius);
  const nb = [], nbd = [];
  let flattened = 0, skipped = 0, sparse = 0, notFlat = 0;
  // nearest ~20 neighbours: grow the search until there are enough (scans
  // are denser in some places than others)
  const nearest = (i) => {
    for (const mul of [1, 2, 4]) {
      neighbours(i, positions, grid, radius * mul, nb, 64);
      if (nb.length >= 12) break;
    }
    if (nb.length > 24) {
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      nbd.length = 0;
      for (const j of nb) { const dx = positions[j * 3] - x, dy = positions[j * 3 + 1] - y, dz = positions[j * 3 + 2] - z; nbd.push([dx * dx + dy * dy + dz * dz, j]); }
      nbd.sort((a, b) => a[0] - b[0]);
      nb.length = 0; for (let k = 0; k < 24; k++) nb.push(nbd[k][1]);
    }
    return nb;
  };
  const only = opts.only || null;   // optional mask: only these splats (e.g. a selection)

  for (let i = 0; i < n; i++) {
    if (!ok[i] || (only && !only[i])) continue;
    nearest(i);
    if (nb.length < 6) { skipped++; sparse++; continue; }
    // centroid + covariance (centre included)
    let cx = positions[i * 3], cy = positions[i * 3 + 1], cz = positions[i * 3 + 2];
    const m = nb.length + 1;
    for (const j of nb) { cx += positions[j * 3]; cy += positions[j * 3 + 1]; cz += positions[j * 3 + 2]; }
    cx /= m; cy /= m; cz /= m;
    let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
    const acc = (j) => { const dx = positions[j * 3] - cx, dy = positions[j * 3 + 1] - cy, dz = positions[j * 3 + 2] - cz; xx += dx * dx; xy += dx * dy; xz += dx * dz; yy += dy * dy; yz += dy * dz; zz += dz * dz; };
    acc(i); for (const j of nb) acc(j);
    const e = eigenSym3([xx / m, xy / m, xz / m, yy / m, yz / m, zz / m]);
    const spread = Math.sqrt(Math.max(e.values[1], 1e-30)), thick = Math.sqrt(Math.max(e.values[2], 0));
    if (thick > spread * set.planar) { skipped++; notFlat++; continue; }     // corner, edge or noise: leave alone
    const nrm = norm(e.vectors[2]);

    // 1. onto the plane
    const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
    const dist = (px - cx) * nrm[0] + (py - cy) * nrm[1] + (pz - cz) * nrm[2];
    const k = dist * set.pull;
    pos.set(i, [px - nrm[0] * k, py - nrm[1] * k, pz - nrm[2] * k]);

    // 2. lie flat: keep the splat's long direction, projected into the plane
    const sx = scaleXYZ[i * 3], sy = scaleXYZ[i * 3 + 1], sz = scaleXYZ[i * 3 + 2];
    const order = [0, 1, 2].sort((a, b) => [sx, sy, sz][b] - [sx, sy, sz][a]);
    const s0 = [sx, sy, sz][order[0]], s1 = [sx, sy, sz][order[1]], s2 = [sx, sy, sz][order[2]];
    let q = [rotation[i * 4], rotation[i * 4 + 1], rotation[i * 4 + 2], rotation[i * 4 + 3]];
    q = norm4(q);
    const longDir = quatAxis(q, order[0]);
    let u = [longDir[0] - nrm[0] * dot(longDir, nrm), longDir[1] - nrm[1] * dot(longDir, nrm), longDir[2] - nrm[2] * dot(longDir, nrm)];
    if (Math.hypot(u[0], u[1], u[2]) < 1e-6) u = Math.abs(nrm[0]) < 0.9 ? cross(nrm, [1, 0, 0]) : cross(nrm, [0, 1, 0]);
    u = norm(u);
    const v = norm(cross(nrm, u));
    const flat = quatFromBasis(u, v, nrm);                 // x = long, y = middle, z = thin (normal)
    const turned = set.turn >= 0.999 ? flat : slerp(q, flat, set.turn);

    // 3. a proper disc: in-plane sizes keep the splat's area; the thickness goes
    let L = s0, M = Math.max(s1, s0 / set.ratio);
    if (L > M * set.ratio) L = M * set.ratio;
    // when only partly turned, keep the original axis assignment's sizes
    const T = Math.min(s2, M * set.thin);
    if (turned === flat) {
      rot.set(i, flat);
      scl.set(i, [L, M, Math.max(1e-7, T)]);
    } else {
      rot.set(i, turned);
      const out = [sx, sy, sz];
      out[order[0]] = L; out[order[1]] = M; out[order[2]] = Math.max(1e-7, T);
      scl.set(i, out);
    }
    flattened++;
  }
  return { ok: true, pos, rot, scl, stats: { flattened, skipped, sparse, notFlat, median: +median.toPrecision(4), strength: Math.round(set.s * 100), ms: Date.now() - t0 } };
}

/** Apply a plan in place. Returns { edited: Uint8Array (size edits), moved, turned }. */
export function applyFlatten(state, plan) {
  const { positions, rotation, scaleXYZ, scale } = state;
  const edited = new Uint8Array(state.alive.length);
  let moved = 0, turned = 0;
  if (!plan?.ok) return { edited, moved, turned };
  for (const [i, p] of plan.pos) { positions[i * 3] = p[0]; positions[i * 3 + 1] = p[1]; positions[i * 3 + 2] = p[2]; moved++; }
  for (const [i, q] of plan.rot) { rotation[i * 4] = q[0]; rotation[i * 4 + 1] = q[1]; rotation[i * 4 + 2] = q[2]; rotation[i * 4 + 3] = q[3]; turned++; }
  for (const [i, s] of plan.scl) {
    scaleXYZ[i * 3] = s[0]; scaleXYZ[i * 3 + 1] = s[1]; scaleXYZ[i * 3 + 2] = s[2];
    if (scale) scale[i] = Math.max(s[0], s[1], s[2]);
    edited[i] = 1;
  }
  return { edited, moved, turned };
}
