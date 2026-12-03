import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Minimal browser globals for the composer module.
const events = [];
globalThis.window = {
  location: { search: '', origin: 'https://fumoca.co.za' },
  dispatchEvent: (e) => { events.push(e); return true; },
};
globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };

const { normalizeReveal, REVEAL_SHAPES } = await import('../js/modules/poster-composer.js');
const { holeOutline, maskSvg, detailSvg, coverBackground, rng } = await import('../js/modules/poster-reveal.js');
const P = globalThis.window.FumocaPoster;

// ── Looks own their framing; restoring keeps the user's placement ──
P.setPreset('product');
P.updateComposition({ object: { x: 0.9, y: 0.1, scale: 2 } });
P.setPreset('newspaper', { reframe: true });
let st = P.getState();
assert.equal(st.composition.look, 'newspaper');
assert.deepEqual([st.composition.object.x, st.composition.object.y, st.composition.object.scale], [0.34, 0.52, 0.62], 'newspaper frames the scan its own way');
assert.equal(st.composition.subjects[0].x, 0.34, 'main subject follows the look');
P.setPreset('tabloid', { reframe: true });
st = P.getState();
assert.equal(st.composition.look, 'tabloid');
assert.deepEqual([st.composition.object.x, st.composition.object.y], [0.62, 0.6], 'the next look replaces the framing');
P.updateComposition({ object: { x: 0.2, y: 0.3 } });
P.setPreset('tabloid');   // restore path: no reframe
assert.equal(P.getState().composition.object.x, 0.2, 'restoring a saved poster keeps the user placement');
P.updateComposition({ look: null });
assert.equal(P.getState().composition.look, null);
P.updateComposition({ look: 'not-a-look' });
assert.equal(P.getState().composition.look, null, 'unknown look rejected');

// ── Reveal model ──
assert.deepEqual(REVEAL_SHAPES, ['none', 'crack', 'glass', 'tear', 'scar', 'patch', 'hole']);
assert.equal(normalizeReveal({ shape: 'lava' }).shape, 'none');
assert.equal(normalizeReveal({ shape: 'glass', size: 9, x: -3 }).size, 1.4);
assert.equal(normalizeReveal({ shape: 'glass', x: -3 }).x, 0);
assert.equal(normalizeReveal({ color: 'red;background:url(x)' }).color, '#1b1d22', 'colour must be #rrggbb');
P.updateComposition({ reveal: { shape: 'crack', cover: 'wall', seed: 42 } });
assert.equal(P.getState().composition.reveal.shape, 'crack');
P.updateComposition({ reveal: { size: 0.8 } });
assert.equal(P.getState().composition.reveal.shape, 'crack', 'partial updates keep the shape');
assert.equal(P.getState().composition.reveal.size, 0.8);
assert.equal(P.getLayout(800, 1000).reveal.shape, 'crack', 'layout carries the reveal to the renderer');
P.setPreset('polaroid', { reframe: true });
assert.equal(P.getState().composition.reveal.shape, 'crack', 'a reveal survives a look change');
P.updateComposition({ reveal: null });
assert.equal(P.getState().composition.reveal.shape, 'none');

// ── Reveal geometry ──
const a = rng(5), b = rng(5);
assert.equal(a(), b(), 'deterministic');
for (const shape of REVEAL_SHAPES.slice(1)) {
  const r = normalizeReveal({ shape, seed: 11, x: 0.5, y: 0.5, size: 0.5 });
  const { hole, cx, cy } = holeOutline(r, 800, 1000);
  assert.ok(hole.length >= 9, `${shape} has an outline`);
  assert.ok(hole.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)));
  const meanX = hole.reduce((s, p) => s + p[0], 0) / hole.length;
  assert.ok(Math.abs(meanX - cx) < 120 && Math.abs(cy - 500) < 1, `${shape} centred on its position`);
  const mask = maskSvg(r, 800, 1000);
  assert.match(mask, /fill-rule="evenodd"/, 'the hole is cut out of the cover');
  assert.doesNotMatch(mask, /NaN|undefined/);
  const detail = detailSvg(r, 800, 1000);
  assert.match(detail, /^<svg /);
  assert.doesNotMatch(detail, /NaN|undefined|<script|on\w+=/i, `${shape} detail is plain, safe SVG`);
  assert.deepEqual(holeOutline(r, 800, 1000).hole, hole, 'same seed, same shape on every device');
}
assert.equal(detailSvg({ shape: 'none' }, 100, 100), '');
// moving it moves it
const left = holeOutline(normalizeReveal({ shape: 'hole', x: 0.2 }), 1000, 1000).cx;
assert.equal(left, 200);
// cover styles
assert.equal(coverBackground({ cover: 'poster' }, { type: 'solid', value: '#123456' }).background, '#123456');
assert.match(coverBackground({ cover: 'glass' }).background, /linear-gradient/);
assert.equal(coverBackground({ cover: 'color', color: '#ff0000' }).background, '#ff0000');
assert.doesNotMatch(coverBackground({ cover: 'color', color: 'url(javascript:x)' }).background, /url\(|:/);

// ── Present tab wiring: looks and review video no longer share data-layout ──
const tab = await readFile(new URL('../js/modules/present-tab.js', import.meta.url), 'utf8');
assert.doesNotMatch(tab, /data-layout=/, 'no shared data-layout buttons (a look click used to switch the video, and video Off turned on a Product poster)');
assert.match(tab, /data-poster-look="none"/, 'a look can be removed completely');
assert.match(tab, /closest\('\[data-video-layout\]'\)/);
assert.match(tab, /closest\?\.\('\[data-poster-look\]'\)/);
for (const s of ['crack', 'glass', 'tear', 'scar', 'patch', 'hole']) assert.match(tab, new RegExp(`data-reveal-shape="${s}"`));
const mag = await readFile(new URL('../js/modules/present-magazine-text.js', import.meta.url), 'utf8');
assert.match(mag, /export function applyPreset\(name\) \{\n  clearLookText\(\);/, 'a new look replaces only look text, never the user\'s own');

console.log('poster looks + reveal tests: all checks passed');
