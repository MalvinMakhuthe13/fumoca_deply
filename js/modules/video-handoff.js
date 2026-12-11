// Video → 3D handoff. Any footage (someone spraying a perfume, a car review,
// a shoe on a foot) plays full frame; at the moment the owner picked, the
// frame dissolves and the subject is there as the interactive splat, seen
// from the same angle, assembling from points into the clean object.
// "Back to video" dissolves it again and the video carries on.
//
// No AI and no GPU work beyond normal rendering: the owner lines the 3D view
// up with the video frame once in Studio (onion skin), and we save that view.
// Works the same for every kind of subject because nothing is detected.
//
// Saved as meta.present.handoff:
//   { url, at, view: {position,target,up,fov,aspect}, style, duration,
//     trigger: 'auto'|'tap'|'both', back: true, fit: 'cover'|'contain', label }

import { playReveal, holdHidden, attachReveal, findSplatMeshes, REVEAL_STYLES } from './splat-reveal.js';

const TRIGGERS = ['auto', 'tap', 'both'];
const STYLES = [...REVEAL_STYLES, 'fade'];

function okUrl(u) {
  if (typeof u !== 'string' || !u) return '';
  try {
    const x = new URL(u, location.href);
    if (x.protocol === 'https:' || x.protocol === 'http:') return x.href;
    if (x.protocol === 'blob:' && x.origin === location.origin) return x.href;
  } catch (_) {}
  return '';
}
const num3 = (a) => Array.isArray(a) && a.length === 3 && a.every((v) => Number.isFinite(+v)) ? a.map(Number) : null;

export function normalizeHandoff(h) {
  if (!h || typeof h !== 'object') return null;
  const url = okUrl(h.url);
  if (!url) return null;
  let view = null;
  if (h.view && num3(h.view.position) && num3(h.view.target)) {
    view = { position: num3(h.view.position), target: num3(h.view.target), up: num3(h.view.up) || [0, 1, 0],
      fov: Number.isFinite(+h.view.fov) ? +h.view.fov : null, aspect: Number.isFinite(+h.view.aspect) ? +h.view.aspect : null };
  }
  return {
    enabled: h.enabled !== false,
    url,
    at: Math.max(0, Number.isFinite(+h.at) ? +h.at : 0),
    view,
    style: STYLES.includes(h.style) ? h.style : 'scatter',
    duration: Math.max(600, Math.min(8000, +h.duration || 2200)),
    trigger: TRIGGERS.includes(h.trigger) ? h.trigger : 'both',
    back: h.back !== false,
    fit: h.fit === 'contain' ? 'contain' : 'cover',
    label: typeof h.label === 'string' && h.label.trim() ? h.label.trim().slice(0, 40) : 'Explore in 3D',
  };
}

/** Put the camera exactly on a saved view (Studio and viewer share these handles). */
export function applyView(view) {
  const cam = window._fumocaViewerCamera || window._fumocaCamera || window.camera;
  const controls = window._fumocaViewerControls || window._fumocaControls || window.controls;
  if (!cam || !view) return false;
  cam.position.set(...view.position);
  if (view.up) cam.up.set(...view.up);
  if (view.fov && 'fov' in cam) { cam.fov = view.fov; cam.updateProjectionMatrix?.(); }
  controls?.target?.set?.(...view.target);
  cam.lookAt(view.target[0], view.target[1], view.target[2]);
  controls?.update?.();
  return true;
}

export function captureCurrentView() {
  const cam = window._fumocaViewerCamera || window._fumocaCamera || window.camera;
  const controls = window._fumocaViewerControls || window._fumocaControls || window.controls;
  if (!cam) return null;
  const t = controls?.target || { x: 0, y: 0, z: 0 };
  return { position: [cam.position.x, cam.position.y, cam.position.z], target: [t.x, t.y, t.z],
    up: [cam.up.x, cam.up.y, cam.up.z], fov: cam.fov ?? null, aspect: cam.aspect ?? null };
}

function hostEl() {
  return document.getElementById('stage') || document.getElementById('viewport') || document.body;
}

function css() {
  if (document.getElementById('fumoca-handoff-css')) return;
  const s = document.createElement('style');
  s.id = 'fumoca-handoff-css';
  s.textContent = `
  .fumoca-handoff{position:absolute;inset:0;z-index:55;background:#000;overflow:hidden;transition:opacity .9s ease;}
  .fumoca-handoff.fixed{position:fixed}
  .fumoca-handoff video{position:absolute;inset:0;width:100%;height:100%;transition:transform 1s ease, filter 1s ease;}
  .fumoca-handoff .fh-go{position:absolute;left:50%;bottom:7%;transform:translateX(-50%);border:0;border-radius:999px;padding:12px 22px;
    background:#c8ff00;color:#000;font:800 14px/1 Inter,system-ui,sans-serif;cursor:pointer;box-shadow:0 10px 30px rgba(0,0,0,.45);
    animation:fhPulse 2s ease-in-out infinite}
  .fumoca-handoff .fh-sound{position:absolute;right:14px;top:14px;border:1px solid rgba(255,255,255,.35);border-radius:999px;padding:7px 12px;
    background:rgba(0,0,0,.45);color:#fff;font:700 12px Inter,system-ui,sans-serif;cursor:pointer}
  .fumoca-handoff .fh-skip{position:absolute;right:14px;bottom:14px;border:0;background:transparent;color:rgba(255,255,255,.75);font:600 12px Inter,system-ui,sans-serif;cursor:pointer}
  @keyframes fhPulse{0%,100%{box-shadow:0 0 0 0 rgba(200,255,0,.45)}50%{box-shadow:0 0 0 12px rgba(200,255,0,0)}}
  .fumoca-handoff-back{position:absolute;left:14px;bottom:14px;z-index:56;border:1px solid rgba(200,255,0,.5);border-radius:999px;padding:9px 14px;
    background:rgba(5,7,11,.82);color:#c8ff00;font:800 12px Inter,system-ui,sans-serif;cursor:pointer;backdrop-filter:blur(6px)}
  html.fumoca-handoff-video #hotspotLayer{visibility:hidden!important}`;
  document.head.appendChild(s);
}

export class VideoHandoff {
  constructor(config, { host = null, onState = null } = {}) {
    this.cfg = normalizeHandoff(config);
    this.host = host;
    this.onState = onState;
    this.mode = 'idle';
    this._raf = 0;
    this._prevT = 0;
  }

  get ready() { return !!this.cfg; }

  async start({ from = 0 } = {}) {
    if (!this.cfg) return false;
    css();
    this.stop();
    const host = this.host || hostEl();
    const el = document.createElement('div');
    el.className = 'fumoca-handoff' + (host === document.body ? ' fixed' : '');
    el.innerHTML = `<video playsinline muted preload="auto"></video>
      ${this.cfg.trigger !== 'auto' ? `<button type="button" class="fh-go">${this._esc(this.cfg.label)}</button>` : ''}
      <button type="button" class="fh-sound">Sound on</button>
      ${this.cfg.trigger === 'auto' ? `<button type="button" class="fh-skip">Skip to 3D ›</button>` : ''}`;
    const v = el.querySelector('video');
    v.src = this.cfg.url;
    v.style.objectFit = this.cfg.fit;
    v.muted = true;
    v.setAttribute('muted', '');
    el.querySelector('.fh-go')?.addEventListener('click', (e) => { e.stopPropagation(); this.toSplat(); });
    el.querySelector('.fh-skip')?.addEventListener('click', (e) => { e.stopPropagation(); this.toSplat(); });
    el.querySelector('.fh-sound').addEventListener('click', (e) => {
      e.stopPropagation(); v.muted = !v.muted; e.currentTarget.textContent = v.muted ? 'Sound on' : 'Mute';
      if (!v.muted) v.play().catch(() => {});
    });
    // 'tap' or 'both': a tap anywhere on the video goes to 3D too
    if (this.cfg.trigger !== 'auto') el.addEventListener('click', () => this.toSplat());
    v.addEventListener('ended', () => { if (this.mode === 'video') this.toSplat(); });
    if (getComputedStyle(host).position === 'static' && host !== document.body) host.style.position = 'relative';
    host.appendChild(el);
    this.el = el; this.video = v;
    document.documentElement.classList.add('fumoca-handoff-video');
    this.mode = 'video';
    this._emit();
    // the 3D waits underneath, already on the matched view, hidden until the moment
    if (this.cfg.view) applyView(this.cfg.view);
    this._hold = this.cfg.style !== 'fade' ? holdHidden({ style: this.cfg.style }).catch(() => {}) : null;
    try { v.currentTime = from; } catch (_) {}
    this._prevT = from;
    v.play().catch(() => {});
    this._loop();
    return true;
  }

  _esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  _loop() {
    cancelAnimationFrame(this._raf);
    const tick = () => {
      this._raf = requestAnimationFrame(tick);
      const v = this.video;
      if (!v || this.mode !== 'video') return;
      const t = v.currentTime;
      // crossing the moment while playing (so coming back later doesn't re-trigger)
      if (this.cfg.trigger !== 'tap' && this._prevT < this.cfg.at && t >= this.cfg.at && !v.seeking) this.toSplat();
      this._prevT = t;
    };
    this._raf = requestAnimationFrame(tick);
  }

  async _waitForSplat(ms = 15000) {
    const t0 = performance.now();
    while (!findSplatMeshes().length && performance.now() - t0 < ms) await new Promise((r) => setTimeout(r, 120));
    return findSplatMeshes().length > 0;
  }

  async toSplat() {
    if (this.mode !== 'video') return false;
    this.mode = 'toSplat';
    this._emit();
    const v = this.video, el = this.el;
    v.pause();
    if (!findSplatMeshes().length) {
      const go = el.querySelector('.fh-go'); if (go) go.textContent = 'Loading 3D…';
      await this._waitForSplat();
    }
    await this._hold;   // the 'hidden' step must be in place before the reveal replaces it (slow phones)
    if (this.cfg.view) applyView(this.cfg.view);
    const dur = this.cfg.duration;
    const fade = Math.min(1100, dur * 0.55);
    el.style.pointerEvents = 'none';
    el.querySelectorAll('button').forEach((b) => { b.style.display = 'none'; });
    el.style.transition = `opacity ${fade}ms ease`;
    v.style.transform = 'scale(1.035)';
    v.style.filter = 'blur(2px)';
    requestAnimationFrame(() => { el.style.opacity = '0'; });
    document.documentElement.classList.remove('fumoca-handoff-video');
    if (this.cfg.style !== 'fade') await playReveal({ duration: dur, style: this.cfg.style });
    else await new Promise((r) => setTimeout(r, fade));
    el.style.display = 'none';
    this.mode = 'splat';
    if (this.cfg.back) this._backButton();
    this._emit();
    return true;
  }

  _backButton() {
    this._back?.remove();
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fumoca-handoff-back';
    b.textContent = '▶ Back to video';
    b.addEventListener('click', () => this.toVideo());
    (this.el?.parentElement || hostEl()).appendChild(b);
    this._back = b;
  }

  async toVideo() {
    if (this.mode !== 'splat') return false;
    this.mode = 'toVideo';
    this._emit();
    this._back?.remove(); this._back = null;
    const el = this.el, v = this.video;
    el.style.display = '';
    el.style.pointerEvents = '';
    v.style.transform = ''; v.style.filter = '';
    const dur = Math.min(1400, this.cfg.duration * 0.6);
    el.style.transition = `opacity ${dur}ms ease`;
    requestAnimationFrame(() => { el.style.opacity = '1'; });
    document.documentElement.classList.add('fumoca-handoff-video');
    if (this.cfg.style !== 'fade') await playReveal({ duration: dur, style: this.cfg.style, reverse: true, keepHidden: true });
    else await new Promise((r) => setTimeout(r, dur));
    el.querySelectorAll('button').forEach((b) => { b.style.display = ''; });
    const go = el.querySelector('.fh-go'); if (go) go.textContent = this.cfg.label;
    // carry on from just after the moment
    const from = Math.min((v.duration || this.cfg.at + 1) - 0.05, this.cfg.at + 0.05);
    try { v.currentTime = from; } catch (_) {}
    this._prevT = from;
    this.mode = 'video';
    v.play().catch(() => {});
    this._emit();
    return true;
  }

  stop() {
    cancelAnimationFrame(this._raf);
    this._back?.remove(); this._back = null;
    try { this.video?.pause(); } catch (_) {}
    this.el?.remove(); this.el = null; this.video = null;
    document.documentElement.classList.remove('fumoca-handoff-video');
    // never leave the scene hidden
    for (const m of findSplatMeshes()) attachReveal(m, { start: 1 }).then((c) => c?.detach()).catch(() => {});
    if (this.mode !== 'idle') { this.mode = 'idle'; this._emit(); }
  }

  _emit() {
    try { this.onState?.(this.mode); } catch (_) {}
    window.dispatchEvent(new CustomEvent('fumoca:handoff', { detail: { mode: this.mode } }));
  }
}

if (typeof window !== 'undefined') window.FumocaVideoHandoff = { VideoHandoff, normalizeHandoff, applyView, captureCurrentView };
