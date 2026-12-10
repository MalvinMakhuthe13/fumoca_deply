import assert from 'node:assert/strict';
import { PartAnimator, normalizeParts } from '../js/modules/part-animator.js';
import { KITS, kitHotspot } from '../js/modules/product-kits.js';
import { readFileSync } from 'node:fs';

class V3 { set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; } }
class Q4 { set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; } }
class C3 { setRGB(r, g, b) { this.r = r; this.g = g; this.b = b; return this; } }
const THREE = { Vector3: V3, Quaternion: Q4, Color: C3 };
globalThis.requestAnimationFrame ??= (f) => setTimeout(() => f(performance.now()), 4);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

// 1. every kit step names a part kind the Parts tab knows
{
  const src = readFileSync(new URL('../js/modules/parts-panel.js', import.meta.url), 'utf8');
  const kinds = new Set([...src.matchAll(/^\s+(\w+):\s*\{ label:/gm)].map(m => m[1]));
  for (const [id, k] of Object.entries(KITS)) {
    assert.ok(k.steps.length >= 1 && k.label, id);
    for (const st of k.steps) {
      assert.ok(kinds.has(st.kind), `${id}: unknown part kind ${st.kind}`);
      assert.ok(st.ask && st.hotspot, `${id}: step text`);
    }
  }
  assert.ok(Object.keys(KITS).length >= 12, 'a good range of products');
}

// 2. the hotspot a step makes: pinned on top of the piece, runs the step straight away
{
  const part = { id: 'p1', box: { min: [0, 0, 0], max: [1, 2, 1] } };
  const h = kitHotspot(part, KITS.perfume.steps[1], KITS.perfume);
  assert.equal(h.id, 'hs_kit_p1'); assert.equal(h.title, 'Spray');
  assert.deepEqual([h.wx, h.wy, h.wz], [0.5, 2, 0.5]);
  assert.equal(h.autoRunActions, true); assert.equal(h.showCard, false);
  assert.deepEqual(h.actions[0].action, { type: 'part', partId: 'p1', step: true });
  assert.ok(h.actions[0].fromExperience);
  // a kit with no order (a car): plain toggle
  assert.equal(kitHotspot(part, KITS.car.steps[0], KITS.car).actions[0].action.step, false);
}

// 3. steps run in order: spray on a capped perfume takes the cap off first
{
  const rows = [];
  const add = (n, f) => { const s = rows.length; for (let i = 0; i < n; i++) rows.push({ c: f(i), s: [0.01, 0.01, 0.01], q: [0, 0, 0, 1], a: 1, col: [1, 1, 1] }); return s; };
  add(300, i => [((i * 7) % 30) / 30 * 0.4 - 0.2, (i % 17) / 17 * 0.8, ((i * 13) % 30) / 30 * 0.4 - 0.2]);   // bottle
  const capAt = add(100, i => [((i * 7) % 10) / 10 * 0.1 - 0.05, 0.9 + (i % 10) / 10 * 0.1, ((i * 3) % 10) / 10 * 0.1 - 0.05]);
  const nozAt = add(60, i => [((i * 7) % 6) / 6 * 0.06 - 0.03, 0.82 + (i % 6) / 6 * 0.04, ((i * 3) % 6) / 6 * 0.06 - 0.03]);
  const mesh = { packedSplats: { numSplats: rows.length,
    forEachSplat(cb) { rows.forEach((r, i) => cb(i, { x: r.c[0], y: r.c[1], z: r.c[2] }, { x: r.s[0], y: r.s[1], z: r.s[2] }, { x: r.q[0], y: r.q[1], z: r.q[2], w: r.q[3] }, r.a, { r: 1, g: 1, b: 1 })); },
    setSplat(i, c, s, q, a) { rows[i] = { ...rows[i], c: [c.x, c.y, c.z] }; } } };
  const parts = normalizeParts([
    { id: 'cap', name: 'Cap', box: { min: [-0.06, 0.89, -0.06], max: [0.06, 1.01, 0.06] }, group: 'Perfume', order: 1, motion: { type: 'lift', axis: [0, 1, 0], angle: 0, lift: 0.4, duration: 0.05 } },
    { id: 'noz', name: 'Nozzle', box: { min: [-0.04, 0.81, -0.04], max: [0.04, 0.87, 0.04] }, group: 'Perfume', order: 2, springBack: true, motion: { type: 'slide', axis: [0, 1, 0], distance: -0.02, duration: 0.05 } },
  ]);
  const a = new PartAnimator(THREE, mesh, parts);
  const order = [];
  globalThis.dispatchEvent = (e) => { if (e.type === 'fumoca:partMove') order.push(`${e.detail.id}:${e.detail.to}`); return true; };
  globalThis.CustomEvent = class { constructor(type, o) { this.type = type; this.detail = o?.detail; } };
  await a.runStep('noz');
  assert.deepEqual(order, ['cap:open', 'noz:open', 'noz:closed'], 'cap first, then the press springs back: ' + order);
  assert.ok(rows[capAt].c[1] > 1.2, 'cap is off');
  order.length = 0;
  await a.runStep('noz');
  assert.deepEqual(order, ['noz:open', 'noz:closed'], 'cap already off: just spray');
  order.length = 0;
  await a.runStep('cap');                       // put the cap back
  assert.deepEqual(order, ['cap:closed']);
  assert.ok(Math.abs(rows[capAt].c[1] - 0.9) < 1e-6, 'cap back on');
  order.length = 0;
  await a.runStep('cap');                       // cap off on its own: doesn't spray
  assert.deepEqual(order, ['cap:open']);
  assert.ok(Math.abs(rows[nozAt].c[1] - 0.82) < 1e-6, 'nozzle untouched');
  a.dispose();
}

console.log('product-kits: all tests passed');
