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
 * Saved as meta.present.cameraPath: { poses: [{ p:[3], q:[4] }], show, animate, frustums, speed,
 *   color ('#rrggbb'), camSize (travelling camera size ×, 0.5–8), dots, trail,
 *   build (the scan builds up as the camera travels: each splat appears once a
 *   camera on the path has had it in view) }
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
    color: typeof c.color === 'string' && /^#[0-9a-f]{6}$/i.test(c.color) ? c.color.toLowerCase() : '#c8ff00',
    camSize: fin(c.camSize) ? Math.min(8, Math.max(0.5, +c.camSize)) : 1,
    dots: c.dots !== false, trail: c.trail !== false, build: !!c.build,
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
  /** For every splat, the path camera that sees it from closest (index into poses; Infinity = none), so the
   *  scan grows around the camera as it passes. */
  _buildPrepare() {
    const ps = this.parent?.packedSplats, d = this.d;
    if (!ps?.packedArray || !ps.numSplats || !d) return null;
    const n = ps.numSplats, P = d.poses, every = Math.max(1, Math.ceil(P.length / (n > 400000 ? 50 : n > 150000 ? 90 : 160)));   // keeps the one-off work to a second or two on big scans
    const cx = new Float32Array(n), cy = new Float32Array(n), cz = new Float32Array(n);
    ps.forEachSplat((i, c) => { cx[i] = c.x; cy[i] = c.y; cz[i] = c.z; });
    const first = new Float32Array(n).fill(Infinity), best = new Float32Array(n).fill(Infinity);   // each splat belongs to the closest camera that sees it
    const GW = 96, GH = 72, zbuf = new Float32Array(GW * GH);
    const raw = new Uint8Array(ps.packedArray.buffer, ps.packedArray.byteOffset, n * 16);
    const solid = new Uint8Array(n); for (let i = 0; i < n; i++) solid[i] = raw[i * 16 + 3] > 40 ? 1 : 0;   // faint haze doesn't hide what's behind it
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) { const v = [cx[i], cy[i], cz[i]]; for (let a = 0; a < 3; a++) { if (v[a] < lo[a]) lo[a] = v[a]; if (v[a] > hi[a]) hi[a] = v[a]; } }
    const slack = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 0.012;
    const tx = Math.tan(34 * Math.PI / 180), ty = Math.tan(27 * Math.PI / 180);   // a phone camera's view, a little generous
    for (let k = 0; k < P.length; k += every) {
      const [px, py, pz] = P[k].p, [qx, qy, qz, qw] = P[k].q;
      // world → camera: rotate by the inverse quaternion (rows of the rotation matrix)
      const xx = qx * qx, yy = qy * qy, zz = qz * qz, xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
      const r00 = 1 - 2 * (yy + zz), r01 = 2 * (xy - wz), r02 = 2 * (xz + wy);
      const r10 = 2 * (xy + wz), r11 = 1 - 2 * (xx + zz), r12 = 2 * (yz - wx);
      const r20 = 2 * (xz - wy), r21 = 2 * (yz + wx), r22 = 1 - 2 * (xx + yy);
      // pass 1: nearest solid splat per cell of a coarse screen grid; pass 2: a splat counts as
      // seen only if it is at (or just behind) that nearest surface, so far sides wait their turn
      zbuf.fill(Infinity);
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < n; i++) {
          if (pass === 0 && solid[i] === 0) continue;
          const dx = cx[i] - px, dy = cy[i] - py, dz = cz[i] - pz;
          const z = -(r02 * dx + r12 * dy + r22 * dz); if (z <= 0) continue;
          const x = (r00 * dx + r10 * dy + r20 * dz) / (z * tx); if (x < -1 || x > 1) continue;
          const y = (r01 * dx + r11 * dy + r21 * dz) / (z * ty); if (y < -1 || y > 1) continue;
          const cell = Math.min(GH - 1, ((y + 1) * 0.5 * GH) | 0) * GW + Math.min(GW - 1, ((x + 1) * 0.5 * GW) | 0);
          if (pass === 0) { if (z < zbuf[cell]) zbuf[cell] = z; }
          else if (z <= zbuf[cell] * 1.03 + slack) { const dd = dx * dx + dy * dy + dz * dz; if (dd < best[i]) { best[i] = dd; first[i] = k; } }
        }
      }
    }
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => first[a] - first[b]);
    const bytes = new Uint8Array(ps.packedArray.buffer, ps.packedArray.byteOffset, n * 16);
    const alpha = new Uint8Array(n); for (let i = 0; i < n; i++) alpha[i] = bytes[i * 16 + 3];
    return { ps, arr: ps.packedArray, n, first, order: Uint32Array.from(order), alpha, bytes, cursor: -1 };
  }
  _buildShow(fIndex) {
    let b = this.build;
    if (b && (b.ps !== this.parent?.packedSplats || b.arr !== b.ps.packedArray || b.n !== b.ps.numSplats)) b = this.build = null;   // scan was edited: start over
    if (!b) { b = this.build = this._buildPrepare(); if (!b) return; }
    const { bytes, order, first, alpha } = b;
    let changed = false;
    if (fIndex < b.lastF || b.cursor < 0) {   // (re)start: hide everything
      for (let i = 0; i < b.n; i++) bytes[i * 16 + 3] = 0;
      b.cursor = 0; changed = true;
    }
    while (b.cursor < b.n && first[order[b.cursor]] <= fIndex) { const i = order[b.cursor++]; bytes[i * 16 + 3] = alpha[i]; changed = true; }
    b.lastF = fIndex;
    if (changed) { b.ps.needsUpdate = true; this.parent.updateVersion?.(); }
  }
  _buildRestore() {
    const b = this.build; this.build = null;
    if (!b || b.ps !== this.parent?.packedSplats || b.arr !== b.ps.packedArray) return;
    for (let i = 0; i < b.n; i++) b.bytes[i * 16 + 3] = b.alpha[i];
    b.ps.needsUpdate = true; this.parent.updateVersion?.();
  }
  /** The travelling camera: see-through frustum faces, bright edges, a body and a lens ring. */
  _bigCamera(size, color) {
    const T = this.T, g = new T.Group(), w = size * 0.6, h = size * 0.4, d = size;
    g.add(this._pyramid(size, color, 1));
    const faces = new T.BufferGeometry();
    const v = [0, 0, 0, -w, -h, -d, w, -h, -d, w, h, -d, -w, h, -d];
    faces.setAttribute('position', new T.Float32BufferAttribute(v, 3));
    faces.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1, 1, 3, 2, 1, 4, 3]);
    const fm = new T.Mesh(faces, new T.MeshBasicMaterial({ color, transparent: true, opacity: 0.16, depthTest: false, depthWrite: false, side: T.DoubleSide }));
    fm.renderOrder = 50; g.add(fm);
    const bw = size * 0.34, body = new T.Mesh(new T.BoxGeometry(bw * 1.4, bw, bw * 0.9), new T.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, depthTest: false, depthWrite: false }));
    body.position.z = bw * 0.45; body.renderOrder = 52; g.add(body);
    const edges = new T.LineSegments(new T.EdgesGeometry(body.geometry), new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false }));
    edges.position.copy(body.position); edges.renderOrder = 53; g.add(edges);
    return g;
  }
  set(data) {
    const T = this.T, d = normalizeCameraPath(data);
    this._buildRestore();
    for (const o of [...this.group.children]) { this.group.remove(o); o.traverse?.(c => { c.geometry?.dispose?.(); c.material?.dispose?.(); }); }
    this.d = d; this.mover = null; this.trail = null;
    if (!d) return;
    const P = d.poses.map(p => new T.Vector3(...p.p));
    // path length → sizes
    let len = 0; for (let i = 1; i < P.length; i++) len += P[i].distanceTo(P[i - 1]);
    const box = new T.Box3().setFromPoints(P), span = box.getSize(new T.Vector3()).length() || len || 1;
    this.size = span * 0.035;
    this.curve = new T.CatmullRomCurve3(P, false, 'centripetal');
    const pts = this.curve.getPoints(Math.min(2000, P.length * 8));
    const col = new T.Color(d.color);
    const line = new T.Line(new T.BufferGeometry().setFromPoints(pts), new T.LineBasicMaterial({ color: col, transparent: true, opacity: d.trail && d.animate ? 0.45 : 0.9, depthTest: false }));
    line.renderOrder = 50; this.group.add(line);
    if (d.trail && d.animate) {   // the stretch already travelled glows brighter
      const tg = new T.BufferGeometry().setFromPoints(pts);
      this.trail = new T.Line(tg, new T.LineBasicMaterial({ color: col.clone().lerp(new T.Color(0xffffff), 0.35), transparent: true, opacity: 1, depthTest: false }));
      this.trail.renderOrder = 51; this.trailN = pts.length; tg.setDrawRange(0, 0); this.group.add(this.trail);
    }
    if (d.dots) {   // a dot at every camera position
      const c = document.createElement('canvas'); c.width = c.height = 32;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.beginPath(); x.arc(16, 16, 14, 0, Math.PI * 2); x.fill();
      const tex = new T.CanvasTexture(c);
      const dots = new T.Points(new T.BufferGeometry().setFromPoints(P), new T.PointsMaterial({ color: col, size: this.size * 0.22, map: tex, alphaTest: 0.4, transparent: true, depthTest: false, sizeAttenuation: true }));
      dots.renderOrder = 51; this.group.add(dots);
    }
    if (d.frustums) {
      const every = Math.max(1, Math.round(P.length / 24));
      for (let i = 0; i < P.length; i += every) {
        const f = this._pyramid(this.size * 0.7, 0xffffff, 0.3);
        f.position.copy(P[i]); f.quaternion.set(...d.poses[i].q); this.group.add(f);
      }
    }
    if (d.animate) {
      this.mover = this._bigCamera(this.size * d.camSize, col);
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
    const dur = Math.max(this.d.build ? 8 : 4, this.qs.length * 0.12) / this.d.speed * 1000;
    const u = ((now - this.t0) % dur) / dur, { p, q } = this.poseAt(u);
    this.mover.position.copy(p); this.mover.quaternion.copy(q);
    if (this.trail) this.trail.geometry.setDrawRange(0, Math.max(0, Math.round(u * this.trailN)));
    if (this.d.build && this.group.visible) {
      // the whole scan shows for the last stretch, then it starts again
      const n = this.qs.length, f = u > 0.9 ? Infinity : (u / 0.9) * (n - 1);
      try { this._buildShow(f); } catch (_) { this.d.build = false; this._buildRestore(); }
    } else if (this.build) this._buildRestore();
  }
  setVisible(on) { this.group.visible = !!on; if (!on) this._buildRestore(); }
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
  dispose() { this._buildRestore(); this.dead = true; cancelAnimationFrame(this.raf); cancelAnimationFrame(this._fly); this.set(null); this.parent.remove(this.group); }
}
