import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { planDespike, applyDespike, despikeSettings } from '../js/modules/despike.js';

// A surface of 4000 flat splats on a plane, plus planted spikes.
function scene() {
  const n = 4000 + 6;
  const positions = new Float32Array(n * 3), scaleXYZ = new Float32Array(n * 3), opacity = new Float32Array(n).fill(0.9), alive = new Uint8Array(n).fill(1);
  let s = 9; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 4000; i++) {
    positions.set([r(), 0, r()], i * 3);
    scaleXYZ.set([0.01 + r() * 0.004, 0.0008, 0.01 + r() * 0.004], i * 3);   // flat disc: 2 long axes, 1 thin
  }
  const put = (i, p, sc, op = 0.9) => { positions.set(p, i * 3); scaleXYZ.set(sc, i * 3); opacity[i] = op; };
  put(4000, [0.5, 0, 0.5], [0.2, 0.004, 0.004]);          // needle on the surface (ratio 50)
  put(4001, [0.3, 0, 0.3], [0.012, 0.15, 0.011]);         // needle along y
  put(4002, [0.6, 0, 0.6], [0.3, 0.3, 0.3]);              // blown-up halo (30× neighbours)
  put(4003, [5, 5, 5], [0.3, 0.005, 0.005]);              // loose spike floating far away
  put(4004, [0.7, 0, 0.7], [0.12, 0.12, 0.12], 0.03);    // faint oversized haze
  put(4005, [0.2, 0, 0.8], [0.012, 0.0008, 0.011]);      // normal disc (must not change)
  return { positions, scaleXYZ, opacity, alive, scale: new Float32Array(n), selected: new Uint8Array(n) };
}

// strength 0 changes nothing
let st = scene();
let plan = planDespike(st, { strength: 0 });
assert.equal(plan.edits.size, 0); assert.equal(plan.remove.length, 0);

// default clean: needles cut back, halo shrunk, flat discs untouched, nothing deleted
st = scene();
const before = Float32Array.from(st.scaleXYZ);
plan = planDespike(st, { strength: 60 });
assert.ok(plan.ok);
assert.ok(plan.edits.has(4000) && plan.edits.has(4001) && plan.edits.has(4002) && plan.edits.has(4003), 'spikes found');
assert.ok(!plan.edits.has(4005), 'a normal flat disc is left alone');
let flatTouched = 0; for (let i = 0; i < 4000; i++) if (plan.edits.has(i)) flatTouched++;
assert.ok(flatTouched < 20, `real surface kept (${flatTouched} of 4000 touched)`);
assert.equal(plan.remove.length, 0, 'nothing deleted unless asked');
const r = applyDespike(st, plan);
const ratio = (i) => { const v = [st.scaleXYZ[i * 3], st.scaleXYZ[i * 3 + 1], st.scaleXYZ[i * 3 + 2]].sort((a, b) => b - a); return v[0] / v[1]; };
const set = despikeSettings(60);
assert.ok(ratio(4000) <= set.ratio + 1e-6, 'needle cut back');
assert.ok(ratio(4001) <= set.ratio + 1e-6);
assert.ok(Math.max(st.scaleXYZ[4002 * 3], st.scaleXYZ[4002 * 3 + 1]) < 0.3 * 0.5, 'halo shrunk');
assert.equal(r.edited[4000], 1); assert.equal(r.edited[4005], 0);
assert.equal(st.scaleXYZ[4005 * 3], before[4005 * 3]);
assert.ok(st.scale[4000] > 0, 'isotropic summary updated');
assert.equal(st.alive.reduce((a, b) => a + b, 0), 4006, 'none deleted');

// with delete: loose spike and faint haze go, the surface stays
st = scene();
plan = planDespike(st, { strength: 60, removeLoose: true });
assert.ok(plan.remove.includes(4003), 'loose far spike deleted');
assert.ok(plan.remove.includes(4004), 'faint oversized haze deleted');
assert.ok(!plan.remove.includes(4005));
assert.ok(plan.remove.length < 15, `only junk deleted (${plan.remove.length})`);
applyDespike(st, plan);
assert.equal(st.alive[4003], 0);

// stronger = cleaner
const weak = planDespike(scene(), { strength: 20 }).stats.needles, strong = planDespike(scene(), { strength: 95 }).stats.needles;
assert.ok(strong >= weak);
// missing per-axis sizes: a clear message, no crash
assert.equal(planDespike({ positions: new Float32Array(3), alive: new Uint8Array(1) }).ok, false);

// Studio wiring: size edits reach Spark (flagged), Smooth Soften now flagged too
const editHtml = await readFile(new URL('../edit.html', import.meta.url), 'utf8');
const edit = editHtml + '\n' + await readFile(new URL('../js/studio/studio-app.js', import.meta.url), 'utf8');
assert.match(edit, /id="despikeApplyBtn"/);
assert.match(edit, /pushHistory\('clean & flatten'\);/);
assert.match(edit, /const r = applyDespike\(state, plan\.spikes\);[\s\S]{0,200}_markAttrEditedUnion\(edited\);/);
assert.match(edit, /const result = applySmoothSoften\(state, plan, \{ strength, removeOutliers \}\);\n  \/\/ size edits must reach the Spark renderer[\s\S]{0,200}_markAttrEditedUnion\(edited\)/);

console.log('clean spikes tests: all checks passed');
