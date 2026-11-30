/**
 * FUMOCA 4D camera keyframe utilities.
 * Pure functions: safe to test in Node and independent of Three.js/browser APIs.
 */

const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

export function captureCameraState(camera, controls) {
  if (!camera?.position || !camera?.quaternion) {
    throw new Error('Camera state unavailable: the active renderer has no camera position/quaternion.');
  }
  const target = controls?.target;
  return {
    position: [finite(camera.position.x), finite(camera.position.y), finite(camera.position.z)],
    quaternion: [
      finite(camera.quaternion.x),
      finite(camera.quaternion.y),
      finite(camera.quaternion.z),
      finite(camera.quaternion.w, 1),
    ],
    target: target
      ? [finite(target.x), finite(target.y), finite(target.z)]
      : [0, 0, 0],
    fov: Number.isFinite(camera.fov) ? camera.fov : null,
    zoom: Number.isFinite(camera.zoom) ? camera.zoom : null,
  };
}

function vector(value, fallback, size) {
  return Array.from({ length: size }, (_, i) => finite(value?.[i], fallback[i]));
}

export function interpolateCameraState(from, to, amount) {
  const t = Math.max(0, Math.min(1, finite(amount)));
  const aPos = vector(from?.camera_state?.position, [0, 0, 0], 3);
  const bPos = vector(to?.camera_state?.position, aPos, 3);
  const aTarget = vector(from?.camera_state?.target, [0, 0, 0], 3);
  const bTarget = vector(to?.camera_state?.target, aTarget, 3);
  const aQ = vector(from?.camera_state?.quaternion, [0, 0, 0, 1], 4);
  const bQ = vector(to?.camera_state?.quaternion, aQ, 4);

  // Shortest-path quaternion interpolation (slerp).
  let dot = aQ.reduce((sum, value, i) => sum + value * bQ[i], 0);
  const end = dot < 0 ? bQ.map(value => -value) : bQ;
  dot = Math.abs(dot);
  let quaternion;
  if (dot > 0.9995) {
    quaternion = aQ.map((value, i) => value + (end[i] - value) * t);
  } else {
    const theta = Math.acos(Math.max(-1, Math.min(1, dot)));
    const sinTheta = Math.sin(theta);
    const wa = Math.sin((1 - t) * theta) / sinTheta;
    const wb = Math.sin(t * theta) / sinTheta;
    quaternion = aQ.map((value, i) => value * wa + end[i] * wb);
  }
  const length = Math.hypot(...quaternion) || 1;
  quaternion = quaternion.map(value => value / length);

  const lerp = (a, b) => a.map((value, i) => value + (b[i] - value) * t);
  const aFov = finite(from?.camera_state?.fov, NaN);
  const bFov = finite(to?.camera_state?.fov, aFov);
  const aZoom = finite(from?.camera_state?.zoom, NaN);
  const bZoom = finite(to?.camera_state?.zoom, aZoom);

  return {
    position: lerp(aPos, bPos),
    target: lerp(aTarget, bTarget),
    quaternion,
    fov: Number.isFinite(aFov) && Number.isFinite(bFov) ? aFov + (bFov - aFov) * t : null,
    zoom: Number.isFinite(aZoom) && Number.isFinite(bZoom) ? aZoom + (bZoom - aZoom) * t : null,
  };
}
