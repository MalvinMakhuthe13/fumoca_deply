/**
 * Public viewer: restore magazine text + review video from ?present= / localStorage / meta
 */
import { initMagazineText, importAll as importMagazine } from './present-magazine-text.js?v=20261203-effects01';
import { restoreFonts } from './present-fonts.js';
import { filterLayer } from './present-filters.js';
import inspect from './present-inspect.js';
import './part-effects.js';   // part sounds (zip, clicks, spray) and perfume mist
import { initPresentNav, setNavStops } from './present-nav.js';

function b64Json(s) {
  try { return JSON.parse(decodeURIComponent(escape(atob(s)))); }
  catch {
    try { return JSON.parse(atob(s)); } catch { return null; }
  }
}

function idFromPage() {
  const q = new URLSearchParams(location.search);
  return q.get('nifId') || q.get('splatId') || q.get('id') || null;
}

function resolvePresent() {
  const q = new URLSearchParams(location.search);
  if (q.get('present')) {
    const d = b64Json(q.get('present'));
    if (d) return d;
  }
  if (window.__FUMOCA_PRESENT__) return window.__FUMOCA_PRESENT__;
  // Studio's device preview: the page in the frame shows Studio's unsaved work
  if (q.get('studioPreview')) {
    try { const d = window.parent !== window ? window.parent.__FUMOCA_STUDIO_PREVIEW__ : null; if (d) return d; } catch (_) {}
  }
  const rec = window._fumocaCurrentRecord;
  const meta = { ...(rec?.metadata || {}), ...(rec?.meta || {}) };
  if (meta.present) return meta.present;
  try {
    const all = JSON.parse(localStorage.getItem('fumoca_present_v1') || '{}');
    return all[idFromPage()] || all.default || null;
  } catch { return null; }
}

/** The visitor page's 3D canvas, whichever renderer drew it (PLY viewer or Spark). */
function viewerDom() {
  return window._fumocaViewerRenderer?.domElement || window._fumocaPublishedSpark?.renderer?.domElement
    || window._fumocaGlRenderer?.domElement || document.querySelector('#stageHost canvas, #stage canvas, canvas');
}

/** Hotspots play moving parts, free moves and laces through one api. */
// a locked part tells the visitor so (a short note under the top)
globalThis.addEventListener?.('fumoca:partLocked', (e) => {
  if (!document?.body) return;
  let t = document.getElementById('fumocaLockedNote');
  if (!t) {
    t = document.createElement('div'); t.id = 'fumocaLockedNote';
    t.style.cssText = 'position:fixed;left:50%;top:calc(60px + env(safe-area-inset-top));transform:translateX(-50%);z-index:70;padding:8px 14px;border-radius:999px;background:rgba(10,12,14,.85);color:#fff;font:600 12px/1.2 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.4);transition:opacity .25s;pointer-events:none';
    document.body.appendChild(t);
  }
  t.textContent = `🔒 ${e.detail?.name || 'It'} is locked`;
  t.style.opacity = '1'; clearTimeout(t._h); t._h = setTimeout(() => { t.style.opacity = '0'; }, 1600);
});

function installPartsApi() {
  const by = { by: 'visitor' };
  window.FumocaParts = {
    run(id, to) {
      const x = window._fumocaMotionExtras;
      if (x?.has?.(String(id))) return x.run(String(id), to, by);
      return window._fumocaPartAnimator?.run(id, to, by);
    },
    /** Unlock / lock a part (central locking, a safe): 'lock' | 'unlock' | 'toggle'. */
    setLocked(id, to = 'toggle') { return window._fumocaPartAnimator?.setLocked?.(String(id), to); },
    /** Exploded view: every part flies out, or they come back together. */
    explode(to = 'toggle') { return window._fumocaPartAnimator?.explode?.(to); },
    /** A visitor picks a colour for a part (a swatch); null = the scanned colour. */
    paint(id, hex) { return window._fumocaPartAnimator?.setPaint?.(String(id), hex ? { hex, amount: 1 } : null); },
    /** A product step (earlier steps first): see PartAnimator.runStep. */
    runStep(id) {
      const a = window._fumocaPartAnimator;
      return a?.runStep ? a.runStep(String(id), by) : this.run(id, 'toggle');
    },
    list() {
      return [...(window._fumocaPartAnimator?.list?.() || []).map(p => ({ id: p.id, name: p.name })), ...(window._fumocaMotionExtras?.list?.() || []).map(p => ({ id: p.id, name: p.name }))];
    },
  };
}

export function initPresentViewer() {
  if (!document.querySelector('link[href*="present-unified.css"]') &&
      !document.querySelector('link[href*="present-magazine.css"]')) {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'css/present-unified.css';
    document.head.appendChild(l);
  }

  initMagazineText({ editable: false });
  initPresentNav({ editable: false });

  // Restore each presentation feature independently. The poster module and
  // review-video API may become ready after the magazine text, so one global
  // "applied" flag would permanently skip late-loading features.
  let magazineApplied = false;
  let navApplied = false;
  let posterApplied = false;
  let reviewApplied = false;
  let platformApplied = false;
  let rigApplied = false;
  let livingApplied = false;
  let viewApplied = false;
  let lightingApplied = false;
  let partsApplied = false;
  let handoffApplied = false;
  let revealApplied = false;
  let extrasApplied = false;
  let tutorialApplied = false;
  let screensApplied = false;
  let tourApplied = false;
  let collisionApplied = false;
  let measureApplied = false;
  let videoMatchApplied = false;
  let cameraPathApplied = false;
  let compareApplied = false;
  let fxApplied = false;
  let controlsApplied = false;
  let cameraSolidApplied = false;
  let fontsApplied = false;
  let filterApplied = false;
  const tryApply = () => {
    const data = resolvePresent();
    if (!data) return;

    // Uploaded fonts first, so the copy draws in them straight away.
    if (!fontsApplied && Array.isArray(data.fonts) && data.fonts.length) { fontsApplied = true; restoreFonts(data.fonts).catch(() => {}); }

    if (!magazineApplied && Array.isArray(data.magazine) && data.magazine.length) {
      importMagazine(data.magazine);
      magazineApplied = true;
      console.info('[present-viewer] magazine text restored');
    }

    if (!navApplied && Array.isArray(data.nav)) {
      setNavStops(data.nav);
      navApplied = true;
    }

    // Restore the same poster composition used in Studio and in the share URL.
    // Wait for the module instead of silently losing the restore on early boot.
    const poster = data.poster;
    if (!posterApplied && poster && window.FumocaPoster) {
      try {
        if (poster.preset) window.FumocaPoster.setPreset(poster.preset);
        if (poster.composition) window.FumocaPoster.updateComposition(poster.composition);
        window.FumocaPoster.setEnabled(!!poster.enabled);
        posterApplied = true;
        inspect.mountButton();   // ⛶ Inspect: out of the layout to full screen and back
        // the viewer's dark focus vignette fights a layout's own look (it turns
        // into a white blob on light paper): only show it with no layout on
        const syncVignette = () => { const fo = document.getElementById('focusOverlay'); if (fo) fo.style.display = window.FumocaPoster?.getState?.()?.enabled ? 'none' : ''; };
        syncVignette(); window.addEventListener('fumoca:posterChange', syncVignette);
        console.info('[present-viewer] poster composition restored', poster.preset || 'product');
      } catch (error) {
        console.warn('[present-viewer] poster composition could not be restored', error);
      }
    }

    // Camera filter (and tap-to-reveal real colour) once the 3D canvas exists.
    if (!filterApplied && data.filter && data.filter.id && data.filter.id !== 'none' && (window._fumocaViewerRenderer || document.querySelector('canvas'))) {
      filterApplied = true;
      setTimeout(() => { try { filterLayer().set(data.filter); } catch (error) { console.warn('[present-viewer] filter', error); } }, 400);
    }

    // Presentation platform saved in Studio (base + logo + turntable).
    if (!platformApplied && data.platform?.enabled && !data.tour?.enabled && window._fumocaPublishedSparkGroup) {   // buildings are not put on a turntable
      platformApplied = true;
      import('./platform-viewer.js?v=20261203-platform04')
        .then(m => m.restorePlatform(data.platform))
        .then(ok => { if (!ok) platformApplied = false; else console.info('[present-viewer] platform restored'); })
        .catch(error => { platformApplied = false; console.warn('[present-viewer] platform could not be restored', error); });
    }

    // Skeleton + motion saved in Studio's Rig tab.
    if (!rigApplied && data.rig?.clip && data.rig.autoplay !== false && window._fumocaPublishedSparkMesh) {
      rigApplied = true;
      Promise.all([import('three'), import('./splat-rig-driver.js')])
        .then(([THREE, m]) => m.restoreRigOnViewer(THREE, window._fumocaPublishedSparkMesh, data.rig))
        .then(driver => { if (driver) { window._fumocaRigDriver = driver; console.info('[present-viewer] rig motion playing'); } })
        .catch(error => { console.warn('[present-viewer] rig could not be restored', error); });
    }

    // How it's viewed (start view, zoom limits, locks, spin) + embed URL overrides.
    // (a building tour drives the camera itself: no spin, no product view settings)
    // (needs the camera only — locks hold on every renderer, not just Spark)
    if (!viewApplied && !data.tour?.enabled && window._fumocaViewerCamera && window._fumocaViewerControls) {
      viewApplied = true;
      Promise.all([import('three'), import('./view-settings.js?v=20261216-list02')]).then(([THREE, m]) => {
        const settings = m.viewSettingsFromUrl(location.search, m.normalizeViewSettings(data.view));
        if (!settings) return;
        window._fumocaViewController?.dispose?.();
        const vc = new m.ViewController(THREE, window._fumocaViewerCamera, window._fumocaViewerControls, settings,
          { domElement: window._fumocaViewerRenderer?.domElement || window._fumocaPublishedSpark?.renderer?.domElement || null,
            getControls: () => window._fumocaViewerControls, getCamera: () => window._fumocaViewerCamera });
        // let the first auto-framing settle, then take over
        setTimeout(() => { vc.apply(); window._fumocaViewController = vc; }, settings.startView ? 0 : 2300);
      }).catch(error => console.warn('[present-viewer] view settings failed', error));
    }

    // Video → 3D: the video plays full frame, then the subject becomes this splat.
    // (?handoff=0 skips it, e.g. for an embed that should open straight on the 3D)
    const noHandoff = new URLSearchParams(location.search).get('handoff') === '0';
    if (!handoffApplied && !noHandoff && data.handoff?.url && data.handoff.enabled !== false && window._fumocaViewerCamera) {
      handoffApplied = true; revealApplied = true;   // the handoff plays the reveal itself
      import('./video-handoff.js').then((m) => {
        const h = new m.VideoHandoff(data.handoff);
        if (!h.ready) return;
        window._fumocaHandoff = h;
        h.start();
      }).catch(error => console.warn('[present-viewer] video → 3D failed', error));
    }

    // Points → solid reveal when the page opens.
    if (!revealApplied && data.reveal?.enabled && window._fumocaPublishedSparkMesh) {
      revealApplied = true;
      import('./splat-reveal.js').then((m) => {
        const r = m.normalizeReveal(data.reveal);
        if (r?.enabled) m.playReveal({ mesh: window._fumocaPublishedSparkMesh, duration: r.duration, style: r.style });
      }).catch(error => console.warn('[present-viewer] reveal failed', error));
    }

    // Lighting & shadow saved in Studio's Look tab.
    if (!lightingApplied && data.lighting?.enabled && window._fumocaPublishedSparkMesh) {
      lightingApplied = true;
      Promise.all([import('three'), import('./splat-lighting.js?v=20261217-grade1')])
        .then(([THREE, m]) => m.applyLightingOnViewer(THREE, window._fumocaPublishedSparkMesh, data.lighting))
        .then(l => { if (l) { window._fumocaLighting = l; console.info('[present-viewer] lighting applied'); } })
        .catch(error => console.warn('[present-viewer] lighting failed', error));
    }

    // Moving parts (doors, lids, caps…) driven by hotspots.
    if (!partsApplied && Array.isArray(data.parts) && data.parts.length && window._fumocaPublishedSparkMesh) {
      partsApplied = true;
      Promise.all([import('three'), import('./part-animator.js')])
        .then(([THREE, m]) => m.restorePartsOnViewer(THREE, window._fumocaPublishedSparkMesh, data.parts))
        .then(a => {
          if (!a) return;
          window._fumocaPartAnimator = a;
          installPartsApi();
          // games: objects visitors can pick up, carry and throw
          if (data.parts.some(p => p?.motion?.type === 'grab')) {
            Promise.all([import('three'), import('./grab-runtime.js')]).then(([THREE, g]) => {
              const dom = window._fumocaViewerRenderer?.domElement || window._fumocaPublishedSpark?.renderer?.domElement || document.querySelector('canvas');
              window._fumocaGrabPlay = g.startGrabPlay(THREE, { mesh: window._fumocaPublishedSparkMesh, animator: a, camera: () => window._fumocaViewerCamera, controls: () => window._fumocaViewerControls, dom });
            }).catch(error => console.warn('[present-viewer] pick-up play failed', error));
          }
          // dropped laces: visitors pick them up, swing them, let them fall
          if (data.parts.some(p => p?.motion?.rope)) {
            Promise.all([import('three'), import('./rope-play.js')]).then(([THREE, rp]) => {
              const dom = window._fumocaViewerRenderer?.domElement || window._fumocaPublishedSpark?.renderer?.domElement || document.querySelector('canvas');
              window._fumocaRopePlay = rp.startRopePlay(THREE, { mesh: window._fumocaPublishedSparkMesh, animator: a, camera: () => window._fumocaViewerCamera, controls: () => window._fumocaViewerControls, dom });
            }).catch(error => console.warn('[present-viewer] lace play failed', error));
          }
          // Linked insides (cabin, rooms, inside a fridge) fade in as their doors open.
          if (Array.isArray(data.links) && data.links.length) {
            return Promise.all([import('three'), import('./scan-link.js')]).then(([THREE, sl]) => {
              window._fumocaInsideReveal = new sl.InsideReveal(THREE, window._fumocaPublishedSparkMesh, a, data.links);
            });
          }
        })
        .catch(error => console.warn('[present-viewer] moving parts failed', error));
    }

    // Free moves (animate anything) and shoe laces, played by hotspots or by themselves.
    if (!extrasApplied && ((Array.isArray(data.freeMoves) && data.freeMoves.length) || (Array.isArray(data.laces) && data.laces.length)) && window._fumocaPublishedSparkMesh) {
      extrasApplied = true;
      Promise.all([import('three'), import('./motion-extras.js')])
        .then(([THREE, m]) => m.restoreExtrasOnViewer(THREE, window._fumocaPublishedSparkMesh, data))
        .then(x => { if (x) { window._fumocaMotionExtras = x; installPartsApi(); } })
        .catch(error => console.warn('[present-viewer] free moves / laces failed', error));
    }

    // House / building tour: dollhouse, floor plan, walk-through (no flipping).
    if (!tourApplied && data.tour?.enabled && window._fumocaViewerCamera && window._fumocaPublishedSparkMesh) {
      tourApplied = true;
      Promise.all([import('three'), import('./tour-mode.js'), import('./splat-rig-driver.js')]).then(async ([THREE, m, rig]) => {
        const mesh = window._fumocaPublishedSparkMesh;
        if (mesh.initialized) await mesh.initialized;
        const rest = rig.readRest(mesh);
        mesh.updateMatrixWorld(true);
        // world-space positions for picking the floor
        const P = new Float32Array(rest.positions.length), v = new THREE.Vector3();
        for (let i = 0; i < rest.count; i++) { v.set(rest.positions[i * 3], rest.positions[i * 3 + 1], rest.positions[i * 3 + 2]).applyMatrix4(mesh.matrixWorld); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; }
        const ctrl = new m.TourController(data.tour, {
          THREE, camera: window._fumocaViewerCamera, controls: window._fumocaViewerControls,
          dom: viewerDom(), parent: window._fumocaViewerScene || mesh.parent, mesh,
          positions: P, count: rest.count, accept: (i) => rest.opacity[i] >= 0.3,
          host: viewerDom()?.parentElement,
        });
        // a building doesn't spin
        if (window._fumocaViewController) { window._fumocaViewController.s.spin = 0; }
        ctrl.setMode(m.normalizeTour(data.tour).start);
        window._fumocaTour = ctrl;
      }).catch(error => console.warn('[present-viewer] tour failed', error));
    }

    // Game controls: buttons placed anywhere, keys, tapping the parts themselves.
    if (!controlsApplied && Array.isArray(data.controls) && data.controls.length && window._fumocaPublishedSparkMesh) {
      controlsApplied = true;
      Promise.all([import('three'), import('./game-controls.js')])
        .then(([THREE, m]) => { window._fumocaGameControls = m.startControlsOnViewer(THREE, data.controls); })
        .catch(error => console.warn('[present-viewer] controls failed', error));
    }

    // Smoke, steam, mist, fizz, sparkles: always on, when a part opens, or when a hotspot is pressed.
    if (!fxApplied && Array.isArray(data.effects) && data.effects.length && window._fumocaPublishedSparkMesh) {
      fxApplied = true;
      Promise.all([import('three'), import('./scene-fx.js')]).then(([THREE, m]) => {
        const mesh = window._fumocaPublishedSparkMesh; mesh.updateMatrixWorld(true);
        const up = new THREE.Vector3(0, 1, 0).transformDirection(mesh.matrixWorld.clone().invert());
        window._fumocaFx = new m.SceneFx(THREE, mesh, data.effects, { up: [up.x, up.y, up.z] });
      }).catch(error => console.warn('[present-viewer] effects failed', error));
    }

    // Before / after: slide or flip between two scans of the same place, and see what changed.
    if (!compareApplied && data.compare?.show !== false && data.compare?.before && window._fumocaPublishedSparkMesh) {
      compareApplied = true;
      Promise.all([import('three'), import('./compare-scenes.js'), import('./splat-rig-driver.js')]).then(async ([THREE, m, rig]) => {
        const mesh = window._fumocaPublishedSparkMesh; if (mesh.initialized) await mesh.initialized;
        const rest = rig.readRest(mesh); if (!rest) return;
        const view = new m.CompareView(THREE, mesh, rest, data.compare);
        window._fumocaCompare = view; m.mountCompareBar(view);
      }).catch(error => console.warn('[present-viewer] before / after failed', error));
    }

    // The camera's path: a line, little pyramid cameras, one travelling it; a button to show / fly it.
    if (!cameraPathApplied && data.cameraPath?.show !== false && data.cameraPath?.poses?.length > 1 && window._fumocaPublishedSparkMesh) {
      cameraPathApplied = true;
      Promise.all([import('three'), import('./camera-path.js?v=20261218-trail1')]).then(([THREE, m]) => {
        const view = new m.CameraPathView(THREE, window._fumocaPublishedSparkMesh, data.cameraPath);
        if (!view.d) return;
        window._fumocaCameraPath = view;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fumoca-path-btn'; b.textContent = '🎥 Fly the path';
        b.style.cssText = 'all:unset;position:fixed;right:max(12px, env(safe-area-inset-right));top:calc(144px + env(safe-area-inset-top));z-index:60;cursor:pointer;padding:8px 12px;border-radius:999px;font:600 12px/1 system-ui,sans-serif;color:#fff;background:rgba(10,12,14,.72);box-shadow:0 2px 10px rgba(0,0,0,.35);';
        b.addEventListener('click', () => view.fly(window._fumocaViewerCamera, window._fumocaViewerControls));
        document.body.appendChild(b);
      }).catch(error => console.warn('[present-viewer] camera path failed', error));
    }

    // A video matched to the scene, laid onto the scan with depth.
    if (!videoMatchApplied && data.videoMatch?.show !== false && data.videoMatch?.grid && window._fumocaPublishedSparkMesh && window._fumocaViewerCamera) {
      videoMatchApplied = true;
      Promise.all([import('three'), import('./video-match.js')]).then(([THREE, m]) => {
        const view = new m.VideoMatchView(THREE, window._fumocaPublishedSparkMesh, data.videoMatch, { camera: () => window._fumocaViewerCamera });
        window._fumocaVideoMatch = view;
        // phones block autoplay with sound: a button starts it (and the sound, if allowed)
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fumoca-vm-btn';
        b.style.cssText = 'all:unset;position:fixed;right:max(12px, env(safe-area-inset-right));top:calc(104px + env(safe-area-inset-top));z-index:60;cursor:pointer;padding:8px 12px;border-radius:999px;font:600 12px/1 system-ui,sans-serif;color:#fff;background:rgba(10,12,14,.72);box-shadow:0 2px 10px rgba(0,0,0,.35);';
        const label = () => { b.textContent = view.video.paused ? '▶ Video' : (view.d.sound ? (view.video.muted ? '🔇 Sound on' : '⏸ Video') : '⏸ Video'); };
        b.addEventListener('click', () => {
          const v = view.video;
          if (v.paused) view.play(false);
          else if (view.d.sound && v.muted) v.muted = false;
          else v.pause();
          setTimeout(label, 50);
        });
        view.video.addEventListener('play', label); view.video.addEventListener('pause', label);
        document.body.appendChild(b); label();
      }).catch(error => console.warn('[present-viewer] video match failed', error));
    }

    // Sizes: measurement lines and labels in the scene, with a show / hide button.
    if (!measureApplied && data.measure?.show && window._fumocaPublishedSparkMesh) {
      measureApplied = true;
      Promise.all([import('three'), import('./measure-3d.js')]).then(([THREE, m]) => {
        const md = m.normalizeMeasure(data.measure); if (!md || (!md.items.length && !md.box)) return;
        const view = new m.Measure3D(THREE, window._fumocaPublishedSparkMesh);
        view.set(md); window._fumocaMeasure = view;
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'fumoca-measure-btn'; b.textContent = '📏 Sizes';
        b.title = 'Show or hide the measurements';
        b.style.cssText = 'all:unset;position:fixed;right:max(12px, env(safe-area-inset-right));top:calc(64px + env(safe-area-inset-top));z-index:60;cursor:pointer;padding:8px 12px;border-radius:999px;font:600 12px/1 system-ui,sans-serif;color:#111;background:#c8ff00;box-shadow:0 2px 10px rgba(0,0,0,.35);';
        b.addEventListener('click', () => { const on = !view.group.visible; view.setVisible(on); b.style.background = on ? '#c8ff00' : 'rgba(10,12,14,.72)'; b.style.color = on ? '#111' : '#fff'; });
        document.body.appendChild(b);
      }).catch(error => console.warn('[present-viewer] sizes failed', error));
    }

    // Every published scene: the camera can zoom right up to the scan but never through it
    // (unless the creator allowed it, or a full collision shell takes over below).
    if (!cameraSolidApplied && data.cameraSolid !== false && !data.collision?.enabled && window._fumocaViewerCamera && window._fumocaPublishedSparkMesh) {
      cameraSolidApplied = true;
      const start = () => Promise.all([import('three'), import('./collision-play.js')]).then(([THREE, m]) => {
        const occ = window.FumocaHotspotOcclusion; if (!occ?.shell || window._fumocaSolid) return;
        const play = new m.CollisionPlay(THREE, { mesh: window._fumocaPublishedSparkMesh, camera: () => window._fumocaViewerCamera, controls: () => window._fumocaViewerControls, dom: viewerDom(),
          settings: { mode: 'object', walk: false, balls: false, cameraStops: true }, shell: occ.shell, showKey: false, keys: false });
        window._fumocaCameraSolid = play;
      }).catch(error => console.warn('[present-viewer] camera stop failed', error));
      if (window.FumocaHotspotOcclusion?.ready) start(); else window.addEventListener('fumoca:surfacesReady', start, { once: true });
    }

    // Solid scene: camera stops at walls, walk around, throw bouncing balls.
    if (!collisionApplied && data.collision?.enabled && window._fumocaViewerCamera && window._fumocaPublishedSparkMesh) {
      collisionApplied = true;
      Promise.all([import('three'), import('./collision-play.js'), import('./splat-rig-driver.js')]).then(async ([THREE, m, rig]) => {
        const c = m.normalizeCollision(data.collision); if (!c?.enabled) return;
        const mesh = window._fumocaPublishedSparkMesh;
        if (mesh.initialized) await mesh.initialized;
        const src = m.splatSource(mesh, rig.readRest); if (!src) return;
        mesh.updateMatrixWorld(true);
        const upL = new THREE.Vector3(0, c.flip ? -1 : 1, 0).transformDirection(mesh.matrixWorld.clone().invert());
        const shell = await m.buildShellAsync(src, { mode: c.mode, detail: c.detail, solidness: c.solidness, seed: c.seed, up: [upL.x, upL.y, upL.z] });
        // a building tour has its own walk: keep the walls, skip the second walk button
        const settings = data.tour?.enabled ? { ...c, walk: false } : c;
        const play = new m.CollisionPlay(THREE, { mesh, camera: () => window._fumocaViewerCamera, controls: () => window._fumocaViewerControls, dom: viewerDom(), settings, shell, showKey: false });
        window._fumocaSolid = play;
        m.mountSolidBar(play, document.body, { bottom: data.tour?.enabled ? 74 : 18 });
      }).catch(error => console.warn('[present-viewer] solid scene failed', error));
    }

    // Product guide: "How it works" button and step-by-step player.
    if (!tutorialApplied && data.tutorial?.steps?.length && window._fumocaViewerCamera && window._fumocaPublishedSparkMesh) {
      tutorialApplied = true;
      Promise.all([import('three'), import('./tutorial.js'), import('./hotspot-actions.js')]).then(([THREE, m, actions]) => {
        const host = viewerDom()?.parentElement;
        window._fumocaTutorial = m.mountTutorialOnViewer(THREE, data.tutorial, {
          camera: window._fumocaViewerCamera, controls: window._fumocaViewerControls, host,
          parent: window._fumocaPublishedSparkMesh, runAction: (a) => actions.runAction(a),
        });
      }).catch(error => console.warn('[present-viewer] guide failed', error));
    }

    // Interactive screens: visitors swipe the device's screen (pages) and tap to go on.
    if (!screensApplied && data.tutorial?.screens?.some?.(sc => sc?.pages?.length) && window._fumocaViewerCamera && window._fumocaPublishedSparkMesh) {
      screensApplied = true;
      Promise.all([import('three'), import('./tutorial.js'), import('./screen-ui.js')]).then(([THREE, t, m]) => {
        const dom = viewerDom();
        if (!dom) { screensApplied = false; return; }
        window._fumocaScreens = new m.InteractiveScreens({ THREE, parent: window._fumocaPublishedSparkMesh, camera: () => window._fumocaViewerCamera, dom, controls: () => window._fumocaViewerControls });
        window._fumocaScreens.setScreens(t.normalizeTutorial(data.tutorial)?.screens || []);
      }).catch(error => console.warn('[present-viewer] interactive screens failed', error));
    }

    // Living photo: gentle camera motion saved in Studio.
    if (!livingApplied && data.living?.enabled && window._fumocaViewerCamera && window._fumocaPublishedSparkMesh) {
      livingApplied = true;
      Promise.all([import('three'), import('./living-photo-motion.js')])
        .then(([THREE, m]) => { window._fumocaLivingMotion = m.startLivingMotionOnViewer(THREE, data.living); })
        .catch(error => console.warn('[present-viewer] living photo motion could not start', error));
    }

    const review =
      data.reviewUrl ||
      new URLSearchParams(location.search).get('review') ||
      data.meta?.reviewVideo?.url;
    const layout =
      data.reviewLayout ||
      new URLSearchParams(location.search).get('rvLayout') ||
      'stack';
    if (!reviewApplied && review && window.FumocaReviewVideo?.set) {
      window.FumocaReviewVideo.set(review, { layout });
      reviewApplied = true;
    }
  };

  tryApply();
  [500, 1500, 3000].forEach((ms) => setTimeout(tryApply, ms));
  window.addEventListener('fumoca:recordLoaded', tryApply);
  window.addEventListener('fumoca:splatLoaded', tryApply);
  // viewer.js imports poster-composer asynchronously; restore immediately when
  // its API becomes available, even if the initial boot retries have elapsed.
  window.addEventListener('fumoca:posterReady', tryApply);
  window.addEventListener('fumoca:viewerReady', tryApply);
  window.FumocaPresentViewer = {
    reload: () => {
      magazineApplied = false;
      navApplied = false;
      posterApplied = false;
      reviewApplied = false;
      platformApplied = false;
      window._fumocaRigDriver?.dispose?.(); window._fumocaRigDriver = null;
      rigApplied = false;
      window._fumocaLivingMotion?.dispose?.(); window._fumocaLivingMotion = null;
      livingApplied = false;
      window._fumocaViewController?.dispose?.(); window._fumocaViewController = null; viewApplied = false;
      window._fumocaLighting?.dispose?.(); window._fumocaLighting = null; lightingApplied = false;
      window._fumocaInsideReveal?.dispose?.(); window._fumocaInsideReveal = null;
      window._fumocaPartAnimator?.dispose?.(); window._fumocaPartAnimator = null; partsApplied = false;
      window._fumocaMotionExtras?.stopAutoplay?.(); window._fumocaMotionExtras?.dispose?.(); window._fumocaMotionExtras = null; extrasApplied = false;
      window._fumocaTour?.dispose?.(); window._fumocaTour = null; tourApplied = false;
      window._fumocaTutorial?.player?.dispose?.(); window._fumocaTutorial?.button?.remove?.(); window._fumocaTutorial = null; tutorialApplied = false;
      tryApply();
    },
  };
}

if (typeof window !== 'undefined') {
  const boot = () => { try { initPresentViewer(); } catch (e) { console.warn('[present-viewer]', e); } };
  if (document.readyState === 'complete') setTimeout(boot, 350);
  else window.addEventListener('load', () => setTimeout(boot, 350));
}
