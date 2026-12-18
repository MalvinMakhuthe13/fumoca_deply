/**
 * ⚡ Smooth view: keeps Studio fluid on big scans while the camera moves; full quality when it stops.
 *
 * Two steps, used only while you move and frames are slow (under ~40 fps):
 *   1. lighter splats — instant, no stall: skip near-invisible splats (most of a scan is faint
 *      haze), cap how big one splat may get on screen (close-up blobs can cover half of it) and
 *      draw splat edges a little tighter.
 *   2. if it is still slow: fewer pixels (the view drawn at 65%). Resizing stalls one frame,
 *      so this happens at most once per move.
 * About a third of a second after the camera stops, everything is back to full quality.
 * Recordings film at their own resolution and settings: not affected.
 */
const KEY = 'fumoca.smoothView';
let on = true;
try { on = localStorage.getItem(KEY) !== 'off'; } catch (_) {}

export function mountSmoothView() {
  const renderer = window.renderer, camera = window.camera;
  if (!renderer || !camera) return null;
  const spark = () => window.scene?.getObjectByName?.('fumoca-spark-renderer');
  const base = () => Math.min(window.devicePixelRatio || 1, 2);
  let level = 0, saved = null, last = performance.now(), slow = 0, movedAt = 0;
  const prevM = new Float64Array(16);   // full precision: float32 rounding looked like movement

  function setLevel(n) {
    if (n === level) return;
    const sp = spark();
    if (n >= 1 && level < 1 && sp) {
      saved = { sp, maxStdDev: sp.maxStdDev, minAlpha: sp.minAlpha, maxPixelRadius: sp.maxPixelRadius };
      sp.maxStdDev = Math.min(sp.maxStdDev, 2.2);
      sp.minAlpha = Math.max(sp.minAlpha, 0.02);
      sp.maxPixelRadius = Math.min(sp.maxPixelRadius, 180);
    }
    if (n < 1 && saved) { const s = saved.sp; s.maxStdDev = saved.maxStdDev; s.minAlpha = saved.minAlpha; s.maxPixelRadius = saved.maxPixelRadius; saved = null; }
    const wantRes = n >= 2 ? 0.65 : 1, haveRes = level >= 2 ? 0.65 : 1;
    if (wantRes !== haveRes) {
      const el = renderer.domElement, w = el.clientWidth || el.width, h = el.clientHeight || el.height;
      renderer.setPixelRatio(base() * wantRes); renderer.setSize(w, h, false);
    }
    level = n;
  }

  const tick = (now) => {
    requestAnimationFrame(tick);
    const dt = now - last; last = now;
    // never while a video is being filmed or previewed: recordings must look exactly like the scan
    if (!on || document.hidden || window._fumocaFilming || window._fumocaRecording) { setLevel(0); return; }
    const m = camera.matrixWorld.elements;
    let moved = false; for (let i = 0; i < 16; i++) if (Math.abs(m[i] - prevM[i]) > 1e-9) { moved = true; break; }
    prevM.set(m);
    if (moved) {
      movedAt = now;
      if (dt > 24) slow++; else slow = 0;
      if (slow >= 4 && level < 2) { setLevel(level + 1); slow = 0; }   // still slow: one step lighter
    } else if (level && now - movedAt > 350) { setLevel(0); slow = 0; }   // stopped: full quality
  };
  requestAnimationFrame(tick);

  // the switch, in the Viewport tools box
  const axis = document.getElementById('hudFitView')?.parentElement;
  if (axis && !document.getElementById('smoothViewToggle')) {
    const lab = document.createElement('label');
    lab.style.cssText = 'display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px;cursor:pointer';
    lab.title = 'On big scans: lighter drawing while you move so it stays fluid, full quality when you stop';
    lab.innerHTML = '<input type="checkbox" id="smoothViewToggle"> ⚡ Smooth view while moving';
    const startRow = document.getElementById('startViewSet')?.parentElement;
    (startRow || axis).after(lab);
    const cb = lab.querySelector('input'); cb.checked = on;
    cb.addEventListener('change', () => { on = cb.checked; try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (_) {} if (!on) setLevel(0); });
  }
  window.FumocaSmoothView = { get on() { return on; }, get level() { return level; }, get scale() { return level >= 2 ? 0.65 : 1; }, set: (v) => { on = !!v; if (!on) setLevel(0); } };
  return window.FumocaSmoothView;
}
