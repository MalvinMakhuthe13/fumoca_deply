import assert from 'node:assert/strict';
import * as V from '../js/modules/video-motion.js';
import { curveAt } from '../js/modules/motion-recorder.js';

// smooth random texture (sums of sines): something real to follow
function texture(seed) {
  let s = seed; const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32);
  const waves = Array.from({ length: 14 }, () => [r() * 0.5 + 0.05, r() * 0.5 + 0.05, r() * 6.28, r() * 0.5 + 0.2]);
  return (x, y) => 0.5 + waves.reduce((a, [fx, fy, ph, amp]) => a + amp * Math.sin(fx * x + fy * y * 1.3 + ph) * Math.cos(fy * x * 0.7 - fx * y + ph * 0.5), 0) / 10;
}
const bgTex = texture(3), pt = texture(11);
// the part looks different from what is behind it (paint, a label): finer, stronger pattern
const partTex = (x, y) => 0.5 + (pt(x * 1.7, y * 1.7) - 0.5) * 1.8;

// the truth: openness over time with a push and a small bounce, after a still start
const truth = (t) => {
  if (t < 0.3) return 0;
  const k = Math.min(1, (t - 0.3) / 1.2);
  return k < 1 ? 1.08 * (1 - Math.pow(1 - k, 3)) * (k < 0.85 ? 1 : 1 - 0.074 * (k - 0.85) / 0.15) : 1;
};

/**
 * Render a W×H frame: background (moved by camera shake) and the part,
 * a rectangle turned about a pivot by `ang` and/or moved by `off`.
 */
function render(W, H, { ang = 0, off = [0, 0], shake = [0, 0], rect, pivot }) {
  const d = new Float32Array(W * H), c = Math.cos(-ang), s = Math.sin(-ang);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const X = x - shake[0], Y = y - shake[1];              // world position seen at this pixel
    const lx = X - off[0] - pivot[0], ly = Y - off[1] - pivot[1];
    const px = lx * c - ly * s + pivot[0], py = lx * s + ly * c + pivot[1];   // back into the part's own place
    d[y * W + x] = px >= rect[0] && px <= rect[2] && py >= rect[1] && py <= rect[3] ? partTex(px, py) * 0.9 + 0.05 : bgTex(X, Y);
  }
  return V.makeFrame(W, H, d);
}
const shakeAt = (i) => [Math.sin(i * 0.7) * 1.5, Math.cos(i * 0.45) * 1.2];

function check(res, label) {
  assert.ok(res.curve, label + ': a curve');
  let worst = 0;
  for (let k = 0; k <= 20; k++) {
    // compare the shape over the moving part of the take
    const t = 0.3 + (k / 20) * 1.2, got = curveAt(res.curve, Math.min(1, (t - 0.3) / res.curve.duration));
    worst = Math.max(worst, Math.abs(got - truth(t)));
  }
  assert.ok(worst < 0.13, `${label}: follows the real timing (worst error ${worst.toFixed(3)})`);
  assert.ok(Math.abs(res.curve.duration - 1.2) < 0.35, `${label}: length ${res.curve.duration}`);
  assert.ok(Math.max(...res.curve.keys.map(k => k.v)) > 1.02, `${label}: bounce kept`);
  return worst;
}

const W = 200, H = 150, fps = 30;
const times = Array.from({ length: Math.round(2.1 * fps) }, (_, i) => i / fps);

// 1. a lid seen from the side: it turns 70° about its hinge
{
  const rect = [55, 60, 145, 92], pivot = [55, 76];
  const frames = times.map((t, i) => render(W, H, { ang: -truth(t) * 70 * Math.PI / 180, shake: shakeAt(i), rect, pivot }));
  const res = V.learnOpening(frames, [50, 55, 150, 97], { fps });
  assert.equal(res.quality.measure, 'turn');
  assert.ok(Math.abs(res.quality.turnedDeg - 70) < 9, 'measured the turn: ' + res.quality.turnedDeg);
  const e = check(res, 'lid');
  console.log(`  lid: ${res.curve.keys.length} keys, ${res.quality.turnedDeg}° measured, worst ${e.toFixed(3)}`);
}

// 2. a drawer sliding out across the picture
{
  const rect = [40, 45, 90, 75], pivot = [0, 0];
  const frames = times.map((t, i) => render(W, H, { off: [truth(t) * 45, 0], shake: shakeAt(i), rect, pivot }));
  const res = V.learnOpening(frames, [38, 43, 92, 77], { fps });
  assert.equal(res.quality.measure, 'travel');
  const e = check(res, 'drawer');
  console.log(`  drawer: ${res.curve.keys.length} keys, travel ${res.quality.travel}px, worst ${e.toFixed(3)}`);
}

// 3. nothing moves → a clear message, not a bogus curve
{
  const rect = [40, 45, 90, 75], pivot = [0, 0];
  const frames = times.slice(0, 12).map((t, i) => render(W, H, { shake: shakeAt(i), rect, pivot }));
  assert.throws(() => V.learnOpening(frames, [38, 43, 92, 77], { fps }), /hardly moves/);
}

// 4. too little detail → a clear message
{
  const flat = Array.from({ length: 5 }, () => V.makeFrame(64, 48, new Float32Array(64 * 48).fill(0.5)));
  assert.throws(() => V.learnOpening(flat, [10, 10, 40, 30]), /Not enough detail/);
}

// 5. edits: a cut to another shot ends the analysis; a pan or a light change doesn't count as one
{
  const a = render(W, H, { rect: [40, 45, 90, 75], pivot: [0, 0] });
  const other = V.makeFrame(W, H, Float32Array.from({ length: W * H }, (_, i) => texture(77)((i % W) * 1.3, Math.floor(i / W) * 1.3)));
  assert.equal(V.isCut(a, other), true, 'different shot');
  assert.equal(V.isCut(a, render(W, H, { rect: [40, 45, 90, 75], pivot: [0, 0], shake: [2, 1] })), false, 'small pan');
  assert.equal(V.isCut(a, V.makeFrame(W, H, a.data.map(v => Math.min(1, v + 0.2)))), false, 'brighter');
  // a drawer opening, then the video cuts away: the opening is kept, the cut isn't
  const rect = [40, 45, 90, 75];
  const frames = times.map((t, i) => render(W, H, { off: [truth(t) * 45, 0], shake: shakeAt(i), rect, pivot: [0, 0] }));
  for (let k = 0; k < 15; k++) frames.push(other);
  const res = V.learnOpening(frames, [38, 43, 92, 77], { fps });
  assert.ok(Math.abs(res.quality.cutAt - times.length / fps) < 0.05, 'cut found at ' + res.quality.cutAt);
  check(res, 'drawer before a cut');
}

// 6. feels library is safe without storage
{
  assert.deepEqual(V.loadFeels(), []);
}

console.log('video-motion: all tests passed');
