// Colour like a configurator: repaint from the part's shape and the scan's light.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analysePaintSurface, relightPaint } from '../js/modules/paint-relight.js';

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const srgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

// a silver dome (upper hemisphere of radius 1), sun from above-left; a dirt patch,
// a dark "window" patch and a sun glint
function scene() {
  const pts = [], col = [], tag = [];
  const sun = [-0.4, 0.85, 0.35], sl = Math.hypot(...sun);
  for (let i = 0; i < 70; i++) for (let j = 0; j < 140; j++) {
    const th = (i + 0.5) / 70 * Math.PI / 2, ph = j / 140 * 2 * Math.PI;
    const p = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
    const light = 0.12 + 0.88 * Math.max(0, (p[0] * sun[0] + p[1] * sun[1] + p[2] * sun[2]) / sl);
    let albedo = 0.6, t = 'paint';
    if (Math.hypot(p[0] - 0.55, p[1] - 0.55, p[2] - 0.3) < 0.18) { albedo = 0.3; t = 'dirt'; }      // grime: darker paint
    if (Math.hypot(p[0] + 0.1, p[1] - 0.5, p[2] + 0.75) < 0.25) { albedo = 0.06; t = 'glass'; }    // dark glass
    let Y = albedo * light;
    if (Math.hypot(p[0] + 0.3, p[1] - 0.9, p[2] - 0.2) < 0.07) { Y = 0.95; t = 'glint'; }           // sun glint
    pts.push(...p); const c = srgb(Math.min(1, Y)); col.push(c, c, c); tag.push(t);
  }
  // the selection is the paint: like a configurator's body material, glass isn't in it
  return { P: Float32Array.from(pts), C: Float32Array.from(col), tag, members: tag.map((_, k) => k).filter(k => tag[k] !== 'glass') };
}

test('paint follows the shape and the light, not the scan\'s blotches', () => {
  const { P, C, tag, members } = scene();
  const an = analysePaintSurface(C, members, P);
  const out = relightPaint(Float32Array.from(C), C, members, { hex: '#c81e1e', amount: 1 }, an);
  const L = (k) => 0.2126 * lin(out[k * 3]) + 0.7152 * lin(out[k * 3 + 1]) + 0.0722 * lin(out[k * 3 + 2]);
  // the dirt patch is painted like the clean paint around it (same light), not darker
  const dirt = members.filter(k => tag[k] === 'dirt'), around = members.filter(k => tag[k] === 'paint' && Math.hypot(P[k * 3] - 0.55, P[k * 3 + 1] - 0.55, P[k * 3 + 2] - 0.3) < 0.3);
  const mean = (ks) => ks.reduce((s, k) => s + L(k), 0) / ks.length;
  const scanGap = (ks) => ks.reduce((s, k) => s + lin(C[k * 3]), 0) / ks.length;
  const before = scanGap(dirt) / scanGap(around), after = mean(dirt) / mean(around);
  assert.ok(after > 0.8, `grime gone: painted dirt is ${(after * 100).toFixed(0)}% of its surroundings (was ${(before * 100).toFixed(0)}%)`);
  // the lit side is brighter than the shaded side
  const lit = members.filter(k => tag[k] === 'paint' && P[k * 3] < -0.5 && P[k * 3 + 1] > 0.3), shaded = members.filter(k => tag[k] === 'paint' && P[k * 3] > 0.8 && P[k * 3 + 1] < 0.3);
  assert.ok(mean(lit) > mean(shaded) * 1.5, 'sun side lighter than shade side');
  // it is red, and the glass is left as scanned
  const red = members.filter(k => tag[k] === 'paint').filter(k => out[k * 3] > out[k * 3 + 1] * 2).length / members.filter(k => tag[k] === 'paint').length;
  assert.ok(red > 0.9, `paint is red (${(red * 100).toFixed(0)}%)`);
  const glass = tag.map((_, k) => k).filter(k => tag[k] === 'glass');
  const moved = glass.reduce((s, k) => s + Math.abs(out[k * 3] - C[k * 3]), 0) / glass.length;
  assert.ok(moved < 1e-6, 'glass (not selected) is untouched');
  // the glint stays a bright highlight on the red
  const glint = members.filter(k => tag[k] === 'glint');
  assert.ok(mean(glint) > mean(lit) * 0.9, 'glint stays bright');
});

test('switching colours reuses the analysis and only changes the colour', () => {
  const { P, C, members } = scene();
  const an = analysePaintSurface(C, members, P);
  const r = relightPaint(Float32Array.from(C), C, members, { hex: '#c81e1e', amount: 1 }, an);
  const b = relightPaint(Float32Array.from(C), C, members, { hex: '#1f4fd1', amount: 1 }, an);
  const k = 500; assert.ok(r[k * 3] > r[k * 3 + 2] && b[k * 3 + 2] > b[k * 3], 'red then blue on the same splat');
  const half = relightPaint(Float32Array.from(C), C, members, { hex: '#1f4fd1', amount: 0.5 }, an);
  assert.ok(Math.abs(half[k * 3 + 2] - (C[k * 3 + 2] + b[k * 3 + 2]) / 2) < 1e-5, 'half strength is halfway');
});

test('a red tail light inside a white selection stays red', () => {
  const { P, C, members } = scene();
  const light = members.filter(k => Math.hypot(P[k * 3] - 0.79, P[k * 3 + 1] - 0.23, P[k * 3 + 2] + 0.57) < 0.2);
  for (const k of light) { C[k * 3] = 0.8; C[k * 3 + 1] = 0.1; C[k * 3 + 2] = 0.1; }
  const an = analysePaintSurface(C, members, P);
  const out = relightPaint(Float32Array.from(C), C, members, { hex: '#1f4fd1', amount: 1 }, an);
  const core = light.filter(k => Math.hypot(P[k * 3] - 0.79, P[k * 3 + 1] - 0.23, P[k * 3 + 2] + 0.57) < 0.1);
  const stillRed = core.filter(k => out[k * 3] > out[k * 3 + 2] * 2).length / core.length;
  assert.ok(stillRed > 0.8, `tail light kept (${(stillRed * 100).toFixed(0)}%)`);
});
