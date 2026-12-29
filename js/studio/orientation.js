/**
 * COLMAP / OpenCV 3DGS scans are often stored Y-down. Studio and the viewer
 * both use a Y-up camera, so a Y-down scan appears upside down unless the
 * coordinates are converted once on load.
 *
 * Phone scanners (Scaniverse, Polycam, …) already write Y-up and are left alone.
 */

const PHONE_APPS = /Polycam|Scaniverse|KIRI|Luma ?AI|3d ?Scanner ?App|Record3D|SiteScape|Niantic/i;

export function looksLikePhoneScan(metricApp, fileName = '') {
  return PHONE_APPS.test(String(metricApp || '')) || PHONE_APPS.test(String(fileName || ''));
}

/**
 * Mass heuristic: a real scene puts more of its opaque stuff near the floor.
 * In Y-up that is low Y; in Y-down that is high Y.
 * @returns {'y-up'|'y-down'|'unknown'}
 */
export function detectVerticalConvention(positions, opacity, count) {
  if (!positions || count < 32) return 'unknown';
  const ys = [];
  const stride = Math.max(1, Math.floor(count / 20000));
  for (let i = 0; i < count; i += stride) {
    if (opacity && opacity[i] < 0.15) continue;
    const y = positions[i * 3 + 1];
    if (Number.isFinite(y)) ys.push(y);
  }
  if (ys.length < 32) return 'unknown';
  ys.sort((a, b) => a - b);
  const lo = ys[Math.floor(ys.length * 0.02)];
  const hi = ys[Math.floor(ys.length * 0.98)];
  const span = hi - lo;
  if (!(span > 1e-6)) return 'unknown';
  let low = 0, high = 0;
  for (const y of ys) {
    const t = (y - lo) / span;
    if (t < 0.3) low++;
    else if (t > 0.7) high++;
  }
  if (high > low * 1.35) return 'y-down';
  if (low > high * 1.35) return 'y-up';
  return 'unknown';
}

/** 180° about X: (x, y, z) → (x, −y, −z); quat (w,x,y,z) → (−x, w, −z, y). */
export function flipYDownToYUp(parsed) {
  const count = parsed.count || (parsed.positions.length / 3);
  const positions = parsed.positions;
  const rotation = parsed.rotation;
  for (let i = 0; i < count; i++) {
    positions[i * 3 + 1] *= -1;
    positions[i * 3 + 2] *= -1;
    if (rotation) {
      const w = rotation[i * 4], x = rotation[i * 4 + 1], y = rotation[i * 4 + 2], z = rotation[i * 4 + 3];
      rotation[i * 4] = -x;
      rotation[i * 4 + 1] = w;
      rotation[i * 4 + 2] = -z;
      rotation[i * 4 + 3] = y;
    }
  }
  parsed.orientationFlipped = true;
  parsed.vertical = 'y-up';
  return parsed;
}

export function applyUprightIfNeeded(parsed, { metricApp, fileName, cameras } = {}) {
  if (!parsed?.positions || !parsed.count) return parsed;
  if (looksLikePhoneScan(metricApp || parsed.metricApp, fileName)) {
    parsed.vertical = 'y-up';
    return parsed;
  }
  if (Array.isArray(cameras) && cameras.length) {
    // COLMAP cameras look along +Z with +Y down in camera space; average camera
    // up in world space tells us which way is up.
    let upY = 0;
    for (const cam of cameras) {
      const up = cam.up || cam.cameraUp;
      if (up && Number.isFinite(up[1])) upY += up[1];
    }
    if (upY < 0) return flipYDownToYUp(parsed);
    if (upY > 0) { parsed.vertical = 'y-up'; return parsed; }
  }
  const convention = detectVerticalConvention(parsed.positions, parsed.opacity, parsed.count);
  if (convention === 'y-down') return flipYDownToYUp(parsed);
  parsed.vertical = convention === 'unknown' ? 'y-up' : convention;
  return parsed;
}

export function flipPackedPositionsYDownToYUp(mesh) {
  if (!mesh?.packedSplats?.forEachSplat || !mesh.packedSplats.setSplat) return false;
  const THREE = globalThis.THREE || null;
  mesh.packedSplats.forEachSplat((i, center, scales, quaternion, opacity, color) => {
    center.y *= -1;
    center.z *= -1;
    const w = quaternion.w, x = quaternion.x, y = quaternion.y, z = quaternion.z;
    quaternion.set(w, -z, y, -x); // Three quats are x,y,z,w; matches wxyz flip above
    mesh.packedSplats.setSplat(i, center, scales, quaternion, opacity, color);
  });
  mesh.packedSplats.needsUpdate = true;
  mesh.updateVersion?.();
  void THREE;
  return true;
}
