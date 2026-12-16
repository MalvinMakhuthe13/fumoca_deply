/**
 * FUMOCA collision shell — make a Gaussian splat solid (CPU, no GPU, no AI).
 *
 * A splat has no surfaces: it is a cloud the camera and objects pass through.
 * This builds an invisible voxel shell from the splat itself, the way
 * splat-transform / SuperSplat do it:
 *
 *   1. density   every solid splat adds its opacity to the voxels it covers;
 *                a voxel past the threshold is solid
 *   2. clean     lonely voxels go, pinholes close
 *   3. mode      object : closed shapes become solid inside
 *                room   : walls thicken, the outside floods solid, then a
 *                         capsule carves the free space from where you stand
 *                         (everything it can't reach — inside walls,
 *                         furniture, gaps too narrow — stays solid)
 *                outdoor: every column fills from below up to the ground,
 *                         empty edge columns become invisible walls, then the
 *                         capsule carves the free space above the ground
 *
 * The result answers: is this point solid, where does this ray hit (and the
 * surface normal there), push this sphere out of the walls, where is the
 * ground below. It is rebuilt from the same settings wherever the scene is
 * shown, so only the settings are saved.
 */

const UP_AXES = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** Settings → shell. positions: Float32Array (xyz), count: number of splats. */
export function buildShell(positions, count, {
  opacity = null, scale = null, alive = null,
  mode = 'object', detail = 1, solidness = 0.5, up = [0, 1, 0],
  seed = null, capsule = null, maxCells = 6_000_000, onProgress = null,
} = {}) {
  const n = count ?? positions.length / 3;
  // the scene's extent from its bulk (far floaters must not make the grid huge)
  const idx = [];
  for (let i = 0; i < n; i++) if ((!alive || alive[i]) && (!opacity || opacity[i] >= 0.08)) idx.push(i);
  if (idx.length < 50) throw new Error('Not enough solid splats to build collision from.');
  const lo = [0, 0, 0], hi = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const v = []; const st = Math.max(1, Math.floor(idx.length / 40000));
    for (let k = 0; k < idx.length; k += st) v.push(positions[idx[k] * 3 + a]);
    v.sort((x, y) => x - y);
    const p0 = v[Math.floor(v.length * 0.005)], p1 = v[Math.floor(v.length * 0.995)], pad = (p1 - p0) * 0.04;
    lo[a] = p0 - pad; hi[a] = p1 + pad;
  }
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  // voxel size: ~160 across the scene at detail 1 (finer with detail), within the cell budget
  let cell = size / (160 * Math.max(0.25, Math.min(3, detail)));
  const cells = () => [0, 1, 2].map(a => Math.max(4, Math.ceil((hi[a] - lo[a]) / cell)));
  while (cells().reduce((x, y) => x * y, 1) > maxCells) cell *= 1.1;
  const [nx, ny, nz] = cells(), N = nx * ny * nz;
  const at = (x, y, z) => x + nx * (y + ny * z);
  // 1. density: each splat spreads its opacity over the voxels within its size
  const dens = new Float32Array(N);
  let done = 0;
  for (const i of idx) {
    const px = (positions[i * 3] - lo[0]) / cell, py = (positions[i * 3 + 1] - lo[1]) / cell, pz = (positions[i * 3 + 2] - lo[2]) / cell;
    if (px < 0 || py < 0 || pz < 0 || px >= nx || py >= ny || pz >= nz) continue;
    const o = opacity ? opacity[i] : 1;
    const s = scale ? Math.max(scale[i * 3], scale[i * 3 + 1], scale[i * 3 + 2]) : cell * 0.5;
    const r = Math.max(0.5, Math.min(2.5, (s * 1.5) / cell));   // footprint in voxels (≈1.5σ)
    const ri = Math.ceil(r), x0 = Math.floor(px), y0 = Math.floor(py), z0 = Math.floor(pz);
    if (ri <= 1 && r < 0.75) { dens[at(x0, y0, z0)] += o; continue; }
    let wsum = 0; const ws = [];
    for (let dz = -ri; dz <= ri; dz++) for (let dy = -ri; dy <= ri; dy++) for (let dx = -ri; dx <= ri; dx++) {
      const X = x0 + dx, Y = y0 + dy, Z = z0 + dz; if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
      const d2 = ((X + 0.5 - px) ** 2 + (Y + 0.5 - py) ** 2 + (Z + 0.5 - pz) ** 2) / (r * r);
      if (d2 > 1.5) continue;
      const w = Math.exp(-2 * d2); ws.push(at(X, Y, Z), w); wsum += w;
    }
    for (let k = 0; k < ws.length; k += 2) dens[ws[k]] += o * ws[k + 1] / wsum;
    if (onProgress && ++done % 200000 === 0) onProgress({ step: 'density', done, total: idx.length });
  }
  // threshold: solidness 0..1 maps to how much opacity a voxel needs (relative to a typical surface voxel)
  const filled = []; for (let k = 0; k < N; k += Math.max(1, Math.floor(N / 200000))) if (dens[k] > 0) filled.push(dens[k]);
  filled.sort((a, b) => a - b);
  const typical = filled.length ? filled[Math.floor(filled.length * 0.6)] : 1;
  const thr = typical * (0.08 + 0.5 * (1 - Math.max(0, Math.min(1, solidness))));
  let solid = new Uint8Array(N);
  for (let k = 0; k < N; k++) if (dens[k] >= thr) solid[k] = 1;
  // 2. clean: lonely voxels go, pinholes close
  solid = cleanGrid(solid, nx, ny, nz);
  const upAxis = dominantAxis(up), upSign = Math.sign(up[upAxis]) || 1;
  // 3. mode
  if (mode === 'surface') { /* just the surfaces: for seeing what hides what */ }
  else if (mode === 'object') solid = fillClosed(solid, nx, ny, nz);
  else {
    const thick = dilate(solid, nx, ny, nz, 1);
    let outside;
    if (mode === 'outdoor') outside = floorFill(thick, nx, ny, nz, upAxis, upSign);
    else outside = floodOutside(thick, nx, ny, nz);
    // where the capsule starts: the given seed, else the emptiest voxel near the middle
    const sv = seed ? [0, 1, 2].map(a => Math.floor((seed[a] - lo[a]) / cell)) : null;
    const rad = Math.max(1, Math.round((capsule?.radius ?? size * 0.012) / cell));
    let free = new Uint8Array(N); for (let k = 0; k < N; k++) free[k] = outside[k] || thick[k] ? 0 : 1;
    // a scan with holes (an open window, an unscanned corner) lets the outside
    // flood in: then only the surfaces themselves are solid
    let inside = 0; for (let k = 0; k < N; k++) inside += free[k];
    const sk = sv && sv.every((v, a) => v >= 0 && v < [nx, ny, nz][a]) ? sv[0] + nx * (sv[1] + ny * sv[2]) : -1;
    if (inside < N * 0.01 || (sk >= 0 && outside[sk])) { free = new Uint8Array(N); for (let k = 0; k < N; k++) free[k] = thick[k] ? 0 : 1; }
    const carved = carve(free, nx, ny, nz, rad, sv);
    if (carved) { solid = new Uint8Array(N); for (let k = 0; k < N; k++) solid[k] = carved[k] ? 0 : 1; }
    else { solid = new Uint8Array(N); for (let k = 0; k < N; k++) solid[k] = outside[k] || thick[k] ? 1 : 0; }
  }
  let count1 = 0; for (let k = 0; k < N; k++) count1 += solid[k];
  return { origin: lo, cell, dims: [nx, ny, nz], solid, mode, up: UP_AXES[upAxis].map(v => v * upSign), solidCount: count1 };
}

function dominantAxis(v) { const a = v.map(Math.abs); return a[0] >= a[1] && a[0] >= a[2] ? 0 : a[1] >= a[2] ? 1 : 2; }
const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function cleanGrid(s, nx, ny, nz) {
  const out = Uint8Array.from(s), at = (x, y, z) => x + nx * (y + ny * z);
  for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) {
    const k = at(x, y, z); let c = 0;
    for (const [dx, dy, dz] of N6) c += s[at(x + dx, y + dy, z + dz)];
    if (s[k] && c === 0) out[k] = 0;          // a lonely voxel floating in the air
    else if (!s[k] && c >= 5) out[k] = 1;     // a pinhole
  }
  return out;
}

function dilate(s, nx, ny, nz, r) {
  let cur = s;
  for (let it = 0; it < r; it++) {
    const out = Uint8Array.from(cur);
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const k = x + nx * (y + ny * z); if (cur[k]) continue;
      for (const [dx, dy, dz] of N6) { const X = x + dx, Y = y + dy, Z = z + dz; if (X >= 0 && Y >= 0 && Z >= 0 && X < nx && Y < ny && Z < nz && cur[X + nx * (Y + ny * Z)]) { out[k] = 1; break; } }
    }
    cur = out;
  }
  return cur;
}

/** Flood empty space from the grid's edges: what it reaches is outside. */
function floodOutside(s, nx, ny, nz) {
  const out = new Uint8Array(nx * ny * nz), st = [];
  const push = (x, y, z) => { const k = x + nx * (y + ny * z); if (!s[k] && !out[k]) { out[k] = 1; st.push(k); } };
  for (let a = 0; a < nx; a++) for (let b = 0; b < ny; b++) { push(a, b, 0); push(a, b, nz - 1); }
  for (let a = 0; a < nx; a++) for (let c = 0; c < nz; c++) { push(a, 0, c); push(a, ny - 1, c); }
  for (let b = 0; b < ny; b++) for (let c = 0; c < nz; c++) { push(0, b, c); push(nx - 1, b, c); }
  while (st.length) {
    const k = st.pop(), x = k % nx, y = Math.floor(k / nx) % ny, z = Math.floor(k / (nx * ny));
    for (const [dx, dy, dz] of N6) { const X = x + dx, Y = y + dy, Z = z + dz; if (X >= 0 && Y >= 0 && Z >= 0 && X < nx && Y < ny && Z < nz) push(X, Y, Z); }
  }
  return out;
}

/** Closed shapes become solid inside (object mode). */
function fillClosed(s, nx, ny, nz) {
  const thick = dilate(s, nx, ny, nz, 1), outside = floodOutside(thick, nx, ny, nz), out = Uint8Array.from(s);
  for (let k = 0; k < out.length; k++) if (!outside[k] && !thick[k]) out[k] = 1;   // enclosed
  // the 1-voxel thickening hugs the skin: put it back as solid only where it closed a hole
  for (let k = 0; k < out.length; k++) if (thick[k] && !s[k] && !outside[k]) out[k] = 1;
  return out;
}

/** Outdoor: each column is ground from below up to its first surface; empty edge columns are walls. */
function floorFill(s, nx, ny, nz, axis, sign) {
  const dims = [nx, ny, nz], out = new Uint8Array(nx * ny * nz);
  const [a1, a2] = [0, 1, 2].filter(a => a !== axis);
  for (let i = 0; i < dims[a1]; i++) for (let j = 0; j < dims[a2]; j++) {
    const c = [0, 0, 0]; c[a1] = i; c[a2] = j;
    const L = dims[axis]; let hit = -1;
    for (let t = 0; t < L; t++) { c[axis] = sign > 0 ? t : L - 1 - t; if (s[c[0] + nx * (c[1] + ny * c[2])]) { hit = t; break; } }
    const edge = i === 0 || j === 0 || i === dims[a1] - 1 || j === dims[a2] - 1;
    const to = hit < 0 ? (edge ? L : 0) : hit;
    for (let t = 0; t < to; t++) { c[axis] = sign > 0 ? t : L - 1 - t; out[c[0] + nx * (c[1] + ny * c[2])] = 1; }
  }
  return out;
}

/**
 * Carve: a capsule (radius r voxels) grows through free space from the seed.
 * Free space narrower than the capsule is not reached and stays solid.
 * Returns the carved (free) voxels, or null if there is no room for it.
 */
const nb = (s) => [[s, 0, 0, 1], [0, s, 0, 1], [0, 0, s, 1], [s, s, 0, 1.41], [s, 0, s, 1.41], [0, s, s, 1.41], [s, -s, 0, 1.41], [-s, 0, s, 1.41], [0, -s, s, 1.41]];
const NB_F = nb(-1), NB_B = nb(1);
function carve(free, nx, ny, nz, r, seed) {
  // where the capsule's centre fits: free voxels at least r from anything solid (chamfer distance)
  const N = nx * ny * nz, d = new Float32Array(N);
  const INF = 1e9; for (let k = 0; k < N; k++) d[k] = free[k] ? INF : 0;
  const pass = (fwd) => {
    for (let z0 = 0; z0 < nz; z0++) for (let y0 = 0; y0 < ny; y0++) for (let x0 = 0; x0 < nx; x0++) {
      const x = fwd ? x0 : nx - 1 - x0, y = fwd ? y0 : ny - 1 - y0, z = fwd ? z0 : nz - 1 - z0, k = x + nx * (y + ny * z);
      if (!d[k]) continue;
      for (const [dx, dy, dz, w] of fwd ? NB_F : NB_B) {
        const X = x + dx, Y = y + dy, Z = z + dz; if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue;
        const v = d[X + nx * (Y + ny * Z)] + w; if (v < d[k]) d[k] = v;
      }
    }
  };
  pass(true); pass(false);
  // seed: the given point if the capsule fits there, else the roomiest free voxel near it / the middle
  let s0 = -1;
  const pick = (cx, cy, cz) => { let best = -1, bd = -1; const R = Math.max(nx, ny, nz); for (let rr = 0; rr <= R && best < 0; rr += 2) for (let z = Math.max(0, cz - rr); z <= Math.min(nz - 1, cz + rr); z++) for (let y = Math.max(0, cy - rr); y <= Math.min(ny - 1, cy + rr); y++) for (let x = Math.max(0, cx - rr); x <= Math.min(nx - 1, cx + rr); x++) { const k = x + nx * (y + ny * z); if (d[k] >= r && d[k] > bd) { bd = d[k]; best = k; } } return best; };
  if (seed && seed.every((v, a) => v >= 0 && v < [nx, ny, nz][a])) s0 = pick(seed[0], seed[1], seed[2]);
  if (s0 < 0) s0 = pick(nx >> 1, ny >> 1, nz >> 1);
  if (s0 < 0) return null;
  // the centre's reach: flood free voxels where it fits
  const reach = new Uint8Array(N), st = [s0]; reach[s0] = 1;
  while (st.length) {
    const k = st.pop(), x = k % nx, y = Math.floor(k / nx) % ny, z = Math.floor(k / (nx * ny));
    for (const [dx, dy, dz] of N6) { const X = x + dx, Y = y + dy, Z = z + dz; if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue; const j = X + nx * (Y + ny * Z); if (!reach[j] && d[j] >= r) { reach[j] = 1; st.push(j); } }
  }
  // the capsule's body: everything within r of where the centre reached (and free)
  const carved = new Uint8Array(N); const rr = r * r;
  const offs = []; for (let dz = -r; dz <= r; dz++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (dx * dx + dy * dy + dz * dz <= rr) offs.push([dx, dy, dz]);
  for (let k = 0; k < N; k++) {
    if (!reach[k]) continue;
    // only centres on the edge of the reach need the full stamp
    const x = k % nx, y = Math.floor(k / nx) % ny, z = Math.floor(k / (nx * ny));
    if (d[k] > r + 1.5) { carved[k] = 1; continue; }
    for (const [dx, dy, dz] of offs) { const X = x + dx, Y = y + dy, Z = z + dz; if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) continue; const j = X + nx * (Y + ny * Z); if (free[j]) carved[j] = 1; }
  }
  for (let k = 0; k < N; k++) if (reach[k]) carved[k] = 1;
  return carved;
}

/** Ask questions of a built shell. All points are in the splat's own space. */
export class CollisionShell {
  constructor(sh) {
    Object.assign(this, sh);
    [this.nx, this.ny, this.nz] = sh.dims;
  }
  _k(x, y, z) { return x < 0 || y < 0 || z < 0 || x >= this.nx || y >= this.ny || z >= this.nz ? -1 : x + this.nx * (y + this.ny * z); }
  cellOf(p) { return [0, 1, 2].map(a => Math.floor((p[a] - this.origin[a]) / this.cell)); }
  /** Solid at a point? Outside the grid counts as free. */
  solidAt(p) {
    const c = this.cellOf(p), k = this._k(c[0], c[1], c[2]);
    if (k >= 0) return this.solid[k] === 1;
    // outdoors, under the ground is solid even past the edge of the grid
    if (this.mode === 'outdoor') { const a = this.up.findIndex(v => v !== 0), s = this.up[a]; return s > 0 ? c[a] < 0 : c[a] >= this.dims[a]; }
    return false;
  }
  /** First solid voxel along a ray (Amanatides–Woo): { t, point, normal } or null. */
  raycast(o, dir, maxT = Infinity) {
    const L = Math.hypot(...dir) || 1, d = dir.map(v => v / L), c = this.cell;
    let [x, y, z] = this.cellOf(o);
    const step = d.map(v => (v > 0 ? 1 : v < 0 ? -1 : 0));
    const tMax = [0, 1, 2].map(a => { if (!d[a]) return Infinity; const edge = this.origin[a] + ([x, y, z][a] + (step[a] > 0 ? 1 : 0)) * c; return (edge - o[a]) / d[a]; });
    const tDelta = d.map(v => (v ? Math.abs(c / v) : Infinity));
    let t = 0, n = [0, 0, 0];
    // a ray starting outside the grid: jump to where it enters
    const inside = () => x >= 0 && y >= 0 && z >= 0 && x < this.nx && y < this.ny && z < this.nz;
    const limit = (this.nx + this.ny + this.nz) * 3;
    for (let i = 0; i < limit + 2000 && t <= maxT; i++) {
      if (inside() && this.solid[this._k(x, y, z)]) return { t, point: [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t], normal: n };
      const a = tMax[0] < tMax[1] ? (tMax[0] < tMax[2] ? 0 : 2) : (tMax[1] < tMax[2] ? 1 : 2);
      t = tMax[a]; tMax[a] += tDelta[a];
      if (a === 0) x += step[0]; else if (a === 1) y += step[1]; else z += step[2];
      n = [0, 0, 0]; n[a] = -step[a];
      // left the grid heading away: nothing more to hit
      const p = [x, y, z][a]; if ((p < -2 && step[a] < 0) || (p > [this.nx, this.ny, this.nz][a] + 1 && step[a] > 0)) return null;
    }
    return null;
  }
  /**
   * Push a sphere out of the solid voxels it overlaps.
   * Returns { hit, push:[3], normal:[3] } — move the centre by `push`.
   */
  sphere(c, r) {
    const cc = this.cell, [x0, y0, z0] = this.cellOf([c[0] - r, c[1] - r, c[2] - r]), [x1, y1, z1] = this.cellOf([c[0] + r, c[1] + r, c[2] + r]);
    let nx = 0, ny = 0, nz = 0, depth = 0, hit = false;
    for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const k = this._k(x, y, z); if (k < 0 || !this.solid[k]) continue;
      // nearest point of this voxel box to the centre
      const bx = Math.max(this.origin[0] + x * cc, Math.min(c[0], this.origin[0] + (x + 1) * cc));
      const by = Math.max(this.origin[1] + y * cc, Math.min(c[1], this.origin[1] + (y + 1) * cc));
      const bz = Math.max(this.origin[2] + z * cc, Math.min(c[2], this.origin[2] + (z + 1) * cc));
      let dx = c[0] - bx, dy = c[1] - by, dz = c[2] - bz, dd = Math.hypot(dx, dy, dz);
      if (dd >= r) continue;
      if (dd < 1e-9) { dx = c[0] - (this.origin[0] + (x + 0.5) * cc); dy = c[1] - (this.origin[1] + (y + 0.5) * cc); dz = c[2] - (this.origin[2] + (z + 0.5) * cc); dd = Math.hypot(dx, dy, dz) || 1e-9; }
      const pen = r - Math.min(dd, r); hit = true;
      nx += dx / dd * pen; ny += dy / dd * pen; nz += dz / dd * pen; depth = Math.max(depth, pen);
    }
    if (!hit) return { hit: false, push: [0, 0, 0], normal: [0, 0, 0] };
    const L = Math.hypot(nx, ny, nz) || 1, normal = [nx / L, ny / L, nz / L];
    return { hit: true, push: normal.map(v => v * depth), normal };
  }
  /** Ground below a point (along -up): { point, normal } or null. */
  ground(p, maxDist = Infinity) { return this.raycast(p, this.up.map(v => -v), maxDist); }
  /** Visible voxel faces (for "show collision"), as triangle positions. Caps at maxFaces. */
  faces(maxFaces = 400000) {
    const { nx, ny, nz, cell: c, origin: o, solid } = this, out = [];
    let f = 0;
    for (let z = 0; z < nz && f < maxFaces; z++) for (let y = 0; y < ny && f < maxFaces; y++) for (let x = 0; x < nx; x++) {
      if (!solid[x + nx * (y + ny * z)]) continue;
      for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
        const q = [x, y, z]; q[a] += s; const k = this._k(q[0], q[1], q[2]);
        if (k < 0 || solid[k]) continue;   // the grid's own edge is never seen from inside
        // a face on side s of axis a
        const b = [(x) * c + o[0], (y) * c + o[1], (z) * c + o[2]], u = (a + 1) % 3, v = (a + 2) % 3;
        const base = b.slice(); if (s > 0) base[a] += c;
        const p = (du, dv) => { const r = base.slice(); r[u] += du * c; r[v] += dv * c; return r; };
        const A = p(0, 0), B = p(1, 0), C = p(1, 1), D = p(0, 1);
        if (s > 0) out.push(...A, ...B, ...C, ...A, ...C, ...D); else out.push(...A, ...C, ...B, ...A, ...D, ...C);
        f++;
      }
    }
    return Float32Array.from(out);
  }
}
