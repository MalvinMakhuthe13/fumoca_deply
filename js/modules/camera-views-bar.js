/**
 * Camera views for visitors on the published page.
 *
 * When the owner made camera views in Studio's Camera Director, visitors get
 * a small bar: ▶ plays the camera path, the numbered chips fly to each view
 * (same numbers as Studio's timeline). Nothing shows when there are no views.
 * Finger-sized targets, kept clear of the phone's home indicator.
 */

const BAR_ID = 'fumocaCameraViewsBar';

function ensureStyles() {
  if (document.getElementById(BAR_ID + 'Css')) return;
  const style = document.createElement('style');
  style.id = BAR_ID + 'Css';
  style.textContent = `
    #${BAR_ID} {
      /* bottom-left, clear of the menu and "Add viewpoints" buttons on the right */
      position: fixed; left: calc(12px + env(safe-area-inset-left, 0px));
      bottom: calc(14px + env(safe-area-inset-bottom, 0px)); z-index: 60;
      display: flex; gap: 6px; align-items: center; max-width: calc(100vw - 176px);
      padding: 6px; border-radius: 999px; overflow-x: auto; scrollbar-width: none;
      background: rgba(8,10,14,.72); border: 1px solid rgba(255,255,255,.14);
      backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
      font: 700 13px/1 Outfit, system-ui, sans-serif; color: #fff;
    }
    #${BAR_ID}::-webkit-scrollbar { display: none; }
    #${BAR_ID} button {
      flex: 0 0 auto; min-width: 40px; height: 40px; border-radius: 999px;
      border: 1px solid rgba(255,255,255,.16); background: rgba(255,255,255,.07);
      color: inherit; font: inherit; cursor: pointer; padding: 0 12px; touch-action: manipulation;
    }
    #${BAR_ID} button.is-on { background: #d4ff00; color: #10131a; border-color: transparent; }
    #${BAR_ID} .play { padding: 0 14px; }
  `;
  document.head.appendChild(style);
}

export function mountCameraViewsBar(engine = window.Fumoca4D) {
  const states = engine?.getStates?.() || [];
  document.getElementById(BAR_ID)?.remove();
  if (!states.length) return null;
  ensureStyles();
  const bar = document.createElement('div');
  bar.id = BAR_ID;
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Camera views');
  const chips = [];
  let play = null;
  if (states.length >= 2) {
    play = document.createElement('button');
    play.type = 'button';
    play.className = 'play';
    play.textContent = '▶ Tour';
    play.setAttribute('aria-label', 'Play the camera tour');
    play.addEventListener('click', () => {
      const on = engine.toggle4D?.();
      play.classList.toggle('is-on', !!on);
      play.textContent = on ? '■ Stop' : '▶ Tour';
    });
    bar.appendChild(play);
  }
  states.forEach((state, index) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.textContent = String(index + 1);
    chip.title = String(state?.step_label || `View ${index + 1}`);
    chip.setAttribute('aria-label', chip.title);
    chip.addEventListener('click', () => {
      if (engine.isActive?.()) engine.toggle4D?.();
      engine.flyToKeyframe?.(index);
      chips.forEach((c, i) => c.classList.toggle('is-on', i === index));
    });
    chips.push(chip);
    bar.appendChild(chip);
  });
  const reset = () => { if (play) { play.classList.remove('is-on'); play.textContent = '▶ Tour'; } };
  window.addEventListener('fumoca:4dPlaybackStopped', reset);
  document.body.appendChild(bar);
  return bar;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const isStudio = /\/edit(?:\.html)?$/i.test(location.pathname);
  const embed = new URLSearchParams(location.search).get('embed') === '1';
  if (!isStudio && !embed) {
    window.addEventListener('fumoca:4dReady', () => {
      try { mountCameraViewsBar(); } catch (error) { console.warn('[CameraViews]', error); }
    });
    if (window.Fumoca4D?.getStates?.().length) mountCameraViewsBar();
  }
}
