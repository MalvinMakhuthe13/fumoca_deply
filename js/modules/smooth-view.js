/**
 * ⚡ Smooth view: keeps Studio fluid on big scans.
 *
 * While the camera is moving and frames are slow, the view is drawn at a lower resolution
 * (splat drawing cost grows with the number of pixels); the moment the camera stops it goes
 * back to full sharpness. Recordings are not affected — they film at their own resolution.
 */
const KEY = 'fumoca.smoothView';
let on = true;
try { on = localStorage.getItem(KEY) !== 'off'; } catch (_) {}

export function mountSmoothView() {
  const renderer = window.renderer, camera = window.camera;
  if (!renderer || !camera) return null;
  const base = () => Math.min(window.devicePixelRatio || 1, 2);
  let scale = 1, last = performance.now(), slow = 0, fast = 0, movedAt = 0;
  const prevM = new Float64Array(16);   // full precision: float32 rounding looked like movement
  const apply = (s) => {
    s = Math.max(0.4, Math.min(1, s));
    if (Math.abs(s - scale) < 0.02) return;
    scale = s;
    const el = renderer.domElement, w = el.clientWidth || el.width, h = el.clientHeight || el.height;
    renderer.setPixelRatio(base() * scale); renderer.setSize(w, h, false);
  };
  const tick = (now) => {
    requestAnimationFrame(tick);
    const dt = now - last; last = now;
    if (!on || document.hidden || window._fumocaRecording) { if (scale !== 1) apply(1); return; }
    const m = camera.matrixWorld.elements;
    let moved = false; for (let i = 0; i < 16; i++) if (Math.abs(m[i] - prevM[i]) > 1e-7) { moved = true; break; }
    prevM.set(m);
    if (moved) {
      movedAt = now;
      if (dt > 24) { slow++; fast = 0; } else if (dt < 14) { fast++; slow = 0; }
      if (slow >= 3) { apply(scale * 0.8); slow = 0; }          // under ~40 fps: drop detail a step
      else if (fast >= 20) { apply(scale * 1.1); fast = 0; }    // plenty of room: bring it back up
    } else if (scale !== 1 && now - movedAt > 350) apply(1);     // stopped for a moment: full sharpness
  };
  requestAnimationFrame(tick);
  // the switch, in the Viewport tools box
  const axis = document.getElementById('hudFitView')?.parentElement;
  if (axis && !document.getElementById('smoothViewToggle')) {
    const lab = document.createElement('label');
    lab.style.cssText = 'display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px;cursor:pointer';
    lab.title = 'On big scans: draws fewer pixels while you move so it stays fluid, full sharpness when you stop';
    lab.innerHTML = '<input type="checkbox" id="smoothViewToggle"> ⚡ Smooth view while moving';
    const startRow = document.getElementById('startViewSet')?.parentElement;
    (startRow || axis).after(lab);
    const cb = lab.querySelector('input'); cb.checked = on;
    cb.addEventListener('change', () => { on = cb.checked; try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (_) {} if (!on) apply(1); });
  }
  window.FumocaSmoothView = { get scale() { return scale; }, set: (v) => { on = !!v; if (!on) apply(1); } };
  return window.FumocaSmoothView;
}
