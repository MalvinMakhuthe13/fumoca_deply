/**
 * FUMOCA "pick it up" — play with objects in a scanned scene (CPU, no AI).
 *
 * Objects marked "can be picked up" are carried by the visitor, stop against
 * the rest of the scene and each other, and when let go (or thrown) fall with
 * gravity, bounce a little, slide to a stop and rest on whatever they land on.
 * An object can have a goal (put the bottle in the bin): reaching it scores.
 *
 * Collision uses voxels of the real splats (splat-collision.js): closed shapes
 * are solid inside, a table top is a surface, a bin is a hollow you can drop
 * things into.
 *
 *   new GrabWorld(rest, objects, { up })
 *     carry(id, targetOffset)          → where it actually got to (stops at contact)
 *     release(id, velocity)            → frames [{ o, t }] until it rests
 *     inGoal(id)                       → true when its middle is in its goal box
 * Offsets are in the splat's own space; `up` is that space's up direction.
 */
import { voxelize } from './splat-collision.js';

const vkey = (x, y, z) => `${x},${y},${z}`;
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export class GrabWorld {
  /**
   * rest: { positions: Float32Array, count, opacity?: Float32Array }
   * objects: [{ id, members: number[] | Int32Array, goal?: { min, max } }]
   */
  constructor(rest, objects, { up = [0, 1, 0], cell = 0, samples = 1500 } = {}) {
    this.rest = rest; this.up = norm(up); this.down = mul(this.up, -1);
    const P = rest.positions, n = rest.count ?? P.length / 3, op = rest.opacity;
    const inObj = new Uint8Array(n);
    for (const o of objects) for (const i of o.members) inObj[i] = 1;
    // the scene's size and the smallest object's size set the voxel size
    const ext = bounds(P, null, n);
    const sceneSize = len(sub(ext.max, ext.min)) || 1;
    let smallest = Infinity;
    const objs = objects.map((o) => {
      const m = Array.from(o.members);
      const b = bounds(P, m), c = mul(add(b.min, b.max), 0.5), size = len(sub(b.max, b.min)) || sceneSize / 50;
      smallest = Math.min(smallest, size);
      return { id: o.id, members: m, c, size, b, goal: o.goal && Array.isArray(o.goal.min) && Array.isArray(o.goal.max) ? o.goal : null };
    });
    this.cell = cell || Math.max(sceneSize / 400, Math.min(sceneSize / 100, smallest / 10));
    // the scene that doesn't move (everything that isn't a pick-up object)
    const still = []; for (let i = 0; i < n; i++) if (!inObj[i]) still.push(i);
    this.scene = voxelize(P, still, this.cell, { opacity: op });
    // the floor: lowest solid point of the scene along up (nothing falls below it)
    let floor = Infinity; for (const i of still) if (!op || op[i] >= 0.3) floor = Math.min(floor, P[i * 3] * this.up[0] + P[i * 3 + 1] * this.up[1] + P[i * 3 + 2] * this.up[2]);
    this.floor = Number.isFinite(floor) ? floor : dot(ext.min, this.up);
    this.sceneSize = sceneSize;
    this.objects = new Map();
    for (const o of objs) {
      // its own voxels (at rest, relative to nothing: shifted by its offset when tested)
      o.vox = voxelize(P, o.members, this.cell, { opacity: op });
      // a sample of its points for quick tests
      const st = Math.max(1, Math.floor(o.members.length / samples)), pts = [];
      for (let k = 0; k < o.members.length; k += st) { const i = o.members[k]; if (!op || op[i] >= 0.3) pts.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); }
      o.pts = Float32Array.from(pts);
      o.o = [0, 0, 0];
      let low = Infinity; for (let k = 0; k < o.pts.length; k += 3) low = Math.min(low, o.pts[k] * this.up[0] + o.pts[k + 1] * this.up[1] + o.pts[k + 2] * this.up[2]);
      o.low = low;
      this.objects.set(o.id, o);
    }
    // touching where it stood (on a table) is allowed: measure that once
    for (const o of this.objects.values()) o.allow = Math.max(3, (o.pts.length / 3) * 0.004, this._overlap(o, [0, 0, 0]) * 1.25 + 3);
    this.gravity = 3 * sceneSize;      // the whole scene's height falls in ~0.8 s, whatever its units
  }

  /** How many of the object's points, moved by `off`, sit in something solid (scene or another object). */
  _overlap(o, off) {
    const c = this.cell, S = this.scene.set; let n = 0;
    const others = [...this.objects.values()].filter(x => x !== o);
    for (let k = 0; k < o.pts.length; k += 3) {
      const x = o.pts[k] + off[0], y = o.pts[k + 1] + off[1], z = o.pts[k + 2] + off[2];
      if (S.has(vkey(Math.floor(x / c), Math.floor(y / c), Math.floor(z / c)))) { n++; continue; }
      for (const p of others) {   // another object, wherever it has been moved to
        const X = x - p.o[0], Y = y - p.o[1], Z = z - p.o[2];
        if (p.vox.set.has(vkey(Math.floor(X / c), Math.floor(Y / c), Math.floor(Z / c)))) { n++; break; }
      }
    }
    return n;
  }
  _blocked(o, off) {
    if (dot(this.up, off) + o.low < this.floor - this.cell * 0.5) return true;   // never through the floor
    return this._overlap(o, off) > o.allow;
  }

  pose(id) { const o = this.objects.get(id); return o ? o.o.slice() : null; }

  /** Move toward `target` (an offset from where it stood) but stop where it meets something. */
  carry(id, target) {
    const o = this.objects.get(id); if (!o) return null;
    const from = o.o, delta = sub(target, from);
    if (len(delta) < 1e-12) return from.slice();
    // in steps no bigger than a voxel, so it can't jump through a thin wall
    const steps = Math.max(1, Math.ceil(len(delta) / (this.cell * 0.8)));
    let at = from.slice();
    for (let s = 1; s <= steps; s++) {
      const next = add(from, mul(delta, s / steps));
      if (this._blocked(o, next)) {
        // slide: keep whichever parts of the step are free (along a wall, over a table)
        const step = sub(next, at), slid = at.slice();
        for (const axis of [0, 1, 2]) { const t = slid.slice(); t[axis] += step[axis]; if (!this._blocked(o, t)) slid[axis] = t[axis]; }
        at = slid;
        break;
      }
      at = next;
    }
    o.o = at;
    return at.slice();
  }

  /**
   * Let go (velocity in units/s, e.g. from a throw). Falls, bounces, slides and
   * comes to rest. Returns frames { o, t } at `fps` (the last is where it rests).
   */
  release(id, velocity = [0, 0, 0], { fps = 60, restitution = 0.28, friction = 0.35, maxTime = 6 } = {}) {
    const o = this.objects.get(id); if (!o) return [];
    const dt = 1 / fps, g = mul(this.down, this.gravity), frames = [];
    let v = velocity.slice(), still = 0;
    for (let t = dt; t <= maxTime + 1e-9; t += dt) {
      v = add(v, mul(g, dt));
      const step = mul(v, dt), next = add(o.o, step);
      if (!this._blocked(o, next)) { o.o = next; still = 0; }
      else {
        // split the step: sideways (along the ground, into walls) and up/down (landing)
        const vert = mul(this.up, dot(step, this.up)), side = sub(step, vert);
        const sideOk = !this._blocked(o, add(o.o, side));
        if (sideOk) o.o = add(o.o, side);
        const vertOk = !this._blocked(o, add(o.o, vert));
        if (vertOk) o.o = add(o.o, vert);
        let vUp = dot(v, this.up), vSide = sub(v, mul(this.up, vUp));
        if (!vertOk) {
          if (vUp < 0) {   // landed: bounce a little if it came down hard, slide with friction
            const b = -vUp * restitution;
            vUp = b > this.gravity * 0.04 ? b : 0;
            vSide = mul(vSide, 1 - friction);
          } else vUp = 0;  // hit something above
        }
        if (!sideOk) vSide = [0, 0, 0];   // a wall stops it
        v = add(vSide, mul(this.up, vUp));
        if (!vertOk && len(v) < this.gravity * 0.02) still++; else still = 0;
      }
      frames.push({ o: o.o.slice(), t: +t.toFixed(4) });
      if (still >= 6) break;
    }
    return frames;
  }

  /** Its middle (where it is now) inside its goal box. */
  inGoal(id) {
    const o = this.objects.get(id); if (!o?.goal) return false;
    const c = add(o.c, o.o), { min, max } = o.goal;
    return c.every((v, k) => v >= Math.min(min[k], max[k]) && v <= Math.max(min[k], max[k]));
  }

  /** Which object is nearest a point (for picking from a ray hit), within `maxDist`. */
  nearest(p, maxDist = Infinity) {
    let best = null, bd = maxDist;
    for (const o of this.objects.values()) {
      const c = add(o.c, o.o), d = len(sub(c, p)) - o.size / 2;
      if (d < bd) { bd = d; best = o.id; }
    }
    return best;
  }
}

function bounds(P, idx, n = null) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  const each = (i) => { for (let k = 0; k < 3; k++) { const v = P[i * 3 + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; } };
  if (idx) for (const i of idx) each(i); else for (let i = 0; i < n; i++) each(i);
  return { min, max };
}

export default { GrabWorld };
