// Regression checks from the Studio QA pass (Dec 2026).
import assert from 'node:assert/strict';
import { floaterMask } from '../js/modules/floater-clean.js';
import { solidify } from '../js/modules/solidify.js';
import { readSettings, isActive } from '../js/modules/viewport-fx.js';
import { relightColors } from '../js/modules/splat-lighting.js';

// A faint but solid object: a dense 3D blob of splats with real-scan opacities
// (mostly < 0.1), plus a few stray specks far away.
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const N = 20000, specks = 200, n = N + specks;
const pos = new Float32Array(n * 3), op = new Float32Array(n), alive = new Uint8Array(n).fill(1);
for (let i = 0; i < N; i++) {
  const u = rnd() * 2 - 1, t = rnd() * Math.PI * 2, r = 1 + (rnd() - 0.5) * 0.04;   // a surface (scans are skins, not solid balls)
  const s = Math.sqrt(1 - u * u);
  pos[i * 3] = r * s * Math.cos(t); pos[i * 3 + 1] = r * s * Math.sin(t) * 0.6; pos[i * 3 + 2] = r * u;
  op[i] = Math.min(1, -Math.log(1 - rnd() * 0.999) * 0.06);     // exponential: most splats faint
}
for (let i = N; i < n; i++) { for (let a = 0; a < 3; a++) pos[i * 3 + a] = (rnd() * 2 - 1) * 6; op[i] = rnd() * 0.2; }

// 1. Floaters must not eat a faint object, and aggressiveness must matter.
const count = (m, a, b) => { let c = 0; for (let i = a; i < b; i++) c += m[i]; return c; };
const m50 = floaterMask(pos, alive, { aggression: 0.5, opacity: op });
assert.ok(count(m50, 0, N) / N < 0.1, `floaters took ${(100 * count(m50, 0, N) / N).toFixed(1)}% of a faint solid object`);
assert.ok(count(m50, N, n) / specks > 0.8, 'floaters should still catch far specks');
const m0 = floaterMask(pos, alive, { aggression: 0, opacity: op }), m100 = floaterMask(pos, alive, { aggression: 1, opacity: op });
assert.ok(count(m100, 0, n) >= count(m0, 0, n), 'more aggression never removes less');

// 2. Make solid removes only the faintest tail, not most of the object.
const sc = new Float32Array(n * 3).fill(0.01);
const r = solidify({ opacity: op, scaleXYZ: sc }, alive, { strength: 0.7 });
assert.ok(r.stats.haze / n <= 0.13, `Make solid removed ${(100 * r.stats.haze / n).toFixed(1)}% as haze`);

// 3. Effects panel defaults are off; any effect turns the overlay on.
const panel = { bloomStr: 0, bloomRad: 50, bloomTh: 80, dofDist: 50, dofApert: 22, dofBokeh: 2, grainStr: 0, vigStr: 0, caStr: 0, lensDist: 0, mbStr: 0, mbDir: 0 };
const get = (o) => (id, d = 0) => (id in o ? o[id] : d);
assert.equal(isActive(readSettings(get(panel))), false, 'default Effects panel must not touch the view');
for (const [k, v] of [['bloomStr', 40], ['dofApert', 4], ['grainStr', 20], ['vigStr', 30], ['caStr', 20], ['lensDist', -10], ['mbStr', 15]])
  assert.equal(isActive(readSettings(get({ ...panel, [k]: v }))), true, `${k} should switch effects on`);

// 4. The Look grade works with the lights off.
const base = new Float32Array([0.8, 0.3, 0.1]);
const grey = relightColors(base, new Float32Array(3), { enabled: false, saturation: -1 });
assert.ok(Math.abs(grey[0] - grey[1]) < 1e-6 && Math.abs(grey[1] - grey[2]) < 1e-6, 'saturation −1 should give grey with lights off');
const same = relightColors(base, new Float32Array(3), { enabled: false });
assert.deepEqual([...same], [...base], 'no grade, lights off: original colours');

console.log('Studio QA regressions: floaters, Make solid, Effects panel, Look grade — all pass');
