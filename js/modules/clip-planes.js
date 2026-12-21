/**
 * Camera near / far planes that never hide part of a scan.
 *
 * The GPU works in 32-bit floats. Spark drops every splat whose depth falls
 * outside the camera's near..far range, and with a huge ratio between the
 * two (the viewer used near 0.000001, far 1e9: a ratio of 1e15) the depth
 * maths rounds off: every splat farther than about 64 scene units from the
 * camera is thrown away. On a large scan that reads as a curved dark wall
 * that the subject slides into as you turn or zoom.
 *
 * Keeping far / near at or below 1e5 keeps the depth test exact all the way
 * out to `far`, and sizing both from the camera's distance and the scene's
 * own radius keeps every splat inside the range from any camera position.
 */

/** far / near stays at or below this, so float32 depth stays exact up to far. */
export const MAX_DEPTH_RATIO = 1e5;

/**
 * @param {number} distance     camera to orbit target
 * @param {number} sceneRadius  bounding radius of everything in the scene
 *                              (all splats, not just the subject)
 * @param {number} [centerGap]  camera to scene centre, when the target is
 *                              not the centre (defaults to `distance`)
 */
export function clipPlanesFor(distance, sceneRadius, centerGap = distance) {
  const r = Number.isFinite(sceneRadius) && sceneRadius > 0 ? sceneRadius : 1;
  const d = Number.isFinite(distance) && distance > 0 ? distance : r;
  const gap = Number.isFinite(centerGap) && centerGap >= 0 ? centerGap : d;
  // The farthest splat is at most gap + r away; double it for large splat
  // footprints and for the camera moving between frames.
  const far = Math.max((gap + r) * 2, r * 4, d * 2);
  // As close as the depth range allows: a splat right in front of the lens
  // still draws.
  return { near: far / MAX_DEPTH_RATIO, far };
}

/**
 * Size the camera's planes to the scene each frame. Cheap: only rebuilds the
 * projection when a plane moves by more than 2 %.
 * @returns {boolean} true when the projection changed
 */
export function fitClipPlanes(camera, target, sceneRadius, sceneCenter = null) {
  if (!camera?.position || !target) return false;
  const dist = camera.position.distanceTo(target);
  const gap = sceneCenter ? camera.position.distanceTo(sceneCenter) : dist;
  const { near, far } = clipPlanesFor(dist, sceneRadius, gap);
  const off = (a, b) => !(a > 0) || Math.abs(a - b) / b > 0.02;
  if (!off(camera.near, near) && !off(camera.far, far)) return false;
  camera.near = near;
  camera.far = far;
  camera.updateProjectionMatrix?.();
  return true;
}
