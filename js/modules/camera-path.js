/**
 * The camera's path: where the capture camera went (or any path you record),
 * drawn in the scene as a line with small pyramid cameras along it and one
 * camera travelling the path — like the camera-path shots in reconstruction
 * videos. Also flies the view along it.
 *
 * Reads the poses that reconstruction tools write:
 *   cameras.json    (3D Gaussian Splatting: position + rotation matrix per photo)
 *   transforms.json (Nerfstudio / instant-ngp: 4×4 camera-to-world, OpenGL)
 *   images.txt      (COLMAP: quaternion + translation, world-to-camera)
 *
 * Saved as meta.present.cameraPath: { poses: [{ p:[3], q:[4] }], show, animate, frustums, speed }
 * Poses in the scan's own space (camera looks down its −Z, OpenGL style).
 */
const fin = (v) => Number.isFinite(+v);

export function normalizeCameraPath(c) {
  if (!c || typeof c !== 'object' || !Array.isArray(c.poses)) return null;
  const poses = c.poses.filter(p => Array.isArray(p?.p) && p.p.length === 3 && p.p.every(fin) && Array.isArray(p.q) && p.q.length === 4 && p.q.every(fin))
    .slice(0, 4000).map(p => ({ p: p.p.map(Number), q: p.q.map(Number) }));
  if (poses.length < 2) return null;
  return {
    poses, show: c.show !== false, animate: c.animate !== false, frustums: c.frustums !== false,
    speed: fin(c.speed) ? Math.min(4, Math.max(0.1, +c.speed)) : 1,
  };
}

// rotation matrix (rows) → quaternion [x, y, z, w]
function matToQuat(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m, tr = a + e + i;
  let x, y, z, w;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; w = s / 4; x = (h - f) / s; y = (c - g) / s; z = (d - b) / s; }
  else if (a > e && a > i) { const s = Math.sqrt(1 + a - e - i) * 2; w = (h - f) / s; x = s / 4; y = (b + d) / s; z = (c + g) / s; }
  else if (e > i) { const s = Math.sqrt(1 + e - a - i) * 2; w = (c - g) / s; x = (b + d) / s; y = s / 4; z = (f + h) / s; }
  else { const s = Math.sqrt(1 + i - a - e) * 2; w = (d - b) / s; x = (c + g) / s; y = (f + h) / s; z = s / 4; }
  return [x, y, z, w];
}
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
/** Rotate vector v by quaternion q [x,y,z,w]. */
function rotate(q, v) {
  const [x, y, z, w] = q, [vx, vy, vz] = v;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx];
}
// OpenCV camera (looks +Z, y down) → OpenGL camera (looks −Z, y up): turn 180° about X
const CV_TO_GL = [1, 0, 0, 0];

/** Parse any of the three formats into poses (sorted by image name when there is one). */
export function parseCameraFile(text, name = '') {
  const out = [];
  const trimmed = String(text).trim();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const j = JSON.parse(trimmed);
    if (Array.isArray(j)) {   // 3DGS cameras.json: rotation = camera-to-world (OpenCV)
      for (const c of j) if (Array.isArray(c.position) && Array.isArray(c.rotation)) out.push({ name: c.img_name || '', p: c.position.map(Number), q: qmul(matToQuat(c.rotation), CV_TO_GL) });
    } else if (Array.isArray(j.frames)) {   // nerfstudio transforms.json: camera-to-world (OpenGL)
      for (const f of j.frames) {
        const M = f.transform_matrix; if (!Array.isArray(M) || M.length < 3) continue;
        out.push({ name: f.file_path || '', p: [M[0][3], M[1][3], M[2][3]].map(Number), q: matToQuat([M[0].slice(0, 3), M[1].slice(0, 3), M[2].slice(0, 3)]) });
      }
    }
  } else {   // COLMAP images.txt: IMAGE_ID QW QX QY QZ TX TY TZ CAMERA_ID NAME, then a 2D points line
    // image lines and their 2D-point lines alternate (a point line may be empty)
    const lines = String(text).split(/\r?\n/).filter(l => !l.startsWith('#'));
    while (lines.length && !lines[0].trim()) lines.shift();
    for (let k = 0; k < lines.length; k += 2) {
      const t = lines[k].trim().split(/\s+/); if (t.length < 10) continue;
      const [qw, qx, qy, qz, tx, ty, tz] = t.slice(1, 8).map(Number);
      // world-to-camera R,t → camera centre −Rᵀt, orientation Rᵀ
      const qi = [-qx, -qy, -qz, qw];
      const R = (v) => rotate(qi, v);
      const cpos = R([tx, ty, tz]).map(v => -v);
      out.push({ name: t.slice(9).join(' '), p: cpos, q: qmul(qi, CV_TO_GL) });
    }
  }
  if (out.some(o => o.name)) out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return out.map(({ p, q }) => { const l = Math.hypot(...q) || 1; return { p, q: q.map(v => v / l) }; });
}

/** Path drawn in the scene: line, sample pyramids, a travelling camera. */
export class CameraPathView {
  constructor(THREE, parent, data) {
    this.T = THREE; this.parent = parent;
    this.group = new THREE.Group(); this.group.name = 'fumoca-camera-path'; this.group.renderOrder = 50;
    parent.add(this.group);
    this.set(data);
    const tick = (now) => { if (this.dead) return; this._tick(now); this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }
  _pyramid(size, color, opacity) {
    const T = this.T, w = size * 0.6, h = size * 0.4, d = size;
    const v = [[0, 0, 0], [-w, -h, -d], [w, -h, -d], [w, h, -d], [-w, h, -d]];
    const e = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [2, 3], [3, 4], [4, 1]];
    const pts = []; for (const [a, b] of e) pts.push(...v[a], ...v[b]);
    // a little "up" tick on the top edge, so you can see which way is up
    pts.push(-w * 0.3, h, -d, 0, h * 1.5, -d, 0, h * 1.5, -d, w * 0.3, h, -d);
    const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
    const m = new T.LineSegments(g, new T.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false }));
    m.renderOrder = 51;
    return m;
  }
  set(data) {
    const T = this.T, d = normalizeCameraPath(data);
    for (const o of [...this.group.children]) { this.group.remove(o); o.geometry?.dispose?.(); o.material?.dispose?.(); }
    this.d = d; this.mover = null;
    if (!d) return;
    const P = d.poses.map(p => new T.Vector3(...p.p));
    // path length → sizes
    let len = 0; for (let i = 1; i < P.length; i++) len += P[i].distanceTo(P[i - 1]);
    const box = new T.Box3().setFromPoints(P), span = box.getSize(new T.Vector3()).length() || len || 1;
    this.size = span * 0.035;
    this.curve = new T.CatmullRomCurve3(P, false, 'centripetal');
    const pts = this.curve.getPoints(Math.min(2000, P.length * 8));
    const line = new T.Line(new T.BufferGeometry().setFromPoints(pts), new T.LineBasicMaterial({ color: 0xc8ff00, transparent: true, opacity: 0.9, depthTest: false }));
    line.renderOrder = 50; this.group.add(line);
    if (d.frustums) {
      const every = Math.max(1, Math.round(P.length / 24));
      for (let i = 0; i < P.length; i += every) {
        const f = this._pyramid(this.size * 0.7, 0xffffff, 0.35);
        f.position.copy(P[i]); f.quaternion.set(...d.poses[i].q); this.group.add(f);
      }
    }
    if (d.animate) {
      this.mover = this._pyramid(this.size, 0xc8ff00, 1);
      this.group.add(this.mover);
    }
    this.qs = d.poses.map(p => new T.Quaternion(...p.q));
    this.group.visible = d.show;
    this.t0 = performance.now();
  }
  /** Pose at u ∈ [0,1] along the path. */
  poseAt(u) {
    const T = this.T, n = this.qs.length;
    const p = this.curve.getPointAt(Math.min(1, Math.max(0, u)));
    const f = Math.min(n - 1.0001, Math.max(0, u * (n - 1))), i = Math.floor(f);
    const q = new T.Quaternion().slerpQuaternions(this.qs[i], this.qs[Math.min(n - 1, i + 1)], f - i);
    return { p, q };
  }
  _tick(now) {
    if (!this.mover || !this.d) return;
    const dur = Math.max(4, this.qs.length * 0.12) / this.d.speed * 1000;
    const u = ((now - this.t0) % dur) / dur, { p, q } = this.poseAt(u);
    this.mover.position.copy(p); this.mover.quaternion.copy(q);
  }
  setVisible(on) { this.group.visible = !!on; }
  /** Fly the real camera along the path (seconds). */
  fly(camera, controls, seconds = null) {
    if (!this.d) return;
    const T = this.T, dur = (seconds || Math.max(6, this.qs.length * 0.15)) * 1000, t0 = performance.now();
    const was = controls ? controls.enabled : null; if (controls) controls.enabled = false;
    cancelAnimationFrame(this._fly);
    const step = (now) => {
      const u = Math.min(1, (now - t0) / dur), { p, q } = this.poseAt(u);
      this.parent.updateMatrixWorld(true);
      const wp = p.clone().applyMatrix4(this.parent.matrixWorld);
      const wq = this.parent.getWorldQuaternion(new T.Quaternion()).multiply(q);
      camera.position.copy(wp); camera.quaternion.copy(wq);
      if (u < 1) this._fly = requestAnimationFrame(step);
      else if (controls) {
        const ahead = new T.Vector3(0, 0, -1).applyQuaternion(wq).multiplyScalar(this.size * 6);
        controls.target?.copy?.(wp.clone().add(ahead)); controls.enabled = was; controls.update?.();
      }
    };
    this._fly = requestAnimationFrame(step);
  }
  dispose() { this.dead = true; cancelAnimationFrame(this.raf); cancelAnimationFrame(this._fly); this.set(null); this.parent.remove(this.group); }
}
