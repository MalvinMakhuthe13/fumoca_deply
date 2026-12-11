/**
 * Cinematic relighting for Gaussian splats — CPU, no AI, no GPU.
 *
 * What it does better than plain "colour × n·L" relighting:
 *
 *  1. Clean normals. Each splat's flattest axis is noisy, so normals are
 *     smoothed with a sign-free structure tensor over a voxel grid, then made
 *     to face open air (density test) — walls inside a room face the room,
 *     the outside of an object faces out. No speckle on flat surfaces.
 *  2. The scan's own light is taken out. The light baked into the capture is
 *     fitted from the colours themselves (2nd-order spherical harmonics of
 *     brightness against the normals) and divided out, so a new light does
 *     not fight the old one.
 *  3. Light is added in linear HDR and rolled off with a filmic shoulder, so
 *     strong lamps glow instead of clipping and dark moods stay readable.
 *  4. Sky / ground ambient, wrap (soft) lighting, view-dependent gloss and a
 *     Fresnel rim that follow the viewer.
 *  5. Lamps are point, spot or area lights; each casts real shadows from the
 *     splats (an omnidirectional depth map) and lights up its own fitting.
 *  6. One bounce of coloured light (a red car tints the floor), from a voxel
 *     radiance grid.
 *
 * Everything is in the splat mesh's local space, y up. Pure functions on typed
 * arrays: no three.js, safe in a worker or in node tests.
 */

// ─── colour ──────────────────────────────────────────────────────────────────
export const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
export const linearToSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
// fast encode: a 4096-entry table over 0..1
const ENC = new Float32Array(4097);
for (let i = 0; i <= 4096; i++) ENC[i] = linearToSrgb(i / 4096);
const encode = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : ENC[(x * 4096 + 0.5) | 0]);

/**
 * Filmic highlight roll-off: identity up to the knee, then a smooth shoulder
 * that approaches 1 — applied to the brightest channel so hue is kept.
 * The scan at its own light (≈ 0…1) passes through almost unchanged.
 */
export function rolloff(rgb, knee = 0.72) {
  const m = Math.max(rgb[0], rgb[1], rgb[2]);
  if (m <= knee) return rgb;
  const t = (m - knee) / (1 - knee), y = knee + (1 - knee) * (1 - Math.exp(-t));
  const k = y / m;
  // very bright light also desaturates towards white, like film
  const w = Math.min(1, Math.max(0, (m - 1.2) / 6));
  for (let c = 0; c < 3; c++) rgb[c] = rgb[c] * k * (1 - w) + y * w;
  return rgb;
}

export const hexToLinear = (h) => [1, 3, 5].map(i => srgbToLinear(parseInt(h.slice(i, i + 2), 16) / 255));

/** Scan colours (sRGB 0..1) → linear. */
export function linearize(colors, out = null) {
  out = out && out.length === colors.length ? out : new Float32Array(colors.length);
  const T = new Float32Array(1025);
  for (let i = 0; i <= 1024; i++) T[i] = srgbToLinear(i / 1024);
  for (let i = 0; i < colors.length; i++) {
    const c = colors[i];
    out[i] = c <= 0 ? 0 : c >= 1 ? srgbToLinear(Math.min(c, 4)) : T[(c * 1024 + 0.5) | 0];
  }
  return out;
}

// ─── voxel grid ──────────────────────────────────────────────────────────────
/**
 * A coarse grid over the solid splats (robust 1–99 % bounds). `res` cells
 * along the longest axis.
 */
export function makeGrid(positions, count, opacity, res = 128) {
  const step = Math.max(1, Math.floor(count / 60000)), xs = [[], [], []];
  for (let i = 0; i < count; i += step) if (!opacity || opacity[i] >= 0.2) for (let k = 0; k < 3; k++) xs[k].push(positions[i * 3 + k]);
  if (xs[0].length < 8) return null;
  const lo = [], hi = [];
  for (let k = 0; k < 3; k++) { const a = Float32Array.from(xs[k]).sort(); lo[k] = a[Math.floor(a.length * 0.01)]; hi[k] = a[Math.floor((a.length - 1) * 0.99)]; }
  const ext = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  const cell = ext / res, pad = 6;
  const o = lo.map(v => v - cell * pad);
  const dims = [0, 1, 2].map(k => Math.min(res + 2 * pad + 2, Math.ceil((hi[k] - lo[k]) / cell) + 2 * pad + 1));
  const nx = dims[0], nxy = dims[0] * dims[1], size = nxy * dims[2];
  const cellOf = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const x = Math.floor((positions[i * 3] - o[0]) / cell), y = Math.floor((positions[i * 3 + 1] - o[1]) / cell), z = Math.floor((positions[i * 3 + 2] - o[2]) / cell);
    cellOf[i] = (x < 0 || y < 0 || z < 0 || x >= dims[0] || y >= dims[1] || z >= dims[2]) ? -1 : x + nx * y + nxy * z;
  }
  const at = (x, y, z) => {
    const ix = Math.floor((x - o[0]) / cell), iy = Math.floor((y - o[1]) / cell), iz = Math.floor((z - o[2]) / cell);
    return (ix < 0 || iy < 0 || iz < 0 || ix >= dims[0] || iy >= dims[1] || iz >= dims[2]) ? -1 : ix + nx * iy + nxy * iz;
  };
  return { cell, o, dims, size, nx, nxy, cellOf, at, centre: lo.map((v, k) => (v + hi[k]) / 2), ext, lo, hi };
}

/** Separable box blur of a scalar or k-channel grid, radius r (in place-safe). */
export function blurGrid(g, src, r, channels = 1) {
  if (r <= 0) return src;
  const [nx, ny, nz] = g.dims, len = [nx, ny, nz], st = [1, nx, nx * ny];
  // never write into src: callers reuse it (a density grid is blurred several ways)
  let a = src, b = new Float32Array(src.length), spare = null;
  for (let ax = 0; ax < 3; ax++) {
    const L = len[ax], s = st[ax];
    // iterate over every line along this axis
    const o1 = ax === 0 ? [ny, nz] : ax === 1 ? [nx, nz] : [nx, ny];
    const st1 = ax === 0 ? [nx, nx * ny] : ax === 1 ? [1, nx * ny] : [1, nx];
    const sum = new Float64Array(channels), C = channels;
    for (let u = 0; u < o1[0]; u++) for (let v = 0; v < o1[1]; v++) {
      const base = u * st1[0] + v * st1[1];
      sum.fill(0);
      for (let d = 0; d <= Math.min(r, L - 1); d++) { const o = (base + d * s) * C; for (let c = 0; c < C; c++) sum[c] += a[o + c]; }
      for (let i = 0; i < L; i++) {
        const o = (base + i * s) * C;
        for (let c = 0; c < C; c++) b[o + c] = sum[c];
        const add = i + r + 1, sub = i - r;
        if (add < L) { const oa = (base + add * s) * C; for (let c = 0; c < C; c++) sum[c] += a[oa + c]; }
        if (sub >= 0) { const os = (base + sub * s) * C; for (let c = 0; c < C; c++) sum[c] -= a[os + c]; }
      }
    }
    const done = b;
    b = a === src ? (spare ||= new Float32Array(src.length)) : a;
    a = done;
  }
  return a;
}

/** Solid-splat density per cell (opacity-weighted). */
export function densityGrid(g, count, opacity) {
  const d = new Float32Array(g.size);
  for (let i = 0; i < count; i++) { const c = g.cellOf[i]; if (c >= 0) d[c] += opacity ? Math.max(0, opacity[i]) : 1; }
  return d;
}

// ─── normals ─────────────────────────────────────────────────────────────────
/** Raw normal per splat: the shortest axis of its ellipsoid (unsigned). */
export function rawNormals(rest) {
  const n = rest.count, N = new Float32Array(n * 3), R = rest.rotations, S = rest.scales;
  for (let i = 0; i < n; i++) {
    const w = R[i * 4], x = R[i * 4 + 1], y = R[i * 4 + 2], z = R[i * 4 + 3];
    const sx = S[i * 3], sy = S[i * 3 + 1], sz = S[i * 3 + 2];
    let nx, ny, nz;
    if (sx <= sy && sx <= sz) { nx = 1 - 2 * (y * y + z * z); ny = 2 * (x * y + z * w); nz = 2 * (x * z - y * w); }
    else if (sy <= sz) { nx = 2 * (x * y - z * w); ny = 1 - 2 * (x * x + z * z); nz = 2 * (y * z + x * w); }
    else { nx = 2 * (x * z + y * w); ny = 2 * (y * z - x * w); nz = 1 - 2 * (x * x + y * y); }
    const l = Math.hypot(nx, ny, nz) || 1;
    N[i * 3] = nx / l; N[i * 3 + 1] = ny / l; N[i * 3 + 2] = nz / l;
  }
  return N;
}

/**
 * How flat each splat is: 1 for a thin disc (its normal is reliable), 0 for a
 * ball (no idea which way it faces).
 */
function flatness(S, i) {
  const a = S[i * 3], b = S[i * 3 + 1], c = S[i * 3 + 2];
  const mn = Math.min(a, b, c), md = a + b + c - mn - Math.max(a, b, c);
  return md > 0 ? Math.max(0, Math.min(1, 1 - mn / md)) : 0;
}

/**
 * Smoothed, outward-facing normals.
 *   • axis: principal direction of a blurred structure tensor Σ w·n nᵀ around
 *     each splat (sign-free, so flipped neighbours don't cancel), blended with
 *     the splat's own axis so fine detail survives;
 *   • sign: towards open air (density along +n vs −n). Where both sides are
 *     equally open (a lone wall, a thin sheet) the sign follows confident
 *     neighbours, then the scene kind (room → face inwards, object → outwards).
 */
export function smoothNormals(rest, grid, density, { smooth = 0.75, space = 'auto' } = {}) {
  const n = rest.count, raw = rawNormals(rest), out = new Float32Array(n * 3);
  if (!grid) { out.set(raw); return { normals: out, interior: false, hasFloor: false }; }
  const T = new Float32Array(grid.size * 6), op = rest.opacity, S = rest.scales;
  for (let i = 0; i < n; i++) {
    const c = grid.cellOf[i]; if (c < 0 || (op && op[i] < 0.12)) continue;
    const w = (op ? op[i] : 1) * (0.15 + 0.85 * flatness(S, i));
    const x = raw[i * 3], y = raw[i * 3 + 1], z = raw[i * 3 + 2], b = c * 6;
    T[b] += w * x * x; T[b + 1] += w * x * y; T[b + 2] += w * x * z; T[b + 3] += w * y * y; T[b + 4] += w * y * z; T[b + 5] += w * z * z;
  }
  const Tb = blurGrid(grid, T, 1, 6);
  const D = blurGrid(grid, density, 1);
  // Is this a room (camera was inside)? The middle of the scene is open air
  // with surfaces all around at a distance.
  // A room or a set: three or more sides of the box are walls / floor / ceiling.
  // (opts.space can say so: 'room' or 'object'.)
  const faces = wallFaces(rest, grid, raw);
  const interior = space === 'room' ? true : space === 'object' ? false : faces.length >= 3;
  // Objects: rays long enough to cross the whole object (a scan is a hollow
  // shell, the inside must read as closed). Rooms: short, so far walls don't count.
  const open = opennessField(grid, D, interior ? 0.15 : 0.5);
  const conf = new Float32Array(n);           // how sure we are of the sign
  const P = rest.positions, cen = grid.centre;
  for (let i = 0; i < n; i++) {
    let x = raw[i * 3], y = raw[i * 3 + 1], z = raw[i * 3 + 2];
    const c = grid.cellOf[i];
    if (c >= 0) {
      const b = c * 6, a0 = Tb[b], a1 = Tb[b + 1], a2 = Tb[b + 2], a4 = Tb[b + 3], a5 = Tb[b + 4], a8 = Tb[b + 5];
      // power iteration from the splat's own axis
      let vx = x, vy = y, vz = z;
      for (let it = 0; it < 4; it++) {
        const ux = a0 * vx + a1 * vy + a2 * vz, uy = a1 * vx + a4 * vy + a5 * vz, uz = a2 * vx + a5 * vy + a8 * vz;
        const l = Math.hypot(ux, uy, uz); if (!(l > 1e-12)) break;
        vx = ux / l; vy = uy / l; vz = uz / l;
      }
      if (vx * x + vy * y + vz * z < 0) { vx = -vx; vy = -vy; vz = -vz; }
      const f = flatness(S, i), m = smooth * (1 - 0.5 * f);   // flat, reliable splats keep more of their own axis
      x = x * (1 - m) + vx * m; y = y * (1 - m) + vy * m; z = z * (1 - m) + vz * m;
      const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
      // In a room or a set, a surface on a wall / floor / ceiling faces into the room,
      // even with furniture in front of it.
      const face = interior ? onFace(faces, P[i * 3], P[i * 3 + 1], P[i * 3 + 2], x, y, z) : null;
      if (face) {
        if (x * face.n[0] + y * face.n[1] + z * face.n[2] < 0) { x = -x; y = -y; z = -z; }
        conf[i] = 1;
      } else
      // sign: one side clearly open to the air, the other clearly closed in
      if (open) {
        let pf = 0, wf = 0, pb = 0, wb = 0;
        for (let d = 0; d < 26; d++) {
          const dot = DIRS[d * 3] * x + DIRS[d * 3 + 1] * y + DIRS[d * 3 + 2] * z;
          if (dot > 0.35) { pf += open[c * 26 + d] * dot; wf += dot; } else if (dot < -0.35) { pb += open[c * 26 + d] * -dot; wb += -dot; }
        }
        const of = wf ? pf / wf : 0.5, ob = wb ? pb / wb : 0.5;
        if (Math.max(of, ob) >= 0.8 && Math.min(of, ob) <= 0.2) {
          if (ob > of) { x = -x; y = -y; z = -z; }
          conf[i] = Math.abs(of - ob);
        }
      }
    }
    out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z;
  }
  // Unsure splats: face away from the local centre of mass (any convex patch:
  // the side of a car, a cap, a bottle), else follow confident neighbours that
  // clearly line up, else the scene's rule (floors up; in a room, face in).
  const [gx, gy, gz] = grid.dims, M = new Float32Array(grid.size * 3);
  for (let z = 0; z < gz; z++) for (let y = 0; y < gy; y++) for (let x = 0; x < gx; x++) {
    const c = x + gx * y + gx * gy * z, w = density[c]; if (!w) continue;
    M[c * 3] = w * x; M[c * 3 + 1] = w * y; M[c * 3 + 2] = w * z;
  }
  const RL = Math.max(3, Math.round(Math.max(gx, gy, gz) / 20));
  const Mb = blurGrid(grid, M, RL, 3), Db = blurGrid(grid, density, RL);
  const F = new Float32Array(grid.size * 3);
  for (let i = 0; i < n; i++) if (conf[i] > 0) { const c = grid.cellOf[i]; if (c >= 0) for (let k = 0; k < 3; k++) F[c * 3 + k] += out[i * 3 + k] * conf[i]; }
  const Fb = blurGrid(grid, F, 2, 3);
  for (let i = 0; i < n; i++) {
    if (conf[i] > 0) continue;
    let x = out[i * 3], y = out[i * 3 + 1], z = out[i * 3 + 2];
    const c = grid.cellOf[i];
    let flip = null;
    if (c >= 0 && Db[c] > 0 && Math.abs(y) <= 0.8) {     // floors and table tops: the rule below
      // local centre of mass, in cell units, relative to this splat
      const cx = (P[i * 3] - grid.o[0]) / grid.cell - 0.5, cy = (P[i * 3 + 1] - grid.o[1]) / grid.cell - 0.5, cz = (P[i * 3 + 2] - grid.o[2]) / grid.cell - 0.5;
      const dx = cx - Mb[c * 3] / Db[c], dy = cy - Mb[c * 3 + 1] / Db[c], dz = cz - Mb[c * 3 + 2] / Db[c];
      const along = x * dx + y * dy + z * dz;
      if (Math.abs(along) > 0.6) flip = along < 0;                  // clearly on one side of the mass
    }
    if (flip === null && c >= 0) {
      const fx = Fb[c * 3], fy = Fb[c * 3 + 1], fz = Fb[c * 3 + 2], fl = Math.hypot(fx, fy, fz), dot = x * fx + y * fy + z * fz;
      if (fl > 1e-6 && Math.abs(dot) > 0.7 * fl) flip = dot < 0;
    }
    if (flip === null) {
      const dx = P[i * 3] - cen[0], dy = P[i * 3 + 1] - cen[1], dz = P[i * 3 + 2] - cen[2];
      if (Math.abs(y) > 0.8) flip = interior ? (dy > 0 ? y > 0 : y < 0) : y < 0;     // floor up; in a room the ceiling faces down
      else { const away = x * dx + y * dy + z * dz; flip = interior ? away > 0 : away < 0; }
    }
    if (flip) { x = -x; y = -y; z = -z; }
    out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z;
  }
  // the scan has its own floor (its bottom side is covered in flat ground)
  const hasFloor = faces.some(f => f.axis === 1 && f.n[1] > 0);
  return { normals: out, interior, hasFloor };
}

const DIRS = (() => {
  const d = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
    if (!x && !y && !z) continue; const l = Math.hypot(x, y, z); d.push(x / l, y / l, z / l);
  }
  return Float32Array.from(d);
})();

/**
 * For every occupied cell: in each of 26 directions, does a short ray get out
 * to open air (1) or run into another surface (0)? Short rays (≈15 % of the
 * scene), so far walls of a room don't count as "closed".
 */
export function opennessField(g, D, reach = 0.15) {
  let peak = 0; for (let i = 0; i < D.length; i += 5) if (D[i] > peak) peak = D[i];
  if (!(peak > 0)) return null;
  const solid = peak * 0.06, [nx, ny, nz] = g.dims, nxy = nx * ny;
  const out = new Uint8Array(g.size * 26);
  const maxS = Math.max(6, Math.round(Math.max(nx, ny, nz) * reach));
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const c = x + nx * y + nxy * z; if (!(D[c] > solid * 0.5)) continue;
    for (let d = 0; d < 26; d++) {
      const dx = DIRS[d * 3], dy = DIRS[d * 3 + 1], dz = DIRS[d * 3 + 2];
      let free = 1;
      for (let s = 2.5; s <= maxS; s += 1) {
        const X = Math.round(x + dx * s), Y = Math.round(y + dy * s), Z = Math.round(z + dz * s);
        if (X < 0 || Y < 0 || Z < 0 || X >= nx || Y >= ny || Z >= nz) break;
        if (D[X + nx * Y + nxy * Z] > solid) { free = 0; break; }
      }
      out[c * 26 + d] = free;
    }
  }
  return out;
}

/**
 * Sides of the scene's box that are covered in surface — the floor, the walls
 * and the ceiling of a room or a set. An object on a floor has one (the floor);
 * a room or a corner set has two or more. Each with its inward normal.
 */
export function wallFaces(rest, g, raw = null) {
  const { lo, hi } = g, n = rest.count, P = rest.positions, op = rest.opacity;
  const span = [0, 1, 2].map(k => Math.max(1e-6, hi[k] - lo[k])), band = 0.05, G = 24;
  const counts = new Float32Array(6), aligned = new Float32Array(6), cover = Array.from({ length: 6 }, () => new Uint8Array(G * G));
  let total = 0;
  const step = Math.max(1, Math.floor(n / 80000));
  for (let i = 0; i < n; i += step) {
    if (op && op[i] < 0.3) continue;
    total++;
    for (let k = 0; k < 3; k++) {
      const t = (P[i * 3 + k] - lo[k]) / span[k];
      const f = t < band ? k * 2 : t > 1 - band ? k * 2 + 1 : -1;
      if (f < 0) continue;
      counts[f]++;
      if (raw && Math.abs(raw[i * 3 + k]) > 0.7) aligned[f]++;
      const [a, b] = [0, 1, 2].filter(j => j !== k);
      const u = Math.min(G - 1, Math.max(0, Math.floor((P[i * 3 + a] - lo[a]) / span[a] * G))), v = Math.min(G - 1, Math.max(0, Math.floor((P[i * 3 + b] - lo[b]) / span[b] * G)));
      cover[f][v * G + u] = 1;
    }
  }
  const out = [];
  for (let f = 0; f < 6; f++) {
    const k = f >> 1, top = f & 1;
    if (!(counts[f] / (total || 1) > 0.05)) continue;
    // a real wall is flat against the side and covers most of it — not just
    // the widest part of an object touching the box
    const covered = cover[f].reduce((s, v) => s + v, 0) / (G * G);
    if (covered < 0.5 || (raw && aligned[f] / counts[f] < 0.6)) continue;
    const nn = [0, 0, 0]; nn[k] = top ? -1 : 1;
    out.push({ axis: k, at: top ? hi[k] : lo[k], n: nn, band: Math.max(g.cell * 2.5, span[k] * 0.015), covered });
  }
  return out;
}
const onFace = (faces, x, y, z, nx, ny, nz) => {
  const p = [x, y, z], nn = [nx, ny, nz];
  for (const f of faces) if (Math.abs(p[f.axis] - f.at) < f.band && Math.abs(nn[f.axis]) > 0.6) return f;
  return null;
};

/** The middle of the scene is open, with surfaces around it at a distance: a room. */
export function isInterior(g, D) {
  const [nx, ny, nz] = g.dims, cx = Math.floor(nx / 2), cy = Math.floor(ny / 2), cz = Math.floor(nz / 2);
  const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) ? -1 : x + nx * y + nx * ny * z;
  let peak = 0; for (let i = 0; i < D.length; i += 7) if (D[i] > peak) peak = D[i];
  const solid = peak * 0.08;
  const c0 = at(cx, cy, cz); if (c0 >= 0 && D[c0] > solid) return false;
  let far = 0, total = 0;
  const maxR = Math.max(nx, ny, nz);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
    if (!dx && !dy && !dz) continue;
    total++;
    const l = Math.hypot(dx, dy, dz);
    for (let s = 1; s < maxR; s++) {
      const j = at(Math.round(cx + dx / l * s), Math.round(cy + dy / l * s), Math.round(cz + dz / l * s));
      if (j < 0) break;
      if (D[j] > solid) { if (s > maxR * 0.12) far++; break; }
    }
  }
  return far / total > 0.6;
}

/**
 * How enclosed each splat is (0 open … 1 deep in a fold): density just
 * outside the surface, at two distances.
 */
export function occlusion(rest, grid, density, normals) {
  const n = rest.count, out = new Float32Array(n);
  if (!grid) return out;
  const near = blurGrid(grid, density, 1), wide = blurGrid(grid, density, 3);
  const P = rest.positions, raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
    const a = grid.at(P[i * 3] + nx * grid.cell * 1.6, P[i * 3 + 1] + ny * grid.cell * 1.6, P[i * 3 + 2] + nz * grid.cell * 1.6);
    const b = grid.at(P[i * 3] + nx * grid.cell * 4.5, P[i * 3 + 1] + ny * grid.cell * 4.5, P[i * 3 + 2] + nz * grid.cell * 4.5);
    raw[i] = (a >= 0 ? near[a] / 27 : 0) + 0.5 * (b >= 0 ? wide[b] / 343 : 0);
  }
  const sample = []; for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 40000))) sample.push(raw[i]);
  sample.sort((a, b) => a - b);
  const base = sample[Math.floor(sample.length * 0.4)] || 0, top = sample[Math.floor(sample.length * 0.985)] || 1;
  const span = Math.max(1e-9, top - base);
  for (let i = 0; i < n; i++) { const v = Math.max(0, Math.min(1, (raw[i] - base) / span)); out[i] = v * v * (3 - 2 * v); }
  return out;
}

// ─── the scan's own light ────────────────────────────────────────────────────
const SH = (x, y, z, o) => {
  o[0] = 0.282095; o[1] = 0.488603 * y; o[2] = 0.488603 * z; o[3] = 0.488603 * x;
  o[4] = 1.092548 * x * y; o[5] = 1.092548 * y * z; o[6] = 0.315392 * (3 * z * z - 1); o[7] = 1.092548 * x * z; o[8] = 0.546274 * (x * x - y * y);
  return o;
};
export const shEval = (c, x, y, z) => { const b = SH(x, y, z, new Float32Array(9)); let s = 0; for (let k = 0; k < 9; k++) s += c[k] * b[k]; return s; };

/**
 * Fit the brightness of the scan against its normals: the light that was
 * baked in when it was captured. Robust (IRLS) so dark paint or a bright
 * logo don't count as light. Returns 9 SH coefficients.
 */
export function fitCaptureLight(lin, normals, opacity, count, occ = null) {
  const step = Math.max(1, Math.floor(count / 80000));
  const idx = []; for (let i = 0; i < count; i += step) if (!opacity || opacity[i] >= 0.3) idx.push(i);
  if (idx.length < 50) return null;
  const b = new Float32Array(9);
  let c = new Float64Array(9); c[0] = 1;
  const Y = idx.map(i => Math.log(1e-3 + 0.2126 * lin[i * 3] + 0.7152 * lin[i * 3 + 1] + 0.0722 * lin[i * 3 + 2]));
  // work in log brightness: albedo becomes an additive offset, light a smooth field
  let w = new Float64Array(idx.length).fill(1);
  for (let iter = 0; iter < 4; iter++) {
    const A = new Float64Array(81), r = new Float64Array(9);
    idx.forEach((i, j) => {
      SH(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2], b);
      const ww = w[j] * (occ ? 1 - 0.7 * occ[i] : 1);
      for (let p = 0; p < 9; p++) { r[p] += ww * b[p] * Y[j]; for (let q = 0; q < 9; q++) A[p * 9 + q] += ww * b[p] * b[q]; }
    });
    for (let p = 1; p < 9; p++) A[p * 9 + p] += 2e-4 * idx.length;   // ridge (not on the average): keep the fit smooth
    c = solve9(A, r) || c;
    // residuals → Huber weights
    const res = idx.map((i, j) => { SH(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2], b); let s = 0; for (let k = 0; k < 9; k++) s += c[k] * b[k]; return Y[j] - s; });
    const abs = res.map(Math.abs).sort((x, y) => x - y), mad = abs[Math.floor(abs.length / 2)] * 1.4826 + 1e-6;
    w = Float64Array.from(res, v => { const a = Math.abs(v) / (1.5 * mad); return a <= 1 ? 1 : 1 / a; });
  }
  return Float32Array.from(c);
}

function solve9(A, b) {
  const n = 9, M = Array.from({ length: n }, (_, i) => [...A.slice(i * n, i * n + n), b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col; for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = 0; r < n; r++) if (r !== col) { const f = M[r][col] / M[col][col]; for (let k = col; k <= n; k++) M[r][k] -= f * M[col][k]; }
  }
  return Float64Array.from(M, (row, i) => row[n] / row[i]);
}

/**
 * Albedo: the scan's colour with its captured light divided out.
 *   amount 0 → scan colours as they are, 1 → fully de-lit.
 * The fitted light is normalised to average 1, and the correction is
 * clamped so a bad fit can never wreck a scan.
 */
export function delight(lin, normals, count, sh, amount, { lift = null, out = null } = {}) {
  out = out && out.length === lin.length ? out : new Float32Array(lin.length);
  if (!sh || amount <= 0) { out.set(lin); if (lift && amount > 0) applyLift(out, lift, amount, count); return out; }
  const b = new Float32Array(9), logs = new Float32Array(count);
  let mean = 0, m = 0;
  for (let i = 0; i < count; i++) {
    SH(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2], b);
    let s = 0; for (let k = 0; k < 9; k++) s += sh[k] * b[k];
    logs[i] = s; if (i % 7 === 0) { mean += s; m++; }
  }
  mean /= m || 1;
  for (let i = 0; i < count; i++) {
    // divide out exp(shading − mean), limited to ×0.36 … ×2.8
    const k = Math.min(2.8, Math.max(0.36, Math.exp(-(logs[i] - mean) * amount)));
    out[i * 3] = lin[i * 3] * k; out[i * 3 + 1] = lin[i * 3 + 1] * k; out[i * 3 + 2] = lin[i * 3 + 2] * k;
  }
  if (lift) applyLift(out, lift, amount, count);
  return out;
}
function applyLift(out, lift, amount, count) {
  for (let i = 0; i < count; i++) {
    const k = 1 + (lift[i] - 1) * amount; if (k === 1) continue;
    const kl = Math.pow(k, 2.2);   // lift was measured in display values
    out[i * 3] *= kl; out[i * 3 + 1] *= kl; out[i * 3 + 2] *= kl;
  }
}

// ─── lamp shadows ────────────────────────────────────────────────────────────
/**
 * Which splats a lamp reaches: an omnidirectional depth map seen from the
 * lamp, built from the solid splats, then a soft (PCF) lookup. 0 shadow … 1 lit.
 */
export function lampShadow(positions, count, opacity, lampPos, { size = 160, softness = 0.5, reach = Infinity, clearance = 0, out = null } = {}) {
  const vis = out && out.length >= count ? out : new Float32Array(count);
  const S = size, depth = new Float32Array(S * S).fill(Infinity);
  const tex = new Int32Array(count), dist = new Float32Array(count);
  const [lx, ly, lz] = lampPos;
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3] - lx, y = positions[i * 3 + 1] - ly, z = positions[i * 3 + 2] - lz;
    const d = Math.hypot(x, y, z); dist[i] = d;
    if (d > reach || d < 1e-6) { tex[i] = -1; continue; }
    const al = Math.abs(x) + Math.abs(y) + Math.abs(z);
    let u = x / al, v = z / al;
    if (y < 0) { const ou = u; u = (1 - Math.abs(v)) * (ou >= 0 ? 1 : -1); v = (1 - Math.abs(ou)) * (v >= 0 ? 1 : -1); }
    const t = Math.min(S - 1, ((v * 0.5 + 0.5) * S) | 0) * S + Math.min(S - 1, ((u * 0.5 + 0.5) * S) | 0);
    tex[i] = t;
    // the fitting around the bulb (glass, shade, cage) doesn't block its own light
    if ((!opacity || opacity[i] >= 0.3) && d > clearance && d < depth[t]) depth[t] = d;
  }
  // close pin-holes: a texel takes the nearest of its 4-neighbours if much nearer
  const closed = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let m = depth[y * S + x];
    if (x > 0) m = Math.min(m, depth[y * S + x - 1] * 1.02); if (x < S - 1) m = Math.min(m, depth[y * S + x + 1] * 1.02);
    if (y > 0) m = Math.min(m, depth[(y - 1) * S + x] * 1.02); if (y < S - 1) m = Math.min(m, depth[(y + 1) * S + x] * 1.02);
    closed[y * S + x] = m;
  }
  const r = Math.max(1, Math.round(1 + softness * 2)), taps = (2 * r + 1) ** 2;
  const texel = 4 / S;   // angular size of a texel (radians, roughly)
  for (let i = 0; i < count; i++) {
    const t = tex[i]; if (t < 0) { vis[i] = 1; continue; }
    const cx = t % S, cy = (t - cx) / S, d = dist[i];
    const bias = d * texel * 2.5 + 1e-4;
    let hit = 0;
    for (let dy = -r; dy <= r; dy++) {
      const yy = cy + dy; if (yy < 0 || yy >= S) continue;
      for (let dx = -r; dx <= r; dx++) {
        const xx = cx + dx; if (xx < 0 || xx >= S) continue;
        if (closed[yy * S + xx] < d - bias * (1 + 0.6 * Math.hypot(dx, dy))) hit++;
      }
    }
    vis[i] = 1 - hit / taps;
  }
  return vis;
}

// ─── shading ─────────────────────────────────────────────────────────────────
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a || 1e-6)); return t * t * (3 - 2 * t); };

/**
 * Lamp energy at distance d: inverse square, windowed to 0 at the reach.
 * Normalised so the old "radius" keeps meaning "how far it fills".
 */
export function lampFalloff(d, reach) {
  const x = d / reach; if (x >= 1) return 0;
  const win = (1 - x * x * x * x) ** 2;
  const r0 = reach * 0.18;
  return win * (r0 * r0) / (d * d + r0 * r0 * 0.25);
}

/** Lamps ready for the inner loops (linear colours, spot cones). */
export function prepareLamps(lamps, scale = 1) {
  return (lamps || []).filter(l => l.on !== false && (l.intensity ?? 1) > 0).map(l => {
    const dir = Array.isArray(l.direction) && l.direction.length === 3 ? l.direction : [0, -1, 0];
    const dl = Math.hypot(...dir) || 1;
    const half = ((l.angle ?? 45) * Math.PI / 180) / 2, soft = clamp01(l.softEdge ?? 0.35);
    return {
      id: l.id, type: l.type || 'point', p: l.position, c: hexToLinear(l.color || '#ffd9a0'),
      e: (l.intensity ?? 1.2) * (l.fade ?? 1) * scale, reach: Math.max(1e-4, (l.radius ?? 1) * 3),
      d: dir.map(v => v / dl), cosOuter: Math.cos(half), cosInner: Math.cos(half * (1 - soft)),
      size: Math.max(0, l.size ?? (l.radius ?? 1) * 0.3), glow: clamp01(l.glow ?? 0.6), radius: l.radius ?? 1,
      shadows: l.shadows !== false,
    };
  });
}

/**
 * Direct diffuse light (linear RGB, before albedo) for every splat.
 * ctx: { count, positions, normals, occ, vis1, vis2, lampVis:{id→Float32Array}, opacity }
 * s: normalised lighting settings.
 */
export function directDiffuse(ctx, s, out) {
  const n = ctx.count, P = ctx.positions, N = ctx.normals;
  out = out && out.length === n * 3 ? out : new Float32Array(n * 3);
  const L1 = dirOf(s.azimuth, s.elevation), c1 = hexToLinear(s.color).map(v => v * s.intensity);
  const on2 = s.light2 && s.intensity2 > 0;
  const L2 = dirOf(s.azimuth2, Math.max(-89, s.elevation2)), c2 = hexToLinear(s.color2).map(v => v * (on2 ? s.intensity2 : 0));
  const sky = hexToLinear(s.ambientColor).map(v => v * s.ambient);
  const ground = (s.groundColor ? hexToLinear(s.groundColor) : hexToLinear(s.ambientColor).map(v => v * 0.45)).map(v => v * s.ambient);
  const wrap = clamp01(s.softness ?? 0.25) * 0.5;
  const ss = s.selfShadowStrength ?? 0.85, aoK = s.ao ?? 0;
  const lamps = prepareLamps(s.lamps);
  const { occ, vis1, vis2, lampVis } = ctx;
  for (let i = 0; i < n; i++) {
    const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
    const o = occ && aoK ? occ[i] * aoK : 0;
    const amb = 1 - 0.75 * o, dirK = 1 - 0.2 * o;
    // sky / ground
    const h = 0.5 + 0.5 * ny;
    let r = (ground[0] + (sky[0] - ground[0]) * h) * amb, g = (ground[1] + (sky[1] - ground[1]) * h) * amb, b = (ground[2] + (sky[2] - ground[2]) * h) * amb;
    // key + second light, wrapped so the terminator is soft like a real surface
    const d1 = Math.max(0, (nx * L1[0] + ny * L1[1] + nz * L1[2] + wrap) / (1 + wrap)) * (vis1 ? 1 - ss * (1 - vis1[i]) : 1) * dirK;
    r += d1 * c1[0]; g += d1 * c1[1]; b += d1 * c1[2];
    if (on2) {
      const d2 = Math.max(0, (nx * L2[0] + ny * L2[1] + nz * L2[2] + wrap) / (1 + wrap)) * (vis2 ? 1 - ss * (1 - vis2[i]) : 1) * dirK;
      r += d2 * c2[0]; g += d2 * c2[1]; b += d2 * c2[2];
    }
    if (lamps.length) {
      const px = P[i * 3], py = P[i * 3 + 1], pz = P[i * 3 + 2];
      for (const l of lamps) {
        let dx = l.p[0] - px, dy = l.p[1] - py, dz = l.p[2] - pz;
        let d = Math.hypot(dx, dy, dz) || 1e-6;
        if (d >= l.reach) continue;
        let k = lampFalloff(d, l.reach) * l.e;
        dx /= d; dy /= d; dz /= d;
        if (l.type === 'spot') {
          const cs = -(dx * l.d[0] + dy * l.d[1] + dz * l.d[2]);
          k *= smoothstep(l.cosOuter, l.cosInner, cs);
          if (k <= 0) continue;
        } else if (l.type === 'area') {
          // a panel facing its direction: cosine at the emitter, very soft wrap
          k *= Math.max(0, -(dx * l.d[0] + dy * l.d[1] + dz * l.d[2])) * 1.6;
          if (k <= 0) continue;
        }
        const lw = l.type === 'area' ? 0.45 : wrap;
        const ndl = Math.max(0, (nx * dx + ny * dy + nz * dz + lw) / (1 + lw));
        const v = lampVis?.[l.id] ? (0.08 + 0.92 * lampVis[l.id][i]) : 1;
        k *= ndl * v * (1 - 0.3 * o);
        r += k * l.c[0]; g += k * l.c[1]; b += k * l.c[2];
      }
    }
    out[i * 3] = r; out[i * 3 + 1] = g; out[i * 3 + 2] = b;
  }
  return out;
}

export const dirOf = (azDeg, elDeg) => {
  const az = azDeg * Math.PI / 180, el = elDeg * Math.PI / 180;
  return [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
};

/**
 * One bounce: every lit splat sends albedo × light out into the voxel grid;
 * each splat gathers what arrives just outside its surface. Returns linear
 * RGB irradiance per splat.
 */
export function bounceLight(ctx, grid, albedo, diffuse, out = null) {
  const n = ctx.count, N = ctx.normals, P = ctx.positions, op = ctx.opacity;
  out = out && out.length === n * 3 ? out : new Float32Array(n * 3);
  if (!grid) { out.fill(0); return out; }
  // light leaving each cell, in six directions (an "ambient cube"): a surface
  // sends its light the way it faces, so a floor never lights itself
  const CH = 24;                                   // 6 bins × (r, g, b, weight)
  const R = new Float32Array(grid.size * CH);
  for (let i = 0; i < n; i++) {
    const c = grid.cellOf[i]; if (c < 0 || (op && op[i] < 0.2)) continue;
    const w = op ? op[i] : 1, nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
    const lr = albedo[i * 3] * diffuse[i * 3] * w, lg = albedo[i * 3 + 1] * diffuse[i * 3 + 1] * w, lb = albedo[i * 3 + 2] * diffuse[i * 3 + 2] * w;
    let b = c * CH + (nx > 0 ? 0 : 4), f = nx * nx;
    R[b] += lr * f; R[b + 1] += lg * f; R[b + 2] += lb * f; R[b + 3] += w * f;
    b = c * CH + (ny > 0 ? 8 : 12); f = ny * ny;
    R[b] += lr * f; R[b + 1] += lg * f; R[b + 2] += lb * f; R[b + 3] += w * f;
    b = c * CH + (nz > 0 ? 16 : 20); f = nz * nz;
    R[b] += lr * f; R[b + 1] += lg * f; R[b + 2] += lb * f; R[b + 3] += w * f;
  }
  const Rn = blurGrid(grid, R, 1, CH), Rw = blurGrid(grid, R, 3, CH);
  // "surrounded by surface": what a cell deep in a corner sees
  const ref = (A) => { const v = []; for (let i = 0; i < A.length; i += CH * 3) { let t = 0; for (let b = 0; b < 6; b++) t += A[i + b * 4 + 3]; if (t > 0) v.push(t); } v.sort((a, b) => a - b); return v.length ? v[Math.floor(v.length * 0.9)] : 1; };
  const refN = ref(Rn) * 1.2, refW = ref(Rw) * 1.2;
  const off = grid.cell * 0.9;
  for (let i = 0; i < n; i++) {
    const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
    const j = grid.at(P[i * 3] + nx * off, P[i * 3 + 1] + ny * off, P[i * 3 + 2] + nz * off);
    if (j < 0) { out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = 0; continue; }
    // facing each other: full; at right angles: half; facing the same way (same surface): none
    const fk0 = 0.5 - 0.5 * nx, fk1 = 0.5 + 0.5 * nx, fk2 = 0.5 - 0.5 * ny, fk3 = 0.5 + 0.5 * ny, fk4 = 0.5 - 0.5 * nz, fk5 = 0.5 + 0.5 * nz;
    let r = 0, g = 0, b = 0;
    for (let pass = 0; pass < 2; pass++) {
      const A = pass ? Rw : Rn, refA = pass ? refW : refN, mix = pass ? 0.4 : 0.6;
      let sr = 0, sg = 0, sb = 0, sw = 0;
      for (let k = 0; k < 6; k++) {
        const o = j * CH + k * 4, wt = A[o + 3]; if (!(wt > 0)) continue;
        const f = k === 0 ? fk0 : k === 1 ? fk1 : k === 2 ? fk2 : k === 3 ? fk3 : k === 4 ? fk4 : fk5;
        if (f <= 0.02) continue;
        sr += A[o] * f; sg += A[o + 1] * f; sb += A[o + 2] * f; sw += wt * f;
      }
      if (!(sw > 0)) continue;
      const fill = Math.min(1, sw / refA);         // how much of the view other surfaces fill
      r += mix * sr / sw * fill; g += mix * sg / sw * fill; b += mix * sb / sw * fill;
    }
    out[i * 3] = r; out[i * 3 + 1] = g; out[i * 3 + 2] = b;
  }
  return out;
}

/**
 * Lamp fittings glow: splats right at a lamp shine with its colour (the bulb,
 * the shade, a lit screen). Linear RGB, added on top.
 */
export function lampGlow(ctx, lamps, out) {
  const n = ctx.count, P = ctx.positions;
  out = out && out.length === n * 3 ? out : new Float32Array(n * 3);
  out.fill(0);
  for (const l of lamps) {
    if (!(l.glow > 0)) continue;
    const R = Math.max(1e-5, l.radius * (0.04 + 0.12 * l.glow)), R2 = R * R * 9;
    for (let i = 0; i < n; i++) {
      const dx = P[i * 3] - l.p[0], dy = P[i * 3 + 1] - l.p[1], dz = P[i * 3 + 2] - l.p[2], d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > R2) continue;
      const k = Math.exp(-d2 / (R * R)) * l.e * 0.75 * l.glow;
      out[i * 3] += k * l.c[0]; out[i * 3 + 1] += k * l.c[1]; out[i * 3 + 2] += k * l.c[2];
    }
  }
  return out;
}

/**
 * Final colour per splat (sRGB 0..1):
 *   albedo × (direct + bounce) + glossy highlight + rim + glow
 *   → exposure → filmic roll-off → grade → sRGB.
 * view: camera position in the mesh's local space (null: no view-dependent terms).
 */
export function finish(ctx, s, { albedo, diffuse, bounce = null, glow = null, view = null, baseColors, out, grade = null }) {
  const n = ctx.count, N = ctx.normals, P = ctx.positions, op = ctx.opacity;
  out = out && out.length === n * 3 ? out : new Float32Array(n * 3);
  const e = Math.pow(2, s.exposure || 0), bk = s.bounce ?? 0;
  const gloss = clamp01(s.gloss ?? 0), rim = clamp01(s.rim ?? 0);
  const viewTerms = !!view && (gloss > 0 || rim > 0);
  const shin = 6 + Math.pow(clamp01(1 - (s.roughness ?? 0.5)), 2) * 250, specNorm = (shin + 8) / (8 * Math.PI);
  const L1 = dirOf(s.azimuth, s.elevation), c1 = hexToLinear(s.color).map(v => v * s.intensity);
  const on2 = s.light2 && s.intensity2 > 0, L2 = dirOf(s.azimuth2, Math.max(-89, s.elevation2)), c2 = hexToLinear(s.color2).map(v => v * (on2 ? s.intensity2 : 0));
  const rimCol = on2 ? c2 : c1;
  const lamps = viewTerms ? prepareLamps(s.lamps) : [];
  const { vis1, vis2, lampVis, occ } = ctx, ss = s.selfShadowStrength ?? 0.85;
  const dirs = [{ L: L1, c: c1, vis: vis1 }, ...(on2 ? [{ L: L2, c: c2, vis: vis2 }] : [])];
  const nDir = dirs.length, nSpec = nDir + lamps.length;
  const rgb = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    let r = diffuse[i * 3], g = diffuse[i * 3 + 1], b = diffuse[i * 3 + 2];
    if (bounce && bk) { r += bounce[i * 3] * bk; g += bounce[i * 3 + 1] * bk; b += bounce[i * 3 + 2] * bk; }
    r *= albedo[i * 3]; g *= albedo[i * 3 + 1]; b *= albedo[i * 3 + 2];
    if (viewTerms) {
      const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
      let vx = view[0] - P[i * 3], vy = view[1] - P[i * 3 + 1], vz = view[2] - P[i * 3 + 2];
      const vl = Math.hypot(vx, vy, vz) || 1; vx /= vl; vy /= vl; vz /= vl;
      const ndv = Math.max(0, nx * vx + ny * vy + nz * vz);
      const fres = Math.pow(1 - ndv, 5), o = occ ? 1 - 0.8 * occ[i] * (s.ao ?? 0) : 1;
      if (gloss > 0) {
        const F = (0.02 + 0.98 * fres) * gloss * 3 * o;
        for (let li = 0; li < nSpec; li++) {
          let lx, ly, lz, cr, cg, cb, vis;
          if (li < nDir) {
            const D = dirs[li]; lx = D.L[0]; ly = D.L[1]; lz = D.L[2]; cr = D.c[0]; cg = D.c[1]; cb = D.c[2];
            vis = D.vis ? 1 - ss * (1 - D.vis[i]) : 1;
          } else {
            const l = lamps[li - nDir];
            lx = l.p[0] - P[i * 3]; ly = l.p[1] - P[i * 3 + 1]; lz = l.p[2] - P[i * 3 + 2];
            const d = Math.hypot(lx, ly, lz) || 1e-6; if (d >= l.reach) continue;
            let k = lampFalloff(d, l.reach) * l.e;
            lx /= d; ly /= d; lz /= d;
            if (l.type === 'spot') k *= smoothstep(l.cosOuter, l.cosInner, -(lx * l.d[0] + ly * l.d[1] + lz * l.d[2]));
            else if (l.type === 'area') k *= Math.max(0, -(lx * l.d[0] + ly * l.d[1] + lz * l.d[2])) * 0.8;   // a panel only shines forwards; broad, so its shine is softer
            if (k <= 0) continue;
            cr = l.c[0] * k; cg = l.c[1] * k; cb = l.c[2] * k;
            vis = lampVis?.[l.id] ? lampVis[l.id][i] : 1;
          }
          const ndl = nx * lx + ny * ly + nz * lz; if (ndl <= 0) continue;
          const hx = lx + vx, hy = ly + vy, hz = lz + vz, hl = Math.hypot(hx, hy, hz) || 1;
          const ndh = Math.max(0, (nx * hx + ny * hy + nz * hz) / hl);
          const k = F * specNorm * Math.pow(ndh, shin) * ndl * vis;
          r += k * cr; g += k * cg; b += k * cb;
        }
      }
      if (rim > 0) {
        // light wrapping around the edge, strongest where the light is behind
        const back = on2 ? 0.35 + 0.65 * clamp01(-(vx * L2[0] + vy * L2[1] + vz * L2[2])) : 0.6;
        // floors and table tops don't get a rim: it would wash them out at a low view
        const flat = 1 - smoothstep(0.55, 0.92, Math.abs(ny));
        const f4 = (1 - ndv) * (1 - ndv); const k = f4 * f4 * rim * 2.2 * back * o * flat;
        // a sheen of the surface's own colour, a little white on top: dark wood stays dark
        r += k * rimCol[0] * (albedo[i * 3] * 0.85 + 0.05); g += k * rimCol[1] * (albedo[i * 3 + 1] * 0.85 + 0.05); b += k * rimCol[2] * (albedo[i * 3 + 2] * 0.85 + 0.05);
      }
    }
    if (glow) { r += glow[i * 3]; g += glow[i * 3 + 1]; b += glow[i * 3 + 2]; }
    rgb[0] = r * e; rgb[1] = g * e; rgb[2] = b * e;
    rolloff(rgb);
    rgb[0] = encode(rgb[0]); rgb[1] = encode(rgb[1]); rgb[2] = encode(rgb[2]);
    if (grade) grade(rgb, s);
    // faint haze / floaters keep their own colour: lighting them makes a scan look smoky
    if (op && op[i] < 0.45 && baseColors) {
      const k = Math.max(0, (op[i] - 0.08) / 0.37);
      for (let c = 0; c < 3; c++) rgb[c] = baseColors[i * 3 + c] * (1 - k) + rgb[c] * k;
    }
    out[i * 3] = rgb[0]; out[i * 3 + 1] = rgb[1]; out[i * 3 + 2] = rgb[2];
  }
  return out;
}
