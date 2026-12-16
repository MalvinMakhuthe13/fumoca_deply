/**
 * Video matched to the scene: a clip of the same place (a phone video, a
 * YouTube download you have the rights to) is lined up with the scan from the
 * camera it was filmed from, then laid onto the scan's own surfaces with real
 * depth — a "depth sheet" ray-traced through the scan's voxels. Visitors orbit
 * around and the video stays glued to the walls, floor and objects; it fades
 * as they move far from the angle it was filmed at, where a projection can't
 * hold up.
 *
 * Saved as meta.present.videoMatch:
 *   { url, cam: { position:[3], quaternion:[4], fov, aspect }, grid: { w, h, depth:[w*h] },
 *     opacity, fadeSide, sound, show }
 * Everything in the scan's own space.
 */
const fin = (v) => Number.isFinite(+v);
const arr = (a, n) => Array.isArray(a) && a.length === n && a.every(fin) ? a.map(Number) : null;

export function normalizeVideoMatch(v) {
  if (!v || typeof v !== 'object' || typeof v.url !== 'string' || !/^(https?:|blob:)/.test(v.url)) return null;
  const cam = v.cam && arr(v.cam.position, 3) && arr(v.cam.quaternion, 4) && fin(v.cam.fov) && fin(v.cam.aspect)
    ? { position: arr(v.cam.position, 3), quaternion: arr(v.cam.quaternion, 4), fov: Math.min(150, Math.max(5, +v.cam.fov)), aspect: Math.min(4, Math.max(0.25, +v.cam.aspect)) } : null;
  const g = v.grid, w = g?.w | 0, h = g?.h | 0;
  const grid = cam && w >= 2 && h >= 2 && w * h <= 40000 && Array.isArray(g.depth) && g.depth.length === w * h ? { w, h, depth: g.depth.map(d => (d === null || !fin(d) ? null : +d)) } : null;
  return {
    url: v.url.slice(0, 2000), cam, grid,
    opacity: fin(v.opacity) ? Math.min(1, Math.max(0, +v.opacity)) : 1,
    fadeSide: v.fadeSide !== false, sound: !!v.sound, show: v.show !== false,
  };
}

/** Rays from the matched camera through a w × h grid: their directions (scan space). */
function rays(THREE, cam, w, h) {
  const q = new THREE.Quaternion(...cam.quaternion), t = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
  const out = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const x = (i / (w - 1)) * 2 - 1, y = 1 - (j / (h - 1)) * 2;
    out.push(new THREE.Vector3(x * t * cam.aspect, y * t, -1).normalize().applyQuaternion(q));
  }
  return out;
}

/** Depth of the scan along each ray (from the collision/occlusion voxel shell). */
export function traceDepth(THREE, shell, cam, w = 96) {
  const h = Math.max(2, Math.round(w / cam.aspect));
  const dirs = rays(THREE, cam, w, h), depth = new Array(w * h).fill(null), o = cam.position;
  const far = Math.hypot(...shell.dims) * shell.cell * 2;
  dirs.forEach((d, k) => { const hit = shell.raycast(o, [d.x, d.y, d.z], far); if (hit) depth[k] = +hit.t.toFixed(4); });
  // fill small holes from their neighbours, then soften the voxel steps
  for (let pass = 0; pass < 6; pass++) {
    let any = false;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = j * w + i; if (depth[k] !== null) continue;
      let s = 0, n = 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const I = i + di, J = j + dj; if (I >= 0 && J >= 0 && I < w && J < h && depth[J * w + I] !== null) { s += depth[J * w + I]; n++; } }
      if (n >= 2) { depth[k] = +(s / n).toFixed(4); any = true; }
    }
    if (!any) break;
  }
  const sm = depth.slice();
  for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) {
    const c = depth[j * w + i]; if (c === null) continue;
    let s = 0, n = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const v = depth[(j + dj) * w + i + di]; if (v !== null && Math.abs(v - c) < c * 0.06) { s += v; n++; } }
    sm[j * w + i] = +(s / n).toFixed(4);
  }
  return { w, h, depth: sm };
}

function featherTexture(THREE) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), img = g.createImageData(128, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const e = Math.min(x, y, 127 - x, 127 - y) / 127, a = Math.min(1, e / 0.06);
    const k = (y * 128 + x) * 4; img.data[k] = img.data[k + 1] = img.data[k + 2] = Math.round(a * a * (3 - 2 * a) * 255); img.data[k + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return new THREE.CanvasTexture(c);
}

/** The video, laid onto the scan with depth. parent: the splat mesh (scan space). */
export class VideoMatchView {
  constructor(THREE, parent, data, { camera } = {}) {
    this.T = THREE; this.parent = parent; this.camera = typeof camera === 'function' ? camera : () => camera;
    this.d = normalizeVideoMatch(data);
    if (!this.d?.cam || !this.d.grid) throw new Error('This video match is not locked yet.');
    const v = document.createElement('video');
    Object.assign(v, { src: this.d.url, crossOrigin: 'anonymous', muted: true, loop: true, playsInline: true, preload: 'auto' });
    v.setAttribute('playsinline', ''); this.video = v;
    const tex = new THREE.VideoTexture(v); tex.colorSpace = THREE.SRGBColorSpace;
    this.mat = new THREE.MeshBasicMaterial({ map: tex, alphaMap: featherTexture(THREE), transparent: true, opacity: this.d.opacity, side: THREE.DoubleSide, depthWrite: false, toneMapped: false });
    this.mesh = new THREE.Mesh(this.geometry(), this.mat);
    this.mesh.name = 'fumoca-video-match'; this.mesh.renderOrder = 25; this.mesh.frustumCulled = false;
    parent.add(this.mesh);
    this._dir = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(...this.d.cam.quaternion));
    v.play().catch(() => {});
    const tick = () => { if (this.dead) return; this.update(); this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }
  geometry() {
    const T = this.T, { w, h, depth } = this.d.grid, cam = this.d.cam;
    const dirs = rays(T, cam, w, h), o = new T.Vector3(...cam.position);
    let maxD = 0; for (const z of depth) if (z !== null && z > maxD) maxD = z;
    const pos = new Float32Array(w * h * 3), uv = new Float32Array(w * h * 2), idx = [];
    for (let k = 0; k < w * h; k++) {
      // just in front of the surface, so the picture sits on it rather than inside it
      const z = (depth[k] ?? maxD) * 0.992, p = o.clone().addScaledVector(dirs[k], z);
      pos.set([p.x, p.y, p.z], k * 3);
      uv.set([(k % w) / (w - 1), 1 - Math.floor(k / w) / (h - 1)], k * 2);
    }
    for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
      const a = j * w + i, b = a + 1, c = a + w, d = c + 1, zs = [depth[a], depth[b], depth[c], depth[d]];
      if (zs.some(z => z === null)) continue;
      // a jump in depth is an edge between objects: don't stretch the picture across it
      if (Math.max(...zs) / Math.min(...zs) > 1.18) continue;
      idx.push(a, c, b, b, c, d);
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3)); g.setAttribute('uv', new T.BufferAttribute(uv, 2)); g.setIndex(idx);
    return g;
  }
  /** Fade when looking from far off the filmed angle. */
  update() {
    const cam = this.camera(); if (!cam) return;
    let k = 1;
    if (this.d.fadeSide) {
      this.parent.updateMatrixWorld(true);
      const inv = this.parent.matrixWorld.clone().invert(), T = this.T;
      const look = new T.Vector3(); cam.getWorldDirection(look); look.transformDirection(inv);
      const ang = look.angleTo(this._dir) * 180 / Math.PI;
      k = ang <= 30 ? 1 : ang >= 75 ? 0 : 1 - (ang - 30) / 45;
    }
    this.mat.opacity = this.d.opacity * k;
    this.mesh.visible = this.mat.opacity > 0.01 && this.d.show !== false;
  }
  set(patch) { Object.assign(this.d, patch); this.update(); }
  play(sound = false) { if (sound) this.video.muted = false; return this.video.play().catch(() => {}); }
  pause() { this.video.pause(); }
  dispose() { this.dead = true; cancelAnimationFrame(this.raf); this.video.pause(); this.video.removeAttribute('src'); this.parent.remove(this.mesh); this.mesh.geometry.dispose(); this.mat.map?.dispose(); this.mat.alphaMap?.dispose(); this.mat.dispose(); }
}
