/**
 * Moving parts for Gaussian splats — car doors, bonnets and boots, house
 * doors, can lids, bottle caps, a reclining couch back… CPU only, no AI.
 *
 * A part is a region of the scan (a box in the splat's own coordinates, so
 * it works on any copy of the file) plus a motion:
 *   hinge  rotate about an axis through a pivot        (doors, lids, recline)
 *   slide  move along a direction                      (drawers, sliding doors)
 *   twist  rotate about an axis and lift along it      (bottle caps, jar lids)
 *
 * Parts animate smoothly and in place in the live Spark mesh (setSplat),
 * open ↔ closed with easing — no swapping whole files.
 */
import { ropeTransform, normalizeRope } from './rope-drop.js';
import { groundMap, ContactShadow } from './contact-shadow.js';
import { analysePaintSurface, relightPaint } from './paint-relight.js';
import { normalizeCurve, curveAt } from './motion-recorder.js';
import { readRest, refreshRestGeometry, aliveMask } from './splat-rig-driver.js';
import { pickTransform, pickPhases, strandPull, findStrands, regionMembers, normalizeRegion, makeUtensil, poseUtensil, UTENSILS } from './food-pick.js';

const finite3 = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const num = (v, lo, hi, d) => (Number.isFinite(+v) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, +v)) : d);
const EASE = {
  'ease-in-out': t => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  linear: t => t,
  'ease-out': t => 1 - (1 - t) ** 3,
  spring: t => 1 - Math.cos(t * Math.PI * 2.5) * Math.exp(-5 * t),   // a little overshoot, like a sprung door
};

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function normalizePart(p) {
  if (!p || typeof p !== 'object') return null;
  const box = p.box;
  if (!box || !finite3(box.min) || !finite3(box.max)) return null;
  const min = box.min.map((v, i) => Math.min(v, box.max[i])), max = box.max.map((v, i) => Math.max(v, box.min[i]));
  const m = p.motion || {};
  const type = ['hinge', 'slide', 'twist', 'lift', 'pick', 'path', 'grab', 'poses', 'bend'].includes(m.type) ? m.type : 'hinge';
  const axis = finite3(m.axis) && Math.hypot(...m.axis) > 1e-9 ? m.axis.map(v => v / Math.hypot(...m.axis)) : [0, 1, 0];
  const pivot = finite3(m.pivot) ? m.pivot.slice() : min.map((v, i) => (v + max[i]) / 2);
  return {
    id: String(p.id || 'part_' + Math.random().toString(36).slice(2, 8)).replace(/[^\w-]/g, '').slice(0, 40),
    name: String(p.name || 'Part').slice(0, 60),
    box: { min, max },
    motion: {
      type, axis, pivot,
      angle: num(m.angle, -720, 720, type === 'twist' ? -360 : 70),
      distance: num(m.distance, -100, 100, 0),
      lift: num(m.lift, -100, 100, 0),
      duration: num(m.duration, 0.1, 20, 1.2),
      ease: EASE[m.ease] ? m.ease : 'ease-in-out',
      // a zip pull running along the seam: the points it travels through
      // acted out by hand (Record): the real timing of the opening, played instead of the ease
      ...(normalizeCurve(m.curve) ? { curve: normalizeCurve(m.curve) } : {}),
      ...(type === 'path' ? { points: (Array.isArray(m.points) ? m.points.filter(finite3).slice(0, 64).map(v => v.map(Number)) : []) } : {}),
      // states from real scans (closed → half → open): the part passes through every pose
      ...(type === 'poses' ? { poses: normalizePoses(m.poses) } : {}),
      // a lace, cable, strap or tail: a chain that curls from its fixed end (root = pivot, along axis, towards bendDir)
      ...(type === 'bend' ? (() => {
        const ax = axis, raw = finite3(m.bendDir) ? m.bendDir : (Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
        const d = dot3(raw, ax), b = [raw[0] - ax[0] * d, raw[1] - ax[1] * d, raw[2] - ax[2] * d], bl = Math.hypot(...b) || 1;
        // taught from a video, point by point: per frame, how much each joint bends (radians)
        const ch = m.chain, frames = Array.isArray(ch?.frames) ? ch.frames.filter(r => Array.isArray(r) && r.length >= 1 && r.length <= 16 && r.every(Number.isFinite)).slice(0, 300) : [];
        const chain = frames.length >= 2 && frames.every(r => r.length === frames[0].length) ? { n: frames[0].length + 1, frames: frames.map(r => r.map(v => Math.max(-Math.PI, Math.min(Math.PI, +v)))) } : null;
        const rope = normalizeRope(m.rope);
        return { bendDir: b.map(v => v / bl), length: num(m.length, 1e-6, 1e4, Math.max(...max.map((v, i) => v - min[i]))), ...(chain ? { chain } : {}), ...(rope ? { rope } : {}) };
      })() : {}),
      ...(type === 'pick' ? {
        dir: finite3(m.dir) && Math.hypot(m.dir[0], m.dir[2]) > 1e-9 ? [m.dir[0], 0, m.dir[2]].map((v, i, a) => v / Math.hypot(a[0], a[2])) : [0, 0, 1],
        droop: num(m.droop, 0, 2, 0.3), stretch: num(m.stretch, 0, 1, 0.5), zone: num(m.zone, 0, 100, 0),
        size: num(m.size, 1e-6, 1e4, 1), bottom: Number.isFinite(+m.bottom) ? +m.bottom : undefined,
        utensil: UTENSILS.includes(m.utensil) ? m.utensil : 'none',
      } : {}),
    },
    ...(normalizeRegion(p.region) ? { region: normalizeRegion(p.region) } : {}),
    ...(normalizeCells(p.cells) ? { cells: normalizeCells(p.cells) } : {}),
    // the experience around it: a sound, an effect (perfume mist), and its place
    // in a sequence (suitcase: zip → clasps → lid). A press springs back.
    // exploded view: which way and how far this piece flies out (default: away from the middle)
    ...(p.explode && (finite3(p.explode.dir) || Number.isFinite(+p.explode.dist)) ? { explode: {
      ...(finite3(p.explode.dir) && Math.hypot(...p.explode.dir) > 1e-9 ? { dir: p.explode.dir.map(v => v / Math.hypot(...p.explode.dir)) } : {}),
      ...(Number.isFinite(+p.explode.dist) ? { dist: Math.max(0, Math.min(1e4, +p.explode.dist)) } : {}),
    } } : {}),
    // a game: put this object somewhere (the bottle in the bin) — a box in the splat's own space
    ...(p.goal && finite3(p.goal.min) && finite3(p.goal.max) ? { goal: { min: p.goal.min.map(Number), max: p.goal.max.map(Number), message: String(p.goal.message || '').replace(/[<>]/g, '').slice(0, 80) } } : {}),
    // colour this part: a recolour that keeps the scan's shading, plus colour choices for visitors
    ...(normalizePaint(p.paint) ? { paint: normalizePaint(p.paint) } : {}),
    ...(normalizeSwatches(p.swatches).length ? { swatches: normalizeSwatches(p.swatches) } : {}),
    sound: SOUNDS.includes(p.sound) ? p.sound : 'none',
    // your own recording (uploaded from your machine), used instead of the built-in sound
    ...(normalizeSoundFile(p.soundFile) ? { soundFile: normalizeSoundFile(p.soundFile) } : {}),
    ...(normalizeEffect(p.effect) ? { effect: normalizeEffect(p.effect) } : {}),
    group: typeof p.group === 'string' ? p.group.replace(/[<>]/g, '').trim().slice(0, 30) : '',
    order: Number.isFinite(+p.order) ? Math.max(0, Math.min(99, Math.round(+p.order))) : 0,
    springBack: !!p.springBack,
    // locked: visitors can't open it until a hotspot unlocks it (car locked, safe, child lock)
    ...(p.locked ? { locked: true } : {}),
    // keeps turning while it's on (drone / fan propellers, a turntable, wheels): revolutions per minute
    ...(type === 'twist' && Number.isFinite(+p.spin) && +p.spin > 0 ? { spin: Math.min(3000, +p.spin) } : {}),
    // swings back and forth while it's on (laces, cables, a pendulum): swings per second
    ...(type === 'bend' && Number.isFinite(+p.sway) && +p.sway > 0 ? { sway: Math.min(8, +p.sway) } : {}),
    // a soft shadow under it on the table / floor (things that are picked up and moved)
    ...(type === 'grab' && p.shadow ? { shadow: true } : {}),
    startOpen: !!p.startOpen,
    // on the published page: only when clicked, open once, or keep opening and closing
    autoplay: ['none', 'once', 'loop'].includes(p.autoplay) ? p.autoplay : 'none',
    hold: num(p.hold, 0, 30, 1.2),
    delay: num(p.delay, 0, 60, 0),
  };
}

export const SOUNDS = ['none', 'click', 'zip', 'spray', 'thunk', 'whoosh'];
export const MAX_SOUND_BYTES = 1.5 * 1024 * 1024;
export function normalizeSoundFile(f) {
  if (!f || typeof f !== 'object' || typeof f.dataUrl !== 'string') return null;
  if (!/^data:audio\/[\w.+-]+;base64,[A-Za-z0-9+/=]+$/.test(f.dataUrl) || f.dataUrl.length > MAX_SOUND_BYTES * 1.4) return null;
  return {
    name: String(f.name || 'sound').replace(/[<>]/g, '').slice(0, 60), dataUrl: f.dataUrl,
    on: ['open', 'close', 'both'].includes(f.on) ? f.on : 'open',
    volume: Number.isFinite(+f.volume) ? Math.max(0, Math.min(1, +f.volume)) : 0.9,
  };
}
function normalizeEffect(e) {
  if (!e || typeof e !== 'object' || e.type !== 'mist' || !finite3(e.origin)) return null;
  const d = finite3(e.dir) && Math.hypot(...e.dir) > 1e-9 ? e.dir.map(v => v / Math.hypot(...e.dir)) : [0, 0, 1];
  const n = (v, lo, hi, def) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : def);
  return {
    type: 'mist', origin: e.origin.map(Number), dir: d,
    color: /^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : '#e8f1ff',
    amount: n(e.amount, 0.05, 1, 0.6), spread: n(e.spread, 2, 60, 16), reach: n(e.reach, 0.01, 1000, 0.3),
    ...(['view', 'front', 'back', 'left', 'right', 'up'].includes(e._dirKey) ? { _dirKey: e._dirKey } : {}),
  };
}

const HEX = /^#[0-9a-f]{6}$/i;
export function normalizePaint(pt) {
  if (!pt || typeof pt !== 'object' || !HEX.test(pt.hex || '')) return null;
  const a = Number.isFinite(+pt.amount) ? Math.max(0, Math.min(1, +pt.amount)) : 1;
  return a > 0 ? { hex: pt.hex.toLowerCase(), amount: a } : null;
}
export function normalizeSwatches(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.filter(w => w && HEX.test(w.hex || '') && !seen.has(w.hex.toLowerCase()) && seen.add(w.hex.toLowerCase())).slice(0, 12)
    .map(w => ({ name: String(w.name || w.hex).replace(/[<>]/g, '').trim().slice(0, 30) || w.hex, hex: w.hex.toLowerCase() }));
}
export function hexToRgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; }

// ── colour this part: behave like paint, not a tint ──────────────────────────
const _lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const _srgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
/** sRGB (0..1) → OKLab [L, a, b] */
export function rgbToOklab(r, g, b) {
  r = _lin(r); g = _lin(g); b = _lin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
/** OKLab → sRGB (0..1), unclamped */
export function oklabToRgb(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [_srgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), _srgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), _srgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)];
}
const _smooth = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
/**
 * Keep the colour inside what a screen can show. Paint stays its colour: an
 * out-of-range shade moves toward the paint colour itself (a little darker,
 * a little less vivid), never toward grey, which is what turned red pink.
 */
function _inGamut(L, a, b, Lt, at, bt) {
  const ok = (c) => c.every(v => v >= -1e-4 && v <= 1 + 1e-4);
  let c = oklabToRgb(L, a, b);
  if (ok(c)) return c;
  if (L <= Lt) {
    // a shadow shade: same darkness, a little less vivid (dark paint is still that colour)
    for (let k = 0; k < 14 && !ok(c); k++) { a *= 0.88; b *= 0.88; c = oklabToRgb(L, a, b); }
    return c.map(v => Math.min(1, Math.max(0, v)));
  }
  // a sunlit shade: bisect along the line to the paint colour (which is in range)
  let lo = 0, hi = 1;
  for (let k = 0; k < 14; k++) {
    const f = (lo + hi) / 2, t = oklabToRgb(L + (Lt - L) * f, a + (at - a) * f, b + (bt - b) * f);
    if (ok(t)) { hi = f; c = t; } else lo = f;
  }
  return ok(c) ? c : oklabToRgb(Lt, at, bt);
}

/**
 * Recolour a part the way paint looks, not like a tint over the scan.
 *  • lightness carries the shape: the part's typical brightness becomes the
 *    paint's own lightness, shadows a deeper shade of it;
 *  • reflections (splats brighter than the panel) keep their scanned
 *    brightness and lose colour, the way sky and sun sit on top of glossy paint;
 *  • dirt and stains (small, local dark marks) are smoothed out of the shading
 *    when the splats' positions are given, so they don't become blotches;
 *  • very dark splats (tyres, glass, gaps) are mostly left as scanned.
 * Writes into `out`; `base` is the scanned colour.
 */
/**
 * Paint is opaque. Scanned surfaces are often half see-through (a door's splats at
 * 30–60%), so whatever sits behind — the dark underside, the shadow on the ground —
 * shows through a new colour as dark blotches (on the original scan it reads as
 * dirt). Painted surface splats are made close to solid; faint haze stays faint.
 * Returns a copy of `opacity`, or null when nothing is painted.
 */
export function paintOpacity(opacity, painted) {
  if (!opacity || !painted?.length) return null;
  const out = Float32Array.from(opacity);
  for (const e of painted) {
    const a = e.part.paint?.amount ?? 1;
    for (const i of e.members) {
      const o = opacity[i];
      if (o < 0.12) continue;                                   // haze and floaters: leave them faint
      const solid = 1 - (1 - o) ** 3;                           // 0.3 → 0.66, 0.5 → 0.88, 0.7 → 0.97
      out[i] = o + (solid - o) * a;
    }
  }
  return out;
}

const _paintAnalysis = new WeakMap();   // members array → { base, an }: shape + light, colour-free
export function paintColors(out, base, members, paint, positions = null) {
  if (!paint || !members?.length) return out;
  // With the splats' positions: repaint from the part's shape and the scan's
  // light, like a configurator (see paint-relight.js). The analysis is cached,
  // so switching colours is instant.
  if (positions && members.length >= 30) {
    let c = _paintAnalysis.get(members);
    if (!c || c.base !== base) { c = { base, an: analysePaintSurface(base, members, positions) }; _paintAnalysis.set(members, c); }
    if (!c.an.stats?.fallback) return relightPaint(out, base, members, paint, c.an);
  }
  const n = members.length, a = paint.amount;
  const [tR, tG, tB] = hexToRgb(paint.hex), [Lt, at, bt] = rgbToOklab(tR, tG, tB);
  const Ls = new Float32Array(n);
  for (let k = 0; k < n; k++) { const i = members[k]; Ls[k] = rgbToOklab(base[i * 3], base[i * 3 + 1], base[i * 3 + 2])[0]; }
  const L0 = Float32Array.from(Ls);
  // the panel's typical lightness (median: a few reflections or tyres don't move it)
  const sorted = Float32Array.from(L0).sort(), Lb = Math.max(0.05, sorted[Math.floor((n - 1) * 0.5)]);
  // smooth the shading over the neighbourhood: keeps the form, drops grime and speckle
  if (positions && n > 20) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const i of members) for (let c = 0; c < 3; c++) { const v = positions[i * 3 + c]; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
    // neighbourhood: about 1/32 of the part, and never smaller than a few splat spacings
    const ext = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const cell = Math.max(1e-6, ext / 32, 1.5 * ext / Math.sqrt(n));
    const key = (i) => { const x = Math.floor((positions[i * 3] - lo[0]) / cell), y = Math.floor((positions[i * 3 + 1] - lo[1]) / cell), z = Math.floor((positions[i * 3 + 2] - lo[2]) / cell); return [x, y, z]; };
    const sum = new Map(), id = (x, y, z) => (x * 4096 + y) * 4096 + z;
    for (let k = 0; k < n; k++) { const [x, y, z] = key(members[k]), h = id(x, y, z), e = sum.get(h); if (e) { e[0] += L0[k]; e[1]++; } else sum.set(h, [L0[k], 1]); }
    for (let k = 0; k < n; k++) {
      const [x, y, z] = key(members[k]); let s = 0, c = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) { const e = sum.get(id(x + dx, y + dy, z + dz)); if (e) { s += e[0]; c += e[1]; } }
      // keep some of the splat's own detail (panel edges, creases), lose most of the grime
      Ls[k] = c ? 0.78 * (s / c) + 0.22 * L0[k] : L0[k];
    }
  }
  for (let k = 0; k < n; k++) {
    const i = members[k], r = base[i * 3], g = base[i * 3 + 1], b = base[i * 3 + 2], L = L0[k];
    // how much of a reflection this splat is: clearly brighter than the panel itself
    // (sunlit paint is brighter too, so only real glare counts: well above the panel, near white)
    const refl = _smooth(Lb + (1 - Lb) * 0.45, Lb + (1 - Lb) * 0.92, L);
    // shading of the panel relative to its typical lightness (from the smoothed shading)
    const sh = Math.min(1.35, Ls[k] / Lb);
    // paint lightness: the colour's own lightness at a normal panel, darker in shadow
    // shadow side darkens fully; the sunlit side only brightens gently (paint keeps its colour in sun)
    let Ln = sh <= 1 ? Lt * Math.pow(sh, 1.1) : Lt + (Math.min(0.97, Lt * sh) - Lt) * 0.45;
    Ln = Ln * (1 - refl) + Math.max(Ln, L) * refl;                // reflections keep their brightness
    // colour: full in the body of the panel, washed out in reflections, fading in deep shadow
    const chroma = (1 - refl) ** 1.5 * _smooth(0.02, 0.18, Ln);
    const [nr, ng, nb] = _inGamut(Ln, at * chroma, bt * chroma, Lt, at, bt);
    // rubber, dark glass, gaps: near-black in absolute terms — leave them mostly as scanned.
    // (Shaded paint is only dark *relative* to the sunlit panel, so it still gets painted.)
    const w = a * (0.1 + 0.9 * _smooth(0.2, 0.32, L));
    out[i * 3] = r + (Math.min(1, Math.max(0, nr)) - r) * w;
    out[i * 3 + 1] = g + (Math.min(1, Math.max(0, ng)) - g) * w;
    out[i * 3 + 2] = b + (Math.min(1, Math.max(0, nb)) - b) * w;
  }
  return out;
}

/** Point along a path at fraction t of its length. */
export function pathPoint(points, t) {
  if (!points || points.length < 2) return points?.[0] || [0, 0, 0];
  const seg = []; let total = 0;
  for (let i = 1; i < points.length; i++) { const a = points[i - 1], b = points[i]; const l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); seg.push(l); total += l; }
  let d = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < seg.length; i++) {
    if (d <= seg[i] || i === seg.length - 1) { const a = points[i], b = points[i + 1], k = seg[i] ? Math.min(1, d / seg[i]) : 0; return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; }
    d -= seg[i];
  }
  return points[points.length - 1];
}

export function normalizeParts(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.slice(0, 32).map(normalizePart).filter(p => p && !seen.has(p.id) && seen.add(p.id));
}

function axisAngleQuat(axis, rad) {
  const s = Math.sin(rad / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(rad / 2)];
}
function qMul(a, b) {
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}
function rotate(q, v) {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/**
 * Poses of a part measured from scans of its states. Each pose is the rigid
 * move from the closed part to that state: x' = R(q)·x + t, at openness `at`
 * (0 closed … 1 fully open). The closed pose (at 0, no move) is implied.
 */
export function normalizePoses(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const ps of list.slice(0, 8)) {
    if (!ps || !Array.isArray(ps.q) || ps.q.length !== 4 || !ps.q.every(Number.isFinite) || !finite3(ps.t)) continue;
    const n = Math.hypot(...ps.q); if (n < 1e-9) continue;
    out.push({ at: Number.isFinite(+ps.at) ? Math.max(0.001, Math.min(1, +ps.at)) : 1, q: ps.q.map(v => v / n), t: ps.t.map(Number), ...(typeof ps.name === 'string' ? { name: ps.name.replace(/[<>]/g, '').slice(0, 30) } : {}) });
  }
  return out.sort((a, b) => a.at - b.at);
}
function qConj(q) { return [-q[0], -q[1], -q[2], q[3]]; }
/**
 * The screw that takes pose A to pose B (both {q,t}). A hinge is a screw with
 * no slide, so moving a fraction f along it follows the real arc, not a line.
 */
export function screwBetween(A, B) {
  const qr = qMul(B.q, qConj(A.q));                       // relative turn
  const tr = (() => { const ra = rotate(qr, A.t); return [B.t[0] - ra[0], B.t[1] - ra[1], B.t[2] - ra[2]]; })();
  let w = Math.max(-1, Math.min(1, qr[3])), sgn = 1;
  if (w < 0) { sgn = -1; w = -w; }                         // shortest way round
  const theta = 2 * Math.acos(w), sh = Math.sqrt(Math.max(0, 1 - w * w));
  if (theta < 1e-5 || sh < 1e-8) return { theta: 0, axis: [0, 1, 0], c: [0, 0, 0], d: 0, slide: tr };
  const u = [qr[0] * sgn / sh, qr[1] * sgn / sh, qr[2] * sgn / sh];
  const d = tr[0] * u[0] + tr[1] * u[1] + tr[2] * u[2];
  const tp = [tr[0] - d * u[0], tr[1] - d * u[1], tr[2] - d * u[2]];
  const cot = 1 / Math.tan(theta / 2), ux = [u[1] * tp[2] - u[2] * tp[1], u[2] * tp[0] - u[0] * tp[2], u[0] * tp[1] - u[1] * tp[0]];
  const c = [0.5 * (tp[0] + cot * ux[0]), 0.5 * (tp[1] + cot * ux[1]), 0.5 * (tp[2] + cot * ux[2])];
  return { theta, axis: u, c, d, slide: null };
}
/** Pose at openness t along the measured poses. */
export function posesAt(poses, t) {
  const list = [{ at: 0, q: [0, 0, 0, 1], t: [0, 0, 0] }, ...(poses || [])];
  if (list.length === 1) return list[0];
  t = Math.max(0, Math.min(1, t));
  let k = 1; while (k < list.length - 1 && t > list[k].at) k++;
  const A = list[k - 1], B = list[k], span = Math.max(1e-6, B.at - A.at), f = Math.max(0, Math.min(1, (t - A.at) / span));
  const sc = screwBetween(A, B);
  if (sc.slide) return { q: A.q.slice(), t: [A.t[0] + sc.slide[0] * f, A.t[1] + sc.slide[1] * f, A.t[2] + sc.slide[2] * f] };
  const qf = axisAngleQuat(sc.axis, sc.theta * f);
  const ra = rotate(qf, [A.t[0] - sc.c[0], A.t[1] - sc.c[1], A.t[2] - sc.c[2]]);
  return { q: qMul(qf, A.q), t: [ra[0] + sc.c[0] + sc.axis[0] * sc.d * f, ra[1] + sc.c[1] + sc.axis[1] * sc.d * f, ra[2] + sc.c[2] + sc.axis[2] * sc.d * f] };
}

/** Rigid transform of a part at openness t (0 closed … 1 open). */
/**
 * Bend a chain from its root: every point curls round a circle whose tightness
 * grows with t (−1 … 1 bends both ways), the further along the more it turns —
 * a lace swinging, a cable curling, a strap flexing. Per point: apply(p), qAt(p).
 */
export function bendTransform(m, t) {
  if (m.rope?.frames?.length >= 2) return ropeTransform(m, t);
  if (m.chain?.frames?.length >= 2) return chainTransform(m, t);
  const a = m.axis, b = m.bendDir, c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const L = m.length || 1, theta = (m.angle * Math.PI / 180) * t, k = theta / L;
  const at = (p) => {
    const d = [p[0] - m.pivot[0], p[1] - m.pivot[1], p[2] - m.pivot[2]];
    const u = dot3(d, a), w = dot3(d, b);
    if (Math.abs(k) < 1e-9 || u <= 0) return { p, phi: 0 };
    const uu = Math.min(u, L), phi = k * uu, R = 1 / k;
    let u2 = (R - w) * Math.sin(phi), w2 = R - (R - w) * Math.cos(phi);
    // past the end of the chain it carries on straight
    if (u > L) { const ex = u - L; u2 += Math.cos(phi) * ex; w2 += Math.sin(phi) * ex; }
    const cc = d.map((v, i) => v - a[i] * u - b[i] * w);
    return { p: [0, 1, 2].map(i => m.pivot[i] + a[i] * u2 + b[i] * w2 + cc[i]), phi };
  };
  return {
    q: [0, 0, 0, 1],
    apply: (p) => at(p).p,
    // each splat turns with the chain where it sits
    qAt: (p) => axisAngleQuat(c, at(p).phi),
  };
}

/**
 * A chain taught from a video: at openness t, the frame of the video that far
 * through; every joint bends by what was seen there (a falling lace), the
 * bend easing smoothly along each piece. Per point: apply(p), qAt(p).
 */
export function chainTransform(m, t) {
  const a = m.axis, b = m.bendDir, c = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const F = m.chain.frames, x = Math.max(0, Math.min(1, Math.abs(t))) * (F.length - 1), f0 = Math.floor(x), f1 = Math.min(F.length - 1, f0 + 1), fr = x - f0;
  const sgn = t < 0 ? -1 : 1, rel = F[f0].map((v, j) => sgn * (v + (F[f1][j] - v) * fr));
  // heading of each piece (cumulative), then a table along the chain: heading and where it has got to
  const segs = rel.length, L = m.length || 1, N = 64, head = [], pos = [[0, 0]];
  let acc = 0; const segHead = rel.map(r => (acc += r));
  for (let k = 0; k <= N; k++) {
    const s = k / N * segs, j = Math.min(segs - 1, Math.floor(s)), fj = s - j;
    // ease from the previous piece's heading into this one's over the first half of the piece
    const prev = j ? segHead[j - 1] : 0, h = prev + (segHead[j] - prev) * Math.min(1, fj * 2 + (j ? 0 : 1));
    head.push(h);
    if (k) { const hh = (head[k - 1] + h) / 2, ds = L / N; pos.push([pos[k - 1][0] + Math.cos(hh) * ds, pos[k - 1][1] + Math.sin(hh) * ds]); }
  }
  const at = (p) => {
    const d = [p[0] - m.pivot[0], p[1] - m.pivot[1], p[2] - m.pivot[2]];
    const u = dot3(d, a), w = dot3(d, b);
    if (u <= 0) return { p, phi: 0 };
    const kk = Math.min(N, u / L * N), k0 = Math.floor(kk), k1 = Math.min(N, k0 + 1), g = kk - k0;
    const h = head[k0] + (head[k1] - head[k0]) * g;
    let pu = pos[k0][0] + (pos[k1][0] - pos[k0][0]) * g, pw = pos[k0][1] + (pos[k1][1] - pos[k0][1]) * g;
    if (u > L) { pu += Math.cos(h) * (u - L); pw += Math.sin(h) * (u - L); }
    // the splat's own offset across the chain turns with it
    const u2 = pu - Math.sin(h) * w, w2 = pw + Math.cos(h) * w;
    const cc = d.map((v, i) => v - a[i] * u - b[i] * w);
    return { p: [0, 1, 2].map(i => m.pivot[i] + a[i] * u2 + b[i] * w2 + cc[i]), phi: h };
  };
  return { q: [0, 0, 0, 1], apply: (p) => at(p).p, qAt: (p) => axisAngleQuat(c, at(p).phi) };
}

export function partTransform(part, t) {
  const m = part.motion;
  if (m.type === 'grab') return { q: [0, 0, 0, 1], apply: (p) => p };   // moved by the visitor (setGrabOffset), not by opening
  if (m.type === 'poses' && m.poses?.length) {
    // closing past 0 (negative t) mirrors the first step, so findPartOpening's search still works
    const P = t >= 0 ? posesAt(m.poses, t) : (() => { const f = posesAt(m.poses, -t); const qi = qConj(f.q), ti = rotate(qi, f.t); return { q: qi, t: [-ti[0], -ti[1], -ti[2]] }; })();
    return { q: P.q, apply: (p) => { const r = rotate(P.q, p); return [r[0] + P.t[0], r[1] + P.t[1], r[2] + P.t[2]]; } };
  }
  if (m.type === 'bend') return bendTransform(m, t);
  if (m.type === 'pick') { const tf = pickTransform(m, pickPhases(t).lift); return { q: tf.q, apply: tf.apply }; }
  if (m.type === 'path') {
    // carried along the path (from where it starts) — a zip pull round a case
    const a = m.points?.[0] || [0, 0, 0], b = pathPoint(m.points, t), d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    return { q: [0, 0, 0, 1], apply: (p) => [p[0] + d[0], p[1] + d[1], p[2] + d[2]] };
  }
  if (m.type === 'slide') {
    const d = m.distance * t;
    return { q: [0, 0, 0, 1], apply: (p) => [p[0] + m.axis[0] * d, p[1] + m.axis[1] * d, p[2] + m.axis[2] * d] };
  }
  if (m.type === 'lift') {
    // a pot lid: rises along the axis and tips a little about a level axis
    const up = m.axis, side = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
    let tilt = [up[1] * side[2] - up[2] * side[1], up[2] * side[0] - up[0] * side[2], up[0] * side[1] - up[1] * side[0]];
    const tl = Math.hypot(...tilt) || 1; tilt = tilt.map(v => v / tl);
    const q = axisAngleQuat(tilt, (m.angle * Math.PI / 180) * t), d = m.lift * t;
    return {
      q,
      apply: (p) => {
        const r = rotate(q, [p[0] - m.pivot[0], p[1] - m.pivot[1], p[2] - m.pivot[2]]);
        return [r[0] + m.pivot[0] + up[0] * d, r[1] + m.pivot[1] + up[1] * d, r[2] + m.pivot[2] + up[2] * d];
      },
    };
  }
  const q = axisAngleQuat(m.axis, (m.angle * Math.PI / 180) * t);
  const lift = m.type === 'twist' ? m.lift * t : 0;
  return {
    q,
    apply: (p) => {
      const r = rotate(q, [p[0] - m.pivot[0], p[1] - m.pivot[1], p[2] - m.pivot[2]]);
      return [r[0] + m.pivot[0] + m.axis[0] * lift, r[1] + m.pivot[1] + m.axis[1] * lift, r[2] + m.pivot[2] + m.axis[2] * lift];
    },
  };
}

// ── Exact part area ─────────────────────────────────────────────────────────
// A part remembers the small 3D cells its selected splats sit in, not just a
// box. An axis-aligned box around an angled car door covers half the car (and
// the far side); the cells hug the door's own surface. Cells are in the
// splat's own coordinates, so they work on any copy of the file.
const b64 = {
  enc(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return (globalThis.btoa ? btoa(s) : Buffer.from(u8).toString('base64')); },
  dec(str) { const bin = globalThis.atob ? atob(str) : Buffer.from(str, 'base64').toString('binary'); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; },
};

/** Cells covering the given splats. `size` defaults to the area's diagonal / 64. */
export function cellsFromIndices(positions, indices, { size = 0 } = {}) {
  if (!indices?.length) return null;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const i of indices) for (let k = 0; k < 3; k++) { const v = positions[i * 3 + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1e-3;
  const s = size > 0 ? size : Math.max(diag / 64, 1e-4);
  const origin = min.map(v => v - s);
  const dims = [0, 1, 2].map(k => Math.floor((max[k] - origin[k]) / s) + 2);
  if (dims[0] * dims[1] * dims[2] > 2 ** 31) return null;
  const set = new Set();
  for (const i of indices) {
    const x = Math.floor((positions[i * 3] - origin[0]) / s), y = Math.floor((positions[i * 3 + 1] - origin[1]) / s), z = Math.floor((positions[i * 3 + 2] - origin[2]) / s);
    set.add(x + dims[0] * (y + dims[1] * z));
  }
  const keys = Uint32Array.from([...set].sort((a, b) => a - b));
  return { size: s, origin, dims, keys: b64.enc(new Uint8Array(keys.buffer)) };
}

function normalizeCells(c) {
  if (!c || typeof c !== 'object' || !(c.size > 0) || !finite3(c.origin) || !Array.isArray(c.dims) || c.dims.length !== 3 || typeof c.keys !== 'string') return null;
  if (!c.dims.every(d => Number.isInteger(d) && d > 0)) return null;
  return { size: +c.size, origin: c.origin.map(Number), dims: c.dims.map(Number), keys: c.keys };
}

/**
 * Splats in a part's cells, plus gaps inside it: an empty cell joins when most
 * of its neighbours are part cells (a hole in the door), but not when only a
 * few are (just past the door's edge) — so the part fills in without spilling.
 */
export function cellMembers(positions, count, cells, { fill = 5 } = {}) {
  const u8 = b64.dec(cells.keys);
  const keys = new Uint32Array(u8.buffer, u8.byteOffset, Math.floor(u8.byteLength / 4));
  const set = new Set(keys);
  const { size: s, origin, dims } = cells, [nx, ny, nz] = dims, out = [];
  const gap = new Map();   // cached decision for empty cells
  for (let i = 0; i < count; i++) {
    const x = Math.floor((positions[i * 3] - origin[0]) / s), y = Math.floor((positions[i * 3 + 1] - origin[1]) / s), z = Math.floor((positions[i * 3 + 2] - origin[2]) / s);
    if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
    const k = x + nx * (y + ny * z);
    if (set.has(k)) { out.push(i); continue; }
    let inside = gap.get(k);
    if (inside === undefined) {
      let c = 0;
      for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy, Z = z + dz;
        if ((dx || dy || dz) && X >= 0 && Y >= 0 && Z >= 0 && X < nx && Y < ny && Z < nz && set.has(X + nx * (Y + ny * Z))) c++;
      }
      inside = c >= fill; gap.set(k, inside);
    }
    if (inside) out.push(i);
  }
  return Int32Array.from(out);
}

/** Splat indices that belong to a part: its exact cells, food region, or box. */
export function partMembers(positions, count, part) {
  if (part.region) return regionMembers(positions, count, part.region);
  if (part.cells) return cellMembers(positions, count, part.cells);
  const { min, max } = part.box, out = [];
  for (let i = 0; i < count; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (x >= min[0] && x <= max[0] && y >= min[1] && y <= max[1] && z >= min[2] && z <= max[2]) out.push(i);
  }
  return Int32Array.from(out);
}

/**
 * Suggest a hinge for a box: the pivot sits on the chosen edge, the axis runs
 * along it. side: left | right | top | bottom | front | back (y up, x right,
 * z towards the default camera).
 */
// ── hinges that fit the real panel (a scanned car is rarely lined up with the axes) ──
const v3 = { sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; } };
function eig3(C) {   // Jacobi: eigenvectors of a symmetric 3×3, sorted large → small
  const a = C.map(r => r.slice()), V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 30; sweep++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
    if (Math.abs(a[p][q]) < 1e-15) continue;
    const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
    for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
    for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
    for (let k = 0; k < 3; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
  }
  return [0, 1, 2].map(i => ({ val: a[i][i], vec: [V[0][i], V[1][i], V[2][i]] })).sort((x, y) => y.val - x.val);
}
/**
 * The hinge of a scanned panel, from its own shape:
 *   door    vertical axis at the edge farther from the object's middle (a car door's front edge),
 *           swinging away from the object
 *   hatch   across the panel at its top edge (a boot / tailgate), lifting up
 *   bonnet  across the panel at the edge nearer the middle (the windscreen), lifting up
 *   lid     across the panel at the edge farther from the viewer (the back), lifting up
 * `centre` is the object's middle, `up` the scene's up, `viewer` the camera. Returns { pivot, axis, angle }.
 */
export function fitPanelHinge(positions, indices, mode, { up = [0, 1, 0], centre = null, viewer = null, angle = 60 } = {}) {
  const st = Math.max(1, Math.floor(indices.length / 6000)), pts = [];
  for (let k = 0; k < indices.length; k += st) { const i = indices[k]; pts.push([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]); }
  if (pts.length < 6) return null;
  const c = [0, 1, 2].map(k => pts.reduce((a, p) => a + p[k], 0) / pts.length);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) { const d = v3.sub(p, c); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i] * d[j]; }
  const E = eig3(C), n = v3.norm(E[2].vec), U = v3.norm(up), mid = centre || c;
  const ext = (dir) => { let lo = Infinity, hi = -Infinity; for (const p of pts) { const t = v3.dot(v3.sub(p, c), dir); if (t < lo) lo = t; if (t > hi) hi = t; } return [lo, hi]; };
  let axis, pivot;
  const horiz = (v) => v3.norm(v3.sub(v, v3.mul(U, v3.dot(v, U))));
  if (mode === 'door') {
    axis = U;
    const h = horiz(v3.cross(U, n)), [lo, hi] = ext(h);
    const a = v3.add(c, v3.mul(h, lo)), b = v3.add(c, v3.mul(h, hi));
    pivot = lenH(v3.sub(a, mid), U) > lenH(v3.sub(b, mid), U) ? a : b;   // the edge farther from the middle
  } else {
    const flat = Math.abs(v3.dot(n, U)) > 0.85;
    axis = flat ? horiz(Math.abs(v3.dot(v3.norm(E[0].vec), U)) < 0.9 ? E[0].vec : E[1].vec) : horiz(v3.cross(U, n));
    const t = v3.norm(v3.cross(n, axis)), [lo, hi] = ext(t), a = v3.add(c, v3.mul(t, lo)), b = v3.add(c, v3.mul(t, hi));
    if (mode === 'hatch') pivot = v3.dot(a, U) > v3.dot(b, U) ? a : b;
    else if (mode === 'bonnet') pivot = lenH(v3.sub(a, mid), U) < lenH(v3.sub(b, mid), U) ? a : b;
    else pivot = viewer ? (dist(a, viewer) > dist(b, viewer) ? a : b) : (v3.dot(a, U) > v3.dot(b, U) ? a : b);
  }
  // which way to turn: the free edge goes up (lids) or away from the middle (doors)
  const free = v3.add(c, v3.sub(c, pivot));
  const rot = (deg) => { const q = axisAngleQuat(axis, deg * Math.PI / 180); return v3.add(rotate(q, v3.sub(free, pivot)), pivot); };
  const score = (p) => (mode === 'door' ? lenH(v3.sub(p, mid), U) : v3.dot(p, U));
  const mag = Math.abs(angle);
  return { pivot, axis, angle: score(rot(mag)) >= score(rot(-mag)) ? mag : -mag };
}
const lenH = (d, U) => { const v = [d[0] - U[0] * (d[0] * U[0] + d[1] * U[1] + d[2] * U[2]), d[1] - U[1] * (d[0] * U[0] + d[1] * U[1] + d[2] * U[2]), d[2] - U[2] * (d[0] * U[0] + d[1] * U[1] + d[2] * U[2])]; return Math.hypot(v[0], v[1], v[2]); };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Which way is up in a scan (±y): a scene carries its stuff near the floor, not the ceiling or sky. */
export function guessSceneUp(positions, alive = null) {
  const n = positions.length / 3, st = Math.max(1, Math.floor(n / 80000)), ys = [];
  for (let i = 0; i < n; i += st) if (!alive || alive[i]) ys.push(positions[i * 3 + 1]);
  ys.sort((a, b) => a - b);
  if (ys.length < 50) return [0, 1, 0];
  const lo = ys[Math.floor(ys.length * 0.02)], hi = ys[Math.floor(ys.length * 0.98)], span = hi - lo || 1;
  let low = 0, high = 0; for (const y of ys) { const t = (y - lo) / span; if (t < 0.3) low++; else if (t > 0.7) high++; }
  return high > low * 1.3 ? [0, -1, 0] : [0, 1, 0];
}

export function suggestHinge(box, side = 'left') {
  const { min, max } = box, c = min.map((v, i) => (v + max[i]) / 2);
  const spans = max.map((v, i) => v - min[i]);
  // the part's thin axis (a door is thin in one direction)
  const thin = spans.indexOf(Math.min(...spans));
  switch (side) {
    case 'right': return { pivot: [max[0], c[1], c[2]], axis: [0, 1, 0] };
    case 'top': return { pivot: [c[0], max[1], c[2]], axis: thin === 2 ? [1, 0, 0] : [0, 0, 1] };
    case 'bottom': return { pivot: [c[0], min[1], c[2]], axis: thin === 2 ? [1, 0, 0] : [0, 0, 1] };
    case 'front': return { pivot: [c[0], c[1], max[2]], axis: [0, 1, 0] };
    case 'back': return { pivot: [c[0], c[1], min[2]], axis: [0, 1, 0] };
    case 'center': return { pivot: c, axis: [0, 1, 0] };
    case 'left':
    default: return { pivot: [min[0], c[1], c[2]], axis: [0, 1, 0] };
  }
}

export class PartAnimator {
  constructor(THREE, mesh, parts = []) {
    this.THREE = THREE; this.mesh = mesh;
    this.rest = readRest(mesh);
    if (!this.rest) throw new Error('Splat is not ready for moving parts yet.');
    this.parts = new Map();
    this.anims = new Map();
    // where every splat is now (parts moved) — lighting and the shadow use it
    this.posed = Float32Array.from(this.rest.positions);
    (globalThis._fumocaPartAnimatorByMesh ||= new WeakMap()).set(mesh, this);
    this._v = { c: new THREE.Vector3(), s: new THREE.Vector3(), q: new THREE.Quaternion(), col: new THREE.Color() };
    this.setParts(parts);
    this._onLit = () => { this._paintCache = null; this.reapply(); };
    globalThis.addEventListener?.('fumoca:lightingApplied', this._onLit);
  }

  setParts(parts) {
    const next = new Map(), stale = [];
    for (const p of normalizeParts(parts)) {
      const prev = this.parts.get(p.id);
      // Only re-find members when the part's area changed (sliders call this often).
      const areaKey = JSON.stringify([p.box, p.cells?.keys?.length, p.cells?.size, p.cells?.origin, p.cells?.keys?.slice(0, 64), p.cells?.keys?.slice(-64), p.region]);
      const members = prev && prev.areaKey === areaKey ? prev.members : partMembers(this.rest.positions, this.rest.count, p);
      // Splats that left an open part go back to rest before the new pose is written.
      if (prev && (prev.t || prev.part.paint) && prev.members !== members) stale.push(prev.members);
      const entry = { part: p, members, areaKey, t: prev ? prev.t : (p.startOpen ? 1 : 0), repaint: !!(p.paint || prev?.part?.paint) && JSON.stringify(p.paint || null) !== JSON.stringify(prev?.part?.paint || null) };
      if (p.motion.type === 'pick') {
        const same = prev && prev.part.motion.type === 'pick' && prev.part.motion.zone === p.motion.zone && prev.members.length === members.length;
        entry.strands = same && prev.strands ? prev.strands : findStrands(this.rest.positions, this.rest.count, members, p.motion.zone);
        if (prev?.utensil && prev.utensil.userData.kind === p.motion.utensil && Math.abs(prev.utensil.userData.size - p.motion.size) < 1e-9) entry.utensil = prev.utensil;
        else { prev?.utensil?.parent?.remove(prev.utensil); entry.utensil = makeUtensil(this.THREE, p.motion.utensil, p.motion.size); if (entry.utensil) this.mesh.add(entry.utensil); }
      } else if (prev?.utensil) prev.utensil.parent?.remove(prev.utensil);
      next.set(p.id, entry);
    }
    // splats that left a part go back to rest
    // (the new set is in place first, so a removed part's colour is gone when it is rewritten)
    const prevParts = this.parts;
    this.parts = next; this._explodeOrder = null; this._frame = null; this._paintCache = null; this._ground = null;
    for (const [id, old] of prevParts) { const nx = next.get(id); if (nx && old.shadow) nx.shadow = old.shadow; else old.shadow?.dispose(); }
    for (const e of next.values()) this._updateShadow(e);
    for (const m of stale) this._write(m, null);
    for (const [id, old] of prevParts) if (!next.has(id)) { if (old.t || old.part.paint) { this._write(old.members, null); if (old.strands) this._writeStrands(old, 0); } old.utensil?.parent?.remove(old.utensil); }
    this.reapply();
  }

  list() { return [...this.parts.values()].map(e => ({ id: e.part.id, name: e.part.name, open: e.t > 0.5, members: e.members.length })); }

  _baseColors() {
    const lit = globalThis._fumocaLightingByMesh?.get?.(this.mesh);
    return lit?.settings?.enabled && lit.lit?.length === this.rest.colors.length ? lit.lit : this.rest.colors;
  }

  /** Colours with every painted part recoloured (cached until parts or lighting change). */
  _colors() {
    const base = this._baseColors();
    const painted = [...this.parts.values()].filter(e => e.part.paint);
    if (!painted.length) return base;
    if (this._paintCache && this._paintBase === base) return this._paintCache;
    const out = Float32Array.from(base);
    for (const e of painted) paintColors(out, base, e.members, e.part.paint, this.rest.positions);
    this._paintCache = out; this._paintBase = base;
    this._paintOpacity = paintOpacity(this.rest.opacity, painted);
    return out;
  }

  /** Opacity to draw splat i with: painted surfaces are a solid coat (see paintOpacity). */
  _opacity(i) {
    const po = this._paintCache && this._paintOpacity;
    return po ? po[i] : this.rest.opacity[i];
  }

  /** Change one part's colour now (a visitor picking a swatch). null = scanned colour. */
  setPaint(id, paint) {
    const e = this.parts.get(id);
    if (!e) return false;
    const next = normalizePaint(paint);
    e.part = { ...e.part }; if (next) e.part.paint = next; else delete e.part.paint;
    this._paintCache = null; this._paintOpacity = null;
    this._writePart(e);
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partPainted', { detail: { mesh: this.mesh, id, paint: next } }));
    return true;
  }

  _write(members, part, t = 0, off = null) {
    const splats = this.mesh.packedSplats || this.mesh.splats;
    if (!splats?.setSplat) throw new Error('This Spark build cannot move splats in place.');
    const r = this.rest, C = this._colors(), { c, s, q, col } = this._v, A = aliveMask(r);
    const tf = part && t ? partTransform(part, t) : null;
    for (const i of members) {
      const p = [r.positions[i * 3], r.positions[i * 3 + 1], r.positions[i * 3 + 2]];
      let np = tf ? tf.apply(p) : p;
      if (off) np = [np[0] + off[0], np[1] + off[1], np[2] + off[2]];
      let rq = [r.rotations[i * 4 + 1], r.rotations[i * 4 + 2], r.rotations[i * 4 + 3], r.rotations[i * 4]];
      if (tf) rq = qMul(tf.qAt ? tf.qAt(p) : tf.q, rq);
      c.set(np[0], np[1], np[2]);
      this.posed[i * 3] = np[0]; this.posed[i * 3 + 1] = np[1]; this.posed[i * 3 + 2] = np[2];
      s.set(r.scales[i * 3], r.scales[i * 3 + 1], r.scales[i * 3 + 2]);
      q.set(rq[0], rq[1], rq[2], rq[3]);
      col.setRGB(C[i * 3], C[i * 3 + 1], C[i * 3 + 2]);
      splats.setSplat(i, c, s, q, A && !A[i] ? 0 : this._opacity(i), col);
    }
    splats.needsUpdate = true;
    this.mesh.updateVersion?.();
  }

  /** Strands (cheese, filling) pulled out of the cut with a picked piece. */
  _writeStrands(e, t) {
    const st = e.strands; if (!st?.idx.length) return;
    const splats = this.mesh.packedSplats || this.mesh.splats;
    const r = this.rest, C = this._colors(), { c, s, q, col } = this._v, m = e.part.motion, A = aliveMask(r);
    const u = pickPhases(t).lift, pull = strandPull(u) * m.stretch;
    const tf = pull > 0 ? pickTransform(m, u) : null;
    for (let k = 0; k < st.idx.length; k++) {
      const i = st.idx[k], j = st.near[k];
      let x = r.positions[i * 3], y = r.positions[i * 3 + 1], z = r.positions[i * 3 + 2], grow = 1;
      if (tf) {
        // follow the piece splat it is stuck to, part of the way, and stretch
        const pj = [r.positions[j * 3], r.positions[j * 3 + 1], r.positions[j * 3 + 2]], dj = tf.apply(pj);
        const f = st.w[k] * pull;
        x += (dj[0] - pj[0]) * f; y += (dj[1] - pj[1]) * f; z += (dj[2] - pj[2]) * f;
        grow = 1 + f * 1.6;
      }
      this.posed[i * 3] = x; this.posed[i * 3 + 1] = y; this.posed[i * 3 + 2] = z;
      c.set(x, y, z);
      s.set(r.scales[i * 3] * grow, r.scales[i * 3 + 1] * grow, r.scales[i * 3 + 2] * grow);
      q.set(r.rotations[i * 4 + 1], r.rotations[i * 4 + 2], r.rotations[i * 4 + 3], r.rotations[i * 4]);
      col.setRGB(C[i * 3], C[i * 3 + 1], C[i * 3 + 2]);
      splats.setSplat(i, c, s, q, A && !A[i] ? 0 : this._opacity(i), col);
    }
    splats.needsUpdate = true;
  }

  _writePart(e) {
    const ex = this._explodeOffset(e), g = e.grab;
    const off = g ? (ex ? [g[0] + ex[0], g[1] + ex[1], g[2] + ex[2]] : g) : ex;
    this._write(e.members, e.part, e.t, off);
    if (e.part.motion.type === 'pick') { this._writeStrands(e, e.t); poseUtensil(this.THREE, e.utensil, e.part.motion, e.t); }
  }

  /** Put a part at openness t immediately. */
  set(id, t) {
    const e = this.parts.get(id);
    if (!e) return false;
    e.live = null;
    e.t = Math.min(1, Math.max(0, t));
    this._writePart(e);
    return true;
  }

  reapply() { for (const e of this.parts.values()) if (e.t || e.grab || this.explodeT || e.part.paint || e.repaint) { e.repaint = false; this._writePart(e); } }

  /** A picked-up object is where the visitor put it (offset from where it stood). */
  setGrabOffset(id, o) {
    const e = this.parts.get(id);
    if (!e || e.part.motion.type !== 'grab') return false;
    e.grab = o && Math.hypot(o[0], o[1], o[2]) > 0 ? [o[0], o[1], o[2]] : null;
    this._write(e.members, null, 0, e.grab || null);
    if (!e.grab) this._write(e.members, null);
    this._updateShadow(e);
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partFrame', { detail: { mesh: this.mesh } }));
    return true;
  }
  /** A lace held / dragged live: put it in this chain pose (flat [x,y,z,…] points, rest space). */
  setRopePose(id, flat) {
    const e = this.parts.get(id);
    if (!e?.part?.motion?.rope || !flat) return false;
    e.live = flat; e.t = 1;
    const live = { ...e.part, motion: { ...e.part.motion, rope: { ...e.part.motion.rope, frames: [flat, flat] } } };
    this._write(e.members, live, 1, null);
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partFrame', { detail: { mesh: this.mesh } }));
    return true;
  }
  /** Where a lace's chain is now (the live pose, or its recorded fall at openness t). */
  ropePose(id) {
    const e = this.parts.get(id), R = e?.part?.motion?.rope; if (!R) return null;
    if (e.live && e.t > 0.5) return e.live;
    const F = R.frames, x = Math.max(0, Math.min(1, e.t)) * (F.length - 1), f0 = Math.floor(x), f1 = Math.min(F.length - 1, f0 + 1), fr = x - f0;
    return F[f0].map((v, i) => v + (F[f1][i] - v) * fr);
  }
  /** The soft shadow under a moved object (part.shadow): follows it, fades as it's lifted. */
  _updateShadow(e) {
    if (!(e.part.shadow && e.part.motion.type === 'grab') || !e.members.length) { e.shadow?.dispose(); e.shadow = null; return; }
    try {
      if (!this._ground) {
        const ex = []; for (const x of this.parts.values()) if (x.part.motion.type === 'grab') for (const i of x.members) ex.push(i);
        this.mesh.updateMatrixWorld?.(true);
        const up = new this.THREE.Vector3(0, 1, 0).transformDirection(this.mesh.matrixWorld.clone().invert());
        this._ground = groundMap(this.rest.positions, this.rest.count, { up: [up.x, up.y, up.z], exclude: ex, opacity: this.rest.opacity });
      }
      const G = this._ground, U = G.U;
      if (!e.foot || e.foot.members !== e.members) {
        const P = this.rest.positions; let c = [0, 0, 0], bottom = Infinity;
        for (const i of e.members) { c[0] += P[i * 3]; c[1] += P[i * 3 + 1]; c[2] += P[i * 3 + 2]; bottom = Math.min(bottom, P[i * 3] * U[0] + P[i * 3 + 1] * U[1] + P[i * 3 + 2] * U[2]); }
        c = c.map(v => v / e.members.length);
        let r = 0; for (let k = 0; k < e.members.length; k += Math.max(1, Math.floor(e.members.length / 2000))) { const i = e.members[k], d = [P[i * 3] - c[0], P[i * 3 + 1] - c[1], P[i * 3 + 2] - c[2]], h = d[0] * U[0] + d[1] * U[1] + d[2] * U[2]; r = Math.max(r, Math.hypot(d[0] - U[0] * h, d[1] - U[1] * h, d[2] - U[2] * h)); }
        e.foot = { members: e.members, c, bottom, r: r * 0.85 };
      }
      const g = e.grab || [0, 0, 0], f = e.foot, c = [f.c[0] + g[0], f.c[1] + g[1], f.c[2] + g[2]];
      const bottom = f.bottom + g[0] * U[0] + g[1] * U[1] + g[2] * U[2];
      const ground = G.under(c, bottom + f.r * 0.15);
      e.shadow ||= new ContactShadow(this.THREE, this.mesh);
      e.shadow.place(c, f.r, bottom, ground, G);
    } catch (err) { console.warn('[parts] shadow', err); }
  }
  /** Everything picked up goes back where it started. */
  resetGrabs() { for (const e of this.parts.values()) { if (e.grab) { e.grab = null; this._write(e.members, null); } this._updateShadow(e); } }

  // ── Exploded view: every part flies out along its own way, one after another ──
  _objectFrame() {
    if (this._frame) return this._frame;
    const r = this.rest, n = r.count, st = Math.max(1, Math.floor(n / 50000)), c = [0, 0, 0], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let k = 0;
    // deleted splats stay in the mesh (hidden) so indices match the editor: they don't count
    const S = globalThis.S, gone = S?.alive?.length === n ? (i) => !S.alive[i] : (i) => r.opacity?.[i] < 0.004;
    for (let i = 0; i < n; i += st) { if (gone(i)) continue; k++; for (let a = 0; a < 3; a++) { const v = r.positions[i * 3 + a]; c[a] += v; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; } }
    if (!k) { for (let i = 0; i < n; i += st, k++) for (let a = 0; a < 3; a++) { const v = r.positions[i * 3 + a]; c[a] += v; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; } }
    return (this._frame = { c: c.map(v => v / Math.max(1, k)), size: Math.max(...hi.map((v, a) => v - lo[a])) || 1 });
  }
  /** Which way and how far a part goes when fully exploded. */
  explodeVector(e) {
    const f = this._objectFrame(), ex = e.part.explode || {};
    let dir = ex.dir;
    if (!dir) {
      const m = e.members, r = this.rest, pc = [0, 0, 0];
      const st = Math.max(1, Math.floor(m.length / 4000)); let k = 0;
      for (let j = 0; j < m.length; j += st, k++) for (let a = 0; a < 3; a++) pc[a] += r.positions[m[j] * 3 + a];
      const d = pc.map((v, a) => v / Math.max(1, k) - f.c[a]), l = Math.hypot(...d);
      dir = l > f.size * 0.02 ? d.map(v => v / l) : [0, 1, 0];
    }
    const dist = (ex.dist ?? 0.35) * f.size * (this.explodeSpread ?? 1);
    return dir.map(v => v * dist);
  }
  _explodeOffset(e) {
    if (!this.explodeT || e.part.motion.type === 'pick') return null;
    const list = this._explodeOrder || (this._explodeOrder = [...this.parts.values()].filter(x => x.part.motion.type !== 'pick'));
    const i = Math.max(0, list.indexOf(e)), n = list.length, stagger = n > 1 ? 0.5 / (n - 1) : 0;
    // staggered: each part starts a little after the one before
    const k = Math.min(1, Math.max(0, (this.explodeT * (1 + stagger * (n - 1)) - stagger * i)));
    const ease = 1 - Math.pow(1 - k, 3);
    return this.explodeVector(e).map(v => v * ease);
  }
  get exploded() { return this.explodeT > 0.5; }
  /** Explode (1), assemble (0) or 'toggle', animated. */
  explode(to = 'toggle', { duration = 1.4, spread = null } = {}) {
    if (spread != null) this.explodeSpread = spread;
    const target = to === 'toggle' ? (this.explodeT > 0.5 ? 0 : 1) : (to === 'open' || to === 1 || to === true ? 1 : 0);
    cancelAnimationFrame(this._explodeRaf || 0);
    this._explodeOrder = null;
    const from = this.explodeT || 0, t0 = performance.now(), dur = duration * 1000 * Math.max(0.2, Math.abs(target - from));
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:explode', { detail: { mesh: this.mesh, to: target ? 'exploded' : 'assembled' } }));
    return new Promise((resolve) => {
      const step = (now) => {
        const k = Math.min(1, (now - t0) / Math.max(1, dur));
        this.explodeT = from + (target - from) * (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
        for (const e of this.parts.values()) if (e.part.motion.type !== 'pick') this._writePart(e);
        globalThis.dispatchEvent?.(new CustomEvent('fumoca:partFrame', { detail: { mesh: this.mesh } }));
        if (k < 1) this._explodeRaf = requestAnimationFrame(step);
        else { this.explodeT = target; for (const e of this.parts.values()) if (e.part.motion.type !== 'pick') this._writePart(e); resolve(true); }
      };
      this._explodeRaf = requestAnimationFrame(step);
    });
  }
  /** Put the explode at a fraction immediately (Studio slider). */
  setExplode(t, spread = null) {
    if (spread != null) this.explodeSpread = spread;
    this.explodeT = Math.max(0, Math.min(1, t)); this._explodeOrder = null;
    for (const e of this.parts.values()) if (e.part.motion.type !== 'pick') this._writePart(e);
  }

  /** Parts that are (partly) open: their splats and turn — for relighting. */
  openTransforms() {
    const out = [];
    for (const e of this.parts.values()) if (e.t > 1e-4) out.push({ members: e.members, q: partTransform(e.part, e.t).q });
    return out;
  }
  get moving() { return this.anims.size > 0; }

  /** Animate to open (1), closed (0) or 'toggle'. Resolves when it arrives. */
  run(id, to = 'toggle', { by = 'auto', single = false } = {}) {
    const e = this.parts.get(id);
    if (!e) return Promise.resolve(false);
    e.live = null;   // a lace held by hand goes back to its recorded fall
    if (e.part.motion.type === 'grab') { this.setGrabOffset(id, null); return Promise.resolve(true); }   // a hotspot on it: put it back
    const target = to === 'toggle' ? (e.part.spin || e.part.sway ? (e.spinOn ? 0 : 1) : (e.t > 0.5 ? 0 : 1)) : (to === 'open' || to === 1 || to === true ? 1 : 0);
    // locked: a little rattle instead (Studio still plays it)
    if (e.part.locked && !e.unlocked && target === 1 && by !== 'studio') return this._rattle(e, by);
    // part of a sequence (suitcase: zip → clasps → lid): play the whole sequence
    if (e.part.group && !single) return this.runSequence(e.part.group, target ? 'open' : 'close', { by });
    // a press (perfume nozzle, button): goes down and springs back by itself
    if (e.part.springBack && target === 1 && !this._pressing?.has(id)) {
      (this._pressing ||= new Set()).add(id);
      return this.run(id, 'open', { by, single: true }).then(() => new Promise(r => setTimeout(r, 120))).then(() => this.run(id, 'close', { by, single: true })).finally(() => this._pressing.delete(id));
    }
    // a propeller: on = spins up and keeps turning, off = spins down to rest
    if (e.part.spin) return this._spin(e, target, by);
    if (e.part.sway) return this._sway(e, target, by);
    cancelAnimationFrame(this.anims.get(id) || 0);
    const from = e.t, curve = e.part.motion.curve;
    // a recorded opening plays at its own pace (closing plays it backwards); from half-way, the ease takes over
    const acted = curve && (from <= 1e-3 || from >= 1 - 1e-3) && Math.abs(target - from) > 0.5;
    const dur = acted ? curve.duration * 1000 : e.part.motion.duration * 1000 * Math.max(0.15, Math.abs(target - from));
    const ease = EASE[e.part.motion.ease];
    const t0 = performance.now();
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partMove', { detail: { id, to: target ? 'open' : 'closed', by, part: e.part, mesh: this.mesh, THREE: this.THREE, from, duration: dur / 1000 } }));
    return new Promise((resolve) => {
      const step = (now) => {
        const k = Math.min(1, (now - t0) / Math.max(1, dur));
        e.t = acted ? curveAt(curve, target ? k : 1 - k) : from + (target - from) * ease(k);
        this._writePart(e);
        globalThis.dispatchEvent?.(new CustomEvent('fumoca:partFrame', { detail: { mesh: this.mesh } }));
        if (k < 1) this.anims.set(id, requestAnimationFrame(step));
        else {
          e.t = target; this._writePart(e); this.anims.delete(id);
          globalThis.dispatchEvent?.(new CustomEvent('fumoca:partSettled', { detail: { mesh: this.mesh, id } }));
          resolve(true);
        }
      };
      this.anims.set(id, requestAnimationFrame(step));
    });
  }

  /** Lock or unlock a part for visitors ('toggle' flips it). */
  setLocked(id, to = 'toggle') {
    const e = this.parts.get(id); if (!e) return false;
    const locked = to === 'toggle' ? !(e.part.locked && !e.unlocked) : (to === 'lock' || to === true);
    e.unlocked = !locked;
    if (locked && !e.part.locked) e.part = { ...e.part, locked: true };
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partLock', { detail: { id, locked } }));
    return true;
  }
  _rattle(e, by) {
    const id = e.part.id, t0 = performance.now(), base = e.t;
    cancelAnimationFrame(this.anims.get(id) || 0);
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partLocked', { detail: { id, by, name: e.part.name } }));
    return new Promise((resolve) => {
      const step = (now) => {
        const k = (now - t0) / 420;
        e.t = k >= 1 ? base : base + Math.sin(k * Math.PI * 6) * 0.025 * (1 - k);
        this._writePart(e);
        if (k < 1) this.anims.set(id, requestAnimationFrame(step)); else { this.anims.delete(id); resolve(false); }
      };
      this.anims.set(id, requestAnimationFrame(step));
    });
  }

  /** Swing back and forth while on (a dangling lace, a cable, a pendulum); settles when off. */
  _sway(e, on, by) {
    const id = e.part.id;
    cancelAnimationFrame(this.anims.get(id) || 0);
    e.spinOn = !!on;
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partMove', { detail: { id, to: on ? 'open' : 'closed', by, part: e.part, mesh: this.mesh, THREE: this.THREE, from: e.t, duration: 1 } }));
    e.amp ||= 0; e.phase ||= 0;
    let last = performance.now();
    return new Promise((resolve) => {
      const step = (now) => {
        const dt = Math.min(0.05, (now - last) / 1000); last = now;
        e.amp += ((e.spinOn ? 1 : 0) - e.amp) * Math.min(1, dt * (e.spinOn ? 2 : 0.9));
        e.phase += dt * 2 * Math.PI * e.part.sway;
        // a little second wave on top, so it moves like a lace, not a stiff rod
        e.t = e.amp * (Math.sin(e.phase) * 0.85 + Math.sin(e.phase * 2.3 + 1) * 0.15);
        this._writePart(e);
        globalThis.dispatchEvent?.(new CustomEvent('fumoca:partFrame', { detail: { mesh: this.mesh } }));
        if (!e.spinOn && e.amp < 0.01) { e.amp = 0; e.t = 0; this._writePart(e); this.anims.delete(id); resolve(true); return; }
        this.anims.set(id, requestAnimationFrame(step));
      };
      this.anims.set(id, requestAnimationFrame(step));
      if (on) setTimeout(() => resolve(true), 50);
    });
  }

  _spin(e, on, by) {
    const id = e.part.id;
    cancelAnimationFrame(this.anims.get(id) || 0);
    e.spinOn = !!on;
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partMove', { detail: { id, to: on ? 'open' : 'closed', by, part: e.part, mesh: this.mesh, THREE: this.THREE, from: e.t, duration: 1 } }));
    // one turn of the part's angle is one revolution (angle 360°): t runs round 0 → 1
    const revPerSec = e.part.spin / 60, perT = Math.abs(e.part.motion.angle) / 360 || 1;
    e.spinSpeed ||= 0;
    let last = performance.now();
    return new Promise((resolve) => {
      const step = (now) => {
        const dt = Math.min(0.05, (now - last) / 1000); last = now;
        const want = e.spinOn ? revPerSec : 0;
        e.spinSpeed += (want - e.spinSpeed) * Math.min(1, dt * (e.spinOn ? 1.6 : 1.1));   // spins up, coasts down
        e.t = (e.t + e.spinSpeed * dt / perT) % 1;
        this._writePart(e);
        globalThis.dispatchEvent?.(new CustomEvent('fumoca:partFrame', { detail: { mesh: this.mesh } }));
        if (!e.spinOn && e.spinSpeed < 0.02) { e.spinSpeed = 0; this.anims.delete(id); resolve(true); return; }
        this.anims.set(id, requestAnimationFrame(step));
        if (e.spinOn && e.spinSpeed > revPerSec * 0.9 && !e._spinUp) { e._spinUp = true; resolve(true); }
      };
      e._spinUp = false;
      this.anims.set(id, requestAnimationFrame(step));
    });
  }

  /**
   * One step of a product (a hotspot on the perfume's nozzle): earlier steps
   * happen first if they haven't yet (cap off, then spray), later steps are
   * left alone. Closing a step closes the steps after it first, in reverse.
   */
  async runStep(id, { by = 'auto' } = {}) {
    const e = this.parts.get(id);
    if (!e) return false;
    if (!e.part.group) return this.run(id, 'toggle', { by });
    const g = e.part.group;
    if ((this._stepping ||= new Set()).has(g)) return false;
    this._stepping.add(g);
    try {
      const list = [...this.parts.values()].filter(x => x.part.group === g).sort((a, b) => a.part.order - b.part.order);
      const i = list.indexOf(e);
      const opening = e.part.springBack || e.t <= 0.5;
      if (opening) {
        // earlier steps first; pieces at the same step (several chicken pieces, slices) don't wait for each other
        for (const x of list.slice(0, i)) if (x.part.order < e.part.order && !x.part.springBack && x.t < 0.5) { await this.run(x.part.id, 'open', { by, single: true }); await new Promise(r => setTimeout(r, 90)); }
        await this.run(id, 'open', { by, single: true });
      } else {
        for (const x of list.slice(i + 1).reverse()) if (x.part.order > e.part.order && !x.part.springBack && x.t > 0.5) { await this.run(x.part.id, 'close', { by, single: true }); await new Promise(r => setTimeout(r, 90)); }
        await this.run(id, 'close', { by, single: true });
      }
      return true;
    } finally { this._stepping.delete(g); }
  }

  closeAll() { return Promise.all([...this.parts.keys()].map(id => this.run(id, 'close', { single: true }))); }

  /** Parts sharing a group play in order to open, in reverse to close. */
  async runSequence(group, to = 'toggle', { by = 'auto' } = {}) {
    const list = [...this.parts.values()].filter(e => e.part.group === group).sort((a, b) => a.part.order - b.part.order);
    if (!list.length) return false;
    const open = to === 'toggle' ? !list.some(e => e.t > 0.5) : (to === 'open' || to === 1 || to === true);
    if (this._seq?.get(group)) return false;   // already playing
    (this._seq ||= new Map()).set(group, true);
    try {
      for (const e of open ? list : list.slice().reverse()) {
        if (e.part.springBack && !open) continue;
        await this.run(e.part.id, open ? 'open' : 'close', { by, single: true });
        await new Promise(r => setTimeout(r, 90));
      }
    } finally { this._seq.delete(group); }
    return true;
  }

  /** After an in-place edit: new geometry, parts re-found in their boxes. */
  refreshGeometry() {
    if (this.anims.size || this.explodeT || [...this.parts.values()].some(e => e.t || e.grab)) return false;   // not while a part is open or exploded
    if (!refreshRestGeometry(this.rest, this.mesh)) return false;
    this.posed = Float32Array.from(this.rest.positions);
    for (const e of this.parts.values()) e.areaKey = null;   // geometry changed: re-find members
    this.setParts([...this.parts.values()].map(e => e.part));
    return true;
  }

  dispose() {
    this.stopAutoplay?.();
    for (const id of this.anims.keys()) cancelAnimationFrame(this.anims.get(id));
    cancelAnimationFrame(this._explodeRaf || 0); this.explodeT = 0;
    for (const e of this.parts.values()) { if (e.t || e.part.motion.type !== 'pick') { this._write(e.members, null); if (e.strands) this._writeStrands(e, 0); } e.utensil?.parent?.remove(e.utensil); e.shadow?.dispose(); e.shadow = null; }
    globalThis.removeEventListener?.('fumoca:lightingApplied', this._onLit);
  }
}

/** Public viewer: moving parts saved in Studio, driven by hotspots. */
export async function restorePartsOnViewer(THREE, mesh, saved) {
  const parts = normalizeParts(saved);
  if (!parts.length || !mesh) return null;
  if (mesh.initialized) await mesh.initialized;
  const a = new PartAnimator(THREE, mesh, parts);
  a.stopAutoplay = startPartAutoplay(a);
  return a;
}

/**
 * Parts set to play on their own: open once, or keep opening and closing
 * (a bin lid, a pot lid, a laptop…). A visitor's click takes over that part.
 * Returns a stop function.
 */
export function startPartAutoplay(animator, { only = null } = {}) {
  let stopped = false;
  const timers = [];
  const wait = (s) => new Promise(r => timers.push(setTimeout(r, s * 1000)));
  const taken = new Set();
  const onMove = (e) => { if (e.detail?.by === 'visitor') taken.add(e.detail.id); };
  globalThis.addEventListener?.('fumoca:partMove', onMove);
  for (const e of animator.parts.values()) {
    const p = e.part;
    if (p.autoplay === 'none' || (only && !only.includes(p.id))) continue;
    (async () => {
      await wait(p.delay + 0.6);
      do {
        if (stopped || taken.has(p.id)) return;
        await animator.run(p.id, 'open');
        if (p.autoplay === 'once' || stopped || taken.has(p.id)) return;
        await wait(p.hold);
        if (stopped || taken.has(p.id)) return;
        await animator.run(p.id, 'close');
        await wait(p.hold);
      } while (!stopped);
    })();
  }
  return () => { stopped = true; timers.forEach(clearTimeout); globalThis.removeEventListener?.('fumoca:partMove', onMove); };
}
