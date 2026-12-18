/**
 * Live pose of the photoreal subject (the Spark splat mesh), made of two layers:
 *
 *  - gizmo: while you drag the move / rotate / scale tool on the WHOLE subject, the
 *    photoreal scan follows your hand at once. When you let go Studio bakes the change
 *    into the scan (rewriting the photoreal view in place, or reloading it); the pose
 *    holds until that has happened, so nothing jumps.
 *  - spin:  a turntable turn about the subject's centre, used by the 360° live take
 *    (and anything else that wants the subject turning while you work).
 *
 * The two stack: you can flip the subject mid-spin and it keeps spinning.
 * Each mesh's own transform is kept as its base and restored when both layers clear.
 */
import * as THREE from 'three';

const meshOf = () => window.scene?.getObjectByName?.('fumoca-spark-splat') || null;
const bases = new WeakMap();
let gizmo = null;   // { mesh, M: Matrix4, until }
let spin = null;    // { angle, centre: Vector3 }
const Y = new THREE.Vector3(0, 1, 0);

function base(m) {
  let b = bases.get(m);
  if (!b) { m.updateMatrix(); b = m.matrix.clone(); bases.set(m, b); }
  return b;
}

export function applySubjectPose() {
  const m = meshOf(); if (!m) return;
  // the drag's preview holds until Studio has baked the move into the photoreal scan: either a new
  // view swapped in, or the same one rewritten in place (Spark bumps its version)
  if (gizmo && (gizmo.mesh !== m || performance.now() > gizmo.until || (gizmo.endVersion != null && m.version !== gizmo.endVersion))) gizmo = null;
  if (!gizmo && !spin && !bases.has(m)) return;
  const M = new THREE.Matrix4();
  if (spin) {
    const c = spin.centre;
    M.makeTranslation(c.x, c.y, c.z).multiply(new THREE.Matrix4().makeRotationAxis(Y, spin.angle)).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  }
  if (gizmo) M.multiply(gizmo.M);
  M.multiply(base(m));
  M.decompose(m.position, m.quaternion, m.scale);
  m.updateMatrixWorld(true);
  if (!gizmo && !spin) bases.delete(m);
}

/** Whole-subject drag preview: x → c + move + q·(s·(x − c)). Pass null to end the drag (kept until the rebuilt view arrives). */
export function setGizmoDelta(d) {
  const m = meshOf(); if (!m) return;
  if (!d) { if (gizmo) { gizmo.until = performance.now() + 30000; gizmo.endVersion = m.version; } applySubjectPose(); return; }
  const { centre: c, move, quaternion: q, scale: s } = d;
  const M = new THREE.Matrix4().makeTranslation(c.x + move.x, c.y + move.y, c.z + move.z)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(q))
    .multiply(new THREE.Matrix4().makeScale(s.x, s.y, s.z))
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  gizmo = { mesh: m, M, until: Infinity };
  applySubjectPose();
}

/** Turntable angle (radians) about a world-space centre; null stops the spin and puts the subject back. */
export function setSpin(angle, centre = null) {
  if (angle == null) { spin = null; applySubjectPose(); return; }
  if (!spin || centre) spin = { angle, centre: (centre || subjectCentre() || new THREE.Vector3()).clone() };
  spin.angle = angle;
  applySubjectPose();
}

export function subjectCentre() {
  const m = meshOf(); if (!m) return null;
  m.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3());
}

// a swapped-in photoreal view picks up the spin on the next frame
(function tick() { if (spin || gizmo) applySubjectPose(); requestAnimationFrame(tick); })();

window.FumocaSubjectPose = { apply: applySubjectPose, setGizmoDelta, setSpin, subjectCentre };
