/**
 * Game controls: put the scene's actions wherever you want them, like a game.
 *
 * Each control fires one thing — a moving part (open / close / step), any
 * hotspot (so whole sequences, sounds, effects, screens), the exploded view,
 * or "put everything back" — and is triggered by any of:
 *   • a button on the screen, placed anywhere (drag it in Studio)
 *   • a key (E, Space, 1…)
 *   • tapping the part itself on the scan (no marker needed)
 * Works in Studio (test play) and on the published page / embeds.
 */
import { partTransform } from './part-animator.js';

const ICONS = ['👆', '🚪', '🎁', '🍗', '🍕', '🍬', '🛍️', '📦', '🔓', '🔥', '💨', '🎮', '⭐', '▶️', '🔁'];
export const CONTROL_ICONS = ICONS;

const clamp01 = (v, d) => (Number.isFinite(+v) ? Math.max(0, Math.min(1, +v)) : d);
const str = (v, n = 60) => String(v ?? '').slice(0, n);

/** Saved form: tidy and safe. */
export function normalizeControls(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 40).map((c, i) => {
    const t = c?.target || {};
    const type = ['part', 'hotspot', 'explode', 'reset'].includes(t.type) ? t.type : 'part';
    return {
      id: str(c?.id || 'ctl' + i, 40),
      label: str(c?.label || 'Open', 40),
      icon: str(c?.icon || '👆', 8),
      button: c?.button !== false,
      x: clamp01(c?.x, 0.85), y: clamp01(c?.y, 0.8 - (i % 5) * 0.1),
      key: str(c?.key || '', 12),
      tap: !!c?.tap,
      style: ['pill', 'round', 'ghost'].includes(c?.style) ? c.style : 'pill',
      target: { type, id: str(t.id || '', 80), to: ['open', 'close', 'toggle', 'step'].includes(t.to) ? t.to : 'toggle' },
    };
  }).filter(c => c.target.type !== 'part' && c.target.type !== 'hotspot' ? true : !!c.target.id);
}

/** Fire one control's target. */
export function fireTarget(target, { parts = globalThis.FumocaParts, hotspots = globalThis.FumocaHotspotPro, animator = null } = {}) {
  if (!target) return false;
  switch (target.type) {
    case 'part':
      if (!parts) return false;
      if (target.to === 'step' && parts.runStep) return parts.runStep(target.id), true;
      return parts.run?.(target.id, target.to || 'toggle'), true;
    case 'hotspot': return !!hotspots?.activate?.(target.id);
    case 'explode': return parts?.explode?.('toggle'), true;
    case 'reset': {
      const a = animator || globalThis._fumocaPartAnimator;
      for (const p of parts?.list?.() || []) parts.run?.(p.id, 'close');
      a?.resetGrabs?.();
      if (a?.explodeT) parts?.explode?.('close');
      return true;
    }
  }
  return false;
}

const keyName = (e) => (e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key);

/**
 * Run the controls on a page. opts: { dom (the 3D canvas), camera(), mesh(), animator(),
 * editable (drag buttons to place them), onMove(id, x, y), onFire(control) }.
 */
export function startControls(THREE, list, opts = {}) {
  const dom = opts.dom; if (!dom) return null;
  let controls = normalizeControls(list), editable = !!opts.editable, playing = opts.playing !== false, dragging = null;
  const host = dom.parentElement || document.body;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  const layer = document.createElement('div');
  layer.className = 'fumoca-game-controls';
  Object.assign(layer.style, { position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '40' });
  host.appendChild(layer);
  const style = document.createElement('style');
  style.textContent = `.fumoca-game-controls button{position:absolute;transform:translate(-50%,-50%);pointer-events:auto;font:600 14px system-ui,-apple-system,sans-serif;color:#fff;border:1px solid rgba(255,255,255,.28);background:rgba(10,12,18,.62);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border-radius:999px;padding:11px 18px;display:flex;gap:8px;align-items:center;cursor:pointer;box-shadow:0 6px 22px rgba(0,0,0,.35);touch-action:none;user-select:none;transition:transform .12s}
.fumoca-game-controls button:active{transform:translate(-50%,-50%) scale(.94)}
.fumoca-game-controls button.round{width:64px;height:64px;padding:0;justify-content:center;font-size:26px}
.fumoca-game-controls button.round .l{display:none}
.fumoca-game-controls button.ghost{background:transparent;border-color:transparent;box-shadow:none;text-shadow:0 1px 6px rgba(0,0,0,.8)}
.fumoca-game-controls button.edit{outline:2px dashed #c8ff00;outline-offset:3px;cursor:move}
.fumoca-game-controls button .k{font:700 10px ui-monospace,monospace;opacity:.75;border:1px solid rgba(255,255,255,.35);border-radius:5px;padding:1px 5px}
.fumoca-game-controls button.fired{transform:translate(-50%,-50%) scale(1.12);background:rgba(200,255,0,.35)}`;
  layer.appendChild(style);

  const fire = (c, el, always = false) => {
    if (!playing && !always) return;
    fireTarget(c.target, { animator: opts.animator?.() });
    opts.onFire?.(c);
    const b = el || layer.querySelector(`[data-ctl="${CSS.escape(c.id)}"]`);
    if (b) { b.classList.add('fired'); setTimeout(() => b.classList.remove('fired'), 180); }
  };

  function render() {
    layer.querySelectorAll('button').forEach(b => b.remove());
    for (const c of controls) {
      if (!c.button) continue;
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.ctl = c.id; b.className = c.style + (editable ? ' edit' : '');
      b.style.left = (c.x * 100) + '%'; b.style.top = (c.y * 100) + '%';
      b.title = c.label + (c.key ? ` (${c.key})` : '');
      b.innerHTML = '<span class="i"></span><span class="l"></span>' + (c.key ? '<span class="k"></span>' : '');
      b.querySelector('.i').textContent = c.icon; b.querySelector('.l').textContent = c.label;
      if (c.key) b.querySelector('.k').textContent = c.key;
      b.addEventListener('pointerdown', (e) => {
        e.stopPropagation(); e.preventDefault();
        if (!editable) { fire(c, b, true); return; }
        const r = host.getBoundingClientRect();
        dragging = { c, b, moved: false, ox: e.clientX, oy: e.clientY, r };
        b.setPointerCapture?.(e.pointerId);
      });
      b.addEventListener('pointermove', (e) => {
        if (!dragging || dragging.b !== b) return;
        if (Math.hypot(e.clientX - dragging.ox, e.clientY - dragging.oy) > 4) dragging.moved = true;
        if (!dragging.moved) return;
        const r = dragging.r;
        c.x = Math.max(0.03, Math.min(0.97, (e.clientX - r.left) / r.width));
        c.y = Math.max(0.04, Math.min(0.96, (e.clientY - r.top) / r.height));
        b.style.left = (c.x * 100) + '%'; b.style.top = (c.y * 100) + '%';
      });
      b.addEventListener('pointerup', () => {
        if (!dragging || dragging.b !== b) return;
        const moved = dragging.moved; dragging = null;
        if (moved) opts.onMove?.(c.id, c.x, c.y); else fire(c, b, true);   // a click in arrange mode still tests it
      });
      layer.appendChild(b);
    }
  }

  // keys
  const onKey = (e) => {
    const t = document.activeElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const k = keyName(e), c = controls.find(x => x.key && x.key.toUpperCase() === k.toUpperCase());
    if (!c || !playing) return;
    e.preventDefault(); fire(c);
  };
  window.addEventListener('keydown', onKey);

  // tap the part itself: the nearest part under the finger (a few pixels around), front-most wins
  const v = THREE ? new THREE.Vector3() : null;
  let down = null;
  const onDown = (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; };
  const onUp = (e) => {
    if (!down || !v) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), long = performance.now() - down.t;
    down = null;
    if (moved > 6 || long > 600 || !playing) return;   // that was a drag / orbit
    const taps = controls.filter(c => c.tap && c.target.type === 'part');
    if (!taps.length) return;
    const a = opts.animator?.(), mesh = opts.mesh?.(), cam = opts.camera?.();
    if (!a || !mesh || !cam) return;
    const r = dom.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    const pos = a.rest?.positions; if (!pos) return;
    mesh.updateMatrixWorld?.(true);
    let best = null;
    for (const c of taps) {
      const ent = a.parts?.get?.(c.target.id); if (!ent) continue;
      const m = ent.members, step = Math.max(1, Math.floor(m.length / 600));
      // where it is now (opened, curled, picked up), not where it was scanned
      let T = null; try { T = ent.t ? partTransform(ent.part, ent.t) : null; } catch { T = null; }
      const g = ent.grab;
      for (let j = 0; j < m.length; j += step) {
        const i = m[j];
        let p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
        if (T?.apply) p = T.apply(p);
        if (g) p = [p[0] + g[0], p[1] + g[1], p[2] + g[2]];
        v.set(p[0], p[1], p[2]).applyMatrix4(mesh.matrixWorld);
        const depth = v.distanceTo(cam.position);
        v.project(cam); if (v.z > 1 || v.z < -1) continue;
        const sx = (v.x + 1) / 2 * r.width, sy = (1 - v.y) / 2 * r.height;
        if (Math.hypot(sx - px, sy - py) < 14 && (!best || depth < best.depth)) best = { c, depth };
      }
    }
    if (best) fire(best.c);
  };
  dom.addEventListener('pointerdown', onDown);
  dom.addEventListener('pointerup', onUp);

  render();
  return {
    set(list2) { controls = normalizeControls(list2); render(); },
    setEditable(on) { editable = !!on; render(); },
    setPlaying(on) { playing = !!on; },
    fire: (id) => { const c = controls.find(x => x.id === id); if (c) fire(c, null, true); return !!c; },
    get list() { return controls; },
    dispose() { window.removeEventListener('keydown', onKey); dom.removeEventListener('pointerdown', onDown); dom.removeEventListener('pointerup', onUp); layer.remove(); },
  };
}

/** Published page: start them once the parts (if any) are ready. */
export function startControlsOnViewer(THREE, list) {
  const dom = window._fumocaViewerRenderer?.domElement || window._fumocaPublishedSpark?.renderer?.domElement || document.querySelector('canvas');
  return startControls(THREE, list, {
    dom,
    camera: () => window._fumocaViewerCamera,
    mesh: () => window._fumocaPublishedSparkMesh,
    animator: () => window._fumocaPartAnimator,
  });
}
