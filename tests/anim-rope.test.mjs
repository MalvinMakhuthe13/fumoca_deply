import assert from 'node:assert/strict';
import { solidGrid, simulateRopeDrop, ropeTransform } from '../js/modules/rope-drop.js';
import { normalizeParts, partTransform } from '../js/modules/part-animator.js';
// a table top (y = 0) and a lace sticking out sideways 20 cm above it, tied at its root
const pts = []; for (let x = -40; x <= 80; x++) for (let z = -40; z <= 40; z++) pts.push(x * 0.01, 0, z * 0.01);
const lace = []; for (let k = 0; k <= 50; k++) lace.push(k * 0.01, 0.2, 0);
const all = new Float32Array([...pts, ...lace]), count = all.length / 3, laceIdx = Array.from({ length: 51 }, (_, k) => pts.length / 3 + k);
const world = solidGrid(all, count, laceIdx, 0.02);
assert.ok(world.solid([0.1, 0.005, 0]) && !world.solid([0.1, 0.1, 0]));
const r = simulateRopeDrop({ pivot: [0, 0.2, 0], axis: [1, 0, 0], length: 0.5, up: [0, 1, 0], world, n: 20 });
assert.ok(r.frames.length > 10, 'frames ' + r.frames.length);
const last = r.frames.at(-1), ys = []; for (let k = 0; k < 20; k++) ys.push(last[k * 3 + 1]);
assert.ok(Math.abs(ys[0] - 0.2) < 1e-6, 'the tied end stays');
assert.ok(ys[19] < 0.08 && ys[19] > 0.0, 'the tip lies on the table, not in it: ' + ys[19]);
assert.ok(Math.min(...ys) > -0.001, 'nothing through the table');
// lying on the table, it is shorter in x than its length: it bent / curled, it did not stay straight
assert.ok(last[19 * 3] < 0.45, 'it fell: tip x ' + last[19 * 3]);
// played on the splats: t = 0 is as scanned, t = 1 is where it settled
const [part] = normalizeParts([{ id: 'l', name: 'Lace', box: { min: [0, 0.19, -0.01], max: [0.5, 0.21, 0.01] }, motion: { type: 'bend', pivot: [0, 0.2, 0], axis: [1, 0, 0], bendDir: [0, -1, 0], angle: 60, length: 0.5, rope: r } }]);
assert.ok(part.motion.rope, 'rope kept');
const T0 = partTransform(part, 0), T1 = partTransform(part, 1);
const tip0 = T0.apply([0.5, 0.2, 0]), tip1 = T1.apply([0.5, 0.2, 0]);
assert.ok(Math.hypot(tip0[0] - 0.5, tip0[1] - 0.2) < 0.02, 'as scanned at 0: ' + tip0);
assert.ok(Math.abs(tip1[1] - ys[19]) < 0.02, 'settled at 1: ' + tip1);
console.log('anim-rope ok', { frames: r.frames.length, tip: last.slice(57, 60) });
