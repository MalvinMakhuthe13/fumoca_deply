window._fumocaUseHotspotPro = true;

import * as THREE from 'three';
import { safeHttpUrl, safeMediaUrl } from './safe-url.js';
import { renderActionButtons, runAction } from './hotspot-actions.js';
import { playFlash } from './press-flash.js';
import { isOccluded } from './hotspot-occlusion.js';
// nif-part-toggle pulls in the uploader (and Supabase from a CDN): loaded only when an
// author makes a part toggle, so hotspots never wait on — or die with — that CDN
const loadPartToggle = () => import('./nif-part-toggle.js');

const hotspotLayer = document.getElementById('hotspotLayer');
const hotspotBtn = document.getElementById('hotspotBtn');
const hotspotPanel = document.getElementById('hotspotProPanel');
const hotspotInfoCard = document.getElementById('hotspotInfoCard');
const nestedOverlay = document.getElementById('nestedSplatOverlay');
const nestedFrame = document.getElementById('nestedSplatFrame');
const nestedMeta = document.getElementById('nestedSplatMeta');
const nestedTitle = document.getElementById('nestedSplatTitle');
const nestedSub = document.getElementById('nestedSplatSub');
const nestedOpenNew = document.getElementById('nestedSplatOpenNew');
const nestedClose = document.getElementById('nestedSplatClose');


const pointCloudCache = {
  url: '',
  loaded: false,
  loading: null,
  positions: null,
  count: 0,
  stride: 1,
  boundsCenter: null,
  boundsRadius: 0,
};

function _sampleStride(count) {
  return Math.max(1, Math.ceil(count / 24000));
}

function _parseSplatPositions(buf) {
  const row = 32;
  const count = Math.floor(buf.byteLength / row);
  const stride = _sampleStride(count);
  const view = new DataView(buf);
  const out = [];
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < count; i += stride) {
    const b = i * row;
    const x = view.getFloat32(b, true);
    const y = view.getFloat32(b + 4, true);
    const z = view.getFloat32(b + 8, true);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    out.push(x, y, z);
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const center = new THREE.Vector3((x0 + x1) / 2 || 0, (y0 + y1) / 2 || 0, (z0 + z1) / 2 || 0);
  const radius = Math.max(0.5, center.distanceTo(new THREE.Vector3(x1 || 0, y1 || 0, z1 || 0)));
  return { positions: new Float32Array(out), count: out.length / 3, stride, center, radius };
}

function _parsePlyPositions(buf) {
  const bytes = new Uint8Array(buf);
  const dec = new TextDecoder('ascii');
  const marker = 'end_header\n';
  let hdrEnd = -1;
  for (let i = 0; i < bytes.length - marker.length; i++) {
    if (dec.decode(bytes.slice(i, i + marker.length)) === marker) {
      hdrEnd = i + marker.length;
      break;
    }
  }
  if (hdrEnd < 0) return null;
  const hdr = dec.decode(bytes.slice(0, hdrEnd));
  const lines = hdr.split('\n');
  let N = 0;
  const props = [];
  const typeSz = { float: 4, double: 8, uchar: 1, int: 4 };
  for (const ln of lines) {
    const me = ln.match(/^element vertex (\d+)/);
    if (me) N = parseInt(me[1], 10);
    const mp = ln.match(/^property (float|double|uchar|int) (\w+)/);
    if (mp) props.push({ type: mp[1], name: mp[2] });
  }
  if (!N) return null;
  let rowSz = 0;
  const offsets = {};
  for (const prop of props) { offsets[prop.name] = rowSz; rowSz += typeSz[prop.type] || 4; }
  const data = new DataView(buf, hdrEnd);
  const stride = _sampleStride(N);
  const out = [];
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < N; i += stride) {
    const base = i * rowSz;
    const x = data.getFloat32(base + (offsets.x || 0), true);
    const y = data.getFloat32(base + (offsets.y || 4), true);
    const z = data.getFloat32(base + (offsets.z || 8), true);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    out.push(x, y, z);
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const center = new THREE.Vector3((x0 + x1) / 2 || 0, (y0 + y1) / 2 || 0, (z0 + z1) / 2 || 0);
  const radius = Math.max(0.5, center.distanceTo(new THREE.Vector3(x1 || 0, y1 || 0, z1 || 0)));
  return { positions: new Float32Array(out), count: out.length / 3, stride, center, radius };
}

async function ensurePointCloudCache({ force = false } = {}) {
  // In edit.html, read positions directly from window.S (already loaded, no fetch needed)
  if (window.S?.positions?.length && (force || !pointCloudCache.loaded || pointCloudCache.url === 'editor_live')) {
    const pos = window.S.positions;
    const alive = window.S.alive;
    const out = [];
    let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
    // Stride sample for speed on large clouds; keep denser near surface picks
    const n = alive?.length || (pos.length / 3);
    const stride = n > 120000 ? 4 : n > 60000 ? 2 : 1;
    for (let i = 0; i < n; i += stride) {
      if (alive && !alive[i]) continue;
      const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      out.push(x, y, z);
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    if (out.length >= 9) {
      pointCloudCache.positions = new Float32Array(out);
      pointCloudCache.count = out.length / 3;
      pointCloudCache.boundsCenter = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      pointCloudCache.boundsRadius = Math.max(0.5, Math.sqrt(((x1 - x0) ** 2 + (y1 - y0) ** 2 + (z1 - z0) ** 2) / 4));
      pointCloudCache.loaded = true;
      pointCloudCache.url = 'editor_live';
      return pointCloudCache;
    }
  }

  const url = window._fumocaViewer?.fileUrl || window._fumocaSplatUrl || '';
  if (!url) return null;
  if (pointCloudCache.loaded && pointCloudCache.url === url) return pointCloudCache;
  if (pointCloudCache.loading && pointCloudCache.url === url) return pointCloudCache.loading;
  pointCloudCache.url = url;
  pointCloudCache.loading = (async () => {
    try {
      if (window._editEngine?.getPointCloud) {
        const local = window._editEngine.getPointCloud();
        if (local?.positions?.length) {
          pointCloudCache.positions = local.positions;
          pointCloudCache.count = local.count || (local.positions.length / 3);
          pointCloudCache.boundsCenter = local.center ? new THREE.Vector3(local.center.x, local.center.y, local.center.z) : null;
          pointCloudCache.boundsRadius = Number(local.radius || 0);
          pointCloudCache.loaded = true;
          return pointCloudCache;
        }
      }
    } catch (_) {}
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      const lower = url.toLowerCase();
      const parsed = lower.includes('.ply') ? _parsePlyPositions(buf) : _parseSplatPositions(buf);
      if (parsed?.positions?.length) {
        pointCloudCache.positions = parsed.positions;
        pointCloudCache.count = parsed.count;
        pointCloudCache.stride = parsed.stride;
        pointCloudCache.boundsCenter = parsed.center;
        pointCloudCache.boundsRadius = parsed.radius;
        pointCloudCache.loaded = true;
      }
    } catch (err) {
      console.warn('[hotspot-pro] point cloud cache load failed', err);
    }
    return pointCloudCache;
  })();
  return pointCloudCache.loading;
}

function pickPrecisePointOnSplat(ray, fallbackTarget) {
  const cache = pointCloudCache;
  if (!ray || !cache?.positions?.length) return null;
  const pos = cache.positions;
  const nearest = new THREE.Vector3();
  let bestScore = Infinity;
  let bestDepth = Infinity;
  let bestPoint = null;
  // Tighten the pick corridor: prefer an actual sampled surface point near the click,
  // not a synthetic point on the camera ray (which can float off the visible splat).
  const maxRadius = Math.max(0.035, Math.min(0.12, (cache.boundsRadius || 1) * 0.025));
  for (let i = 0; i < pos.length; i += 3) {
    nearest.set(pos[i], pos[i + 1], pos[i + 2]);
    const toPoint = nearest.clone().sub(ray.origin);
    const depth = ray.direction.dot(toPoint);
    if (depth <= 0) continue;
    const pointOnRay = ray.origin.clone().add(ray.direction.clone().multiplyScalar(depth));
    const dist = pointOnRay.distanceTo(nearest);
    if (dist > maxRadius) continue;
    const targetPenalty = fallbackTarget ? nearest.distanceTo(fallbackTarget) * 0.006 : 0;
    const score = dist + targetPenalty + depth * 0.00008;
    if (score < bestScore || (Math.abs(score - bestScore) < 1e-6 && depth < bestDepth)) {
      bestScore = score;
      bestDepth = depth;
      bestPoint = nearest.clone();
    }
  }
  // Return the actual sampled surface coordinate, not the point on the ray.
  return bestPoint;
}

const _occludePref = (() => { try { return localStorage.getItem('fumoca.hsOcclude') !== '0'; } catch (_) { return true; } })();
const state = {
  occlude: _occludePref,
  hotspots: [],
  activeId: null,
  canManage: false,
  // Published viewers show hotspot pins by default; Studio starts clean so
  // authors can work on the scene without persistent marker clutter.
  markersVisible: true,
  loaded: false,
  saving: false,
  tourIndex: -1,
  worldProjectionEnabled: false,
  tourActive: false,
  tourTimer: null,
  tourDelay: 2800,
  tourLoop: true,
  activeAudio: null,
  overlayUrl: '',
  // Guided placement / editor
  placeMode: false,
  editingId: null,   // id of hotspot being edited, or null when creating
  draft: null,       // in-progress hotspot object while placing/editing
  // Press-button hotspots: which marker is showing its pressed-in look
  pressedId: null,
  pressedUntil: 0,
};

function uid() {
  return 'hs_' + Math.random().toString(36).slice(2, 10);
}

function track(name, detail = {}) {
  try { window._fumocaTrack?.(name, detail); } catch (_) {}
}

function escapeHtml(s = '') {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function localKey() {
  const rec = window._fumocaCurrentRecord || {};
  return `fumoca_hotspots_${rec.id || location.pathname}`;
}

function getCurrentUserId() {
  return window._fumocaSession?.user?.id || null;
}

async function detectManagePermission() {
  const rec = window._fumocaCurrentRecord || {};
  const sb = window._fumocaSupabase;
  const user = window._fumocaSession?.user || null;
  let role = user?.user_metadata?.role || null;
  try {
    if (sb && user?.id) {
      const { data } = await sb.from('profiles').select('id').eq('id', user.id).maybeSingle();
      role = data ? role : role;
    }
  } catch (_) {}
  const isAdmin = ['admin', 'super_admin', 'owner'].includes(String(role || '').toLowerCase());
  const ownerId = rec.user_id || rec.owner_id || rec.created_by || rec.profile_id || rec.userId || null;
  state.canManage = !!(isAdmin || (user?.id && ownerId && user.id === ownerId));
  return state.canManage;
}

function getCssFocusPercent(name, fallback) {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const n = parseFloat(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch (_) { return fallback; }
}

function getCurrentViewerAnchor() {
  const controls = window._fumocaViewerControls || window._fumocaViewer?.controls;
  const cam = window._fumocaViewerCamera || window._fumocaViewer?.camera;
  const x = getCssFocusPercent('--focus-x', 50);
  const y = getCssFocusPercent('--focus-y', 42);
  const out = { x, y, wx: null, wy: null, wz: null };
  try {
    if (controls?.target) {
      out.wx = Number(controls.target.x);
      out.wy = Number(controls.target.y);
      out.wz = Number(controls.target.z);
      return out;
    }
    if (cam?.position && cam?.getWorldDirection) {
      const dir = new THREE.Vector3();
      cam.getWorldDirection(dir);
      const p = cam.position.clone().add(dir.multiplyScalar(1.5));
      out.wx = Number(p.x); out.wy = Number(p.y); out.wz = Number(p.z);
    }
  } catch (_) {}
  return out;
}

function _getViewRect() {
  // Studio renders into #viewport; viewer uses #stage / #stageHost.
  // Always prefer the live WebGL canvas when present.
  // The live WebGL canvas first: Studio's #viewport also holds other canvases
  // (overlays, placeholders), and measuring one of those put every click ray
  // and every marker in the wrong place.
  const gl = window.renderer?.domElement || window._fumocaGlRenderer?.domElement;
  const canvas =
    (gl?.tagName === 'CANVAS' && gl.isConnected ? gl : null) ||
    document.getElementById('fumocaWebGLCanvas') ||
    document.querySelector('#viewport canvas') ||
    document.querySelector('#stageHost canvas') ||
    document.querySelector('#stage canvas') ||
    document.querySelector('canvas');
  if (canvas) return canvas.getBoundingClientRect();
  const host =
    document.getElementById('viewport') ||
    document.getElementById('stageHost') ||
    document.getElementById('stage');
  return host?.getBoundingClientRect?.() || null;
}

function getViewerRayFromEvent(event) {
  const cam = window._fumocaViewerCamera || window._fumocaViewer?.camera || window._fumocaCamera;
  const rect = _getViewRect();
  if (!rect || !cam || rect.width < 2 || rect.height < 2) return null;
  cam.updateMatrixWorld?.(true);
  const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  const ny = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  const origin = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  const probe = new THREE.Vector3(nx, ny, 0.5).unproject(cam);
  const direction = probe.sub(origin).normalize();
  return { origin, direction, rect };
}

async function pickWorldAnchorFromEvent(event) {
  const ray = getViewerRayFromEvent(event);
  const controls = window._fumocaViewerControls || window._fumocaViewer?.controls;
  const cam = window._fumocaViewerCamera || window._fumocaViewer?.camera;
  if (!ray || !cam) return null;
  const fallbackTarget = controls?.target?.clone?.() || new THREE.Vector3(0, 0, 0);
  try {
    await ensurePointCloudCache({ force: true });
    const exact = pickPrecisePointOnSplat(ray, fallbackTarget);
    if (exact) return exact;
  } catch (_) {}
  const viewer = window._fumocaViewer || {};
  const meta = window._fumocaCurrentRecord?.meta || {};
  const boundsRadius = Number(meta.radius || meta.bounding_radius || meta.bounds_radius || pointCloudCache.boundsRadius || viewer.boundsRadius || 0);
  const viewDist = Math.max(0.5, ray.origin.distanceTo(fallbackTarget));
  const radius = boundsRadius || Math.max(0.8, viewDist * 0.35);
  try {
    const hit = new THREE.Vector3();
    const sphere = new THREE.Sphere(fallbackTarget.clone(), radius);
    if (new THREE.Ray(ray.origin, ray.direction).intersectSphere(sphere, hit)) return hit.clone();
  } catch (_) {}
  try {
    const cameraDir = new THREE.Vector3();
    cam.getWorldDirection(cameraDir);
    const candidateDepths = [0, -radius * 0.2, radius * 0.12, -radius * 0.45, radius * 0.32, -radius * 0.72];
    const candidates = [];
    for (const offset of candidateDepths) {
      const planePoint = fallbackTarget.clone().add(cameraDir.clone().multiplyScalar(offset));
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(cameraDir, planePoint);
      const hit = new THREE.Vector3();
      if (new THREE.Ray(ray.origin, ray.direction).intersectPlane(plane, hit)) {
        const score = hit.distanceTo(fallbackTarget) + Math.abs(offset) * 0.18;
        candidates.push({ hit: hit.clone(), score });
      }
    }
    if (candidates.length) {
      candidates.sort((a, b) => a.score - b.score);
      return candidates[0].hit;
    }
  } catch (_) {}
  try {
    const depth = Math.max(0.4, ray.origin.distanceTo(fallbackTarget));
    return ray.origin.clone().add(ray.direction.clone().multiplyScalar(depth));
  } catch (_) {}
  return null;
}

function getStagePercentFromEvent(event) {
  const rect = _getViewRect();
  if (!rect || rect.width < 2) return { x: 50, y: 50 };
  const x = ((event.clientX - rect.left) / rect.width) * 100;
  const y = ((event.clientY - rect.top) / rect.height) * 100;
  return { x: Math.max(0, Math.min(100, x)), y: Math.max(0, Math.min(100, y)) };
}

async function captureEventHotspotAnchor(event) {
  const screen = getStagePercentFromEvent(event);
  const live = getCurrentViewerAnchor();
  // Surface picking is asynchronous because the point-cloud cache may need loading.
  const picked = await pickWorldAnchorFromEvent(event);
  return {
    ...live,
    x: screen.x,
    y: screen.y,
    // Only the click's picked surface point is a valid 3D anchor.
    // Never substitute the camera target, which makes hotspots drift.
    wx: Number.isFinite(picked?.x) ? Number(picked.x) : null,
    wy: Number.isFinite(picked?.y) ? Number(picked.y) : null,
    wz: Number.isFinite(picked?.z) ? Number(picked.z) : null,
  };
}

function normalizeHotspot(h, index = 0) {
  const action = h?.action || {};
  return {
    id: h?.id || uid(),
    title: h?.title || `Hotspot ${index + 1}`,
    type: h?.type || 'info',
    description: h?.description || '',
    zoom: Number.isFinite(+h?.zoom) ? +h.zoom : 1.12,
    x: Number.isFinite(+h?.x) ? +h.x : 50,
    y: Number.isFinite(+h?.y) ? +h.y : 50,
    wx: Number.isFinite(+h?.wx) ? +h.wx : null,
    wy: Number.isFinite(+h?.wy) ? +h.wy : null,
    wz: Number.isFinite(+h?.wz) ? +h.wz : null,
    link: h?.link || action.link || '',
    ctaLabel: h?.ctaLabel || action.ctaLabel || 'Open',
    ctaLink: h?.ctaLink || action.ctaLink || h?.link || '',
    sponsorLabel: h?.sponsorLabel || action.sponsorLabel || '',
    sponsorLogo: h?.sponsorLogo || action.sponsorLogo || '',
    mediaImage: h?.mediaImage || action.mediaImage || '',
    mediaVideo: h?.mediaVideo || action.mediaVideo || '',
    gallery: Array.isArray(h?.gallery) ? h.gallery : (Array.isArray(action.gallery) ? action.gallery : []),
    audioUrl: h?.audioUrl || action.audioUrl || '',
    audioAutoplay: !!(h?.audioAutoplay ?? action.audioAutoplay ?? false),
    overlayUrl: h?.overlayUrl || action.overlayUrl || '',
    overlaySplatId: h?.overlaySplatId || action.overlaySplatId || '',
    overlayMode: h?.overlayMode || action.overlayMode || 'overlay',
    overlayAutoplay: !!(h?.overlayAutoplay ?? action.overlayAutoplay ?? false),
    scenePreset: h?.scenePreset || action.scenePreset || '',
    revealTarget: h?.revealTarget || action.revealTarget || '',
    nextId: h?.nextId || action.nextId || '',
    productLabel: h?.productLabel || action.productLabel || '',
    productPrice: h?.productPrice || action.productPrice || '',
    // Preserve multi-action arrays used by vehicle demos & hotspot-actions
    actions: Array.isArray(h?.actions) ? h.actions : [],
    label: h?.label || h?.title || '',
    // Reaction controls what happens on click
    // Presets: fly | detail | image_detail | audio | link | overlay | custom
    reaction: h?.reaction || action.reaction || 'detail',
    flyOnActivate: h?.flyOnActivate !== false && action.flyOnActivate !== false,
    showCard: h?.showCard !== false && action.showCard !== false,
    cardLayout: h?.cardLayout || action.cardLayout || 'standard', // standard | side | wide
    keepInteractive: !!(h?.keepInteractive ?? action.keepInteractive ?? true),
    autoplayAudio: !!(h?.audioAutoplay ?? h?.autoplayAudio ?? action.audioAutoplay ?? false),
    openLinkOnActivate: !!(h?.openLinkOnActivate ?? action.openLinkOnActivate ?? false),
    presenterNotes: h?.presenterNotes || action.presenterNotes || '',
    // Hover preview (desktop): a close-up photo / note shown on hover, e.g. a scratch or a detail
    hoverImage: typeof h?.hoverImage === 'string' ? h.hoverImage : '',
    hoverText: typeof h?.hoverText === 'string' ? h.hoverText.slice(0, 280) : '',
    // What makes it react: 'click' (default), 'hover' (shows its content while the pointer
    // rests on it; a tap does the same on phones) or 'both' (hover shows, click goes all in)
    trigger: ['click', 'hover', 'both'].includes(h?.trigger) ? h.trigger : 'click',
    // hidden point: no dot is drawn; the spot still reacts when pressed or hovered
    hideMarker: !!h?.hideMarker,
    // how the point looks: glass (default), classic ring, number, label (always shows the title)
    markerStyle: ['glass', 'classic', 'number', 'label'].includes(h?.markerStyle) ? h.markerStyle : 'glass',
    // Voice-over for guided tours: the tour waits for it to finish
    narrationUrl: typeof h?.narrationUrl === 'string' ? h.narrationUrl : '',
    // Run the experience actions (open door, light switch…) as soon as the hotspot is clicked
    autoRunActions: !!h?.autoRunActions,
    // Story Beat: how long before it moves on to the next hotspot (ms)
    storyDelay: Number.isFinite(+h?.storyDelay) ? Math.max(800, Math.min(30000, +h.storyDelay)) : 3200,
    // A burst of light when activated (camera flash, lamp). Works with any
    // reaction; the "press" reaction is made for it.
    pressFlash: !!h?.pressFlash,
    flashColor: /^#[0-9a-f]{6}$/i.test(String(h?.flashColor || '')) ? String(h.flashColor).toLowerCase() : '#ffffff',
    action,
  };
}

async function loadHotspots(externalList = null) {
  // Prefer an explicit list (e.g. from hotspot-persist), then canonical meta,
  // then legacy metadata, then localStorage, then the shared window cache.
  let list = Array.isArray(externalList) ? externalList : null;
  if (!list) {
    const rec = window._fumocaCurrentRecord || {};
    const meta = (rec.meta && typeof rec.meta === 'object' ? rec.meta : null)
              || (rec.metadata && typeof rec.metadata === 'object' ? rec.metadata : null)
              || {};
    list = Array.isArray(meta.hotspots) ? meta.hotspots
         : (Array.isArray(meta.interactions?.hotspots) ? meta.interactions.hotspots : null);
  }
  // Studio's device preview: show the hotspots being edited right now
  if (!list && new URLSearchParams(location.search).get('studioPreview')) {
    try { const h = window.parent !== window ? window.parent.__FUMOCA_STUDIO_PREVIEW_HOTSPOTS__ : null; if (Array.isArray(h)) list = h; } catch (_) {}
  }
  if (!list && Array.isArray(window._fumocaHotspots) && window._fumocaHotspots.length) {
    list = window._fumocaHotspots;
  }
  if (!list) {
    try {
      const raw = localStorage.getItem(localKey());
      if (raw) list = JSON.parse(raw);
    } catch (_) {}
  }
  state.hotspots = (Array.isArray(list) ? list : []).map(normalizeHotspot);
  state.loaded = true;
  window._fumocaHotspots = state.hotspots.slice();
  renderPanel();
  renderHotspots();
  // Upgrade screen-only anchors to 3D when the live point cloud is available
  _upgradeScreenAnchorsToWorld().catch(() => {});
  window.dispatchEvent(new CustomEvent('fumoca:hotspotsLoaded', { detail: { count: state.hotspots.length } }));
}

async function _upgradeScreenAnchorsToWorld() {
  const need = state.hotspots.filter((h) => !Number.isFinite(h.wx) || !Number.isFinite(h.wy) || !Number.isFinite(h.wz));
  if (!need.length) return;
  await ensurePointCloudCache({ force: true });
  if (!pointCloudCache.positions?.length) return;
  const cam = window._fumocaViewerCamera || window._fumocaViewer?.camera || window._fumocaCamera;
  const view = _getViewRect();
  if (!cam || !view) return;
  cam.updateMatrixWorld?.(true);
  let upgraded = 0;
  for (const h of need) {
    const nx = ((h.x / 100) * 2) - 1;
    const ny = -(((h.y / 100) * 2) - 1);
    const origin = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    const probe = new THREE.Vector3(nx, ny, 0.5).unproject(cam);
    const direction = probe.sub(origin).normalize();
    const hit = pickPrecisePointOnSplat({ origin, direction }, window._fumocaViewerControls?.target);
    if (hit && Number.isFinite(hit.x)) {
      h.wx = hit.x; h.wy = hit.y; h.wz = hit.z;
      upgraded++;
    }
  }
  if (upgraded) {
    window._fumocaHotspots = state.hotspots.slice();
    renderHotspots();
    console.info('[hotspot-pro] upgraded', upgraded, 'screen anchors to 3D');
    // Notify navigation controls after asynchronous world-anchor recovery finishes.
    window.dispatchEvent(new CustomEvent('fumoca:hotspotsLoaded', {
      detail: { count: state.hotspots.length, spatialCount: state.hotspots.filter(h =>
        h.wx != null && h.wy != null && h.wz != null &&
        Number.isFinite(Number(h.wx)) && Number.isFinite(Number(h.wy)) && Number.isFinite(Number(h.wz))
      ).length, upgraded }
    }));
  } else {
    console.info('[hotspot-pro] no screen anchors upgraded; navigation needs authored 3D hotspot coordinates');
  }
}

function persistLocal() {
  try { localStorage.setItem(localKey(), JSON.stringify(state.hotspots)); } catch (_) {}
}

/**
 * Keep a real nif_products row in sync with any product-type hotspot.
 *
 * WHY THIS EXISTS: the existing product-authoring flow (advancedPrompt())
 * stores productLabel/productPrice directly on the hotspot as plain text —
 * there was never a real backing product record. That's fine for display,
 * but js/modules/commerce.js's checkout now calls a server-side RPC
 * (create_order_from_cart, see supabase_migration_commerce.sql) that
 * re-prices from the real nif_products table and ignores anything it
 * doesn't recognize — a security requirement, not a choice, since the
 * whole point is never trusting a price the browser sends. Without this
 * sync, cart.js's `productId: hotspot.productId || hotspot.id` would
 * resolve to a hotspot ID that matches no real product row, and the RPC
 * would silently skip every single item — an empty order on every checkout
 * for every hotspot authored the old way. This keeps a real row present so
 * that path actually works, and writes the resulting id back onto the
 * hotspot so both systems agree on which product it is.
 */
async function _syncProductHotspots(sb, nifId, userId) {
  for (const h of state.hotspots) {
    if (h.type !== 'product' || !h.productLabel) continue;
    const payload = {
      nif_id: nifId, user_id: userId, hotspot_id: h.id,
      title: h.productLabel,
      price_cents: _parsePriceToCents(h.productPrice),
      currency: 'ZAR', active: true,
    };
    try {
      if (h.productId) {
        const { error } = await sb.from('nif_products').update(payload).eq('id', h.productId);
        if (error) console.warn('[hotspot-pro] product record update failed:', error.message);
      } else {
        const { data, error } = await sb.from('nif_products').insert(payload).select('id').single();
        if (error) { console.warn('[hotspot-pro] product record create failed:', error.message); continue; }
        h.productId = data.id;
      }
    } catch (err) {
      // Table may not exist yet if supabase_migration_commerce.sql hasn't
      // been run — don't let that break hotspot saving entirely.
      console.warn('[hotspot-pro] product sync skipped (has the commerce migration been run?):', err.message);
    }
  }
}

// Extracts the first number from a price string like "R199.99", "$49", "199"
// and converts to integer cents. Defensive since this field has always been
// free-text — there's no guarantee of a consistent currency symbol/format.
function _parsePriceToCents(priceStr) {
  const match = String(priceStr || '').match(/\d+(?:[.,]\d{1,2})?/);
  if (!match) return 0;
  return Math.round(parseFloat(match[0].replace(',', '.')) * 100);
}

async function saveRemote() {
  if (state.saving) return;
  const sb = window._fumocaSupabase;
  const rec = window._fumocaCurrentRecord || {};
  if (!sb || !rec?.id) {
    persistLocal();
    return false;
  }
  state.saving = true;
  try {
    await _syncProductHotspots(sb, rec.id, rec.user_id);
    const metadata = { ...(rec.meta || {}), hotspots: state.hotspots };
    const { error } = await sb.from('nif_files').update({ meta: metadata }).eq('id', rec.id);
    if (error) throw error;
    window._fumocaCurrentRecord = { ...rec, meta: metadata };
    persistLocal();
    track('hotspot_save', { recordId: rec.id, count: state.hotspots.length });
    return true;
  } catch (err) {
    console.warn('[hotspot-pro] remote save failed, using local backup', err);
    persistLocal();
    return false;
  } finally {
    state.saving = false;
    renderPanel();
  }
}

function projectWorldToScreen(wx, wy, wz) {
  const cam = window._fumocaViewerCamera || window._fumocaViewer?.camera || window._fumocaCamera;
  if (!cam || [wx, wy, wz].some(v => !Number.isFinite(+v))) return null;
  try {
    cam.updateMatrixWorld?.(true);
    const v = new THREE.Vector3(+wx, +wy, +wz).project(cam);
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return null;
    // Map NDC → pixels on the actual WebGL canvas, then → % of hotspotLayer
    // (critical in Studio where the canvas is only the center panel).
    const view = _getViewRect();
    const layer = hotspotLayer?.getBoundingClientRect?.();
    if (!view || !layer || layer.width < 2 || layer.height < 2) {
      return {
        x: ((v.x + 1) / 2) * 100,
        y: ((1 - v.y) / 2) * 100,
        behind: v.z < -1 || v.z > 1,
      };
    }
    const px = view.left + ((v.x + 1) / 2) * view.width;
    const py = view.top + ((1 - v.y) / 2) * view.height;
    return {
      x: ((px - layer.left) / layer.width) * 100,
      y: ((py - layer.top) / layer.height) * 100,
      behind: v.z < -1 || v.z > 1,
      px, py,
    };
  } catch (_) { return null; }
}

// ── Points pinned to moving parts ──
// A hotspot on a door goes with the door: it follows the nearest splat of a
// moving part (open, explode, picked up), so it never floats where the door was.
const _pins = new Map();   // id → { key, idx | -1 }
function _sceneMeshAndAnimator() {
  const sg = window.FumocaSparkGaussian;
  const mesh = window._fumocaPublishedSparkMesh || (sg?.isEnabled?.() ? sg.getMesh?.() : null);
  const a = mesh ? globalThis._fumocaPartAnimatorByMesh?.get?.(mesh) : null;
  return { mesh, a };
}
function _pinnedWorld(h) {
  const { mesh, a } = _sceneMeshAndAnimator();
  if (!mesh || !a?.parts?.size || !a.posed || !a.rest) return null;
  const key = `${h.wx},${h.wy},${h.wz}:${a.parts.size}:${a.rest.count}`;
  let pin = _pins.get(h.id);
  if (!pin || pin.key !== key) {
    mesh.updateMatrixWorld(true);
    const l = new THREE.Vector3(+h.wx, +h.wy, +h.wz).applyMatrix4(mesh.matrixWorld.clone().invert());
    const P = a.rest.positions;
    // how close counts as "on the part": a small share of the scan's size
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < a.rest.count; i += 97) for (let k = 0; k < 3; k++) { const v = P[i * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    const reach = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 0.03;
    let best = -1, bd = reach * reach;
    for (const e of a.parts.values()) for (const i of e.members) {
      const dx = P[i * 3] - l.x, dy = P[i * 3 + 1] - l.y, dz = P[i * 3 + 2] - l.z, d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = i; }
    }
    pin = { key, idx: best }; _pins.set(h.id, pin);
  }
  if (pin.idx < 0) return null;
  const i = pin.idx, R = a.rest.positions, Q = a.posed;
  const dx = Q[i * 3] - R[i * 3], dy = Q[i * 3 + 1] - R[i * 3 + 1], dz = Q[i * 3 + 2] - R[i * 3 + 2];
  if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-7) return null;
  mesh.updateMatrixWorld(true);
  const d = new THREE.Vector3(dx, dy, dz).transformDirection(mesh.matrixWorld).multiplyScalar(new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld).x || 1);
  return [+h.wx + d.x, +h.wy + d.y, +h.wz + d.z];
}

function getRenderPosition(h) {
  const hasWorldAnchor = [h.wx, h.wy, h.wz].every(v => v != null && Number.isFinite(Number(v)));
  const moved = hasWorldAnchor ? _pinnedWorld(h) : null;
  const projected = moved ? projectWorldToScreen(...moved) : projectWorldToScreen(h.wx, h.wy, h.wz);
  if (projected && moved) projected.moved = true;
  if (projected && !projected.behind) {
    state.worldProjectionEnabled = true;
    return projected;
  }
  // A real 3D anchor must never fall back to stale screen percentages when
  // the camera turns away. Hide it until the anchor is visible again.
  if (hasWorldAnchor) return { x: -1000, y: -1000, behind: true };
  // Screen-space fallback is reserved for legacy hotspots without world coordinates.
  const view = _getViewRect();
  const layer = hotspotLayer?.getBoundingClientRect?.();
  if (view && layer && layer.width > 2 && Number.isFinite(+h.x) && Number.isFinite(+h.y)) {
    const px = view.left + (+h.x / 100) * view.width;
    const py = view.top + (+h.y / 100) * view.height;
    return {
      x: ((px - layer.left) / layer.width) * 100,
      y: ((py - layer.top) / layer.height) * 100,
      behind: false,
    };
  }
  return { x: h.x || 50, y: h.y || 50, behind: false };
}

function stopAudio() {
  try {
    state.activeAudio?.pause?.();
    if (state.activeAudio) state.activeAudio.currentTime = 0;
  } catch (_) {}
  state.activeAudio = null;
}

function playHotspotAudio(h) {
  if (!h.audioUrl) return;
  try {
    stopAudio();
    const audioUrl = safeMediaUrl(h.audioUrl);
    if (!audioUrl) return;
    const audio = new Audio(audioUrl);
    audio.preload = 'auto';
    audio.play().catch(() => {});
    state.activeAudio = audio;
    track('hotspot_audio_play', { id: h.id, type: h.type });
  } catch (_) {}
}

function buildNestedSplatUrl(h) {
  if (h.overlayUrl) {
    const overlayUrl = safeHttpUrl(h.overlayUrl);
    if (!overlayUrl) return '';
    if (/viewer\.html/i.test(overlayUrl)) return overlayUrl;
    return `embed/viewer.html?file=${encodeURIComponent(overlayUrl)}`;
  }
  if (h.overlaySplatId) return `embed/viewer.html?splatId=${encodeURIComponent(h.overlaySplatId)}`;
  if (h.link && /\.(splat|ply|ksplat)(\?|$)/i.test(h.link)) {
    return `embed/viewer.html?file=${encodeURIComponent(h.link)}`;
  }
  return '';
}

function closeNestedSplat() {
  if (!nestedOverlay) return;
  nestedOverlay.classList.remove('visible', 'ready');
  nestedOverlay.setAttribute('aria-hidden', 'true');
  if (nestedFrame) nestedFrame.src = 'about:blank';
  state.overlayUrl = '';
}

function openNestedSplat(h) {
  const url = buildNestedSplatUrl(h);
  if (!url || !nestedOverlay || !nestedFrame) return false;
  state.overlayUrl = url;
  nestedTitle.textContent = h.title || 'Nested experience';
  nestedSub.textContent = h.description || 'Interactive overlay splat';
  nestedMeta.textContent = h.productLabel
    ? `${h.productLabel}${h.productPrice ? ` · ${h.productPrice}` : ''}`
    : (h.sponsorLabel ? `Sponsored by ${h.sponsorLabel}` : 'Interactive overlay splat');
  nestedOverlay.classList.add('visible');
  nestedOverlay.setAttribute('aria-hidden', 'false');
  nestedOverlay.classList.remove('ready');
  nestedFrame.src = url;
  track('nested_splat_open', { id: h.id, type: h.type });
  return true;
}

function flyToHotspot(h) {
  const focusX = `${Math.max(4, Math.min(96, h.x))}%`;
  const focusY = `${Math.max(4, Math.min(96, h.y))}%`;
  document.documentElement.style.setProperty('--focus-x', focusX);
  document.documentElement.style.setProperty('--focus-y', focusY);
  document.documentElement.style.setProperty('--focus-size', h.type === 'tour' ? '28%' : '24%');
  document.documentElement.style.setProperty('--focus-opacity', '0.12');
  document.documentElement.style.setProperty('--outer-opacity', '0.32');
  document.documentElement.style.setProperty('--subject-scale', String(Math.max(1, Math.min(1.45, h.zoom || 1.12))));

  try {
    if (window._fumocaCameraEngine?.flyToHotspot) {
      const ok = window._fumocaCameraEngine.flyToHotspot(h);
      if (ok) return;
    }
  } catch (err) {
    console.warn('[hotspot-pro] camera-engine fallback', err);
  }

  const cam = window._fumocaViewerCamera || window._fumocaViewer?.camera;
  const controls = window._fumocaViewerControls || window._fumocaViewer?.controls;
  if (cam && controls && [h.wx, h.wy, h.wz].every(v => Number.isFinite(v))) {
    try {
      const target = new THREE.Vector3(h.wx, h.wy, h.wz);
      const startPos = cam.position.clone();
      const startTarget = controls.target?.clone ? controls.target.clone() : new THREE.Vector3();
      const dir = startPos.clone().sub(startTarget).normalize();
      const dist = Math.max(0.35, startPos.distanceTo(startTarget) / Math.max(1.02, h.zoom || 1.12));
      const endTarget = target.clone();
      const endPos = endTarget.clone().add(dir.multiplyScalar(dist));
      const t0 = performance.now();
      const duration = 950;
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / duration);
        const e = 1 - Math.pow(1 - p, 3);
        cam.position.lerpVectors(startPos, endPos, e);
        if (controls.target?.lerpVectors) controls.target.lerpVectors(startTarget, endTarget, e);
        controls.update?.();
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return;
    } catch (err) {
      console.warn('[hotspot-pro] flyTo fallback', err);
    }
  }

  const stageHost = document.getElementById('stageHost') || document.getElementById('stage');
  if (stageHost) {
    stageHost.animate(
      [
        { transform: 'scale(1) translate3d(0,0,0)' },
        { transform: `scale(${Math.max(1.02, Math.min(1.18, h.zoom || 1.1))}) translate3d(${(50 - h.x) * 0.18}px, ${(50 - h.y) * 0.18}px, 0)` },
      ],
      { duration: 800, easing: 'cubic-bezier(.2,.85,.2,1)', fill: 'forwards' }
    );
  }
}

function jumpToHotspotById(id) {
  const h = state.hotspots.find(x => x.id === id);
  if (!h) return;
  flyToHotspot(h);
  openInfo(h);
}


/* ═══════════════════════════════════════════════════════════════════════════
 * LIVING HOTSPOTS — scene-reactive differentiators
 * The 3D scene itself responds: isolate, evidence, story beats.
 * This is the product edge vs "popup on a 3D viewer" competitors.
 * ═══════════════════════════════════════════════════════════════════════════ */

const _scenePulse = {
  active: false,
  prevFocus: null,
  restoreTimer: null,
  storyTimer: null,
};

function _ensurePulseOverlay() {
  let el = document.getElementById('hsScenePulse');
  if (!el) {
    el = document.createElement('div');
    el.id = 'hsScenePulse';
    el.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:4', 'pointer-events:none',
      'opacity:0', 'transition:opacity .45s ease',
      'background:radial-gradient(circle at 50% 50%, transparent 0%, transparent 12%, rgba(3,5,8,.55) 42%, rgba(3,5,8,.82) 100%)',
    ].join(';');
    // Breathing ring
    const ring = document.createElement('div');
    ring.id = 'hsScenePulseRing';
    ring.style.cssText = [
      'position:absolute', 'width:48px', 'height:48px', 'border-radius:999px',
      'border:2px solid rgba(200,255,0,.7)',
      'box-shadow:0 0 0 0 rgba(200,255,0,.35), 0 0 40px rgba(200,255,0,.25)',
      'transform:translate(-50%,-50%)', 'left:50%', 'top:50%',
      'animation:hsPulseBreath 2.2s ease-out infinite',
    ].join(';');
    el.appendChild(ring);
    if (!document.getElementById('hsPulseKeyframes')) {
      const style = document.createElement('style');
      style.id = 'hsPulseKeyframes';
      style.textContent = `
        @keyframes hsPulseBreath {
          0%   { transform:translate(-50%,-50%) scale(.85); opacity:1; box-shadow:0 0 0 0 rgba(200,255,0,.4); }
          70%  { transform:translate(-50%,-50%) scale(1.6); opacity:.35; box-shadow:0 0 0 28px rgba(200,255,0,0); }
          100% { transform:translate(-50%,-50%) scale(1.85); opacity:0; box-shadow:0 0 0 40px rgba(200,255,0,0); }
        }
      `;
      document.head.appendChild(style);
    }
    document.body.appendChild(el);
  }
  return el;
}

function startScenePulse(h) {
  const overlay = _ensurePulseOverlay();
  const ring = document.getElementById('hsScenePulseRing');
  // where the hotspot is on screen now (its saved x/y is where it was when placed,
  // so after the camera moved the spotlight used to light empty space)
  const live = getRenderPosition(h);
  const x = live && !live.behind && Number.isFinite(live.x) ? live.x : (Number.isFinite(+h.x) ? +h.x : 50);
  const y = live && !live.behind && Number.isFinite(live.y) ? live.y : (Number.isFinite(+h.y) ? +h.y : 50);

  // Remember prior focus CSS so we can restore
  const root = document.documentElement;
  if (!_scenePulse.prevFocus) {
    _scenePulse.prevFocus = {
      focusX: root.style.getPropertyValue('--focus-x'),
      focusY: root.style.getPropertyValue('--focus-y'),
      focusSize: root.style.getPropertyValue('--focus-size'),
      focusOpacity: root.style.getPropertyValue('--focus-opacity'),
      outerOpacity: root.style.getPropertyValue('--outer-opacity'),
      focusFeather: root.style.getPropertyValue('--focus-feather'),
    };
  }

  // Drive the existing focusOverlay vignette toward the hotspot
  root.style.setProperty('--focus-x', `${x}%`);
  root.style.setProperty('--focus-y', `${y}%`);
  root.style.setProperty('--focus-size', '28%');
  root.style.setProperty('--focus-feather', '14%');
  root.style.setProperty('--focus-opacity', '0.55');
  root.style.setProperty('--outer-opacity', '0.28');

  const focusOverlay = document.getElementById('focusOverlay');
  if (focusOverlay) focusOverlay.style.opacity = '1';

  // Soft stage treatment
  const stage = document.getElementById('stage');
  if (stage) {
    stage.style.filter = 'saturate(1.08) contrast(1.04)';
    stage.style.transition = 'filter .5s ease';
  }

  if (ring) {
    ring.style.left = `${x}%`;
    ring.style.top = `${y}%`;
  }
  overlay.style.background = `radial-gradient(circle at ${x}% ${y}%, transparent 0%, transparent 10%, rgba(3,5,8,.5) 38%, rgba(3,5,8,.84) 100%)`;
  overlay.style.opacity = '1';
  _scenePulse.active = true;

  // Auto-release after a beat unless locked by card
  if (_scenePulse.restoreTimer) clearTimeout(_scenePulse.restoreTimer);
  _scenePulse.restoreTimer = setTimeout(() => {
    // Keep pulse while info card is open for this hotspot
    if (state.activeId === h.id) return;
    stopScenePulse();
  }, 5200);

  window.dispatchEvent(new CustomEvent('fumoca:scenePulse', { detail: { id: h.id, x, y } }));
}

function stopScenePulse() {
  const overlay = document.getElementById('hsScenePulse');
  if (overlay) overlay.style.opacity = '0';
  const stage = document.getElementById('stage');
  if (stage) stage.style.filter = '';
  const root = document.documentElement;
  const prev = _scenePulse.prevFocus;
  if (prev) {
    for (const [k, v] of Object.entries(prev)) {
      const cssKey = '--' + k.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
      // map focusX → --focus-x etc.
    }
    // Explicit restore
    if (prev.focusX) root.style.setProperty('--focus-x', prev.focusX); else root.style.removeProperty('--focus-x');
    if (prev.focusY) root.style.setProperty('--focus-y', prev.focusY); else root.style.removeProperty('--focus-y');
    if (prev.focusSize) root.style.setProperty('--focus-size', prev.focusSize); else root.style.removeProperty('--focus-size');
    if (prev.focusOpacity) root.style.setProperty('--focus-opacity', prev.focusOpacity); else root.style.removeProperty('--focus-opacity');
    if (prev.outerOpacity) root.style.setProperty('--outer-opacity', prev.outerOpacity); else root.style.removeProperty('--outer-opacity');
    if (prev.focusFeather) root.style.setProperty('--focus-feather', prev.focusFeather); else root.style.removeProperty('--focus-feather');
  }
  _scenePulse.active = false;
  _scenePulse.prevFocus = null;
  if (_scenePulse.restoreTimer) { clearTimeout(_scenePulse.restoreTimer); _scenePulse.restoreTimer = null; }
}

function _evidenceFromRecord(h) {
  const rec = window._fumocaCurrentRecord || {};
  const meta = rec.meta || rec.metadata || {};
  const quality = meta.quality || meta.splat_quality || {};
  const capture = meta.capture || meta.capture_info || {};
  const dims = meta.dimensions || meta.measurements || h.measurements || {};

  const rows = [];
  rows.push({ label: 'Subject', value: h.title || rec.title || '—' });
  if (h.description) rows.push({ label: 'Detail', value: h.description });
  if (dims.length || dims.width || dims.height) {
    const parts = [dims.length, dims.width, dims.height].filter(Boolean).map(String);
    rows.push({ label: 'Dimensions', value: parts.join(' × ') + (dims.unit ? ` ${dims.unit}` : '') });
  }
  if (quality.score != null || quality.confidence != null) {
    rows.push({ label: 'Capture confidence', value: `${Math.round(Number(quality.score ?? quality.confidence))}%` });
  }
  if (capture.device || meta.device) rows.push({ label: 'Captured with', value: capture.device || meta.device });
  if (capture.date || rec.created_at) {
    const d = capture.date || rec.created_at;
    try { rows.push({ label: 'Captured', value: new Date(d).toLocaleString() }); }
    catch (_) { rows.push({ label: 'Captured', value: String(d) }); }
  }
  if (capture.location || meta.location || rec.location) {
    rows.push({ label: 'Location', value: capture.location || meta.location || rec.location });
  }
  if (meta.verified || rec.verified) rows.push({ label: 'Status', value: '✓ Verified spatial capture' });
  if (h.productLabel) rows.push({ label: 'Product', value: h.productLabel + (h.productPrice ? ` · ${h.productPrice}` : '') });

  // Always show a FUMOCA differentiator line
  rows.push({ label: 'Spatial ID', value: (h.id || 'hs').slice(0, 12) + (Number.isFinite(h.wx) ? ' · 3D-anchored' : ' · view-anchored') });

  return rows;
}

function openEvidenceCard(h) {
  const rows = _evidenceFromRecord(h);
  // Reuse info card with evidence styling
  state.activeId = h.id;
  hotspotInfoCard.classList.add('visible');
  hotspotInfoCard.setAttribute('aria-hidden', 'false');
  hotspotInfoCard.dataset.layout = 'side';
  hotspotInfoCard.style.cssText = [
    'position:fixed', 'right:16px', 'top:72px', 'bottom:auto',
    'width:min(360px,calc(100vw - 32px))', 'max-height:calc(100vh - 100px)',
    'z-index:12', 'display:block', 'background:rgba(7,10,16,.96)',
    'border:1px solid rgba(200,255,0,.22)', 'border-radius:22px',
    'backdrop-filter:blur(18px)', 'box-shadow:0 18px 70px rgba(0,0,0,.5)',
    'overflow:hidden', 'pointer-events:auto',
  ].join(';');

  const media = renderMedia(h);
  hotspotInfoCard.innerHTML = `
    <div style="padding:14px 16px;border-bottom:1px solid rgba(200,255,0,.15);display:flex;justify-content:space-between;gap:12px;align-items:flex-start;">
      <div>
        <div style="font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:rgba(200,255,0,.75);margin-bottom:4px;">Spatial evidence</div>
        <div style="font-family:var(--font-display);font-size:20px;line-height:1.05;color:var(--neon);">${escapeHtml(h.title)}</div>
      </div>
      <button class="ghostBtn" id="hsCloseInfo" type="button">✕</button>
    </div>
    <div style="padding:14px 16px 16px;display:grid;gap:12px;max-height:min(70vh,720px);overflow:auto;">
      ${media || ''}
      <div style="display:grid;gap:0;border:1px solid rgba(255,255,255,.08);border-radius:14px;overflow:hidden;">
        ${rows.map((r, i) => `
          <div style="display:grid;grid-template-columns:110px 1fr;gap:8px;padding:10px 12px;background:${i % 2 ? 'rgba(255,255,255,.02)' : 'transparent'};border-top:${i ? '1px solid rgba(255,255,255,.05)' : 'none'};">
            <div style="font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:rgba(255,255,255,.4);padding-top:2px;">${escapeHtml(r.label)}</div>
            <div style="font-size:13px;color:rgba(255,255,255,.88);line-height:1.4;">${escapeHtml(String(r.value))}</div>
          </div>`).join('')}
      </div>
      <div style="font-size:11px;color:rgba(255,255,255,.4);line-height:1.5;">Evidence is derived from the spatial capture and hotspot anchor — not a flat photo annotation.</div>
      <div class="panel-actions">${actionButtons(h)}</div>
    </div>`;

  document.getElementById('hsCloseInfo')?.addEventListener('click', () => { closeInfo(); stopScenePulse(); });
  document.getElementById('hsNextBtn')?.addEventListener('click', nextHotspot);
  document.getElementById('hsPrevBtn')?.addEventListener('click', prevHotspot);
  hotspotInfoCard.querySelector('[data-hs-edit]')?.addEventListener('click', () => openPanel(true));
  hotspotInfoCard.querySelector('[data-hs-audio]')?.addEventListener('click', () => playHotspotAudio(h));
  hotspotInfoCard.querySelector('[data-hs-overlay]')?.addEventListener('click', () => openNestedSplat(h));
  if (Array.isArray(h.actions) && h.actions.length) {
    const body = hotspotInfoCard.querySelector('.panel-actions')?.parentElement || hotspotInfoCard;
    renderActionButtons(h, body, { hotspot: h });
  }
  renderHotspots();
  window.dispatchEvent(new CustomEvent('fumoca:hotspotOpened', { detail: { id: h.id, type: h.type, reaction: 'evidence' } }));
}

function runStoryBeat(h) {
  // After activate, auto-advance to nextId or next in list
  if (_scenePulse.storyTimer) clearTimeout(_scenePulse.storyTimer);
  const delay = Number(h.storyDelay) || 3200;
  _scenePulse.storyTimer = setTimeout(() => {
    if (h.nextId) {
      jumpToHotspotById(h.nextId);
      return;
    }
    const idx = state.hotspots.findIndex(x => x.id === h.id);
    if (idx >= 0 && idx < state.hotspots.length - 1) {
      activateHotspot(state.hotspots[idx + 1]);
    }
  }, delay);
}

function _resolveReaction(h) {
  // Map preset → concrete flags (author can still override individual flags)
  const preset = h.reaction || 'detail';
  const base = {
    fly: true,
    card: true,
    layout: 'standard',
    audio: false,
    link: false,
    overlay: false,
    keepInteractive: true,
  };
  const presets = {
    fly:          { fly: true,  card: false, layout: 'standard', audio: false, link: false, overlay: false, pulse: false, evidence: false, story: false },
    detail:       { fly: true,  card: true,  layout: 'standard', audio: false, link: false, overlay: false, pulse: false, evidence: false, story: false },
    image_detail: { fly: true,  card: true,  layout: 'side',     audio: false, link: false, overlay: false, pulse: false, evidence: false, story: false },
    audio:        { fly: true,  card: true,  layout: 'standard', audio: true,  link: false, overlay: false, pulse: false, evidence: false, story: false },
    link:         { fly: true,  card: true,  layout: 'standard', audio: false, link: true,  overlay: false, pulse: false, evidence: false, story: false },
    overlay:      { fly: true,  card: false, layout: 'standard', audio: false, link: false, overlay: true,  pulse: false, evidence: false, story: false },
    // Living Hotspots — market differentiators
    pulse_isolate:{ fly: true,  card: true,  layout: 'side',     audio: false, link: false, overlay: false, pulse: true,  evidence: false, story: false },
    evidence:     { fly: true,  card: false, layout: 'side',     audio: false, link: false, overlay: false, pulse: true,  evidence: true,  story: false },
    story_beat:   { fly: true,  card: true,  layout: 'standard', audio: false, link: false, overlay: false, pulse: false, evidence: false, story: true  },
    // Press button: the spot on the scan acts like the real button. No fly,
    // no card: the flash, sound and part motion fire right where it is.
    press:        { fly: false, card: false, layout: 'standard', audio: true,  link: false, overlay: false, pulse: false, evidence: false, story: false, press: true },
    custom:       null,
  };
  const fromPreset = presets[preset] || presets.detail;
  if (fromPreset) {
    return {
      fly: h.flyOnActivate !== false ? fromPreset.fly : false,
      card: h.showCard !== false ? fromPreset.card : false,
      // a preset decides its own layout (Image + detail and Scene Pulse are side cards);
      // the layout picker belongs to Custom mix. (Every saved hotspot carried
      // cardLayout 'standard', which used to override the preset.)
      layout: fromPreset.layout,
      audio: !!(h.autoplayAudio || h.audioAutoplay || fromPreset.audio),
      link: !!(h.openLinkOnActivate || fromPreset.link),
      overlay: !!(h.overlayAutoplay || fromPreset.overlay),
      pulse: !!fromPreset.pulse,
      evidence: !!fromPreset.evidence,
      story: !!fromPreset.story,
      press: !!fromPreset.press,
      keepInteractive: h.keepInteractive !== false,
    };
  }
  // custom
  return {
    fly: h.flyOnActivate !== false,
    card: h.showCard !== false,
    layout: h.cardLayout || 'standard',
    audio: !!(h.autoplayAudio || h.audioAutoplay),
    link: !!h.openLinkOnActivate,
    overlay: !!h.overlayAutoplay,
    pulse: !!h.pulseIsolate,
    evidence: !!h.evidenceMode,
    story: !!h.storyBeat,
    press: false,
    keepInteractive: h.keepInteractive !== false,
  };
}

function activateHotspot(h) {
  const rx = _resolveReaction(h);

  // Clear previous living-hotspot effects when switching
  if (_scenePulse.storyTimer) { clearTimeout(_scenePulse.storyTimer); _scenePulse.storyTimer = null; }
  if (!rx.pulse && _scenePulse.active) stopScenePulse();

  if (rx.fly) flyToHotspot(h);

  // Living: Scene Pulse — the differentiator. Dim world, spotlight the point.
  if (rx.pulse) startScenePulse(h);

  if (rx.press) {
    // Dip the marker in for a moment so the press feels physical.
    state.pressedId = h.id;
    state.pressedUntil = Date.now() + 160;
  }
  if (h.pressFlash) playFlash({ color: h.flashColor }, _hotspotClientPoint(h)).catch?.(() => {});

  if (rx.audio && h.audioUrl) playHotspotAudio(h);
  if ((h.autoRunActions || rx.press) && Array.isArray(h.actions)) {
    for (const a of h.actions) if (a?.action && (a.fromExperience || a.auto)) runAction(a.action, { hotspot: h }).catch?.(() => {});
  }
  if (h.narrationUrl && state.tourActive) _playNarration(h);

  if (h.type === 'reveal' && h.revealTarget) {
    window.dispatchEvent(new CustomEvent('fumoca:reveal', { detail: { target: h.revealTarget, hotspot: h } }));
  }
  if (h.type === 'tour_jump' && h.nextId) jumpToHotspotById(h.nextId);

  if (rx.overlay && buildNestedSplatUrl(h)) openNestedSplat(h);

  if (rx.link) {
    const url = safeHttpUrl(h.ctaLink || h.link);
    if (url) window.open(url, '_blank', 'noopener');
  }

  // Living: Spatial Evidence card (provenance / trust layer)
  if (rx.evidence) {
    openEvidenceCard(h);
  } else if (rx.card) {
    openInfo(h, { layout: rx.layout, keepInteractive: rx.keepInteractive });
  } else {
    closeInfo();
  }

  // Living: Story beat — auto-advance the narrative
  if (rx.story) runStoryBeat(h);

  track('hotspot_activate', { id: h.id, type: h.type, reaction: h.reaction || 'detail' });
}

function actionButtons(h) {
  const buttons = [];
  if (h.audioUrl) buttons.push(`<button class="e-btn e-btn-acid" data-hs-audio="${h.id}">${state.activeAudio ? 'Restart audio' : 'Play audio'}</button>`);
  if (buildNestedSplatUrl(h)) buttons.push(`<button class="e-btn e-btn-primary" data-hs-overlay="${h.id}">Open nested splat</button>`);
  const ctaUrl = safeHttpUrl(h.ctaLink), linkUrl = safeHttpUrl(h.link);
  if (ctaUrl) buttons.push(`<a href="${escapeHtml(ctaUrl)}" target="_blank" rel="noopener" class="e-btn e-btn-warn" style="text-decoration:none;display:inline-block;">${escapeHtml(h.ctaLabel || 'Open')}</a>`);
  else if (linkUrl) buttons.push(`<a href="${escapeHtml(linkUrl)}" target="_blank" rel="noopener" class="e-btn e-btn-warn" style="text-decoration:none;display:inline-block;">Open link</a>`);
  if (state.canManage) buttons.push(`<button class="e-btn e-btn-ghost" data-hs-edit="${h.id}">Edit hotspot</button><button class="e-btn e-btn-danger" data-hs-delete="${h.id}">Delete hotspot</button>`);
  if (state.hotspots.length > 1) buttons.push(`<button class="e-btn e-btn-acid" id="hsPrevBtn">← Prev</button>`);
  buttons.push(`<button class="e-btn e-btn-acid" id="hsNextBtn">Next →</button>`);
  return buttons.join('');
}

function renderGallery(h) {
  if (!Array.isArray(h.gallery) || !h.gallery.length) return '';
  return `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:8px;">${h.gallery.slice(0,6).map(safeHttpUrl).filter(Boolean).map(src => `<a href="${escapeHtml(src)}" target="_blank" rel="noopener" style="display:block;border-radius:12px;overflow:hidden;border:1px solid rgba(255,255,255,.08);"><img src="${escapeHtml(src)}" alt="gallery item" style="width:100%;height:84px;object-fit:cover;display:block;background:#0b0e14;"></a>`).join('')}</div>`;
}

function renderMedia(h) {
  const videoUrl = safeMediaUrl(h.mediaVideo), imageUrl = safeMediaUrl(h.mediaImage);
  if (videoUrl) return `<video src="${escapeHtml(videoUrl)}" controls playsinline style="width:100%;border-radius:14px;background:#05070b;"></video>`;
  if (imageUrl) return `<img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(h.title)}" style="width:100%;border-radius:14px;display:block;background:#05070b;max-height:220px;object-fit:cover;">`;
  return '';
}

function openInfo(h, opts = {}) {
  state.activeId = h.id;
  const layout = opts.layout || h.cardLayout || 'standard';
  const keepInteractive = opts.keepInteractive !== false && h.keepInteractive !== false;

  hotspotInfoCard.classList.add('visible');
  hotspotInfoCard.setAttribute('aria-hidden', 'false');
  hotspotInfoCard.dataset.layout = layout;
  hotspotInfoCard.dataset.interactive = keepInteractive ? '1' : '0';

  // Layout styles — side/wide put the card out of the way so the 3D view stays usable
  if (layout === 'side' || layout === 'wide') {
    hotspotInfoCard.style.cssText = [
      'position:fixed',
      'right:16px',
      'top:72px',
      'bottom:auto',
      layout === 'wide' ? 'width:min(420px,calc(100vw - 32px))' : 'width:min(340px,calc(100vw - 32px))',
      'max-height:calc(100vh - 100px)',
      'z-index:12',
      'display:block',
      'background:rgba(7,10,16,.94)',
      'border:1px solid rgba(255,255,255,.1)',
      'border-radius:22px',
      'backdrop-filter:blur(18px)',
      'box-shadow:0 18px 70px rgba(0,0,0,.42)',
      'overflow:hidden',
      'pointer-events:auto',
    ].join(';');
  } else {
    // Reset to CSS defaults for standard bottom-right card
    hotspotInfoCard.style.cssText = '';
    hotspotInfoCard.classList.add('visible');
  }

  const sponsor = h.sponsorLabel ? `<span class="lasso-badge">Sponsor · ${escapeHtml(h.sponsorLabel)}</span>` : '';
  const product = h.productLabel ? `<span class="lasso-badge">${escapeHtml(h.productLabel)}${h.productPrice ? ` · ${escapeHtml(h.productPrice)}` : ''}</span>` : '';
  const preset = h.scenePreset ? `<span class="lasso-badge">${escapeHtml(h.scenePreset)}</span>` : '';
  const reactionBadge = h.reaction ? `<span class="lasso-badge">${escapeHtml(h.reaction)}</span>` : '';
  const idxInList = state.hotspots.findIndex(x => x.id === h.id);
  const progress = state.hotspots.length > 1
    ? `<div style="font-size:11px;color:rgba(255,255,255,.5);margin-top:2px;">${idxInList + 1} of ${state.hotspots.length}${state.tourActive ? ' · touring' : ''}</div>`
    : '';

  const mediaBlock = renderMedia(h);
  const isImageLayout = (layout === 'side' || layout === 'wide') && (h.mediaImage || h.mediaVideo);

  hotspotInfoCard.innerHTML = `
    <div style="padding:16px 16px 10px;border-bottom:1px solid rgba(255,255,255,.08);display:flex;justify-content:space-between;gap:12px;align-items:flex-start;">
      <div>
        <div style="font-family:var(--font-display);font-size:22px;line-height:1.05;color:var(--neon);letter-spacing:.04em;">${escapeHtml(h.title)}</div>
        <div style="font-size:11px;color:rgba(255,255,255,.45);margin-top:4px;text-transform:uppercase;letter-spacing:.08em;">${escapeHtml(h.type || 'info')}</div>
        ${progress}
      </div>
      <button class="ghostBtn" id="hsCloseInfo" type="button">✕</button>
    </div>
    ${h.presenterNotes ? `<div style="padding:10px 16px;background:rgba(255,209,102,.08);border-bottom:1px solid rgba(255,209,102,.15);font-size:12px;color:#ffd166;"><strong>🎤 Presenter note:</strong> ${escapeHtml(h.presenterNotes)}</div>` : ''}
    <div style="padding:14px 16px 16px;display:grid;gap:10px;max-height:min(72vh,760px);overflow:auto;">
      ${isImageLayout && mediaBlock ? `<div style="border-radius:14px;overflow:hidden;border:1px solid rgba(255,255,255,.08);">${mediaBlock}</div>` : mediaBlock}
      <div style="font-size:13px;line-height:1.6;color:rgba(255,255,255,.78);">${escapeHtml(h.description || 'Interactive focus point')}</div>
      <div class="lasso-chip-row">
        <span class="lasso-badge">Zoom ${(h.zoom || 1.12).toFixed(2)}×</span>
        ${Number.isFinite(h.wx) ? '<span class="lasso-badge">3D anchor</span>' : '<span class="lasso-badge">Screen anchor</span>'}
        ${reactionBadge}${sponsor}${product}${preset}
      </div>
      ${renderGallery(h)}
      <div class="panel-actions">${actionButtons(h)}</div>
    </div>`;

  document.getElementById('hsCloseInfo')?.addEventListener('click', closeInfo);
  document.getElementById('hsNextBtn')?.addEventListener('click', nextHotspot);
  document.getElementById('hsPrevBtn')?.addEventListener('click', prevHotspot);
  hotspotInfoCard.querySelector('[data-hs-edit]')?.addEventListener('click', () => openPanel(true));
  hotspotInfoCard.querySelector('[data-hs-delete]')?.addEventListener('click', async () => {
    if (!state.canManage || !confirm('Delete this hotspot?')) return;
    state.hotspots = state.hotspots.filter(x => x.id !== h.id);
    closeInfo();
    renderHotspots();
    renderPanel();
    await saveRemote();
  });
  hotspotInfoCard.querySelector('[data-hs-audio]')?.addEventListener('click', () => playHotspotAudio(h));
  hotspotInfoCard.querySelector('[data-hs-overlay]')?.addEventListener('click', () => openNestedSplat(h));
  // v78 — multi-action hotspots: render action buttons if the hotspot has an actions array
  if (Array.isArray(h.actions) && h.actions.length) {
    const body = hotspotInfoCard.querySelector('.panel-actions')?.parentElement
              || hotspotInfoCard.querySelector('div[style*="padding:14px"]')
              || hotspotInfoCard;
    renderActionButtons(h, body, { hotspot: h });
  }
  renderHotspots();
  window.dispatchEvent(new CustomEvent('fumoca:hotspotOpened', { detail: { id: h.id, type: h.type, reaction: h.reaction || 'detail' } }));
}

function closeInfo() {
  hotspotInfoCard.classList.remove('visible');
  hotspotInfoCard.setAttribute('aria-hidden', 'true');
  hotspotInfoCard.removeAttribute('data-layout');
  hotspotInfoCard.removeAttribute('data-interactive');
  hotspotInfoCard.style.cssText = '';
  state.activeId = null;
  // Release living-hotspot scene effects when the user dismisses the card
  if (_scenePulse.active) stopScenePulse();
  if (_scenePulse.storyTimer) { clearTimeout(_scenePulse.storyTimer); _scenePulse.storyTimer = null; }
  renderHotspots();
}

// Markers are made once and only moved every frame. (They used to be thrown
// away and rebuilt 60 times a second: a real click — press and release on the
// same element, ~100 ms apart — never landed, and hover flickered.)
const _hsCamera = () => window._fumocaViewerCamera || window._fumocaViewer?.camera || window._fumocaCamera || window.camera;
/** Is there a scene on screen for these points to belong to? */
function _sceneShown() {
  const S = window.S;
  if (S && Array.isArray(S.alive) === false && S.alive && S.alive.length === 0) return false;
  const sg = window.FumocaSparkGaussian;
  const mesh = window._fumocaPublishedSparkMesh || (sg?.isEnabled?.() ? sg.getMesh?.() : null);
  if (!mesh) return true;   // other renderers: nothing to check against
  for (let o = mesh; o; o = o.parent) if (o.visible === false) return false;
  return !!mesh.parent;
}
const _markers = new Map();   // id → { el, sig }
const _markerSig = (h) => [h.title, h.type, h.trigger, h.hoverImage, h.hoverText, h.reaction, h.markerStyle].join('\u0001');
function renderHotspots() {
  window._fumocaHotspots = state.hotspots.slice();
  if (!hotspotLayer) return;
  _ensurePressStyles();
  hotspotLayer.style.display = state.markersVisible ? '' : 'none';
  // The layer covers the whole screen: it must never take touches/drags from
  // the 3D view. Each marker button takes its own clicks (pointer-events:auto).
  hotspotLayer.style.pointerEvents = 'none';
  // this module owns the layer: anything else painted into it is cleared
  // (other modules hand their data to Hotspot Pro)
  for (const child of Array.from(hotspotLayer.children)) {
    if (child.dataset?.hsPro !== '1') child.remove();
  }
  const live = new Set();
  const now = Date.now();
  for (const h of state.hotspots) {
    live.add(h.id);
    let m = _markers.get(h.id);
    const sig = _markerSig(h);
    if (!m || m.sig !== sig || m.el.parentNode !== hotspotLayer) {
      if (m) m.el.remove();
      m = { el: makeMarker(h), sig };
      _markers.set(h.id, m);
      hotspotLayer.appendChild(m.el);
    }
    const pos = getRenderPosition(h), el = m.el;
    // a point hidden behind the object, off camera, or whose scene is gone fades away
    const away = pos.behind || !_sceneShown() || (state.occlude && !pos.moved && !(state.placeMode || state.draft?.id === h.id) && isOccluded(h, _hsCamera(), THREE));
    const left = `${pos.x}%`, top = `${pos.y}%`;
    if (el.style.left !== left) el.style.left = left;
    if (el.style.top !== top) el.style.top = top;
    const pressed = state.pressedId === h.id && now < state.pressedUntil;
    const editing = hotspotPanel?.classList.contains('open');
    const cls = `hotspot-marker${state.activeId === h.id && !h.hideMarker ? ' active pulse' : ''}${_hover.id === h.id ? ' hovered' : ''}${pressed ? ' hs-pressed' : ''}${h.hideMarker ? (editing ? ' hs-hidden hs-hidden-edit' : ' hs-hidden') : ''}${away ? ' hs-away' : ''}`;
    if (el.className !== cls) el.className = cls;
  }
  for (const [id, m] of _markers) if (!live.has(id)) { m.el.remove(); _markers.delete(id); if (_hover.id === id) _endHover(true); }
}

// Where a hotspot sits on screen right now, in client pixels (for the flash).
function _hotspotClientPoint(h) {
  const pos = getRenderPosition(h);
  if (!pos || pos.behind) return null;
  if (Number.isFinite(pos.px) && Number.isFinite(pos.py)) return { x: pos.px, y: pos.py };
  const layer = hotspotLayer?.getBoundingClientRect?.();
  if (!layer || layer.width < 2) return null;
  return { x: layer.left + (pos.x / 100) * layer.width, y: layer.top + (pos.y / 100) * layer.height };
}

// "Press button" hotspots look like a spot to press rather than an info pin,
// and dip in when pressed. Injected once so every host page (viewer, Studio,
// embeds) gets the same look without each one copying the CSS.
function _ensurePressStyles() {
  if (document.getElementById('fumocaPressHotspotStyles')) return;
  const st = document.createElement('style');
  st.id = 'fumocaPressHotspotStyles';
  st.textContent = `
    .hotspot-marker[data-reaction="press"]{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.95);box-shadow:0 0 0 0 rgba(255,255,255,.45);animation:fumocaPressInvite 2.2s ease-out infinite;transition:transform .09s ease;}
    .hotspot-marker[data-reaction="press"]::after{inset:5px;background:rgba(255,255,255,.9);}
    .hotspot-marker[data-reaction="press"].hs-pressed{transform:translate(-50%,-50%) scale(.72);animation:none;}
    @keyframes fumocaPressInvite{0%{box-shadow:0 0 0 0 rgba(255,255,255,.45)}70%{box-shadow:0 0 0 12px rgba(255,255,255,0)}100%{box-shadow:0 0 0 0 rgba(255,255,255,0)}}
    @media (prefers-reduced-motion: reduce){.hotspot-marker[data-reaction="press"]{animation:none;}}
    .hotspot-marker{transition:opacity .22s ease, transform .22s ease, box-shadow .2s;}
    .hotspot-marker.hs-away{opacity:0!important;pointer-events:none!important;transform:translate(-50%,-50%) scale(.55)!important;}
    .hotspot-marker[data-style="glass"]{width:22px;height:22px;border:1.5px solid rgba(255,255,255,.9);background:rgba(255,255,255,.16);box-shadow:0 2px 10px rgba(0,0,0,.35);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);}
    .hotspot-marker[data-style="glass"]::after{inset:7px;background:#fff;box-shadow:0 0 6px rgba(255,255,255,.8);}
    .hotspot-marker[data-style="glass"]:hover,.hotspot-marker[data-style="glass"].active{transform:translate(-50%,-50%) scale(1.18);box-shadow:0 0 0 6px rgba(255,255,255,.12),0 2px 14px rgba(0,0,0,.4);}
    .hotspot-marker[data-style="number"]{width:24px;height:24px;border:none;background:#fff;color:#0b0d10;box-shadow:0 2px 10px rgba(0,0,0,.4);display:grid;place-items:center;font:800 12px/1 system-ui,sans-serif;}
    .hotspot-marker[data-style="number"]::after{display:none;}
    .hotspot-marker[data-style="number"]:hover,.hotspot-marker[data-style="number"].active{background:#c8ff00;}
    .hotspot-marker[data-style="label"]{width:12px;height:12px;border:2px solid #fff;background:rgba(0,0,0,.35);box-shadow:0 1px 6px rgba(0,0,0,.4);}
    .hotspot-marker[data-style="label"]::after{display:none;}
    .hotspot-marker[data-style="label"] .hotspot-pill{display:block!important;top:auto;bottom:16px;background:rgba(10,12,14,.78);color:#fff;border-color:rgba(255,255,255,.25);backdrop-filter:blur(6px);}
    .hotspot-marker[data-style="glass"] .hotspot-pill,.hotspot-marker[data-style="number"] .hotspot-pill{color:#fff;border-color:rgba(255,255,255,.25);background:rgba(10,12,14,.82);top:30px;}
    .hotspot-marker.hs-hidden{background:transparent!important;border-color:transparent!important;box-shadow:none!important;animation:none!important;cursor:pointer;width:34px;height:34px;}
    .hotspot-marker.hs-hidden::after,.hotspot-marker.hs-hidden::before{display:none!important;}
    .hotspot-marker.hs-hidden .hotspot-pill{opacity:0!important;}
    .hotspot-marker.hs-hidden.hs-hidden-edit{border:1.5px dashed rgba(200,255,0,.55)!important;}
    .hotspot-marker.hs-hidden.hs-pressed{transform:translate(-50%,-50%) scale(.9);}
  `;
  document.head.appendChild(st);
}

function makeMarker(h) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'hotspot-marker';
  el.dataset.id = h.id;
  el.dataset.type = h.type;
  el.dataset.trigger = h.trigger || 'click';
  el.dataset.hsPro = '1';
  el.dataset.reaction = h.reaction || 'detail';
  el.style.pointerEvents = 'auto';
  el.title = h.title;
  el.setAttribute('aria-label', h.reaction === 'press' ? `Press: ${h.title || 'button'}` : (h.title || 'Hotspot'));
  el.dataset.style = h.markerStyle || 'glass';
  const num = state.hotspots.findIndex(x => x.id === h.id) + 1;
  el.innerHTML = `${el.dataset.style === 'number' ? `<span class="hs-num">${num || ''}</span>` : ''}<span class="hotspot-pill">${escapeHtml(h.title)}</span>`;
  const byHover = h.trigger === 'hover' || h.trigger === 'both';
  el.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    _hideHoverCard();
    const cur = state.hotspots.find(x => x.id === h.id) || h;
    // hover-only hotspots: a click / tap pins the same preview (phones have no hover)
    if (cur.trigger === 'hover') { _startHover(cur, el, { pinned: true }); return; }
    _endHover(true);
    activateHotspot(cur);
  });
  if (byHover) {
    el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'touch') return; const cur = state.hotspots.find(x => x.id === h.id) || h; _startHover(cur, el); });
    el.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') _leaveSoon(); });
    el.addEventListener('focus', () => { const cur = state.hotspots.find(x => x.id === h.id) || h; _startHover(cur, el); });
    el.addEventListener('blur', () => _leaveSoon());
  } else if (h.hoverImage || h.hoverText) {
    el.addEventListener('pointerenter', (e) => { if (e.pointerType !== 'touch') _showHoverCard(h, el); });
    el.addEventListener('pointerleave', _hideHoverCard);
    el.addEventListener('focus', () => _showHoverCard(h, el));
    el.addEventListener('blur', _hideHoverCard);
  }
  return el;
}

// ── Hover hotspots: the hotspot's own content, live, while the pointer rests on it ──
const _hover = { id: null, card: null, timer: 0, pinned: false, pulse: false, audio: null };
function _hoverCardEl() {
  if (_hover.card) return _hover.card;
  const c = document.createElement('div');
  c.className = 'fumoca-hover-live';
  c.setAttribute('role', 'dialog');
  Object.assign(c.style, {
    position: 'fixed', zIndex: '60', width: 'min(320px, 86vw)', maxHeight: '70vh', overflow: 'auto',
    background: 'rgba(10,12,16,.96)', border: '1px solid rgba(200,255,0,.35)', borderRadius: '14px',
    color: '#fff', font: '13px/1.45 Inter, system-ui, sans-serif', boxShadow: '0 18px 50px rgba(0,0,0,.55)',
    opacity: '0', transform: 'translateY(6px) scale(.98)', transition: 'opacity .16s ease, transform .16s ease',
    pointerEvents: 'auto',
  });
  // moving into the card keeps it open, so links and buttons in it can be used
  c.addEventListener('pointerenter', () => { clearTimeout(_hover.timer); });
  c.addEventListener('pointerleave', () => _leaveSoon());
  document.body.appendChild(c);
  _hover.card = c;
  return c;
}
function _hoverHtml(h) {
  const img = safeMediaUrl(h.mediaImage || h.hoverImage || '');
  const vid = safeMediaUrl(h.mediaVideo || '');
  const body = h.description || h.hoverText || '';
  const price = h.productPrice ? `<div style="font-weight:800;color:#c8ff00;margin-top:4px">${escapeHtml(h.productLabel ? `${h.productLabel} · ` : '')}${escapeHtml(h.productPrice)}</div>` : '';
  const cta = safeHttpUrl(h.ctaLink || h.link);
  const gallery = Array.isArray(h.gallery) ? h.gallery.slice(0, 4).map(safeMediaUrl).filter(Boolean) : [];
  return `${vid ? `<video src="${escapeHtml(vid)}" autoplay muted loop playsinline style="display:block;width:100%;max-height:200px;object-fit:cover;border-radius:14px 14px 0 0"></video>`
    : img ? `<img src="${escapeHtml(img)}" alt="" style="display:block;width:100%;max-height:200px;object-fit:cover;border-radius:14px 14px 0 0">` : ''}
    <div style="padding:11px 13px 12px">
      <div style="font-weight:800;font-size:14px">${escapeHtml(h.title || '')}</div>${price}
      ${body ? `<div style="opacity:.82;margin-top:4px;white-space:pre-wrap">${escapeHtml(body)}</div>` : ''}
      ${gallery.length ? `<div style="display:grid;grid-template-columns:repeat(${Math.min(4, gallery.length)},1fr);gap:6px;margin-top:8px">${gallery.map(g => `<img src="${escapeHtml(g)}" alt="" style="width:100%;height:56px;object-fit:cover;border-radius:8px">`).join('')}</div>` : ''}
      <div class="hs-live-actions" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:9px">
        ${cta ? `<a href="${escapeHtml(cta)}" target="_blank" rel="noopener" style="background:#c8ff00;color:#000;font-weight:800;padding:6px 11px;border-radius:999px;text-decoration:none">${escapeHtml(h.ctaLabel || 'Open')}</a>` : ''}
        ${buildNestedSplatUrl(h) ? `<button type="button" data-hs-live-overlay style="background:#1d2330;color:#fff;border:1px solid rgba(255,255,255,.2);padding:6px 11px;border-radius:999px;cursor:pointer">Open in 3D</button>` : ''}
        ${h.trigger === 'both' ? `<button type="button" data-hs-live-more style="background:transparent;color:#c8ff00;border:1px solid rgba(200,255,0,.4);padding:6px 11px;border-radius:999px;cursor:pointer">More</button>` : ''}
      </div>
    </div>`;
}
function _placeLiveCard(c, anchor) {
  // keep the card inside the 3D view (not over Studio's panels or timeline),
  // beside the marker so the marker itself stays visible
  const r = anchor.getBoundingClientRect();
  const host = document.getElementById('viewport') || document.getElementById('stageHost') || null;
  let b = host ? host.getBoundingClientRect() : null;
  if (!b || b.width < 240 || b.height < 160) b = { left: 0, top: 0, right: innerWidth, bottom: innerHeight, width: innerWidth, height: innerHeight };
  const media = c.querySelector('img,video');
  if (media) media.style.maxHeight = (b.height < 520 ? Math.max(90, Math.round(b.height * 0.32)) : 200) + 'px';
  const w = c.offsetWidth || 320, hgt = c.offsetHeight || 200, pad = 8, gap = 14;
  let left = r.right + gap;
  if (left + w > b.right - pad) left = r.left - w - gap;           // no room on the right → left side
  if (left < b.left + pad) left = Math.max(b.left + pad, Math.min(b.right - w - pad, r.left + r.width / 2 - w / 2));
  let top = r.top + r.height / 2 - hgt / 2;                          // centred on the marker
  top = Math.max(b.top + pad, Math.min(b.bottom - hgt - pad, top));
  if (hgt > b.height - 2 * pad) top = Math.max(pad, Math.min(innerHeight - hgt - pad, r.top - 20));
  c.style.left = `${Math.round(left)}px`; c.style.top = `${Math.round(top)}px`;
}
function _startHover(h, anchor, { pinned = false } = {}) {
  clearTimeout(_hover.timer);
  if (_hover.id === h.id) { _hover.pinned = _hover.pinned || pinned; return; }
  _endHover(true);
  _hover.id = h.id; _hover.pinned = pinned;
  const rx = _resolveReaction(h);
  const c = _hoverCardEl();
  c.innerHTML = _hoverHtml(h);
  if (Array.isArray(h.actions) && h.actions.length) renderActionButtons(h, c.querySelector('.hs-live-actions'), { hotspot: h });
  c.querySelector('[data-hs-live-overlay]')?.addEventListener('click', () => { _endHover(true); openNestedSplat(h); });
  c.querySelector('[data-hs-live-more]')?.addEventListener('click', () => { _endHover(true); activateHotspot(h); });
  _placeLiveCard(c, anchor);
  c.querySelector('img,video')?.addEventListener('load', () => _placeLiveCard(c, anchor), { once: true });
  requestAnimationFrame(() => { c.style.opacity = '1'; c.style.transform = 'translateY(0) scale(1)'; });
  // the reaction itself, without flying the camera: spotlight, sound, actions
  if (rx.pulse) { startScenePulse(h); _hover.pulse = true; }
  if ((rx.audio || h.reaction === 'audio') && h.audioUrl) {
    try { const a = new Audio(safeMediaUrl(h.audioUrl)); a.volume = 0.9; a.play().catch(() => {}); _hover.audio = a; } catch (_) {}
  }
  if (h.autoRunActions && Array.isArray(h.actions)) for (const a of h.actions) if (a?.action) runAction(a.action, { hotspot: h }).catch?.(() => {});
  renderHotspots();
  window.dispatchEvent(new CustomEvent('fumoca:hotspotHover', { detail: { id: h.id, reaction: h.reaction || 'detail' } }));
  track('hotspot_hover', { id: h.id, reaction: h.reaction || 'detail' });
}
function _leaveSoon() {
  clearTimeout(_hover.timer);
  if (_hover.pinned) return;
  _hover.timer = setTimeout(() => _endHover(), 220);
}
function _endHover(now = false) {
  clearTimeout(_hover.timer);
  if (!_hover.id) return;
  _hover.id = null; _hover.pinned = false;
  if (_hover.pulse) { _hover.pulse = false; if (!state.activeId) stopScenePulse(); }
  if (_hover.audio) { try { _hover.audio.pause(); } catch (_) {} _hover.audio = null; }
  const c = _hover.card;
  if (c) { c.style.opacity = '0'; c.style.transform = 'translateY(6px) scale(.98)'; if (now) c.innerHTML = ''; }
  renderHotspots();
}
// a pinned preview (tap on a phone) closes when tapping elsewhere
if (typeof document !== 'undefined') document.addEventListener('pointerdown', (e) => {
  if (!_hover.id || !_hover.pinned) return;
  if (e.target?.closest?.('.fumoca-hover-live, .hotspot-marker')) return;
  _endHover(true);
}, true);

// Hover preview card: a close-up image / short note next to the hotspot.
let _hoverCard = null;
function _showHoverCard(h, anchor) {
  if (!_hoverCard) {
    _hoverCard = document.createElement('div');
    _hoverCard.className = 'fumoca-hover-card';
    _hoverCard.setAttribute('role', 'tooltip');
    Object.assign(_hoverCard.style, {
      position: 'fixed', zIndex: 60, pointerEvents: 'none', maxWidth: '260px', borderRadius: '14px', overflow: 'hidden',
      background: 'rgba(10,12,16,.92)', border: '1px solid rgba(255,255,255,.12)', boxShadow: '0 18px 40px rgba(0,0,0,.45)',
      color: '#fff', font: '500 12px/1.45 system-ui, sans-serif', opacity: '0', transform: 'translateY(4px)',
      transition: 'opacity .16s ease, transform .16s ease', backdropFilter: 'blur(8px)',
    });
    document.body.appendChild(_hoverCard);
  }
  const img = safeMediaUrl ? safeMediaUrl(h.hoverImage) : '';
  _hoverCard.innerHTML = `${img ? `<img src="${escapeHtml(img)}" alt="" style="display:block;width:100%;max-height:200px;object-fit:cover">` : ''}` +
    `<div style="padding:10px 12px"><div style="font-weight:700;margin-bottom:2px">${escapeHtml(h.title || '')}</div>${h.hoverText ? `<div style="opacity:.8">${escapeHtml(h.hoverText)}</div>` : ''}</div>`;
  const r = anchor.getBoundingClientRect();
  const left = Math.min(window.innerWidth - 270, r.right + 10), top = Math.max(10, Math.min(window.innerHeight - 260, r.top - 20));
  _hoverCard.style.left = `${left}px`; _hoverCard.style.top = `${top}px`;
  requestAnimationFrame(() => { _hoverCard.style.opacity = '1'; _hoverCard.style.transform = 'translateY(0)'; });
}
function _hideHoverCard() {
  if (_hoverCard) { _hoverCard.style.opacity = '0'; _hoverCard.style.transform = 'translateY(4px)'; }
}

function _gotoTourIndex(idx) {
  if (!state.hotspots.length) return;
  const n = state.hotspots.length;
  state.tourIndex = ((idx % n) + n) % n; // handles negative wraparound too
  const h = state.hotspots[state.tourIndex];
  activateHotspot(h);
  // Manual navigation during an active tour must cancel and reschedule the
  // pending auto-advance timer from THIS position — without this, clicking
  // Next/Prev while a tour is running left the old timer armed, and it would
  // fire moments later and jump again from the position the tour thought it
  // was still at, not the one just manually selected. Confusing mid-jump for
  // a live presenter, and a real bug independent of anything added today.
  if (state.tourActive) {
    if (state.tourTimer) clearTimeout(state.tourTimer);
    state.tourTimer = setTimeout(_advanceTour, state.tourDelay);
  }
}

function nextHotspot() {
  if (!state.hotspots.length) return;
  const idx = state.activeId != null ? state.hotspots.findIndex(h => h.id === state.activeId) : state.tourIndex;
  _gotoTourIndex(idx + 1);
}

function prevHotspot() {
  if (!state.hotspots.length) return;
  const idx = state.activeId != null ? state.hotspots.findIndex(h => h.id === state.activeId) : state.tourIndex;
  _gotoTourIndex(idx - 1);
}

function stopTour() {
  state.tourActive = false;
  try { _narration.audio?.pause(); } catch (_) {}
  if (state.tourTimer) clearTimeout(state.tourTimer);
  state.tourTimer = null;
  window.dispatchEvent(new CustomEvent('fumoca:tourStopped'));
  renderPanel();
}

function _advanceTour() {
  if (!state.tourActive || !state.hotspots.length) return;
  const atEnd = state.tourIndex >= state.hotspots.length - 1;
  if (atEnd && !state.tourLoop) {
    stopTour();
    window.dispatchEvent(new CustomEvent('fumoca:tourComplete'));
    return;
  }
  state.tourIndex = (state.tourIndex + 1) % state.hotspots.length;
  const h = state.hotspots[state.tourIndex];
  activateHotspot(h);
  // With a voice-over, move on when the narration ends (never before the usual stop time).
  if (h.narrationUrl && _narration.audio) {
    const started = Date.now();
    _narration.audio.onended = () => {
      const wait = Math.max(600, state.tourDelay * 0.5 - (Date.now() - started));
      if (state.tourActive) state.tourTimer = setTimeout(_advanceTour, wait);
    };
    _narration.audio.onerror = () => { if (state.tourActive) state.tourTimer = setTimeout(_advanceTour, state.tourDelay); };
  } else {
    state.tourTimer = setTimeout(_advanceTour, state.tourDelay);
  }
}

const _narration = { audio: null };
function _playNarration(h) {
  try {
    _narration.audio?.pause();
    const url = safeHttpUrl(h.narrationUrl);
    if (!url) return;
    const a = new Audio(url);
    a.preload = 'auto';
    _narration.audio = a;
    a.play().catch(() => {});
  } catch (_) {}
}

function startTour() {
  if (!state.hotspots.length) return;
  state.tourActive = true;
  state.tourIndex = -1;
  _advanceTour();
  window.dispatchEvent(new CustomEvent('fumoca:tourStarted', { detail: { count: state.hotspots.length } }));
  renderPanel();
}


function _ensurePlaceCursor() {
  let el = document.getElementById('hsPlaceCursor');
  if (!el) {
    el = document.createElement('div');
    el.id = 'hsPlaceCursor';
    el.style.cssText = [
      'position:fixed', 'width:22px', 'height:22px', 'border-radius:999px',
      'border:2px solid rgba(200,255,0,.95)', 'background:rgba(200,255,0,.2)',
      'box-shadow:0 0 0 8px rgba(200,255,0,.1),0 0 18px rgba(200,255,0,.35)',
      'transform:translate(-50%,-50%)', 'pointer-events:none', 'z-index:40',
      'display:none', 'transition:left .04s linear,top .04s linear'
    ].join(';');
    document.body.appendChild(el);
  }
  return el;
}

function _ensurePlaceHint() {
  let el = document.getElementById('hsPlaceHint');
  if (!el) {
    el = document.createElement('div');
    el.id = 'hsPlaceHint';
    el.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:28px', 'transform:translateX(-50%)',
      'z-index:41', 'padding:12px 20px', 'border-radius:999px',
      'background:rgba(7,10,16,.92)', 'border:1px solid rgba(200,255,0,.35)',
      'color:#e8ff8a', 'font-size:13px', 'letter-spacing:.02em',
      'box-shadow:0 12px 40px rgba(0,0,0,.45)', 'display:none',
      'backdrop-filter:blur(12px)', 'pointer-events:none', 'max-width:90vw',
      'text-align:center'
    ].join(';');
    document.body.appendChild(el);
  }
  return el;
}

function enterPlaceMode() {
  if (!state.canManage) return;
  // A Studio tool left on (measure, box, brush…) would take the placing click.
  try { if (window.S?.mode && window.S.mode !== 'orbit') window.FumocaStudioHooks?.setMode?.('orbit'); } catch (_) {}
  state.placeMode = true;
  state.editingId = null;
  state.draft = null;
  const cursor = _ensurePlaceCursor();
  const hint = _ensurePlaceHint();
  cursor.style.display = 'block';
  hint.style.display = 'block';
  hint.textContent = 'Click on the 3D object to place a hotspot · Esc to cancel';
  document.body.style.cursor = 'crosshair';
  openPanel(true);
  renderPanel();
  track('hotspot_place_mode_enter');
}

function exitPlaceMode() {
  state.placeMode = false;
  const cursor = document.getElementById('hsPlaceCursor');
  const hint = document.getElementById('hsPlaceHint');
  if (cursor) cursor.style.display = 'none';
  if (hint) hint.style.display = 'none';
  document.body.style.cursor = '';
  renderPanel();
}

// 📎 next to every media field: pick a picture / sound from this computer.
// Uploaded to Fumoca storage when signed in (kept on the published page);
// otherwise it works in this session only, and says so.
const _UPLOAD_FIELDS = { mediaImage: 'image/*', hoverImage: 'image/*', audioUrl: 'audio/*', narrationUrl: 'audio/*' };
function _attachUploadButtons(root) {
  if (!root) return;
  for (const [name, accept] of Object.entries(_UPLOAD_FIELDS)) {
    const input = root.querySelector(`[name="${name}"]`);
    if (!input || input.dataset.upload) continue;
    input.dataset.upload = '1';
    if (!input.value && state.draft?.[name]) input.value = state.draft[name];
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;align-items:center';
    input.parentNode.insertBefore(row, input); row.appendChild(input);
    input.style.flex = '1';
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'e-btn e-btn-ghost'; btn.textContent = '📎'; btn.title = 'Choose a file from this computer';
    btn.style.cssText = 'padding:8px 10px;min-width:0';
    const file = document.createElement('input'); file.type = 'file'; file.accept = accept; file.hidden = true;
    const note = document.createElement('div'); note.style.cssText = 'font-size:10.5px;color:rgba(255,255,255,.5);margin-top:2px';
    row.append(btn, file); row.after(note);
    btn.addEventListener('click', () => { file.value = ''; file.click(); });
    file.addEventListener('change', async () => {
      const f = file.files?.[0]; if (!f) return;
      if (f.size > 25 * 1024 * 1024) { note.textContent = 'That file is over 25 MB: use a smaller one.'; return; }
      note.textContent = `Uploading ${f.name}…`; btn.disabled = true;
      let url = '', kept = false;
      try {
        const { default: r2 } = await import('../r2Client.js');
        const res = await r2.upload(`hotspots/${Date.now()}_${f.name.replace(/[^\w.-]+/g, '_')}`, f);
        if (res?.publicUrl) { url = res.publicUrl; kept = true; }
      } catch (_) {}
      if (!url) url = URL.createObjectURL(f);
      btn.disabled = false;
      // the draft holds it (the editor may redraw), then the field shows it
      if (state.draft) state.draft[name] = url;
      const live = document.querySelector(`#hsEditorForm [name="${name}"]`) || input;
      live.value = url;
      note.textContent = kept ? `✓ ${f.name} uploaded.` : `${f.name} works here for now. Sign in and choose it again so it shows on the published page.`;
    });
  }
}

function openHotspotEditor(seed, { isNew = true } = {}) {
  state.draft = normalizeHotspot(seed || {}, state.hotspots.length);
  state.editingId = isNew ? null : state.draft.id;
  state.placeMode = false;
  const cursor = document.getElementById('hsPlaceCursor');
  const hint = document.getElementById('hsPlaceHint');
  if (cursor) cursor.style.display = 'none';
  if (hint) hint.style.display = 'none';
  document.body.style.cursor = '';
  openPanel(true);
  renderPanel();
  // Focus title field after paint
  requestAnimationFrame(() => {
    document.getElementById('hsEditTitle')?.focus();
  });
}

function cancelHotspotEditor() {
  state.draft = null;
  state.editingId = null;
  exitPlaceMode();
  renderPanel();
}

async function commitHotspotEditor() {
  if (!state.draft) return;
  const form = document.getElementById('hsEditorForm');
  if (form) {
    const title = form.querySelector('[name="title"]')?.value?.trim();
    const type = (form.querySelector('[name="type"]')?.value || 'info').toLowerCase();
    const reaction = form.querySelector('[name="reaction"]:checked')?.value || 'detail';
    const description = form.querySelector('[name="description"]')?.value || '';
    const zoom = Math.max(1, Math.min(2.5, Number(form.querySelector('[name="zoom"]')?.value) || 1.12));
    const link = form.querySelector('[name="link"]')?.value?.trim() || '';
    const ctaLabel = form.querySelector('[name="ctaLabel"]')?.value?.trim() || 'Open';
    const mediaImage = form.querySelector('[name="mediaImage"]')?.value?.trim() || '';
    const audioUrl = form.querySelector('[name="audioUrl"]')?.value?.trim() || '';

    state.draft.title = title || state.draft.title || 'Hotspot';
    state.draft.type = type;
    state.draft.reaction = reaction;
    state.draft.trigger = form.querySelector('[name="trigger"]:checked')?.value || 'click';
    state.draft.hideMarker = !!form.querySelector('[name="hideMarker"]')?.checked;
    state.draft.description = description;
    state.draft.zoom = zoom;
    state.draft.link = link;
    state.draft.ctaLink = link;
    state.draft.ctaLabel = ctaLabel;
    state.draft.mediaImage = mediaImage;
    state.draft.audioUrl = audioUrl;

    // Interactive experience
    state.draft.hoverImage = form.querySelector('[name="hoverImage"]')?.value?.trim() || '';
    state.draft.hoverText = (form.querySelector('[name="hoverText"]')?.value || '').trim().slice(0, 280);
    state.draft.narrationUrl = form.querySelector('[name="narrationUrl"]')?.value?.trim() || '';
    state.draft.autoRunActions = !!form.querySelector('[name="autoRunActions"]')?.checked;
    state.draft.pressFlash = !!form.querySelector('[name="pressFlash"]')?.checked;
    const flashColor = form.querySelector('[name="flashColor"]')?.value || '';
    state.draft.flashColor = /^#[0-9a-f]{6}$/i.test(flashColor) ? flashColor.toLowerCase() : '#ffffff';
    const exp = form.querySelector('[name="experience"]')?.value || '';
    const expLabel = (form.querySelector('[name="experienceLabel"]')?.value || '').trim().slice(0, 40);
    const kept = (Array.isArray(state.draft.actions) ? state.draft.actions : []).filter(a => !a?.fromExperience);
    if (exp && !(/^(walk|balls):/.test(exp) && ![state.draft.wx, state.draft.wy, state.draft.wz].every(v => Number.isFinite(+v) && v !== null))) {
      const [kind, ...rest] = exp.split(':'); const ref = rest.join(':');
      const here = [state.draft.wx, state.draft.wy, state.draft.wz].map(Number);
      const action = kind === 'lock' ? { type: 'lock', to: rest[0] || 'unlock', partId: rest.slice(1).join(':') }
        : kind === 'effect' ? { type: 'effect', fxId: ref, to: 'toggle' }
        : kind === 'screen' ? { type: 'screen', op: rest[0] || 'power', screenId: rest.slice(1).join(':') || '*', sound: true }
        : kind === 'walk' ? { type: 'walk', point: here }
        : kind === 'balls' ? { type: 'balls', point: here, count: 5 }
        : kind === 'explode' ? { type: 'explode', to: 'toggle' }
        : kind === 'part' ? { type: 'part', partId: ref, to: 'toggle' }
        : kind === 'lamp' ? { type: 'lighting', lampId: ref, to: 'toggle' }
        : { type: 'lighting', mood: ref };
      const icon = kind === 'lock' ? '🔓' : kind === 'effect' ? '💨' : kind === 'screen' ? (rest[0] === 'power' ? '⏻' : rest[0] === 'next' ? '▶' : rest[0] === 'home' ? '⌂' : '◀') : kind === 'walk' ? '🚶' : kind === 'balls' ? '⚽' : kind === 'explode' ? '💥' : kind === 'part' ? '🚪' : kind === 'lamp' ? '💡' : '🎨';
      const opt = _experienceOptions().find(o => o.v === exp);
      kept.push({ id: 'exp_' + Date.now().toString(36), fromExperience: true, icon, label: expLabel || opt?.l || 'Interact', action });
    }
    state.draft.actions = kept;

    // Custom flags (only meaningful when reaction === custom, but always stored)
    state.draft.flyOnActivate = !!form.querySelector('[name="flyOnActivate"]')?.checked;
    state.draft.showCard = !!form.querySelector('[name="showCard"]')?.checked;
    state.draft.autoplayAudio = !!form.querySelector('[name="autoplayAudio"]')?.checked;
    state.draft.audioAutoplay = state.draft.autoplayAudio;
    state.draft.openLinkOnActivate = !!form.querySelector('[name="openLinkOnActivate"]')?.checked;
    state.draft.keepInteractive = !!form.querySelector('[name="keepInteractive"]')?.checked;
    state.draft.cardLayout = form.querySelector('[name="cardLayout"]')?.value || 'standard';

    // Convenience presets
    if (reaction === 'image_detail') {
      state.draft.cardLayout = 'side';
      state.draft.showCard = true;
      state.draft.flyOnActivate = true;
    }
    if (reaction === 'fly') {
      state.draft.showCard = false;
    }
    if (reaction === 'audio') {
      state.draft.autoplayAudio = true;
      state.draft.audioAutoplay = true;
    }
    if (reaction === 'pulse_isolate') {
      state.draft.cardLayout = 'side';
      state.draft.showCard = true;
      state.draft.flyOnActivate = true;
      state.draft.keepInteractive = true;
    }
    if (reaction === 'evidence') {
      state.draft.cardLayout = 'side';
      state.draft.flyOnActivate = true;
    }
    if (reaction === 'story_beat') {
      state.draft.showCard = true;
      state.draft.flyOnActivate = true;
    }
    if (reaction === 'press') {
      // Pressing a button should not move the camera or cover the scan.
      state.draft.showCard = false;
      state.draft.flyOnActivate = false;
      state.draft.autoplayAudio = !!audioUrl;
      state.draft.audioAutoplay = !!audioUrl;
    }
  }

  const normalized = normalizeHotspot(state.draft, state.hotspots.length);
  const existingIdx = state.hotspots.findIndex((x) => x.id === normalized.id);

  if (existingIdx >= 0) {
    state.hotspots[existingIdx] = { ...state.hotspots[existingIdx], ...normalized };
  } else {
    state.hotspots.push(normalized);
  }

  state.draft = null;
  state.editingId = null;
  // you just made or changed a hotspot: show the markers so you can try it
  state.markersVisible = true;
  exitPlaceMode();
  renderHotspots();
  renderPanel();
  await saveRemote();
  activateHotspot(normalized);
  track('hotspot_saved', { id: normalized.id, type: normalized.type, reaction: normalized.reaction, isNew: existingIdx < 0 });
}

// Interactive experience fields: open a part, flip a light switch, set a mood,
// hover close-ups and a voice-over for guided tours.
function _experienceOptions() {
  const opts = [{ v: '', l: 'Nothing extra' }];
  const partList = window.FumocaParts?.list?.() || [];
  for (const p of partList) opts.push({ v: 'part:' + p.id, l: `Open / close: ${p.name}` });
  if (partList.length > 1) opts.push({ v: 'explode:all', l: '💥 Exploded view (all parts apart / together)' });
  const lockable = (window.FumocaPartsList?.() || []).filter(p => p.locked);
  for (const p of lockable) opts.push({ v: `lock:unlock:${p.id}`, l: `🔓 Unlock: ${p.name}` }, { v: `lock:toggle:${p.id}`, l: `🔐 Lock / unlock: ${p.name}` });
  for (const f of (window.FumocaFx?.list?.() || [])) opts.push({ v: `effect:${f.id}`, l: `💨 Start / stop: ${f.name}` });
  const tvs = (window.FumocaTutorial?.getTutorial?.()?.screens || window.__FUMOCA_PRESENT__?.tutorial?.screens || []).filter(sc => sc?.pages?.length);
  for (const sc of tvs) opts.push(
    { v: `screen:power:${sc.id}`, l: `📺 ${sc.name}: power on / off` },
    { v: `screen:next:${sc.id}`, l: `▶ ${sc.name}: next (channel / page)` },
    { v: `screen:prev:${sc.id}`, l: `◀ ${sc.name}: previous` },
    ...(sc.menu ? [{ v: `screen:home:${sc.id}`, l: `⌂ ${sc.name}: home menu` }] : []));
  opts.push({ v: 'walk:here', l: '🚶 Walk visitors to this spot (Solid · Play)' }, { v: 'balls:here', l: '⚽ Drop bouncing balls here (Solid · Play)' });
  const lamps = window.FumocaLook?.lamps?.() || window._fumocaLighting?.settings?.lamps || [];
  for (const l of lamps) opts.push({ v: 'lamp:' + l.id, l: `Light switch: ${l.name}` });
  for (const [k, label] of [['natural', 'Natural'], ['golden', 'Golden hour'], ['studio', 'Studio softbox'], ['night', 'Moonlit night'], ['neon', 'Neon'], ['noir', 'Noir'], ['sunsetRim', 'Sunset rim'], ['product', 'Clean product']])
    opts.push({ v: 'mood:' + k, l: `Mood: ${label}` });
  return opts;
}
function _experienceFieldsHtml(h) {
  const current = (h.actions || []).find(a => a?.fromExperience)?.action;
  const sel = current?.type === 'lock' ? `lock:${current.to}:${current.partId}` : current?.type === 'effect' ? `effect:${current.fxId}` : current?.type === 'screen' ? `screen:${current.op}:${current.screenId}` : current?.type === 'walk' ? 'walk:here' : current?.type === 'balls' ? 'balls:here' : current?.type === 'explode' ? 'explode:all' : current?.type === 'part' ? 'part:' + current.partId : current?.type === 'lighting' ? (current.lampId ? 'lamp:' + current.lampId : 'mood:' + current.mood) : '';
  const input = 'width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:13px;';
  return `
    <div style="display:grid;gap:8px;padding:10px;border-radius:12px;border:1px solid rgba(200,255,0,.18);background:rgba(200,255,0,.03)">
      <div style="font-size:11px;color:#c8ff00;font-weight:700">Interactive experience</div>
      <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">When clicked, also…
        <select name="experience" style="${input}">${_experienceOptions().map(o => `<option value="${escapeHtml(o.v)}" ${o.v === sel ? 'selected' : ''}>${escapeHtml(o.l)}</option>`).join('')}</select>
      </label>
      <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:rgba(255,255,255,.8);"><input type="checkbox" name="autoRunActions" ${h.autoRunActions ? 'checked' : ''}> Do it straight away (otherwise visitors get a button)</label>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:rgba(255,255,255,.8);"><input type="checkbox" name="pressFlash" ${h.pressFlash ? 'checked' : ''}> 📸 Flash of light when pressed</label>
        <label style="display:flex;align-items:center;gap:6px;font-size:11px;color:rgba(255,255,255,.55);">Colour <input type="color" name="flashColor" value="${escapeHtml(h.flashColor || '#ffffff')}" style="width:34px;height:24px;padding:0;border:0;background:none;cursor:pointer;"></label>
        <button type="button" class="e-btn e-btn-ghost" id="hsFlashPreview" style="padding:6px 10px;font-size:11px;">Try it</button>
      </div>
      <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">Button label
        <input name="experienceLabel" value="${escapeHtml((h.actions || []).find(a => a?.fromExperience)?.label || '')}" placeholder="e.g. Open driver door · Lights on · Start engine" style="${input}">
      </label>
      <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">Hover close-up image (shows when the pointer rests on the hotspot)
        <input name="hoverImage" value="${escapeHtml(h.hoverImage || '')}" placeholder="https://…/close-up.jpg" style="${input}">
      </label>
      <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">Hover note
        <input name="hoverText" maxlength="280" value="${escapeHtml(h.hoverText || '')}" placeholder="e.g. Small scratch on the rear bumper" style="${input}">
      </label>
      <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">Voice-over for the guided tour (the tour waits for it)
        <input name="narrationUrl" value="${escapeHtml(h.narrationUrl || '')}" placeholder="https://…/voiceover-kitchen.mp3" style="${input}">
      </label>
    </div>`;
}

function _editorFormHtml(h) {
  const isNew = !state.editingId;
  const reaction = h.reaction || 'detail';
  const reactionOptions = [
    { id: 'fly',           label: 'Fly only',            desc: 'Camera zooms in — no card' },
    { id: 'detail',        label: 'Detail card',         desc: 'Fly + info card (default)' },
    { id: 'image_detail',  label: 'Image + detail',      desc: 'Fly + side card with large image' },
    { id: 'pulse_isolate', label: '✦ Scene Pulse',       desc: 'World dims, spotlight on the point — living focus' },
    { id: 'evidence',      label: '✦ Spatial Evidence',  desc: 'Provenance card: capture trust, dimensions, spatial ID' },
    { id: 'story_beat',    label: '✦ Story Beat',        desc: 'Fly + card, then auto-advance the narrative' },
    { id: 'press',         label: '✦ Press button',      desc: 'The spot works like the real button: flash, your sound (Audio URL below) and the part motion fire right there. No zoom, no card' },
    { id: 'audio',         label: 'Audio focus',         desc: 'Fly + autoplay audio + card' },
    { id: 'link',          label: 'Open link',           desc: 'Fly + open CTA link' },
    { id: 'overlay',       label: 'Nested splat',        desc: 'Fly + open nested 3D overlay' },
    { id: 'custom',        label: 'Custom mix',          desc: 'Pick individual behaviours below' },
  ];
  return `
    <div class="e-control" id="hsEditorForm" style="border:1px solid rgba(200,255,0,.28);background:rgba(200,255,0,.04);border-radius:16px;padding:14px;">
      <div class="e-label"><span>${isNew ? 'New hotspot' : 'Edit hotspot'}</span><span class="e-val">${Number.isFinite(h.wx) ? '3D anchor' : 'Screen anchor'}</span></div>
      <div style="display:grid;gap:10px;margin-top:10px;">
        <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">
          Title
          <input name="title" id="hsEditTitle" value="${escapeHtml(h.title || '')}" placeholder="e.g. Driver door"
            style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:13px;">
        </label>
        <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">
          Type
          <select name="type" style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:13px;">
            ${['info','audio','link','tour','reveal','tour_jump','splat_overlay','product','sponsor'].map(t =>
              `<option value="${t}" ${h.type === t ? 'selected' : ''}>${t}</option>`
            ).join('')}
          </select>
        </label>

        <div style="display:grid;gap:6px;">
          <div style="font-size:11px;color:rgba(255,255,255,.55);">When does it react?</div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
            ${[['click', 'Click', 'Opens when clicked'], ['hover', 'Hover', 'Shows while the pointer rests on it · tap on phones'], ['both', 'Hover + click', 'Hover shows it, click goes all in']].map(([v, l, d]) => `
              <label title="${d}" style="display:grid;gap:2px;padding:8px;border-radius:10px;border:1px solid ${(h.trigger || 'click') === v ? 'rgba(200,255,0,.45)' : 'rgba(255,255,255,.08)'};background:${(h.trigger || 'click') === v ? 'rgba(200,255,0,.08)' : 'transparent'};cursor:pointer;font-size:12px;color:#fff;">
                <span><input type="radio" name="trigger" value="${v}" ${(h.trigger || 'click') === v ? 'checked' : ''}> ${l}</span>
                <span style="font-size:10px;color:rgba(255,255,255,.45);">${d}</span>
              </label>`).join('')}
          </div>
          <label style="display:flex;gap:8px;align-items:center;font-size:12px;color:#fff;cursor:pointer;" title="No dot is shown to visitors; pressing or hovering that spot still works">
            <input type="checkbox" name="hideMarker" ${h.hideMarker ? 'checked' : ''}> Hide this point (visitors press the spot itself)
          </label>
        </div>

        <div style="display:grid;gap:6px;">
          <div style="font-size:11px;color:rgba(255,255,255,.55);">Reaction</div>
          <div style="display:grid;gap:6px;">
            ${reactionOptions.map(r => `
              <label style="display:flex;gap:10px;align-items:flex-start;padding:8px 10px;border-radius:10px;border:1px solid ${reaction === r.id ? 'rgba(200,255,0,.45)' : 'rgba(255,255,255,.08)'};background:${reaction === r.id ? 'rgba(200,255,0,.08)' : 'transparent'};cursor:pointer;">
                <input type="radio" name="reaction" value="${r.id}" ${reaction === r.id ? 'checked' : ''} style="margin-top:3px;">
                <span>
                  <span style="display:block;font-size:13px;color:#fff;">${r.label}</span>
                  <span style="display:block;font-size:11px;color:rgba(255,255,255,.45);margin-top:2px;">${r.desc}</span>
                </span>
              </label>`).join('')}
          </div>
        </div>

        <div id="hsCustomFlags" style="display:${reaction === 'custom' ? 'grid' : 'none'};gap:8px;padding:10px;border-radius:10px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);">
          <div style="font-size:11px;color:rgba(255,255,255,.5);margin-bottom:2px;">Custom mix</div>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:rgba(255,255,255,.8);"><input type="checkbox" name="flyOnActivate" ${h.flyOnActivate !== false ? 'checked' : ''}> Fly / zoom camera</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:rgba(255,255,255,.8);"><input type="checkbox" name="showCard" ${h.showCard !== false ? 'checked' : ''}> Show detail card</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:rgba(255,255,255,.8);"><input type="checkbox" name="autoplayAudio" ${h.autoplayAudio || h.audioAutoplay ? 'checked' : ''}> Autoplay audio</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:rgba(255,255,255,.8);"><input type="checkbox" name="openLinkOnActivate" ${h.openLinkOnActivate ? 'checked' : ''}> Open link immediately</label>
          <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:rgba(255,255,255,.8);"><input type="checkbox" name="keepInteractive" ${h.keepInteractive !== false ? 'checked' : ''}> Keep 3D view interactive</label>
          <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">Card layout
            <select name="cardLayout" style="width:100%;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:12px;">
              <option value="standard" ${h.cardLayout === 'standard' || !h.cardLayout ? 'selected' : ''}>Standard (bottom-right)</option>
              <option value="side" ${h.cardLayout === 'side' ? 'selected' : ''}>Side panel</option>
              <option value="wide" ${h.cardLayout === 'wide' ? 'selected' : ''}>Wide side panel</option>
            </select>
          </label>
        </div>

        <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">
          Description
          <textarea name="description" rows="3" placeholder="What should visitors know here?"
            style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:13px;resize:vertical;">${escapeHtml(h.description || '')}</textarea>
        </label>
        <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">
          Zoom (${(h.zoom || 1.12).toFixed(2)}×)
          <input name="zoom" type="range" min="1" max="2.5" step="0.02" value="${h.zoom || 1.12}"
            oninput="this.previousSibling.textContent='Zoom ('+(+this.value).toFixed(2)+'×)'"
            style="width:100%;">
        </label>
        <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">
          Image URL (shows large in Image + detail reaction)
          <input name="mediaImage" value="${escapeHtml(h.mediaImage || '')}" placeholder="https://…/photo.jpg"
            style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:13px;">
        </label>
        <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">
          Link / CTA URL (optional)
          <input name="link" value="${escapeHtml(h.ctaLink || h.link || '')}" placeholder="https://…"
            style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:13px;">
        </label>
        <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">
          CTA button label
          <input name="ctaLabel" value="${escapeHtml(h.ctaLabel || 'Open')}" placeholder="Open"
            style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:13px;">
        </label>
        <label style="display:grid;gap:4px;font-size:11px;color:rgba(255,255,255,.55);">
          Audio URL (optional)
          <input name="audioUrl" value="${escapeHtml(h.audioUrl || '')}" placeholder="https://…/clip.mp3"
            style="width:100%;padding:10px 12px;border-radius:10px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.35);color:#fff;font-size:13px;">
        </label>
        ${_experienceFieldsHtml(h)}
        <div class="panel-actions" style="margin-top:4px;display:flex;gap:8px;flex-wrap:wrap;">
          <button type="button" class="e-btn e-btn-acid" id="hsEditorSave">${isNew ? 'Create hotspot' : 'Save changes'}</button>
          <button type="button" class="e-btn e-btn-ghost" id="hsEditorCancel">Cancel</button>
        </div>
      </div>
    </div>`;
}

function renderPanel() {
  if (!hotspotPanel) return;
  const rows = state.hotspots.map((h) => `
    <div class="e-control" data-row="${h.id}">
      <div class="e-label"><span>${escapeHtml(h.title)}</span><span class="e-val">${escapeHtml(h.reaction || h.type || 'detail')}</span></div>
      <div class="e-note">${escapeHtml(h.description || 'No description')} · zoom ${(h.zoom || 1.12).toFixed(2)}×${h.mediaImage ? ' · image' : ''}${buildNestedSplatUrl(h) ? ' · nested splat' : ''}${h.audioUrl ? ' · audio' : ''}${h.ctaLink ? ' · cta' : ''}</div>
      <div class="panel-actions" style="margin-top:10px;">
        <button class="e-btn e-btn-acid" data-action="fly" data-id="${h.id}">Go</button>
        ${buildNestedSplatUrl(h) ? `<button class="e-btn e-btn-primary" data-action="overlay" data-id="${h.id}">Overlay</button>` : ''}
        ${state.canManage ? `<button class="e-btn e-btn-ghost" data-action="edit" data-id="${h.id}">Edit</button><button class="e-btn e-btn-ghost" data-action="animate" data-id="${h.id}">Animate part</button><button class="e-btn e-btn-danger" data-action="delete" data-id="${h.id}">Delete</button>` : ''}
      </div>
    </div>`).join('');

  hotspotPanel.innerHTML = `
    <div class="edit-header">
      <div>
        <div class="edit-title">HOTSPOTS PRO</div>
        <div class="edit-sub">Universal scene actions · overlays · audio · CTAs · owner-only management</div>
      </div>
      <button class="ghostBtn" id="hsPanelClose">✕</button>
    </div>
    <div class="edit-pane active" style="display:block;">
      <div class="e-stats">
        <div class="e-stat"><div class="e-stat-val">${state.hotspots.length}</div><div class="e-stat-lbl">Hotspots</div></div>
        <div class="e-stat sel"><div class="e-stat-val">${state.canManage ? 'OWNER' : 'VIEW'}</div><div class="e-stat-lbl">Access</div></div>
        <div class="e-stat warn"><div class="e-stat-val">${state.worldProjectionEnabled ? '3D' : '2D'}</div><div class="e-stat-lbl">Anchor mode</div></div>
      </div>
      <div class="e-control">
        <div class="e-label"><span>Experience actions</span><span class="e-val">${state.saving ? 'Saving…' : 'Ready'}</span></div>
        <button class="e-btn e-btn-primary" id="hsNextTour">Next hotspot</button>
        <button class="e-btn e-btn-ghost" id="hsToggleMarkers">${state.markersVisible ? 'Hide scene markers' : 'Show scene markers'}</button>
        <select class="e-btn e-btn-ghost" id="hsPointStyle" title="How the points look to visitors">
          ${[['glass', '◉ Glass dot'], ['number', '① Numbers'], ['label', '🏷 Labels'], ['classic', '◎ Classic ring']].map(([v, l]) => `<option value="${v}" ${(state.hotspots[0]?.markerStyle || 'glass') === v ? 'selected' : ''}>Points: ${l}</option>`).join('')}
        </select>
        <label class="e-btn e-btn-ghost" style="display:inline-flex;gap:6px;align-items:center;cursor:pointer" title="A point on the far side of the object is hidden until you turn to it"><input type="checkbox" id="hsOcclude" ${state.occlude ? 'checked' : ''}> Hide points behind the object</label>
        <button class="e-btn e-btn-ghost" id="hsHidePoints" title="Visitors see no dots; pressing or hovering each spot still works">${state.hotspots.length && state.hotspots.every(h => h.hideMarker) ? '◉ Show the points to visitors' : '◌ Hide the points (press the spot)'}</button>
        <button class="e-btn e-btn-warn" id="hsToggleTour">${state.tourActive ? 'Stop tour' : 'Start tour'}</button>
        <button class="e-btn e-btn-ghost" id="hsPresentBtn">${document.fullscreenElement ? '🡼 Exit present' : '🎦 Present'}</button>
        <label style="display:inline-flex;align-items:center;gap:5px;font-size:11px;color:rgba(255,255,255,.6);margin-left:8px;">
          <input type="checkbox" id="hsTourLoop" ${state.tourLoop ? 'checked' : ''}> Loop
        </label>
        ${state.canManage ? (
          state.placeMode
            ? '<button class="e-btn e-btn-warn" id="hsCancelPlace">Cancel placement</button>'
            : state.draft
              ? ''
              : '<button class="e-btn e-btn-acid" id="hsAdd">＋ Add hotspot</button><button class="e-btn e-btn-ghost" id="hsCaptureCurrent">Capture current view</button><button class="e-btn e-btn-ghost" id="hsSave">Save hotspots</button>'
        ) : ''}
        <div class="e-note">${
          state.placeMode
            ? 'Click anywhere on the 3D object to drop a hotspot. Esc cancels.'
            : state.draft
              ? 'Fill in the details below, then save.'
              : 'Add hotspot → click the object to place → fill details → save. Capture current view uses the camera target. Shift+click also places.'
        }</div>
      </div>
      ${state.draft ? _editorFormHtml(state.draft) : ''}
      ${rows || '<div class="e-control"><div class="e-note">No hotspots yet.</div></div>'}
    </div>`;

  hotspotPanel.querySelector('#hsPanelClose')?.addEventListener('click', () => openPanel(false));
  hotspotPanel.querySelector('#hsNextTour')?.addEventListener('click', nextHotspot);
  hotspotPanel.querySelector('#hsPointStyle')?.addEventListener('change', (e) => {
    const v = e.target.value;
    state.hotspots = state.hotspots.map(h => ({ ...h, markerStyle: v }));
    window._fumocaHotspots = state.hotspots.slice();
    renderHotspots(); saveRemote?.();
    window.dispatchEvent(new CustomEvent('fumoca:hotspotsChanged', { detail: { hotspots: state.hotspots } }));
  });
  hotspotPanel.querySelector('#hsOcclude')?.addEventListener('change', (e) => {
    state.occlude = !!e.target.checked;
    try { localStorage.setItem('fumoca.hsOcclude', state.occlude ? '1' : '0'); } catch (_) {}
    renderHotspots();
  });
  hotspotPanel.querySelector('#hsHidePoints')?.addEventListener('click', () => {
    const hide = !(state.hotspots.length && state.hotspots.every(h => h.hideMarker));
    state.hotspots = state.hotspots.map(h => ({ ...h, hideMarker: hide }));
    window._fumocaHotspots = state.hotspots.slice();
    renderHotspots(); renderPanel(); saveRemote?.();
    window.dispatchEvent(new CustomEvent('fumoca:hotspotsChanged', { detail: { hotspots: state.hotspots } }));
  });
  hotspotPanel.querySelector('#hsToggleMarkers')?.addEventListener('click', () => {
    state.markersVisible = !state.markersVisible;
    renderHotspots();
    renderPanel();
  });
  hotspotPanel.querySelector('#hsToggleTour')?.addEventListener('click', () => { if (state.tourActive) stopTour(); else startTour(); });
  hotspotPanel.querySelector('#hsTourLoop')?.addEventListener('change', (e) => { state.tourLoop = e.target.checked; });
  hotspotPanel.querySelector('#hsPresentBtn')?.addEventListener('click', () => {
    // document.documentElement, not #viewerShell — #hotspotInfoCard (the
    // panel showing title/description/presenter notes/Next/Prev) lives
    // outside #viewerShell in the DOM. Fullscreening just #viewerShell would
    // make the info card vanish entirely during "Present" mode, defeating
    // the point of a presenter view.
    if (document.fullscreenElement) document.exitFullscreen?.();
    else document.documentElement.requestFullscreen?.().catch(err =>
      console.warn('[hotspot-pro] Fullscreen request failed:', err.message));
  });
  hotspotPanel.querySelector('#hsAdd')?.addEventListener('click', () => {
    enterPlaceMode();
  });
  hotspotPanel.querySelector('#hsCancelPlace')?.addEventListener('click', () => {
    exitPlaceMode();
  });
  hotspotPanel.querySelector('#hsCaptureCurrent')?.addEventListener('click', () => {
    const seed = getCurrentViewerAnchor();
    openHotspotEditor({ ...seed, title: `Hotspot ${state.hotspots.length + 1}` }, { isNew: true });
  });
  hotspotPanel.querySelector('#hsSave')?.addEventListener('click', async () => { await saveRemote(); renderPanel(); });
  hotspotPanel.querySelector('#hsEditorSave')?.addEventListener('click', () => { commitHotspotEditor(); });
  _attachUploadButtons(hotspotPanel.querySelector('#hsEditorForm') || hotspotPanel);
  hotspotPanel.querySelector('#hsEditorCancel')?.addEventListener('click', () => cancelHotspotEditor());
  // Preview the flash at the spot being edited, before saving
  hotspotPanel.querySelector('#hsFlashPreview')?.addEventListener('click', () => {
    const color = hotspotPanel.querySelector('#hsEditorForm [name="flashColor"]')?.value;
    playFlash({ color }, state.draft ? _hotspotClientPoint(state.draft) : null).catch?.(() => {});
  });
  // Toggle custom flags panel when reaction changes
  hotspotPanel.querySelectorAll('[name="reaction"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      const custom = document.getElementById('hsCustomFlags');
      if (custom) custom.style.display = radio.value === 'custom' && radio.checked ? 'grid' : 'none';
      // Also hide when another radio is selected
      if (!radio.checked) return;
      if (custom) custom.style.display = radio.value === 'custom' ? 'grid' : 'none';
    });
  });
  hotspotPanel.querySelectorAll('[data-action="fly"]').forEach(btn => btn.addEventListener('click', () => {
    const h = state.hotspots.find(x => x.id === btn.dataset.id); if (h) activateHotspot(h);
  }));
  hotspotPanel.querySelectorAll('[data-action="overlay"]').forEach(btn => btn.addEventListener('click', () => {
    const h = state.hotspots.find(x => x.id === btn.dataset.id); if (h) openNestedSplat(h);
  }));
  hotspotPanel.querySelectorAll('[data-action="edit"]').forEach(btn => btn.addEventListener('click', () => {
    const idx = state.hotspots.findIndex(x => x.id === btn.dataset.id);
    if (idx < 0) return;
    openHotspotEditor(state.hotspots[idx], { isNew: false });
  }));
  hotspotPanel.querySelectorAll('[data-action="delete"]').forEach(btn => btn.addEventListener('click', () => {
    const idx = state.hotspots.findIndex(x => x.id === btn.dataset.id);
    if (idx < 0) return;
    if (!confirm('Delete this hotspot?')) return;
    const removedId = state.hotspots[idx].id;
    state.hotspots.splice(idx, 1);
    if (state.activeId === removedId) closeInfo();
    renderHotspots(); renderPanel();
    saveRemote();
  }));
  hotspotPanel.querySelectorAll('[data-action="animate"]').forEach(btn => btn.addEventListener('click', () => {
    const h = state.hotspots.find(x => x.id === btn.dataset.id);
    if (h) animatePartFlow(h);
  }));
}

/**
 * Real authoring flow for a "toggle this part open/closed" hotspot action —
 * see js/modules/nif-part-toggle.js for exactly what this bakes and why it's
 * a snap toggle, not smooth animation (the live viewer's third-party splat
 * library has no supported fast path for moving points post-load, and this
 * codebase already has one abandoned attempt at live blob-URL scene
 * swapping — see _fumocaApplyRendererPreview's own comment in viewer.js).
 *
 * Uses the same prompt()-based pattern as promptHotspot()/advancedPrompt()
 * elsewhere in this file, rather than introducing a new form UI style.
 */
async function animatePartFlow(h) {
  const nifUrl = window._fumocanifUrl || window._fumocaCurrentRecord?.nif_url;
  if (!nifUrl) { alert('No active .nif URL found — open a file in the viewer first.'); return; }

  // KNOWN LIMITATION, not fixed here: this toggle swaps the ENTIRE loaded
  // scene between "closed" and "open" files. If a NIF has two independently
  // animated parts (a door AND a trunk), opening the trunk swaps to a file
  // baked with ONLY the trunk rotated — which resets the door back to
  // closed, since that file was baked from the original, not from the
  // door-open variant. Simultaneous multi-part open states would need a
  // combinatorial set of baked files (door-only, trunk-only, both-open,
  // etc.) — real, buildable, but not attempted here. Fine for "one moving
  // part per file" today; flagging so it's a known tradeoff, not a surprise.

  const layer = prompt(
    'Layer to animate (must match a LAYER_GEO label from this .nif — e.g. "segment_3". ' +
    'Files reconstructed before the indices-carrying pipeline.py can\'t be animated this way.)',
    ''
  );
  if (!layer) return;

  const axisStr = prompt('Rotation axis as "x,y,z" (default 0,1,0 = vertical hinge, like a side-opening door)', '0,1,0');
  if (axisStr == null) return;
  const axis = axisStr.split(',').map(Number);
  if (axis.length !== 3 || axis.some(Number.isNaN)) { alert('Axis must be three numbers, e.g. 0,1,0'); return; }

  const angleStr = prompt('Open angle in degrees', '60');
  if (angleStr == null) return;
  const angleDeg = Number(angleStr) || 60;

  const statusBtn = hotspotPanel.querySelector(`[data-action="animate"][data-id="${h.id}"]`);
  const originalLabel = statusBtn?.textContent;
  if (statusBtn) { statusBtn.textContent = 'Baking…'; statusBtn.disabled = true; }

  try {
    const { authorPartToggle } = await loadPartToggle();
    const { openNifUrl, layers } = await authorPartToggle(nifUrl, layer, { axis, angleDeg });

    // Preview before committing — show the baked "open" state live via the
    // same toggle mechanism the hotspot will use, instead of saving blind
    // and only finding out it looks wrong after publishing to visitors.
    if (window._fumocaApplyRendererPreview) {
      if (statusBtn) statusBtn.textContent = 'Previewing…';
      window._fumocaApplyRendererPreview(openNifUrl);
      const looksRight = confirm(
        `Showing "${layer}" rotated ${angleDeg}° around axis [${axis.join(',')}]. ` +
        `Does this look correct?\n\nOK = save this as the hotspot's toggle action.\n` +
        `Cancel = discard and try different values.`
      );
      window._fumocaRestoreRendererPreview?.();
      if (!looksRight) {
        if (statusBtn) { statusBtn.textContent = originalLabel; statusBtn.disabled = false; }
        return;
      }
    }

    h.actions = Array.isArray(h.actions) ? h.actions : [];
    // Replace any existing animate action for this same layer on this hotspot
    // — one toggle definition per layer per hotspot, last authored wins.
    h.actions = h.actions.filter(a => !(a?.action?.type === 'animate' && a.action.layer === layer));
    h.actions.push({
      id: `animate_${layer}_${Date.now()}`,
      label: `Toggle ${layer}`,
      action: { type: 'animate', layer, openNifUrl },
    });
    await saveRemote();
    renderPanel();
    alert(`Saved. This hotspot now has a "Toggle ${layer}" button that snaps it open/closed.\n` +
      `Animatable layers found in this file: ${layers.map(l => l.label).join(', ') || '(none)'}`);
  } catch (err) {
    console.error('[hotspot-pro] animatePartFlow failed:', err);
    alert(`Could not bake the open variant: ${err.message}`);
  } finally {
    if (statusBtn) { statusBtn.textContent = originalLabel; statusBtn.disabled = false; }
  }
}

function openPanel(open = true) {
  hotspotPanel.classList.toggle('open', open);
  hotspotPanel.setAttribute('aria-hidden', open ? 'false' : 'true');
}

function attachUi() {
  hotspotBtn?.addEventListener('click', () => openPanel(!hotspotPanel.classList.contains('open')));
  nestedClose?.addEventListener('click', closeNestedSplat);
  nestedOverlay?.addEventListener('click', (e) => { if (e.target === nestedOverlay) closeNestedSplat(); });
  nestedOpenNew?.addEventListener('click', () => { if (state.overlayUrl) window.open(state.overlayUrl, '_blank', 'noopener'); });
  nestedFrame?.addEventListener('load', () => nestedOverlay?.classList.add('ready'));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.placeMode) { exitPlaceMode(); return; }
      if (state.draft) { cancelHotspotEditor(); return; }
      closeNestedSplat();
    }
  });
  document.addEventListener('fullscreenchange', () => renderPanel());

  // Arrow-key navigation — a standard presenter affordance (clicker/keyboard
  // during a live demo). Guarded against firing while someone is typing in
  // any text field/textarea/contenteditable elsewhere on the page, and only
  // active while the info card is actually open (state.activeId set) so it
  // doesn't hijack arrow keys used for anything else on the surrounding page.
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return;
    if (state.placeMode || state.draft) return;
    if (state.activeId == null || !state.hotspots.length) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); nextHotspot(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); prevHotspot(); }
  });
  window.addEventListener('resize', renderHotspots);
  window.addEventListener('fumoca:viewerReady', renderHotspots);
  window.addEventListener('fumoca:recordLoaded', async () => { await detectManagePermission(); await loadHotspots(); renderPanel(); });
  // Editor: reload hotspots when a new file loads and reset point cloud cache
  window.addEventListener('fumoca:fileLoaded', async () => {
    pointCloudCache.loaded = false; pointCloudCache.url = '';
    // a different scan dropped in on top of another: the old scene's points go with it
    const prev = window._fumocaPrevSceneIdentity, cur = window._fumocaSceneIdentity;
    if (prev && cur && prev !== cur && !window._fumocaSceneFromUrl) {
      closeInfo?.();
      state.hotspots = []; window._fumocaHotspots = [];
      renderPanel(); renderHotspots();
      return;
    }
    await loadHotspots(); renderHotspots();
  });
  window.addEventListener('fumoca:permissionsReady', (e) => { state.canManage = !!e.detail?.canManage; renderPanel(); });
  window.addEventListener('fumoca:permissionsUpdated', (e) => { state.canManage = !!e.detail?.canManage; renderPanel(); });

  // Studio uses #viewport; viewer uses #stage / #stageHost. Listen on both + document for place mode.
  // Prefer the visible public viewer stage. Some viewer pages also retain a
  // hidden #viewport element for editor compatibility; choosing it first
  // silently attaches placement listeners to the wrong element.
  const stage =
    document.getElementById('stage') ||
    document.getElementById('stageHost') ||
    document.getElementById('viewport') ||
    document.body;

  // Track pointer so a drag-to-orbit does not accidentally place a hotspot
  let _placePtr = null;
  const onPlaceDown = (event) => {
    if (!state.placeMode) return;
    _placePtr = { x: event.clientX, y: event.clientY, id: event.pointerId };
  };
  const onPlaceUp = async (event) => {
    if (!state.placeMode || !state.canManage || !_placePtr) return;
    const dx = event.clientX - _placePtr.x;
    const dy = event.clientY - _placePtr.y;
    const moved = (dx * dx + dy * dy) > 36; // >6px = drag, not click
    _placePtr = null;
    if (moved) return;
    if (event.target?.closest?.('#hotspotProPanel, #hotspotInfoCard, .hotspot-marker, button, a, input, textarea, select, .panel-body, .topbar, #leftPanel, #rightPanel')) return;
    event.preventDefault();
    event.stopPropagation();
    const anchor = await captureEventHotspotAnchor(event);
    // Do not silently save a guessed camera-target anchor as if it were a surface hit.
    if (![anchor.wx, anchor.wy, anchor.wz].every(Number.isFinite)) {
      console.warn('[hotspot-pro] no valid 3D surface position was found; hotspot not saved');
      const hint = _ensurePlaceHint();
      hint.textContent = 'Could not find a 3D point here. Try clicking directly on the visible car surface.';
      return;
    }
    openHotspotEditor({
      ...anchor,
      title: `Hotspot ${state.hotspots.length + 1}`,
      type: 'info',
    }, { isNew: true });
  };
  const onPlaceMove = (event) => {
    if (!state.placeMode) return;
    const cursor = _ensurePlaceCursor();
    cursor.style.display = 'block';
    cursor.style.left = event.clientX + 'px';
    cursor.style.top = event.clientY + 'px';
  };
  // Use one capture-phase document handler. Registering the same down/up
  // callbacks on document, stage and canvas races async placement and can
  // consume the pointer state before the actual handler processes the click.
  document.addEventListener('pointerdown', (event) => {
    if (!state.placeMode || !event.target?.closest?.('#stage, #stageHost, #viewport')) return;
    onPlaceDown(event);
  }, true);
  document.addEventListener('pointerup', (event) => {
    if (!state.placeMode || !event.target?.closest?.('#stage, #stageHost, #viewport')) return;
    onPlaceUp(event);
  }, true);
  document.addEventListener('pointercancel', () => { _placePtr = null; }, true);
  document.addEventListener('pointermove', onPlaceMove, true);

  // Shift + double-click still places (power-user shortcut)
  stage?.addEventListener('dblclick', async (event) => {
    if (!state.canManage || !event.shiftKey) return;
    event.preventDefault();
    const anchor = await captureEventHotspotAnchor(event);
    openHotspotEditor({
      ...anchor,
      title: `Hotspot ${state.hotspots.length + 1}`,
      type: 'info',
    }, { isNew: true });
  });

  const loop = () => { renderHotspots(); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
}

async function init() {
  // In editor context, always allow management (user is editing their own splat)
  const isEditor = !!document.getElementById('brushRing');
  if (isEditor) {
    state.canManage = true;
    state.markersVisible = false;
  }
  else await detectManagePermission();
  await loadHotspots();
  attachUi();

  // Auto-present via ?present=1 — useful for kiosk displays or a link meant
  // to auto-play a demo. Starts the tour immediately (safe — a JS timer
  // needs no user gesture). Deliberately does NOT auto-call
  // requestFullscreen() here: browsers block the Fullscreen API outside a
  // direct user gesture (click/tap), so an automatic call would just fail
  // silently and look broken. One clearly-labeled tap satisfies that
  // requirement honestly instead of pretending auto-fullscreen works.
  if (new URLSearchParams(location.search).get('present') && state.hotspots.length) {
    startTour();
    _showFullscreenPrompt();
  }
}

function _showFullscreenPrompt() {
  if (document.fullscreenElement) return;
  const btn = document.createElement('button');
  btn.textContent = '⛶ Tap for fullscreen';
  btn.setAttribute('aria-label', 'Enter fullscreen presentation mode');
  btn.style.cssText = 'position:fixed;bottom:16px;left:16px;z-index:9999;padding:10px 16px;' +
    'border-radius:10px;background:rgba(0,0,0,.75);color:#fff;border:1px solid rgba(255,255,255,.25);' +
    'font:600 13px/1 -apple-system,sans-serif;cursor:pointer;';
  btn.addEventListener('click', () => {
    document.documentElement.requestFullscreen?.().catch(err =>
      console.warn('[hotspot-pro] Fullscreen request failed:', err.message));
    btn.remove();
  });
  document.body.appendChild(btn);
}

// Public API first — so Studio buttons work even if init() is still loading
window._fumocaTour = { start: startTour, stop: stopTour, next: nextHotspot };
window._fumocaHotspots = state.hotspots.slice();
window._fumocaOpenNestedSplat = openNestedSplat;
window.FumocaHotspotPro = {
  openPanel,
  openNestedSplat,
  getHotspots:() => state.hotspots.slice(),
  /** Fire a hotspot as if it were pressed (balls hitting a button, scripted play). */
  activate(id) { const h = state.hotspots.find(x => x.id === id); if (!h) return false; activateHotspot(h); return true; },
  /** Add or replace hotspots made by Studio tools (product kits), then save. */
  addHotspots(list) {
    for (const h of Array.isArray(list) ? list : []) {
      const n = normalizeHotspot(h, state.hotspots.length);
      const i = state.hotspots.findIndex((x) => x.id === n.id);
      if (i >= 0) state.hotspots[i] = n; else state.hotspots.push(n);
    }
    if (state.hotspots.length) state.markersVisible = true;
    window._fumocaHotspots = state.hotspots.slice();
    renderHotspots(); renderPanel(); saveRemote();
    return state.hotspots.length;
  },
  removeHotspots(ids) {
    const drop = new Set(ids || []);
    const before = state.hotspots.length;
    state.hotspots = state.hotspots.filter((h) => !drop.has(h.id));
    if (state.hotspots.length !== before) { window._fumocaHotspots = state.hotspots.slice(); renderHotspots(); renderPanel(); saveRemote(); }
    return before - state.hotspots.length;
  },
  areMarkersVisible:() => state.markersVisible,
  setMarkersVisible(value) {
    state.markersVisible = !!value;
    renderHotspots();
    renderPanel();
    window.dispatchEvent(new CustomEvent('fumoca:hotspotMarkerVisibilityChanged', {
      detail:{ visible:state.markersVisible },
    }));
    return state.markersVisible;
  },
};
// Expose cache so editor can invalidate it after edits
window._fumocaHotspotPointCloudCache = pointCloudCache;
window._fumocaActivateHotspot = function (h) {
  if (!h) return;
  const normalized = normalizeHotspot(h);
  if (!state.hotspots.some((x) => x.id === normalized.id)) {
    state.hotspots.push(normalized);
  }
  activateHotspot(normalized);
};
window._fumocaReloadHotspots = function (list) {
  return loadHotspots(list);
};
window._fumocaFlyToHotspot = flyToHotspot;
window._fumocaOpenHotspotInfo = openInfo;
window._fumocaEnterPlaceMode = enterPlaceMode;
window._fumocaExitPlaceMode = exitPlaceMode;
window._fumocaOpenHotspotEditor = openHotspotEditor;
window._fumocaCaptureHotspotAtView = function () {
  const seed = getCurrentViewerAnchor();
  openHotspotEditor({ ...seed, title: `Hotspot ${state.hotspots.length + 1}` }, { isNew: true });
};
window._fumocaOpenHotspotsPanel = function () { openPanel(true); };
window._fumocaHotspotProVersion = 'living-hotspots-v2';

// Boot (never block API exposure)
Promise.resolve()
  .then(() => init())
  .catch((err) => console.error('[hotspot-pro] init failed', err));

