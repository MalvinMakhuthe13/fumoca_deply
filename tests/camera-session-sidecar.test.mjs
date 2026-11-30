import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCameraSessionSidecar } from '../js/modules/camera-session-store.js';

const validState = {
  id: 'kf-1',
  step_label: 'Front view',
  time_offset: 0,
  camera_state: {
    position: [0, 1, 5],
    quaternion: [0, 0, 0, 1],
    target: [0, 0, 0],
    fov: 50,
    zoom: 1,
  },
};

test('accepts a versioned FUMOCA camera sidecar', () => {
  const parsed = parseCameraSessionSidecar({
    schema: 'fumoca.camera-session',
    version: 1,
    format: 'ply',
    sceneName: 'cap.ply',
    states: [validState],
  });
  assert.equal(parsed.format, 'ply');
  assert.equal(parsed.states.length, 1);
  assert.deepEqual(parsed.states[0].camera_state.position, [0, 1, 5]);
});

test('rejects an unsupported sidecar version', () => {
  assert.throws(() => parseCameraSessionSidecar({
    schema: 'fumoca.camera-session',
    version: 99,
    states: [],
  }), /Unsupported FUMOCA camera sidecar/);
});

test('rejects keyframes with missing camera transforms', () => {
  assert.throws(() => parseCameraSessionSidecar({
    schema: 'fumoca.camera-session',
    version: 1,
    states: [{ time_offset: 0, camera_state: { position: [0, 0, 1] } }],
  }), /invalid keyframe/);
});

test('rejects invalid JSON text', () => {
  assert.throws(() => parseCameraSessionSidecar('{bad json'), /not valid JSON/);
});
