/**
 * FUMOCA Device Preview / Experience Simulator
 *
 * Modes:
 *  0) Visitor view — the real public viewer page in an iframe, fed Studio's
 *     unsaved work (scan with edits, poster, text, steps, hotspots, parts,
 *     laces, zoom limits and locks). Exactly what a visitor gets, before saving.
 *  1) Published — iframe of the public viewer (saved NIF / share URL)
 *  2) Studio live — letterbox the live Studio viewport to a device aspect and
 *     apply Look-tab view settings (zoom limits, locks, spin) so you can test
 *     behaviour on phone/tablet without a cloud save.
 *
 * Never writes Gaussian data or meta.present. Studio mode restores layout on close.
 */

import {
  resolveScreenSize, resolveDeviceViewport, performanceAdvice, findClippedText,
} from './device-preview-geometry.js?v=20261203-devices02';
import { createTouchSimulator, hasRealTouch } from './device-preview-touch.js?v=20261203-devices02';

export { resolveDeviceViewport, performanceAdvice, findClippedText };

export const DEVICE_PRESETS = Object.freeze([
  { id: 'small-phone', label: 'Small Phone', width: 360, height: 640 },
  { id: 'phone', label: 'Phone', width: 390, height: 844 },
  { id: 'tablet', label: 'Tablet', width: 820, height: 1180 },
  { id: 'laptop', label: 'Laptop', width: 1280, height: 800 },
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900 },
]);

const CSS_ID = 'fumoca-device-preview-styles';
const ROOT_ID = 'fumocaDevicePreviewRoot';

function ensureStyles() {
  if (document.getElementById(CSS_ID)) return;
  const style = document.createElement('style');
  style.id = CSS_ID;
  style.textContent = `
    #${ROOT_ID} {
      position: fixed; inset: 0; z-index: 2147482500;
      display: none; flex-direction: column;
      background: rgba(4, 5, 10, 0.92);
      backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
      color: #f0f0f0; font-family: Outfit, system-ui, sans-serif;
    }
    #${ROOT_ID}.is-open { display: flex; }
    #${ROOT_ID} .dp-bar {
      flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
      padding: 10px 14px; border-bottom: 1px solid rgba(255,255,255,.12);
      background: rgba(0,0,0,.35);
    }
    #${ROOT_ID} .dp-title { font-weight: 800; font-size: 13px; letter-spacing: .02em; margin-right: 6px; }
    #${ROOT_ID} .dp-bar select, #${ROOT_ID} .dp-bar button {
      border: 1px solid rgba(255,255,255,.14); border-radius: 8px;
      background: rgba(255,255,255,.06); color: inherit;
      padding: 7px 10px; font: 600 12px/1 Outfit, system-ui, sans-serif; cursor: pointer;
    }
    #${ROOT_ID} .dp-bar button.lime { background: #d4ff00; color: #10131a; border-color: transparent; }
    #${ROOT_ID} .dp-meta {
      font: 500 11px/1.3 "JetBrains Mono", ui-monospace, monospace;
      color: rgba(255,255,255,.65); margin-left: auto;
    }
    #${ROOT_ID} .dp-warn {
      flex: 0 0 auto; display: none; gap: 8px; align-items: center;
      padding: 8px 14px; background: rgba(255,179,0,.12);
      border-bottom: 1px solid rgba(255,179,0,.28); font-size: 12px; color: #ffd27a;
    }
    #${ROOT_ID} .dp-warn.is-on { display: flex; }
    #${ROOT_ID} .dp-info {
      flex: 0 0 auto; display: none; gap: 8px; align-items: center;
      padding: 8px 14px; background: rgba(0,229,255,.08);
      border-bottom: 1px solid rgba(0,229,255,.22); font-size: 12px; color: #9ae8ff;
    }
    #${ROOT_ID} .dp-info.is-on { display: flex; }
    #${ROOT_ID} .dp-stage {
      flex: 1 1 auto; min-height: 0; position: relative;
      display: flex; align-items: center; justify-content: center;
      padding: 18px; overflow: hidden;
    }
    #${ROOT_ID} .dp-frame { position: relative; flex: 0 0 auto; }
    #${ROOT_ID} .dp-scaler { position: absolute; left: 0; top: 0; transform-origin: 0 0; }
    #${ROOT_ID} .dp-device {
      position: absolute; left: 0; top: 0; box-sizing: border-box;
      background: linear-gradient(145deg, #2a2d36, #121419);
      box-shadow: 0 24px 70px rgba(0,0,0,.6), inset 0 0 0 1.5px rgba(255,255,255,.12);
    }
    #${ROOT_ID} .dp-screen { position: absolute; overflow: hidden; background: #000; }
    #${ROOT_ID} .dp-viewport { position: absolute; overflow: hidden; background: #05060a; }
    #${ROOT_ID} .dp-viewport iframe {
      position: absolute; inset: 0; width: 100%; height: 100%;
      border: 0; background: #000; display: block;
    }
    #${ROOT_ID} .dp-touch { position: absolute; inset: 0; z-index: 5; display: none; cursor: grab; touch-action: none; }
    #${ROOT_ID} .dp-touch:active { cursor: grabbing; }
    #${ROOT_ID} .dp-sys { position: absolute; left: 0; right: 0; color: #fff; pointer-events: none;
      font: 600 15px/1 -apple-system, "SF Pro Text", system-ui, sans-serif; z-index: 4; }
    #${ROOT_ID} .dp-sys-top { top: 0; }
    #${ROOT_ID} .dp-sys-bottom { bottom: 0; }
    #${ROOT_ID} .dp-status { display: flex; justify-content: space-between; align-items: center; padding: 0 28px; }
    #${ROOT_ID} .dp-url { display: flex; align-items: center; justify-content: center; gap: 6px;
      background: rgba(60,62,70,.92); color: #e9e9ee; border-radius: 12px; font-weight: 500; }
    #${ROOT_ID} .dp-home { position: absolute; left: 50%; bottom: 8px; width: 134px; height: 5px;
      margin-left: -67px; border-radius: 3px; background: rgba(255,255,255,.85); }
    #${ROOT_ID} .dp-island { position: absolute; background: #000; border-radius: 20px; z-index: 6; }
    #${ROOT_ID} .dp-win { background: #202227; border-bottom: 1px solid #34363d; }
    #${ROOT_ID} .dp-tabs { height: 36px; display: flex; align-items: flex-end; gap: 8px; padding: 0 12px; }
    #${ROOT_ID} .dp-dots { display: flex; gap: 8px; align-self: center; margin-right: 10px; }
    #${ROOT_ID} .dp-dots i { width: 12px; height: 12px; border-radius: 50%; display: block; }
    #${ROOT_ID} .dp-tab { height: 28px; padding: 0 14px; border-radius: 9px 9px 0 0; background: #34363d;
      display: flex; align-items: center; font: 500 12px/1 system-ui, sans-serif; color: #ddd; max-width: 220px; }
    #${ROOT_ID} .dp-addr { height: 40px; display: flex; align-items: center; padding: 0 12px; background: #34363d; }
    #${ROOT_ID} .dp-addr span { flex: 1; height: 28px; border-radius: 14px; background: #202227; color: #cfd0d6;
      display: flex; align-items: center; padding: 0 14px; font: 400 13px/1 system-ui, sans-serif; }
    #${ROOT_ID} .dp-base { position: absolute; }
    #${ROOT_ID} .dp-perf {
      flex: 0 0 auto; display: none; gap: 6px; flex-direction: column;
      padding: 8px 14px; background: rgba(255,92,92,.10);
      border-bottom: 1px solid rgba(255,92,92,.28); font-size: 12px; color: #ffb4b4;
    }
    #${ROOT_ID} .dp-perf.is-on { display: flex; }
    #${ROOT_ID} .dp-perf.is-ok { background: rgba(212,255,0,.06); border-color: rgba(212,255,0,.2); color: #dfff7a; }
    #${ROOT_ID} .dp-bar button[aria-pressed="true"] { background: rgba(212,255,0,.16); border-color: rgba(212,255,0,.45); color: #e8ff8a; }
    #${ROOT_ID} .dp-bar button:disabled { opacity: .4; cursor: not-allowed; }
    #${ROOT_ID} .dp-empty {
      position: absolute; inset: 0; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 12px;
      padding: 24px; text-align: center; color: rgba(255,255,255,.55); font-size: 13px;
    }
    #${ROOT_ID} .dp-empty button {
      border: 1px solid rgba(212,255,0,.35); border-radius: 999px;
      padding: 10px 16px; background: rgba(212,255,0,.12); color: #d4ff00;
      font: 700 12px/1 Outfit, system-ui, sans-serif; cursor: pointer;
    }
    #fumocaDevicePreviewFab {
      position: fixed; right: 18px; bottom: calc(var(--timeline-h, 180px) + 12px); z-index: 2147482000;
      border: 1px solid rgba(255,255,255,.18); border-radius: 999px;
      padding: 10px 14px; background: rgba(5,7,11,.82); color: #fff;
      font: 700 12px/1 Outfit, system-ui, sans-serif; cursor: pointer;
      backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
      box-shadow: 0 8px 28px rgba(0,0,0,.45);
    }
    #fumocaDevicePreviewFab:hover { border-color: rgba(212,255,0,.4); color: #d4ff00; }
    body.fumoca-device-preview-open #fumocaDevicePreviewFab { display: none; }
    #${ROOT_ID} .dp-studio-host {
      position: absolute; inset: 0; overflow: hidden; background: #000;
    }
  `;
  document.head.appendChild(style);
}

function recordId() {
  const q = new URLSearchParams(location.search);
  return (
    q.get('nifId') || q.get('splatId') || q.get('id') ||
    window._fumocaCurrentSplatId ||
    window._fumocaCurrentRecord?.id ||
    window._fumocaCurrentRecord?.nif_id ||
    ''
  );
}

export function buildPublishedViewerUrl() {
  const id = recordId();
  const share = window._fumocaShareUrl;
  if (share && typeof share === 'string') {
    try {
      const u = new URL(share, location.origin);
      u.searchParams.set('public', '1');
      u.searchParams.delete('embed');
      return u.toString();
    } catch (_) {}
  }
  if (!id || id === 'default') return null;
  const u = new URL('/viewer.html', location.origin);
  u.searchParams.set('public', '1');
  u.searchParams.set('nifId', id);
  u.searchParams.set('splatId', id);
  return u.toString();
}

export function isStudioDirty() {
  if (window.__FUMOCA_DEVICE_PREVIEW_FORCE_CLEAN__) return false;
  if (typeof window.__FUMOCA_STUDIO_DIRTY__ === 'boolean') return window.__FUMOCA_STUDIO_DIRTY__;
  return !!window.__FUMOCA_LOOK_DIRTY__ || !!window.__FUMOCA_PRESENT_DIRTY__;
}

function markDirtyFromEvents() {
  const mark = () => { window.__FUMOCA_LOOK_DIRTY__ = true; window.__FUMOCA_STUDIO_DIRTY__ = true; };
  const clear = () => {
    window.__FUMOCA_LOOK_DIRTY__ = false;
    window.__FUMOCA_PRESENT_DIRTY__ = false;
    window.__FUMOCA_STUDIO_DIRTY__ = false;
  };
  window.addEventListener('fumoca:lookChange', mark);
  window.addEventListener('fumoca:platformChange', mark);
  window.addEventListener('fumoca:tutorialChange', mark);
  window.addEventListener('fumoca:tourChange', mark);
  window.addEventListener('fumoca:fileLoaded', () => {
    clear();
    const preview = getDevicePreview();
    if (preview.root?.classList.contains('is-open')) {
      preview.load();
      // Studio enables the high-fidelity Spark bridge shortly after fileLoaded.
      // Refresh once it has had time to initialize so Local mode snapshots live edits.
      setTimeout(() => {
        if (preview.root?.classList.contains('is-open') &&
            (preview.requestedMode === 'auto' || preview.requestedMode === 'local')) preview.load(true);
      }, 2600);
    }
  });
  window.addEventListener('fumoca:published', clear);
}

export function computeFrameLayout(deviceW, deviceH, stageW, stageH, padding = 24) {
  const availW = Math.max(40, stageW - padding * 2);
  const availH = Math.max(40, stageH - padding * 2);
  const scale = Math.min(1, availW / deviceW, availH / deviceH);
  const width = Math.round(deviceW * scale);
  const height = Math.round(deviceH * scale);
  return { scale, scalePct: Math.round(scale * 100), width, height, deviceW, deviceH };
}

/** Screen size for a preset; laptops and desktops are always landscape. */
export function resolveDeviceSize(preset, landscape) {
  return resolveScreenSize(preset, landscape);
}

function readLookViewSettings() {
  try {
    const v = window.FumocaLook?.getView?.();
    if (v) return v;
  } catch (_) {}
  return window._fumocaViewSettings || null;
}

class DevicePreviewController {
  constructor() {
    this.presetId = 'phone';
    this.landscape = false;
    this.mode = 'studio';
    this.root = null;
    this.frame = null;
    this.iframe = null;
    this.meta = null;
    this.warn = null;
    this.info = null;
    this.empty = null;
    this.studioHost = null;
    this.modeSelect = null;
    this.requestedMode = 'auto';
    this._localPreview = null;
    this._viewPreview = null;
    this._savedControls = null;
    this._savedCamera = null;
    this.browserUi = true;
    this.touchOn = null; // null = follow the device class
    this._touch = null;
    this._checkToken = 0;
    this._onKey = (e) => { if (e.key === 'Escape') this.close(); };
    this._onResize = () => this.layout();
  }

  get preset() {
    return DEVICE_PRESETS.find((p) => p.id === this.presetId) || DEVICE_PRESETS[1];
  }

  ensureDom() {
    ensureStyles();
    if (this.root) return;
    const root = document.createElement('div');
    root.id = ROOT_ID;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Device Preview / Experience Simulator');
    root.innerHTML = `
      <div class="dp-bar">
        <span class="dp-title">Device Preview</span>
        <select data-dp="mode" title="Preview source">
          <option value="auto">Auto</option>
          <option value="visitor">Visitor view (unsaved)</option>
          <option value="local">Local PLY</option>
          <option value="studio">Live Studio</option>
          <option value="published">Published</option>
        </select>
        <select data-dp="preset" title="Device">${DEVICE_PRESETS.map((p) =>
          `<option value="${p.id}">${p.label}</option>`).join('')}</select>
        <button type="button" data-dp="rotate" title="Rotate portrait / landscape">⟲ Rotate</button>
        <button type="button" data-dp="refresh" title="Reload preview">↻ Refresh</button>
        <button type="button" data-dp="touch" aria-pressed="false" title="Mouse acts as fingers: drag = swipe/orbit, Shift+drag = pinch, Alt+drag = two-finger pan">👆 Touch</button>
        <button type="button" data-dp="chrome" aria-pressed="true" title="Show the phone's status bar and the browser's address bar">Browser UI</button>
        <button type="button" data-dp="open-tab" title="Open published URL in a new tab">Open tab</button>
        <span class="dp-meta" data-dp="meta">—</span>
        <button type="button" class="lime" data-dp="close">Close</button>
      </div>
      <div class="dp-warn" data-dp="warn">
        Studio has unsaved Look/Present changes. Published iframe still shows last saved state when available.
      </div>
      <div class="dp-info" data-dp="info">
        Live Studio preview — same scene and Look controls (zoom limits, locks, spin). Not a published URL.
      </div>
      <div class="dp-perf" data-dp="perf"></div>
      <div class="dp-stage" data-dp="stage">
        <div class="dp-frame" data-dp="frame">
          <div class="dp-scaler" data-dp="scaler">
            <div class="dp-base" data-dp="base"></div>
            <div class="dp-device" data-dp="device">
              <div class="dp-screen" data-dp="screen">
                <div class="dp-sys dp-sys-top" data-dp="sys-top"></div>
                <div class="dp-viewport" data-dp="viewport">
                  <div class="dp-empty" data-dp="empty">
                    <div>No published asset URL for this file.</div>
                    <button type="button" data-dp="studio-mode">Preview this scene in the device frame</button>
                    <div style="font-size:11px;opacity:.7;max-width:280px">
                      Uses your current Look settings (closest/farthest zoom, lock zoom, lock rotation, spin).
                      Save & Publish for a true published-viewer iframe.
                    </div>
                  </div>
                  <iframe data-dp="iframe" title="Published experience preview" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" style="display:none"></iframe>
                  <div class="dp-studio-host" data-dp="studio-host" style="display:none"></div>
                  <div class="dp-touch" data-dp="touch-layer" aria-hidden="true"></div>
                </div>
                <div class="dp-sys dp-sys-bottom" data-dp="sys-bottom"></div>
                <div class="dp-island" data-dp="island" style="display:none"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(root);
    this.root = root;
    this.frame = root.querySelector('[data-dp="frame"]');
    this.iframe = root.querySelector('[data-dp="iframe"]');
    this.scaler = root.querySelector('[data-dp="scaler"]');
    this.device = root.querySelector('[data-dp="device"]');
    this.screenEl = root.querySelector('[data-dp="screen"]');
    this.viewportEl = root.querySelector('[data-dp="viewport"]');
    this.sysTop = root.querySelector('[data-dp="sys-top"]');
    this.sysBottom = root.querySelector('[data-dp="sys-bottom"]');
    this.island = root.querySelector('[data-dp="island"]');
    this.base = root.querySelector('[data-dp="base"]');
    this.perf = root.querySelector('[data-dp="perf"]');
    this.rotateBtn = root.querySelector('[data-dp="rotate"]');
    this.touchBtn = root.querySelector('[data-dp="touch"]');
    this.chromeBtn = root.querySelector('[data-dp="chrome"]');
    const touchLayer = root.querySelector('[data-dp="touch-layer"]');
    this._touch = createTouchSimulator({
      overlay: touchLayer,
      getFrameWindow: () => (this.iframe?.style.display !== 'none' ? this.iframe?.contentWindow : null),
      getScale: () => this._scale || 1,
    });
    this.touchBtn.addEventListener('click', () => {
      this.touchOn = !this.touchActive();
      this.applyTouch();
    });
    this.chromeBtn.addEventListener('click', () => {
      this.browserUi = !this.browserUi;
      this.chromeBtn.setAttribute('aria-pressed', String(this.browserUi));
      this.layout();
    });
    this.iframe.addEventListener('load', () => this.runChecks());
    this.meta = root.querySelector('[data-dp="meta"]');
    this.warn = root.querySelector('[data-dp="warn"]');
    this.info = root.querySelector('[data-dp="info"]');
    this.empty = root.querySelector('[data-dp="empty"]');
    this.studioHost = root.querySelector('[data-dp="studio-host"]');
    this.modeSelect = root.querySelector('[data-dp="mode"]');
    this.modeSelect?.addEventListener('change', () => {
      this.requestedMode = this.modeSelect.value;
      this.load();
    });
    this.stage = root.querySelector('[data-dp="stage"]');
    const presetSel = root.querySelector('[data-dp="preset"]');
    presetSel.value = this.presetId;
    presetSel.addEventListener('change', () => {
      this.presetId = presetSel.value;
      this.touchOn = null;
      this.layout();
      this.runChecks();
      this.load();
    });
    root.querySelector('[data-dp="rotate"]').addEventListener('click', () => {
      if (!resolveDeviceViewport(this.preset, this.landscape).rotates) return;
      this.landscape = !this.landscape;
      this.layout();
      this.runChecks();
      if (this.mode === 'studio') this.applyStudioViewSettings();
    });
    root.querySelector('[data-dp="refresh"]').addEventListener('click', () => this.load(true));
    root.querySelector('[data-dp="open-tab"]').addEventListener('click', () => {
      const url = buildPublishedViewerUrl();
      if (url) window.open(url, '_blank', 'noopener');
      else alert('Save & publish this asset first to get a public viewer link.');
    });
    root.querySelector('[data-dp="close"]').addEventListener('click', () => this.close());
    root.querySelector('[data-dp="studio-mode"]')?.addEventListener('click', () => {
      this.mode = 'studio';
      this.enterStudioFrame();
    });
  }

  /** Touch follows the device class (phones/tablets) unless switched by hand. */
  touchActive() {
    if (hasRealTouch()) return false; // real fingers already reach the page
    const d = resolveDeviceViewport(this.preset, this.landscape);
    const iframeMode = this.mode === 'visitor' || this.mode === 'published';
    return iframeMode && (this.touchOn ?? d.touch);
  }

  applyTouch() {
    const on = this.touchActive();
    this._touch?.setEnabled(on);
    if (this.touchBtn) {
      this.touchBtn.setAttribute('aria-pressed', String(on));
      this.touchBtn.disabled = hasRealTouch() || !(this.mode === 'visitor' || this.mode === 'published');
    }
  }

  renderChrome(d) {
    const host = (() => { try { return new URL(buildPublishedViewerUrl() || location.href).host; } catch (_) { return 'fumoca.co.za'; } })() || 'fumoca.co.za';
    const time = '9:41';
    const top = this.sysTop, bottom = this.sysBottom;
    top.innerHTML = ''; bottom.innerHTML = '';
    top.className = 'dp-sys dp-sys-top'; bottom.className = 'dp-sys dp-sys-bottom';
    Object.assign(top.style, { height: d.inset.top + 'px' });
    Object.assign(bottom.style, { height: d.inset.bottom + 'px' });
    this.island.style.display = 'none';
    const lock = '<svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true"><rect x="1" y="5" width="8" height="7" rx="1.5" fill="currentColor"/><path d="M3 5V3.5a2 2 0 014 0V5" stroke="currentColor" fill="none" stroke-width="1.4"/></svg>';
    if (d.kind === 'laptop' || d.kind === 'desktop') {
      if (!this.browserUi) return;
      top.classList.add('dp-win');
      top.innerHTML = `<div class="dp-tabs"><span class="dp-dots"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></span><span class="dp-tab">FUMOCA</span></div><div class="dp-addr"><span>${lock}&nbsp; ${host}</span></div>`;
      return;
    }
    if (d.notch) {
      const w = d.landscape ? 37 : 126, h = d.landscape ? 126 : 37;
      Object.assign(this.island.style, d.landscape
        ? { display: 'block', width: w + 'px', height: h + 'px', left: '10px', top: (d.screen.height - h) / 2 + 'px' }
        : { display: 'block', width: w + 'px', height: h + 'px', left: (d.screen.width - w) / 2 + 'px', top: '11px' });
    }
    const statusH = d.kind === 'tablet' ? 24 : d.notch ? 54 : 20;
    if (!d.landscape || d.kind === 'tablet') {
      if (d.inset.top >= statusH) {
        top.style.background = d.kind === 'tablet' ? '#1c1d22' : '#000';
        top.innerHTML = `<div class="dp-status" style="height:${statusH}px;${d.notch ? 'padding-top:14px' : 'font-size:12px'}"><span>${time}</span><span style="font-size:12px">●●●● ▮</span></div>`;
        if (d.kind === 'tablet' && this.browserUi) {
          top.innerHTML += `<div style="height:50px;display:flex;align-items:center;padding:0 16px"><div class="dp-url" style="flex:1;height:34px;font-size:14px">${lock} ${host}</div></div>`;
        }
      }
    }
    if (d.kind === 'phone' && this.browserUi && d.inset.bottom > 30) {
      bottom.style.background = '#1c1d22';
      bottom.innerHTML = `<div style="padding:8px 14px 0"><div class="dp-url" style="height:${d.notch ? 40 : 30}px;font-size:${d.notch ? 15 : 13}px">${lock} ${host}</div></div>`;
    }
    if (d.notch) bottom.insertAdjacentHTML('beforeend', '<div class="dp-home"></div>');
  }

  layout() {
    if (!this.root || !this.stage || !this.frame) return;
    const d = resolveDeviceViewport(this.preset, this.landscape, { browserUi: this.browserUi });
    const rect = this.stage.getBoundingClientRect();
    const fit = computeFrameLayout(d.outer.width, d.outer.height, rect.width, rect.height, 20);
    const scale = fit.width / d.outer.width;
    this._scale = scale;
    this._device = d;
    this.frame.style.width = fit.width + 'px';
    this.frame.style.height = fit.height + 'px';
    Object.assign(this.scaler.style, { width: d.outer.width + 'px', height: d.outer.height + 'px', transform: `scale(${scale})` });
    const isComputer = d.kind === 'laptop' || d.kind === 'desktop';
    Object.assign(this.device.style, {
      width: d.screen.width + d.bezel * 2 + 'px', height: d.screen.height + d.bezel * 2 + 'px',
      borderRadius: (isComputer ? d.radius : d.radius + d.bezel * 0.6) + 'px',
      left: '0', top: '0',
    });
    Object.assign(this.screenEl.style, {
      left: d.bezel + 'px', top: d.bezel + 'px', width: d.screen.width + 'px', height: d.screen.height + 'px',
      borderRadius: (isComputer ? 4 : d.radius) + 'px',
    });
    Object.assign(this.viewportEl.style, {
      left: d.inset.left + 'px', top: d.inset.top + 'px', width: d.viewport.width + 'px', height: d.viewport.height + 'px',
    });
    // laptop keyboard deck / desktop stand under the screen
    const deviceH = d.screen.height + d.bezel * 2;
    if (d.kind === 'laptop') {
      Object.assign(this.base.style, { display: 'block', left: '-4%', width: '108%', top: deviceH - 2 + 'px', height: d.below + 'px',
        background: 'linear-gradient(#cfd2d8,#8d9097)', borderRadius: '0 0 18px 18px', boxShadow: '0 18px 40px rgba(0,0,0,.5)' });
    } else if (d.kind === 'desktop') {
      Object.assign(this.base.style, { display: 'block', left: '42%', width: '16%', top: deviceH + 'px', height: d.below + 'px',
        background: 'linear-gradient(#3a3d45,#1d1f24)', borderRadius: '0 0 10px 10px', boxShadow: '0 18px 40px rgba(0,0,0,.5)' });
    } else {
      this.base.style.display = 'none';
    }
    this.renderChrome(d);
    if (this.rotateBtn) this.rotateBtn.disabled = !d.rotates;
    this.applyTouch();
    if (this.meta) {
      const touch = this.touchActive() ? ' · touch' : '';
      this.meta.textContent = `${PRESET_LABEL(this.preset)} · page ${d.viewport.width} × ${d.viewport.height} (screen ${d.screen.width} × ${d.screen.height}) · ${Math.round(scale * 100)}% · ${d.landscape ? 'landscape' : 'portrait'}${touch}${this.mode === 'studio' ? ' · live' : this.mode === 'visitor' ? ' · visitor view' : ''}`;
    }
    const vfit = { width: d.viewport.width, height: d.viewport.height, scale, scalePct: Math.round(scale * 100) };
    if (this.mode === 'studio') this.resizeStudioRenderer(vfit);
    return vfit;
  }

  /** Splats, frame rate and clipped text for what is in the frame now. */
  async runChecks() {
    const token = ++this._checkToken;
    if (!this.perf) return;
    this.perf.classList.remove('is-on', 'is-ok');
    this.perf.textContent = '';
    if (!(this.mode === 'visitor' || this.mode === 'published')) return;
    let win = null;
    try { win = this.iframe?.contentWindow; void win?.document; } catch (_) { win = null; }
    if (!win) return;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // let the scene arrive, then measure for a couple of seconds
    for (let i = 0; i < 40 && token === this._checkToken; i++) {
      if (win._fumocaPublishedSparkMesh || win._fumocaViewerCamera) break;
      await sleep(500);
    }
    if (token !== this._checkToken) return;
    await sleep(1200);
    // a hidden tab or pane throttles frames: no number beats a wrong one
    const visible = document.visibilityState === 'visible';
    const fpsRaw = !visible ? null : await new Promise((resolve) => {
      let frames = 0; const t0 = performance.now();
      const tick = () => {
        frames++;
        if (performance.now() - t0 >= 2000) resolve(frames * 1000 / (performance.now() - t0));
        else try { win.requestAnimationFrame(tick); } catch (_) { resolve(null); }
      };
      try { win.requestAnimationFrame(tick); } catch (_) { resolve(null); }
    });
    if (token !== this._checkToken) return;
    // under ~2 fps the page is being throttled (background pane), not measured
    const fps = Number.isFinite(fpsRaw) && fpsRaw >= 2 ? fpsRaw : null;
    const mesh = win._fumocaPublishedSparkMesh;
    let splats = Number(mesh?.numSplats || mesh?.packedSplats?.numSplats || 0);
    if (!splats && Array.isArray(window.S?.alive)) splats = window.S.alive.reduce((n, a) => n + (a ? 1 : 0), 0);
    else if (!splats && window.S?.alive?.length) { let n = 0; for (const a of window.S.alive) if (a) n++; splats = n; }
    const advice = performanceAdvice(splats, this._device, fps);
    let clipped = [];
    try { clipped = findClippedText(win.document, win); } catch (_) {}
    const lines = [...advice.notes];
    if (clipped.length) {
      lines.push(`${clipped.length} text item${clipped.length > 1 ? 's' : ''} cut off on this screen: ` +
        clipped.slice(0, 3).map((c) => `“${c.text}” (${c.reason})`).join(', ') + (clipped.length > 3 ? '…' : ''));
    }
    const summary = `${splats ? splats.toLocaleString() + ' splats' : 'Scene'}${Number.isFinite(fps) ? ` · ~${Math.round(fps)} fps on this computer (a phone's GPU is slower)` : ''}`;
    this.perf.replaceChildren();
    const head = document.createElement('div'); head.textContent = summary; this.perf.appendChild(head);
    for (const line of lines) { const el = document.createElement('div'); el.textContent = '⚠ ' + line; this.perf.appendChild(el); }
    this.perf.classList.add('is-on');
    if (!lines.length) this.perf.classList.add('is-ok');
    window.__FUMOCA_DEVICE_PREVIEW_CHECKS__ = { preset: this.presetId, landscape: this._device?.landscape, splats, fps, advice, clipped };
  }

  restoreStudioRenderer() {
    try {
      const renderer = window._fumocaGlRenderer || window.renderer;
      const canvas = renderer?.domElement;
      const host = (canvas && canvas.parentElement && canvas.parentElement !== this.studioHost) ? canvas.parentElement : (document.getElementById('viewport') || document.getElementById('canvasHost'));
      if (!renderer || !host) return;
      const w = Math.max(2, host.clientWidth || 2), h = Math.max(2, host.clientHeight || 2);
      renderer.setSize(w, h, false);
      const cam = window.camera || window._fumocaCamera;
      if (cam) { cam.aspect = w / h; cam.updateProjectionMatrix?.(); }
      window.dispatchEvent(new Event('resize'));
      window.dispatchEvent(new CustomEvent('fumoca:presentationResize', { detail: { width: w, height: h, aspect: w / h, mode: 'studio' } }));
    } catch (_) {}
  }

  resizeStudioRenderer(fit) {
    const width = Math.max(2, fit?.width || this.frame?.clientWidth || 2);
    const height = Math.max(2, fit?.height || this.frame?.clientHeight || 2);
    try {
      const renderer = window._fumocaGlRenderer || window.renderer;
      renderer?.setSize?.(width, height, false);
      const cam = window.camera || window._fumocaCamera || window._fumocaViewerCamera;
      if (cam) {
        cam.aspect = width / height;
        cam.updateProjectionMatrix?.();
      }
      window.dispatchEvent(new CustomEvent('fumoca:presentationResize', {
        detail: { width, height, aspect: width / height, mode: 'device-preview' },
      }));
    } catch (_) {}
  }

  async applyStudioViewSettings() {
    const settings = readLookViewSettings();
    if (!settings) return;
    try {
      const THREE = window.THREE || (await import('three'));
      const camera = window.camera || window._fumocaCamera || window._fumocaViewerCamera;
      const controls = window.controls || window._fumocaOrbitControls || window._fumocaViewerControls;
      if (!camera || !controls) return;
      if (!this._savedControls) {
        this._savedControls = {
          min: controls.minDistance,
          max: controls.maxDistance,
          enableZoom: controls.enableZoom,
          enableRotate: controls.enableRotate,
          enablePan: controls.enablePan,
        };
      }
      if (!this._savedCamera) {
        const target = controls.target || { x: 0, y: 0, z: 0 };
        this._savedCamera = {
          camera,
          position: [camera.position.x, camera.position.y, camera.position.z],
          up: [camera.up.x, camera.up.y, camera.up.z],
          target: [target.x, target.y, target.z],
          fov: camera.fov,
        };
      }
      const { ViewController } = await import('./view-settings.js?v=20261216-list02');
      this._viewPreview?.dispose?.();
      this._viewPreview = new ViewController(THREE, camera, controls, settings, {
        domElement: window.renderer?.domElement || controls.domElement,
      });
      this._viewPreview.apply();
    } catch (e) {
      console.warn('[DevicePreview] view settings', e);
    }
  }

  exitLocalFrame() {
    const hadLocalPreview = !!this._localPreview;
    try { this._localPreview?.dispose?.(); } catch (error) { console.warn('[DevicePreview] local preview cleanup', error); }
    this._localPreview = null;
    // studioHost is shared by the isolated local renderer and the temporarily
    // reparented Studio canvas. Never clear it while the Studio canvas is still
    // parked here; exitStudioFrame owns restoring that canvas to the editor.
    if (this.studioHost && (hadLocalPreview || !this._canvasHome)) {
      this.studioHost.style.display = 'none';
      this.studioHost.replaceChildren();
    }
  }

  async enterLocalFrame(source) {
    this.exitStudioFrame();
    this.exitLocalFrame();
    if (this.empty) this.empty.style.display = 'none';
    if (this.iframe) {
      this.iframe.style.display = 'none';
      this.iframe.removeAttribute('src');
    }
    if (this.info) {
      this.info.textContent = source.edited
        ? 'Local PLY preview — isolated Spark renderer using the current edited Gaussian data. Nothing is uploaded.'
        : 'Local PLY preview — isolated Spark renderer using the loaded local Gaussian file. Nothing is uploaded.';
      this.info.classList.add('is-on');
    }
    this.studioHost.style.display = 'block';
    this.studioHost.replaceChildren();
    this.mode = 'local';
    this.layout();
    const token = (this._localLoadToken || 0) + 1;
    this._localLoadToken = token;
    this.studioHost.textContent = 'Loading local Gaussian file…';
    try {
      const { mountLocalGaussianPreview } = await import('./device-preview-local.js?v=20261203-devices02');
      const preview = await mountLocalGaussianPreview(this.studioHost, source.bytes, source.fileName, readLookViewSettings());
      if (token !== this._localLoadToken || !this.root?.classList.contains('is-open') || this.mode !== 'local') {
        preview.dispose();
        return;
      }
      this._localPreview = preview;
    } catch (error) {
      if (token !== this._localLoadToken) return;
      console.error('[DevicePreview] local PLY preview failed', error);
      this.studioHost.innerHTML = '';
      const message = document.createElement('div');
      message.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;text-align:center;color:#ffbf9b;font-size:12px;';
      message.textContent = 'Local PLY preview could not start: ' + (error?.message || String(error));
      this.studioHost.appendChild(message);
    }
  }

  /** The real visitor page, with Studio's unsaved work handed over (same origin). */
  async enterVisitorFrame() {
    this.exitStudioFrame();
    this.exitLocalFrame();
    if (this.empty) this.empty.style.display = 'none';
    if (this.warn) this.warn.classList.remove('is-on');
    this.mode = 'visitor';
    this.layout();
    // latest present data (poster, text, steps, parts, laces, look/view settings)
    try { window.dispatchEvent(new CustomEvent('fumoca:beforePublish')); } catch (_) {}
    window.__FUMOCA_STUDIO_PREVIEW__ = window.__FUMOCA_PRESENT__ || window._fumocaCurrentRecord?.meta?.present || null;
    window.__FUMOCA_STUDIO_PREVIEW_HOTSPOTS__ = Array.isArray(window._fumocaHotspots) ? window._fumocaHotspots : null;
    // Camera Director views as they are now (saved or not); the page plays them read-only
    try { window.__FUMOCA_STUDIO_PREVIEW_CAMERA__ = window.Fumoca4D?.getStates?.() || []; } catch (_) { window.__FUMOCA_STUDIO_PREVIEW_CAMERA__ = []; }
    let blob = null;
    try { blob = await window.FumocaStudioHooks.previewPly(); } catch (error) { console.warn('[DevicePreview] visitor scan', error); }
    if (this.mode !== 'visitor' || !this.root?.classList.contains('is-open')) return null;
    if (!blob) {
      if (this.info) { this.info.textContent = 'Could not prepare this scan for the visitor view — try Local PLY or Live Studio.'; this.info.classList.add('is-on'); }
      return null;
    }
    if (this._visitorBlobUrl) URL.revokeObjectURL(this._visitorBlobUrl);
    this._visitorBlobUrl = URL.createObjectURL(blob);
    const u = new URL('viewer.html', location.href);
    u.searchParams.set('public', '1');
    u.searchParams.set('studioPreview', '1');
    u.searchParams.set('fileType', 'ply');
    u.searchParams.set('file', this._visitorBlobUrl);
    if (this.info) {
      this.info.textContent = 'Visitor view — the real public page with your unsaved changes: start view, zoom limits & locks, poster, text, steps, hotspots, parts and laces. Nothing is uploaded.';
      this.info.classList.add('is-on');
    }
    if (this.iframe) { this.iframe.style.display = 'block'; this.iframe.setAttribute('src', u.toString()); }
    this.layout();
    return u.toString();
  }

  enterStudioFrame() {
    this.exitLocalFrame();
    if (this.empty) this.empty.style.display = 'none';
    if (this.iframe) {
      this.iframe.style.display = 'none';
      this.iframe.removeAttribute('src');
    }
    if (this.info) {
      this.info.textContent = 'Live Studio — the editor\'s own scene in this screen shape, with your Look settings (zoom limits, locks, spin). Not the visitor page: use Visitor view for that.';
      this.info.classList.add('is-on');
    }
    this._checkToken++;
    this.perf?.classList.remove('is-on', 'is-ok');
    const canvas =
      window._fumocaCaptureCanvas ||
      window._fumocaGlRenderer?.domElement ||
      window.renderer?.domElement ||
      document.querySelector('#viewport canvas') ||
      document.querySelector('#canvasHost canvas');
    if (this.studioHost && canvas) {
      if (!this._canvasHome) {
        this._canvasHome = { parent: canvas.parentElement, next: canvas.nextSibling };
      }
      this.studioHost.style.display = 'block';
      this.studioHost.appendChild(canvas);
      Object.assign(canvas.style, {
        position: 'absolute', inset: '0', width: '100%', height: '100%',
        maxWidth: '100%', maxHeight: '100%',
      });
    } else if (this.studioHost) {
      this.studioHost.style.display = 'block';
      this.studioHost.innerHTML = '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:rgba(255,255,255,.5);font-size:12px;padding:16px;text-align:center">Live canvas not found — open a splat in Studio first.</div>';
    }
    this.mode = 'studio';
    this.layout();
    this.applyStudioViewSettings();
  }

  exitStudioFrame() {
    this._viewPreview?.dispose?.();
    this._viewPreview = null;
    if (this._savedControls) {
      const c = window.controls || window._fumocaOrbitControls || window._fumocaViewerControls;
      if (c) {
        Object.assign(c, {
          minDistance: this._savedControls.min,
          maxDistance: this._savedControls.max,
          enableZoom: this._savedControls.enableZoom,
          enableRotate: this._savedControls.enableRotate,
          enablePan: this._savedControls.enablePan,
        });
        c.update?.();
      }
      this._savedControls = null;
    }
    if (this._savedCamera) {
      const saved = this._savedCamera;
      const camera = saved.camera;
      const controls = window.controls || window._fumocaOrbitControls || window._fumocaViewerControls;
      try {
        camera.position.set(...saved.position);
        camera.up.set(...saved.up);
        if (Number.isFinite(saved.fov)) camera.fov = saved.fov;
        controls?.target?.set?.(...saved.target);
        camera.updateProjectionMatrix?.();
        camera.lookAt(...saved.target);
        controls?.update?.();
      } catch (error) { console.warn('[DevicePreview] camera restore', error); }
      this._savedCamera = null;
    }
    const canvas = this.studioHost?.querySelector('canvas');
    if (canvas && this._canvasHome?.parent) {
      const { parent, next } = this._canvasHome;
      if (next && next.parentElement === parent) parent.insertBefore(canvas, next);
      else parent.appendChild(canvas);
      Object.assign(canvas.style, {
        position: '', inset: '', left: '', top: '', width: '100%', height: '100%',
        maxWidth: '', maxHeight: '',
      });
      try {
        const host = document.getElementById('viewport') || document.getElementById('canvasHost') || parent;
        const w = Math.max(2, host.clientWidth || 2);
        const h = Math.max(2, host.clientHeight || 2);
        const renderer = window._fumocaGlRenderer || window.renderer;
        renderer?.setSize?.(w, h, false);
        const cam = window.camera || window._fumocaCamera;
        if (cam) { cam.aspect = w / h; cam.updateProjectionMatrix?.(); }
      } catch (_) {}
    }
    this._canvasHome = null;
    // Always give Studio's own view back its full size. The local preview
    // draws with its own renderer (Studio's canvas never moves), but Studio's
    // renderer and camera were still sized to the phone frame — leaving the
    // scene stretched sideways after closing.
    this.restoreStudioRenderer();
    if (this.studioHost) {
      this.studioHost.style.display = 'none';
      this.studioHost.innerHTML = '';
    }
    if (this.info) this.info.classList.remove('is-on');
  }

  load(force = false) {
    const url = buildPublishedViewerUrl();
    if (this.warn) this.warn.classList.toggle('is-on', isStudioDirty());
    const chooseLocalSource = async () => {
      const mod = await import('./device-preview-local.js?v=20261203-devices02');
      return mod.getLocalGaussianPreviewBytes(window.S || {});
    };
    const selectMode = async () => {
      const source = await chooseLocalSource();
      const wanted = this.requestedMode || 'auto';
      const canVisitor = typeof window.FumocaStudioHooks?.previewPly === 'function' && !!window.S?.alive?.length;
      const target = wanted === 'auto' ? (canVisitor ? 'visitor' : source ? 'local' : url ? 'published' : 'studio') : wanted;
      if (this.modeSelect) {
        const localOption = this.modeSelect.querySelector('option[value="local"]');
        const publishedOption = this.modeSelect.querySelector('option[value="published"]');
        if (localOption) localOption.disabled = !source;
        if (publishedOption) publishedOption.disabled = !url;
        const visitorOption = this.modeSelect.querySelector('option[value="visitor"]');
        if (visitorOption) visitorOption.disabled = !canVisitor;
        this.modeSelect.value = target;
      }
      if (target === 'visitor' && canVisitor) return this.enterVisitorFrame();
      if (target === 'published') {
        if (!url) {
          this.exitLocalFrame();
          this.exitStudioFrame();
          this.mode = 'published';
          if (this.info) { this.info.textContent = 'No published viewer URL is available. Save and publish this asset first.'; this.info.classList.add('is-on'); }
          if (this.empty) this.empty.style.display = 'flex';
          if (this.iframe) this.iframe.style.display = 'none';
          this.layout();
          return null;
        }
        this.exitLocalFrame();
        this.mode = 'published';
        this.exitStudioFrame();
        if (this.empty) this.empty.style.display = 'none';
        if (this.info) this.info.classList.remove('is-on');
        if (this.iframe) {
          this.iframe.style.display = 'block';
          const finalUrl = force ? url + (url.includes('?') ? '&' : '?') + '_dp=' + Date.now() : url;
          if (force || this.iframe.getAttribute('src') !== url) this.iframe.setAttribute('src', finalUrl);
        }
        this.layout();
        return url;
      }
      if (target === 'local') {
        if (!source) {
          this.exitLocalFrame();
          this.exitStudioFrame();
          this.mode = 'local';
          if (this.info) { this.info.textContent = 'No local Gaussian PLY is loaded. Open a Gaussian .ply file in Studio first.'; this.info.classList.add('is-on'); }
          if (this.iframe) { this.iframe.style.display = 'none'; this.iframe.removeAttribute('src'); }
          if (this.empty) this.empty.style.display = 'flex';
          this.layout();
          return null;
        }
        return this.enterLocalFrame(source);
      }
      this.mode = 'studio';
      if (this.iframe) { this.iframe.style.display = 'none'; this.iframe.removeAttribute('src'); }
      if (this.info) this.info.classList.remove('is-on');
      this.enterStudioFrame();
      return null;
    };
    return selectMode().catch((error) => {
      console.error('[DevicePreview] mode selection failed', error);
      this.mode = 'studio';
      this.enterStudioFrame();
      return null;
    });
  }


  open(options = {}) {
    this.ensureDom();
    if (options.presetId) this.presetId = options.presetId;
    if (options.mode) this.requestedMode = options.mode;
    if (typeof options.landscape === 'boolean') this.landscape = options.landscape;
    const sel = this.root.querySelector('[data-dp="preset"]');
    if (sel) sel.value = this.presetId;
    if (this.modeSelect) this.modeSelect.value = this.requestedMode;
    this.root.classList.add('is-open');
    document.body.classList.add('fumoca-device-preview-open');
    window.addEventListener('keydown', this._onKey);
    window.addEventListener('resize', this._onResize);
    this.layout();
    this.load(!!options.refresh);
    window.dispatchEvent(new CustomEvent('fumoca:devicePreview', { detail: { open: true, preset: this.presetId, mode: this.mode } }));
  }

  close() {
    if (!this.root) return;
    this._localLoadToken = (this._localLoadToken || 0) + 1;
    this.exitLocalFrame();
    this.exitStudioFrame();
    this.root.classList.remove('is-open');
    document.body.classList.remove('fumoca-device-preview-open');
    window.removeEventListener('keydown', this._onKey);
    window.removeEventListener('resize', this._onResize);
    if (this.iframe) {
      this.iframe.removeAttribute('src');
      this.iframe.style.display = 'none';
    }
    if (this._visitorBlobUrl) { URL.revokeObjectURL(this._visitorBlobUrl); this._visitorBlobUrl = null; }
    window.dispatchEvent(new CustomEvent('fumoca:devicePreview', { detail: { open: false } }));
  }

  toggle() {
    if (this.root?.classList.contains('is-open')) this.close();
    else this.open();
  }
}

let controller = null;

export function getDevicePreview() {
  if (!controller) controller = new DevicePreviewController();
  return controller;
}

export function openDevicePreview(options) {
  return getDevicePreview().open(options);
}

export function closeDevicePreview() {
  return getDevicePreview().close();
}

export function mountDevicePreviewFab() {
  ensureStyles();
  markDirtyFromEvents();
  if (document.getElementById('fumocaDevicePreviewFab')) return getDevicePreview();
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'fumocaDevicePreviewFab';
  btn.title = 'Preview on phone, tablet and desktop — uses Look zoom limits & locks';
  btn.textContent = '📱 Devices';
  btn.addEventListener('click', () => getDevicePreview().toggle());
  document.body.appendChild(btn);
  window.FumocaDevicePreview = {
    open: openDevicePreview,
    close: closeDevicePreview,
    toggle: () => getDevicePreview().toggle(),
    presets: DEVICE_PRESETS,
    buildPublishedViewerUrl,
    isStudioDirty,
    computeFrameLayout,
    resolveDeviceSize,
    get controller() { return getDevicePreview(); },
  };
  return getDevicePreview();
}

function PRESET_LABEL(p) { return p?.label || p?.id || 'Device'; }

const isStudio = typeof window !== 'undefined' && typeof document !== 'undefined' && (
  /\/edit(?:\.html)?/i.test(location.pathname) ||
  document.body?.dataset?.fumocaStudio === '1');
if (isStudio) {
  const boot = () => { try { mountDevicePreviewFab(); } catch (e) { console.warn('[DevicePreview]', e); } };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
  setTimeout(boot, 1200);
  setTimeout(boot, 3000);
}
