/**
 * Cinematic relighting engine (CPU, no AI): normals, de-lighting, lamps,
 * shadows, bounce and tone. Run: node tests/relight-engine.test.mjs
 */
import assert from 'node:assert/strict';
import * as RE from '../js/modules/relight-engine.js';
import { normalizeLighting, moodSettings, cinePrep, cineShade, DEFAULT_LIGHTING } from '../js/modules/splat-lighting.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };

// ── scene builders: flat splats lying on surfaces, like a trained scan ──
let seed = 7; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
function qFromZ(n) {          // rotation [w,x,y,z] taking +z to n
  const [x, y, z] = n, d = z;
  if (d < -0.999999) return [0, 1, 0, 0];
  const ax = -y, ay = x, w = 1 + d, l = Math.hypot(w, ax, ay);
  return [w / l, ax / l, ay / l, 0];
}
function scene(parts, s = 0.02) {
  const pts = []; for (const p of parts) pts.push(...p);
  const n = pts.length, r = { count: n, positions: new Float32Array(n * 3), rotations: new Float32Array(n * 4), scales: new Float32Array(n * 3), opacity: new Float32Array(n), colors: new Float32Array(n * 3), tag: [] };
  pts.forEach((p, i) => {
    r.positions.set(p.p, i * 3);
    // noisy orientation: trained splats are not perfectly flat on the surface
    const nn = p.n.map(v => v + (rnd() - 0.5) * 0.25), l = Math.hypot(...nn);
    r.rotations.set(qFromZ(nn.map(v => v / l)), i * 4);
    r.scales.set([s, s, s * 0.1], i * 3); r.opacity[i] = 0.9; r.colors.set(p.c || [0.5, 0.5, 0.5], i * 3); r.tag.push(p.tag || '');
  });
  return r;
}
const sphere = (N, R = 0.5, c = [0, 0.5, 0], col, tag = 'sphere') => Array.from({ length: N }, () => {
  const u = rnd() * 2 - 1, t = rnd() * Math.PI * 2, q = Math.sqrt(1 - u * u), n = [q * Math.cos(t), u, q * Math.sin(t)];
  return { p: n.map((v, k) => c[k] + v * R), n, c: col ? col(n) : [0.5, 0.5, 0.5], tag };
});
const plane = (N, axis, at, half, nrm, col = [0.5, 0.5, 0.5], tag = 'plane', centre = [0, 0, 0]) => Array.from({ length: N }, () => {
  const p = centre.slice(); const o = [0, 1, 2].filter(k => k !== axis);
  p[axis] = at; p[o[0]] += (rnd() * 2 - 1) * half; p[o[1]] += (rnd() * 2 - 1) * half;
  return { p, n: nrm, c: col, tag };
});
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const nOf = (N, i) => [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]];

test('filmic roll-off leaves the scan alone and never clips', () => {
  assert.deepEqual(RE.rolloff([0.3, 0.5, 0.7]), [0.3, 0.5, 0.7]);
  const hot = RE.rolloff([4, 2, 1]);
  assert.ok(hot.every(v => v < 1 && v >= 0), 'stays under 1: ' + hot);
  assert.ok(hot[0] > hot[1] && hot[1] > hot[2], 'keeps the hue order');
  assert.ok(Math.abs(RE.linearToSrgb(RE.srgbToLinear(0.42)) - 0.42) < 1e-6);
});

test('normals on an object face out, a floor faces up (noisy, hollow scan)', () => {
  const r = scene([sphere(9000), plane(9000, 1, 0, 1.4, [0, 1, 0], undefined, 'floor')]);
  const g = RE.makeGrid(r.positions, r.count, r.opacity, 96), d = RE.densityGrid(g, r.count, r.opacity);
  const { normals, interior } = RE.smoothNormals(r, g, d);
  assert.equal(interior, false);
  let out = 0, up = 0, nf = 0, ns = 0;
  for (let i = 0; i < r.count; i++) {
    // the underside resting on the floor is closed in on both sides (and a capture never sees it): skip it
    if (r.tag[i] === 'sphere') { if (r.positions[i * 3 + 1] < 0.15) continue; ns++; const p = [r.positions[i * 3], r.positions[i * 3 + 1] - 0.5, r.positions[i * 3 + 2]]; if (dot(nOf(normals, i), p) > 0) out++; }
    else { nf++; if (normals[i * 3 + 1] > 0.8) up++; }
  }
  assert.ok(out / ns > 0.95, 'object faces out: ' + (out / ns).toFixed(3));
  assert.ok(up / nf > 0.95, 'floor faces up: ' + (up / nf).toFixed(3));
  // smoothing: the floor is much steadier than the raw splat axes
  const raw = RE.rawNormals(r); let rawUp = 0;
  for (let i = 0; i < r.count; i++) if (r.tag[i] === 'floor' && Math.abs(raw[i * 3 + 1]) > 0.995) rawUp++;
  let smUp = 0; for (let i = 0; i < r.count; i++) if (r.tag[i] === 'floor' && normals[i * 3 + 1] > 0.995) smUp++;
  assert.ok(smUp > rawUp * 1.5, `smoothed normals are steadier (${smUp} vs ${rawUp})`);
});

test('a room: walls, floor and ceiling face into the room, furniture faces out', () => {
  const r = scene([
    plane(5000, 1, 0, 2, [0, 1, 0], undefined, 'floor', [0, 0, 0]), plane(4000, 1, 2.4, 2, [0, -1, 0], undefined, 'ceiling'),
    plane(4000, 2, -2, 2, [0, 0, 1], undefined, 'wall', [0, 1.2, 0]), plane(4000, 0, -2, 2, [1, 0, 0], undefined, 'wall', [0, 1.2, 0]),
    plane(4000, 0, 2, 2, [-1, 0, 0], undefined, 'wall', [0, 1.2, 0]),
    sphere(4000, 0.4, [0.3, 0.4, -1.4], undefined, 'sofa'),          // furniture right in front of the back wall
  ], 0.03);
  const g = RE.makeGrid(r.positions, r.count, r.opacity, 96), d = RE.densityGrid(g, r.count, r.opacity);
  const { normals, interior } = RE.smoothNormals(r, g, d);
  assert.equal(interior, true, 'recognised as a room');
  const inward = { floor: [0, 1, 0], ceiling: [0, -1, 0] };
  let ok = 0, tot = 0, sofaOut = 0, sofaN = 0;
  for (let i = 0; i < r.count; i++) {
    const t = r.tag[i], n = nOf(normals, i), p = [r.positions[i * 3], r.positions[i * 3 + 1], r.positions[i * 3 + 2]];
    if (t === 'sofa') { if (p[1] < 0.25) continue; sofaN++; if (dot(n, [p[0] - 0.3, p[1] - 0.4, p[2] + 1.4]) > 0) sofaOut++; continue; }
    tot++;
    const want = inward[t] || [-p[0] / (Math.abs(p[0]) > 1.9 ? Math.abs(p[0]) : Infinity) || 0, 0, p[2] < -1.9 ? 1 : 0];
    if (dot(n, want) > 0.5) ok++;
  }
  assert.ok(ok / tot > 0.95, 'room surfaces face in: ' + (ok / tot).toFixed(3));
  assert.ok(sofaOut / sofaN > 0.9, 'furniture faces out: ' + (sofaOut / sofaN).toFixed(3));
});

test('the scan\'s own light is taken out (de-lighting), paint is kept', () => {
  const L = [0.8, 0.5, 0.2], ll = Math.hypot(...L), Ln = L.map(v => v / ll);
  // half the ball painted red, half white, lit from one side when it was captured
  const r = scene([sphere(12000, 0.5, [0, 0.5, 0], n => {
    const paint = n[2] > 0.3 ? [0.8, 0.15, 0.1] : [0.75, 0.75, 0.75];
    const shade = 0.25 + 0.9 * Math.max(0, dot(n, Ln));
    return paint.map(v => RE.linearToSrgb(RE.srgbToLinear(v) * shade));
  })]);
  const C = cinePrep(r);
  const before = [], after = [];
  const alb = RE.delight(C.lin, C.normals, r.count, C.sh, 1);
  for (let i = 0; i < r.count; i++) {
    if (r.colors[i * 3 + 1] < r.colors[i * 3] * 0.5) continue;      // white half only
    before.push(C.lin[i * 3 + 1]); after.push(alb[i * 3 + 1]);
  }
  const cv = (a) => { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length) / m; };
  assert.ok(cv(after) < cv(before) * 0.5, `baked light mostly gone: spread ${cv(before).toFixed(2)} → ${cv(after).toFixed(2)}`);
  // red stays red
  let red = 0, redN = 0;
  for (let i = 0; i < r.count; i++) if (r.colors[i * 3] > r.colors[i * 3 + 1] * 2) { redN++; if (alb[i * 3] > alb[i * 3 + 1] * 3) red++; }
  assert.ok(red / redN > 0.95, 'paint colour kept');
  // amount 0 changes nothing
  assert.deepEqual(Array.from(RE.delight(C.lin, C.normals, r.count, C.sh, 0).slice(0, 30)), Array.from(C.lin.slice(0, 30)));
});

test('lamps cast shadows; the fitting around the bulb does not block it', () => {
  const lamp = [0, 1.2, 0];
  const r = scene([
    plane(12000, 1, 0, 1.5, [0, 1, 0], undefined, 'floor'),
    plane(1500, 1, 0.6, 0.18, [0, 1, 0], undefined, 'table'),              // a small table top under the lamp
    sphere(1500, 0.06, lamp, undefined, 'shade'),                          // the lamp's own shade, all round the bulb
  ], 0.025);
  const vis = RE.lampShadow(r.positions, r.count, r.opacity, lamp, { reach: 4, clearance: 0.1 });
  let under = 0, nu = 0, open = 0, no = 0;
  for (let i = 0; i < r.count; i++) {
    if (r.tag[i] !== 'floor') continue;
    const x = r.positions[i * 3], z = r.positions[i * 3 + 2], d = Math.max(Math.abs(x), Math.abs(z));
    if (d < 0.12) { under += vis[i]; nu++; } else if (d > 0.5) { open += vis[i]; no++; }
  }
  assert.ok(under / nu < 0.25, 'floor under the table is in shadow: ' + (under / nu).toFixed(2));
  assert.ok(open / no > 0.9, 'open floor is lit (the shade does not block): ' + (open / no).toFixed(2));
});

test('spot lamp: a cone with a soft edge; panel: only shines forwards', () => {
  const r = scene([plane(8000, 1, 0, 2, [0, 1, 0])]);
  const C = cinePrep(r);
  const s = normalizeLighting({ engine: 'cinematic', enabled: true, intensity: 0, ambient: 0, bounce: 0, delight: 0, selfShadow: false,
    lamps: [{ id: 's', type: 'spot', position: [0, 1, 0], direction: [0, -1, 0], angle: 40, softEdge: 0.2, intensity: 3, radius: 1, glow: 0 }] });
  const out = new Float32Array(r.count * 3); cineShade(C, r, s, { out });
  let inside = 0, ni = 0, outside = 0, no = 0;
  for (let i = 0; i < r.count; i++) {
    const d = Math.hypot(r.positions[i * 3], r.positions[i * 3 + 2]);
    if (d < 0.2) { inside += out[i * 3]; ni++; } else if (d > 0.6 && d < 1.2) { outside += out[i * 3]; no++; }
  }
  assert.ok(inside / ni > 0.4, 'lit inside the cone: ' + (inside / ni).toFixed(2));
  assert.ok(outside / no < 0.02, 'dark outside the cone: ' + (outside / no).toFixed(3));
  const lamps = RE.prepareLamps([{ id: 'a', type: 'area', position: [0, 0.5, 0], direction: [0, 1, 0], intensity: 3, radius: 1 }]);
  const ctx = { count: r.count, positions: r.positions, normals: C.normals };
  const dif = RE.directDiffuse(ctx, { ...s, lamps: [{ id: 'a', type: 'area', position: [0, 0.5, 0], direction: [0, 1, 0], intensity: 3, radius: 1, on: true }] });
  assert.ok(Math.max(...dif) === 0, 'a panel facing away from the floor does not light it');
  assert.equal(lamps[0].type, 'area');
});

test('bounce: a red wall tints the white floor next to it', () => {
  const r = scene([plane(10000, 1, 0, 1.5, [0, 1, 0], [0.8, 0.8, 0.8], 'floor'), plane(6000, 2, -1.5, 1.5, [0, 0, 1], [0.85, 0.08, 0.05], 'wall', [0, 1.5, 0])], 0.03);
  const C = cinePrep(r);
  const s = normalizeLighting({ engine: 'cinematic', enabled: true, azimuth: 0, elevation: 45, intensity: 1.2, ambient: 0.2, bounce: 1, delight: 0, selfShadow: false });
  const out = new Float32Array(r.count * 3); cineShade(C, r, s, { out });
  const near = [], far = [];
  for (let i = 0; i < r.count; i++) {
    if (r.tag[i] !== 'floor') continue;
    const z = r.positions[i * 3 + 2], ratio = C.bounce[i * 3] / Math.max(1e-6, C.bounce[i * 3 + 1]);
    if (z < -1.2) near.push(ratio); else if (z > 0.8) far.push(ratio);
  }
  const m = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(m(near) > 1.5 && m(near) > m(far) * 1.3, `red spill near the wall: ${m(near).toFixed(2)} vs far ${m(far).toFixed(2)}`);
});

test('the shine follows the viewer', () => {
  const r = scene([plane(8000, 1, 0, 1, [0, 1, 0])]);
  const C = cinePrep(r);
  const s = normalizeLighting({ engine: 'cinematic', enabled: true, azimuth: 0, elevation: 45, intensity: 1, ambient: 0.3, gloss: 0.8, roughness: 0.2, bounce: 0, delight: 0, selfShadow: false });
  const a = new Float32Array(r.count * 3), b = new Float32Array(r.count * 3);
  cineShade(C, r, s, { out: a, view: [0, 1, -1] });        // mirror direction of a light from +z: highlight near the middle
  cineShade(C, r, s, { out: b, view: [0, 1, 1] });         // viewer on the light's side: no mirror highlight
  const centre = (o) => { let t = 0, k = 0; for (let i = 0; i < r.count; i++) if (Math.hypot(r.positions[i * 3], r.positions[i * 3 + 2]) < 0.25) { t += o[i * 3]; k++; } return t / k; };
  assert.ok(centre(a) > centre(b) + 0.05, `highlight where the viewer sees the reflection: ${centre(a).toFixed(2)} vs ${centre(b).toFixed(2)}`);
});

test('a neutral light keeps the scan\'s colours (no surprise darkening)', () => {
  const r = scene([sphere(4000, 0.5, [0, 0.5, 0], () => [0.6, 0.45, 0.3])]);
  const C = cinePrep(r);
  // light that adds up to 1 everywhere: ambient only
  const s = normalizeLighting({ engine: 'cinematic', enabled: true, intensity: 0, ambient: 1, ambientColor: '#ffffff', groundColor: '#ffffff', ao: 0, bounce: 0, delight: 0, selfShadow: false });
  const out = new Float32Array(r.count * 3); cineShade(C, r, s, { out });
  let err = 0; for (let i = 0; i < r.count * 3; i++) err = Math.max(err, Math.abs(out[i] - r.colors[i]));
  assert.ok(err < 0.02, 'max change ' + err.toFixed(4));
});

test('settings: old looks stay classic, new lamp kinds are kept, moods respect the engine', () => {
  assert.equal(normalizeLighting({ enabled: true }).engine, 'classic', 'a look saved before the engine existed');
  assert.equal(normalizeLighting({ enabled: true }).bounce, 0);
  assert.equal(normalizeLighting({ enabled: true, engine: 'cinematic' }).delight, 0.6, 'cinematic takes the scan\'s light out by default');
  assert.equal(DEFAULT_LIGHTING.engine, 'cinematic');
  const l = normalizeLighting({ enabled: true, engine: 'cinematic', lamps: [{ position: [0, 1, 0], type: 'spot', direction: [0, -2, 0], angle: 500, glow: 3, shadows: false }, { position: [0, 1, 0], type: 'laser' }] }).lamps;
  assert.equal(l[0].type, 'spot'); assert.deepEqual(l[0].direction, [0, -2, 0]); assert.equal(l[0].angle, 170); assert.equal(l[0].glow, 1); assert.equal(l[0].shadows, false);
  assert.equal(l[1].type, 'point', 'unknown kinds fall back to a point lamp');
  assert.equal(moodSettings('night', { engine: 'classic' }).engine, 'classic');
  const night = moodSettings('night', {});
  assert.equal(night.engine, 'cinematic'); assert.ok(night.rim > 0 && night.ambient > 0.3, 'cinematic night stays readable');
  assert.equal(normalizeLighting({ enabled: true, engine: 'cinematic', groundColor: 'javascript:alert(1)' }).groundColor, '', 'colours are validated');
});

console.log(`relight-engine: ${passed} tests passed`);
