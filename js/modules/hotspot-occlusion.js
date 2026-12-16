/**
 * Which hotspot points are hidden behind the scan right now.
 *
 * A light voxel copy of the scan's surfaces (built off the main thread from
 * the splats themselves) is ray-traced from the camera to each point: if a
 * surface comes first, the point is behind the object and is faded out —
 * no more seeing the door handle through the car.
 */
import { splatSource, buildShellAsync } from './collision-play.js';
import { readRest } from './splat-rig-driver.js';

const state = { shell: null, mesh: null, building: false, key: '', cache: new Map(), camSig: '', enabled: true };

function sceneMesh() {
  const sg = window.FumocaSparkGaussian;
  return window._fumocaPublishedSparkMesh || (sg?.isEnabled?.() ? sg.getMesh?.() : null) || null;
}

async function build() {
  if (state.building) return;
  const mesh = sceneMesh();
  const src = splatSource(mesh, readRest);
  if (!src || src.count < 50) return;
  const key = `${src.count}:${src.positions[0]}:${src.positions[src.count * 3 - 1]}`;
  if (key === state.key && state.shell) return;
  state.building = true;
  try {
    const shell = await buildShellAsync(src, { mode: 'surface', detail: 0.8, solidness: 0.45, maxCells: 3_000_000 });
    state.shell = shell; state.mesh = mesh; state.key = key; state.cache.clear(); state.camSig = '';
  } catch (e) { console.warn('[hotspot-occlusion]', e.message || e); }
  finally { state.building = false; }
}

/** True when the hotspot's point is hidden behind the scan from this camera. */
export function isOccluded(h, camera, THREE) {
  if (!state.enabled || !state.shell || !camera || !THREE) return false;
  if (![h.wx, h.wy, h.wz].every(v => v !== null && v !== '' && Number.isFinite(+v))) return false;
  const e = camera.matrixWorld.elements, sig = e.map(v => v.toFixed(4)).join(',');
  if (sig !== state.camSig) { state.cache.clear(); state.camSig = sig; }
  if (state.cache.has(h.id)) return state.cache.get(h.id);
  const mesh = state.mesh || sceneMesh();
  let inv = null;
  if (mesh) { mesh.updateMatrixWorld(true); inv = mesh.matrixWorld.clone().invert(); }
  const toL = (v) => { const p = new THREE.Vector3(v[0], v[1], v[2]); if (inv) p.applyMatrix4(inv); return [p.x, p.y, p.z]; };
  const cam = new THREE.Vector3(); camera.getWorldPosition(cam);
  const o = toL([cam.x, cam.y, cam.z]), t = toL([+h.wx, +h.wy, +h.wz]);
  const d = [t[0] - o[0], t[1] - o[1], t[2] - o[2]], L = Math.hypot(...d);
  let hidden = false;
  if (L > 1e-6) {
    const sh = state.shell;
    // the point sits on a surface: anything more than a few voxels in front of it hides it
    const tol = sh.cell * 3.5;
    const hit = sh.raycast(o, d, Math.max(0, L - tol));
    hidden = !!hit && hit.t < L - tol;
  }
  state.cache.set(h.id, hidden);
  return hidden;
}

export function setOcclusion(on) { state.enabled = !!on; state.cache.clear(); }
export function rebuildOcclusion() { state.key = ''; return build(); }

// build when a scene is ready, rebuild after edits change it
let timer = 0;
const soon = (ms = 1200) => { clearTimeout(timer); timer = setTimeout(build, ms); };
window.addEventListener('fumoca:fileLoaded', () => { state.shell = null; state.key = ''; soon(1500); });
window.addEventListener('fumoca:viewerReady', () => soon(800));
window.addEventListener('fumoca:collisionBuilt', () => soon(200));
for (const ev of ['fumoca:splatsEdited', 'fumoca:splatsAdded', 'fumoca:splatAdded']) window.addEventListener(ev, () => soon(1500));
// published page: the scene may already be up when this loads
const poll = setInterval(() => { if (sceneMesh() || window.S?.alive?.length) { clearInterval(poll); soon(400); } }, 1000);
setTimeout(() => clearInterval(poll), 120000);

window.FumocaHotspotOcclusion = { isOccluded, setOcclusion, rebuild: rebuildOcclusion, get ready() { return !!state.shell; }, get shell() { return state.shell; }, get mesh() { return state.mesh; } };
// tell whoever waits (the published page's camera) that the scan's surfaces are known
const _readyPoll = setInterval(() => { if (state.shell) { clearInterval(_readyPoll); window.dispatchEvent(new CustomEvent('fumoca:surfacesReady')); } }, 500);
setTimeout(() => clearInterval(_readyPoll), 180000);
