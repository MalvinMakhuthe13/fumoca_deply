/**
 * Solid scenes: the collision shell put to work (Studio and the published page).
 *
 *   camera stops   orbiting, zooming and walking stop at walls and floors
 *   walk           a ring slides over the surfaces under the pointer; click to
 *                  walk there (floors) or up to it (walls); scroll / W S to step
 *   balls          throw balls that bounce off the scan, roll, knock into each
 *                  other, cast a soft shadow and press "press button" hotspots
 *   show           V shows the voxels the scene is made solid with
 *
 * Everything runs in the splat's own space (the shell, balls and ring are
 * children of the splat mesh), so it follows the scan wherever it is placed.
 * Saved as meta.present.collision — see normalizeCollision.
 */
import { buildShell, CollisionShell } from './collision-shell.js';

const num = (v, lo, hi, d) => (v !== null && v !== '' && Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
const MODES = ['object', 'room', 'outdoor'];

export function normalizeCollision(c) {
  if (!c || typeof c !== 'object') return null;
  const seed = Array.isArray(c.seed) && c.seed.length === 3 && c.seed.every(Number.isFinite) ? c.seed.map(Number) : null;
  return {
    enabled: c.enabled !== false,
    mode: MODES.includes(c.mode) ? c.mode : 'object',
    detail: num(c.detail, 0.4, 2.5, 1),
    solidness: num(c.solidness, 0, 1, 0.5),
    seed,
    cameraStops: c.cameraStops !== false,
    walk: c.walk !== false && c.mode !== 'object',
    balls: c.balls !== false,
    eye: num(c.eye, 0.05, 0.95, c.mode === 'outdoor' ? 0.12 : 0.55),
    ballSize: num(c.ballSize, 0.3, 4, 1),
    bounce: num(c.bounce, 0, 0.95, 0.6),
    flip: !!c.flip,
    // walls painted by hand on top of the built shell: { op: 'add' | 'remove', p:[x,y,z] (scan space), r: voxels }
    edits: (Array.isArray(c.edits) ? c.edits : []).filter(e => e && (e.op === 'add' || e.op === 'remove') && Array.isArray(e.p) && e.p.length === 3 && e.p.every(Number.isFinite))
      .slice(-600).map(e => ({ op: e.op, p: e.p.map(v => +(+v).toFixed(5)), r: Math.max(1, Math.min(12, Math.round(+e.r || 2))) })),
  };
}

/** The bottom of the solid voxels along up (what an object stands on). */
function lowestSolid(sh, a, sign) {
  const [nx, ny] = sh.dims; let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < sh.solid.length; k++) {
    if (!sh.solid[k]) continue;
    const c = a === 0 ? k % nx : a === 1 ? Math.floor(k / nx) % ny : Math.floor(k / (nx * ny));
    if (c < lo) lo = c; if (c > hi) hi = c;
  }
  if (!Number.isFinite(lo)) return sh.origin[a];
  return sh.origin[a] + (sign > 0 ? lo : hi + 1) * sh.cell;
}

const PALETTE = ['#c8ff00', '#ffffff', '#ff6a3d', '#3db8ff', '#ffd23d', '#ff3d8b'];

/** A shaded-looking ball without lights (the splat pages have none). */
function matcap(THREE, hex) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), grd = g.createRadialGradient(46, 40, 6, 64, 64, 64);
  const col = new THREE.Color(hex), hi = col.clone().lerp(new THREE.Color('#fff'), 0.7), lo = col.clone().multiplyScalar(0.35);
  grd.addColorStop(0, '#' + hi.getHexString()); grd.addColorStop(0.45, '#' + col.getHexString()); grd.addColorStop(1, '#' + lo.getHexString());
  g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshMatcapMaterial({ matcap: t });
}
function blobTexture(THREE) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(0,0,0,.55)'); grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/** Splat data to build from: the photoreal mesh (any page) or Studio's editor arrays. */
export function splatSource(mesh, readRest) {
  const S = globalThis.S;
  const rest = mesh && readRest ? readRest(mesh) : null;
  if (rest) {
    let opacity = rest.opacity;
    if (S?.alive?.length === rest.count) { opacity = Float32Array.from(rest.opacity.subarray(0, rest.count)); for (let i = 0; i < rest.count; i++) if (!S.alive[i]) opacity[i] = 0; }
    return { positions: rest.positions.subarray(0, rest.count * 3), count: rest.count, opacity, scale: rest.scales.subarray(0, rest.count * 3) };
  }
  if (S?.positions && S.alive?.length) {
    const n = S.alive.length, opacity = new Float32Array(n);
    for (let i = 0; i < n; i++) opacity[i] = S.alive[i] ? (S.opacity?.[i] ?? 1) : 0;
    return { positions: S.positions, count: n, opacity, scale: S.scaleXYZ || null };
  }
  return null;
}

/** Build in a worker (page stays responsive); falls back to this thread. */
export function buildShellAsync(src, opts, onProgress) {
  return new Promise((resolve, reject) => {
    let w = null;
    try { w = new Worker(new URL('./collision-worker.js', import.meta.url), { type: 'module' }); } catch (_) { w = null; }
    const local = () => { try { resolve(new CollisionShell(buildShell(src.positions, src.count, { ...opts, opacity: src.opacity, scale: src.scale }))); } catch (e) { reject(e); } };
    if (!w) return local();
    const t = setTimeout(() => { w.terminate(); local(); }, 90000);
    w.onmessage = (e) => {
      if (e.data.progress) { onProgress?.(e.data.progress); return; }
      clearTimeout(t); w.terminate();
      if (e.data.error) reject(new Error(e.data.error)); else resolve(new CollisionShell(e.data.shell));
    };
    w.onerror = () => { clearTimeout(t); w.terminate(); local(); };
    // copies: the page keeps its own arrays
    const positions = Float32Array.from(src.positions), opacity = src.opacity ? Float32Array.from(src.opacity) : null, scale = src.scale ? Float32Array.from(src.scale) : null;
    w.postMessage({ positions, count: src.count, opacity, scale, opts }, [positions.buffer, ...(opacity ? [opacity.buffer] : []), ...(scale ? [scale.buffer] : [])]);
  });
}

export class CollisionPlay {
  constructor(THREE, { mesh, camera, controls = null, dom, settings, shell, hotspots = null, onStatus = null, keys = true, keyGate = null, showKey = true } = {}) {
    this.THREE = THREE; this.mesh = mesh; this.dom = dom; this.shell = shell;
    this._cam = typeof camera === 'function' ? camera : () => camera;
    this._ctl = typeof controls === 'function' ? controls : () => controls;
    this.s = normalizeCollision(settings) || normalizeCollision({});
    this.hotspots = hotspots || (() => globalThis.FumocaHotspotPro?.getHotspots?.() || globalThis._fumocaHotspots || []);
    this.status = onStatus || (() => {});
    this.keyGate = keyGate || (() => true);
    this.showKey = showKey;
    this.balls = []; this.walking = false; this.showing = false; this.stopped = false;
    this.cameraStops = this.s.cameraStops;
    const sh = shell, up = sh.up, size = Math.hypot(...sh.dims) * sh.cell;
    this.size = size;
    const upAxis = up.findIndex(v => v !== 0);
    this.height = sh.dims[upAxis] * sh.cell;
    this.eye = Math.max(sh.cell * 3, this.height * this.s.eye);
    this.ballR = Math.max(sh.cell * 1.6, size * 0.018) * this.s.ballSize;
    this.gravity = Math.max(this.height, size * 0.5) * 2.2;
    // object scans: balls land on what the object stands on
    this.floorAt = this.s.mode === 'object' ? lowestSolid(sh, upAxis, up[upAxis]) : null;
    this.upAxis = upAxis;
    this.group = new THREE.Group(); this.group.name = 'fumoca-collision'; this.group.renderOrder = 30;
    mesh.add(this.group);
    this._inv = new THREE.Matrix4(); this._v = new THREE.Vector3();
    this._lastCam = null;
    if (this.s.edits?.length) this.applyEdits();
    this._bind(keys);
    this._raf = requestAnimationFrame(this._tick);
  }

  // ── space helpers ──
  _toLocal(v) { this.mesh.updateMatrixWorld(true); this._inv.copy(this.mesh.matrixWorld).invert(); const p = v.clone().applyMatrix4(this._inv); return [p.x, p.y, p.z]; }
  _toWorld(p) { return new this.THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(this.mesh.matrixWorld); }
  _localScale() { this.mesh.updateMatrixWorld(true); return new this.THREE.Vector3().setFromMatrixScale(this.mesh.matrixWorld).x || 1; }
  _ray(clientX, clientY) {
    const cam = this._cam(), r = this.dom.getBoundingClientRect(), T = this.THREE;
    const ndc = new T.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const rc = new T.Raycaster(); rc.setFromCamera(ndc, cam);
    const o = this._toLocal(rc.ray.origin), far = this._toLocal(rc.ray.origin.clone().add(rc.ray.direction));
    return { o, d: [far[0] - o[0], far[1] - o[1], far[2] - o[2]] };
  }
  /** What the pointer is over: { point, normal } in the splat's space, or null. */
  surfaceAt(clientX, clientY) {
    const { o, d } = this._ray(clientX, clientY);
    const h = this.shell.raycast(o, d, this.size * 4);
    if (!h) return null;
    // the voxel face normal is blocky: smooth it from the solid voxels around the hit
    const n = this._smoothNormal(h.point) || h.normal;
    return { point: h.point, normal: n };
  }
  _smoothNormal(p) {
    const c = this.shell.cell, g = [0, 0, 0];
    for (let a = 0; a < 3; a++) for (const s of [-1, 1]) {
      let k = 0; for (let t = 1; t <= 3; t++) { const q = p.slice(); q[a] += s * c * t; if (this.shell.solidAt(q)) k++; }
      g[a] -= s * k;
    }
    const L = Math.hypot(...g); return L > 0 ? g.map(v => v / L) : null;
  }

  // ── camera stops at walls ──
  _keepCamera() {
    const cam = this._cam(); if (!cam || !this.cameraStops || this._through) return;
    const cur = this._toLocal(cam.position), sh = this.shell;
    const margin = Math.max(sh.cell * 1.2, this.walking ? this.ballR : 0);
    let p = cur.slice(), moved = false;
    if (this._lastCam) {
      const d = [p[0] - this._lastCam[0], p[1] - this._lastCam[1], p[2] - this._lastCam[2]], L = Math.hypot(...d);
      if (L > 1e-9) {
        const h = sh.raycast(this._lastCam, d, L + margin);
        if (h && !sh.solidAt(this._lastCam)) { const k = Math.max(0, h.t - margin) / L; p = [this._lastCam[0] + d[0] * k, this._lastCam[1] + d[1] * k, this._lastCam[2] + d[2] * k]; moved = true; }
      }
    }
    for (let i = 0; i < 3; i++) { const r = sh.sphere(p, margin); if (!r.hit) break; p = [p[0] + r.push[0], p[1] + r.push[1], p[2] + r.push[2]]; moved = true; }
    if (moved && !sh.solidAt(p)) {
      const w = this._toWorld(p), delta = w.clone().sub(cam.position);
      cam.position.copy(w);
      void delta;
    }
    this._lastCam = sh.solidAt(p) ? this._lastCam : p;
  }

  // ── walk ──
  setWalk(on) {
    const T = this.THREE, ctl = this._ctl(), cam = this._cam();
    if (!!on === this.walking) return;
    this.walking = !!on;
    if (on) {
      if (!this.ring) {
        const r = this.eye * 0.13;
        const m = new T.Mesh(new T.RingGeometry(r * 0.8, r, 48), new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, side: T.DoubleSide, depthTest: false }));
        m.renderOrder = 40; m.visible = false; this.ring = m; this.group.add(m);
      }
      // walking drives the camera itself (no orbit, no roll): drag to look, click to go
      if (ctl) { this._ctlSave = { enabled: ctl.enabled }; ctl.enabled = false; }
      this._camUp = cam.up.clone(); cam.up.set(0, 1, 0);
      const dir = new T.Vector3(); cam.getWorldDirection(dir);
      this.yaw = Math.atan2(dir.x, dir.z); this.pitch = Math.max(-1.2, Math.min(1.2, Math.asin(Math.max(-1, Math.min(1, dir.y)))));
      // already standing inside? stay. Otherwise start where the creator set visitors to start.
      const here = this._toLocal(cam.position);
      const g = this._insideFree(here) ? this._standAt(here.map((v, i) => v - this.shell.up[i] * this.eye * 0.5)) : null;
      const start = g || this._standAt(this._seedPoint()) || this._findStand();
      // from outside, the camera flies in over the walls (no stopping on the way)
      if (start) { this.pitch = Math.min(this.pitch, 0.1); this._glide(start, 900, !g); }
      this.status('Walking: click where to go, drag to look around, scroll or W/S to step.');
    } else {
      if (this.ring) this.ring.visible = false;
      cancelAnimationFrame(this._gl);
      if (this._camUp) cam.up.copy(this._camUp);
      if (ctl) {
        const dir = new T.Vector3(); cam.getWorldDirection(dir);
        if (ctl.target) ctl.target.copy(cam.position).add(dir.multiplyScalar(this.eye * this._localScale() * 2));
        if (this._ctlSave) ctl.enabled = this._ctlSave.enabled;
        ctl.update?.();
      }
    }
    this.onChange?.();
  }
  /** Inside the scene's free space (not outside a room's walls). */
  _insideFree(p) {
    const sh = this.shell, c = sh.cellOf(p);
    if (c.some((v, a) => v < 0 || v >= sh.dims[a]) || sh.solidAt(p)) return false;
    return !!sh.ground(p, this.size) && (this.s.mode === 'outdoor' || !!sh.raycast(p, sh.up, this.size));
  }
  /** Somewhere to stand when no start point fits: the roomiest free spot near the middle. */
  _findStand() {
    const sh = this.shell;
    for (let r = 0; r < 12; r++) for (let k = 0; k < 24; k++) {
      const p = sh.origin.map((o, a) => o + sh.dims[a] * sh.cell * (0.5 + (Math.random() - 0.5) * r / 12));
      if (this._insideFree(p)) { const s = this._standAt(p); if (s) return s; }
    }
    return null;
  }
  _look() {
    const cam = this._cam(), T = this.THREE;
    const d = new T.Vector3(Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch));
    cam.lookAt(cam.position.clone().add(d));
  }
  /** Hotspot action: walk the visitor to a spot (world coordinates). */
  walkToWorld(pt) {
    const l = this._toLocal(new this.THREE.Vector3(pt[0], pt[1], pt[2]));
    if (!this.walking && this.s.mode !== 'object') this.setWalk(true);
    const n = this._smoothNormal(l) || this.shell.up;
    const spot = l.map((v, i) => v + n[i] * this.eye * 0.45);
    const to = this._standAt(spot, 0.28) || this._standAt(spot);
    if (to) { this._glide(to, 1100, !this._insideFree(this._toLocal(this._cam().position))); this.onChange?.(); return true; }
    return false;
  }
  /** Hotspot action: balls tumble out just above a spot. */
  dropBalls(pt, n = 5) {
    const l = this._toLocal(new this.THREE.Vector3(pt[0], pt[1], pt[2])), up = this.shell.up;
    for (let i = 0; i < n; i++) {
      const b = this.throwBall(); if (!b) break;
      b.p = l.map((v, k) => v + up[k] * this.ballR * (3 + i * 2.2) + (k === this.upAxis ? 0 : (Math.random() - 0.5) * this.ballR * 1.5));
      if (this.shell.solidAt(b.p)) b.p = l.map((v, k) => v + up[k] * this.ballR * (6 + i * 2.2));
      b.v = [0, 0, 0]; b.m.position.set(...b.p);
    }
    return n;
  }
  _seedPoint() { const s = this.s.seed; if (s) return s; const sh = this.shell; return sh.origin.map((o, a) => o + sh.dims[a] * sh.cell * 0.5); }
  /** Eye position standing at (or over) a local point, or null if there's no ground. */
  _standAt(p, stepUp = 0.5) {
    const up = this.shell.up, lift = p.map((v, i) => v + up[i] * this.eye * stepUp);
    const g = this.shell.ground(this.shell.solidAt(lift) ? p : lift, this.size);
    if (!g) return null;
    return g.point.map((v, i) => v + up[i] * this.eye);
  }
  _glide(toLocal, ms = 900, through = false) {
    const cam = this._cam();
    this._through = through;
    const from = cam.position.clone(), to = this._toWorld(toLocal);
    const t0 = performance.now(); cancelAnimationFrame(this._gl);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
      cam.position.lerpVectors(from, to, e);
      if (this.walking) this._look();
      this._lastCam = this._toLocal(cam.position);
      if (k < 1) this._gl = requestAnimationFrame(step); else this._through = false;
    };
    this._gl = requestAnimationFrame(step);
  }
  stepForward(d) {
    const cam = this._cam(), T = this.THREE, dir = new T.Vector3(Math.sin(this.yaw || 0), 0, Math.cos(this.yaw || 0));
    if (!this.walking) cam.getWorldDirection(dir);
    const here = this._toLocal(cam.position), ahead = this._toLocal(cam.position.clone().add(dir)), up = this.shell.up;
    let f = ahead.map((v, i) => v - here[i]); const fu = f[0] * up[0] + f[1] * up[1] + f[2] * up[2];
    f = f.map((v, i) => v - up[i] * fu); const L = Math.hypot(...f) || 1; f = f.map(v => v / L);
    // stop short of walls
    // the body is blocked too, not just the eyes: check at eye, chest and knee height
    let go = d;
    for (const k of [0, 0.45, 0.72]) {
      const from = here.map((v, i) => v - up[i] * this.eye * k);
      const hit = this.shell.raycast(from, f.map(v => v * Math.sign(d)), Math.abs(d) + this.ballR * 2);
      if (hit) go = Math.sign(d) * Math.min(Math.abs(go), Math.max(0, hit.t - this.ballR * 2));
    }
    // feet level, then a knee-high step: walking into a table doesn't climb onto it
    const feet = here.map((v, i) => v - up[i] * this.eye);
    const next = this._standAt(feet.map((v, i) => v + f[i] * go), 0.28);
    if (next) this._glide(next, 260);
  }
  _walkClick(e) {
    const hit = this.surfaceAt(e.clientX, e.clientY); if (!hit) return;
    const up = this.shell.up, n = hit.normal, dot = n[0] * up[0] + n[1] * up[1] + n[2] * up[2];
    const here = this._toLocal(this._cam().position), feet = here.map((v, i) => v - up[i] * this.eye);
    const rise = (hit.point[0] - feet[0]) * up[0] + (hit.point[1] - feet[1]) * up[1] + (hit.point[2] - feet[2]) * up[2];
    let to = null;
    // the floor (about where your feet are): walk onto it
    if (dot > 0.55 && Math.abs(rise) < this.eye * 0.3) to = this._standAt(hit.point, 0.28);
    // a table, a wall, a sofa: walk up to it and stop in front
    if (!to) {
      const toward = here.map((v, i) => v - hit.point[i]), tu = toward[0] * up[0] + toward[1] * up[1] + toward[2] * up[2];
      let h = toward.map((v, i) => v - up[i] * tu); const L = Math.hypot(...h) || 1; h = h.map(v => v / L);
      const base = hit.point.map((v, i) => v - up[i] * rise);   // straight down to feet level
      for (const back of [0.45, 0.8, 1.2, 1.8]) {
        const spot = base.map((v, i) => v + h[i] * this.eye * back);
        const t = this._standAt(spot, 0.28);
        if (t && !this.shell.solidAt(t)) { to = t; break; }
      }
    }
    if (to) this._glide(to);
  }
  _ringAt(e) {
    if (!this.ring) return;
    const hit = this.surfaceAt(e.clientX, e.clientY);
    if (!hit) { this.ring.visible = false; return; }
    const T = this.THREE, n = new T.Vector3(...hit.normal);
    this.ring.position.set(...hit.point.map((v, i) => v + hit.normal[i] * this.shell.cell * 0.4));
    this.ring.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), n);
    this.ring.visible = true;
  }

  // ── balls ──
  throwBall(e = null) {
    const T = this.THREE, cam = this._cam(); if (!cam) return null;
    let dirW = new T.Vector3();
    if (e && Number.isFinite(e.clientX)) {
      const r = this.dom.getBoundingClientRect(), rc = new T.Raycaster();
      rc.setFromCamera(new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), cam);
      dirW.copy(rc.ray.direction);
    } else cam.getWorldDirection(dirW);
    const o = this._toLocal(cam.position), f = this._toLocal(cam.position.clone().add(dirW));
    let d = f.map((v, i) => v - o[i]); const L = Math.hypot(...d) || 1; d = d.map(v => v / L);
    const up = this.shell.up, speed = Math.max(this.size * 0.55, Math.sqrt(this.gravity * this.size * 0.6));
    let p = o.map((v, i) => v + d[i] * this.ballR * 2.5);
    if (this.shell.solidAt(p)) p = o;
    const v = d.map((x, i) => x * speed + up[i] * speed * 0.12);
    const color = PALETTE[this.balls.length % PALETTE.length];
    const m = new T.Mesh(new T.SphereGeometry(this.ballR, 24, 16), matcap(T, color));
    m.position.set(...p); m.renderOrder = 31; this.group.add(m);
    this._blobTex = this._blobTex || blobTexture(T);
    const sh = new T.Mesh(new T.CircleGeometry(this.ballR * 1.25, 24), new T.MeshBasicMaterial({ map: this._blobTex, transparent: true, depthWrite: false }));
    sh.renderOrder = 29; this.group.add(sh);
    const ball = { p, v, m, shadow: sh, rest: 0, born: performance.now(), lastHit: {} };
    this.balls.push(ball);
    while (this.balls.length > 40) this._drop(this.balls.shift());
    return ball;
  }
  _drop(b) { this.group.remove(b.m); this.group.remove(b.shadow); b.m.geometry.dispose(); b.m.material.dispose(); b.shadow.geometry.dispose(); b.shadow.material.dispose(); }
  clearBalls() { for (const b of this.balls) this._drop(b); this.balls = []; }

  _physics(dt) {
    const sh = this.shell, up = sh.up, g = this.gravity, R = this.ballR, e = this.s.bounce;
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    for (let s = 0; s < steps; s++) {
      for (const b of this.balls) {
        if (b.rest > 0.6) continue;   // asleep
        for (let i = 0; i < 3; i++) { b.v[i] -= up[i] * g * h; b.p[i] += b.v[i] * h; }
        let touching = false;
        for (let it = 0; it < 3; it++) {
          const r = sh.sphere(b.p, R); if (!r.hit) break;
          touching = true;
          for (let i = 0; i < 3; i++) b.p[i] += r.push[i];
          this._bounce(b, r.normal, e);
        }
        if (this.floorAt !== null) {
          const a = this.upAxis, sgn = up[a], gap = (b.p[a] - this.floorAt) * sgn - R;
          if (gap < 0) { b.p[a] -= gap * sgn; touching = true; this._bounce(b, up, e); }
        }
        if (touching) {
          // rolling friction
          const f = Math.max(0, 1 - 2.2 * h);
          for (let i = 0; i < 3; i++) b.v[i] *= f;
        }
        b.touching = touching;
      }
      // balls knock into each other
      for (let i = 0; i < this.balls.length; i++) for (let j = i + 1; j < this.balls.length; j++) {
        const A = this.balls[i], B = this.balls[j];
        const d = [B.p[0] - A.p[0], B.p[1] - A.p[1], B.p[2] - A.p[2]], L = Math.hypot(...d);
        if (L >= 2 * R || L < 1e-9) continue;
        const n = d.map(v => v / L), pen = 2 * R - L;
        for (let k = 0; k < 3; k++) { A.p[k] -= n[k] * pen / 2; B.p[k] += n[k] * pen / 2; }
        const rv = (B.v[0] - A.v[0]) * n[0] + (B.v[1] - A.v[1]) * n[1] + (B.v[2] - A.v[2]) * n[2];
        if (rv < 0) { const imp = -(1 + e) * rv / 2; for (let k = 0; k < 3; k++) { A.v[k] -= imp * n[k]; B.v[k] += imp * n[k]; } A.rest = B.rest = 0; }
      }
    }
    const now = performance.now();
    for (const b of [...this.balls]) {
      const sp = Math.hypot(...b.v);
      b.rest = b.touching && sp < this.size * 0.01 ? b.rest + dt : 0;
      if (b.rest > 0.6) b.v = [0, 0, 0];
      // fell out of the world
      const a = this.upAxis;
      if ((b.p[a] - this.shell.origin[a]) * up[a] < -this.size * 2 || (up[a] < 0 && b.p[a] > this.shell.origin[a] + this.size * 3)) { this._drop(b); this.balls.splice(this.balls.indexOf(b), 1); continue; }
      b.m.position.set(...b.p);
      // spin with the roll
      if (sp > 1e-6) { b.m.rotation.x += b.v[2] / R * dt; b.m.rotation.z -= b.v[0] / R * dt; }
      // soft shadow on what's below
      const gr = sh.ground(b.p, this.size) || (this.floorAt !== null ? { point: b.p.map((v, i) => (i === this.upAxis ? this.floorAt : v)), normal: up } : null);
      if (gr) {
        const T = this.THREE, height = Math.hypot(...gr.point.map((v, i) => v - b.p[i]));
        b.shadow.visible = true;
        b.shadow.position.set(...gr.point.map((v, i) => v + up[i] * sh.cell * 0.15));
        b.shadow.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), new T.Vector3(...up));
        b.shadow.material.opacity = Math.max(0, 1 - height / (this.height * 0.5 + 1e-6));
        b.shadow.scale.setScalar(1 + height / (R * 8));
      } else b.shadow.visible = false;
      this._pressButtons(b, now);
    }
  }
  _bounce(b, n, e) {
    const vn = b.v[0] * n[0] + b.v[1] * n[1] + b.v[2] * n[2];
    if (vn >= 0) return;
    const k = Math.abs(vn) < this.size * 0.02 ? 1 : 1 + e;   // tiny hits don't jitter
    for (let i = 0; i < 3; i++) b.v[i] -= k * vn * n[i];
  }
  /** A ball hitting a "press button" hotspot presses it. */
  _pressButtons(b, now) {
    const list = this.hotspots(); if (!list?.length) return;
    const reach = this.ballR + this.shell.cell * 3, sp = Math.hypot(...b.v);
    if (sp < this.size * 0.03) return;
    for (const h of list) {
      if (h.reaction !== 'press' || ![h.wx, h.wy, h.wz].every(v => Number.isFinite(+v))) continue;
      if (now - (b.lastHit[h.id] || 0) < 1200 || now - (this._pressedAt?.[h.id] || 0) < 600) continue;
      const p = this._toLocal(new this.THREE.Vector3(+h.wx, +h.wy, +h.wz));
      if (Math.hypot(p[0] - b.p[0], p[1] - b.p[1], p[2] - b.p[2]) > reach) continue;
      b.lastHit[h.id] = now; (this._pressedAt ||= {})[h.id] = now;
      globalThis.FumocaHotspotPro?.activate?.(h.id);
      globalThis.dispatchEvent?.(new CustomEvent('fumoca:ballPressed', { detail: { id: h.id } }));
    }
  }

  // ── hand-made walls: add or carve voxels (saved, replayed after every build) ──
  /** Fill (add) or clear (remove) a ball of voxels at a point of the scan's space. */
  editAt(p, op, r = 2) {
    const sh = this.shell, [cx, cy, cz] = sh.cellOf(p), v = op === 'add' ? 1 : 0;
    let n = 0;
    for (let z = cz - r; z <= cz + r; z++) for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2 > r * r + 0.5) continue;
      const k = sh._k(x, y, z); if (k < 0 || sh.solid[k] === v) continue;
      sh.solid[k] = v; n++;
    }
    sh.solidCount += op === 'add' ? n : -n;
    if (this.vox) { this.group.remove(this.vox); this.vox.geometry.dispose(); this.vox.material.dispose(); this.vox = null; if (this.showing) this.setShow(true); }
    return n;
  }
  applyEdits(list = this.s.edits) { for (const e of list || []) this.editAt(e.p, e.op, e.r); }

  // ── show the voxels (V) ──
  setShow(on) {
    this.showing = !!on;
    if (on && !this.vox) {
      const T = this.THREE, f = this.shell.faces(250000), geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(f, 3));
      geo.computeVertexNormals();
      const col = new Float32Array(f.length), nrm = geo.attributes.normal.array;
      for (let i = 0; i < col.length; i += 3) { const s = 0.55 + 0.45 * Math.abs(nrm[i + 1]) - 0.15 * Math.abs(nrm[i]); col[i] = 0.78 * s; col[i + 1] = 1 * s; col[i + 2] = 0.1 * s; }
      geo.setAttribute('color', new T.BufferAttribute(col, 3));
      this.vox = new T.Mesh(geo, new T.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: this.s.mode === 'object' ? 0.55 : 0.32, depthWrite: false, side: T.FrontSide }));
      this.vox.renderOrder = 28; this.group.add(this.vox);
    }
    if (this.vox) this.vox.visible = this.showing;
  }

  // ── loop & input ──
  _tick = (now) => {
    if (this.stopped) return;
    const dt = Math.min(0.1, (now - (this._t || now)) / 1000); this._t = now;
    this._keepCamera();
    if (this.balls.length) this._physics(dt);
    this._raf = requestAnimationFrame(this._tick);
  };
  _bind(keys) {
    const el = this.dom;
    let down = null;
    const inView = (e) => { const r = el.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom && !e.target?.closest?.('button, input, select, textarea, a, label, .hotspot-marker, .section, .panel-body, [role=dialog], .fumoca-solid-bar'); };
    this._onDown = (e) => {
      if (e.button !== 0 || !inView(e)) return;
      down = { x: e.clientX, y: e.clientY, yaw: this.yaw, pitch: this.pitch, moved: 0 };
      if (this.walking) { e.preventDefault(); e.stopPropagation(); }
    };
    this._onUp = (e) => {
      if (!down) return; const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y); down = null;
      if (moved > 6 || !inView(e)) return;
      if (this.ballMode) this.throwBall(e);
      else if (this.walking) this._walkClick(e);
    };
    this._onMove = (e) => {
      if (!this.walking) return;
      if (down) {
        // drag to look around (like turning your head)
        const dx = e.clientX - down.x, dy = e.clientY - down.y;
        if (Math.hypot(dx, dy) > 4) { this.yaw = down.yaw + dx * 0.005; this.pitch = Math.max(-1.35, Math.min(1.35, down.pitch + dy * 0.005)); this._look(); if (this.ring) this.ring.visible = false; }
      } else if (inView(e)) this._ringAt(e);
    };
    this._onWheel = (e) => { if (!this.walking || !inView(e)) return; e.preventDefault(); this.stepForward(-Math.sign(e.deltaY) * this.eye * 0.35); };
    this._onCtl = () => this._keepCamera();
    this._onKey = (e) => {
      if (/input|textarea|select/i.test(e.target?.tagName || '') || e.target?.isContentEditable || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      // Studio has its own one-letter tools: only take keys when allowed (or while walking)
      if (!this.walking && !this.keyGate()) return;
      if (k === 'v' && this.showKey) { this._flash = false; this.setShow(!this.showing); this.onChange?.(); }
      else if (k === 'b' && this.s.balls) this.throwBall();
      else if (this.walking && (k === 'w' || e.key === 'ArrowUp')) this.stepForward(this.eye * 0.3);
      else if (this.walking && (k === 's' || e.key === 'ArrowDown')) this.stepForward(-this.eye * 0.3);
      else if (this.walking && (k === 'a' || e.key === 'ArrowLeft')) { this.yaw += 0.12; this._look(); }
      else if (this.walking && (k === 'd' || e.key === 'ArrowRight')) { this.yaw -= 0.12; this._look(); }
      else return;
      e.preventDefault(); e.stopImmediatePropagation();
    };
    globalThis.addEventListener('pointerdown', this._onDown, true);
    globalThis.addEventListener('pointerup', this._onUp, true);
    globalThis.addEventListener('pointermove', this._onMove);
    el.addEventListener('wheel', this._onWheel, { passive: false });
    if (keys) globalThis.addEventListener('keydown', this._onKey, true);
    this._ctl()?.addEventListener?.('change', this._onCtl);
  }
  dispose() {
    this.stopped = true; cancelAnimationFrame(this._raf); cancelAnimationFrame(this._gl);
    if (this.walking) this.setWalk(false);
    globalThis.removeEventListener('pointerdown', this._onDown, true);
    globalThis.removeEventListener('pointerup', this._onUp, true);
    globalThis.removeEventListener('pointermove', this._onMove);
    this.dom.removeEventListener('wheel', this._onWheel);
    globalThis.removeEventListener('keydown', this._onKey, true);
    this._ctl()?.removeEventListener?.('change', this._onCtl);
    this.clearBalls();
    this.mesh.remove(this.group);
    this.vox?.geometry.dispose();
  }
}

/** The visitor's play bar: Walk · Throw a ball · Clear (only what the scene allows). */
export function mountSolidBar(play, host = document.body, { bottom = 18 } = {}) {
  if (globalThis.innerWidth < 640) bottom += 56;   // phones: clear the page's own bottom buttons
  const bar = document.createElement('div');
  bar.className = 'fumoca-solid-bar';
  bar.style.cssText = `position:fixed;left:max(12px, env(safe-area-inset-left));bottom:calc(${bottom}px + env(safe-area-inset-bottom));z-index:60;display:flex;gap:6px;padding:6px;border-radius:999px;background:rgba(10,12,14,.72);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.12);font:600 12px/1 system-ui,sans-serif;`;
  const btn = (id, label, title) => `<button type="button" data-solid="${id}" title="${title}" style="all:unset;cursor:pointer;padding:8px 12px;border-radius:999px;color:#fff;background:rgba(255,255,255,.06)">${label}</button>`;
  bar.innerHTML = [
    play.s.walk ? btn('walk', '🚶 Walk', 'Walk around: click where to go, drag to look, scroll to step') : '',
    play.s.balls ? btn('ball', '⚽ Throw balls', 'Click anywhere to throw a ball (or press B)') : '',
    play.s.balls ? btn('clear', '✕', 'Clear the balls') : '',
  ].join('');
  if (!bar.innerHTML) return null;
  const sync = () => bar.querySelectorAll('[data-solid]').forEach(b => {
    const on = (b.dataset.solid === 'walk' && play.walking) || (b.dataset.solid === 'ball' && play.ballMode);
    b.style.background = on ? '#c8ff00' : 'rgba(255,255,255,.06)'; b.style.color = on ? '#111' : '#fff';
  });
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-solid]'); if (!b) return;
    e.stopPropagation();
    if (b.dataset.solid === 'walk') play.setWalk(!play.walking);
    if (b.dataset.solid === 'ball') play.ballMode = !play.ballMode;
    if (b.dataset.solid === 'clear') play.clearBalls();
    sync();
  });
  host.appendChild(bar); sync();
  play._bar = bar;
  const d = play.dispose.bind(play); play.dispose = () => { bar.remove(); d(); };
  return bar;
}
