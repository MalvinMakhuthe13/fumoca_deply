import { safeHttpUrl, safeMediaUrl } from './safe-url.js';
import { playFlash } from './press-flash.js';
/**
 * FUMOCA Hotspot Actions v1
 * ══════════════════════════════════════════════════════════════════════════
 * Multi-action hotspots: one hotspot pin with multiple buttons, each
 * running its own action. Turns the viewer into a product configurator.
 *
 * Example: a hotspot on a car with three buttons:
 *   [▶ Engine sound]    → plays audio loop, stop-on-leave
 *   [📷 View interior]  → opens nested splat of interior
 *   [📄 Spec sheet]     → opens info card with PDF link
 *
 * Schema — extends the existing hotspot record with an optional `actions`
 * array. Hotspots without `actions` keep behaving as single-action legacy
 * hotspots, so existing data keeps working without migration.
 *
 *   {
 *     id: 'hs_...',
 *     title: 'Driver side',
 *     x: 48, y: 62,                         // percentages on the stage
 *     actions: [                            // NEW — optional
 *       { id: 'a1', label: 'Engine sound', icon: '🔊',
 *         action: { type: 'audio', url: 'https://...engine.mp3', loop: true } },
 *       { id: 'a2', label: 'Interior', icon: '🛋️',
 *         action: { type: 'nested_splat', splatId: 'spl_interior_123' } },
 *       { id: 'a3', label: 'Quote', icon: '📩',
 *         action: { type: 'link', url: 'https://dealer.co.za/quote?car=XYZ' } }
 *     ]
 *   }
 *
 * Supported action types (all documented in the runAction switch below):
 *   - audio         play an audio file (loop:true for engine sounds, etc)
 *   - audio_stop    stop whatever is currently playing
 *   - video         open a video overlay (modal)
 *   - link          open an external URL
 *   - nested_splat  open a nested splat viewer (existing behaviour)
 *   - info          show an info card with markdown body
 *   - state         dispatch a state-change event (for configurator demos)
 *   - fly           fly the camera to a given view on the parent viewer
 *   - multi         run a sequence of actions
 *   - flash         a burst of light at the hotspot (camera flash, lamp)
 *   - walk          walk the visitor to this spot (solid scenes)
 *   - screen        a TV / phone screen: power on-off, next / previous page
 *   - balls         drop bouncing balls here (solid scenes)
 * ══════════════════════════════════════════════════════════════════════════
 */

// Track the currently-playing audio so new triggers can cancel the old one.
// Scoped to module, not per-hotspot — a configurator should typically only
// have one audio source playing at a time (engine vs horn, etc).
let _currentAudio = null;

/**
 * Stop any audio started by runAction. Safe to call multiple times.
 */
export function stopAllAudio() {
  if (!_currentAudio) return;
  try {
    _currentAudio.pause();
    _currentAudio.currentTime = 0;
  } catch (_) {
    // Media elements can throw on pause() if the element is in an odd state
    // (e.g., removed from DOM mid-playback). Nothing useful to do here.
  }
  _currentAudio = null;
}

/**
 * Play an audio URL. `loop` makes it continue (engine sound); otherwise
 * it plays once and stops.
 *
 * Mobile browsers require a user gesture to start audio — this function
 * only ever runs from button clicks, so that constraint is satisfied
 * naturally. If play() is rejected anyway (e.g., iOS low-power mode),
 * we swallow it silently rather than crashing the hotspot.
 */
function playAudio(url, { loop = false, volume = 1.0 } = {}) {
  if (!url) return Promise.resolve();
  stopAllAudio();
  const audio = new Audio(url);
  audio.preload = 'auto';
  audio.loop = !!loop;
  audio.volume = Math.max(0, Math.min(1, volume));
  _currentAudio = audio;
  const p = audio.play();
  if (p?.catch) p.catch(() => { /* autoplay rejected — not fatal */ });
  return p || Promise.resolve();
}

/**
 * Open a video in a modal overlay. Creates the overlay lazily on first use.
 * The overlay is reused across calls.
 */
function getVideoOverlay() {
  let overlay = document.getElementById('fumocaVideoOverlay');
  if (overlay) return overlay;
  overlay = document.createElement('div');
  overlay.id = 'fumocaVideoOverlay';
  // Inline styles so this works even if the host page has no stylesheet
  // configured for us. Styling is deliberately minimal/dark/professional.
  Object.assign(overlay.style, {
    position: 'fixed', inset: '0',
    background: 'rgba(0,0,0,.88)',
    display: 'none',
    alignItems: 'center', justifyContent: 'center',
    zIndex: '99999',
    backdropFilter: 'blur(8px)',
  });
  overlay.innerHTML = `
    <video id="fumocaVideoOverlayPlayer" controls playsinline
      style="max-width:92vw; max-height:88vh; border-radius:14px; box-shadow:0 40px 80px rgba(0,0,0,.6); background:#000;"></video>
    <button id="fumocaVideoOverlayClose" aria-label="Close"
      style="position:absolute; top:20px; right:20px; width:44px; height:44px; border-radius:50%; border:0; background:rgba(255,255,255,.1); color:#fff; font-size:24px; cursor:pointer;">×</button>
  `;
  document.body.appendChild(overlay);
  const close = overlay.querySelector('#fumocaVideoOverlayClose');
  const player = overlay.querySelector('#fumocaVideoOverlayPlayer');
  const hide = () => {
    overlay.style.display = 'none';
    try { player.pause(); player.src = ''; } catch (_) {}
  };
  close.addEventListener('click', hide);
  overlay.addEventListener('click', e => { if (e.target === overlay) hide(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && overlay.style.display !== 'none') hide();
  });
  return overlay;
}

function showVideo(url) {
  url = safeMediaUrl(url);
  if (!url) return;
  const overlay = getVideoOverlay();
  const player = overlay.querySelector('#fumocaVideoOverlayPlayer');
  player.src = url;
  overlay.style.display = 'flex';
  player.play?.().catch(() => {});
}

/**
 * Open an info card — a small dismissible modal with a title, optional
 * icon, and a markdown-ish body (we do NOT parse markdown; we render text
 * with basic newline handling, to keep the attack surface small).
 */
function getInfoCard() {
  let card = document.getElementById('fumocaInfoCard');
  if (card) return card;
  card = document.createElement('div');
  card.id = 'fumocaInfoCard';
  Object.assign(card.style, {
    position: 'fixed', inset: '0',
    background: 'rgba(0,0,0,.72)', backdropFilter: 'blur(6px)',
    display: 'none', alignItems: 'center', justifyContent: 'center',
    zIndex: '99998',
  });
  card.innerHTML = `
    <div id="fumocaInfoCardBody"
      style="background:#0e1118; color:#eaeaea; padding:28px 32px; max-width:540px; width:90vw; border-radius:18px; box-shadow:0 40px 80px rgba(0,0,0,.6); font-family:system-ui,-apple-system,sans-serif;">
      <div id="fumocaInfoCardTitle" style="font-weight:700; font-size:19px; margin-bottom:12px;"></div>
      <div id="fumocaInfoCardText" style="font-size:15px; line-height:1.55; white-space:pre-wrap; color:rgba(255,255,255,.82);"></div>
      <div id="fumocaInfoCardActions" style="margin-top:18px; display:flex; gap:10px; justify-content:flex-end;"></div>
    </div>
  `;
  document.body.appendChild(card);
  card.addEventListener('click', e => { if (e.target === card) card.style.display = 'none'; });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && card.style.display !== 'none') card.style.display = 'none';
  });
  return card;
}

function showInfo({ title, body, cta }) {
  const card = getInfoCard();
  card.querySelector('#fumocaInfoCardTitle').textContent = title || '';
  card.querySelector('#fumocaInfoCardText').textContent = body || '';
  const actions = card.querySelector('#fumocaInfoCardActions');
  actions.innerHTML = '';

  const ctaUrl = safeHttpUrl(cta?.url);
  if (ctaUrl && cta?.label) {
    const a = document.createElement('a');
    a.href = ctaUrl;
    a.target = '_blank';
    a.rel = 'noopener';
    a.textContent = cta.label;
    Object.assign(a.style, {
      background: '#c8ff00', color: '#0b0e14', padding: '10px 18px',
      borderRadius: '10px', fontWeight: '700', textDecoration: 'none',
      fontSize: '14px',
    });
    actions.appendChild(a);
  }
  const close = document.createElement('button');
  close.textContent = 'Close';
  Object.assign(close.style, {
    background: 'rgba(255,255,255,.08)', color: '#fff', border: '0',
    padding: '10px 18px', borderRadius: '10px', cursor: 'pointer',
    fontSize: '14px',
  });
  close.addEventListener('click', () => card.style.display = 'none');
  actions.appendChild(close);
  card.style.display = 'flex';
}

/**
 * The central dispatch. Given an action object from a hotspot's
 * actions[].action, run it. The `context` object gives the runner access
 * to the host viewer — specifically `context.viewer` (for fly-to),
 * `context.hotspot` (the parent hotspot record), and `context.host`
 * (a DOM element where overlays should live).
 *
 * Unknown types log a warning and no-op — important because future
 * hotspots authored against newer schema might load in older viewers,
 * and we do not want a 404 in the action list to kill the whole viewer.
 */
// Tracks open/closed state per layer for the live app's snap-toggle animate
// path (see the 'animate' case below) — in-memory only, resets on page
// reload, which is fine: a freshly loaded scene is always in its "closed"
// baseline state anyway.
const _liveAnimateOpenState = new Map();

export async function runAction(action, context = {}) {
  if (!action || typeof action !== 'object') return;

  switch (action.type) {
    case 'audio':
      return playAudio(action.url, {
        loop: !!action.loop,
        volume: action.volume,
      });

    case 'audio_stop':
      return stopAllAudio();

    case 'flash':
      // A burst of light where the visitor pressed (or at the hotspot).
      // context.point is in client pixels; press-flash.js falls back to the
      // middle of the 3D view without one.
      return playFlash(
        { color: action.color, strength: action.strength, durationMs: action.durationMs },
        context.point || null,
      );

    case 'video':
      return showVideo(action.url);

    case 'link':
      if (action.url) {
        // rel=noopener prevents the opened page from reaching back into ours
        // via window.opener. Always include it for external links.
        { const safe = safeHttpUrl(action.url); if (safe) window.open(safe, '_blank', 'noopener,noreferrer'); }
      }
      return;

    case 'nested_splat':
      // Delegate to the existing hotspot-pro module if present. If not, do
      // it ourselves with an iframe — same behavior, no new overlay needed.
      if (window.FumocaHotspotPro?.openNestedSplat && action.splatId) {
        return window.FumocaHotspotPro.openNestedSplat({
          overlaySplatId: action.splatId,
          title: action.title,
        });
      }
      if (action.splatId) {
        const url = `viewer.html?splatId=${encodeURIComponent(action.splatId)}`;
        window.open(url, '_blank', 'noopener');
      }
      return;

    case 'info':
      return showInfo({
        title: action.title || context.hotspot?.title,
        body: action.body || '',
        cta: action.cta,
      });

    case 'walkthrough': {
      // Outside ↔ inside space graph (property / vehicle)
      const wt = window.FUMOCA_Walkthrough;
      if (wt?.handleWalkthroughAction) {
        await wt.handleWalkthroughAction(action, context);
      } else {
        // Fallback: treat as nested splat if splatId provided
        if (action.splatId || action.toSplatId) {
          const id = action.splatId || action.toSplatId;
          const url = new URL(location.href);
          url.searchParams.set('splatId', id);
          location.href = url.toString();
        } else {
          console.warn('[hotspot] walkthrough action but Walkthrough module not loaded');
        }
      }
      break;
    }
    case 'state': {
      // Dispatch a CustomEvent that the host page / embed can listen for.
      // Configurators use this to change colours, toggle doors, etc.
      const detail = {
        key: action.key,
        value: action.value,
        hotspotId: context.hotspot?.id,
      };
      window.dispatchEvent(new CustomEvent('fumoca:hotspot:state', { detail }));
      return;
    }

    case 'fly':
      // Delegate to whichever fly-to system the host viewer provides.
      // hotspot-pro already has `flyToHotspot`. For a raw target we try
      // `viewer.flyTo(action.target)` if the viewer exposes it.
      if (action.hotspotId && window.FumocaHotspotPro?.jumpToHotspotById) {
        return window.FumocaHotspotPro.jumpToHotspotById(action.hotspotId);
      }
      if (context.viewer?.flyTo && action.target) {
        return context.viewer.flyTo(action.target);
      }
      return;

    case 'multi': {
      // Sequential execution — each action waits for the previous one's
      // Promise (if any) before running.
      //
      // Each step may be a bare action object (old shape — uses the single
      // shared `action.delay` after every step, same as before) or
      // `{action, delayAfter}` (new — a distinct pause after THIS step).
      // Without this, there was no way to express "open door, wait 1s, open
      // trunk, wait 300ms, close door" — only a single uniform gap between
      // every step regardless of what it was.
      if (!Array.isArray(action.actions)) return;
      for (const step of action.actions) {
        const sub = step?.action ?? step;
        await runAction(sub, context);
        const wait = step?.delayAfter ?? action.delay;
        if (wait) await new Promise(r => setTimeout(r, wait));
      }
      return;
    }

    case 'animate': {
      // Two real, verified execution paths depending on which viewer is
      // actually running this NIF:
      //
      // 1. LIVE APP (viewer.html / edit.html) — no smooth per-frame motion
      //    is possible here (see js/modules/nif-part-toggle.js for exactly
      //    why: the third-party splat renderer has no supported fast path
      //    for moving points post-load, and a prior blob-URL scene-swap
      //    attempt was found unreliable and abandoned in this codebase).
      //    Instead: action.openNifUrl (baked once at authoring time via
      //    nif-part-toggle.js's authorPartToggle()) is a real uploaded file
      //    for the "open" state. Toggling swaps the whole loaded scene
      //    between original and that file — a real, reliable snap, not
      //    a guess at undocumented library internals.
      //
      // 2. engine-next PROTOTYPE (engine-next/editor/index.html only, not
      //    the live app) — smooth per-frame hinge/slide via NIFAnimator.js,
      //    when window._nifRenderer is present.
      if (action.openNifUrl && window._fumocaApplyRendererPreview) {
        const isOpen = _liveAnimateOpenState.get(action.layer);
        if (isOpen) {
          window._fumocaRestoreRendererPreview?.();
          _liveAnimateOpenState.set(action.layer, false);
        } else {
          window._fumocaApplyRendererPreview(action.openNifUrl);
          _liveAnimateOpenState.set(action.layer, true);
        }
        return;
      }

      const renderer = context.viewer?.renderer || window._nifRenderer;
      if (!renderer?.playHingeAnimation) {
        console.warn('[FumocaHotspotActions] No animate path available — ' +
          'live app needs action.openNifUrl (see nif-part-toggle.js), or the ' +
          'engine-next prototype needs an active NIFRenderer. Neither found.');
        return;
      }
      if (!action.layer) {
        console.warn('[FumocaHotspotActions] animate action missing required "layer" field.');
        return;
      }
      if (action.kind === 'slide') {
        return void renderer.playSlideAnimation(action.layer, {
          direction: action.direction,
          distance: action.distance,
          durationMs: action.durationMs,
          toggle: action.toggle,
        });
      }
      renderer.playHingeAnimation(action.layer, {
        pivot: action.pivot,
        axis: action.axis,
        angleDeg: action.angleDeg,
        durationMs: action.durationMs,
        toggle: action.toggle,
      });
      return;
    }

    case 'part': {
      // Smoothly open / close a moving part (car door, bonnet, cap, recliner…)
      const parts = window.FumocaParts;
      if (!parts?.run || !action.partId) { console.warn('[FumocaHotspotActions] part action: no moving parts loaded'); return; }
      // a product step (perfume: cap off → spray): earlier steps run first when needed
      if (action.step && parts.runStep) return parts.runStep(String(action.partId));
      return parts.run(String(action.partId), ['open', 'close', 'toggle'].includes(action.to) ? action.to : 'toggle');
    }

    case 'paint': {
      // Colour choices: a visitor switches a part's colour (car body, cap, sofa)
      const parts = window.FumocaParts;
      if (!parts?.paint || !action.partId) { console.warn('[FumocaHotspotActions] paint action: no moving parts loaded'); return; }
      const hex = /^#[0-9a-f]{6}$/i.test(action.hex || '') ? action.hex : null;
      return parts.paint(String(action.partId), hex);
    }

    case 'lock': {
      // the car's central locking, a safe: lets visitors open a locked part (or locks it again)
      const parts = window.FumocaParts; const to = ['lock', 'unlock', 'toggle'].includes(action.to) ? action.to : 'toggle';
      const ok = parts?.setLocked?.(action.partId, to);
      if (!ok) console.warn('[FumocaHotspotActions] lock action: no such part', action.partId);
      return ok;
    }

    case 'effect': {
      // smoke / steam / fizz placed in the scene: start or stop it
      const fx = window._fumocaFx || window.FumocaFx?.live;
      if (!fx) { console.warn('[FumocaHotspotActions] effect action: no effects in this scene (Parts → Smoke, steam, fizz)'); return; }
      return fx.trigger(action.fxId, ['on', 'off'].includes(action.to) ? action.to === 'on' : 'toggle');
    }

    case 'screen': {
      // TV / phone / car display: power, next and previous page
      const sc = window._fumocaScreens || window.FumocaScreensStudio;
      if (!sc) { console.warn('[FumocaHotspotActions] screen action: no interactive screen in this scene (Guide → screens with pages)'); return; }
      const id = action.screenId || '*', op = ['power', 'on', 'off', 'next', 'prev', 'home'].includes(action.op) ? action.op : 'power';
      if (op === 'home') return sc.home?.(id);
      if (op === 'next' || op === 'prev') return sc.step(id, op === 'next' ? 1 : -1);
      return sc.setPower(id, op === 'power' ? 'toggle' : op, { sound: !!action.sound });
    }

    case 'walk':
    case 'balls': {
      // Solid scenes: walk the visitor to this spot, or drop balls here
      const play = window._fumocaSolid || window.FumocaCollision?.play;
      const pt = Array.isArray(action.point) && action.point.length === 3 && action.point.every(Number.isFinite) ? action.point : null;
      if (!play || !pt) { console.warn(`[FumocaHotspotActions] ${action.type} action: the scene isn't solid (Studio → Solid · Play)`); return; }
      if (action.type === 'walk') return play.walkToWorld(pt);
      return play.dropBalls(pt, Math.max(1, Math.min(12, Math.round(+action.count || 5))));
    }

    case 'explode': {
      // Exploded view: the product's parts fly apart (or back together)
      const parts = window.FumocaParts;
      if (!parts?.explode) { console.warn('[FumocaHotspotActions] explode action: no moving parts loaded'); return; }
      return parts.explode(['open', 'close', 'toggle'].includes(action.to) ? action.to : 'toggle');
    }

    case 'lighting': {
      // Light switch (a lamp) or a whole-scene mood change.
      const look = window.FumocaLook;
      const viewerLight = window._fumocaLighting;
      if (action.lampId) {
        const to = ['on', 'off', 'toggle'].includes(action.to) ? action.to : 'toggle';
        if (look?.setLamp) return look.setLamp(String(action.lampId), to);
        if (viewerLight?.setLamp) return viewerLight.setLamp(String(action.lampId), to);
        console.warn('[FumocaHotspotActions] lighting action: no lighting on this scan');
        return;
      }
      if (action.mood) {
        if (look?.setMood) return look.setMood(String(action.mood));
        if (viewerLight) {
          const m = await import('./splat-lighting.js?v=20261217-grade1');
          const next = { ...m.moodSettings(String(action.mood), viewerLight.settings), lamps: viewerLight.settings.lamps };
          return viewerLight.apply(next.enabled ? next : { ...viewerLight.settings, enabled: false });
        }
      }
      return;
    }

    default:
      console.warn('[FumocaHotspotActions] Unknown action type:', action.type, action);
      return;
  }
}

/**
 * Render the action buttons for a hotspot into an existing container.
 * The container is typically the hotspot's info panel body.
 *
 * Returns the created root element for the caller to further decorate.
 */
export function renderActionButtons(hotspot, container, context = {}) {
  if (!hotspot || !Array.isArray(hotspot.actions) || !container) return null;
  const wrap = document.createElement('div');
  wrap.className = 'fumoca-hotspot-actions';
  Object.assign(wrap.style, {
    display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '14px',
  });

  for (const a of hotspot.actions) {
    if (!a || !a.action) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fumoca-action-btn';
    btn.dataset.actionId = a.id || '';
    btn.dataset.actionType = a.action.type || '';
    Object.assign(btn.style, {
      background: 'rgba(200,255,0,.12)',
      border: '1px solid rgba(200,255,0,.35)',
      color: '#c8ff00',
      padding: '10px 14px',
      borderRadius: '10px',
      cursor: 'pointer',
      fontSize: '13px',
      fontWeight: '700',
      fontFamily: 'inherit',
      display: 'flex', alignItems: 'center', gap: '6px',
      transition: 'background .18s ease, transform .08s ease',
    });
    btn.addEventListener('mouseenter', () => {
      btn.style.background = 'rgba(200,255,0,.22)';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.background = 'rgba(200,255,0,.12)';
    });
    btn.addEventListener('pointerdown', () => {
      btn.style.transform = 'scale(.96)';
    });
    btn.addEventListener('pointerup', () => {
      btn.style.transform = '';
    });
    const swatch = a.action.type === 'paint' && /^#[0-9a-f]{6}$/i.test(a.action.hex || '') ? a.action.hex : (a.action.type === 'paint' ? 'scan' : null);
    const dot = swatch ? `<span aria-hidden="true" style="width:14px;height:14px;border-radius:50%;border:1px solid rgba(255,255,255,.5);display:inline-block;background:${swatch === 'scan' ? 'conic-gradient(#999,#eee,#999)' : swatch}"></span>` : '';
    btn.innerHTML = `${dot || (a.icon ? `<span aria-hidden="true">${escapeHtml(a.icon)}</span>` : '')}<span>${escapeHtml(a.label || a.action.type)}</span>`;
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      // Visual feedback that the action fired — brief highlight
      const prev = btn.style.background;
      btn.style.background = 'rgba(200,255,0,.35)';
      setTimeout(() => { btn.style.background = prev; }, 180);
      try {
        await runAction(a.action, { ...context, hotspot });
      } catch (err) {
        console.warn('[FumocaHotspotActions] Action failed:', err);
      }
      // Fire a tracking event so the host page / analytics can count usage.
      window.dispatchEvent(new CustomEvent('fumoca:hotspot:action', {
        detail: { hotspotId: hotspot.id, actionId: a.id, type: a.action.type },
      }));
    });
    wrap.appendChild(btn);
  }

  container.appendChild(wrap);
  return wrap;
}

/**
 * Minimal HTML escape. We never render user-authored content as HTML — all
 * labels/icons go through this and end up as text nodes effectively.
 */
function escapeHtml(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validate a hotspot's actions array. Returns { valid, errors[] }. Useful
 * in the authoring UI to give authors immediate feedback before saving.
 */
export function validateActions(actions) {
  const errors = [];
  if (!Array.isArray(actions)) {
    return { valid: false, errors: ['actions must be an array'] };
  }
  const KNOWN = new Set(['audio', 'audio_stop', 'video', 'link',
    'nested_splat', 'info', 'state', 'fly', 'multi', 'animate', 'part', 'lighting', 'explode', 'walk', 'balls', 'screen', 'effect', 'lock', 'paint', 'flash']);
  actions.forEach((a, idx) => {
    if (!a || typeof a !== 'object') {
      errors.push(`[${idx}] action entry is not an object`);
      return;
    }
    if (!a.label && !a.icon) {
      errors.push(`[${idx}] needs either a label or an icon so users can see the button`);
    }
    if (!a.action || typeof a.action !== 'object') {
      errors.push(`[${idx}] missing inner 'action' object`);
      return;
    }
    if (!KNOWN.has(a.action.type)) {
      errors.push(`[${idx}] unknown action.type "${a.action.type}"`);
    }
    // Type-specific checks
    if (a.action.type === 'audio' && !a.action.url) {
      errors.push(`[${idx}] audio action missing url`);
    }
    if (a.action.type === 'video' && !a.action.url) {
      errors.push(`[${idx}] video action missing url`);
    }
    if (a.action.type === 'link' && !a.action.url) {
      errors.push(`[${idx}] link action missing url`);
    }
    if (a.action.type === 'nested_splat' && !a.action.splatId) {
      errors.push(`[${idx}] nested_splat action missing splatId`);
    }
    if (a.action.type === 'multi' && !Array.isArray(a.action.actions)) {
      errors.push(`[${idx}] multi action missing actions array`);
    }
    if (a.action.type === 'paint' && !a.action.partId) {
      errors.push(`[${idx}] paint action needs a partId`);
    }
    if (a.action.type === 'part' && !a.action.partId) {
      errors.push(`[${idx}] part action missing partId`);
    }
    if (a.action.type === 'lighting' && !a.action.lampId && !a.action.mood) {
      errors.push(`[${idx}] lighting action needs a lampId or a mood`);
    }
    if (a.action.type === 'animate' && !a.action.layer) {
      errors.push(`[${idx}] animate action missing layer`);
    }
  });
  return { valid: errors.length === 0, errors };
}

// Expose on window for non-module consumers
if (typeof window !== 'undefined') {
  window.FumocaHotspotActions = {
    runAction, renderActionButtons, stopAllAudio, validateActions,
  };
}

export default {
  runAction,
  renderActionButtons,
  stopAllAudio,
  validateActions,
};
