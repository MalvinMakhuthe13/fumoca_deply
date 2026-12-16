import assert from 'node:assert/strict';
import { trackPoints, chainFromTracks, hingeFromTracks, spinFromTracks, curveFromSeries } from '../js/modules/skeleton-teach.js';
import { normalizeParts, partTransform } from '../js/modules/part-animator.js';

// a bright dot moving right 2px a frame is followed
const W = 64, H = 48, frames = [];
for (let f = 0; f < 8; f++) { const d = new Float32Array(W * H); for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) d[(20 + y) * W + 10 + f * 2 + x] = 1 - (x * x + y * y) / 10; frames.push({ w: W, h: H, data: d }); }
const tr = trackPoints(frames, [[10, 20]]);
assert.ok(Math.abs(tr[0][7][0] - 24) <= 1 && Math.abs(tr[0][7][1] - 20) <= 1, 'tracked ' + tr[0][7]);

// a chain that bends its last joint by 90°
const straight = [[0, 0], [10, 0], [20, 0]], bent = [[0, 0], [10, 0], [10, 10]];
const ch = chainFromTracks([[straight[0], bent[0]], [straight[1], bent[1]], [straight[2], bent[2]]]);
assert.equal(ch.length, 2); assert.ok(Math.abs(ch[1][0]) < 1e-6 && Math.abs(ch[1][1] - Math.PI / 2) < 1e-3);

// a door seen from above: the tip comes toward the camera (shorter) → ~60°
const deg = hingeFromTracks([[0, 0], [0, 0]], [[10, 0], [5, 0]]);
assert.ok(Math.abs(Math.abs(deg[1]) - 60) < 1, 'hinge ' + deg[1]);

// a blade going round once a second at 30 fps = 60 rpm
const hub = [], tip = []; for (let f = 0; f <= 30; f++) { hub.push([0, 0]); tip.push([Math.cos(f / 30 * 2 * Math.PI) * 10, Math.sin(f / 30 * 2 * Math.PI) * 10]); }
assert.ok(Math.abs(spinFromTracks(hub, tip, 30) - 60) < 1);
assert.equal(curveFromSeries([0, 5, 10], 10).curve.keys.at(-1).v, 1);

// a part taught as a chain bends the tip but not the root
const [part] = normalizeParts([{ id: 'l', name: 'Lace', box: { min: [0, -0.1, -0.1], max: [1, 0.1, 0.1] }, motion: { type: 'bend', pivot: [0, 0, 0], axis: [1, 0, 0], bendDir: [0, 1, 0], angle: 90, length: 1, chain: { frames: [[0, 0], [0, Math.PI / 2]] } } }]);
assert.ok(part.motion.chain, 'chain kept');
const T = partTransform(part, 1), root = T.apply([0.01, 0, 0]), tipP = T.apply([1, 0, 0]);
assert.ok(Math.hypot(root[0] - 0.01, root[1]) < 1e-3, 'root stays');
assert.ok(tipP[1] > 0.3 && tipP[0] < 0.9, 'tip curled ' + tipP);
console.log('anim-skeleton ok');
