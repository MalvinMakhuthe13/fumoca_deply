import test from 'node:test';
import assert from 'node:assert/strict';
import { captureCameraState, interpolateCameraState } from '../js/modules/camera-keyframe-utils.js';

test('captureCameraState serializes camera position, quaternion, target and lens values', () => {
  const camera = {
    position: { x: 1, y: 2, z: 3 },
    quaternion: { x: 0, y: 0, z: 0, w: 1 },
    fov: 55,
    zoom: 1.25,
  };
  const controls = { target: { x: 4, y: 5, z: 6 } };
  assert.deepEqual(captureCameraState(camera, controls), {
    position: [1, 2, 3],
    quaternion: [0, 0, 0, 1],
    target: [4, 5, 6],
    fov: 55,
    zoom: 1.25,
  });
});

test('captureCameraState rejects missing camera data instead of saving an incomplete keyframe', () => {
  assert.throws(
    () => captureCameraState(null, null),
    /active renderer has no camera position\/quaternion/
  );
});

test('interpolateCameraState blends position, target, fov and zoom', () => {
  const from = { camera_state: {
    position: [0, 2, 4], target: [0, 0, 0], quaternion: [0, 0, 0, 1], fov: 40, zoom: 1,
  } };
  const to = { camera_state: {
    position: [10, 4, 0], target: [2, 4, 6], quaternion: [0, 0, 0, 1], fov: 60, zoom: 3,
  } };
  assert.deepEqual(interpolateCameraState(from, to, 0.5), {
    position: [5, 3, 2],
    target: [1, 2, 3],
    quaternion: [0, 0, 0, 1],
    fov: 50,
    zoom: 2,
  });
});

test('interpolateCameraState uses shortest-path normalized quaternion interpolation', () => {
  const from = { camera_state: { quaternion: [0, 0, 0, 1] } };
  const to = { camera_state: { quaternion: [0, 0, 1, 0] } };
  const result = interpolateCameraState(from, to, 0.5);
  assert.ok(Math.abs(Math.hypot(...result.quaternion) - 1) < 1e-10);
  assert.ok(Math.abs(result.quaternion[2] - Math.SQRT1_2) < 1e-10);
  assert.ok(Math.abs(result.quaternion[3] - Math.SQRT1_2) < 1e-10);
});

test('interpolateCameraState clamps interpolation amount', () => {
  const from = { camera_state: { position: [1, 2, 3], quaternion: [0, 0, 0, 1] } };
  const to = { camera_state: { position: [4, 5, 6], quaternion: [0, 0, 0, 1] } };
  assert.deepEqual(interpolateCameraState(from, to, -1).position, [1, 2, 3]);
  assert.deepEqual(interpolateCameraState(from, to, 2).position, [4, 5, 6]);
});
