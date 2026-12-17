// Selections on real scans must stop at the surface you can see, even though
// most splats are faint (opacity < 0.2) and only look solid stacked together.
import assert from 'node:assert/strict';
import { selectVisibleScreenPoints } from '../js/modules/screen-space-selection.js';

// Two faint layers under the same 40×40 px square: a front panel at depth 5
// and the back of the object at depth 7, plus a little haze at depth 3.
const pts = [];
let seed = 9; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < 4000; i++) pts.push({ x: 10 + rnd() * 40, y: 10 + rnd() * 40, depth: 5 + rnd() * 0.05, o: 0.12, side: 'front' });
for (let i = 0; i < 4000; i++) pts.push({ x: 10 + rnd() * 40, y: 10 + rnd() * 40, depth: 7 + rnd() * 0.05, o: 0.12, side: 'back' });
for (let i = 0; i < 60; i++) pts.push({ x: 10 + rnd() * 40, y: 10 + rnd() * 40, depth: 3, o: 0.1, side: 'haze' });
const base = { count: pts.length, isAlive: () => true, project: (i) => ({ ...pts[i], visible: true }), contains: () => true, cellSize: 4, depthTolerance: 0.025, width: 64, height: 64, radius: () => 6 };

const old = selectVisibleScreenPoints({ ...base, isOccluder: (i) => pts[i].o >= 0.35 });
assert.ok(old.some(i => pts[i].side === 'back'), 'sanity: the old per-splat test goes through faint scans');

const sel = selectVisibleScreenPoints({ ...base, isOccluder: (i) => pts[i].o >= 0.35, alpha: (i) => pts[i].o });
const count = (s) => sel.filter(i => pts[i].side === s).length;
assert.ok(count('front') > 3600, `front panel selected (${count('front')})`);
assert.equal(count('back'), 0, 'the back of the object is never selected');

// A brush stroke keeps the surface it started on: after the front is erased,
// a second dab over the same spot must not take the back.
const cache = new Map();
const first = selectVisibleScreenPoints({ ...base, alpha: (i) => pts[i].o, surfaceCache: cache });
const erased = new Set(first);
const second = selectVisibleScreenPoints({ ...base, isAlive: (i) => !erased.has(i), alpha: (i) => pts[i].o, surfaceCache: cache });
assert.equal(second.filter(i => pts[i].side === 'back').length, 0, 'a second dab does not dig into the back');

console.log('Front-surface selection: faint surfaces stop the selection; brush strokes do not dig through');
