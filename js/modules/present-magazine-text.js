/**
 * FUMOCA Present — Magazine Text Layer (clean layouts)
 */

import { ensureFont } from './present-fonts.js';

const FONT_STACK = {
  body:     '"Libre Baskerville","Georgia",serif',
  dateline: '"Old Standard TT","Times New Roman",serif',
  rule:     'inherit',
  cover:    '"Bebas Neue","Impact",sans-serif',
  masthead: '"Cormorant Garamond","Georgia",serif',
  kicker:   '"IBM Plex Mono","SF Mono",monospace',
  deck:     '"DM Sans",system-ui,sans-serif',
  badge:    '"DM Sans",system-ui,sans-serif',
  caption:  '"DM Sans",system-ui,sans-serif',
};

let layer = null;
let items = [];
let raf = 0;
let editing = false;
let onChange = null;
let selectedTextId = null;

function uid() {
  return 'mt_' + Math.random().toString(36).slice(2, 10);
}

function ensureLayer() {
  if (!layer) {
    layer = document.getElementById('magazineTextLayer');
    if (!layer) {
      layer = document.createElement('div');
      layer.id = 'magazineTextLayer';
      layer.className = 'mt-layer';
    }
  }
  // The Studio poster canvas is created by poster-viewport after module boot.
  // Reparent the text layer when it appears so all editorial layers share the
  // exact poster-local coordinate system, rather than the wider editor stage.
  const isStudioEditor = /\/edit(?:\.html)?\/?$/i.test(window.location.pathname);
  const viewport = isStudioEditor
    ? (document.getElementById('viewport') || document.getElementById('stageHost') || document.getElementById('stage') || document.body)
    : (document.getElementById('stageHost') || document.getElementById('stage') || document.getElementById('viewport') || document.body);
  const host = isStudioEditor
    ? (viewport.querySelector?.('[data-fumoca-poster-canvas]') || viewport)
    : viewport;
  if (layer.parentElement !== host) host.appendChild(layer);
  Object.assign(layer.style, {
    position: 'absolute', inset: '0', width: '100%', height: '100%',
    overflow: 'hidden', pointerEvents: 'none', zIndex: '20',
  });
  // Keep one stable document listener, but route every event through the
  // latest module instance. Studio can load this module through more than one
  // entrypoint/cache URL; a dataset-only guard captured the FIRST instance's
  // stale items array, so visible text could no longer be dragged.
  const runtime = window.__fumocaMagazineTextRuntime || (window.__fumocaMagazineTextRuntime = {});
  runtime.onPointerDown = (event) => {
    if (!editing || event.button !== 0) return;
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const el = event.target?.closest?.('.mt-item') || path.find(node => node?.classList?.contains?.('mt-item'));
    const activeLayer = document.getElementById('magazineTextLayer');
    if (!el || !activeLayer?.contains(el)) return;
    const item = items.find(entry => entry.id === el.dataset.id);
    if (!item || item.locked) return;
    const handle = event.target?.closest?.('[data-resize]') || path.find(node => node?.dataset?.resize);
    if (handle) { startResize(event, item, handle.dataset.resize); return; }
    selectedTextId = item.id;
    activeLayer.querySelectorAll('.mt-item').forEach(node => node.classList.toggle('mt-selected', node === el));
    startDrag(event, item, el);
  };
  if (!runtime.bound) {
    runtime.bound = true;
    document.addEventListener('pointerdown', event => {
      window.__fumocaMagazineTextRuntime?.onPointerDown?.(event);
    }, true);
  }
  return layer;
}

function getCamera() {
  return window._fumocaViewerCamera || window._fumocaViewer?.camera || window._fumocaCamera || null;
}

function getTHREE() {
  return window.THREE || null;
}

function projectWorld(wx, wy, wz) {
  const THREE = getTHREE();
  const cam = getCamera();
  if (!THREE || !cam) return null;
  try {
    cam.updateMatrixWorld?.(true);
    const v = new THREE.Vector3(+wx, +wy, +wz).project(cam);
    if (v.z > 1) return null;
    return { x: (v.x * 0.5 + 0.5) * 100, y: (-v.y * 0.5 + 0.5) * 100, depth: v.z };
  } catch {
    return null;
  }
}

function styleFor(item) {
  const kind = item.style || 'cover';
  const size = item.fontSize || (kind === 'cover' ? 64 : kind === 'masthead' ? 36 : 14);
  const color = item.color || '#F2EFE6';
  const weight = item.weight || (kind === 'cover' || kind === 'masthead' ? 400 : 600);
  const tracking = item.tracking != null ? item.tracking : kind === 'cover' ? 0.01 : 0.06;
  const opacity = item.opacity != null ? item.opacity : 1;
  const shadow =
    item.shadow === false
      ? 'none'
      : item.shadow || '0 2px 24px rgba(0,0,0,.55), 0 0 1px rgba(0,0,0,.8)';
  if (item.fontFamily) ensureFont(item.fontFamily); else if (FONT_STACK[kind]) ensureFont(FONT_STACK[kind]);
  // optional box behind the text (tabloid mastheads, price tags, stamps)
  const box = /^#[0-9a-f]{3,8}$|^rgba?\(/i.test(String(item.bg || '')) ? { background: item.bg, padding: '0.12em 0.32em', borderRadius: (item.radius ?? 0) + 'px' } : {};
  if (kind === 'body') {
    return {
      fontFamily: item.fontFamily || FONT_STACK.body, fontSize: `calc(${size}px * var(--mt-scale, 1))`, fontWeight: item.weight || 400,
      letterSpacing: `${item.tracking ?? 0}em`, color, opacity, textShadow: item.shadow ? item.shadow : 'none', textTransform: 'none',
      lineHeight: 1.42, textAlign: item.align === 'center' || item.align === 'right' ? item.align : 'justify', hyphens: 'auto',
      columnCount: Math.max(1, Math.min(4, Number(item.columns) || 1)), columnGap: '1.2em', columnRule: item.columns > 1 ? `1px solid ${item.ruleColor || 'rgba(0,0,0,.25)'}` : 'none',
      ...box,
    };
  }
  if (kind === 'rule') {
    return { height: '0', borderTop: `${Math.max(1, Number(item.thickness) || 2)}px ${item.dashed ? 'dashed' : 'solid'} ${color}`, opacity, fontSize: '0', lineHeight: 0, color: 'transparent', textShadow: 'none' };
  }
  return {
    ...box,
    fontFamily: item.fontFamily || FONT_STACK[kind] || FONT_STACK.deck,
    fontSize: `calc(${size}px * var(--mt-scale, 1))`,
    fontWeight: weight,
    letterSpacing: `${tracking}em`,
    color,
    opacity,
    textShadow: shadow,
    textTransform: item.uppercase === false ? 'none' : kind === 'cover' || kind === 'kicker' || kind === 'badge' ? 'uppercase' : 'none',
    lineHeight: kind === 'cover' ? 0.88 : kind === 'deck' ? 1.35 : 1.1,
    textAlign: item.align || 'left',
  };
}

function textAnchorTransform(align = 'center') {
  if (align === 'left') return 'translate(0, -50%)';
  if (align === 'right') return 'translate(-100%, -50%)';
  return 'translate(-50%, -50%)';
}

function itemTransform(item) { return textAnchorTransform(item.align) + ' rotate(' + (Number(item.rotation) || 0) + 'deg)'; }

function renderItem(item) {
  const el = document.createElement('div');
  el.className = `mt-item mt-${item.style || 'cover'} mt-mode-${item.mode || 'billboard'}`;
  el.dataset.id = item.id;
  el.textContent = item.style === 'rule' ? '' : (item.text || '');
  if (editing && selectedTextId === item.id) {
    el.classList.add('mt-selected');
    ['nw', 'ne', 'sw', 'se'].forEach(position => {
      const handle = document.createElement('span');
      handle.className = 'mt-resize-handle mt-resize-' + position;
      handle.dataset.resize = position;
      handle.setAttribute('aria-label', 'Resize text');
      el.appendChild(handle);
    });
  }

  Object.assign(el.style, {
    position: 'absolute',
    // Restore the saved poster-local anchor for every text item. The previous
    // renderer initialized both coordinates to zero, so freshly restored
    // public viewers silently stacked all copy at the upper-left corner.
    left: (Number(item.sx ?? 50)) + '%',
    top: (Number(item.sy ?? 30)) + '%',
    // Treat the authored X coordinate as the text alignment anchor. Left-
    // aligned cover copy starts at its X coordinate instead of extending
    // half its width to the left of the poster; centered/right copy anchor
    // on their corresponding edges.
    transform: itemTransform(item),
    pointerEvents: editing ? 'auto' : 'none',
    touchAction: editing ? 'none' : 'auto',
    // Text must wrap within the poster canvas. Previously cover/kicker items
    // defaulted to nowrap, so long headlines could paint beyond the safe frame
    // even though the viewport itself was correctly clipped.
    whiteSpace: item.wrap ? 'pre-line' : 'normal',
    overflowWrap: 'anywhere',
    wordBreak: 'normal',
    boxSizing: 'border-box',
    maxWidth: item.maxWidth || (item.style === 'deck' ? '28ch' : '42%'),
    ...(item.style === 'rule' || item.style === 'body' ? { width: item.maxWidth || '88%' } : {}),
    userSelect: 'none',
    cursor: editing ? 'move' : 'default',
    zIndex: 20 + (item.z || 0),
    transition: 'opacity .25s ease',
    ...styleFor(item),
  });
  return el;
}

function startResize(e, item, position) {
  if (!editing || item.locked) return;
  e.preventDefault();
  e.stopPropagation();
  const host = ensureLayer().parentElement;
  const startX = e.clientX, startY = e.clientY;
  const startSize = Number(item.fontSize) || (item.style === 'cover' ? 64 : 24);
  const direction = position.includes('e') ? 1 : -1;
  const startWidth = host.getBoundingClientRect().width || 1080;
  const move = ev => {
    const delta = ((ev.clientX - startX) * direction + (ev.clientY - startY)) / 2;
    item.fontSize = Math.max(8, Math.min(240, startSize + delta * 2 * (1080 / startWidth)));
    const el = ensureLayer().querySelector('[data-id="' + item.id + '"]');
    if (el) el.style.fontSize = 'calc(' + item.fontSize + 'px * var(--mt-scale, 1))';
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    onChange?.(exportAll());
    rebuild();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function startDrag(e, item, el) {
  if (!editing || item.locked) return;
  e.preventDefault();
  e.stopPropagation();
  const target = ensureLayer();
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  // Prevent the Studio camera controls from stealing the same pointer gesture.
  try { el.style.touchAction = 'none'; } catch (_) {}
  // Capture the pointer on the actual text element so moving outside the glyph
  // bounds never drops the drag. Coordinates are measured against the same
  // poster-local layer used by the rendered text.
  try { el.setPointerCapture?.(e.pointerId); } catch (_) {}
  e.preventDefault();
  e.stopPropagation();
  // Keep the original grab point relative to the text anchor. Without this
  // offset the first pointer move snaps text so its anchor jumps under the cursor.
  const startX = Number(item.sx ?? 50), startY = Number(item.sy ?? 30);
  const pointerX = e.clientX, pointerY = e.clientY;
  const move = (ev) => {
    const currentRect = target.getBoundingClientRect();
    const width = Math.max(1, currentRect.width || rect.width);
    const height = Math.max(1, currentRect.height || rect.height);
    item.sx = Math.max(0, Math.min(100, startX + ((ev.clientX - pointerX) / width) * 100));
    item.sy = Math.max(0, Math.min(100, startY + ((ev.clientY - pointerY) / height) * 100));
    // A manual drag converts even world-anchored copy into a freely placed poster layer.
    item.mode = 'locked';
    el.style.left = item.sx + '%';
    el.style.top = item.sy + '%';
    el.style.transform = itemTransform(item);
  };
  const up = (ev) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    try { el.releasePointerCapture?.(ev.pointerId); } catch (_) {}
    onChange?.(exportAll());
    rebuild();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up, { once: true });
  window.addEventListener('pointercancel', up, { once: true });
}

function tick() {
  raf = 0;
  const root = ensureLayer();
  const layerWidth = root.getBoundingClientRect().width || root.parentElement?.getBoundingClientRect().width || 0;
  // All magazine typography is authored against a 1080px editorial canvas,
  // then scaled uniformly with the actual poster viewport on every device.
  root.style.setProperty('--mt-scale', String(Math.max(0.28, Math.min(1.5, layerWidth / 1080))));
  root.querySelectorAll('.mt-item').forEach((el) => {
    const item = items.find((i) => i.id === el.dataset.id);
    if (!item) return;

    if (item.mode === 'world' && Number.isFinite(item.wx)) {
      const p = projectWorld(item.wx, item.wy, item.wz);
      if (!p) { el.style.opacity = '0'; return; }
      el.style.opacity = String(item.opacity ?? 1);
      const viewport = root.parentElement;
      const viewportRect = viewport?.getBoundingClientRect();
      const layerRect = root.getBoundingClientRect();
      const screenX = (p.x / 100) * (viewportRect?.width || layerRect.width);
      const screenY = (p.y / 100) * (viewportRect?.height || layerRect.height);
      el.style.left = (((screenX + (viewportRect?.left || 0) - layerRect.left) / Math.max(1, layerRect.width)) * 100) + '%';
      el.style.top = (((screenY + (viewportRect?.top || 0) - layerRect.top) / Math.max(1, layerRect.height)) * 100) + '%';
      const s = 1 - Math.min(0.3, Math.max(0, p.depth) * 0.2);
      el.style.transform = `translate(-50%, -50%) scale(${s}) rotate(${Number(item.rotation) || 0}deg)`;
      return;
    }

    if (item.mode === 'billboard') {
      const cam = getCamera();
      let px = 0, py = 0;
      if (cam?.position) {
        px = Math.sin((cam.position.x || 0) * 0.12) * 0.6;
        py = Math.cos((cam.position.y || 0) * 0.1) * 0.4;
      }
      el.style.left = ((item.sx ?? 50) + px) + '%';
      el.style.top = ((item.sy ?? 30) + py) + '%';
      el.style.opacity = String(item.opacity ?? 1);
      el.style.transform = itemTransform(item);
      return;
    }

    el.style.left = (item.sx ?? 50) + '%';
    el.style.top = (item.sy ?? 30) + '%';
    el.style.opacity = String(item.opacity ?? 1);
    el.style.transform = itemTransform(item);
  });
  raf = requestAnimationFrame(tick);
}

export function initMagazineText({ editable = false, onChange: cb } = {}) {
  editing = editable;
  onChange = cb || null;
  ensureLayer();
  if (!raf) raf = requestAnimationFrame(tick);
  return api;
}

export function setEditable(v) {
  editing = !!v;
  rebuild();
}

// Layout extras: box behind the text, newspaper columns, rule lines.
function extraFields(p) {
  const out = {};
  if (/^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%]+\)$/i.test(String(p.bg || ''))) out.bg = p.bg;
  if (Number.isFinite(+p.radius) && p.radius !== undefined && p.radius !== null && p.radius !== '') out.radius = Math.max(0, Math.min(60, +p.radius));
  if (Number(p.columns) > 1) out.columns = Math.min(4, Math.round(+p.columns));
  if (Number(p.thickness) > 0) out.thickness = Math.min(20, +p.thickness);
  if (p.dashed) out.dashed = true;
  // which look (newspaper, tabloid…) added this text: switching looks replaces
  // only that look's text and keeps the user's own text
  if (/^[a-z0-9-]{1,24}$/.test(String(p.look || ''))) out.look = p.look;
  if (/^#[0-9a-f]{3,8}$|^rgba?\([\d\s.,%]+\)$/i.test(String(p.ruleColor || ''))) out.ruleColor = p.ruleColor;
  return out;
}

export function addText(partial = {}) {
  const item = {
    id: uid(),
    text: partial.style === 'rule' ? '' : (partial.text || 'TITLE'),
    style: partial.style || 'cover',
    mode: partial.mode || 'locked',
    sx: partial.sx ?? 50,
    sy: partial.sy ?? 28,
    wx: partial.wx, wy: partial.wy, wz: partial.wz,
    fontSize: partial.fontSize,
    fontFamily: partial.fontFamily,
    color: partial.color,
    opacity: partial.opacity ?? 1,
    align: partial.align || 'left',
    z: partial.z || 0,
    rotation: Number(partial.rotation) || 0,
    locked: !!partial.locked,
    weight: partial.weight,
    tracking: partial.tracking,
    wrap: !!partial.wrap,
    maxWidth: partial.maxWidth,
    uppercase: partial.uppercase,
    shadow: partial.shadow,
    ...extraFields(partial),
  };
  items.push(item);
  selectedTextId = item.id;
  rebuild();
  onChange?.(exportAll());
  return item;
}

export function updateText(id, patch) {
  const item = items.find((i) => i.id === id);
  if (!item) return null;
  Object.assign(item, patch);
  rebuild();
  onChange?.(exportAll());
  return item;
}

export function removeText(id) {
  items = items.filter((i) => i.id !== id);
  if (selectedTextId === id) selectedTextId = items.length ? items[items.length - 1].id : null;
  rebuild();
  onChange?.(exportAll());
}

export function clearText() {
  items = [];
  selectedTextId = null;
  rebuild();
  onChange?.(exportAll());
}

export function selectText(id) {
  selectedTextId = items.some(item => item.id === id) ? id : null;
  rebuild();
  return selectedTextId;
}

export function getSelectedTextId() { return selectedTextId; }

export function moveTextLayer(id, direction) {
  const item = items.find(entry => entry.id === id);
  if (!item || item.locked) return null;
  const levels = items.map(entry => Number(entry.z) || 0);
  item.z = direction === 'front' ? Math.max(0, ...levels) + 1 : Math.min(0, ...levels) - 1;
  rebuild();
  onChange?.(exportAll());
  return item;
}

export function exportAll() {
  return items.map((i) => ({ ...i }));
}

export function importAll(list = []) {
  items = (list || []).map((i) => ({
    id: i.id || uid(),
    text: i.text || '',
    style: i.style || 'cover',
    mode: i.mode || 'locked',
    sx: i.sx ?? 50, sy: i.sy ?? 30,
    wx: i.wx, wy: i.wy, wz: i.wz,
    fontSize: i.fontSize, fontFamily: i.fontFamily, color: i.color,
    opacity: i.opacity ?? 1, align: i.align,
    maxWidth: i.maxWidth, uppercase: i.uppercase, z: i.z || 0,
    weight: i.weight, tracking: i.tracking, wrap: !!i.wrap, shadow: i.shadow,
    rotation: Number(i.rotation) || 0, locked: !!i.locked,
    ...extraFields(i),
  }));
  rebuild();
}

function rebuild() {
  const root = ensureLayer();
  root.innerHTML = '';
  items.forEach((item) => root.appendChild(renderItem(item)));
}

/** Editorial systems — balanced hierarchy with deliberate safe-area placement. */
/** Remove the text a look added (keeps text the user added themselves). */
export function clearLookText() {
  const before = items.length;
  items = items.filter((item) => !item.look);
  if (selectedTextId && !items.some((item) => item.id === selectedTextId)) selectedTextId = null;
  if (items.length !== before) { rebuild(); onChange?.(exportAll()); }
  return before - items.length;
}

export function applyPreset(name) {
  clearLookText();
  // Editorial covers reserve a clean text column and move the live 3D subject
  // into the opposing visual column when fixed-canvas presentation is enabled.
  const poster = window.FumocaPoster?.getState?.();
  const subjectLayouts = {
    product: { x: 0.69, y: 0.52, scale: 0.94 },
    luxury: { x: 0.69, y: 0.52, scale: 0.94 },
    fashion: { x: 0.68, y: 0.53, scale: 0.9 },
    launch: { x: 0.69, y: 0.52, scale: 0.96 },
    architecture: { x: 0.68, y: 0.52, scale: 0.9 },
    hero: { x: 0.5, y: 0.55, scale: 1.08 },
    newspaper: { x: 0.34, y: 0.52, scale: 0.62 },
    tabloid: { x: 0.62, y: 0.6, scale: 0.85 },
    billboard: { x: 0.68, y: 0.52, scale: 1 },
    polaroid: { x: 0.5, y: 0.44, scale: 0.85 },
    vintage: { x: 0.5, y: 0.6, scale: 0.8 },
    street: { x: 0.5, y: 0.56, scale: 0.95 },
  };
  if (poster?.enabled && subjectLayouts[name]) {
    window.FumocaPoster.updateComposition({ object: subjectLayouts[name] });
  }
  const add = (text, style, sx, sy, fontSize, color, extra = {}) =>
    addText({ text, style, mode: 'locked', sx, sy, fontSize, color, look: name, ...extra });

  const today = new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase();
  if (name === 'newspaper') {
    const ink = '#15130f';
    add('', 'rule', 50, 5.2, 10, ink, { align: 'center', maxWidth: '92%', thickness: 1 });
    add('The Fumoca Times', 'masthead', 50, 11, 58, ink, { align: 'center', fontFamily: '"UnifrakturMaguntia", "Old English Text MT", serif', weight: 400, tracking: 0, uppercase: false, shadow: false, maxWidth: '92%' });
    add('', 'rule', 50, 17.3, 10, ink, { align: 'center', maxWidth: '92%', thickness: 3 });
    add(`VOL. I · No. 01      ${today}      LATE EDITION`, 'dateline', 50, 19.4, 10, ink, { align: 'center', maxWidth: '92%', shadow: false, tracking: 0.08, uppercase: false });
    add('', 'rule', 50, 22, 10, ink, { align: 'center', maxWidth: '92%', thickness: 1 });
    add('A CLOSER LOOK, FROM EVERY ANGLE', 'masthead', 50, 26.5, 30, ink, { align: 'center', fontFamily: '"Old Standard TT", "Times New Roman", serif', weight: 700, tracking: 0.01, maxWidth: '92%', shadow: false, uppercase: false });
    add('Turn it, zoom in, open it — the picture on this page is the real object in live 3D.', 'deck', 6, 80, 11, '#2b2720', { maxWidth: '56%', wrap: true, shadow: false, fontFamily: '"Libre Baskerville", Georgia, serif', weight: 400 });
    add('Readers can now handle the story themselves. Drag to walk around it, pinch to lean in close and inspect every seam, stitch and finish, then step back to the page.\n\nEvery detail you see was captured from the real thing — no renders, no retouching.', 'body', 66, 33, 11, '#1d1a15', { maxWidth: '28%', wrap: true, shadow: false });
    add('The object at the centre of this page was captured in full 3D and set into the layout like a photograph — except it can be turned, opened and explored. Tap it to bring back its true colour, or use Inspect to take it out of the page and look closer, then return to read on. Shops, galleries, estate agents and brands can publish pages like this one and send them anywhere a link can go.', 'body', 6, 85, 10, '#1d1a15', { maxWidth: '88%', wrap: true, columns: 3, shadow: false });
    return;
  }
  if (name === 'tabloid') {
    add('DAILY SCOOP', 'cover', 50, 9, 70, '#FFFFFF', { align: 'center', bg: '#d6001c', fontFamily: 'Anton, Impact, sans-serif', weight: 400, shadow: false, maxWidth: '92%' });
    add(`${today} · EXCLUSIVE`, 'kicker', 50, 18.5, 11, '#111111', { align: 'center', shadow: false, tracking: 0.12 });
    add('YOU WON’T BELIEVE\nWHAT’S INSIDE!', 'cover', 6, 28, 48, '#111111', { maxWidth: '60%', wrap: true, fontFamily: 'Anton, Impact, sans-serif', shadow: false });
    add('SEE IT IN 3D', 'badge', 80, 30, 14, '#111111', { bg: '#ffe600', align: 'center', shadow: false, rotation: -8, weight: 800 });
    add('Spin it. Zoom it. Open it. Only on this page.', 'deck', 6, 88, 14, '#111111', { maxWidth: '70%', wrap: true, shadow: false, weight: 700 });
    return;
  }
  if (name === 'billboard') {
    add('MADE FOR\nTHE ROAD AHEAD', 'cover', 4, 22, 64, '#FFFFFF', { maxWidth: '40%', wrap: true, fontFamily: 'Anton, Impact, sans-serif' });
    add('Explore every angle in live 3D', 'deck', 4, 64, 18, '#E8EDF2', { maxWidth: '36%', wrap: true });
    add('BOOK A VIEWING', 'badge', 4, 80, 14, '#10131A', { bg: '#C8FF00', weight: 800, shadow: false });
    return;
  }
  if (name === 'polaroid') {
    add('summer ’26 ♥', 'caption', 50, 88, 30, '#22201c', { align: 'center', fontFamily: '"Permanent Marker", cursive', uppercase: false, shadow: false, tracking: 0, rotation: -2 });
    return;
  }
  if (name === 'vintage') {
    add('GRAND OPENING', 'kicker', 50, 9, 14, '#7a2e14', { align: 'center', tracking: 0.3, shadow: false, weight: 700 });
    add('The Finest\nCollection', 'masthead', 50, 17, 52, '#3b1d0e', { align: 'center', wrap: true, fontFamily: 'Shrikhand, Georgia, serif', uppercase: false, shadow: false, maxWidth: '86%' });
    add('EST. 2026', 'badge', 50, 88, 12, '#f1e3c2', { align: 'center', bg: '#7a2e14', shadow: false, tracking: 0.2 });
    return;
  }
  if (name === 'street') {
    add('NO LIMITS', 'cover', 50, 12, 76, '#ff2bd6', { align: 'center', fontFamily: '"Rubik Spray Paint", Impact, sans-serif', weight: 400, rotation: -4, maxWidth: '96%' });
    add('drop 001', 'caption', 82, 26, 26, '#c8ff00', { align: 'center', fontFamily: '"Permanent Marker", cursive', uppercase: false, rotation: 8 });
    add('STREET · CULTURE · 3D', 'kicker', 50, 90, 12, '#FFFFFF', { align: 'center', fontFamily: '"Black Ops One", Impact, sans-serif', tracking: 0.12 });
    return;
  }
  if (name === 'weekly') {
    add('WEEKLY', 'cover', 50, 22, 88, '#FFFFFF', { align: 'center', weight: 800 });
  } else if (name === '48hours') {
    add('48 HOURS', 'cover', 50, 20, 72, '#F5C518', { align: 'center', weight: 800 });
    add('IN SOUTH AFRICA', 'kicker', 50, 32, 14, '#F5C518', { align: 'center' });
  } else if (name === 'product' || name === 'luxury') {
    add('OBJECTS OF DESIRE', 'kicker', 12, 12, 12, '#D8C6A0', { tracking: 0.18, weight: 700 });
    add(name === 'luxury' ? 'THE ART OF\nDETAIL' : 'THE DETAIL', 'masthead', 12, 23, name === 'luxury' ? 54 : 48, '#F4EFE5', { weight: 700, maxWidth: '44%', wrap: true, tracking: -0.035 });
    add('A closer look at form, finish and function.', 'deck', 12, 37, 16, '#D1CCC2', { maxWidth: '38%', wrap: true, weight: 400 });
    add('360° · INTERACTIVE', 'badge', 12, 88, 11, '#E7D7B5', { tracking: 0.12 });
    add('FUMOCA EDITION 01', 'caption', 88, 92, 10, '#B7B0A2', { align: 'right', tracking: 0.12 });
  } else if (name === 'hero') {
    add('THE NEXT ICON', 'kicker', 50, 72, 12, '#E8E1D2', { align: 'center', tracking: 0.2 });
    add('MADE TO MOVE', 'cover', 50, 82, 58, '#FFFFFF', { align: 'center', weight: 800, maxWidth: '86%' });
  } else if (name === 'fashion') {
    add('FUMOCA', 'masthead', 50, 10, 48, '#F4EFE8', { align: 'center', weight: 800, tracking: -0.04 });
    add('THE NEW FORM', 'kicker', 50, 17, 10, '#E5C9B1', { align: 'center', tracking: 0.24 });
    add('FORM\nWITHOUT\nLIMITS', 'cover', 10, 70, 48, '#FFFFFF', { maxWidth: '46%', wrap: true, weight: 800, tracking: -0.03 });
    add('ISSUE 01  /  AUTUMN', 'caption', 90, 93, 9, '#E5C9B1', { align: 'right', tracking: 0.14 });
    add('STYLE · OBJECT · CULTURE', 'kicker', 10, 93, 9, '#E5C9B1', { tracking: 0.12 });
  } else if (name === 'launch') {
    add('INTRODUCING', 'kicker', 10, 12, 12, '#C8FF00', { tracking: 0.2, weight: 700 });
    add('A NEW\nPERSPECTIVE', 'cover', 10, 25, 52, '#FFFFFF', { maxWidth: '66%', wrap: true, weight: 800, tracking: -0.04 });
    add('Explore every angle. Discover every detail.', 'deck', 10, 43, 15, '#D5D8D1', { maxWidth: '58%', wrap: true });
    add('AVAILABLE NOW', 'badge', 10, 88, 11, '#10131A', { weight: 800, color: '#C8FF00' });
    add('FUMOCA / PRODUCT STUDIO', 'caption', 90, 93, 9, '#AEB5AA', { align: 'right', tracking: 0.12 });
  } else if (name === 'architecture') {
    add('SPACES / 001', 'kicker', 9, 10, 11, '#D8D1C5', { tracking: 0.18 });
    add('FORM FOLLOWS\nFEELING', 'masthead', 9, 20, 42, '#F4F0E8', { maxWidth: '58%', wrap: true, weight: 500, tracking: -0.025 });
    add('A study in light, material and proportion.', 'deck', 9, 35, 14, '#D0CBC2', { maxWidth: '46%', wrap: true });
    add('ARCHITECTURE · DESIGN · PLACE', 'caption', 9, 92, 9, '#D8D1C5', { tracking: 0.1 });
    add('FUMOCA FIELD NOTES', 'caption', 91, 92, 9, '#D8D1C5', { align: 'right', tracking: 0.1 });
  }
}

export { textAnchorTransform };

const api = {
  initMagazineText, setEditable, addText, updateText, removeText, clearText,
  exportAll, importAll, applyPreset, selectText, getSelectedTextId, moveTextLayer,
};

export default api;
if (typeof window !== 'undefined') window.FumocaMagazineText = api;
