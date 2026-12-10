import assert from 'node:assert/strict';
import * as M from '../js/modules/motion-recorder.js';
import * as R from '../js/modules/splat-rig.js';
import { normalizePart, partTransform } from '../js/modules/part-animator.js';
const { quatToEulerDeg } = R;

const near = (a, b, e = 1e-4, msg = '') => assert.ok(Math.abs(a - b) < e, `${msg} ${a} vs ${b}`);

// a fake clock so takes are exact
function clock() { let t = 0; return { now: () => t, go: (ms) => { t += ms; } }; }

// 1. scalar simplify keeps the shape with far fewer keys
{
  const s = []; for (let i = 0; i <= 300; i++) { const t = i / 100; s.push({ t, v: Math.sin(t) }); }
  const k = M.simplifyScalar(s, 0.005);
  assert.ok(k.length < 30 && k.length > 4, 'few keys: ' + k.length);
  for (const p of s) {                       // every sample within tolerance of the keyed line
    let i = 0; while (i < k.length - 2 && k[i + 1].t < p.t) i++;
    const a = k[i], b = k[i + 1], f = (p.t - a.t) / (b.t - a.t);
    near(a.v + (b.v - a.v) * f, p.v, 0.0051, 'within tol');
  }
  // a straight line needs only its ends
  assert.equal(M.simplifyScalar([0, 1, 2, 3, 4].map(t => ({ t, v: t * 2 })), 1e-6).length, 2);
}

// 2. key cap: a busy 60 s take still fits in 240 keys
{
  const s = []; for (let i = 0; i < 3600; i++) s.push({ t: i / 60, v: Math.sin(i * 0.9) * Math.cos(i * 0.13) });
  assert.ok(M.simplifyScalar(s, 1e-4, 240).length <= 240);
}

// 3. recorder: rate limit, still channels, held pose kept
{
  const c = clock(), rec = new M.MotionRecorder({ rate: 30, now: c.now });
  rec.start();
  const held = R.qFromEulerDeg(0, 40, 0);
  for (let i = 0; i <= 120; i++) {           // 2 s at 60 fps; the arm swings 0 → 90°
    rec.sample({ 'bone:arm': R.qFromEulerDeg(0, 0, Math.min(90, i * 1.5)), 'bone:head': held, root: [0, 0, 0] });
    c.go(1000 / 60);
  }
  const take = rec.stop();
  assert.ok(take.channels['bone:arm'].length >= 55 && take.channels['bone:arm'].length <= 62, 'about 30 per second');
  assert.ok(!take.channels['bone:head'] && take.still['bone:head'], 'head held still');
  const clip = M.toRigClip(take, { name: 'Wave' });
  assert.ok(clip.tracks.arm.length >= 2 && clip.tracks.arm.length < 12, 'arm keys ' + clip.tracks.arm.length);
  assert.equal(clip.tracks.head.length, 1, 'held head pose stays as one key');
  assert.ok(!clip.root, 'root never moved and is zero: no root track');
  const n = R.normalizeClip(clip, { bones: [{ name: 'arm' }, { name: 'head' }] });
  assert.ok(n && n.duration > 0.95 && n.duration < 1.2, 'still tail trimmed: ' + n?.duration);
  // plays back the same swing
  const mid = R.sampleClip({ ...n, loop: false }, n.duration);
  assert.ok(M.qAngleDeg(mid.arm, R.qFromEulerDeg(0, 0, 90)) < 2, 'ends at 90°');
  assert.ok(M.qAngleDeg(R.sampleClip({ ...n, loop: false }, 0).head, held) < 0.01);
}

// 4. nothing moved → no clip
{
  const c = clock(), rec = new M.MotionRecorder({ now: c.now });
  rec.start(); for (let i = 0; i < 20; i++) { rec.sample({ root: [0, 0, 0] }); c.go(40); }
  assert.equal(M.toRigClip(rec.stop()), null);
}

// 5. root path recorded (a hop)
{
  const c = clock(), rec = new M.MotionRecorder({ now: c.now });
  rec.start();
  for (let i = 0; i <= 60; i++) { rec.sample({ root: [i / 60, Math.sin(Math.PI * i / 60) * 0.3, 0] }); c.go(1000 / 30); }
  const clip = M.toRigClip(rec.stop(), { size: 1 });
  assert.ok(clip.root.length > 3 && clip.root.length < 40);
  near(clip.root[clip.root.length - 1].p[0], 1, 1e-6, 'ends where the hand ended');
}

// 6. part curve: a door pushed open with a bounce past fully open, then settling
{
  const s = []; let t = 0;
  for (let i = 0; i < 15; i++) s.push({ t: (t += 0.033), v: 0 });          // waiting
  for (let i = 0; i <= 40; i++) { const k = i / 40; s.push({ t: (t += 0.033), v: Math.min(1.08, 1.12 * (1 - Math.pow(1 - k, 3))) }); }
  for (let i = 0; i <= 10; i++) s.push({ t: (t += 0.033), v: 1.08 - 0.08 * (i / 10) });
  const c = M.toPartCurve(s);
  assert.ok(c && c.keys.length >= 3 && c.keys.length < 40, 'keys ' + c?.keys.length);
  assert.equal(c.keys[0].v, 0); assert.equal(c.keys[c.keys.length - 1].v, 1);
  assert.ok(Math.max(...c.keys.map(k => k.v)) > 1.03, 'overshoot kept');
  assert.ok(c.duration > 1.4 && c.duration < 1.9, 'waiting trimmed: ' + c.duration);
  near(M.curveAt(c, 0), 0); near(M.curveAt(c, 1), 1);
  // acted as a close (1 → 0): stored as an opening
  const closing = M.toPartCurve(s.map(p => ({ t: p.t, v: 1 - p.v })));
  assert.equal(closing.keys[0].v, 0); assert.equal(closing.keys[closing.keys.length - 1].v, 1);
  // barely moved → nothing
  assert.equal(M.toPartCurve([{ t: 0, v: 0.5 }, { t: 1, v: 0.52 }]), null);
}

// 7. a part keeps its curve and still opens to the same place
{
  const base = { id: 'door', box: { min: [0, 0, 0], max: [1, 1, 1] }, motion: { type: 'hinge', axis: [0, 1, 0], angle: 70 } };
  const curve = { duration: 1.5, keys: [{ t: 0, v: 0 }, { t: 0.4, v: 0.2 }, { t: 0.8, v: 1.06 }, { t: 1, v: 1 }] };
  const p = normalizePart({ ...base, motion: { ...base.motion, curve } });
  assert.deepEqual(p.motion.curve, curve);
  assert.ok(!normalizePart(base).motion.curve, 'no curve unless recorded');
  assert.ok(!normalizePart({ ...base, motion: { ...base.motion, curve: { keys: [{ t: 0, v: 'x' }] } } }).motion.curve, 'bad curve dropped');
  const open = partTransform(p, 1).apply([1, 0, 0]);
  near(Math.hypot(open[0] - 0.5, open[2] - 0.5), Math.SQRT1_2, 1e-9, 'turns about its hinge');
}

// 8. quaternion → euler is the inverse of the Rig's euler → quaternion
{
  for (const e of [[10, 20, 30], [-45, 80, 5], [0, -30, 170], [120, 10, -60]]) {
    const back = quatToEulerDeg(R.qFromEulerDeg(...e));
    assert.ok(M.qAngleDeg(R.qFromEulerDeg(...back), R.qFromEulerDeg(...e)) < 1e-3, `round trip ${e}`);
  }
}

console.log('motion-recorder: all tests passed');
