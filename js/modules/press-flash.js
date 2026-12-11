/**
 * FUMOCA Press Flash
 * ══════════════════════════════════════════════════════════════════════════
 * A burst of light at a point on the scan, for hotspots that act like real
 * buttons: press a camera's shutter and its flash fires, press a lamp's
 * switch and the room lights up for a beat.
 *
 * No GPU work and no AI: the burst is two DOM layers (a glow centred on the
 * pressed spot and a soft wash over the whole view) plus a brief brightness
 * lift on the WebGL canvas, all driven by the Web Animations API, so it works
 * the same in Studio, the public viewer and embeds, on any renderer.
 *
 * Safety: repeated presses are rate-limited (FLASH_COOLDOWN_MS) so nobody can
 * turn a button into a strobe, and visitors who ask their system for reduced
 * motion get a much softer glow with no full-view wash.
 *
 * The pure helpers (normalizeFlash, flashPlan, canFlash) have no DOM access
 * and are unit-tested in tests/anim-press-flash.test.mjs.
 * ══════════════════════════════════════════════════════════════════════════
 */

export const FLASH_DEFAULTS = Object.freeze({ color: '#ffffff', strength: 0.9, durationMs: 420 });
export const FLASH_COOLDOWN_MS = 250;

const HEX = /^#[0-9a-f]{6}$/i;

function clamp(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

/** Clean up author-supplied flash settings (stored on hotspots, so untrusted). */
export function normalizeFlash(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  return {
    color: HEX.test(String(o.color || '')) ? String(o.color).toLowerCase() : FLASH_DEFAULTS.color,
    strength: clamp(o.strength, 0.05, 1, FLASH_DEFAULTS.strength),
    durationMs: Math.round(clamp(o.durationMs, 120, 2000, FLASH_DEFAULTS.durationMs)),
  };
}

/** `#rrggbb` + alpha → `rgba(...)` for gradient stops. */
export function hexToRgba(hex, alpha = 1) {
  const h = HEX.test(String(hex || '')) ? String(hex) : FLASH_DEFAULTS.color;
  const r = parseInt(h.slice(1, 3), 16), g = parseInt(h.slice(3, 5), 16), b = parseInt(h.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha))})`;
}

/**
 * Work out the keyframes for one flash. A real camera flash is a near-instant
 * spike with a slower falloff, so the peak sits at 8% of the duration.
 */
export function flashPlan(opts = {}, { reducedMotion = false } = {}) {
  const f = normalizeFlash(opts);
  const peak = reducedMotion ? f.strength * 0.35 : f.strength;
  const durationMs = reducedMotion ? Math.max(f.durationMs, 600) : f.durationMs;
  const spike = (top) => [
    { opacity: 0, offset: 0 },
    { opacity: top, offset: 0.08 },
    { opacity: top * 0.35, offset: 0.35 },
    { opacity: 0, offset: 1 },
  ];
  return {
    color: f.color,
    durationMs,
    glow: spike(peak),
    // Reduced motion: no full-view wash, only the local glow.
    wash: reducedMotion ? null : spike(peak * 0.55),
    brightness: reducedMotion ? 1 + peak * 0.25 : 1 + peak * 1.1,
  };
}

/** True when enough time has passed since the last flash. */
export function canFlash(now, last, cooldownMs = FLASH_COOLDOWN_MS) {
  if (!Number.isFinite(last)) return true;
  return now - last >= cooldownMs;
}

let _lastFlashAt = -Infinity;

function _prefersReducedMotion() {
  try { return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches; } catch (_) { return false; }
}

function _findViewCanvas() {
  const gl = window.renderer?.domElement || window._fumocaGlRenderer?.domElement;
  if (gl?.tagName === 'CANVAS' && gl.isConnected) return gl;
  return document.getElementById('fumocaWebGLCanvas')
    || document.querySelector('#viewport canvas')
    || document.querySelector('#stageHost canvas')
    || document.querySelector('#stage canvas')
    || document.querySelector('canvas');
}

function _layer(css) {
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  el.className = 'fumoca-press-flash';
  el.style.cssText = 'position:fixed;pointer-events:none;z-index:9000;opacity:0;mix-blend-mode:screen;' + css;
  document.body.appendChild(el);
  return el;
}

/**
 * Fire a flash. `point` is in client (viewport) pixels; without one the burst
 * comes from the middle of the 3D view. Returns a Promise that resolves when
 * the flash has faded, or false if it was skipped (cooldown, no DOM).
 */
export function playFlash(opts = {}, point = null) {
  if (typeof document === 'undefined' || !document.body) return Promise.resolve(false);
  const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  if (!canFlash(now, _lastFlashAt)) return Promise.resolve(false);
  _lastFlashAt = now;

  const plan = flashPlan(opts, { reducedMotion: _prefersReducedMotion() });
  const canvas = _findViewCanvas();
  const rect = canvas?.getBoundingClientRect?.();
  let x = Number(point?.x), y = Number(point?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
    y = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
  }
  const radius = Math.max(window.innerWidth, window.innerHeight) * 0.55;
  const timing = { duration: plan.durationMs, easing: 'ease-out', fill: 'forwards' };
  const done = [];

  const glow = _layer(
    `left:${x - radius}px;top:${y - radius}px;width:${radius * 2}px;height:${radius * 2}px;border-radius:50%;` +
    `background:radial-gradient(circle, ${hexToRgba(plan.color, 1)} 0%, ${hexToRgba(plan.color, 0.85)} 6%, ` +
    `${hexToRgba(plan.color, 0.35)} 22%, ${hexToRgba(plan.color, 0)} 62%);`
  );
  glow.dataset.flash = 'glow';
  done.push(glow.animate(plan.glow, timing).finished.catch(() => {}).then(() => glow.remove()));

  if (plan.wash) {
    const wash = _layer(`inset:0;background:${hexToRgba(plan.color, 1)};`);
    wash.dataset.flash = 'wash';
    done.push(wash.animate(plan.wash, timing).finished.catch(() => {}).then(() => wash.remove()));
  }

  // Light the scan itself for a beat, on top of whatever filter it already has.
  if (canvas?.animate) {
    let base = '';
    try { base = getComputedStyle(canvas).filter; } catch (_) {}
    if (!base || base === 'none') base = '';
    const lit = `${base} brightness(${plan.brightness.toFixed(3)})`.trim();
    const rest = base || 'none';
    done.push(canvas.animate(
      [{ filter: rest, offset: 0 }, { filter: lit, offset: 0.08 }, { filter: rest, offset: 1 }],
      { duration: plan.durationMs, easing: 'ease-out' },
    ).finished.catch(() => {}));
  }

  window.dispatchEvent?.(new CustomEvent('fumoca:flash', { detail: { x, y, color: plan.color } }));
  return Promise.all(done).then(() => true);
}

/** Test hook: forget the last flash time. */
export function _resetFlashCooldown() { _lastFlashAt = -Infinity; }

if (typeof window !== 'undefined') {
  window.FumocaPressFlash = { playFlash, normalizeFlash, flashPlan };
}

export default { playFlash, normalizeFlash, flashPlan, canFlash, hexToRgba, FLASH_DEFAULTS, FLASH_COOLDOWN_MS };
