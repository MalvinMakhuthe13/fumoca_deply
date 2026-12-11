// Solid scenes: the collision shell made from splats (no GPU, no AI).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildShell, CollisionShell } from '../js/modules/collision-shell.js';
import { normalizeCollision } from '../js/modules/collision-play.js';

let seed = 7;
// mulberry32: an even spread (a plain LCG puts pairs on lines and leaves holes)
const R = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
/** A 4 × 3 × 4 room (y up) with a table, plus mist floating in the air. */
function room() {
  const p = [], o = [];
  const quad = (n, f, a = 0.95) => { for (let i = 0; i < n; i++) { p.push(...f(R(), R())); o.push(a); } };
  quad(30000, (u, v) => [u * 4, 0, v * 4]); quad(20000, (u, v) => [u * 4, 3, v * 4]);
  quad(15000, (u, v) => [0, u * 3, v * 4]); quad(15000, (u, v) => [4, u * 3, v * 4]);
  quad(15000, (u, v) => [u * 4, v * 3, 0]); quad(15000, (u, v) => [u * 4, v * 3, 4]);
  quad(5000, (u, v) => [1.5 + u, 0.8, 1.5 + v]);                       // table top
  quad(1500, (u, v) => [1.5 + u * 0.05, v * 0.8, 1.5 + u * 0.05]);   // a leg
  quad(1500, (u) => [R() * 4, R() * 3, R() * 4], 0.06);                // mist
  return { pos: Float32Array.from(p), op: Float32Array.from(o) };
}

test('a room: free inside, solid walls and outside, the table is solid, mist is not', () => {
  const { pos, op } = room();
  const sh = new CollisionShell(buildShell(pos, op.length, { opacity: op, mode: 'room', seed: [3, 1.5, 3] }));
  assert.equal(sh.solidAt([3, 1.5, 3]), false, 'air where you stand');
  assert.equal(sh.solidAt([0.6, 2.2, 0.6]), false, 'air in a corner');
  assert.equal(sh.solidAt([0, 1.5, 2]), true, 'wall');
  assert.equal(sh.solidAt([2, 0.8, 2]), true, 'table top');
  assert.equal(sh.solidAt([2, -0.3, 2]) || sh.solidAt([2, 0.02, 2]), true, 'floor');
  // mist doesn't block: a ray across the room reaches the far wall
  const hit = sh.raycast([0.5, 1.5, 2], [1, 0, 0]);
  assert.ok(hit && hit.point[0] > 3.7, 'ray goes through the mist to the wall, got ' + hit?.point[0]);
  assert.deepEqual(hit.normal, [-1, 0, 0]);
});

test('ground, table top and pushing a sphere out of a wall', () => {
  const { pos, op } = room();
  const sh = new CollisionShell(buildShell(pos, op.length, { opacity: op, mode: 'room', seed: [3, 1.5, 3] }));
  const g = sh.ground([3, 2, 3]);
  assert.ok(g && Math.abs(g.point[1]) < 0.15, 'floor near y=0, got ' + g?.point[1]);
  const t = sh.ground([2, 2, 2]);
  assert.ok(t && Math.abs(t.point[1] - 0.8) < 0.15, 'table top near 0.8, got ' + t?.point[1]);
  const s = sh.sphere([3.95, 1.5, 2], 0.2);
  assert.ok(s.hit && s.push[0] < -0.05, 'pushed back into the room');
  assert.equal(sh.sphere([2, 2, 2], 0.2).hit, false, 'free in the middle');
});

test('object mode: a closed shape is solid all through; outdoors the ground is solid below', () => {
  const p = [], o = [];
  for (let i = 0; i < 20000; i++) { const a = R() * Math.PI * 2, b = Math.acos(2 * R() - 1); p.push(Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)); o.push(0.9); }
  const ball = new CollisionShell(buildShell(Float32Array.from(p), o.length, { opacity: Float32Array.from(o), scale: new Float32Array(o.length * 3).fill(0.03), mode: 'object' }));
  assert.equal(ball.solidAt([0, 0, 0]), true, 'inside a closed shape');
  assert.equal(ball.solidAt([0, 1.3, 0]), false, 'outside it');
  const q = [], w = [];
  for (let i = 0; i < 30000; i++) { const x = R() * 10, z = R() * 10; q.push(x, Math.sin(x) * 0.3, z); w.push(0.9); }
  for (let i = 0; i < 4000; i++) { q.push(4 + R(), 0.3 + R() * 2, 4 + R()); w.push(0.9); }   // a rock
  const out = new CollisionShell(buildShell(Float32Array.from(q), w.length, { opacity: Float32Array.from(w), mode: 'outdoor', seed: [2, 1.5, 8] }));
  assert.equal(out.solidAt([7.5, -0.2, 7.5]), true, 'under the ground is solid');
  assert.equal(out.solidAt([7.5, -5, 7.5]), true, 'deep under the ground too');
  assert.equal(out.solidAt([7.5, 1.5, 7.5]), false, 'open sky');
  const g = out.ground([7.5, 3, 7.5]);
  assert.ok(g && Math.abs(g.point[1] - Math.sin(7.5) * 0.3) < 0.35, 'stands on the ground');
});

test('saved settings are cleaned', () => {
  assert.equal(normalizeCollision(null), null);
  const c = normalizeCollision({ mode: 'room', detail: 99, solidness: -1, seed: [1, 2, 'x'], ballSize: 0 });
  assert.equal(c.mode, 'room'); assert.equal(c.detail, 2.5); assert.equal(c.solidness, 0); assert.equal(c.seed, null); assert.equal(c.ballSize, 0.3);
  assert.equal(normalizeCollision({ mode: 'object' }).walk, false, 'objects are not walked');
  assert.equal(normalizeCollision({ mode: 'nope' }).mode, 'object');
});
