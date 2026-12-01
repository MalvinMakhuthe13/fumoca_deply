import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

async function importSource(relativePath) {
  const source = fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}

const cameraUtils = await importSource('../../js/modules/camera-keyframe-utils.js');
const sessionStore = await importSource('../../js/modules/camera-session-store.js');

test('legacy local camera session keys are retained for migration', () => {
  assert.deepEqual(
    sessionStore.legacyCameraSessionKeys({
      geometryKey:'geo-1200-abcd',
      sceneIdentity:'cap.ply:120000:1700000000',
    }),
    ['local:geo-1200-abcd','local:cap.ply:120000:1700000000'],
  );
  assert.deepEqual(
    sessionStore.legacyCameraSessionKeys({geometryKey:'same',sceneIdentity:'same'}),
    ['local:same'],
  );
});

const from = {
  camera_state: {
    position:[0,0,0], target:[0,0,0], quaternion:[0,0,0,1], fov:60, zoom:1,
  },
};
const to = {
  camera_state: {
    position:[10,4,-2], target:[2,2,2], quaternion:[0,1,0,0], fov:90, zoom:2,
  },
};

test('camera state capture preserves position, orientation and controls target', () => {
  const camera = {
    position:{x:1,y:2,z:3},
    quaternion:{x:0,y:0.5,z:0,w:0.866},
    fov:55,
    zoom:1.25,
  };
  const controls = {target:{x:4,y:5,z:6}};
  const state = cameraUtils.captureCameraState(camera, controls);
  assert.deepEqual(state.position,[1,2,3]);
  assert.deepEqual(state.target,[4,5,6]);
  assert.equal(state.fov,55);
  assert.equal(state.zoom,1.25);
});

test('camera interpolation returns exact start and end poses', () => {
  assert.deepEqual(cameraUtils.interpolateCameraState(from,to,0),from.camera_state);
  assert.deepEqual(cameraUtils.interpolateCameraState(from,to,1),to.camera_state);
});

test('camera interpolation blends position, target, FOV and zoom', () => {
  const middle = cameraUtils.interpolateCameraState(from,to,0.5);
  assert.deepEqual(middle.position,[5,2,-1]);
  assert.deepEqual(middle.target,[1,1,1]);
  assert.equal(middle.fov,75);
  assert.equal(middle.zoom,1.5);
  const qLength = Math.hypot(...middle.quaternion);
  assert.ok(Math.abs(qLength-1)<1e-9,'interpolated quaternion must remain normalized');
});

test('camera sidecar parser accepts a valid portable session', () => {
  const parsed = sessionStore.parseCameraSessionSidecar({
    schema:'fumoca.camera-session',
    version:1,
    sceneName:'Test scene',
    states:[{
      id:'camera-1',
      time_offset:0,
      camera_state:{position:[1,2,3],quaternion:[0,0,0,1]},
    }],
  });
  assert.equal(parsed.states.length,1);
  assert.equal(parsed.states[0].id,'camera-1');
});

test('camera sidecar parser rejects unsupported and malformed sessions', () => {
  assert.throws(()=>sessionStore.parseCameraSessionSidecar({schema:'wrong',version:1,states:[]}),/Unsupported/);
  assert.throws(()=>sessionStore.parseCameraSessionSidecar({
    schema:'fumoca.camera-session',
    version:1,
    states:[{time_offset:0,camera_state:{position:[1,2],quaternion:[0,0,0,1]}}],
  }),/invalid keyframe/);
});
