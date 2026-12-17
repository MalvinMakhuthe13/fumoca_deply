/**
 * Drop a lace (cable, strap, string) and let it fall, hit the table and curl
 * up on it — a real little simulation against the scan itself (its splats
 * become solid cells), recorded as frames the part plays back. Playing it
 * backwards picks the lace back up.
 *
 * Pure: no THREE. simulateRopeDrop() → { n, frames:[[x,y,z,…] per frame], fps, duration }.
 */

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);

/** Solid cells from the scan (everything but the lace itself). */
export function solidGrid(positions, count, exclude, cell, { opacity = null, minOpacity = 0.3 } = {}) {
  const skip = new Uint8Array(count); for (const i of exclude) skip[i] = 1;
  const set = new Set(), key = (x, y, z) => x + ',' + y + ',' + z;
  for (let i = 0; i < count; i++) {
    if (skip[i] || (opacity && opacity[i] < minOpacity)) continue;
    set.add(key(Math.floor(positions[i * 3] / cell), Math.floor(positions[i * 3 + 1] / cell), Math.floor(positions[i * 3 + 2] / cell)));
  }
  const solidCell = (x, y, z) => set.has(key(x, y, z));
  return {
    cell, size: set.size,
    solid: (p) => solidCell(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell)),
    /** away from the solid around p (a surface normal), or null in free space */
    normal(p) {
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell), cz = Math.floor(p[2] / cell);
      let n = [0, 0, 0], any = false;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        if (!(dx || dy || dz) || !solidCell(cx + dx, cy + dy, cz + dz)) continue;
        n[0] -= dx; n[1] -= dy; n[2] -= dz; any = true;
      }
      const l = len(n); return any && l > 1e-9 ? n.map(v => v / l) : null;
    },
  };
}

/**
 * A lace you can step forward in time: gravity, its length, a little stiffness so
 * it curls instead of folding flat, and the scan as solid. hold(k, p) pins a point
 * where a finger has it (live dragging); release() lets go.
 */
export class RopeSim {
  constructor({ points, seg, up = [0, 1, 0], world, pinned = true, stiffness = 0.25, friction = 0.7, g = 9.8, iters = 18 }) {
    const ul = Math.hypot(...up) || 1;
    this.U = up.map(v => v / ul); this.P = points.map(p => p.slice()); this.prev = points.map(p => p.slice());
    Object.assign(this, { seg, world, pinned, stiffness, friction, g, iters, held: null });
    this.radius = world.cell * 0.45; this.bendRest = seg * 2 * 0.985;
  }
  hold(k, p) { this.held = { k, p: p.slice() }; }
  release() { this.held = null; }
  fixed(k) { return (this.pinned && k === 0) || (this.held && this.held.k === k); }
  /** One step of dt seconds. Returns how far the fastest point moved. */
  step(dt) {
    const { P, prev, U, n = P.length } = this, free = (p) => !this.world.solid(p);
    for (let k = 0; k < n; k++) {
      if (this.fixed(k)) { prev[k] = P[k].slice(); if (this.held?.k === k) P[k] = this.held.p.slice(); continue; }
      const p = P[k], q = prev[k], v = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
      prev[k] = p.slice();
      for (let i = 0; i < 3; i++) p[i] += v[i] * 0.995 - U[i] * this.g * dt * dt;
    }
    const wOf = (k) => (this.fixed(k) ? 0 : 1);
    for (let it = 0; it < this.iters; it++) {
      for (let k = 0; k < n - 1; k++) {
        const A = P[k], B = P[k + 1], d = sub3(B, A), l = len(d) || 1e-9, diff = (l - this.seg) / l, wa = wOf(k), wb = wOf(k + 1), ws = wa + wb;
        if (!ws) continue;
        for (let i = 0; i < 3; i++) { A[i] += d[i] * diff * wa / ws; B[i] -= d[i] * diff * wb / ws; }
      }
      if (this.stiffness > 0) for (let k = 0; k < n - 2; k++) {
        const A = P[k], C = P[k + 2], d = sub3(C, A), l = len(d) || 1e-9;
        if (l >= this.bendRest) continue;
        const wa = wOf(k), wc = wOf(k + 2), ws = wa + wc; if (!ws) continue;
        const diff = (l - this.bendRest) / l * this.stiffness;
        for (let i = 0; i < 3; i++) { A[i] += d[i] * diff * wa / ws * 0.5 * 2; C[i] -= d[i] * diff * wc / ws * 0.5 * 2; }
      }
      for (let k = 0; k < n; k++) {
        if (this.fixed(k)) continue;
        const p = P[k]; if (free(p)) continue;
        const q = prev[k]; let lo = 0, hi = 1;
        if (free(q)) for (let b = 0; b < 8; b++) { const m = (lo + hi) / 2, x = [0, 1, 2].map(i => q[i] + (p[i] - q[i]) * m); if (free(x)) lo = m; else hi = m; }
        const hit = free(q) ? [0, 1, 2].map(i => q[i] + (p[i] - q[i]) * lo) : q.slice();
        const nrm = this.world.normal(hit) || U;
        const mv = sub3(p, hit), into = mv[0] * nrm[0] + mv[1] * nrm[1] + mv[2] * nrm[2];
        const tang = [0, 1, 2].map(i => (mv[i] - nrm[i] * Math.min(0, into)) * (1 - this.friction));
        const np = [0, 1, 2].map(i => hit[i] + tang[i] + nrm[i] * this.radius * 0.05);
        P[k] = free(np) ? np : hit;
        for (let i = 0; i < 3; i++) prev[k][i] = P[k][i] - (P[k][i] - prev[k][i]) * (1 - this.friction);
      }
    }
    let mv = 0; for (let k = 0; k < n; k++) mv = Math.max(mv, len(sub3(P[k], prev[k])));
    return mv;
  }
  flat() { return this.P.flatMap(p => p.map(v => +v.toFixed(5))); }
}

/**
 * The lace as a chain of points from its tied end (pivot) along `axis` for `length`,
 * falling along -up. Options: pinned (the tied end stays), stiffness 0..1 (curl ↔ stiff),
 * friction 0..1, seconds, n points, fps, seed.
 */
export function simulateRopeDrop({ pivot, axis, length, up = [0, 1, 0], world, start = null, n = 24, pinned = true, stiffness = 0.25, friction = 0.7, seconds = 3.2, fps = 30, seed = 7 } = {}) {
  if (!world || !(length > 0)) throw new Error('No lace to drop.');
  const al = len(axis) || 1, a = axis.map(v => v / al), ul = len(up) || 1, U = up.map(v => v / ul);
  const seg = length / (n - 1);
  const pts = start ? start.map(p => p.slice()) : Array.from({ length: n }, (_, k) => [0, 1, 2].map(i => pivot[i] + a[i] * seg * k));
  const sim = new RopeSim({ points: pts, seg, up: U, world, pinned, stiffness, friction, g: 9.8 * length / 0.3 });
  // a little sideways nudge so it doesn't fall as a perfect straight line (real laces never do)
  let s = seed >>> 0; const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 - 0.5; };
  let side = [a[1] * U[2] - a[2] * U[1], a[2] * U[0] - a[0] * U[2], a[0] * U[1] - a[1] * U[0]];
  if (len(side) < 1e-6) side = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  const sl = len(side); side = side.map(v => v / sl);
  for (let k = 1; k < n; k++) { const w = (k / (n - 1)) * seg * 0.04; for (let i = 0; i < 3; i++) sim.prev[k][i] -= side[i] * w * (1 + rnd()); }
  const sub = 8, dt = 1 / (fps * sub), frames = [];
  let still = 0; const steps = Math.round(seconds * fps * sub);
  for (let st = 0; st < steps; st++) {
    const mv = sim.step(dt);
    if (st % sub === 0) {
      frames.push(sim.flat());
      still = mv < seg * 0.0015 ? still + 1 : 0;
      if (still > 8 && frames.length > fps * 0.6) break;
    }
  }
  return { n, frames, fps, duration: frames.length / fps };
}
function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }

// ── playing it back on the splats ──
function qFromTo(a, b) {
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (d < -0.999999) { let ax = Math.abs(a[0]) < 0.9 ? [0, -a[2], a[1]] : [-a[2], 0, a[0]]; const l = len(ax) || 1; return [ax[0] / l, ax[1] / l, ax[2] / l, 0]; }
  const c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], w = 1 + d, l = Math.hypot(c[0], c[1], c[2], w);
  return [c[0] / l, c[1] / l, c[2] / l, w / l];   // [x,y,z,w]
}
function qMul(a, b) { return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]]; }
function qRot(q, v) { const [x, y, z, w] = q, ix = w * v[0] + y * v[2] - z * v[1], iy = w * v[1] + z * v[0] - x * v[2], iz = w * v[2] + x * v[1] - y * v[0], iw = -x * v[0] - y * v[1] - z * v[2]; return [ix * w + iw * -x + iy * -z - iz * -y, iy * w + iw * -y + iz * -x - ix * -z, iz * w + iw * -z + ix * -y - iy * -x]; }
function qSlerp(a, b, t) { let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]; const bb = d < 0 ? b.map(v => -v) : b; d = Math.abs(d); if (d > 0.9995) { const r = a.map((v, i) => v + (bb[i] - v) * t), l = Math.hypot(...r); return r.map(v => v / l); } const th = Math.acos(d), s = Math.sin(th), w1 = Math.sin((1 - t) * th) / s, w2 = Math.sin(t * th) / s; return a.map((v, i) => v * w1 + bb[i] * w2); }

/**
 * The part's pose at openness t (0 = as scanned, 1 = dropped and settled): every
 * splat rides the piece of the chain it sits on, turned as that piece turned.
 */
export function ropeTransform(m, t) {
  const R = m.rope, F = R.frames, n = R.n, a = m.axis, L = m.length || 1, seg = L / (n - 1);
  const x = Math.max(0, Math.min(1, Math.abs(t))) * (F.length - 1), f0 = Math.floor(x), f1 = Math.min(F.length - 1, f0 + 1), fr = x - f0;
  const pts = []; for (let k = 0; k < n; k++) pts.push([0, 1, 2].map(i => F[f0][k * 3 + i] + (F[f1][k * 3 + i] - F[f0][k * 3 + i]) * fr));
  // rest chain → this frame: each piece's turn, carried along the chain (no sudden twists)
  const qs = []; let q = [0, 0, 0, 1], prevT = a;
  for (let k = 0; k < n - 1; k++) {
    const d = sub3(pts[k + 1], pts[k]), l = len(d) || 1e-9, tk = d.map(v => v / l);
    q = qMul(qFromTo(prevT, tk), q); prevT = tk; qs.push(q);
  }
  const at = (p) => {
    const d = sub3(p, m.pivot), u = d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
    const s = Math.max(0, Math.min(n - 1 - 1e-6, u / seg)), k = Math.floor(s), f = s - k;
    const o = [d[0] - a[0] * u, d[1] - a[1] * u, d[2] - a[2] * u];
    // past the ends: carry on straight along the end piece
    const extra = u < 0 ? u : u > L ? u - L : 0;
    const qk = k > 0 && f < 0.5 ? qSlerp(qs[k - 1], qs[k], f + 0.5) : k < n - 2 && f >= 0.5 ? qSlerp(qs[k], qs[k + 1], f - 0.5) : qs[k];
    const base = [0, 1, 2].map(i => pts[k][i] + (pts[k + 1][i] - pts[k][i]) * f);
    const off = qRot(qk, [o[0] + a[0] * extra, o[1] + a[1] * extra, o[2] + a[2] * extra]);
    return { p: [base[0] + off[0], base[1] + off[1], base[2] + off[2]], q: qk };
  };
  return { q: [0, 0, 0, 1], apply: (p) => at(p).p, qAt: (p) => at(p).q };
}

/** Keep only a sane recording. */
export function normalizeRope(r) {
  if (!r || typeof r !== 'object') return null;
  const n = Math.round(+r.n);
  if (!(n >= 4 && n <= 48) || !Array.isArray(r.frames)) return null;
  const frames = r.frames.filter(f => Array.isArray(f) && f.length === n * 3 && f.every(Number.isFinite)).slice(0, 200);
  return frames.length >= 2 ? { n, frames, fps: Math.max(10, Math.min(60, +r.fps || 30)), pinned: r.pinned !== false } : null;
}
