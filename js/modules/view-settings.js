/**
 * How a published splat is viewed — for websites and embeds.
 *
 *   startView   exact camera position / target / up saved from Studio
 *   zoom        closest and farthest zoom as multiples of the start
 *               distance (no more endless zoom into or away from the model)
 *   lockZoom / lockRotate / allowPan
 *   fixed       nothing moves unless spin is on: a steady view for websites
 *   spin        turntable speed in degrees per second (0 = off), pauses
 *               while someone drags and resumes after they let go
 *
 * Works with OrbitControls and TrackballControls. URL parameters override
 * saved settings for embeds: ?spin=12&lock=1&zoomMin=0.6&zoomMax=2.5&fixed=1
 */

const num = (v, lo, hi, d) => (Number.isFinite(+v) && v !== '' && v !== null ? Math.min(hi, Math.max(lo, +v)) : d);
const vec = (v) => (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.map(Number) : null);

export const DEFAULT_VIEW = Object.freeze({
  version: 1, startView: null, zoomMin: 0.35, zoomMax: 3, lockZoom: false, lockRotate: false,
  allowPan: false, fixed: false, spin: 0, fitScreens: true,
});

export function normalizeViewSettings(input) {
  if (!input || typeof input !== 'object') return null;
  const sv = input.startView;
  const startView = sv && vec(sv.position) && vec(sv.target)
    ? { position: vec(sv.position), target: vec(sv.target), up: vec(sv.up) || [0, 1, 0], fov: num(sv.fov, 10, 120, null), aspect: num(sv.aspect, 0.2, 5, null) }
    : null;
  let zoomMin = num(input.zoomMin, 0.02, 1, DEFAULT_VIEW.zoomMin);
  let zoomMax = num(input.zoomMax, 1, 50, DEFAULT_VIEW.zoomMax);
  if (zoomMin > zoomMax) [zoomMin, zoomMax] = [zoomMax, zoomMin];
  return {
    version: 1, startView, zoomMin, zoomMax,
    lockZoom: !!input.lockZoom, lockRotate: !!input.lockRotate, allowPan: !!input.allowPan,
    fixed: !!input.fixed, spin: num(input.spin, -180, 180, 0),
    fitScreens: input.fitScreens !== false,
  };
}

/**
 * How much farther back the camera goes on a narrower screen (a phone held
 * upright) so the subject still fits side to side, as it did where it was
 * framed. Wider screens keep the framing (they just show more around it).
 */
export function fitFactor(framedAspect, screenAspect) {
  if (!(framedAspect > 0) || !(screenAspect > 0)) return 1;
  return Math.max(1, framedAspect / screenAspect);
}

/**
 * The distance at which a box (the subject) just fits the screen, looking at
 * `target` from direction `back` (unit, target → camera), for a vertical lens
 * `fovDeg` and screen shape `aspect`. Works on any screen: tall phones, wide
 * desktops, square embeds.
 */
export function boxFitDistance(box, target, back, up, fovDeg, aspect, pad = 1.08) {
  const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const f = norm(back.map(v => -v));                       // looking direction
  let r = norm(cross(f, up)); if (!Number.isFinite(r[0]) || Math.hypot(...cross(f, up)) < 1e-6) r = norm(cross(f, [0, 0, 1]));
  const u = cross(r, f);
  const tv = Math.tan((fovDeg * Math.PI / 180) / 2), th = tv * aspect;
  let need = 0;
  for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) {
    const p = [x - target[0], y - target[1], z - target[2]];
    const toward = dot(p, back);                            // how far this corner sticks out toward the camera
    need = Math.max(need, toward + Math.abs(dot(p, r)) * pad / th, toward + Math.abs(dot(p, u)) * pad / tv);
  }
  return need;
}

/** Embed / website overrides from the page URL. */
export function viewSettingsFromUrl(search, base = null) {
  const q = new URLSearchParams(search || '');
  const keys = ['spin', 'lock', 'fixed', 'zoomMin', 'zoomMax', 'pan', 'lockZoom', 'lockRotate'];
  if (!keys.some(k => q.has(k))) return base;
  const out = { ...(base || DEFAULT_VIEW) };
  if (q.has('spin')) out.spin = +q.get('spin');
  if (q.has('zoomMin')) out.zoomMin = +q.get('zoomMin');
  if (q.has('zoomMax')) out.zoomMax = +q.get('zoomMax');
  const flag = (k) => ['1', 'true', 'yes', ''].includes(String(q.get(k)).toLowerCase());
  if (q.has('lock')) { out.lockZoom = out.lockRotate = flag('lock'); }
  if (q.has('lockZoom')) out.lockZoom = flag('lockZoom');
  if (q.has('lockRotate')) out.lockRotate = flag('lockRotate');
  if (q.has('pan')) out.allowPan = flag('pan');
  if (q.has('fixed')) out.fixed = flag('fixed');
  return normalizeViewSettings(out);
}

export function captureView(camera, controls) {
  const t = controls?.target || { x: 0, y: 0, z: 0 };
  return {
    position: [camera.position.x, camera.position.y, camera.position.z],
    target: [t.x, t.y, t.z],
    up: [camera.up.x, camera.up.y, camera.up.z],
    fov: camera.fov,
    aspect: camera.aspect || null,   // the screen shape it was framed on
  };
}

function setControlFlags(controls, s) {
  const zoomOn = !(s.lockZoom || s.fixed), rotateOn = !(s.lockRotate || s.fixed), panOn = s.allowPan && !s.fixed;
  if ('enableZoom' in controls) controls.enableZoom = zoomOn;
  if ('enableRotate' in controls) controls.enableRotate = rotateOn;
  if ('enablePan' in controls) controls.enablePan = panOn;
  if ('noZoom' in controls) controls.noZoom = !zoomOn;
  if ('noRotate' in controls) controls.noRotate = !rotateOn;
  if ('noPan' in controls) controls.noPan = !panOn;
  if ('noRoll' in controls) controls.noRoll = !rotateOn;
  // The published (Spark) viewer starts with pan speed 0, so "Allow panning"
  // did nothing there: give it the usual speed when the owner turns it on.
  if (panOn && 'panSpeed' in controls && !(controls.panSpeed > 0)) controls.panSpeed = PAN_SPEED;
}

/** TrackballControls' own default pan speed. */
export const PAN_SPEED = 0.3;

export class ViewController {
  constructor(THREE, camera, controls, settings, { domElement = null, getControls = null, getCamera = null } = {}) {
    this.THREE = THREE; this.camera = camera; this.controls = controls;
    this.getControls = getControls; this.getCamera = getCamera;
    this.dom = domElement || controls?.domElement || null;
    this.s = normalizeViewSettings(settings) || { ...DEFAULT_VIEW };
    this.raf = 0; this.idleUntil = 0;
    this._down = () => { this.idleUntil = Infinity; };
    this._up = () => { this.idleUntil = performance.now() + 2500; };
    this.dom?.addEventListener?.('pointerdown', this._down);
    this.dom?.addEventListener?.('wheel', this._up, { passive: true });
    globalThis.addEventListener?.('pointerup', this._up);
  }

  apply() {
    const { camera, controls, s, THREE } = this;
    if (!camera || !controls) return false;
    if (s.startView) {
      camera.position.set(...s.startView.position);
      camera.up.set(...s.startView.up);
      controls.target?.set?.(...s.startView.target);
      if (s.startView.fov && camera.fov !== undefined) { camera.fov = s.startView.fov; camera.updateProjectionMatrix?.(); }
      camera.lookAt(new THREE.Vector3(...s.startView.target));
    }
    const target = controls.target || new THREE.Vector3();
    this._fit = this._fitFor(camera.aspect);
    if (this._fit !== 1) camera.position.sub(target).multiplyScalar(this._fit).add(target);
    this._aspect = camera.aspect;
    const dist = camera.position.distanceTo(target) || 1;
    this.startDistance = dist;
    controls.minDistance = dist * s.zoomMin;
    controls.maxDistance = dist * s.zoomMax;
    setControlFlags(controls, s);
    controls.update?.();
    // keep other code from undoing the framing / limits (see viewer fitSubjectInView)
    globalThis._fumocaViewSettings = { ...s, minDistance: controls.minDistance, maxDistance: controls.maxDistance };
    this.startSpin();
    this.startGuard();
    return true;
  }

  /**
   * Keep what the owner set, whatever else runs on the page: re-fits,
   * poster mode, camera-mode buttons, full-screen inspect or a controls swap
   * (orbit → trackball) must never unlock zoom / rotation or lift the limits.
   */
  enforce() {
    const nc = this.getControls?.(), cam = this.getCamera?.();
    if (cam && cam !== this.camera) this.camera = cam;
    if (nc && nc !== this.controls) {
      this.controls = nc;
      if (this.s.startView) nc.target?.set?.(...this.s.startView.target);
    }
    const c = this.controls, s = this.s;
    if (!c || !this.startDistance) return false;
    let changed = false;
    // the screen changed shape (phone turned, window resized): keep it fitting
    if (s.fitScreens && s.startView?.aspect && this.camera?.aspect && (this.camera.aspect !== this._aspect || this._boxKey !== globalThis._fumocaSubjectBox?.key)) {
      const f = this._fitFor(this.camera.aspect), k = f / (this._fit || 1);
      this._aspect = this.camera.aspect;
      if (Math.abs(k - 1) > 1e-6 && c.target) {
        this.startDistance *= k; this._fit = f;
        this.camera.position.sub(c.target).multiplyScalar(k).add(c.target);
        changed = true;
      }
    }
    const zoomOn = !(s.lockZoom || s.fixed), rotateOn = !(s.lockRotate || s.fixed), panOn = s.allowPan && !s.fixed;
    const want = { enableZoom: zoomOn, enableRotate: rotateOn, enablePan: panOn, noZoom: !zoomOn, noRotate: !rotateOn, noPan: !panOn, noRoll: !rotateOn };
    for (const [k, v] of Object.entries(want)) if (k in c && c[k] !== v) { c[k] = v; changed = true; }
    if (panOn && 'panSpeed' in c && !(c.panSpeed > 0)) { c.panSpeed = PAN_SPEED; changed = true; }
    // The owner's own steps, hotspots and tours may fly closer or farther than
    // the visitor's zoom range: a camera move made while nobody is touching
    // the screen is kept, and the range widens to hold it (otherwise the
    // controls would snap it back and the steps could never arrive).
    this._watch(c);
    let lo = this.startDistance * s.zoomMin, hi = this.startDistance * s.zoomMax;
    const d = c.target && this.camera?.position ? this.camera.position.distanceTo(c.target) : NaN;
    if (!this._touching && Number.isFinite(d) && (d < lo * 0.999 || d > hi * 1.001)) this._flown = d;
    if (Number.isFinite(this._flown)) { lo = Math.min(lo, this._flown); hi = Math.max(hi, this._flown); }
    if ('minDistance' in c && c.minDistance !== lo) { c.minDistance = lo; changed = true; }
    if ('maxDistance' in c && c.maxDistance !== hi) { c.maxDistance = hi; changed = true; }
    if (changed) c.update?.();
    return changed;
  }

  /**
   * How much to move back (>1) or in (<1) so the subject fills this screen the
   * way it filled the screen it was framed on. Uses the subject's real size
   * when known (so a wide cap on a tall phone isn't lost, and a phone framing
   * isn't tiny on a desktop); otherwise the plain width rule.
   */
  _fitFor(aspect) {
    const s = this.s, sv = s.startView;
    if (!s.fitScreens || !sv?.aspect || !(aspect > 0)) return 1;
    const box = globalThis._fumocaSubjectBox;
    this._boxKey = box?.key;
    if (!box) return fitFactor(sv.aspect, aspect);
    const back = [sv.position[0] - sv.target[0], sv.position[1] - sv.target[1], sv.position[2] - sv.target[2]];
    const dist = Math.hypot(...back); if (!(dist > 0)) return 1;
    const b = back.map(v => v / dist), fov = sv.fov || this.camera?.fov || 50;
    const was = boxFitDistance(box, sv.target, b, sv.up, fov, sv.aspect), now = boxFitDistance(box, sv.target, b, sv.up, fov, aspect);
    if (!(was > 0) || !(now > 0)) return fitFactor(sv.aspect, aspect);
    // the creator's own closeness (tight, loose) carried over, measured against a perfect fit
    return Math.min(4, Math.max(0.5, now / was));
  }

  /** Know when a visitor is touching the controls (vs. a scripted camera move). */
  _watch(c) {
    if (this._watched === c || typeof c.addEventListener !== 'function') return;
    this._watched = c;
    c.addEventListener('start', () => { this._touching = true; });
    c.addEventListener('end', () => { this._touching = false; });
  }

  startGuard() {
    cancelAnimationFrame(this.guardRaf);
    const tick = () => { this.guardRaf = requestAnimationFrame(tick); try { this.enforce(); } catch (_) {} };
    this.guardRaf = requestAnimationFrame(tick);
  }

  startSpin() {
    cancelAnimationFrame(this.raf);
    if (!this.s.spin) return;
    const { THREE } = this;
    const axis = new THREE.Vector3(), offset = new THREE.Vector3();
    let last = performance.now();
    const tick = (now) => {
      this.raf = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (now < this.idleUntil) return;
      const target = this.controls.target;
      axis.copy(this.camera.up).normalize();
      offset.copy(this.camera.position).sub(target).applyAxisAngle(axis, (this.s.spin * Math.PI / 180) * dt);
      this.camera.position.copy(target).add(offset);
      this.camera.lookAt(target);
    };
    this.raf = requestAnimationFrame(tick);
  }

  update(settings) {
    this.s = normalizeViewSettings(settings) || this.s;
    this.apply();
  }

  dispose() {
    cancelAnimationFrame(this.raf); cancelAnimationFrame(this.guardRaf);
    this.dom?.removeEventListener?.('pointerdown', this._down);
    this.dom?.removeEventListener?.('wheel', this._up);
    globalThis.removeEventListener?.('pointerup', this._up);
  }
}
