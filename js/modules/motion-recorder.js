/**
 * FUMOCA motion recorder — "act it out" (hand mocap, CPU, no AI).
 *
 * While recording, whatever the user is moving (a bone's turn, the whole
 * object, a door's openness) is sampled many times a second. When they stop,
 * the samples are thinned to the fewest keys that still follow the hand
 * within a small tolerance, so the motion keeps its human timing (the slow
 * start, the push, the little bounce) without thousands of keys.
 *
 *   MotionRecorder        collects timed samples per channel
 *   simplifyScalar        fewest keys for a number over time (Douglas–Peucker)
 *   simplifyVec           same for a position [x,y,z]
 *   simplifyQuat          same for a rotation (angle error in degrees)
 *   toRigClip             recording → a Rig clip (bone tracks + root)
 *   toPartCurve           recording of a part's openness → its motion curve
 *   curveAt               openness at a fraction of the recorded time
 *
 * Plain arrays and numbers only: Studio, the public viewer and Node tests.
 */

const MAX_KEYS = 240;          // what a Rig clip track keeps
const MAX_CURVE = 120;         // what a part curve keeps

const qDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
const qNorm = (q) => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return q.map(v => v / l); };
function qSlerp(a, b, t) {
  let d = qDot(a, b), bb = b;
  if (d < 0) { d = -d; bb = b.map(v => -v); }
  if (d > 0.9995) return qNorm(a.map((v, i) => v + (bb[i] - v) * t));
  const th = Math.acos(d), s = Math.sin(th), wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return a.map((v, i) => v * wa + bb[i] * wb);
}
/** Angle between two rotations, in degrees. */
export function qAngleDeg(a, b) { return 2 * Math.acos(Math.min(1, Math.abs(qDot(qNorm(a), qNorm(b))))) * 180 / Math.PI; }

/**
 * Douglas–Peucker on timed samples with any value type: keep the sample that
 * strays furthest from the straight (interpolated) line between kept keys,
 * until nothing strays more than `tol`. Iterative, so long takes are safe.
 */
function simplify(samples, tol, lerp, dist, maxKeys) {
  const n = samples.length;
  if (n <= 2) return samples.slice();
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const A = samples[a], B = samples[b], span = B.t - A.t || 1e-9;
    let worst = -1, wi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = dist(samples[i].v, lerp(A.v, B.v, (samples[i].t - A.t) / span));
      if (d > worst) { worst = d; wi = i; }
    }
    if (worst > tol) { keep[wi] = 1; stack.push([a, wi], [wi, b]); }
  }
  let out = samples.filter((_, i) => keep[i]);
  // still too many keys (a very long, busy take): loosen until it fits
  if (out.length > maxKeys) return simplify(samples, tol * 1.6 + 1e-9, lerp, dist, maxKeys);
  return out;
}

export function simplifyScalar(samples, tol = 0.01, maxKeys = MAX_CURVE) {
  return simplify(samples, tol, (a, b, f) => a + (b - a) * f, (x, y) => Math.abs(x - y), maxKeys);
}
export function simplifyVec(samples, tol = 0.001, maxKeys = MAX_KEYS) {
  return simplify(samples, tol, (a, b, f) => a.map((v, i) => v + (b[i] - v) * f), (x, y) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]), maxKeys);
}
export function simplifyQuat(samples, tolDeg = 1.5, maxKeys = MAX_KEYS) {
  return simplify(samples, tolDeg, qSlerp, qAngleDeg, maxKeys);
}

/**
 * Collects samples while recording. `now` is injectable for tests.
 * Channels: any string → number, [x,y,z] or quaternion [x,y,z,w].
 * A channel that never changes during the take is dropped at the end.
 */
export class MotionRecorder {
  constructor({ rate = 30, now = () => performance.now() } = {}) {
    this.rate = rate; this.now = now;
    this.recording = false; this.channels = new Map(); this.t0 = 0; this.last = new Map();
  }
  start() { this.recording = true; this.channels.clear(); this.last.clear(); this.t0 = this.now(); }
  get elapsed() { return this.recording ? (this.now() - this.t0) / 1000 : 0; }
  /** Record the current value of each channel (call every frame; it limits itself to `rate`). */
  sample(values, { force = false } = {}) {
    if (!this.recording) return false;
    const t = (this.now() - this.t0) / 1000;
    for (const [name, v] of Object.entries(values)) {
      if (v == null) continue;
      const list = this.channels.get(name) || [];
      const prevT = this.last.get(name);
      if (!force && prevT != null && t - prevT < 1 / this.rate - 1e-6) continue;
      list.push({ t, v: Array.isArray(v) ? v.slice() : +v });
      this.channels.set(name, list); this.last.set(name, t);
    }
    return true;
  }
  /** Stop and return { duration, channels } with still channels removed. */
  stop(values = null) {
    if (values) this.sample(values, { force: true });
    this.recording = false;
    const duration = (this.now() - this.t0) / 1000;
    const channels = {}, still = {};
    for (const [name, list] of this.channels) {
      const first = JSON.stringify(list[0].v);
      if (list.length < 2 || list.every(s => JSON.stringify(s.v) === first)) { still[name] = list[0].v; continue; }
      channels[name] = list;
    }
    return { duration, channels, still };
  }
}

/** Trim the quiet lead-in and tail: time starts when something first moves. */
function trimStill(channels, eps) {
  let start = Infinity, end = -Infinity;
  for (const list of Object.values(channels)) {
    const v0 = JSON.stringify(list[0].v), vN = JSON.stringify(list[list.length - 1].v);
    const firstMove = list.findIndex(s => JSON.stringify(s.v) !== v0);
    let lastMove = list.length - 1; while (lastMove > 0 && JSON.stringify(list[lastMove - 1].v) === vN) lastMove--;
    if (firstMove > 0) start = Math.min(start, list[firstMove - 1].t);
    end = Math.max(end, list[lastMove].t);
  }
  if (!Number.isFinite(start)) start = 0;
  return { start: Math.max(0, start - eps), end: end + eps };
}

/**
 * Recording → Rig clip. Channels named "bone:<name>" (quaternion) become bone
 * tracks; "root" ([x,y,z]) becomes the whole-object path. Keys are linear,
 * since the recorded samples already carry the easing of the hand.
 */
export function toRigClip(recording, { name = 'Acted', loop = true, tolDeg = 1.5, rootTol = null, size = 1 } = {}) {
  const { channels, still = {} } = recording;
  if (!Object.keys(channels).length) return null;
  const { start, end } = trimStill(channels, 0.05);
  const duration = Math.min(120, Math.max(0.1, end - start));
  const shift = (list) => list.filter(s => s.t >= start - 1e-9 && s.t <= end + 1e-9).map(s => ({ t: Math.min(duration, Math.max(0, s.t - start)), v: s.v }));
  const tracks = {};
  let root;
  for (const [ch, list] of Object.entries(channels)) {
    const s = shift(list); if (s.length < 2) continue;
    if (ch.startsWith('bone:')) tracks[ch.slice(5)] = simplifyQuat(s.map(x => ({ t: x.t, v: qNorm(x.v) })), tolDeg).map(k => ({ t: +k.t.toFixed(4), q: k.v, ease: 'linear' }));
    else if (ch === 'root') root = simplifyVec(s, rootTol ?? Math.max(1e-6, size * 0.002)).map(k => ({ t: +k.t.toFixed(4), p: k.v, ease: 'linear' }));
  }
  if (!Object.keys(tracks).length && !root) return null;
  // a pose held the whole take (a bone bent before recording) stays held
  for (const [ch, v] of Object.entries(still)) {
    if (ch.startsWith('bone:') && Array.isArray(v) && qAngleDeg(v, [0, 0, 0, 1]) > 0.5 && !tracks[ch.slice(5)]) tracks[ch.slice(5)] = [{ t: 0, q: qNorm(v), ease: 'linear' }];
    if (ch === 'root' && Array.isArray(v) && Math.hypot(...v) > 1e-9 && !root) root = [{ t: 0, p: v.slice(), ease: 'linear' }];
  }
  // a loop ends where it began, so the hand's last pose blends back smoothly
  return { name: String(name).slice(0, 40), duration: +duration.toFixed(3), loop, tracks, ...(root ? { root } : {}) };
}

/**
 * Recording of a part's openness (0 closed … 1 open) → its motion curve:
 * { duration, keys: [{ t: 0…1 of the duration, v: openness }] }.
 * Ends are pinned to 0 and 1 so the part always finishes fully open, and the
 * hand's overshoot (a door swinging a bit past, then settling) is kept.
 */
export function toPartCurve(samples, { tol = 0.008 } = {}) {
  if (!Array.isArray(samples) || samples.length < 2) return null;
  const vals = samples.map(s => +s.v);
  const lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 0.05) return null;                              // barely moved
  const { start, end } = trimStill({ a: samples }, 0);
  const used = samples.filter(s => s.t >= start - 1e-9 && s.t <= end + 1e-9);
  const from = used[0].v, to = used[used.length - 1].v;
  // acted closing (1 → 0)? store it as an opening by playing it backwards
  const closing = from > to;
  const span = (end - start) || 1e-9;
  let pts = used.map(s => ({ t: (s.t - start) / span, v: s.v }));
  if (closing) pts = pts.map(p => ({ t: 1 - p.t, v: p.v })).reverse();
  // stretch so it starts closed (0) and finishes open (1)
  const a = pts[0].v, b = pts[pts.length - 1].v, d = (b - a) || 1;
  pts = pts.map(p => ({ t: p.t, v: Math.max(-0.25, Math.min(1.25, (p.v - a) / d)) }));
  pts[0].v = 0; pts[pts.length - 1].v = 1;
  const keys = simplifyScalar(pts, tol).map(k => ({ t: +k.t.toFixed(4), v: +k.v.toFixed(4) }));
  return { duration: +Math.min(20, Math.max(0.1, span)).toFixed(3), keys };
}

export function normalizeCurve(c) {
  if (!c || typeof c !== 'object' || !Array.isArray(c.keys)) return null;
  const keys = c.keys.filter(k => Number.isFinite(+k?.t) && Number.isFinite(+k?.v))
    .map(k => ({ t: Math.min(1, Math.max(0, +k.t)), v: Math.min(1.25, Math.max(-0.25, +k.v)) }))
    .sort((a, b) => a.t - b.t).slice(0, MAX_CURVE);
  if (keys.length < 2) return null;
  const duration = Math.min(20, Math.max(0.1, +c.duration || 1));
  return { duration, keys };
}

/** Openness at fraction k (0…1) of the recorded time. */
export function curveAt(curve, k) {
  const ks = curve.keys;
  if (k <= ks[0].t) return ks[0].v;
  if (k >= ks[ks.length - 1].t) return ks[ks.length - 1].v;
  let i = 0; while (ks[i + 1].t < k) i++;
  const a = ks[i], b = ks[i + 1];
  return a.v + (b.v - a.v) * ((k - a.t) / ((b.t - a.t) || 1e-9));
}

export default { MotionRecorder, simplifyScalar, simplifyVec, simplifyQuat, toRigClip, toPartCurve, normalizeCurve, curveAt, qAngleDeg };
