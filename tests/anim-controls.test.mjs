import assert from 'node:assert/strict';
import { normalizeControls, fireTarget } from '../js/modules/game-controls.js';
import { KITS } from '../js/modules/product-kits.js';
const c = normalizeControls([{ label: 'Open', key: 'e', target: { type: 'part', id: 'p1', to: 'step' }, x: 2, tap: 1 }, { target: { type: 'part' } }, { target: { type: 'reset' } }, { label: '<b>', target: { type: 'weird', id: 'x' } }]);
assert.equal(c.length, 3, 'a part control without a part is dropped');
assert.equal(c[0].x, 1); assert.equal(c[0].tap, true); assert.equal(c[0].target.to, 'step');
const calls = [];
const parts = { run: (id, to) => calls.push(['run', id, to]), runStep: (id) => calls.push(['step', id]), explode: (to) => calls.push(['explode', to]), list: () => [{ id: 'a' }, { id: 'b' }] };
fireTarget({ type: 'part', id: 'p1', to: 'step' }, { parts });
fireTarget({ type: 'part', id: 'p1', to: 'open' }, { parts });
fireTarget({ type: 'hotspot', id: 'h' }, { parts, hotspots: { activate: (id) => calls.push(['hs', id]) || true } });
fireTarget({ type: 'reset' }, { parts, animator: { resetGrabs: () => calls.push(['grabs']) } });
assert.deepEqual(calls.map(x => x.join(':')), ['step:p1', 'run:p1:open', 'hs:h', 'run:a:close', 'run:b:close', 'grabs']);
// the new kits: a lid first, then pieces that don't wait for each other
for (const k of ['bucket', 'pizzaBox', 'bag', 'sweet', 'gum', 'mealBox']) assert.ok(KITS[k]?.steps?.length >= 2, k);
assert.ok(KITS.bucket.steps.slice(1).every(s => s.order === 2));
console.log('anim-controls ok');
