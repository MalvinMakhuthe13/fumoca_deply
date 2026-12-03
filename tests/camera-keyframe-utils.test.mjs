import test from 'node:test';
import assert from 'node:assert/strict';
import { captureCameraState, interpolateCameraState } from '../js/modules/camera-keyframe-utils.js';

test('captures camera position, quaternion, target and lens values', () => {
  assert.deepEqual(captureCameraState({
    position: { x: 1, y: 2, z: 3 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, fov: 55, zoom: 1.25,
  }, { target: { x: 4, y: 5, z: 6 } }), {
    position: [1, 2, 3], quaternion: [0, 0, 0, 1], target: [4, 5, 6], fov: 55, zoom: 1.25,
  });
});

test('rejects missing camera state', () => {
  assert.throws(() => captureCameraState(null, null), /no camera position\/quaternion/);
});

test('interpolates position, target, field of view and zoom', () => {
  const a = { camera_state: { position: [0, 2, 4], target: [0, 0, 0], quaternion: [0, 0, 0, 1], fov: 40, zoom: 1 } };
  const b = { camera_state: { position: [10, 4, 0], target: [2, 4, 6], quaternion: [0, 0, 0, 1], fov: 60, zoom: 3 } };
  assert.deepEqual(interpolateCameraState(a, b, 0.5), {
    position: [5, 3, 2], target: [1, 2, 3], quaternion: [0, 0, 0, 1], fov: 50, zoom: 2,
  });
});

test('slerps along the shortest quaternion path and normalizes the result', () => {
  const result = interpolateCameraState(
    { camera_state: { quaternion: [0, 0, 0, 1] } },
    { camera_state: { quaternion: [0, 0, 1, 0] } }, 0.5
  );
  assert.ok(Math.abs(Math.hypot(...result.quaternion) - 1) < 1e-10);
  assert.ok(Math.abs(result.quaternion[2] - Math.SQRT1_2) < 1e-10);
  assert.ok(Math.abs(result.quaternion[3] - Math.SQRT1_2) < 1e-10);
});

test('clamps interpolation amount to the endpoints', () => {
  const a = { camera_state: { position: [1, 2, 3], quaternion: [0, 0, 0, 1] } };
  const b = { camera_state: { position: [4, 5, 6], quaternion: [0, 0, 0, 1] } };
  assert.deepEqual(interpolateCameraState(a, b, -1).position, [1, 2, 3]);
  assert.deepEqual(interpolateCameraState(a, b, 2).position, [4, 5, 6]);
});
