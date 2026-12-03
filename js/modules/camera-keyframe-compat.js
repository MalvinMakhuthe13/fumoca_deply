/**
 * Camera Director compatibility helpers. Pure: no DOM, no Three.js.
 * Shared by the 4D engine and Node tests.
 */
// Author-supplied media URLs must never run script: only http(s) and
// same-origin blob: URLs reach an <audio> element (restored from main,
// 25 Nov security fix; the recovered engine had dropped it).
export function safeMediaUrl(value) {
  try {
    const base = globalThis.location?.href || 'https://fumoca.co.za/';
    const url = new URL(String(value || ''), base);
    if (['http:', 'https:'].includes(url.protocol)) return url.href;
    if (url.protocol === 'blob:' && url.origin === globalThis.location?.origin) return url.href;
  } catch (_) {}
  return '';
}

const _xyz = (a) => (Array.isArray(a) && a.length === 3 && a.every(Number.isFinite)) ? { x:a[0], y:a[1], z:a[2] } : null;
const _xyzw = (a) => (Array.isArray(a) && a.length === 4 && a.every(Number.isFinite)) ? { x:a[0], y:a[1], z:a[2], w:a[3] } : null;
/**
 * Keep both keyframe formats in step. Camera Director views use camera_state
 * (arrays); main's master timeline and published viewer read
 * viewport_anchor.pose (objects). Full Nov-22 poses become camera_state so the
 * Director can edit them. Look-at-only legacy rows stay target-only.
 */
export function normalizeCameraKeyframe(state) {
  if (!state || typeof state !== 'object') return state;
  const out = { ...state };
  const cs = out.camera_state;
  const anchor = { ...(out.viewport_anchor || {}) };
  if (cs && _xyz(cs.position)) {
    const position = _xyz(cs.position);
    const target = _xyz(cs.target);
    anchor.pose = {
      version: 1, position, target: target || position,
      quaternion: _xyzw(cs.quaternion) || { x:0, y:0, z:0, w:1 },
      fov: Number.isFinite(cs.fov) ? cs.fov : 60,
      zoom: Number.isFinite(cs.zoom) ? cs.zoom : 1,
    };
    if (target) { anchor.wx = target.x; anchor.wy = target.y; anchor.wz = target.z; }
    out.viewport_anchor = anchor;
  } else if (anchor.pose?.version >= 1 && anchor.pose.position) {
    const p = anchor.pose;
    const arr3 = v => [Number(v?.x) || 0, Number(v?.y) || 0, Number(v?.z) || 0];
    out.camera_state = {
      position: arr3(p.position),
      target: arr3(p.target || p.position),
      quaternion: p.quaternion ? [Number(p.quaternion.x)||0, Number(p.quaternion.y)||0, Number(p.quaternion.z)||0, Number.isFinite(Number(p.quaternion.w)) ? Number(p.quaternion.w) : 1] : [0,0,0,1],
      fov: Number.isFinite(Number(p.fov)) ? Number(p.fov) : null,
      zoom: Number.isFinite(Number(p.zoom)) ? Number(p.zoom) : null,
    };
  }
  return out;
}
