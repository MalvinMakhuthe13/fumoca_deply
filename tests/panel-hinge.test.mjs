import assert from 'node:assert/strict';
import { fitPanelHinge, partTransform, normalizePart } from '../js/modules/part-animator.js';

// a car turned 19° (like the scanned Tazz): length along u, width along v, y up
const a = 19 * Math.PI / 180, U = [Math.cos(a), 0, Math.sin(a)], V = [-Math.sin(a), 0, Math.cos(a)];
const at = (u, v, y) => [U[0] * u + V[0] * v, y, U[2] * u + V[2] * v];
const pts = [], ids = {};
const panel = (name, f) => { const s = pts.length / 3; f(); ids[name] = Array.from({ length: pts.length / 3 - s }, (_, k) => s + k); };
// door on the +v side, from u −1 (rear edge) to u 3 (front edge; the car's front is +u)
panel('door', () => { for (let u = -1; u <= 3; u += 0.05) for (let y = 0; y <= 1.2; y += 0.05) pts.push(...at(u, 2, y)); });
// boot: the rear end (u −5), a sloped panel from y 0.4 to 1.4
panel('boot', () => { for (let v = -1.8; v <= 1.8; v += 0.05) for (let t = 0; t <= 1; t += 0.05) pts.push(...at(-5 + 0.3 * t, v, 0.4 + t)); });
// bonnet: front (u 3.5 → 5.5), flat at y 1.0
panel('bonnet', () => { for (let v = -1.8; v <= 1.8; v += 0.05) for (let u = 3.5; u <= 5.5; u += 0.05) pts.push(...at(u, v, 1.0)); });
const P = Float32Array.from(pts), centre = at(0, 0, 0.6);
const mv = (part, i) => partTransform(part, 1).apply([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
const make = (h) => normalizePart({ box: { min: [-9, -9, -9], max: [9, 9, 9] }, motion: { type: 'hinge', ...h } });

// door: vertical axis at its front edge, swings out (away from the car)
{
  const h = fitPanelHinge(P, ids.door, 'door', { centre, angle: 62 });
  assert.ok(Math.abs(h.axis[1]) > 0.999, 'vertical axis');
  const pu = h.pivot[0] * U[0] + h.pivot[2] * U[2];
  assert.ok(Math.abs(pu - 3) < 0.1, 'hinged at the front edge: u ' + pu.toFixed(2));
  const rear = ids.door[0], p = mv(make(h), rear), v = p[0] * V[0] + p[2] * V[2];
  assert.ok(v > 3, 'the rear edge swings out: v ' + v.toFixed(2));
}
// boot: across the car, top edge, lifts
{
  const h = fitPanelHinge(P, ids.boot, 'hatch', { centre, angle: 85 });   // a hatchback's tailgate swings right up
  assert.ok(Math.abs(h.axis[0] * V[0] + h.axis[2] * V[2]) > 0.99, 'axis across the car');
  assert.ok(Math.abs(h.pivot[1] - 1.4) < 0.06, 'top edge: ' + h.pivot[1].toFixed(2));
  const low = ids.boot.find(i => Math.abs(P[i * 3 + 1] - 0.4) < 1e-6);
  assert.ok(mv(make(h), low)[1] > 1.2, 'lifts up');
}
// bonnet: across the car, at the windscreen edge (nearer the middle), lifts
{
  const h = fitPanelHinge(P, ids.bonnet, 'bonnet', { centre, angle: 55 });
  assert.ok(Math.abs(h.axis[0] * V[0] + h.axis[2] * V[2]) > 0.99, 'axis across the car');
  const pu = h.pivot[0] * U[0] + h.pivot[2] * U[2];
  assert.ok(Math.abs(pu - 3.5) < 0.1, 'hinged at the windscreen edge: u ' + pu.toFixed(2));
  const tip = ids.bonnet[ids.bonnet.length - 1];
  assert.ok(mv(make(h), tip)[1] > 1.5, 'front edge lifts');
}
console.log('panel-hinge: all tests passed');
