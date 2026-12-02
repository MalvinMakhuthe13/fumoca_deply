// cap.edited (1) (5f1c66c7, public) has 8 legacy splat_motion_states rows from
// 22 Nov 2026 that store only the look-at point. The viewer used that point as
// the camera position too, parking the camera on its target (distance 0).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { poseFromMotionState, resolveCameraPosition } from '../js/modules/4d-engine.js';

// The real anchor stored on all 8 rows.
const legacy = { time_offset: 0, viewport_anchor: { x: 50, y: 42, wx: -0.14819359779357907, wy: -3.1557310223579402, wz: 0.37916040420532227 } };
const pose = poseFromMotionState(legacy);
assert.equal(pose.legacy, true);
assert.equal(pose.position, null, 'a look-at point is not a camera position');
assert.deepEqual(pose.target, { x: -0.14819359779357907, y: -3.1557310223579402, z: 0.37916040420532227 });
assert.equal(pose.fov, null, 'legacy rows never stored a field of view; do not force 60°');

// Viewer framed the cap: camera 15.66 from its target (values from production).
const camera = { x: 12.51, y: 3.03, z: 15.09 };
const target = { x: -0.04, y: -2.39, z: -0.12 };
const before = Math.hypot(camera.x - target.x, camera.y - target.y, camera.z - target.z);
const next = resolveCameraPosition(pose, camera, target);
const after = Math.hypot(next.x - pose.target.x, next.y - pose.target.y, next.z - pose.target.z);
assert.ok(after > 1, `camera must not sit on its target (distance ${after})`);
assert.ok(Math.abs(after - before) < 1e-9, 'orbit distance is preserved');

// Full v1 poses still use their stored camera position.
const full = { viewport_anchor: { pose: { version: 1, position: { x: 1, y: 2, z: 3 }, target: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, fov: 50, zoom: 1 } } };
assert.deepEqual(resolveCameraPosition(poseFromMotionState(full), camera, target), { x: 1, y: 2, z: 3 });
assert.equal(poseFromMotionState({ viewport_anchor: { x: 50, y: 42 } }), null);

// Playback and Studio fly-to both use the offset path for target-only poses.
const [engine, timeline] = await Promise.all([
  readFile(new URL('../js/modules/4d-engine.js', import.meta.url), 'utf8'),
  readFile(new URL('../js/modules/studio-timeline.js', import.meta.url), 'utf8'),
]);
assert.match(engine, /const pos = resolveCameraPosition\(\{ target: tgt \}, cam\.position, ctrls\.target\)/);
assert.doesNotMatch(engine, /position: pt, quaternion: null, target: pt/, 'legacy anchors must not become camera positions');
assert.match(timeline, /const endPosition = pose\.position \|\| \{/);
console.log('4D legacy anchors: camera keeps its distance (15.66 → 15.66) instead of parking on the look-at point; full poses unchanged.');
