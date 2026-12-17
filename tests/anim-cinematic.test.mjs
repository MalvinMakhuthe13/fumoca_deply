import assert from 'node:assert/strict';
import { findBeats, beatPulse, focalToFov, FORMATS } from '../js/modules/cinematic-recorder.js';
// a kick every 0.5 s (120 bpm) over quiet noise
const rate = 22050, n = rate * 4, s = new Float32Array(n);
let seed = 3; const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5);
for (let i = 0; i < n; i++) { s[i] = rnd() * 0.02; const ph = (i / rate) % 0.5; if (ph < 0.08) s[i] += Math.sin(i / rate * 2 * Math.PI * 60) * Math.exp(-ph * 40); }
const b = findBeats(s, rate);
assert.ok(b.length >= 6 && b.length <= 9, 'beats ' + b);
for (let k = 1; k < b.length; k++) assert.ok(Math.abs((b[k] - b[k - 1]) - 0.5) < 0.06, 'steady 0.5 s apart: ' + b);
assert.ok(beatPulse(b, b[2]) > 0.99 && beatPulse(b, b[2] + 0.3) < 0.25);
assert.ok(Math.abs(focalToFov(50) - 27) < 0.5 && Math.abs(focalToFov(24) - 53.1) < 0.5, 'lens maths');
assert.ok(focalToFov(24, 9 / 16) > focalToFov(24, 16 / 9), 'tall formats see more top to bottom');
assert.equal(FORMATS.shorts.h, 1920);
console.log('anim-cinematic ok');
