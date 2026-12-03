/**
 * Device Preview touch simulator.
 *
 * On a computer, the mouse over the device frame becomes fingers on the page
 * inside it: the page receives touch pointer events (pointerType "touch"),
 * exactly what a phone's browser sends, so OrbitControls and the viewer's own
 * buttons take their touch paths.
 *
 *   drag              one finger  — orbit / swipe
 *   Shift + drag      two fingers pinching — zoom (drag right/up = spread)
 *   Alt + drag  or right-drag   two fingers moving together — pan
 *   wheel             pinch in / out
 *   tap               tap (pointerdown/up + click on what is under the finger)
 *
 * On a real touch screen the frame is left alone: real fingers reach the page.
 */

const FIRST_ID = 1001;
const PINCH_GAP = 70; // starting distance between the two simulated fingers

/** Pure: where the two fingers are for a gesture. Exported for tests. */
export function fingersFor(mode, start, now) {
  const dx = now.x - start.x, dy = now.y - start.y;
  if (mode === 'pinch') {
    const spread = Math.max(12, PINCH_GAP + dx - dy);
    return [{ x: start.x - spread / 2, y: start.y }, { x: start.x + spread / 2, y: start.y }];
  }
  if (mode === 'pan') {
    return [{ x: now.x - PINCH_GAP / 2, y: now.y }, { x: now.x + PINCH_GAP / 2, y: now.y }];
  }
  return [{ x: now.x, y: now.y }];
}

export function gestureModeFor(event) {
  if (event.shiftKey) return 'pinch';
  if (event.altKey || event.button === 2) return 'pan';
  return 'one';
}

/** Let synthetic finger ids be captured like real ones inside the page. */
function tolerateSyntheticCapture(win) {
  const proto = win?.Element?.prototype;
  if (!proto || proto.__fumocaTouchSim) return;
  for (const key of ['setPointerCapture', 'releasePointerCapture']) {
    const original = proto[key];
    if (typeof original !== 'function') continue;
    proto[key] = function patchedCapture(id) {
      try { return original.call(this, id); } catch (error) { if (id >= FIRST_ID) return undefined; throw error; }
    };
  }
  Object.defineProperty(proto, '__fumocaTouchSim', { value: true });
}

export function createTouchSimulator({ overlay, getFrameWindow, getScale }) {
  let enabled = false;
  let gesture = null;

  const page = () => {
    const win = getFrameWindow?.();
    try { return win && win.document ? { win, doc: win.document } : null; } catch (_) { return null; }
  };
  const toPage = (event) => {
    const r = overlay.getBoundingClientRect();
    const s = getScale?.() || 1;
    return { x: (event.clientX - r.left) / s, y: (event.clientY - r.top) / s };
  };
  const send = (ctx, target, type, id, p, primary, pressed) => {
    const init = {
      bubbles: true, cancelable: true, composed: true, view: ctx.win,
      pointerId: id, pointerType: 'touch', isPrimary: primary,
      clientX: p.x, clientY: p.y, screenX: p.x, screenY: p.y,
      button: type === 'pointermove' ? -1 : 0, buttons: pressed ? 1 : 0,
      width: 18, height: 18, pressure: pressed ? 0.5 : 0,
    };
    const Ctor = ctx.win.PointerEvent || PointerEvent;
    target.dispatchEvent(new Ctor(type, init));
  };

  const onDown = (event) => {
    if (!enabled) return;
    const ctx = page();
    if (!ctx) return;
    event.preventDefault();
    tolerateSyntheticCapture(ctx.win);
    try { overlay.setPointerCapture(event.pointerId); } catch (_) {}
    const start = toPage(event);
    const target = ctx.doc.elementFromPoint(start.x, start.y) || ctx.doc.body;
    const mode = gestureModeFor(event);
    const fingers = fingersFor(mode, start, start);
    gesture = { ctx, target, mode, start, last: fingers, moved: 0 };
    fingers.forEach((f, i) => send(ctx, target, 'pointerdown', FIRST_ID + i, f, i === 0, true));
  };
  const onMove = (event) => {
    if (!gesture) return;
    event.preventDefault();
    const now = toPage(event);
    const fingers = fingersFor(gesture.mode, gesture.start, now);
    gesture.moved = Math.max(gesture.moved, Math.hypot(now.x - gesture.start.x, now.y - gesture.start.y));
    fingers.forEach((f, i) => send(gesture.ctx, gesture.target, 'pointermove', FIRST_ID + i, f, i === 0, true));
    gesture.last = fingers;
  };
  const onUp = (event) => {
    if (!gesture) return;
    event.preventDefault();
    const g = gesture;
    gesture = null;
    g.last.forEach((f, i) => send(g.ctx, g.target, 'pointerup', FIRST_ID + i, f, i === 0, false));
    if (g.mode === 'one' && g.moved < 8) {
      // a tap: what is under the finger gets the click, like on a phone
      try { g.target.click?.(); } catch (_) {}
    }
  };
  const onWheel = (event) => {
    if (!enabled) return;
    const ctx = page();
    if (!ctx) return;
    event.preventDefault();
    tolerateSyntheticCapture(ctx.win);
    const c = toPage(event);
    const target = ctx.doc.elementFromPoint(c.x, c.y) || ctx.doc.body;
    const step = Math.max(-40, Math.min(40, -event.deltaY * 0.4));
    const a = fingersFor('pinch', c, c), b = fingersFor('pinch', c, { x: c.x + step, y: c.y });
    a.forEach((f, i) => send(ctx, target, 'pointerdown', FIRST_ID + i, f, i === 0, true));
    b.forEach((f, i) => send(ctx, target, 'pointermove', FIRST_ID + i, f, i === 0, true));
    b.forEach((f, i) => send(ctx, target, 'pointerup', FIRST_ID + i, f, i === 0, false));
  };
  const onContext = (event) => { if (enabled) event.preventDefault(); };

  overlay.addEventListener('pointerdown', onDown);
  overlay.addEventListener('pointermove', onMove);
  overlay.addEventListener('pointerup', onUp);
  overlay.addEventListener('pointercancel', onUp);
  overlay.addEventListener('wheel', onWheel, { passive: false });
  overlay.addEventListener('contextmenu', onContext);

  return {
    setEnabled(on) {
      enabled = !!on;
      overlay.style.display = enabled ? 'block' : 'none';
      if (!enabled) gesture = null;
    },
    get enabled() { return enabled; },
    dispose() {
      overlay.removeEventListener('pointerdown', onDown);
      overlay.removeEventListener('pointermove', onMove);
      overlay.removeEventListener('pointerup', onUp);
      overlay.removeEventListener('pointercancel', onUp);
      overlay.removeEventListener('wheel', onWheel);
      overlay.removeEventListener('contextmenu', onContext);
    },
  };
}

/** True on a device whose primary pointer is a finger. */
export function hasRealTouch(win = globalThis.window) {
  try { return !!win?.matchMedia?.('(pointer: coarse)')?.matches; } catch (_) { return false; }
}
