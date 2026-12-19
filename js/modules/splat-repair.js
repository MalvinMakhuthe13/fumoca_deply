import { contentAwareFill as _caFill, growMask as _caGrow } from './content-fill.js';
/**
 * FUMOCA splat repair — "Photoshop for splats" (CPU, no AI).
 *
 *   fastFill     select what's unwanted (a sticker, a reflection, a ragged
 *                hole). It is removed; the surface around it is fitted (flat
 *                or gently curved) and the gap is filled with copies of the
 *                real splats around it, keeping their size, turn, opacity and
 *                view-dependent colour (SH). A hole with nothing inside it is
 *                filled across too.
 *   cloneStamp   copy a patch of real splats from one place to another,
 *                bent onto the surface there (Photoshop's Clone Stamp).
 *   appendCopies copy splats with *every* per-splat attribute, layer mask,
 *                SH channel and document id, so undo, layers and export keep
 *                working.
 *
 * Works on Studio's splat state S (positions, alive, selected, colors,
 * opacity, scale, scaleXYZ, rotation [w,x,y,z], shCoefficients, layers…).
 * Inspired by splat-repair's Fast Fill and Clone Stamp (Apache-2.0); this is
 * an independent implementation. Deep (AI) fill is deliberately not included.
 */
import { allocateGaussianIds, createDocumentModel } from './document-model.js';

const TYPED = (v) => ArrayBuffer.isView(v) && !(v instanceof DataView);

// ── small vector / matrix helpers ──────────────────────────────────────────
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const P = (S, i) => [S.positions[i * 3], S.positions[i * 3 + 1], S.positions[i * 3 + 2]];

function rng(seed = 1) { let s = seed >>> 0 || 1; return () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32); }

/** Spatial hash of the live splats. */
export function buildGrid(S, cell, filter = null) {
  const map = new Map(), n = S.alive.length, inv = 1 / cell;
  for (let i = 0; i < n; i++) {
    if (!S.alive[i] || (filter && !filter(i))) continue;
    const k = Math.floor(S.positions[i * 3] * inv) + ',' + Math.floor(S.positions[i * 3 + 1] * inv) + ',' + Math.floor(S.positions[i * 3 + 2] * inv);
    let b = map.get(k); if (!b) map.set(k, (b = [])); b.push(i);
  }
  return { map, cell, inv };
}
export function nearIndices(S, grid, p, r) {
  const out = [], { map, inv } = grid, r2 = r * r;
  const x0 = Math.floor((p[0] - r) * inv), x1 = Math.floor((p[0] + r) * inv);
  const y0 = Math.floor((p[1] - r) * inv), y1 = Math.floor((p[1] + r) * inv);
  const z0 = Math.floor((p[2] - r) * inv), z1 = Math.floor((p[2] + r) * inv);
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
    const b = map.get(x + ',' + y + ',' + z); if (!b) continue;
    for (const i of b) { const dx = S.positions[i * 3] - p[0], dy = S.positions[i * 3 + 1] - p[1], dz = S.positions[i * 3 + 2] - p[2]; if (dx * dx + dy * dy + dz * dz <= r2) out.push(i); }
  }
  return out;
}

/** Typical gap between neighbouring splats among `idx` (median nearest distance of a sample). */
export function spacingOf(S, idx, sample = 300) {
  if (idx.length < 4) return 0;
  const r = rng(7), pick = [];
  for (let k = 0; k < Math.min(sample, idx.length); k++) pick.push(idx[(r() * idx.length) | 0]);
  let ext = 0; const c = centroid(S, idx);
  for (const i of pick) ext = Math.max(ext, Math.hypot(...sub(P(S, i), c)));
  const grid = buildGrid(S, Math.max(ext / 20, 1e-6), null);
  const d = [];
  for (const i of pick) {
    const p = P(S, i); let best = Infinity, rad = grid.cell;
    for (let t = 0; t < 4 && best === Infinity; t++, rad *= 2) for (const j of nearIndices(S, grid, p, rad)) if (j !== i) best = Math.min(best, Math.hypot(...sub(P(S, j), p)));
    if (Number.isFinite(best) && best > 0) d.push(best);
  }
  d.sort((a, b) => a - b);
  return d.length ? d[d.length >> 1] : 0;
}
function centroid(S, idx) { const c = [0, 0, 0]; for (const i of idx) { c[0] += S.positions[i * 3]; c[1] += S.positions[i * 3 + 1]; c[2] += S.positions[i * 3 + 2]; } return c.map(v => v / Math.max(1, idx.length)); }

/** Smallest-eigenvector plane through points (PCA). */
function pcaPlane(pts) {
  const c = [0, 0, 0]; for (const p of pts) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
  c[0] /= pts.length; c[1] /= pts.length; c[2] /= pts.length;
  const m = [0, 0, 0, 0, 0, 0];   // xx xy xz yy yz zz
  for (const p of pts) { const d = sub(p, c); m[0] += d[0] * d[0]; m[1] += d[0] * d[1]; m[2] += d[0] * d[2]; m[3] += d[1] * d[1]; m[4] += d[1] * d[2]; m[5] += d[2] * d[2]; }
  const A = [[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]];
  // largest two eigenvectors by power iteration, normal = their cross
  const power = (M, defl = null) => {
    let v = defl ? norm(cross(defl, [0.3, 0.7, 0.2])) : [0.57, 0.58, 0.58];
    for (let k = 0; k < 60; k++) {
      let w = [dot(M[0], v), dot(M[1], v), dot(M[2], v)];
      if (defl) { const f = dot(w, defl); w = sub(w, defl.map(x => x * f)); }
      const l = Math.hypot(...w); if (l < 1e-20) break; v = w.map(x => x / l);
    }
    return v;
  };
  const t1 = power(A), t2 = power(A, t1), n = norm(cross(t1, t2));
  return { c, n, t1: norm(t1), t2: norm(cross(n, t1)) };
}

/**
 * The surface around a region: a plane (RANSAC, so a wall's far side or a
 * background can't tilt it) refined with a gentle curve h(u,v) when the
 * points bend (bottles, car panels). Returns { c, n, t1, t2, h(u,v), uv(p),
 * at(u,v), residual, inliers }.
 */
export function fitSurface(pts, tol, { seed = 3, curved = true } = {}) {
  if (pts.length < 6) return null;
  const r = rng(seed);
  let best = null, bestN = -1;
  for (let k = 0; k < 120; k++) {
    const a = pts[(r() * pts.length) | 0], b = pts[(r() * pts.length) | 0], c = pts[(r() * pts.length) | 0];
    const n = cross(sub(b, a), sub(c, a)); const l = Math.hypot(...n); if (l < 1e-12) continue;
    const nn = n.map(x => x / l); let cnt = 0;
    for (const p of pts) if (Math.abs(dot(sub(p, a), nn)) < tol) cnt++;
    if (cnt > bestN) { bestN = cnt; best = { a, n: nn }; }
  }
  if (!best) return null;
  let inl = pts.filter(p => Math.abs(dot(sub(p, best.a), best.n)) < tol * 2.5);
  if (inl.length < 6) inl = pts;
  const pl = pcaPlane(inl);
  const uv = (p) => { const d = sub(p, pl.c); return [dot(d, pl.t1), dot(d, pl.t2), dot(d, pl.n)]; };
  // gentle curve: h = a u² + b v² + c uv + d u + e v + f (least squares)
  let coef = [0, 0, 0, 0, 0, 0];
  if (curved && inl.length >= 12) {
    const M = Array.from({ length: 6 }, () => new Float64Array(6)), y = new Float64Array(6);
    for (const p of inl) { const [u, v, h] = uv(p), f = [u * u, v * v, u * v, u, v, 1]; for (let i = 0; i < 6; i++) { y[i] += f[i] * h; for (let j = 0; j < 6; j++) M[i][j] += f[i] * f[j]; } }
    for (let i = 0; i < 6; i++) M[i][i] += 1e-9 * (1 + M[i][i]);
    const sol = solve6(M, y); if (sol) coef = sol;
  }
  const h = (u, v) => coef[0] * u * u + coef[1] * v * v + coef[2] * u * v + coef[3] * u + coef[4] * v + coef[5];
  let res = 0; for (const p of inl) { const [u, v, w] = uv(p); res += Math.abs(w - h(u, v)); }
  const at = (u, v) => { const w = h(u, v); return [0, 1, 2].map(k => pl.c[k] + pl.t1[k] * u + pl.t2[k] * v + pl.n[k] * w); };
  // normal of the curved surface at (u,v)
  const normalAt = (u, v) => { const du = 2 * coef[0] * u + coef[2] * v + coef[3], dv = 2 * coef[1] * v + coef[2] * u + coef[4]; return norm([0, 1, 2].map(k => pl.n[k] - pl.t1[k] * du - pl.t2[k] * dv)); };
  return { ...pl, uv, h, at, normalAt, coef, residual: res / inl.length, inliers: inl.length, of: pts.length };
}
function solve6(M, y) {
  const A = M.map((r, i) => [...r, y[i]]), n = 6;
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-18) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k]; }
  }
  return A.map((r, i) => r[n] / r[i]);
}

// ── quaternions [w,x,y,z] (Studio's order) ─────────────────────────────────
function qMulWXYZ(a, b) {
  return [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
}
/** Shortest turn taking unit vector a onto b, as [w,x,y,z]. */
export function turnBetween(a, b) {
  const d = dot(a, b);
  if (d > 1 - 1e-9) return [1, 0, 0, 0];
  if (d < -1 + 1e-9) { const ax = norm(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0])); return [0, ...ax]; }
  const c = cross(a, b), w = 1 + d, l = Math.hypot(w, c[0], c[1], c[2]);
  return [w / l, c[0] / l, c[1] / l, c[2] / l];
}
function rotVec(q, v) { const [w, x, y, z] = q, t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])]; return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])]; }

// ── copy splats with everything they carry ────────────────────────────────
/**
 * Append copies of splats `src` at positions `pos` (Float32Array, 3 each).
 * Every per-splat array on S is extended with the source's row (colours,
 * opacity, scales, SH, paint, layer masks…); `turn` ([w,x,y,z], one for all or
 * one per copy) turns their orientation. New splats are alive; `select`
 * selects them so the user sees what was added. Returns the new count added.
 */
export function appendCopies(S, src, pos, { turn = null, select = true, colorJitter = 0, seed = 5 } = {}) {
  const oldN = S.alive.length, add = src.length;
  if (!add) return 0;
  const r = rng(seed);
  const extend = (arr, fill) => {
    const stride = arr.length / oldN;
    if (!Number.isInteger(stride) || stride < 1 || stride > 64) return arr;
    const out = new arr.constructor((oldN + add) * stride);
    out.set(arr);
    if (fill !== undefined) { out.fill(fill, oldN * stride); return out; }
    for (let k = 0; k < add; k++) { const s = src[k] * stride, d = (oldN + k) * stride; for (let j = 0; j < stride; j++) out[d + j] = arr[s + j]; }
    return out;
  };
  for (const key of Object.keys(S)) {
    const v = S[key];
    if (!TYPED(v) || v.length === 0 || v.length % oldN !== 0) continue;
    if (key === 'positions') { const out = new Float32Array((oldN + add) * 3); out.set(v); out.set(pos.subarray(0, add * 3), oldN * 3); S.positions = out; continue; }
    if (key === 'alive') { S.alive = extend(v, 1); continue; }
    if (key === 'selected') { S.selected = extend(v, select ? 1 : 0); continue; }
    if (key === 'attrEdited') { S.attrEdited = extend(v, 1); continue; }   // their values are ours, not the source file's
    S[key] = extend(v);
  }
  // turn orientations to fit where they now sit
  if (turn && S.rotation?.length === (oldN + add) * 4) {
    for (let k = 0; k < add; k++) {
      const t = Array.isArray(turn[0]) ? turn[k] : turn, o = (oldN + k) * 4;
      const q = qMulWXYZ(t, [S.rotation[o], S.rotation[o + 1], S.rotation[o + 2], S.rotation[o + 3]]);
      const l = Math.hypot(...q) || 1; for (let j = 0; j < 4; j++) S.rotation[o + j] = q[j] / l;
    }
  }
  // a hint of variation so copied texture doesn't read as an obvious repeat
  if (colorJitter && S.colors?.length === (oldN + add) * 3) for (let k = 0; k < add; k++) { const j = (r() - 0.5) * colorJitter; for (let c = 0; c < 3; c++) { const o = (oldN + k) * 3 + c; S.colors[o] = Math.min(1, Math.max(0, S.colors[o] + j)); } }
  // view-dependent colour (SH) channels. Studio can hold SH either as
  // named per-channel arrays or as one interleaved typed array with shAttributes.
  if (TYPED(S.shCoefficients) && S.shAttributes?.length && S.shCoefficients.length === oldN * S.shAttributes.length) {
    const stride = S.shAttributes.length, arr = S.shCoefficients, out = new arr.constructor((oldN + add) * stride);
    out.set(arr);
    for (let k = 0; k < add; k++) {
      const from = src[k] * stride, to = (oldN + k) * stride;
      for (let j = 0; j < stride; j++) out[to + j] = arr[from + j];
    }
    S.shCoefficients = out;
  } else if (S.shCoefficients && typeof S.shCoefficients === 'object') {
    const sh = {};
    for (const [name, arr] of Object.entries(S.shCoefficients)) {
      if (!TYPED(arr) || arr.length !== oldN) { sh[name] = arr; continue; }
      const out = new arr.constructor(oldN + add); out.set(arr);
      for (let k = 0; k < add; k++) out[oldN + k] = arr[src[k]];
      sh[name] = out;
    }
    S.shCoefficients = sh;
  }
  // layers: a copy belongs to the same layers as the splat it came from
  if (Array.isArray(S.layers)) for (const L of S.layers) for (const key of Object.keys(L || {})) {
    const m = L[key];
    if (TYPED(m) && m.length === oldN) { const out = new m.constructor(oldN + add); out.set(m); for (let k = 0; k < add; k++) out[oldN + k] = m[src[k]]; L[key] = out; }
  }
  // document ids (stable splat identities for history and the NIF)
  if (S.documentModel?.gaussianIds) {
    const cur = S.documentModel, ids = allocateGaussianIds(add, cur.nextGaussianId);
    const joined = new Uint32Array(cur.gaussianIds.length + ids.ids.length); joined.set(cur.gaussianIds); joined.set(ids.ids, cur.gaussianIds.length);
    S.documentModel = createDocumentModel({ ...cur, gaussianIds: joined, nextGaussianId: ids.nextId });
  }
  return add;
}

// ── Fast Fill ──────────────────────────────────────────────────────────────
/**
 * Remove the selected splats and rebuild the surface underneath from the
 * splats around them. Returns { removed, added, curved, spacing } or throws
 * with a message the user can act on.
 */
export function fastFill(S, { ring = 0.6, density = 1, maxAdd = 300000, seed = 11, texture = true } = {}) {
  const n = S.alive?.length || 0;
  const sel = [];
  for (let i = 0; i < n; i++) if (S.alive[i] && S.selected?.[i]) sel.push(i);
  if (sel.length < 3) throw new Error('Select what should go first (a sticker, a reflection, a hole’s ragged edge), then Fast Fill.');
  const c = centroid(S, sel);
  let rad = 0; for (const i of sel) rad = Math.max(rad, Math.hypot(...sub(P(S, i), c)));
  rad = Math.max(rad, 1e-6);
  const grid = buildGrid(S, rad / 6);
  // the ring: unselected splats around the selection
  const around = nearIndices(S, grid, c, rad * (1 + ring)).filter(i => !S.selected[i]);
  if (around.length < 12) throw new Error('Not enough of the surface around the selection to rebuild it: select a little less, or zoom out and select the whole area.');
  const sp = spacingOf(S, around) || rad / 40;
  const surf = fitSurface(around.map(i => P(S, i)), Math.max(sp * 1.5, rad * 0.02), { seed });
  if (!surf) throw new Error('Could not find the surface around the selection.');
  // keep the ring on the surface (not the far side of the object, not background)
  const onSurf = (p) => { const [u, v, w] = surf.uv(p); return Math.abs(w - surf.h(u, v)) < Math.max(sp * 3, surf.residual * 3); };
  const ringIdx = around.filter(i => onSurf(P(S, i)));
  if (ringIdx.length < 8) throw new Error('The area around the selection is not one surface: select a smaller patch.');
  // How densely the surface around is covered (splats per unit area), so the
  // rebuilt patch matches it: scans with fewer, bigger splats (Brush) get fewer,
  // scans with many small ones get many. Nearest-neighbour gaps alone overcount
  // where splats cluster.
  // density on the surface from the 8th-nearest neighbour (k-NN estimate: k / πr²)
  const K = 8, rr = rng(seed + 5);
  // brute force over (a sample of) the ring: sparse scans have big gaps, so no local window
  const ringS = ringIdx.length > 3000 ? Array.from({ length: 3000 }, () => ringIdx[(rr() * ringIdx.length) | 0]) : ringIdx;
  const ruv = ringS.map(i => surf.uv(P(S, i))), dens = [];
  const scale = ringIdx.length / ringS.length;   // sampled ring: distances are to a thinned set
  for (let s2 = 0; s2 < Math.min(200, ruv.length); s2++) {
    const j = (rr() * ruv.length) | 0, [u, v] = ruv[j], d = [];
    for (let o = 0; o < ruv.length; o++) if (o !== j) d.push(Math.hypot(ruv[o][0] - u, ruv[o][1] - v));
    if (d.length >= K) { d.sort((x, y) => x - y); if (d[K - 1] > 0) dens.push(scale * K / (Math.PI * d[K - 1] * d[K - 1])); }
  }
  dens.sort((x, y) => x - y);
  const perArea = dens.length ? dens[dens.length >> 1] : 0;
  const natural = perArea > 0 ? 1 / Math.sqrt(perArea) : sp;
  const step = Math.min(sp * 6, Math.max(sp * 0.5, natural)) / Math.sqrt(Math.max(0.25, density));
  // footprint of what goes, on the surface, plus any hole inside it
  const fp = new Map();
  let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
  const key = (a, b) => a + ',' + b;
  for (const i of sel) {
    const [u, v] = surf.uv(P(S, i)); const a = Math.round(u / step), b = Math.round(v / step);
    fp.set(key(a, b), 1); u0 = Math.min(u0, a); v0 = Math.min(v0, b); u1 = Math.max(u1, a); v1 = Math.max(v1, b);
  }
  // close small gaps between selected splats, then fill the inside of the outline
  const W = u1 - u0 + 3, H = v1 - v0 + 3, occ = new Uint8Array(W * H);
  for (const k of fp.keys()) { const [a, b] = k.split(',').map(Number); occ[(b - v0 + 1) * W + (a - u0 + 1)] = 1; }
  const grow = (o) => { const g = o.slice(); for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) if (!o[y * W + x] && (o[y * W + x - 1] || o[y * W + x + 1] || o[(y - 1) * W + x] || o[(y + 1) * W + x])) g[y * W + x] = 1; return g; };
  let closed = grow(occ);   // close the gaps between selected splats (one cell)
  const outside = new Uint8Array(W * H), q = [];
  for (let x = 0; x < W; x++) { q.push(x, (H - 1) * W + x); } for (let y = 0; y < H; y++) { q.push(y * W, y * W + W - 1); }
  while (q.length) { const k = q.pop(); if (outside[k] || closed[k]) continue; outside[k] = 1; const x = k % W, y = (k / W) | 0; if (x > 0) q.push(k - 1); if (x < W - 1) q.push(k + 1); if (y > 0) q.push(k - W); if (y < H - 1) q.push(k + W); }
  let cells = [], inside = 0;
  for (let k = 0; k < W * H; k++) if (!outside[k]) { cells.push([(k % W) - 1 + u0, ((k / W) | 0) - 1 + v0]); if (!closed[k]) inside++; }
  // Replacing something (a sticker, a scratch) rather than filling an empty hole: what was
  // there shows how many splats this spot needs, so stay within ½–2× of it.
  if (inside < cells.length * 0.3 && cells.length > sel.length * 2) {
    const keep = sel.length * 2 / cells.length, rt = rng(seed + 9);
    cells = cells.filter(() => rt() < keep);
  }
  if (cells.length > maxAdd) throw new Error(`That would add ${cells.length.toLocaleString()} splats: select a smaller area.`);
  // where the surface already has splats (the unselected ring), don't double up
  const ringUV = ringIdx.map(i => { const [u, v] = surf.uv(P(S, i)); return [u, v, i]; });
  // nearest ring splats: numeric grid, searched shell by shell outwards (a big hole's
  // middle is far from any real splat; rescanning ever bigger squares was very slow)
  const gc = Math.max(step * 2, rad / 12), rg = new Map(), gkey = (a, b) => a * 1000003 + b;
  for (const t of ringUV) { const k = gkey(Math.floor(t[0] / gc), Math.floor(t[1] / gc)); let bk = rg.get(k); if (!bk) rg.set(k, (bk = [])); bk.push(t); }
  const nearestRing = (u, v, kmax = 4) => {
    const a0 = Math.floor(u / gc), b0 = Math.floor(v / gc), out = [];
    const scan = (a, b) => { const bk = rg.get(gkey(a, b)); if (bk) for (const t of bk) out.push([Math.hypot(t[0] - u, t[1] - v), t[2]]); };
    for (let rr = 0; rr < 4000; rr++) {
      if (rr === 0) scan(a0, b0);
      else { for (let x = a0 - rr; x <= a0 + rr; x++) { scan(x, b0 - rr); scan(x, b0 + rr); } for (let y = b0 - rr + 1; y <= b0 + rr - 1; y++) { scan(a0 - rr, y); scan(a0 + rr, y); } }
      if (out.length >= kmax) { out.sort((x, y) => x[0] - y[0]); if (out[kmax - 1][0] <= rr * gc) break; }   // nothing closer can be further out
      if (rr > 0 && out.length === 0 && rr * gc > rad * 20) break;
    }
    out.sort((x, y) => x[0] - y[0]);
    return out.slice(0, kmax);
  };
  const r = rng(seed);
  // Patterned surfaces (bricks, tiles, a grille, fabric): find where on the
  // surface the pattern lines up with the hole's edge, and copy that patch in
  // whole, so lines and joints carry on through. Plain surfaces fall back to
  // copying the nearest splats around the hole.
  const patch = texture ? findPatchOffset(S, surf, onSurf, sel, ringUV, cells, step, rad, grid, c) : null;
  const src = [], pos = [], turns = [];
  for (const [a, b] of cells) {
    const u = (a + (r() - 0.5) * 0.6) * step, v = (b + (r() - 0.5) * 0.6) * step;
    let pick = -1;
    if (patch) pick = patch.at(u + patch.d[0], v + patch.d[1]);
    if (pick < 0) {
      const near = nearestRing(u, v, 5); if (!near.length) continue;
      // copy one of the closest real splats (a little variety: no hard Voronoi seams)
      pick = near[Math.min(near.length - 1, Math.floor(r() * r() * near.length))][1];
    }
    const p = surf.at(u, v);
    src.push(pick); pos.push(...p);
    // turn the copy as much as the surface turns between there and here
    const [pu, pv] = surf.uv(P(S, pick));
    turns.push(turnBetween(surf.normalAt(pu, pv), surf.normalAt(u, v)));
  }
  // remove what was selected, then add the rebuilt surface
  for (const i of sel) S.alive[i] = 0;
  if (S.selected) S.selected.fill(0);
  const added = appendCopies(S, src, Float32Array.from(pos), { turn: turns, select: true, colorJitter: 0.01, seed });
  return { removed: sel.length, added, pattern: patch ? { offset: patch.d, match: +patch.score.toFixed(3) } : null, curved: Math.abs(surf.coef[0]) + Math.abs(surf.coef[1]) + Math.abs(surf.coef[2]) > 1e-6, spacing: step, surfaceFit: surf.inliers / surf.of };
}

/**
 * The offset (on the surface) whose patch best continues the pattern around a
 * hole: every ring splat's colour is compared with the colour found at the same
 * place shifted by the offset. Only offsets whose whole patch is real surface
 * (not the hole, not off the edge) count. Returns { d:[du,dv], at(u,v)→index, score } or null.
 */
function findPatchOffset(S, surf, onSurf, sel, ringUV, cells, step, rad, grid, c) {
  const isSel = new Set(sel);
  const pool = nearIndices(S, grid, c, rad * 6).filter(i => !isSel.has(i) && onSurf(P(S, i)));
  if (pool.length < cells.length * 2 || !S.colors) return null;
  const g = new Map(), key = (u, v) => Math.floor(u / step) + ',' + Math.floor(v / step);
  for (const i of pool) { const [u, v] = surf.uv(P(S, i)); const k = key(u, v); let b = g.get(k); if (!b) g.set(k, (b = [])); b.push([u, v, i]); }
  const at = (u, v) => {
    let best = -1, bd = (step * 1.5) ** 2; const a = Math.floor(u / step), b = Math.floor(v / step);
    for (let x = a - 1; x <= a + 1; x++) for (let y = b - 1; y <= b + 1; y++) { const bucket = g.get(x + ',' + y); if (bucket) for (const t of bucket) { const d = (t[0] - u) ** 2 + (t[1] - v) ** 2; if (d < bd) { bd = d; best = t[2]; } } }
    return best;
  };
  const col = (i) => [S.colors[i * 3], S.colors[i * 3 + 1], S.colors[i * 3 + 2]];
  // compare on the band right around the hole, and require the shifted hole to be all real surface
  const r0 = rng(21);
  const band = ringUV.length > 250 ? Array.from({ length: 250 }, () => ringUV[(r0() * ringUV.length) | 0]) : ringUV;
  const holeS = cells.length > 150 ? Array.from({ length: 150 }, () => cells[(r0() * cells.length) | 0]) : cells;
  const score = (du, dv) => {
    let miss = 0;
    for (const [a, b] of holeS) { const j = at(a * step + du, b * step + dv); if (j < 0 || isSel.has(j)) { if (++miss > holeS.length * 0.05) return Infinity; } }
    let e = 0, n = 0;
    for (const [u, v, i] of band) { const j = at(u + du, v + dv); if (j < 0) continue; const A = col(i), B = col(j); e += Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]) + Math.abs(A[2] - B[2]); n++; }
    return n > band.length * 0.6 ? e / n : Infinity;
  };
  let best = null;
  const R = rad * 4, coarse = Math.max(step * 2, R / 20);   // at most ~41×41 tries, then refine
  for (let du = -R; du <= R; du += coarse) for (let dv = -R; dv <= R; dv += coarse) {
    if (Math.hypot(du, dv) < rad * 1.1) continue;
    const sc = score(du, dv); if (sc < (best?.score ?? Infinity)) best = { d: [du, dv], score: sc };
  }
  if (!best) return null;
  // refine around the best, down to half a splat spacing
  for (let h = coarse / 2; h >= step / 2; h /= 2) {
    const [bu, bv] = best.d;
    for (let du = bu - 2 * h; du <= bu + 2 * h + 1e-12; du += h) for (let dv = bv - 2 * h; dv <= bv + 2 * h + 1e-12; dv += h) {
      const sc = score(du, dv); if (sc < best.score) best = { d: [du, dv], score: sc };
    }
  }
  // plain surfaces: no real pattern to continue, the nearest-splat fill is just as good
  let spread = 0; for (const [, , i] of band) { const A = col(i), B = col(band[0][2]); spread += Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]) + Math.abs(A[2] - B[2]); }
  spread /= band.length;
  if (spread < 0.04) return null;
  return { d: best.d, score: best.score, at };
}

// ── Clone Stamp ────────────────────────────────────────────────────────────
/** Splats of the surface patch within r of p (not the far side). */
function surfacePatch(S, grid, p, r, sp) {
  const near = nearIndices(S, grid, p, r);
  if (near.length < 6) return null;
  const tol = Math.max(sp * 1.5, r * 0.04);
  // First isolate the local surface with a robust plane. Fitting a curve to
  // every nearby point can bend the source frame toward a second surface
  // (e.g. cap lining, table, or wall) and make valid clone candidates vanish.
  const plane = fitSurface(near.map(i => P(S, i)), tol, { curved: false });
  if (!plane) return null;
  const keep = near.filter(i => Math.abs(dot(sub(P(S, i), plane.c), plane.n)) < Math.max(sp * 3, r * 0.2));
  if (keep.length < 6) return null;
  // Refit only the isolated outer-surface samples with a gentle quadratic.
  // This captures cap/fabric curvature without letting nearby geometry tilt it.
  const curved = fitSurface(keep.map(i => P(S, i)), tol, { curved: true });
  let sag = 0;
  if (curved && curved.inliers >= Math.max(6, keep.length * 0.45)) {
    for (const i of keep) { const [u, v] = plane.uv(P(S, i)); sag = Math.max(sag, Math.abs(curved.h(...curved.uv(P(S, i)).slice(0, 2)) - plane.h(u, v))); }
  }
  // Keep genuinely planar fabric on the stable plane fit. Activate the curve
  // only when the measured bow is larger than point noise, avoiding a noisy
  // quadratic fit from changing the source footprint on flat walls/tables.
  const surf = curved && curved.inliers >= Math.max(6, keep.length * 0.45) && sag > sp * 0.35 && sag < r * 0.25 ? curved : plane;
  return { idx: keep, n: surf.n, c: surf.c, surf };
}

/**
 * Copy the patch around `from` onto the surface at `to` (radius `radius`).
 * `replace` removes what was on the destination patch first.
 * Returns { copied, removed }.
 */
export function cloneStamp(S, from, to, radius, { replace = true, seed = 13 } = {}) {
  if (!(radius > 0)) throw new Error('Set a stamp size first.');
  const grid = buildGrid(S, radius / 3);
  const sp = spacingOf(S, nearIndices(S, grid, from, radius)) || radius / 30;
  const A = surfacePatch(S, grid, from, radius, sp);
  if (!A || A.idx.length < 6) throw new Error('Nothing to copy at the source: Alt+click right on the surface you want to copy.');
  const B = surfacePatch(S, grid, to, radius * 1.2, sp);
  // face the destination surface the same way the source faces its own
  let nB = B ? B.n : A.n;
  if (dot(nB, A.n) < 0) nB = nB.map(x => -x);
  const turn = turnBetween(A.n, nB);
  // a point on the destination surface under `to`
  const base = B ? (() => { const [u, v] = B.surf.uv(to); return B.surf.at(u, v); })() : to;
  let removed = 0;
  if (replace && B) for (const i of B.idx) { if (Math.hypot(...sub(P(S, i), base)) < radius * 0.95 && S.alive[i]) { S.alive[i] = 0; removed++; } }
  const srcPatch = A.idx.filter(i => Math.hypot(...sub(P(S, i), from)) < radius);
  const pos = new Float32Array(srcPatch.length * 3);
  srcPatch.forEach((i, k) => {
    const d = rotVec(turn, sub(P(S, i), from));
    pos[k * 3] = base[0] + d[0]; pos[k * 3 + 1] = base[1] + d[1]; pos[k * 3 + 2] = base[2] + d[2];
  });
  const copied = appendCopies(S, srcPatch, pos, { turn, select: false, seed });
  return { copied, removed };
}

/**
 * Clone the LOOK onto what's already there (Photoshop's clone stamp, on the
 * splats themselves): the splats under the brush keep their place on the
 * surface and take the colour — and, with `sharpen`, the crisp size and
 * opacity — of the matching splats at the source. A misty, blurry patch
 * becomes as clear as the good one, with nothing floating above the surface.
 * Soft edge; `strength` 0..1. Returns { changed }.
 */
export function cloneLook(S, from, to, radius, { strength = 1, sharpen = true, colour = true, grid = null } = {}) {
  if (!(radius > 0)) throw new Error('Set a brush size first.');
  grid = grid || buildGrid(S, radius / 3);
  const sp = spacingOf(S, nearIndices(S, grid, from, radius)) || radius / 30;
  const A = surfacePatch(S, grid, from, radius * 1.3, sp);
  if (!A || A.idx.length < 6) throw new Error('Nothing to copy at the source: Alt+click right on the clear surface.');
  const B = surfacePatch(S, grid, to, radius * 1.1, sp);
  if (!B || !B.idx.length) return { changed: 0 };
  let nB = B.n; if (dot(nB, A.n) < 0) nB = nB.map(x => -x);
  const back = turnBetween(nB, A.n);   // destination → source frame
  const base = (() => { const [u, v] = B.surf.uv(to); return B.surf.at(u, v); })();
  const srcBase = (() => { const [u, v] = A.surf.uv(from); return A.surf.at(u, v); })();
  const near = (q) => { let best = -1, bd = Infinity; for (const j of nearIndices(S, grid, q, sp * 3)) { if (!S.alive[j]) continue; const d = Math.hypot(...sub(P(S, j), q)); if (d < bd) { bd = d; best = j; } } return best; };
  const C0 = 0.28209479177387814, sh = S.shCoefficients, attrs = S.shAttributes;
  const setDc = (i, c, v) => {
    if (!sh) return; const dc = (v - 0.5) / C0, attr = `f_dc_${c}`;
    if (sh[attr] && typeof sh[attr] === 'object') sh[attr][i] = dc;
    else if (Array.isArray(attrs)) { const k = attrs.indexOf(attr); if (k >= 0 && sh.length) sh[i * attrs.length + k] = dc; }
  };
  let changed = 0;
  for (const i of B.idx) {
    if (!S.alive[i]) continue;
    const d = Math.hypot(...sub(P(S, i), to)); if (d > radius) continue;
    const w = strength * Math.min(1, 1.6 * (1 - (d / radius) ** 2));   // soft edge
    if (w <= 0.01) continue;
    const q = sub(P(S, i), base), src = rotVec(back, q).map((v, k) => v + srcBase[k]);
    const j = near(src); if (j < 0 || j === i) continue;
    if (colour) {
      const painted = S.paintColors && S.paintColors[i * 3] >= 0, srcPainted = S.paintColors && S.paintColors[j * 3] >= 0;
      for (let c = 0; c < 3; c++) {
        const sv = srcPainted ? S.paintColors[j * 3 + c] : S.colors[j * 3 + c];
        if (painted) S.paintColors[i * 3 + c] += (sv - S.paintColors[i * 3 + c]) * w;
        else { const nv = S.colors[i * 3 + c] + (sv - S.colors[i * 3 + c]) * w; S.colors[i * 3 + c] = nv; setDc(i, c, nv); }
      }
    }
    if (sharpen) {
      // the source's crispness: its size (relative, so a big misty splat shrinks) and opacity
      if (S.scaleXYZ) for (let c = 0; c < 3; c++) S.scaleXYZ[i * 3 + c] += (S.scaleXYZ[j * 3 + c] - S.scaleXYZ[i * 3 + c]) * w;
      if (S.opacity) S.opacity[i] += (S.opacity[j] - S.opacity[i]) * w;
      if (S.attrEdited) S.attrEdited[i] = 1;
    }
    changed++;
  }
  return { changed };
}

// ── Copy a fix and drop it on the problem (Photoshop: copy, paste, drag) ──
/** Keep a copy of the selected splats (a clear patch) to put somewhere else. */
export function copyPiece(S, idx) {
  idx = idx.filter(i => S.alive[i]);
  if (idx.length < 6) throw new Error('Select the clear part you want to copy first (brush, lasso or box).');
  const c = centroid(S, idx), pts = idx.map(i => P(S, i));
  const pl = pcaPlane(pts), n = norm(pl.n || pl.normal || [0, 1, 0]);
  let radius = 0; for (const q of pts) radius = Math.max(radius, Math.hypot(...sub(q, c)));
  const sp = spacingOf(S, idx) || radius / 30;
  // keep the source values (the scan may change before it is dropped)
  const take = (arr, k) => (arr && arr.length >= S.alive.length * k ? Float32Array.from(idx.flatMap(i => Array.from(arr.subarray ? arr.subarray(i * k, i * k + k) : arr.slice(i * k, i * k + k)))) : null);
  return { idx, c, n, radius, sp, offsets: Float32Array.from(pts.flatMap(q => sub(q, c))), colors: take(S.colors, 3), scale: take(S.scaleXYZ, 3), opacity: take(S.opacity, 1) };
}

/** Where every copied splat lands when the copy sits on `base` (facing `normal`), spun by `spinDeg`. */
export function placePiece(piece, base, normal, spinDeg = 0, viewDir = null) {
  let nB = norm(normal || piece.n);
  if (viewDir && dot(nB, viewDir) > 0) nB = nB.map(v => -v);
  let nA = piece.n; if (dot(nA, nB) < 0) nA = nA.map(v => -v);
  const q = qMulWXYZ(axisAngle(nB, spinDeg * Math.PI / 180), turnBetween(nA, nB));
  const N = piece.idx.length, pos = new Float32Array(N * 3), o = piece.offsets;
  for (let k = 0; k < N; k++) { const d = rotVec(q, [o[k * 3], o[k * 3 + 1], o[k * 3 + 2]]); pos[k * 3] = base[0] + d[0]; pos[k * 3 + 1] = base[1] + d[1]; pos[k * 3 + 2] = base[2] + d[2]; }
  return { pos, q, n: nB };
}

/** The surface under a point: its facing and the point on it. */
export function surfaceAt(S, p, r, grid = null) {
  grid = grid || buildGrid(S, r / 3);
  const sp = spacingOf(S, nearIndices(S, grid, p, r)) || r / 30;
  const B = surfacePatch(S, grid, p, r, sp);
  if (!B) return null;
  const [u, v] = B.surf.uv(p);
  return { n: B.n, point: B.surf.at(u, v), idx: B.idx, grid, sp };
}

/**
 * Drop the copy's LOOK onto the splats already at the spot (nothing floats):
 * every splat under the copy takes the colour (and crispness) of the copied
 * splat that lands nearest it. Soft edge. Returns { changed }.
 */
export function pasteLook(S, piece, placed, { strength = 1, sharpen = true, grid = null } = {}) {
  const r = piece.radius, base = [0, 1, 2].map(k => 0), N = piece.idx.length;
  for (let k = 0; k < N; k++) for (let j = 0; j < 3; j++) base[j] += placed.pos[k * 3 + j] / N;
  grid = grid || buildGrid(S, Math.max(r / 6, piece.sp * 2));
  // the copy's own landing spots, for a fast nearest lookup
  const cell = Math.max(piece.sp * 1.5, 1e-6), map = new Map(), key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let k = 0; k < N; k++) { const kk = key(placed.pos[k * 3], placed.pos[k * 3 + 1], placed.pos[k * 3 + 2]); (map.get(kk) || map.set(kk, []).get(kk)).push(k); }
  const nearCopy = (p) => {
    const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell), cz = Math.floor(p[2] / cell); let best = -1, bd = Infinity;
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++) for (const k of map.get(`${cx + dx},${cy + dy},${cz + dz}`) || []) { const d = Math.hypot(placed.pos[k * 3] - p[0], placed.pos[k * 3 + 1] - p[1], placed.pos[k * 3 + 2] - p[2]); if (d < bd) { bd = d; best = k; } }
    return { k: best, d: bd };
  };
  const C0 = 0.28209479177387814, sh = S.shCoefficients, attrs = S.shAttributes, own = new Set(piece.idx);
  const setDc = (i, c, v) => { if (!sh) return; const dc = (v - 0.5) / C0, attr = `f_dc_${c}`; if (sh[attr] && typeof sh[attr] === 'object') sh[attr][i] = dc; else if (Array.isArray(attrs)) { const a = attrs.indexOf(attr); if (a >= 0 && sh.length) sh[i * attrs.length + a] = dc; } };
  let changed = 0;
  for (const i of nearIndices(S, grid, base, r * 1.15)) {
    if (!S.alive[i] || own.has(i)) continue;
    const p = P(S, i), hit = nearCopy(p);
    if (hit.k < 0 || hit.d > piece.sp * 3) continue;
    const edge = Math.hypot(...sub(p, base)) / r, w = strength * Math.max(0, Math.min(1, (1.1 - edge) / 0.3));
    if (w <= 0.01) continue;
    const k = hit.k;
    if (piece.colors) {
      const painted = S.paintColors && S.paintColors[i * 3] >= 0;
      for (let c = 0; c < 3; c++) { const sv = piece.colors[k * 3 + c];
        if (painted) S.paintColors[i * 3 + c] += (sv - S.paintColors[i * 3 + c]) * w;
        else { const nv = S.colors[i * 3 + c] + (sv - S.colors[i * 3 + c]) * w; S.colors[i * 3 + c] = nv; setDc(i, c, nv); } }
    }
    if (sharpen) {
      if (piece.scale && S.scaleXYZ) for (let c = 0; c < 3; c++) S.scaleXYZ[i * 3 + c] += (piece.scale[k * 3 + c] - S.scaleXYZ[i * 3 + c]) * w;
      if (piece.opacity && S.opacity) S.opacity[i] += (piece.opacity[k] - S.opacity[i]) * w;
      if (S.attrEdited) S.attrEdited[i] = 1;
    }
    changed++;
  }
  return { changed };
}

/** Drop real copies of the splats there; `replace` first removes what was under them. */
export function pasteSplats(S, piece, placed, { replace = true, grid = null } = {}) {
  let removed = 0;
  if (replace) {
    const N = piece.idx.length, cell = piece.sp * 1.5, occ = new Set(), key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    let base = [0, 0, 0]; for (let k = 0; k < N; k++) { occ.add(key(placed.pos[k * 3], placed.pos[k * 3 + 1], placed.pos[k * 3 + 2])); for (let j = 0; j < 3; j++) base[j] += placed.pos[k * 3 + j] / N; }
    grid = grid || buildGrid(S, Math.max(piece.radius / 6, piece.sp * 2));
    const own = new Set(piece.idx);
    for (const i of nearIndices(S, grid, base, piece.radius * 1.1)) if (S.alive[i] && !own.has(i) && occ.has(key(...P(S, i)))) { S.alive[i] = 0; removed++; }
  }
  const added = appendCopies(S, piece.idx, placed.pos, { turn: placed.q, select: false });
  return { added, removed };
}

export default { fastFill, cloneStamp, cloneLook, copyPiece, placePiece, pasteLook, pasteSplats, surfaceAt, appendCopies, fitSurface, buildGrid, nearIndices, spacingOf, turnBetween };

// ── Content-Aware Fill on the surface itself (works from every side) ────────

/**
 * Flatten the surface around the selection into a straight-on texture made of
 * the splats' own colours (one cell ≈ one splat spacing), fill the selection
 * (a logo, a sticker, a stain, a hole) with Content-Aware Fill, and give the
 * splats their colours back from the filled texture. Empty cells inside the
 * area (a real hole) get new splats copied from their neighbours.
 * Only the outer surface is used (`viewDir` = the camera's looking direction),
 * so the inside of a thin shell (a cap's lining) is left alone.
 * Returns { texture, filled, size:[W,H], repainted, added, removed }.
 * `fillFn(rgba, W, H, mask)` may be given (a worker); defaults to the CPU fill.
 */
export async function surfaceFill(S, sel, { ring = 1.5, viewDir = null, fillFn = null, image = null, plan = null } = {}) {
  if (!sel?.length) throw new Error('Select the logo, sticker, stain or hole first.');
  const P0 = plan || planSurfaceFill(S, sel, { ring, viewDir });
  const { W, H, tex, mask, cellOf, band, surf } = P0;
  const filled = image || (fillFn ? await fillFn(tex, W, H, mask) : _caFill(tex, W, H, mask));
  // repaint every surface splat in the area from the filled texture
  const at = (u, v) => {   // bilinear in the filled texture, at a uv
    const gx = (u - P0.u0) / P0.cell - 0.5, gy = (v - P0.v0) / P0.cell - 0.5;
    const x = Math.max(0, Math.min(W - 1.001, gx)), y = Math.max(0, Math.min(H - 1.001, gy)), ax = Math.floor(x), ay = Math.floor(y), fx = x - ax, fy = y - ay;
    const g = (xx, yy, k) => filled[(yy * W + xx) * 4 + k];
    return [0, 1, 2].map(k => (g(ax, ay, k) * (1 - fx) * (1 - fy) + g(ax + 1, ay, k) * fx * (1 - fy) + g(ax, ay + 1, k) * (1 - fx) * fy + g(ax + 1, ay + 1, k) * fx * fy) / 255);
  };
  // how much splats naturally vary around their cell on the plain surface (the weave);
  // more than that inside the area is the logo itself, and is not kept
  const A = P0.all, dev = [0, 0, 0]; let nd = 0;
  const selSetR = new Set(P0.sel || sel);
  const devs = [];   // the plain surface's own variations (the weave), to lend to repainted splats
  for (const i of band) { if (selSetR.has(i)) continue; const ci = cellOf.get(i); if (P0.mask[ci]) continue; const ws = A[ci * 4 + 3]; if (!ws) continue; const d3 = [0, 1, 2].map(k => S.colors[i * 3 + k] - A[ci * 4 + k] / ws); d3.j = i; devs.push(d3); for (let k = 0; k < 3; k++) dev[k] += d3[k] ** 2; nd++; }
  let hs = 2166136261 >>> 0; const pick = () => { hs = Math.imul(hs ^ (hs >>> 15), 2246822507) >>> 0; hs = (hs + 0x9e3779b9) >>> 0; return devs.length ? devs[hs % devs.length] : [0, 0, 0]; };
  let repainted = 0;
  for (const i of band) {
    const cIdx = cellOf.get(i); if (cIdx == null || !mask[cIdx]) continue;
    const [u, v] = surf.uv(P(S, i));
    const c = at(u, v), d = pick();
    // the filled colour plus a variation borrowed from the plain surface (the weave, not the logo)
    for (let k = 0; k < 3; k++) S.colors[i * 3 + k] = Math.min(1, Math.max(0, c[k] + d[k] * 0.75));
    // a print or sticker is made of bigger, more opaque, flatter, differently turned splats
    // than the surface: take a plain splat's whole look (opacity, size, turn) so no shape is
    // left and the weave runs the same way; it stays where it is
    const j = d.j;
    if (j != null && selSetR.size) {
      if (S.opacity?.length === S.alive.length) S.opacity[i] = S.opacity[j];
      if (S.scaleXYZ?.length === S.alive.length * 3) for (let k = 0; k < 3; k++) S.scaleXYZ[i * 3 + k] = S.scaleXYZ[j * 3 + k];
      if (S.rotation?.length === S.alive.length * 4) for (let k = 0; k < 4; k++) S.rotation[i * 4 + k] = S.rotation[j * 4 + k];
    }
    if (S.paintColors?.length === S.alive.length * 3) { S.paintColors[i * 3] = -1; S.paintColors[i * 3 + 1] = -1; S.paintColors[i * 3 + 2] = -1; }
    if (S.shCoefficients) for (const [name, arr] of Object.entries(S.shCoefficients)) if (/rest/.test(name) && arr?.length === S.alive.length) arr[i] = 0;
    if (S.attrEdited?.length === S.alive.length) S.attrEdited[i] = 1;
    repainted++;
  }
  // Density: the area gets as many splats per cell as the plain surface has (a print is
  // made of fewer, bigger splats; a hole has none). New ones are copies of plain splats,
  // placed on the surface, coloured from the filled texture.
  const count = new Float32Array(W * H);
  for (const i of band) { const ci = cellOf.get(i); if (ci != null) count[ci]++; }
  let fabricN = 0, fabricCells = 0;
  for (let ci = 0; ci < W * H; ci++) if (!mask[ci] && count[ci] > 0) { fabricN += count[ci]; fabricCells++; }
  const per = fabricCells ? fabricN / fabricCells : 0;
  // smooth the area's count over 5×5 cells (a cell can be empty by chance)
  const smooth = (ci) => { const x0 = ci % W, y0 = (ci / W) | 0; let n = 0, c = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const x = x0 + dx, y = y0 + dy; if (x < 0 || y < 0 || x >= W || y >= H) continue; n += count[y * W + x]; c++; } return n / c; };
  const src = [], pos = [], col = [];
  let rs = 977 >>> 0; const rnd = () => { rs = (Math.imul(rs, 1664525) + 1013904223) >>> 0; return rs / 4294967296; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ci = y * W + x; if (!mask[ci]) continue;
    const want = (per - smooth(ci)) * 0.45;
    let k = Math.floor(want) + (rnd() < want - Math.floor(want) ? 1 : 0);
    while (k-- > 0) {
      const u = P0.u0 + (x + rnd()) * P0.cell, v = P0.v0 + (y + rnd()) * P0.cell, d = pick();
      src.push(d.j ?? band[0]); pos.push(...surf.at(u, v));
      const c = at(u, v); col.push(...[0, 1, 2].map(q => Math.min(1, Math.max(0, c[q] + d[q] * 0.75))));
    }
  }
  if (src.length) {
    const oldN = S.alive.length;
    const turns = src.map((s2, k) => { const [u0, v0] = surf.uv(P(S, s2)), [u1, v1] = surf.uv([pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]]); return turnBetween(surf.normalAt(u0, v0), surf.normalAt(u1, v1)); });
    appendCopies(S, src, Float32Array.from(pos), { turn: turns, select: false });
    for (let k = 0; k < src.length; k++) for (let j = 0; j < 3; j++) S.colors[(oldN + k) * 3 + j] = col[k * 3 + j];
  }
  S.attrVersion = (S.attrVersion || 0) + 1;
  return { texture: tex, filled, size: [W, H], repainted, added: src.length, removed: 0 };
}

/** The flattened surface (texture + mask) for a selection, without changing anything. */
export function planSurfaceFill(S, sel, { ring = 1.5, viewDir = null, maxCells = 420 } = {}) {
  const c = centroid(S, sel);
  let rad = 0; for (const i of sel) rad = Math.max(rad, Math.hypot(...sub(P(S, i), c)));
  rad = Math.max(rad, 1e-6);
  const grid = buildGrid(S, rad / 6), selSet = new Set(sel);
  const near = nearIndices(S, grid, c, rad * (1 + ring));
  const around = near.filter(i => !selSet.has(i));
  if (around.length < 12) throw new Error('Not enough of the surface around the selection: select a little less, or zoom out.');
  const sp = spacingOf(S, around) || rad / 40;
  // fit the surface the selection is ON (a logo sits on the outer fabric, a hole's edge
  // on the surface), not whatever layer is most common around it (a cap's lining)
  // Fit the underlying material surface from the unselected neighbourhood. A logo, decal or raised sticker can sit above the fabric; fitting the selected points would fit the defect itself and leave its splats behind.
  const fitPts = around.map(i => P(S, i));
  const surf = fitSurface(fitPts, Math.max(sp * 1.5, rad * 0.02), { seed: 11 });
  if (!surf) throw new Error('Could not find the surface around the selection.');
  // the outer side: the surface normal points at the camera
  const out = viewDir && dot(surf.n, viewDir) > 0 ? -1 : 1;   // +1: the outer side is along n
  const tol = Math.max(sp * 3, surf.residual * 3);
  // the outer layer only (a thin shell's inside, like a cap's lining, is left alone)
  const band = near.filter(i => { const [u, v, wv] = surf.uv(P(S, i)); const d = (wv - surf.h(u, v)) * (viewDir ? out : 1); return viewDir ? (d > -tol * 0.9 && d < tol * 2.5) : Math.abs(d) < tol * 1.5; });
  // texture bounds (uv) around the selection, with a margin of real surface for the fill to learn from
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const i of band) { const [u, v] = surf.uv(P(S, i)); if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
  // Include the captured target's projection even when its splats sit above the
  // fitted fabric shell (raised embroidery, decals and thick printed logos).
  // Otherwise none of those selected points enter the surface band, selCell stays
  // empty, and the patch mask has zero area: preview produces no replacement.
  for (const i of sel) { if (!S.alive[i]) continue; const [u, v] = surf.uv(P(S, i)); if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
  let cell = sp * 0.9;
  if ((u1 - u0) / cell > maxCells || (v1 - v0) / cell > maxCells) cell = Math.max(u1 - u0, v1 - v0) / maxCells;
  const W = Math.max(8, Math.ceil((u1 - u0) / cell)), H = Math.max(8, Math.ceil((v1 - v0) / cell));
  const acc = new Float32Array(W * H * 4), all = new Float32Array(W * H * 4), cellOf = new Map(), selCell = new Uint8Array(W * H);
  for (const i of band) {
    const [u, v] = surf.uv(P(S, i));
    const x = Math.min(W - 1, Math.floor((u - u0) / cell)), y = Math.min(H - 1, Math.floor((v - v0) / cell)), ci = y * W + x;
    cellOf.set(i, ci);
    { const a = S.opacity ? Math.max(0.05, S.opacity[i]) : 1; all[ci * 4] += S.colors[i * 3] * a; all[ci * 4 + 1] += S.colors[i * 3 + 1] * a; all[ci * 4 + 2] += S.colors[i * 3 + 2] * a; all[ci * 4 + 3] += a; }
    if (selSet.has(i)) { selCell[ci] = 1; continue; }
    const a = S.opacity ? Math.max(0.05, S.opacity[i]) : 1;
    acc[ci * 4] += S.colors[i * 3] * a; acc[ci * 4 + 1] += S.colors[i * 3 + 1] * a; acc[ci * 4 + 2] += S.colors[i * 3 + 2] * a; acc[ci * 4 + 3] += a;
  }
  // Mark the target by projecting every captured target splat onto the fitted
  // underlying surface. Raised logo splats may be absent from the surface band,
  // so relying only on selSet.has(i) in the band loop loses the target footprint.
  for (const i of sel) {
    if (!S.alive[i]) continue;
    const [u, v] = surf.uv(P(S, i));
    const x = Math.floor((u - u0) / cell), y = Math.floor((v - v0) / cell);
    if (x >= 0 && y >= 0 && x < W && y < H) selCell[y * W + x] = 1;
  }
  // a selected cell is filled; so is an empty cell the selection encloses (a hole)
  // a logo's soft edge reaches a little past what was selected
  const mask = _caGrow(selCell, W, H, 3);
  const tex = new Uint8ClampedArray(W * H * 4);
  for (let ci = 0; ci < W * H; ci++) {
    const a = acc[ci * 4 + 3];
    if (a > 0) { for (let k = 0; k < 3; k++) tex[ci * 4 + k] = Math.round(acc[ci * 4 + k] / a * 255); tex[ci * 4 + 3] = 255; }
  }
  // empty cells outside the area: fill from neighbours so the fill has clean examples (not black)
  for (let pass = 0; pass < 6; pass++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ci = y * W + x; if (tex[ci * 4 + 3] || mask[ci]) continue;
    let r = 0, g = 0, b = 0, n = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (tex[j * 4 + 3] && !mask[j]) { r += tex[j * 4]; g += tex[j * 4 + 1]; b += tex[j * 4 + 2]; n++; } }
    if (n) { tex[ci * 4] = r / n; tex[ci * 4 + 1] = g / n; tex[ci * 4 + 2] = b / n; tex[ci * 4 + 3] = 254; }
  }
  return { W, H, tex, mask, cellOf, band, surf, u0, v0, cell, sp, all };
}

// ── Patch: cover a selection with real splats copied from a clean area ───────
/**
 * Photoshop's Patch tool, for splats. The selected area (any shape) is removed
 * from the outer surface and replaced by exactly that shape of real splats
 * copied from around `from` (a clean spot of the same material), bent onto
 * the surface and turned by `turnDeg` about the surface normal.
 * Returns { removed, copied }.
 */
export function patchFromSource(S, sel, from, { viewDir = null, turnDeg = 0, ring = 0.6, heal = true, plan: given = null, dryRun = false, sourceSelection = null } = {}) {
  if (!sel?.length) throw new Error('Select what should go first.');
  const plan = given || planSurfaceFill(S, sel, { ring, viewDir });
  const { surf, band, cellOf, mask, sp } = plan;
  // the target area: every outer-surface splat in the (slightly grown) masked cells
  // Always remove the exact captured target splats, even when a raised logo/decal sits outside the fitted fabric shell. Also remove outer-surface splats in the grown mask to clear its halo.
  const target = [...new Set([...band.filter(i => { const ci = cellOf.get(i); return ci != null && mask[ci]; }), ...sel.filter(i => S.alive[i])])];
  const tc = centroid(S, target.length ? target : sel);
  const [tu, tv] = surf.uv(tc), tBase = surf.at(tu, tv);
  let tN = surf.normalAt(tu, tv); if (viewDir && dot(tN, viewDir) > 0) tN = tN.map(x => -x);
  // Size the replacement from the user's actual target footprint, not the
  // grown cleanup halo. The halo is intentionally wider for removal, but using
  // it to size the copied patch can make a valid nearby source look overlapping
  // and can shrink the copied footprint until the preview is empty.
  const footprint = sel.filter(i => S.alive[i]);
  const dists = (footprint.length ? footprint : target)
    .map(i => Math.hypot(...sub(P(S, i), tBase))).sort((a, b) => a - b);
  const ext = Math.max(dists[Math.floor(dists.length * 0.95)] || 0, sp * 3);
  // the source surface around `from`, as large as the target
  const sourceSet = sourceSelection?.length ? new Set(sourceSelection) : null;
  const sourceLive = sourceSet ? sourceSelection.filter(i => S.alive[i]) : [];
  const sourceRadius = sourceLive.length ? sourceLive.reduce((m, i) => Math.max(m, Math.hypot(...sub(P(S, i), from))), 0) : ext * 1.25;
  const grid = buildGrid(S, Math.max(ext / 4, sp * 2));
  const A = surfacePatch(S, grid, from, Math.max(ext * 1.25, sourceRadius * 1.15), sp);
  if (!A || A.idx.length < 12) throw new Error('Click right on a clean part of the surface to copy from.');
  const [au, av] = A.surf.uv(from), aBase = A.surf.at(au, av);
  let aN = A.surf.normalAt(au, av); if (viewDir && dot(aN, viewDir) > 0) aN = aN.map(x => -x); else if (!viewDir && dot(aN, tN) < 0) aN = aN.map(x => -x);
  // only the source's outer layer
  const aTol = Math.max(sp * 3, A.surf.residual * 3);
  // Never let the automatic source neighbourhood include splats that are
  // themselves part of the target cleanup mask. Exclude them before coverage
  // scoring instead of rejecting the entire candidate because a broad source
  // radius happens to touch the target boundary.
  const targetSourceGuard = new Set(target);
  const srcIdx = A.idx.filter(i => {
    if (targetSourceGuard.has(i) || (sourceSet && !sourceSet.has(i))) return false;
    const [u, v, w] = A.surf.uv(P(S, i));
    return Math.abs(w - A.surf.h(u, v)) < aTol * 3.5;
  });
  if (srcIdx.length < 6) throw new Error('The captured source does not contain enough splats on one clean surface. Select a slightly larger fabric area.');
  // Map the captured source footprint in its own fitted surface coordinates
  // directly into the captured target footprint. A rigid 3D rotation followed by
  // a target-plane projection is unstable on curved surfaces: the source and
  // target tangent frames can differ, pushing every copied point outside the
  // target mask. Surface-UV mapping preserves the selected texture patch while
  // bending it onto the target's fitted curved surface.
  const targetUV = footprint.map(i => surf.uv(P(S, i)));
  const sourceUV = srcIdx.map(i => A.surf.uv(P(S, i)));
  // Iterate instead of spreading into Math.min/Math.max: real scans can
  // contain hundreds of thousands of selected splats, exceeding the engine's
  // function-argument limit and aborting Preview before any geometry is shown.
  const bounds2 = (uv) => {
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of uv) {
      if (p[0] < minU) minU = p[0];
      if (p[0] > maxU) maxU = p[0];
      if (p[1] < minV) minV = p[1];
      if (p[1] > maxV) maxV = p[1];
    }
    return [minU, maxU, minV, maxV];
  };
  const tb = bounds2(targetUV), sb = bounds2(sourceUV);
  const targetSpanU = Math.max(tb[1] - tb[0], sp * 2);
  const targetSpanV = Math.max(tb[3] - tb[2], sp * 2);
  const sourceSpanU = Math.max(sb[1] - sb[0], sp * 2);
  const sourceSpanV = Math.max(sb[3] - sb[2], sp * 2);
  const targetCentreU = (tb[0] + tb[1]) * 0.5;
  const targetCentreV = (tb[2] + tb[3]) * 0.5;
  const heightScale = Math.max(0.5, Math.min(2, Math.sqrt((targetSpanU * targetSpanV) / (sourceSpanU * sourceSpanV))));
  const angle = turnDeg * Math.PI / 180, cs = Math.cos(angle), sn = Math.sin(angle);
  const pos = [], keep = [], turns = [];
  const inArea = (p) => { const [u, v] = surf.uv(p); const x = Math.floor((u - plan.u0) / plan.cell), y = Math.floor((v - plan.v0) / plan.cell); return x >= 0 && y >= 0 && x < plan.W && y < plan.H && mask[y * plan.W + x] === 1; };
  for (let sourceIndex = 0; sourceIndex < srcIdx.length; sourceIndex++) {
    const i = srcIdx[sourceIndex], [su, sv, sw] = sourceUV[sourceIndex];
    let nu = (su - (sb[0] + sb[1]) * 0.5) / sourceSpanU;
    let nv = (sv - (sb[2] + sb[3]) * 0.5) / sourceSpanV;
    const ru = nu * cs - nv * sn, rv = nu * sn + nv * cs;
    const u = targetCentreU + ru * targetSpanU;
    const v = targetCentreV + rv * targetSpanV;
    const onTarget = surf.at(u, v), normal0 = surf.normalAt(u, v);
    const lift = (sw - A.surf.h(su, sv)) * heightScale;
    const p = onTarget.map((value, k) => value + normal0[k] * lift);
    if (!inArea(p)) continue;
    // The position is mapped in surface UV, so the Gaussian's covariance must
    // be mapped through the same local source→target surface frames. Copying
    // only the centre leaves its ellipsoid facing the source patch; on curved
    // objects that makes the replacement look detached or float above fabric.
    let sourceNormal = A.surf.normalAt(su, sv);
    if (dot(sourceNormal, aN) < 0) sourceNormal = sourceNormal.map(x => -x);
    let targetNormal = normal0;
    if (dot(targetNormal, tN) < 0) targetNormal = targetNormal.map(x => -x);
    const baseTurn = turnBetween(sourceNormal, targetNormal);
    let sourceTangent = rotVec(baseTurn, A.surf.t1);
    sourceTangent = norm(sub(sourceTangent, targetNormal.map(x => x * dot(sourceTangent, targetNormal))));
    let targetTangent = norm(sub(surf.t1, targetNormal.map(x => x * dot(surf.t1, targetNormal))));
    const twist = Math.atan2(dot(targetNormal, cross(sourceTangent, targetTangent)), dot(sourceTangent, targetTangent));
    turns.push(qmul(axisAngle(targetNormal, twist + angle), baseTurn));
    keep.push(i); pos.push(...p);
  }
  if (keep.length < 6) throw new Error('The clean spot is too small or too far round a corner: pick a flatter, bigger clean area.');
  // healing (like Photoshop's Patch): match the copy's light and colour to what surrounds the area.
  // Compare the plain surface just outside the area with what the copy brings to that same border.
  const rim = band.filter(i => { const ci = cellOf.get(i); if (ci == null || mask[ci]) return false; return Math.hypot(...sub(P(S, i), tBase)) < ext * 1.35; });
  const mean = (idx) => { const m = [0, 0, 0]; for (const i of idx) for (let k = 0; k < 3; k++) m[k] += S.colors[i * 3 + k]; return m.map(v => v / Math.max(1, idx.length)); };
  const channelStd = (idx, m) => [0, 1, 2].map(k => Math.sqrt(idx.reduce((a, i) => a + (S.colors[i * 3 + k] - m[k]) ** 2, 0) / Math.max(1, idx.length)));
  const tMean = rim.length >= 6 ? mean(rim) : mean(keep), sMean = mean(keep);
  const tStd = channelStd(rim.length >= 6 ? rim : keep, tMean), sStd = channelStd(keep, sMean);
  // Match both colour balance and local contrast. A constant RGB offset fixes
  // the average but leaves a dark/light source patch visibly different. The
  // bounded per-channel transfer preserves the source fabric texture without
  // amplifying noise or clipping the copied detail.
  const colourGain = heal ? tStd.map((v, k) => Math.max(0.55, Math.min(1.8, v / Math.max(sStd[k], 0.025)))) : [1, 1, 1];
  const mapColour = (rgb) => rgb.map((v, k) => heal ? Math.max(0, Math.min(1, tMean[k] + (v - sMean[k]) * colourGain[k])) : v);
  if (dryRun) {
    { const tSet0 = new Set(target); if (keep.filter(i => tSet0.has(i)).length > keep.length * 0.02 || Math.hypot(...sub(aBase, tBase)) < ext * 1.1) return { score: Infinity, n: 0 }; }
    const sdev = sd(keep, sMean), rimDev = sd(rim, tMean);
    // a good spot: same colour as around the area, no more busy than the surface around it
    // and as dense as what it replaces (thinner shows the inside through)
    const thin = Math.max(0, 1 - keep.length / Math.max(1, target.length));
    return { score: Math.hypot(...tMean.map((v, k) => v - sMean[k])) * 2 + Math.max(0, sdev - rimDev * 1.15) * 3 + thin * 0.5, n: keep.length, positions: Float32Array.from(pos), colors: Float32Array.from(keep.flatMap(i => mapColour([S.colors[i * 3], S.colors[i * 3 + 1], S.colors[i * 3 + 2]]))) };
  }
  // the overlap must not be the area itself
  const tSet = new Set(target);
  if (keep.filter(i => tSet.has(i)).length > keep.length * 0.02 || Math.hypot(...sub(aBase, tBase)) < ext * 1.1) throw new Error('That spot overlaps what you are removing: click on a clean area at least one area-width away.');
  for (const i of target) { S.alive[i] = 0; if (S.selected) S.selected[i] = 0; }
  for (const i of sel) if (S.selected) S.selected[i] = 0;
  const oldN = S.alive.length;
  const copied = appendCopies(S, keep, Float32Array.from(pos), { turn: turns, select: false });
  if (heal) {
    const C0 = 0.28209479177387814, sh = S.shCoefficients, attrs = S.shAttributes;
    for (let r = oldN; r < S.alive.length; r++) for (let k = 0; k < 3; k++) {
      const original = S.colors[r * 3 + k];
      const adjusted = Math.max(0, Math.min(1, tMean[k] + (original - sMean[k]) * colourGain[k]));
      const delta = adjusted - original;
      S.colors[r * 3 + k] = adjusted;
      // The photoreal renderer evaluates SH, not just S.colors. Shift its DC
      // term by the exact same per-splat correction or the preview and render
      // disagree and the copied patch retains the source's original colour.
      const name = `f_dc_${k}`;
      if (sh && ArrayBuffer.isView(sh) && Array.isArray(attrs)) {
        const j = attrs.indexOf(name);
        if (j >= 0) sh[r * attrs.length + j] += delta / C0;
      } else if (sh?.[name] && ArrayBuffer.isView(sh[name])) {
        sh[name][r] += delta / C0;
      }
    }
  }
  S.attrVersion = (S.attrVersion || 0) + 1;
  return { removed: target.length, copied, healed: { mean: tMean.map((v, k) => v - sMean[k]), gain: colourGain } };
}
function axisAngle(axis, rad) { const n = Math.hypot(...axis) || 1, s = Math.sin(rad / 2); return [Math.cos(rad / 2), axis[0] / n * s, axis[1] / n * s, axis[2] / n * s]; }
function qmul(a, b) { return [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2], a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]]; }

/**
 * Find a clean spot for Patch: tries spots around the area on the same surface
 * (several distances, 16 directions, a few turns), scores each by how well its
 * colour and busyness match the plain surface around the area (seams, prints and
 * shadows score badly), and returns the best { from, turnDeg, score }.
 */
export function findPatchSource(S, sel, { viewDir = null } = {}) {
  const plan = planSurfaceFill(S, sel, { ring: 2.5, viewDir });
  const { surf, band, cellOf, mask, sp } = plan;
  const target = band.filter(i => { const ci = cellOf.get(i); return ci != null && mask[ci]; });
  const tc = centroid(S, target.length ? target : sel), [tu, tv] = surf.uv(tc);
  const dists = target.map(i => Math.hypot(...sub(P(S, i), tc))).sort((a, b) => a - b);
  const ext = Math.max(dists[Math.floor(dists.length * 0.95)] || 0, sp * 3);
  // points of the plain surface to try (snap to a real splat near each)
  const free = band.filter(i => { const ci = cellOf.get(i); return ci != null && !mask[ci]; });
  // Candidate source centres come from actual free surface splats. The old
  // single-cell lookup often landed on a bin edge or too close to the target,
  // causing every candidate to overlap and the auto-source search to fail.
  const candidateBins = new Map();
  for (const i of free) {
    const [u, v] = surf.uv(P(S, i)), du = u - tu, dv = v - tv;
    const distance = Math.hypot(du, dv), ratio = distance / Math.max(ext, 1e-9);
    if (ratio < 2.8 || ratio > 4.5) continue;
    const angleBin = Math.floor((Math.atan2(dv, du) + Math.PI) / (Math.PI * 2) * 16) % 16;
    const radiusBin = Math.round(ratio * 2), key = radiusBin * 16 + angleBin;
    if (!candidateBins.has(key)) candidateBins.set(key, i);
  }
  let best = null;
  const mplan = planSurfaceFill(S, sel, { ring: 0.6, viewDir });
  for (const i of candidateBins.values()) {
    const from = P(S, i);
    let r; try { r = patchFromSource(S, sel, from, { viewDir, plan: mplan, dryRun: true }); } catch (_) { continue; }
    if (r.n < target.length * 0.5) continue;
    if (!best || r.score < best.score) best = { from, turnDeg: 0, score: r.score };
  }
  if (!best) throw new Error('No clean spot of the same surface around it: click one yourself.');
  return best;
}
