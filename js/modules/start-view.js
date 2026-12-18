/**
 * The scene's start view, everywhere: one place to set where things begin.
 *
 *   📍 Start here  — saves where you are looking now as the start view
 *   ⌂ Start view  — glides back to it
 * (both in the Viewport tools box, under Front / Side / Top / Fit)
 *
 * Used by: Studio (opens a saved scene there), the published page (already did),
 * the 360° preview, 360° and cinematic videos without keyframes, recorded takes
 * and scan reels. Stored with the scene's view settings (meta.present.view.startView).
 */
import * as THREE from 'three';

const look = () => window.FumocaLook;
export function getStartView() { return look()?.getStartView?.() || null; }

export function saveStartView() {
  const cam = window.camera, c = window.controls;
  if (!cam || !look()?.setStartView) return null;
  const t = c?.target || new THREE.Vector3();
  const v = { position: cam.position.toArray(), target: [t.x, t.y, t.z], up: cam.up.toArray(), fov: cam.fov, aspect: cam.aspect || null };
  look().setStartView(v);
  return v;
}

/** Move the Studio camera to the start view. animate: glide there (ms), 0 = jump. Resolves when there. */
export function goToStartView({ animate = 0 } = {}) {
  const v = getStartView(), cam = window.camera, c = window.controls;
  if (!v || !cam) return Promise.resolve(false);
  const p1 = new THREE.Vector3(...v.position), t1 = new THREE.Vector3(...v.target);
  const set = (p, t, fov) => {
    cam.position.copy(p); if (v.up) cam.up.set(...v.up);
    if (c?.target) c.target.copy(t);
    if (fov && cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
    cam.lookAt(t); c?.update?.();
  };
  if (!animate) { set(p1, t1, v.fov); return Promise.resolve(true); }
  const p0 = cam.position.clone(), t0 = (c?.target || new THREE.Vector3()).clone(), f0 = cam.fov, s = performance.now();
  return new Promise((res) => {
    const step = (now) => {
      const k = Math.min(1, (now - s) / animate), e = k * k * (3 - 2 * k);
      set(p0.clone().lerp(p1, e), t0.clone().lerp(t1, e), v.fov ? f0 + (v.fov - f0) * e : 0);
      if (k < 1) requestAnimationFrame(step); else res(true);
    };
    requestAnimationFrame(step);
  });
}

export function mountStartView() {
  // in the Viewport tools box (always on screen), under Front / Side / Top / Fit
  const axis = document.getElementById('hudFitView')?.parentElement;
  if (axis && !document.getElementById('startViewSet')) {
    const row = document.createElement('div');
    row.className = 'hud-axis'; row.setAttribute('aria-label', 'Start view');
    const mk = (id, text, title) => { const b = document.createElement('button'); b.type = 'button'; b.id = id; b.textContent = text; b.title = title; return b; };
    const setB = mk('startViewSet', '📍 Start here', 'Make this view the start: Studio opens here, the published page opens here, and previews and recordings begin here');
    const goB = mk('startViewGo', '⌂ Start view', 'Glide back to the start view');
    setB.style.cssText = 'flex:3;color:#ffd24a'; goB.style.cssText = 'flex:2';
    row.style.cssText = 'display:flex;gap:4px;margin-top:6px';
    row.append(setB, goB);
    axis.after(row);
    const flash = (msg) => { const old = setB.textContent; setB.textContent = msg; setTimeout(() => { setB.textContent = old; }, 1600); };
    setB.addEventListener('click', () => { if (saveStartView()) { flash('✓ Start set'); window.FumocaStudioHooks?.setStatus?.('Start view saved — Studio, the published page, previews and recordings start here. Save to keep it.', 'ok'); } });
    goB.addEventListener('click', () => { goToStartView({ animate: 700 }).then(ok => { if (!ok) window.FumocaStudioHooks?.setStatus?.('No start view yet — frame the view you want and press 📍 Start here.', 'warn'); }); });
    const sync = () => { goB.style.opacity = getStartView() ? '1' : '.45'; };
    window.addEventListener('fumoca:startViewChange', sync); sync();
  }
  // a saved scene opens at its start view (after Studio's own framing has run)
  window.addEventListener('fumoca:startViewChange', (e) => {
    if (!(e.detail?.loaded && e.detail.view)) return;
    // once Studio has framed the scan, and again a little later in case the photoreal view
    // re-framed it — unless you've already started looking around
    let touched = false;
    const mark = () => { touched = true; };
    const canvas = window.renderer?.domElement;
    canvas?.addEventListener('pointerdown', mark, { once: true }); canvas?.addEventListener('wheel', mark, { once: true, passive: true });
    setTimeout(() => { if (!touched) goToStartView(); }, 1200);
    setTimeout(() => { if (!touched) goToStartView(); canvas?.removeEventListener('pointerdown', mark); canvas?.removeEventListener('wheel', mark); }, 3500);
  });
  window.FumocaStartView = { get: getStartView, save: saveStartView, go: goToStartView };
  return window.FumocaStartView;
}
