// AutoFix must never aim the camera at its stand-in box, and never save it.
// Published records carry that box (center 0, radius 1.5) in meta.bounding_box
// because earlier versions saved it; for a scan far from the origin the
// camera then looked at empty space and the scan "disappeared".
import assert from 'node:assert/strict';
import * as THREE from '../vendor/three/0.180.0/build/three.module.js';
import { register } from 'node:module';

// auto-fix.js imports the bare 'three': map it to the vendored build.
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: ${JSON.stringify(new URL('../vendor/three/0.180.0/build/three.module.js', import.meta.url).href)}, shortCircuit: true };
  return next(spec, ctx);
}`));

const listeners = {};
globalThis.window = globalThis;
globalThis.addEventListener = (t, f) => { (listeners[t] ||= []).push(f); };
globalThis.dispatchEvent = () => true;
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
globalThis.document = { getElementById: () => null, querySelectorAll: () => [], documentElement: { dataset: {} }, addEventListener() {} };
globalThis.localStorage = { getItem: () => null, setItem() {} };
const logs = []; const log = console.log; console.log = (...a) => { logs.push(a.join(' ')); };

const { default: AutoFix } = await import('../js/modules/auto-fix.js');
console.log = log;

const scanCenter = new THREE.Vector3(-0.45, -73.87, -20.37);
const camera = new THREE.PerspectiveCamera(55, 1, 0.01, 1000);
camera.position.set(-0.45, -70, -15);
const controls = { target: scanCenter.clone(), update() {}, minDistance: 0, maxDistance: Infinity };
window._fumocaViewerCamera = camera;
window._fumocaViewerControls = controls;
const writes = [];
window._fumocaSupabase = { from: () => ({ update: (v) => { writes.push(v); return { eq: async () => ({}) }; } }) };

// 1. A record holding the saved stand-in box, no live positions: nothing moves, nothing is saved.
window._fumocaCurrentRecord = { id: 'rec1', meta: { bounding_box: { center: { x: 0, y: 0, z: 0 }, radius: 1.5, min: { x: -1.5, y: -1.5, z: -1.5 }, max: { x: 1.5, y: 1.5, z: 1.5 } } } };
const before = camera.position.clone();
assert.equal(await AutoFix.run(window._fumocaCurrentRecord), false, 'no real bounds: no refit');
assert.ok(camera.position.equals(before), 'camera stays where the viewer framed it');
assert.ok(controls.target.equals(scanCenter), 'target stays on the scan, not the origin');
assert.equal(writes.length, 0, 'the stand-in box is never saved');

// 2. Automatic run on viewerReady after the viewer framed the scan itself: skipped.
window._fumocaCameraFitted = true;
for (const f of listeners['fumoca:viewerReady'] || []) await f();
assert.ok(controls.target.equals(scanCenter), 'viewer framing is kept');
window._fumocaCameraFitted = false;

// 3. A real saved box still frames the camera on it.
window._fumocaCurrentRecord = { id: 'rec2', meta: { bounding_box: { center: { x: 2, y: 3, z: 4 }, radius: 2, min: { x: 0, y: 1, z: 2 }, max: { x: 4, y: 5, z: 6 } } } };
assert.equal(await AutoFix.run(window._fumocaCurrentRecord), true);
assert.deepEqual(controls.target.toArray(), [2, 3, 4], 'real bounds are used');

console.log('auto-fix: stand-in bounds never aim the camera or get saved; real bounds still frame');

// The published Spark viewer aims at the subject, not at a box inflated by stray splats.
const { subjectFrame } = await import('../js/modules/subject-frame.js');
const pts = [];
for (let i = 0; i < 5000; i++) pts.push(-1 + Math.random() * 0.4, 1.5 + Math.random() * 0.3, 4 + Math.random() * 0.5);   // the shoe
for (let i = 0; i < 40; i++) pts.push(200 + i, -150, 90);                                                                // stray far splats
const f = subjectFrame(new Float32Array(pts));
assert.ok(f.robust, 'stray splats detected');
assert.ok(Math.abs(f.center[0] + 0.8) < 0.1 && Math.abs(f.center[1] - 1.65) < 0.1 && Math.abs(f.center[2] - 4.25) < 0.1, 'centred on the shoe');
assert.ok(f.radius < 1, 'radius of the shoe, not of the strays');
const clean = subjectFrame(new Float32Array(pts.slice(0, 15000)));
assert.equal(clean.robust, false, 'a clean scan keeps its full box');
console.log('subject-frame: aims at the subject, ignores stray far-away splats');
