import assert from 'node:assert/strict';
import { GrabWorld } from '../js/modules/grab-play.js';

// A small room as splats (y up): a floor, a table, a bottle standing on the table,
// a bin (open box) on the floor, and a wall at x = 2.
const pts = [], add = (x, y, z) => pts.push(x, y, z);
const s = 0.025;
for (let x = -2; x <= 2.5; x += s * 2) for (let z = -1; z <= 1; z += s * 2) add(x, 0, z);                       // floor
for (let x = -0.5; x <= 0.5; x += s) for (let z = -0.4; z <= 0.4; z += s) add(x, 0.8, z);                      // table top
for (const [lx, lz] of [[-0.45, -0.35], [0.45, -0.35], [-0.45, 0.35], [0.45, 0.35]]) for (let y = 0; y < 0.8; y += s) add(lx, y, lz);   // legs
// bin at x 1.2..1.6, walls 0.4 high, open on top
for (let y = 0; y <= 0.4; y += s) for (let t = 0; t <= 1; t += 0.05) { add(1.2 + t * 0.4, y, -0.2); add(1.2 + t * 0.4, y, 0.2); add(1.2, y, -0.2 + t * 0.4); add(1.6, y, -0.2 + t * 0.4); }
for (let y = 0; y <= 1.6; y += s) for (let z = -1; z <= 1; z += s * 2) add(2, y, z);                            // wall
const sceneEnd = pts.length / 3;
// the bottle: a cylinder r 0.06, from the table top (0.8) to 1.1
for (let y = 0.81; y <= 1.1; y += 0.012) for (let a = 0; a < 6.283; a += 0.25) { add(Math.cos(a) * 0.06, y, Math.sin(a) * 0.06); add(Math.cos(a) * 0.03, y, Math.sin(a) * 0.03); }
const bottle = []; for (let i = sceneEnd; i < pts.length / 3; i++) bottle.push(i);
const positions = Float32Array.from(pts);
const rest = { positions, count: positions.length / 3 };
const binGoal = { min: [1.2, 0, -0.2], max: [1.6, 0.5, 0.2] };
const W = () => new GrabWorld(rest, [{ id: 'bottle', members: bottle, goal: binGoal }]);
const lowAt = (w) => 0.81 + w.pose('bottle')[1];

// 1. standing on the table it is fine where it is; let go there: it stays put
{
  const w = W();
  const f = w.release('bottle');
  assert.ok(f.length < 30, 'comes to rest quickly: ' + f.length);
  assert.ok(Math.abs(w.pose('bottle')[1]) < w.cell * 1.5, 'still on the table: ' + w.pose('bottle')[1]);
}

// 2. lift it and let go: it falls back onto the table, not through it
{
  const w = W();
  w.carry('bottle', [0, 0.4, 0]);
  assert.ok(Math.abs(w.pose('bottle')[1] - 0.4) < 1e-9, 'lifted freely');
  const f = w.release('bottle');
  assert.ok(Math.abs(lowAt(w) - 0.8) < w.cell * 2, 'lands on the table top: bottom at ' + lowAt(w).toFixed(3));
  assert.ok(f.length > 10 && f.length < 200, 'falls over time: ' + f.length + ' frames');
}

// 3. carry it into the wall: it stops at the wall
{
  const w = W();
  w.carry('bottle', [0, 0.5, 0]);
  w.carry('bottle', [3, 0.5, 0]);
  const x = w.pose('bottle')[0];
  assert.ok(x + 0.06 <= 2.0 + w.cell && x + 0.06 > 2.0 - w.cell * 3, 'stops at the wall: right side at ' + (x + 0.06).toFixed(3));
}

// 4. carried off the table and dropped: falls to the floor
{
  const w = W();
  w.carry('bottle', [0, 0.3, 0]);
  w.carry('bottle', [-1.2, 0.3, 0]);
  w.release('bottle');
  assert.ok(Math.abs(lowAt(w) - 0) < w.cell * 2, 'on the floor: bottom at ' + lowAt(w).toFixed(3));
  assert.equal(w.inGoal('bottle'), false);
}

// 5. thrown into the bin: lands inside it → goal
{
  const w = W();
  w.carry('bottle', [0, 0.35, 0]);
  w.carry('bottle', [1.4, 0.35, 0]);            // above the bin (its walls are lower than the bottle's bottom)
  w.release('bottle', [0.2, 0, 0]);
  const o = w.pose('bottle');
  assert.ok(o[0] > 1.2 && o[0] < 1.6 && lowAt(w) < 0.1, `fell into the bin: x ${o[0].toFixed(2)}, bottom ${lowAt(w).toFixed(2)}`);
  assert.equal(w.inGoal('bottle'), true, 'goal reached');
}

// 6. thrown hard sideways along the table: slides, stops at the wall or falls off, never passes through
{
  const w = W();
  w.carry('bottle', [0, 0.2, 0]);
  const f = w.release('bottle', [6, 1, 0]);
  const o = w.pose('bottle');
  assert.ok(o[0] + 0.06 <= 2.0 + w.cell, 'never through the wall: ' + o[0].toFixed(3));
  assert.ok(lowAt(w) > -w.cell, 'never through the floor');
  assert.ok(f.length < 6 * 60, 'comes to rest');
}

// 7. the same room stored upside down (Brush / COLMAP scans are often y-down): it still falls onto the table
{
  const flip = Float32Array.from(positions, (v, i) => (i % 3 === 1 ? -v : v));
  const w = new GrabWorld({ positions: flip, count: flip.length / 3 }, [{ id: 'bottle', members: bottle }], { up: [0, 1, 0] });
  assert.equal(w.flipped, true, 'worked out that the scan is upside down');
  w.carry('bottle', [0, -0.4, 0]);   // "up" in this file is −y
  w.release('bottle');
  const bottom = -(1.1 + w.pose('bottle')[1]);   // the bottle's base: -y of its top (1.1) after the move… measured as height above the floor
  assert.ok(Math.abs(w.pose('bottle')[1]) < w.cell * 2, 'back on the table, not on the ceiling: ' + w.pose('bottle')[1].toFixed(3));
}

// 8. a noisy real-looking scan: stray splats inside and around the bottle, a patchy wall — still stops at the wall
{
  const r = (() => { let q = 5; return () => ((q = (q * 1103515245 + 12345) >>> 0) / 2 ** 32); })();
  const noisy = Array.from(positions);
  for (let i = 0; i < 400; i++) noisy.push((r() - 0.5) * 0.2, 0.8 + r() * 0.35, (r() - 0.5) * 0.2);   // floaters in and around the bottle
  for (let i = 0; i < 300; i++) noisy.push((r() - 0.5) * 8, r() * 30 - 10, (r() - 0.5) * 8);           // far floaters (make the scene look huge)
  const P2 = Float32Array.from(noisy), opacity = new Float32Array(P2.length / 3).fill(1);
  // thin out the wall to a patchy 40% (the rest transparent: not there)
  for (let i = 0; i < P2.length / 3; i++) if (Math.abs(P2[i * 3] - 2) < 1e-6 && r() < 0.6) opacity[i] = 0;
  const w = new GrabWorld({ positions: P2, count: P2.length / 3, opacity }, [{ id: 'bottle', members: bottle }]);
  assert.equal(w.flipped, false);
  w.carry('bottle', [0, 0.5, 0]); w.carry('bottle', [3, 0.5, 0]);
  assert.ok(w.pose('bottle')[0] + 0.06 <= 2.0 + w.cell * 1.5, 'stopped at the patchy wall: ' + (w.pose('bottle')[0] + 0.06).toFixed(3));
  w.carry('bottle', [-1.2, 0.5, 0]); w.release('bottle');
  assert.ok(Math.abs(lowAt(w)) < w.cell * 2.5, 'lands on the floor despite far floaters: ' + lowAt(w).toFixed(3));
}

console.log('grab-play: all tests passed');
