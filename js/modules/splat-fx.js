/**
 * Splat effects for reels: the looks from reconstruction videos, on any Spark splat.
 *
 *  - point cloud: every splat drawn as a small white-grey dot on black
 *  - build-up:    splats appear one by one as a progress value passes their "key"
 *                 (the camera trail sets keys from which camera saw what; the
 *                 room reveal sets them from distance to a spot)
 *  - hot glow:    freshly appeared splats flash a colour (orange embers, white
 *                 glitter) and cool down to their normal look
 *  - ghost:       not-yet-revealed splats show as faint dots, like an outline of the room
 *  - morph:       dots swell back into the real splat (points → photoreal)
 *
 * CPU only, no AI, no shader changes: each frame rewrites the colour, opacity and
 * size bytes in Spark's packed splats (16 bytes a splat: r g b a | centre | centre+quat |
 * sx sy sz quat), from a copy of the originals. Cheap: a few ms for 300k splats.
 * restore() puts every byte back exactly.
 */
const LN_MIN = -12, LN_MAX = 9;

export class SplatFx {
  constructor(mesh) {
    this.mesh = mesh;
    const ps = mesh?.packedSplats;
    this.ps = ps;
    this.ok = !!(ps?.packedArray && ps.numSplats > 0);
    if (!this.ok) return;
    this.arr = ps.packedArray; this.n = ps.numSplats;
    this.bytes = new Uint8ClampedArray(this.arr.buffer, this.arr.byteOffset, this.n * 16);   // clamps, never wraps
    this.orig = new Uint8Array(this.n * 8);   // r g b a sx sy sz (+1 spare)
    const b = this.bytes, o = this.orig;
    for (let i = 0; i < this.n; i++) {
      const s = i * 16, d = i * 8;
      o[d] = b[s]; o[d + 1] = b[s + 1]; o[d + 2] = b[s + 2]; o[d + 3] = b[s + 3];
      o[d + 4] = b[s + 12]; o[d + 5] = b[s + 13]; o[d + 6] = b[s + 14];
    }
    const enc = ps.splatEncoding || {};
    this.lnMin = enc.lnScaleMin ?? LN_MIN; this.lnScale = 254 / ((enc.lnScaleMax ?? LN_MAX) - this.lnMin);
    // a steady random number per splat: sparse ghosts, glitter flicker
    this.hash = new Uint8Array(this.n);
    for (let i = 0; i < this.n; i++) { let x = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; this.hash[i] = x & 255; }
    this.keys = null;
    this.span = this._span();
  }
  _span() {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const step = Math.max(1, Math.floor(this.n / 20000));
    this.ps.forEachSplat?.((i, c) => {
      if (i % step) return;
      const v = [c.x, c.y, c.z]; for (let a = 0; a < 3; a++) { if (v[a] < lo[a]) lo[a] = v[a]; if (v[a] > hi[a]) hi[a] = v[a]; }
    });
    const s = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    this.lo = lo; this.hi = hi;
    return Number.isFinite(s) && s > 0 ? s : 1;
  }
  /** Still the same splats Spark is drawing? (Studio edits replace the array.) */
  valid() { return this.ok && this.ps === this.mesh?.packedSplats && this.arr === this.ps.packedArray && this.n === this.ps.numSplats; }
  scaleByte(size) { return size <= 0 ? 0 : Math.min(255, Math.max(1, Math.round((Math.log(size) - this.lnMin) * this.lnScale) + 1)); }
  /** Centres (mesh space) as Float32Arrays. */
  centres() {
    if (this._c) return this._c;
    const n = this.n, x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n);
    this.ps.forEachSplat((i, c) => { x[i] = c.x; y[i] = c.y; z[i] = c.z; });
    return (this._c = { x, y, z });
  }
  /** Keys from distance to a spot: the reveal spreads out from there, with a bubbly edge. */
  keysFromSpot(spot, jitter = 0.06) {
    const { x, y, z } = this.centres(), n = this.n, d = new Float32Array(n);
    let max = 0;
    for (let i = 0; i < n; i++) { d[i] = Math.hypot(x[i] - spot[0], y[i] - spot[1], z[i] - spot[2]); }
    // the far 2% are stragglers: don't let them stretch the reveal
    const sorted = Float32Array.from(d).sort(); max = sorted[Math.floor(n * 0.98)] || sorted[n - 1] || 1;
    for (let i = 0; i < n; i++) d[i] = Math.min(1, d[i] / max) * (1 - jitter) + (this.hash[i] / 255) * jitter;
    this.keys = d;
    return d;
  }

  /**
   * Draw one frame.
   *   p       progress: splats with key ≤ p are revealed
   *   points  0 = real splats, 1 = point cloud (in between: morphing)
   *   ghost   0..1 strength of faint dots for unrevealed splats (0 = hidden)
   *   hot     [r,g,b] 0..255 flash colour for new splats; hotSpan: how long (in p) the flash lasts
   *   glitter true: the flash is a bubbly white edge (bigger, flickering) rather than embers
   *   dot     dot size as a fraction of the scan's size
   *   time    seconds, for flicker
   * Returns how many splats are revealed.
   */
  apply({ p = 1, points = 0, ghost = 0, hot = null, hotSpan = 0.06, glitter = false, dot = 0.0011, time = 0 } = {}) {
    if (!this.valid()) return -1;
    const b = this.bytes, o = this.orig, k = this.keys, h = this.hash, n = this.n;
    const dotB = this.scaleByte(this.span * dot), ghostB = this.scaleByte(this.span * dot * 0.7), bubB = this.scaleByte(this.span * dot * 3);
    const m = 1 - Math.min(1, Math.max(0, points));   // 1 = real splat
    const hs = Math.max(1e-4, hotSpan), fl = Math.floor(time * 12);
    let shown = 0;
    for (let i = 0; i < n; i++) {
      const s = i * 16, d = i * 8;
      const oa = o[d + 3];
      const key = k ? k[i] : 0;
      if (key > p) {   // not yet
        if (ghost > 0 && oa > 30 && (h[i] & 7) === 0) {   // 1 in 8: a faint outline, not a fog
          const g = 140 + (h[i] >> 3);
          b[s] = g; b[s + 1] = g; b[s + 2] = g; b[s + 3] = Math.round(55 * ghost);
          b[s + 12] = b[s + 13] = b[s + 14] = ghostB;
        } else b[s + 3] = 0;
        continue;
      }
      shown++;
      const r0 = o[d], g0 = o[d + 1], b0 = o[d + 2];
      // the point-cloud colour: mostly grey-white from brightness, a hint of the real colour
      const lum = 0.3 * r0 + 0.59 * g0 + 0.11 * b0, grey = 95 + lum * 0.62;
      const pr = grey * 0.72 + r0 * 0.28, pg = grey * 0.72 + g0 * 0.28, pb = grey * 0.72 + b0 * 0.28;
      const pa = oa > 25 ? 235 : 0;   // haze isn't drawn as dots
      // mix dot ↔ real splat
      let R = pr + (r0 - pr) * m, G = pg + (g0 - pg) * m, B = pb + (b0 - pb) * m, A = pa + (oa - pa) * m;
      let sx = dotB + (o[d + 4] - dotB) * m, sy = dotB + (o[d + 5] - dotB) * m, sz = dotB + (o[d + 6] - dotB) * m;
      if (hot) {
        const age = (p - key) / hs;
        if (age < 1) {
          const e = 1 - age, e2 = e * e;
          if (glitter) {
            const flick = ((h[i] + fl * 37) & 63) < 40 ? 1 : 0.45;
            const w = e2 * flick;
            R += (hot[0] - R) * w; G += (hot[1] - G) * w; B += (hot[2] - B) * w;
            A = Math.max(A, (oa > 10 ? 230 : 0) * e);
            const bb = bubB + (Math.max(o[d + 4], o[d + 5], o[d + 6]) - bubB) * age;
            sx = Math.max(sx, bb * e + sx * age); sy = Math.max(sy, bb * e + sy * age); sz = Math.max(sz, bb * e + sz * age);
          } else {
            R += (hot[0] - R) * e2; G += (hot[1] - G) * e2; B += (hot[2] - B) * e2;
            if (A > 0) A = Math.max(A, 255 * e);
            const grow = 1 + 0.9 * e;   // embers start a little bigger
            const add = Math.log(grow) * this.lnScale;
            sx += add; sy += add; sz += add;
          }
        }
      }
      b[s] = R; b[s + 1] = G; b[s + 2] = B; b[s + 3] = A;
      b[s + 12] = sx; b[s + 13] = sy; b[s + 14] = sz;
    }
    this.ps.needsUpdate = true; this.mesh.updateVersion?.();
    return shown;
  }
  restore() {
    if (!this.valid()) return;
    const b = this.bytes, o = this.orig;
    for (let i = 0; i < this.n; i++) {
      const s = i * 16, d = i * 8;
      b[s] = o[d]; b[s + 1] = o[d + 1]; b[s + 2] = o[d + 2]; b[s + 3] = o[d + 3];
      b[s + 12] = o[d + 4]; b[s + 13] = o[d + 5]; b[s + 14] = o[d + 6];
    }
    this.ps.needsUpdate = true; this.mesh.updateVersion?.();
  }
}
