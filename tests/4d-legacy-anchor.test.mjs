// Camera Director integration (3 Dec 2026): keyframes of every era must load
// safely in the recovered engine, and author media URLs must never execute.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

globalThis.window = globalThis.window || {};
const { normalizeCameraKeyframe, safeMediaUrl } = await import('../js/modules/camera-keyframe-compat.js');

// 1. Look-at-only rows (cap.edited (1), 22 Nov 2026): no camera position is
//    invented from the look-at point, so the camera can never park on it.
const legacy = { time_offset: 0, viewport_anchor: { x: 50, y: 42, wx: -0.14819359779357907, wy: -3.1557310223579402, wz: 0.37916040420532227 } };
const l = normalizeCameraKeyframe(legacy);
assert.equal(l.camera_state, undefined, 'a look-at point is not a camera position');
assert.equal(l.viewport_anchor.pose, undefined);

// 2. Full Nov-22 poses (main's format) become editable Director views.
const pose = { version: 1, position: { x: 1, y: 2, z: 3 }, target: { x: 0, y: 0, z: 0 }, quaternion: { x: 0, y: 0.1, z: 0, w: 0.99 }, fov: 50, zoom: 1 };
const p = normalizeCameraKeyframe({ time_offset: 2, viewport_anchor: { pose } });
assert.deepEqual(p.camera_state.position, [1, 2, 3]);
assert.deepEqual(p.camera_state.target, [0, 0, 0]);
assert.equal(p.camera_state.fov, 50);

// 3. Director views carry viewport_anchor.pose for the master timeline and
//    the published viewer.
const d = normalizeCameraKeyframe({ time_offset: 4, camera_state: { position: [4, 5, 6], target: [1, 1, 1], quaternion: [0, 0, 0, 1], fov: 45, zoom: 1 } });
assert.deepEqual(d.viewport_anchor.pose.position, { x: 4, y: 5, z: 6 });
assert.deepEqual(d.viewport_anchor.pose.target, { x: 1, y: 1, z: 1 });
assert.equal(d.viewport_anchor.pose.version, 1);
assert.equal(d.viewport_anchor.wx, 1);

// 4. Only http(s) and same-origin blob: media URLs survive.
for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<script>alert(1)</script>', 'data:audio/wav;base64,AAAA', 'vbscript:x', ' javascript:alert(1)']) {
  assert.equal(safeMediaUrl(bad), '', `must block ${bad}`);
}
assert.equal(safeMediaUrl('https://cdn.example.com/a.mp3'), 'https://cdn.example.com/a.mp3');

// 5. Wiring: audio uses the guard; playback never drives the camera from
//    wx/wy/wz; the master timeline is paused before the Director plays.
const engine = await readFile(new URL('../js/modules/4d-engine.js', import.meta.url), 'utf8');
assert.match(engine, /const audioUrl = safeMediaUrl\(record\?\.ambient_audio_url\)/);
assert.match(engine, /S\.audioEl=new Audio\(audioUrl\)/);
assert.doesNotMatch(engine, /new Audio\(record\.ambient_audio_url\)/);
assert.doesNotMatch(engine, /position\.set\([^)]*\bwx\b/, 'camera position is never set from a look-at anchor');
assert.match(engine, /FumocaStudioInit\.pause\(\)/);
assert.match(engine, /states\.forEach\(\(state, index\) => \{ states\[index\] = normalizeCameraKeyframe/, 'saved views keep viewport_anchor.pose in memory too');
assert.match(engine, /persistMotionStates\(S\.record,states,window\._fumocaSupabase,\{ key:CAMERA_STATES_FIELD \}\)/);
console.log('Camera Director keyframes: legacy look-at rows stay target-only, Nov-22 poses become editable views, Director views feed the master timeline, unsafe media URLs blocked.');
