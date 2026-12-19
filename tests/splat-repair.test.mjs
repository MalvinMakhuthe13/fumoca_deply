import assert from 'node:assert/strict';
import * as R from '../js/modules/splat-repair.js';

const near = (a, b, e, m = '') => assert.ok(Math.abs(a - b) < e, `${m} ${a} vs ${b}`);

/** A Studio-like splat state from a list of { p, c } (+ rotation, SH, a layer, document ids). */
function makeS(list) {
  const n = list.length;
  const S = {
    positions: new Float32Array(n * 3), colors: new Float32Array(n * 3), opacity: new Float32Array(n).fill(0.9),
    scale: new Float32Array(n).fill(0.01), scaleXYZ: new Float32Array(n * 3).fill(0.01), rotation: new Float32Array(n * 4),
    alive: new Uint8Array(n).fill(1), selected: new Uint8Array(n), paintColors: new Float32Array(n * 3).fill(-1),
    shCoefficients: { f_dc_0: new Float32Array(n), f_dc_1: new Float32Array(n), f_dc_2: new Float32Array(n), f_rest_0: new Float32Array(n) }, layers: [{ id: 'L1', mask: new Uint8Array(n).fill(1) }],
    documentModel: { gaussianIds: Uint32Array.from({ length: n }, (_, i) => i + 1), nextGaussianId: n + 1 },
  };
  list.forEach((s, i) => {
    S.positions.set(s.p, i * 3); S.colors.set(s.c, i * 3); S.rotation[i * 4] = 1; S.shCoefficients.f_rest_0[i] = s.sh ?? 0.25;
    for (let k = 0; k < 3; k++) S.shCoefficients[`f_dc_${k}`][i] = (s.c[k] - 0.5) / 0.28209479177387814;
  });
  return S;
}
const live = (S) => { const o = []; for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) o.push(i); return o; };
const rnd = (() => { let s = 99; return () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32); })();

// 1. a wall (z = 0) with a red sticker standing slightly off it: select the sticker → clean wall
{
  const L = [];
  for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) { const x = i / 30 - 1, y = j / 30 - 1; if (Math.hypot(x, y) < 0.25) continue; L.push({ p: [x + rnd() * 0.01, y + rnd() * 0.01, rnd() * 0.003], c: [0.8, 0.8, 0.75], sh: 0.3 }); }
  const stickerStart = L.length;
  for (let k = 0; k < 400; k++) { const a = rnd() * 6.283, r = Math.sqrt(rnd()) * 0.24; L.push({ p: [Math.cos(a) * r, Math.sin(a) * r, 0.01], c: [0.9, 0.05, 0.05], sh: -1 }); }
  const S = makeS(L), n0 = S.alive.length;
  for (let i = stickerStart; i < n0; i++) S.selected[i] = 1;
  const res = R.fastFill(S);
  assert.equal(res.removed, 400);
  // rebuilt at the wall's own density (900 splats per unit² around a ~0.25-radius patch), not the sticker's
  const expect = 900 * Math.PI * 0.25 * 0.25;
  assert.ok(res.added > expect * 0.6 && res.added < expect * 1.6, `added ${res.added} vs ~${Math.round(expect)} for the wall's density`);
  const added = live(S).filter(i => i >= n0);
  assert.equal(added.length, res.added);
  let red = 0, offWall = 0;
  for (const i of added) { if (S.colors[i * 3 + 1] < 0.5) red++; if (Math.abs(S.positions[i * 3 + 2]) > 0.01) offWall++; }
  assert.equal(red, 0, 'no sticker colour left in the fill');
  assert.equal(offWall, 0, 'filled splats lie on the wall');
  // everything a copy carries came with it
  for (const i of added) { near(S.shCoefficients.f_rest_0[i], 0.3, 1e-6, 'SH copied'); assert.equal(S.layers[0].mask[i], 1, 'same layer'); assert.equal(S.paintColors[i * 3], -1); near(S.rotation[i * 4], 1, 1e-6, 'flat wall: no turn'); }
  assert.equal(S.documentModel.gaussianIds.length, S.alive.length, 'document ids for every splat');
  assert.equal(new Set(S.documentModel.gaussianIds).size, S.alive.length, 'ids unique');
  assert.ok(added.every(i => S.selected[i]), 'new splats selected so you see them');
  // the patch is covered: no gap bigger than ~2 spacings anywhere inside
  for (let k = 0; k < 40; k++) {
    const a = rnd() * 6.283, r = Math.sqrt(rnd()) * 0.22, x = Math.cos(a) * r, y = Math.sin(a) * r;
    const d = Math.min(...live(S).map(i => Math.hypot(S.positions[i * 3] - x, S.positions[i * 3 + 1] - y)));
    assert.ok(d < 0.05, `covered at ${x.toFixed(2)},${y.toFixed(2)}: nearest ${d.toFixed(3)}`);
  }
  console.log(`  sticker: −${res.removed} +${res.added}, spacing ${res.spacing.toFixed(3)}`);
}

// 2. a hole with nothing inside: select its ragged edge → filled across
{
  const L = [];
  for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) { const x = i / 30 - 1, y = j / 30 - 1; if (Math.hypot(x, y) < 0.3) continue; L.push({ p: [x, y, 0], c: [0.2, 0.5, 0.9] }); }
  const S = makeS(L), n0 = S.alive.length;
  for (let i = 0; i < n0; i++) { const d = Math.hypot(S.positions[i * 3], S.positions[i * 3 + 1]); if (d < 0.38) S.selected[i] = 1; }
  const res = R.fastFill(S);
  const added = live(S).filter(i => i >= n0);
  const centre = Math.min(...added.map(i => Math.hypot(S.positions[i * 3], S.positions[i * 3 + 1])));
  assert.ok(centre < 0.04, 'the middle of the hole is filled: ' + centre);
  console.log(`  hole: −${res.removed} +${res.added}`);
}

// 3. a curved surface (a bottle, radius 0.5 about the y axis) with a scratch → refill follows the curve
{
  const L = [];
  for (let i = 0; i < 90; i++) for (let j = 0; j < 50; j++) { const a = (i / 90) * Math.PI - Math.PI / 2, y = j / 25 - 1; L.push({ p: [Math.sin(a) * 0.5, y, Math.cos(a) * 0.5], c: [0.1, 0.6, 0.2] }); }
  const S = makeS(L), n0 = S.alive.length;
  for (let i = 0; i < n0; i++) { const x = S.positions[i * 3], y = S.positions[i * 3 + 1]; if (Math.abs(x) < 0.12 && Math.abs(y) < 0.15) S.selected[i] = 1; }
  const res = R.fastFill(S);
  assert.equal(res.curved, true, 'fitted a curve');
  const added = live(S).filter(i => i >= n0);
  let worst = 0; for (const i of added) worst = Math.max(worst, Math.abs(Math.hypot(S.positions[i * 3], S.positions[i * 3 + 2]) - 0.5));
  assert.ok(worst < 0.008, 'refill sits on the bottle: ' + worst);
  console.log(`  curved: +${res.added}, off the bottle by at most ${worst.toFixed(4)}`);
}

// 4. clone stamp: copy a red logo from a wall (z = 0) onto a wall at right angles (x = 1)
{
  const L = [];
  for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) { const x = i / 50 - 0.5, y = j / 50 - 0.5; L.push({ p: [x, y, 0], c: Math.hypot(x, y) < 0.1 ? [1, 0, 0] : [0.9, 0.9, 0.9] }); }
  for (let i = 0; i < 50; i++) for (let j = 0; j < 50; j++) L.push({ p: [1, j / 50 - 0.5, 0.5 + i / 50], c: [0.3, 0.3, 0.3] });
  const S = makeS(L), n0 = S.alive.length;
  const res = R.cloneStamp(S, [0, 0, 0], [1, 0, 1], 0.15);
  assert.ok(res.copied > 150, 'copied ' + res.copied); assert.ok(res.removed > 150, 'replaced ' + res.removed);
  const added = live(S).filter(i => i >= n0);
  assert.ok(added.every(i => Math.abs(S.positions[i * 3] - 1) < 0.01), 'copies lie on the second wall');
  const reds = added.filter(i => S.colors[i * 3 + 1] < 0.1);
  assert.ok(reds.length > 30, 'the logo came across');
  assert.ok(reds.every(i => Math.hypot(S.positions[i * 3 + 1], S.positions[i * 3 + 2] - 1) < 0.11), 'logo centred where stamped');
  // orientation turned 90° with the surface (identity → about y by ±90°)
  const q = [...S.rotation.subarray(added[0] * 4, added[0] * 4 + 4)];
  near(Math.abs(q[0]), Math.SQRT1_2, 1e-3, 'turned with the wall'); near(Math.abs(q[2]), Math.SQRT1_2, 1e-3);
  // the original logo is untouched
  assert.ok(live(S).filter(i => i < 2500 && S.colors[i * 3 + 1] < 0.1).length > 30);
  console.log(`  stamp: copied ${res.copied}, replaced ${res.removed}`);
}

// 5. clear messages
{
  const S = makeS([{ p: [0, 0, 0], c: [1, 1, 1] }]);
  assert.throws(() => R.fastFill(S), /Select what should go/);
}


// 6. patch dry-run returns a non-destructive, renderable preview of the chosen source
{
  const L = [];
  for (let i = 0; i < 70; i++) for (let j = 0; j < 50; j++) {
    const x = i / 35 - 1, y = j / 25 - 1;
    const sticker = Math.hypot(x, y) < 0.2;
    L.push({ p: [x, y, 0], c: sticker ? [0.95, 0.05, 0.05] : [0.72, 0.72, 0.68] });
  }
  const S = makeS(L);
  for (let i = 0; i < S.alive.length; i++) if (Math.hypot(S.positions[i * 3], S.positions[i * 3 + 1]) < 0.2) S.selected[i] = 1;
  const beforeAlive = S.alive.slice(), beforeColors = S.colors.slice();
  const result = R.patchFromSource(S, live(S).filter(i => S.selected[i]), [0.55, 0, 0], { dryRun: true });
  assert.ok(result.positions instanceof Float32Array && result.positions.length >= 18, 'preview has mapped patch positions');
  assert.ok(result.colors instanceof Float32Array && result.colors.length === result.positions.length, 'preview has matching copied colours');
  assert.deepEqual(S.alive, beforeAlive, 'preview does not change live splats');
  assert.deepEqual(S.colors, beforeColors, 'preview does not change source colours');
  console.log(`  patch preview: ${result.positions.length / 3} mapped splats, no mutation`);
  // Explicit source mask: only splats inside the user-captured clean region may be copied.
  const source = live(S).filter(i => {
    const x=S.positions[i*3], y=S.positions[i*3+1];
    return x>0.38 && x<0.78 && Math.abs(y)<0.2;
  });
  assert.ok(source.length>20,'fixture has a separately selected clean source area');
  const explicit = R.patchFromSource(S, live(S).filter(i=>S.selected[i]), [0.58,0,0], { dryRun:true, sourceSelection:source });
  assert.ok(explicit.positions instanceof Float32Array && explicit.positions.length>=18,'explicit source selection produces preview geometry');
  assert.deepEqual(S.alive,beforeAlive,'explicit-source preview remains non-destructive');
  assert.deepEqual(S.colors,beforeColors,'explicit-source preview preserves source colours');
  console.log(`  dual selection: ${source.length} explicit source splats, preview is non-destructive`);
}

 
// 7. Patch removes the captured raised logo itself and maps a separately selected
// clean source footprint onto the target instead of leaving the logo underneath.
{
  const L = [];
  for (let i = 0; i < 90; i++) for (let j = 0; j < 60; j++) {
    const x = i / 45 - 1, y = j / 30 - 1;
    L.push({ p: [x, y, 0], c: [0.68, 0.69, 0.66] });
  }
  const logoStart = L.length;
  for (let i = 0; i < 24; i++) for (let j = 0; j < 18; j++) {
    const x = (i / 24 - 0.5) * 0.34, y = (j / 18 - 0.5) * 0.24;
    // Deliberately lift the logo beyond the fitted outer-fabric shell so the
    // regression proves target UV projection, not accidental band inclusion.
    L.push({ p: [x, y, 0.25], c: [0.1, 0.8, 0.1] });
  }
  const S = makeS(L);
  const target = [];
  for (let i = logoStart; i < S.alive.length; i++) { S.selected[i] = 1; target.push(i); }
  const source = [];
  for (let i = 0; i < logoStart; i++) {
    const x = S.positions[i * 3], y = S.positions[i * 3 + 1];
    // Supply enough clean fabric samples to replace at least half of the
    // raised-logo target. The previous bounds selected only ~192 source
    // splats for a 432-splat target, making the coverage assertion impossible.
    if (x > 0.30 && x < 0.80 && Math.abs(y) < 0.30) source.push(i);
  }
  assert.ok(source.length > 100, 'clean source area is populated');
  const from = [0.6, 0, 0];
  const preview = R.patchFromSource(S, target, from, { dryRun: true, sourceSelection: source });
  assert.ok(preview.positions.length >= 18, 'raised-logo target produces a real preview');
  assert.ok(preview.positions.length / 3 >= target.length * 0.5, 'mapped source covers a useful portion of the target');
  assert.ok(target.every(i => S.alive[i]), 'preview keeps the original target untouched');
  const applied = R.patchFromSource(S, target, from, { sourceSelection: source });
  assert.ok(applied.removed >= target.length, 'all captured raised-logo splats are removed, not just fitted surface splats');
  assert.ok(target.every(i => !S.alive[i]), 'no captured logo splat remains alive');
  assert.ok(applied.copied > 0, 'clean source splats are copied onto the target');
  assert.ok(source.every(i => S.alive[i]), 'source fabric remains untouched');
  console.log(`  raised logo patch: −${applied.removed} +${applied.copied}, captured target fully removed`);
}

 
// 8. Curved cap panel: remove raised embroidery and map a separately selected
// clean fabric patch from another part of the same curved surface.
{
  const L = [], target = [], source = [];
  const radius = 0.5, targetStart = 0;
  for (let i = 0; i < 120; i++) {
    const theta = -0.95 + i / 119 * 1.9;
    for (let j = 0; j < 70; j++) {
      const y = -0.7 + j / 69 * 1.4;
      L.push({ p: [Math.sin(theta) * radius, y, Math.cos(theta) * radius], c: [0.68, 0.69, 0.66] });
    }
  }
  const fabricCount = L.length;
  // Raised logo over the front centre of the cap.
  for (let i = 0; i < 22; i++) for (let j = 0; j < 16; j++) {
    const theta = -0.16 + i / 21 * 0.32, y = -0.15 + j / 15 * 0.30;
    const r = radius + 0.055;
    L.push({ p: [Math.sin(theta) * r, y, Math.cos(theta) * r], c: [0.12, 0.72, 0.08] });
  }
  const S = makeS(L);
  for (let i = fabricCount; i < S.alive.length; i++) { S.selected[i] = 1; target.push(i); }
  // A clean fabric area to the right of the logo, on the same curved panel.
  for (let i = 0; i < fabricCount; i++) {
    const x = S.positions[i * 3], y = S.positions[i * 3 + 1], z = S.positions[i * 3 + 2];
    const theta = Math.atan2(x, z);
    if (theta > 0.48 && theta < 0.82 && y > -0.25 && y < 0.25) source.push(i);
  }
  assert.ok(target.length > 250 && source.length > 100, 'curved cap has populated target and source selections');
  // Make the clean source slightly cooler/darker than the target rim so the
  // healing path must update both the stored colour and the renderer's SH DC.
  for (const i of source) { S.colors[i * 3] = 0.48; S.colors[i * 3 + 1] = 0.53; S.colors[i * 3 + 2] = 0.57;
    for (let k = 0; k < 3; k++) S.shCoefficients[`f_dc_${k}`][i] = (S.colors[i * 3 + k] - 0.5) / 0.28209479177387814;
  }
  const beforeSource = source.map(i => S.alive[i]);
  const from = source.reduce((p, i) => [p[0] + S.positions[i * 3] / source.length, p[1] + S.positions[i * 3 + 1] / source.length, p[2] + S.positions[i * 3 + 2] / source.length], [0, 0, 0]);
  const preview = R.patchFromSource(S, target, from, { dryRun: true, sourceSelection: source });
  assert.ok(preview.positions.length / 3 > target.length * 0.25, 'curved source mapping covers a meaningful part of the raised target');
  assert.ok(target.every(i => S.alive[i]), 'curved preview leaves the target unchanged');
  const beforeN = S.alive.length;
  const applied = R.patchFromSource(S, target, from, { sourceSelection: source });
  assert.ok(applied.removed >= target.length, 'curved raised logo is fully removed');
  assert.ok(target.every(i => !S.alive[i]), 'no raised logo splat remains');
  assert.ok(source.every((i, k) => S.alive[i] === beforeSource[k]), 'source fabric remains untouched');
  const copied = live(S).filter(i => i >= beforeN);
  assert.equal(copied.length, applied.copied);
  let worst = 0;
  for (const i of copied) worst = Math.max(worst, Math.abs(Math.hypot(S.positions[i * 3], S.positions[i * 3 + 2]) - radius));
  assert.ok(worst < 0.025, 'replacement follows the cap curvature: ' + worst);
  let rotated = 0, shConsistent = 0;
  for (const i of copied) {
    const q = S.rotation.subarray(i * 4, i * 4 + 4);
    near(Math.hypot(...q), 1, 1e-4, 'copied Gaussian orientation stays normalized');
    if (Math.abs(q[1]) + Math.abs(q[2]) > 0.02) rotated++;
    for (let k = 0; k < 3; k++) {
      const decoded = 0.5 + S.shCoefficients[`f_dc_${k}`][i] * 0.28209479177387814;
      if (Math.abs(decoded - S.colors[i * 3 + k]) < 1e-4) shConsistent++;
    }
  }
  assert.ok(rotated > copied.length * 0.25, 'copied Gaussian orientations turn with the curved target surface');
  assert.ok(shConsistent >= copied.length * 3 * 0.95, 'healed patch colour is also written into SH DC for the photoreal renderer');
  const copiedMean = [0, 1, 2].map(k => copied.reduce((sum, i) => sum + S.colors[i * 3 + k], 0) / copied.length);
  assert.ok(copiedMean.every((v, k) => Math.abs(v - [0.68, 0.69, 0.66][k]) < 0.08),
    'healed curved-cap patch matches the surrounding fabric colour, not the darker source patch: ' + copiedMean.map(v => v.toFixed(3)));

  console.log(`  curved cap patch: −${applied.removed} +${applied.copied}, surface error ${worst.toFixed(4)}, oriented ${rotated}, SH colour synced`);
}

console.log('splat-repair: all tests passed');
