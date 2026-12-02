/**
 * Public viewer poster layering.
 *
 * The poster background is an absolutely positioned layer with z-index 0
 * inside the viewer host. CSS paints positioned z-index:0 layers ABOVE
 * ordinary in-flow content, so any renderer canvas left at the default
 * `position: static` (the legacy gaussian-splats-3d canvas used for NIF and
 * .splat assets) is drawn and then completely covered by an opaque poster
 * colour. Spark canvases escaped this only because they set
 * `position:absolute; z-index:2` themselves.
 *
 * Lift every live renderer canvas that is a direct child of the host above
 * the background, without touching a canvas that already sits higher.
 */
export const POSTER_BACKGROUND_Z = 0;
export const LIVE_CANVAS_MIN_Z = 1;

function zOf(style) {
  const z = Number.parseInt(style?.zIndex, 10);
  return Number.isFinite(z) ? z : null;
}

/** @returns {boolean} true when the canvas style was changed */
export function liftCanvasAboveBackground(canvas) {
  const style = canvas?.style;
  if (!style) return false;
  let changed = false;
  if (!style.position || style.position === 'static') {
    style.position = 'relative';
    changed = true;
  }
  const z = zOf(style);
  if (z === null || z <= POSTER_BACKGROUND_Z) {
    style.zIndex = String(LIVE_CANVAS_MIN_Z);
    changed = true;
  }
  return changed;
}

/**
 * @param {Element} host  the public viewer host (#stageHost)
 * @param {{isStudioEditor?:boolean, extra?:Element|null}} [options]
 * @returns {number} how many canvases were lifted
 */
export function liftLiveCanvasesAboveBackground(host, options = {}) {
  if (!host || options.isStudioEditor) return 0;
  const canvases = new Set();
  for (const child of Array.from(host.children || [])) {
    if (child?.tagName === 'CANVAS' && child.id !== 'viewportCanvas') canvases.add(child);
  }
  if (options.extra?.tagName === 'CANVAS' && options.extra.parentElement === host) canvases.add(options.extra);
  let lifted = 0;
  for (const canvas of canvases) if (liftCanvasAboveBackground(canvas)) lifted++;
  return lifted;
}
