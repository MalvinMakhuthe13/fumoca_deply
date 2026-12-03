/**
 * Device Preview geometry: what a visitor's screen actually gives the page.
 *
 * A phone's screen is not the page's viewport. The status bar, the notch, the
 * browser's address bar and the home indicator take part of it, and turning
 * the phone moves the notch to the side. Laptops and desktops are landscape
 * screens with a browser window around the page; they do not rotate.
 *
 * Pure functions only, so they run in Node tests and in the browser.
 */

/** How each device class frames the page. Sizes are CSS pixels. */
export const DEVICE_PROFILES = Object.freeze({
  'small-phone': {
    kind: 'phone', rotates: true, notch: false, touch: true, bezel: 14, radius: 30,
    // classic small phone: thin status bar, Safari's bottom toolbar
    portrait: { top: 20, right: 0, bottom: 44, left: 0 },
    landscape: { top: 0, right: 0, bottom: 0, left: 0 },
    splatBudget: 800_000,
  },
  phone: {
    kind: 'phone', rotates: true, notch: true, touch: true, bezel: 12, radius: 52,
    // status bar under the camera cut-out, bottom address bar + home indicator
    portrait: { top: 54, right: 0, bottom: 83, left: 0 },
    // landscape: the cut-out sits on a side, the page is kept clear of it
    landscape: { top: 0, right: 47, bottom: 21, left: 47 },
    splatBudget: 1_500_000,
  },
  tablet: {
    kind: 'tablet', rotates: true, notch: false, touch: true, bezel: 22, radius: 34,
    portrait: { top: 74, right: 0, bottom: 20, left: 0 },
    landscape: { top: 74, right: 0, bottom: 20, left: 0 },
    splatBudget: 2_500_000,
  },
  laptop: {
    kind: 'laptop', rotates: false, notch: false, touch: false, bezel: 16, radius: 12,
    landscape: { top: 76, right: 0, bottom: 0, left: 0 },
    splatBudget: 4_000_000,
  },
  desktop: {
    kind: 'desktop', rotates: false, notch: false, touch: false, bezel: 14, radius: 10,
    landscape: { top: 76, right: 0, bottom: 0, left: 0 },
    splatBudget: 8_000_000,
  },
});

const NO_INSET = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

export function profileFor(presetId) {
  return DEVICE_PROFILES[presetId] || DEVICE_PROFILES.phone;
}

/**
 * Screen size for a preset and orientation. Laptops and desktops are always
 * landscape (a laptop turned on its side is not a thing visitors do).
 */
export function resolveScreenSize(preset, landscape) {
  const w = Number(preset?.width) || 390;
  const h = Number(preset?.height) || 844;
  const profile = profileFor(preset?.id);
  const wantLandscape = profile.rotates ? !!landscape : true;
  const long = Math.max(w, h), short = Math.min(w, h);
  return wantLandscape ? { width: long, height: short } : { width: short, height: long };
}

/**
 * Everything the frame needs: screen size, the browser/system insets, the
 * page viewport left over, and the outer device size including bezel.
 */
export function resolveDeviceViewport(preset, landscape, { browserUi = true } = {}) {
  const profile = profileFor(preset?.id);
  const screen = resolveScreenSize(preset, landscape);
  const isLandscape = screen.width > screen.height;
  const raw = isLandscape ? profile.landscape : (profile.portrait || profile.landscape);
  // Without browser UI the system still owns the notch / home-indicator areas.
  const inset = browserUi ? { ...raw } : (profile.notch && isLandscape
    ? { top: 0, right: raw.right, bottom: raw.bottom, left: raw.left }
    : profile.notch ? { top: 47, right: 0, bottom: 34, left: 0 } : { ...NO_INSET });
  const viewport = {
    width: Math.max(1, screen.width - inset.left - inset.right),
    height: Math.max(1, screen.height - inset.top - inset.bottom),
  };
  const bezel = profile.bezel;
  // a laptop has a keyboard deck under the screen, a desktop monitor a stand
  const below = profile.kind === 'laptop' ? 26 : profile.kind === 'desktop' ? 70 : 0;
  const outer = { width: screen.width + bezel * 2, height: screen.height + bezel * 2 + below };
  return {
    presetId: preset?.id || 'phone', kind: profile.kind, landscape: isLandscape,
    rotates: profile.rotates, touch: profile.touch, notch: profile.notch,
    screen, inset, viewport, bezel, below, outer, radius: profile.radius,
    splatBudget: profile.splatBudget,
  };
}

/**
 * Honest performance note for a scene on a device class. The frame rate
 * measured inside the preview is this computer's GPU, not a phone's, so the
 * splat count against a guideline budget is the main signal.
 */
export function performanceAdvice(splatCount, device, measuredFps = null) {
  const notes = [];
  const n = Number(splatCount) || 0;
  const budget = device?.splatBudget || 1_500_000;
  let level = 'ok';
  if (n > budget * 1.6) level = 'high';
  else if (n > budget) level = 'warn';
  if (n > 0) {
    const fmt = (v) => v >= 1e6 ? (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M' : Math.round(v / 1000) + 'k';
    if (level === 'high') notes.push(`${fmt(n)} splats — well above the ~${fmt(budget)} guideline for this device; expect a slow first load and low frame rate.`);
    else if (level === 'warn') notes.push(`${fmt(n)} splats — above the ~${fmt(budget)} guideline for this device; it may stutter on older models.`);
  }
  if (Number.isFinite(measuredFps) && measuredFps > 0 && measuredFps < 30) {
    notes.push(`Only ~${Math.round(measuredFps)} fps even on this computer.`);
    if (level === 'ok') level = 'warn';
  }
  return { level, notes };
}

/**
 * Text that does not fit: elements whose text is cut off by their own box
 * (overflow hidden/clip) or that run past the page viewport edge.
 */
export function findClippedText(doc, win, { limit = 12 } = {}) {
  const out = [];
  if (!doc?.body || !win) return out;
  const vw = win.innerWidth, vh = win.innerHeight;
  const walker = doc.createTreeWalker(doc.body, 1 /* NodeFilter.SHOW_ELEMENT */);
  let el = walker.currentNode;
  while ((el = walker.nextNode()) && out.length < limit) {
    if (el.closest?.('script,style,noscript,canvas,svg,[aria-hidden="true"]')) continue;
    const own = Array.from(el.childNodes).some((c) => c.nodeType === 3 && c.textContent.trim().length > 1);
    if (!own) continue;
    const cs = win.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    // deliberate one-line ellipsis is a design choice, not a clipping bug
    const ellipsis = cs.textOverflow === 'ellipsis';
    const hides = /(hidden|clip)/.test(cs.overflowX + cs.overflowY);
    const cut = hides && !ellipsis && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2);
    const offscreen = r.right > vw + 1 || r.left < -1 || (r.bottom > vh + 1 && cs.position === 'fixed');
    if (cut || offscreen) {
      out.push({
        text: el.textContent.trim().replace(/\s+/g, ' ').slice(0, 60),
        reason: cut ? 'cut off by its box' : 'runs past the screen edge',
      });
    }
  }
  return out;
}
