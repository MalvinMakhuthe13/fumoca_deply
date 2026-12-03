/**
 * Public viewer: restore the presentation platform saved in Studio.
 * The published splat group is re-parented under a rig together with the
 * base, so orbit, zoom and the optional turntable move them as one object.
 */
import * as THREE from 'three';
import { buildPlatform, normalizePlatformConfig, loadLogoTexture, seatFromSplats, orbitCameraAround, makeInteractionPause } from './platform-build.js?v=20261203-platform03';

let current = null;

/**
 * Seat in the PARENT's space (where the rig lives). The published group often
 * carries a flip/rotation; measuring in its own space put the base on top of
 * upside-down scans. Uses every splat (strided to ~150k) and its size.
 */
function sampleSeat(mesh, group, flip = false) {
  const xs = [], ys = [], zs = [], ext = [];
  const splats = mesh?.packedSplats || mesh?.splats;
  if (splats?.forEachSplat) {
    mesh.updateMatrix?.(); group.updateMatrix?.();
    const toParent = new THREE.Matrix4().multiplyMatrices(group.matrix, mesh.matrix);
    const scaleK = new THREE.Vector3().setFromMatrixScale(toParent);
    const k = Math.max(Math.abs(scaleK.x), Math.abs(scaleK.y), Math.abs(scaleK.z)) || 1;
    const total = Number(mesh.numSplats || splats.numSplats || 0);
    const stride = total > 150000 ? Math.ceil(total / 150000) : 1;
    const v = new THREE.Vector3();
    try {
      splats.forEachSplat((index, center, scales, quaternion, opacity) => {
        if (index % stride !== 0 || !center) return;
        if (opacity !== undefined && opacity < 0.05) return;           // haze does not sit on anything
        v.copy(center).applyMatrix4(toParent);
        if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) return;
        xs.push(v.x); ys.push(flip ? -v.y : v.y); zs.push(v.z);
        ext.push(scales ? Math.max(scales.x, scales.y, scales.z) * k : 0);
      });
    } catch (_) {}
  }
  if (xs.length < 20 && group) {
    const box = new THREE.Box3().setFromObject(group);
    if (!box.isEmpty()) {
      const parentInv = new THREE.Matrix4();
      if (group.parent) { group.parent.updateMatrixWorld(true); parentInv.copy(group.parent.matrixWorld).invert(); box.applyMatrix4(parentInv); }
      const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
      return { center: [c.x, flip ? -c.y : c.y, c.z], minY: flip ? -box.max.y : box.min.y, footprint: Math.max(s.x, s.z, 1e-4) };
    }
  }
  return seatFromSplats(xs, ys, zs, ext);
}

/** True when the viewer shows this scan with world −Y as up. */
export function upsideDown(camera) {
  const up = camera?.up;
  if (!up) return false;
  const ax = Math.abs(up.x), ay = Math.abs(up.y), az = Math.abs(up.z);
  return ay >= ax && ay >= az && up.y < 0;
}

export async function restorePlatform(saved) {
  const cfg = normalizePlatformConfig(saved);
  if (!cfg.enabled) return false;
  const group = window._fumocaPublishedSparkGroup;
  const scene = window._fumocaViewerScene;
  const mesh = window._fumocaPublishedSparkMesh;
  if (!group || !scene) return false;
  if (current?.group === group) return true;
  group.updateMatrixWorld(true);
  // Many scans are stored Y-down (the viewer then turns its camera over).
  // "Under the object" is where the camera's up points away from.
  const flip = upsideDown(window._fumocaViewerCamera);
  const seat = sampleSeat(mesh, group, flip);
  if (!seat) return false;

  // upright (seat point, turned over for Y-down scans) → rig (spin/tilt)
  //   → [base, holder → published group]
  const upright = new THREE.Group(); upright.name = 'fumoca-presentation-upright';
  const rig = new THREE.Group(); rig.name = 'fumoca-presentation-root';
  const base = new THREE.Group(); base.name = 'fumoca-platform-base';
  const holder = new THREE.Group(); holder.name = 'fumoca-presentation-splats';
  const seatY = seat.minY - seat.footprint * (cfg.drop / 100);
  const pivot = new THREE.Vector3(seat.center[0], flip ? -seatY : seatY, seat.center[2]);
  const parent = group.parent || scene;
  parent.add(upright);
  upright.position.copy(pivot);
  if (flip) upright.rotation.x = Math.PI;
  upright.add(rig);
  rig.add(base); rig.add(holder);
  // holder undoes upright so the splat stays exactly where it was
  if (flip) { holder.rotation.x = Math.PI; holder.position.set(-pivot.x, pivot.y, pivot.z); }
  else holder.position.copy(pivot).negate();
  holder.add(group);
  if (!scene.getObjectByName('fumoca-platform-light')) {
    const key = new THREE.DirectionalLight(0xffffff, 1.2); key.position.set(1, 2, 1.5); key.name = 'fumoca-platform-light';
    const fill = new THREE.AmbientLight(0xffffff, 0.55); fill.name = 'fumoca-platform-ambient';
    scene.add(key, fill);
  }
  buildPlatform(THREE, base, cfg, seat.footprint, null);
  loadLogoTexture(THREE, cfg.logoSrc).then(tex => { if (tex) buildPlatform(THREE, base, cfg, seat.footprint, tex); });

  let last = 0, raf = 0, pause = null;
  rig.rotation.order = 'YXZ';
  rig.rotation.set(cfg.tilt * Math.PI / 180, cfg.spin * Math.PI / 180, 0);
  if (cfg.turntable) {
    // Orbit the camera around the platform, not the object: spinning a
    // Gaussian object made the scan jump against the base (the blinking).
    const canvas = window._fumocaViewerRenderer?.domElement || window._plyRenderer?.domElement || null;
    pause = makeInteractionPause(canvas);
    const axis = new THREE.Vector3(), centre = new THREE.Vector3(), wq = new THREE.Quaternion();
    const tick = (now) => {
      raf = requestAnimationFrame(tick);
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0; last = now;
      const cam = window._fumocaViewerCamera;
      if (!cam || !dt || pause.paused()) return;
      rig.updateMatrixWorld(true);
      axis.set(0, 1, 0).applyQuaternion(rig.getWorldQuaternion(wq));
      rig.getWorldPosition(centre);
      orbitCameraAround(cam, window._fumocaViewerControls?.target, centre, axis, -cfg.turntable * dt * Math.PI / 180);
    };
    raf = requestAnimationFrame(tick);
  }
  current = { group, rig: upright, orbit: !!cfg.turntable, stop() { cancelAnimationFrame(raf); pause?.dispose(); } };
  globalThis.dispatchEvent?.(new CustomEvent('fumoca:platformRestored', { detail: cfg }));
  return true;
}

export function clearPlatform() {
  if (!current) return;
  current.stop();
  const { rig, group } = current;
  const parent = rig.parent;
  if (parent) { parent.add(group); parent.remove(rig); }
  current = null;
}

export default { restorePlatform, clearPlatform };
