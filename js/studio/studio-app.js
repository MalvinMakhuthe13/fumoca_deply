/**
 * FUMOCA Studio application.
 * Extracted from edit.html so the editor can be cached, linted, and split.
 * Behaviour matches the former inline module.
 */
import * as THREE from 'three';
import { selectVisibleScreenPoints } from '../modules/screen-space-selection.js?v=20261218-front2';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { decodeNif, encodeNif, geometryToSplatRows, downloadNif } from '../modules/nif-format.js';
import { parseSplat as parseSplatRows } from './parse-splat.js';
import { parsePly, isGaussianPlyHeader } from './parse-ply.js';
import { decodeStudioBuffer, decodeWithSpark } from './decode.js';
import { applyUprightIfNeeded } from './orientation.js';
import { unsupportedFormatMessage, emptySceneMessage, STUDIO_IMPORT_ACCEPT } from './formats.js';
import { encodeSplatRows, encodeGaussianPlyBytes, splatColorAt, rotationAt, fileScaleAt, SPLAT_QUALITY_NOTE } from './export-encode.js';
import { S } from './state.js';
import { $, fmt, clamp, hexToRgb, setStatus, setProgress, showToast } from './dom.js';
import { createDocumentModel, allocateGaussianIds, compactDocumentModel, syncDocumentComponentsFromMesh, UnifiedEditHistory } from '../modules/document-model.js';
import { planSmoothSoften, applySmoothSoften } from '../modules/smooth-soften.js?v=20261203-devices02';
import { planDespike, applyDespike } from '../modules/despike.js?v=20261203-clean01';
import { planFlatten, planFlattenPasses, applyFlatten } from '../modules/flatten-surface.js?v=20261203-precise02';
import { normalizeMeshComponents } from '../modules/mesh-component-contract.js';
import { assignGaussianMemberships } from '../modules/gaussian-component-membership.js';

// Cloud storage is only needed for save/upload actions. Keep it out of the
// editor's startup dependency graph so a temporary storage CDN failure cannot
// prevent local file opening and editing controls from initializing.
let _r2ClientPromise = null;
async function getR2Client() {
  if (!_r2ClientPromise) {
    _r2ClientPromise = import('../r2Client.js').then(mod => mod.default || mod);
  }
  return _r2ClientPromise;
}

// ─── EXPOSE THREE GLOBALS (required by gaussian-renderer.js + modules) ───────
window.THREE = THREE;

// ─── BOOTSTRAP SUPABASE EARLY so publish-to-fumoca.js can find it ────────────
import('../supabaseClient.js').then(mod => {
  window._fumocaSupabase = mod.supabase;
}).catch(() => { /* config not set — publish will show helpful error */ });

// ─── THREE SETUP ────────────────────────────────────────────────────────────
const scene = new THREE.Scene();
window._fumocaScene = scene; // Shared scene for 4D camera-keyframe gizmos
const camera = new THREE.PerspectiveCamera(60, 1, 0.001, 2000);
camera.position.set(0, 2.5, 4.5);
camera.lookAt(0, 0, 0);
const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
renderer.domElement.id = 'fumocaWebGLCanvas';
renderer.domElement.classList.add('fumoca-webgl-canvas');
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x000000, 0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

// Attach renderer canvas directly to #viewport so it fills the editing area
// and OrbitControls receives pointer/wheel events correctly.
const viewport = document.getElementById('viewport');
Object.assign(renderer.domElement.style, {
  position: 'absolute', inset: '0', zIndex: '2',
  width: '100%', height: '100%'
});
viewport.appendChild(renderer.domElement);

// OrbitControls must be attached to the viewport container (not just the canvas)
// so that wheel/scroll events are captured over the whole viewport area.
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true; controls.dampingFactor = 0.07;
controls.enableZoom = true;
controls.zoomSpeed = 1.45;
controls.minPolarAngle = 0.01;
controls.maxPolarAngle = Math.PI - 0.01;
const transformControls = new TransformControls(camera, renderer.domElement);
// Three r160: TransformControls IS the helper (getHelper only exists in newer Three)
const transformGizmo = typeof transformControls.getHelper === 'function'
  ? transformControls.getHelper()
  : transformControls;
scene.add(transformGizmo);
transformControls.enabled = false;
transformControls.setSpace('world');
transformControls.setSize(0.85);
const transformTarget = new THREE.Object3D();
scene.add(transformTarget);
let _shViewColorTimer = null;
controls.addEventListener('change', () => {
  if (!window.FumocaGaussianRenderer?.isEnabled()) return;
  clearTimeout(_shViewColorTimer);
  _shViewColorTimer = setTimeout(() => {
    const gr = window.FumocaGaussianRenderer;
    if (S?.shCoefficients) gr?.updateViewColors(S, camera);
    _requestGaussianDepthSort();
  }, 180);
});

// ─── EXPOSE CAMERA/CONTROLS/RENDERER GLOBALS (must be after declarations) ───
// These were previously assigned before camera/controls/renderer were declared,
// causing all dependent modules to receive undefined. Fixed in v76.
window._fumocaOrbitControls  = controls;
window._fumocaCamera         = camera;
window._fumocaScene          = scene;
window._fumocaGlRenderer     = renderer;  // real THREE.WebGLRenderer (status video capture)
window.renderer = renderer;
window.camera = camera;
window.scene = scene;
window.controls = controls;
// Explicit editor-owned camera references: the viewer bridge may remount a
// separate viewer camera, but the Studio Camera Director must always control
// this editor viewport camera and its OrbitControls instance.
window._fumocaStudioCamera = camera;
window._fumocaStudioControls = controls;
window._fumocaStudioRenderer = renderer;
// Expose for auto-fix.js and other modules
window._fumocaViewerCamera = camera;
window._fumocaViewerControls = controls;
if (window.FumocaStudioInit) window.FumocaStudioInit.init();
// rebuildGeometry stub — replaced by real function once main script runs
window.rebuildGeometry = () => window.dispatchEvent(new CustomEvent('fumoca:rebuildGeometry'));
// Stub renderer so auto-fix can get positions and camera distance info
window._fumocaRenderer = {
  getPositions: () => window.S?.positions || null,
  camera, controls
};
scene.add(new THREE.AmbientLight(0xffffff, 1.3));
const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
dirLight.position.set(3, 5, 4); scene.add(dirLight);
// Blender-style world orientation reference, placed at the scene's lower Y bound after load.
const orientationGrid = new THREE.GridHelper(20, 24, 0x6d7a82, 0x354047);
window._fumocaOrientationGrid = orientationGrid;
const gridMats = Array.isArray(orientationGrid.material)
  ? orientationGrid.material
  : [orientationGrid.material];
gridMats.forEach((m) => {
  m.transparent = true;
  m.opacity = 0.16;
  m.depthWrite = false;
  m.depthTest = true;
});
// Draw the ground before translucent splats so it cannot sit on top of the subject.
orientationGrid.renderOrder = -10;
scene.add(orientationGrid);
scene.add(new THREE.AxesHelper(1.5));

// ─── STATE ──────────────────────────────────────────────────────────────────
// Expose globally so modules and guard checks can reference it
window.S = S;
document.getElementById('manualGaussianLabBtn')?.addEventListener('click',()=>{
  if(!(S.nifSourceBytes||S.gaussianSourceBytes)){setStatus('Load a NIF first to open the manual Gaussian Lab.','warn');return;}
  const lab=window.open('/engine-next/editor/manual-gaussian-deformation-lab.html?studio=1','_blank');
  if(!lab){setStatus('Allow pop-ups to open the Manual Gaussian Lab.','warn');return;}
  const payload=(S.nifSourceBytes||S.gaussianSourceBytes).slice(0),name=S.fileName||'studio-source.nif';
  const onReady=event=>{if(event.origin!==location.origin||event.source!==lab||event.data?.type!=='FUMOCA_MANUAL_GAUSSIAN_READY')return;window.removeEventListener('message',onReady);lab.postMessage({type:'FUMOCA_MANUAL_GAUSSIAN_SOURCE',name,buffer:payload},location.origin);};
  window.addEventListener('message',onReady);
});

let _pendingUnifiedHistory = null;
const _cloneHistoryPivot = value => value ? [value.x, value.y, value.z] : null;
const studioEditHistory = new UnifiedEditHistory({
  limit: 80,
  maxBytes: 256 * 1024 * 1024,
  capture: () => ({
    positions: S.positions,
    colors: S.colors,
    opacity: S.opacity,
    scale: S.scale,
    scaleXYZ: S.scaleXYZ,
    rotation: S.rotation,
    alive: S.alive,
    selected: S.selected,
    paintColors: S.paintColors,
    shCoefficients: S.shCoefficients,
    attrEdited: S.attrEdited || null,
    documentModel: S.documentModel || null,
    nifMesh: S.nifMesh || null,
    nifMeshComponents: S.nifMeshComponents || [],
    activeMeshComponentId: S.activeMeshComponentId || null,
    nifMeta: S.nifMeta || null,
    layerHidden: S.layerHidden || null,
    layers: S.layers || [],
    activeLayerId: S.activeLayerId || null,
    // plain numbers in the journal (a THREE.Vector3 there made every edit after a measurement fail to save)
    measurements: (S.measurements || []).map(m => ({ a: _plainEndpoint(m.a), b: _plainEndpoint(m.b) })),
    pivot: _cloneHistoryPivot(S.pivot),
  }),
  restore: snapshot => {
    const lenBefore = S.alive?.length || 0;
    for (const key of ['positions','colors','opacity','scale','scaleXYZ','rotation','alive','selected','paintColors','shCoefficients']) {
      S[key] = snapshot[key] == null ? null : snapshot[key];
    }
    S.documentModel = snapshot.documentModel;
    S.nifMesh = snapshot.nifMesh || null;
    S.nifMeshComponents = snapshot.nifMeshComponents || [];
    S.activeMeshComponentId = snapshot.activeMeshComponentId;
    S.nifMeta = snapshot.nifMeta;
    S.layerHidden = snapshot.layerHidden;
    S.layers = snapshot.layers || [];
    S._lockFreeze = null; _refreshLayerLocks();
    try { renderLayers(); } catch (_) {}
    S.activeLayerId = snapshot.activeLayerId || null;
    S.measurements = (snapshot.measurements || []).map(m => ({ a: _liveEndpoint(m.a), b: _liveEndpoint(m.b) }));
    S.pivot = snapshot.pivot ? new THREE.Vector3(...snapshot.pivot) : null;
    // opacity / size edits (Solidify): restore which splats are edited, and
    // let Spark put back the scan's own values on the ones that no longer are
    if (S.attrEdited || snapshot.attrEdited) {
      const before = S.attrEdited, after = snapshot.attrEdited ? Uint8Array.from(snapshot.attrEdited) : new Uint8Array(S.alive?.length || 0);
      const touched = new Uint8Array(after.length);
      if (before) for (let i = 0; i < touched.length; i++) touched[i] = before[i] || before.touched?.[i] || 0;
      after.touched = touched;
      S.attrEdited = after;
      S.attrVersion = (S.attrVersion || 0) + 1;
    }
    rebuildGeometry();
    _refreshSceneReference(true);
    window.refreshStudioMeshDerivedState?.();
    syncTransformGizmo();
    renderMeasurementList();
    renderMeasurementOverlay();
    updateHistoryBtns();
    // undoing (or redoing) an edit that added splats (Fast Fill, Clone Stamp, joined scans):
    // Photoreal only moves splats in place, so it reloads from the arrays
    if ((S.alive?.length || 0) !== lenBefore && window.FumocaSparkGaussian?.isEnabled?.()) {
      Promise.resolve(window.FumocaStudioHooks?.commit?.()).catch(e => console.warn('[Studio history] photoreal reload', e));
    }
  },
  onChange: updateHistoryBtns,
});
function flushPendingUnifiedHistory() {
  if (!_pendingUnifiedHistory) return false;
  const pending = _pendingUnifiedHistory;
  try {
    // The live mesh collection is the writer during mesh editing. Reconcile it
    // into the canonical identity graph before the journal captures its after-state.
    if (Array.isArray(S.nifMeshComponents) && S.documentModel) {
      S.documentModel = syncDocumentComponentsFromMesh(
        S.documentModel, S.nifMeshComponents, S.activeMeshComponentId
      );
    }
    const committed = studioEditHistory.commit(pending.label, { coalesceKey: pending.coalesceKey || null });
    _pendingUnifiedHistory = null;
    const historyError = studioEditHistory.state().error;
    if (!committed && historyError) {
      console.warn('[Studio history] Edit applied without an undo entry:', historyError);
      setStatus(historyError, 'error');
      showToast('Undo history limit reached', historyError);
    }
    updateHistoryBtns();
    return committed;
  } catch (error) {
    // A failed canonical-model validation must not leave a half-applied mesh edit
    // in Studio. Roll back to the journal's detached pre-gesture baseline.
    console.error('[Studio history] Could not commit pending edit:', error);
    try {
      studioEditHistory.cancelPending();
      _pendingUnifiedHistory = null;
      setStatus('Edit rejected and rolled back: ' + (error.message || String(error)), 'error');
    } catch (rollbackError) {
      console.error('[Studio history] Rollback after commit validation failed:', rollbackError);
      setStatus('Could not safely roll back this edit. Scene preserved; reload before continuing.', 'error');
    }
    updateHistoryBtns();
    return false;
  }
}
function settlePendingStudioHistory(action = 'save') {
  if (!_pendingUnifiedHistory) return true;
  flushPendingUnifiedHistory();
  if (_pendingUnifiedHistory) {
    const message = 'The current edit could not be committed safely; ' + action + ' was stopped to protect the document.';
    setStatus(message, 'error');
    showToast('Save/export stopped', message, 'warn');
    return false;
  }
  return true;
}
let _sourceToRender = null;
let _gizmoGesture = false;
let _previousGizmoTransform = null;
let _compareBaselineUrl = null;
let _compareCaptureTimer = null;
let _viewportBoundsHelper = null;
let _viewportBoundsVisible = false;

function _captureCompareBaseline() {
  const image = $('compareBeforeImage');
  if (!image || !S.positions) return;
  image.style.display = 'none';
  $('compareBtn').disabled = true;
  $('viewSplit').disabled = true;
  requestAnimationFrame(() => {
    renderer.render(scene, camera);
    $('cmpDivider').style.left = '50%';
    image.style.clipPath = 'inset(0 50% 0 0)';
    try {
      renderer.domElement.toBlob(blob => {
        if (!blob) return;
        if (_compareBaselineUrl) URL.revokeObjectURL(_compareBaselineUrl);
        _compareBaselineUrl = URL.createObjectURL(blob);
        image.src = _compareBaselineUrl;
        $('compareBtn').disabled = false;
        $('viewSplit').disabled = false;
      }, 'image/png');
    } catch (error) { console.warn('[Compare] Could not capture source view:', error); }
  });
}

function _updateViewportBounds() {
  if (!_viewportBoundsVisible || !S.positions || !S.alive) return;
  let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) {
    const x=S.positions[i*3],y=S.positions[i*3+1],z=S.positions[i*3+2];
    if(x<minX)minX=x;if(x>maxX)maxX=x;
    if(y<minY)minY=y;if(y>maxY)maxY=y;
    if(z<minZ)minZ=z;if(z>maxZ)maxZ=z;
  }
  if (!Number.isFinite(minX)) return;
  const box = new THREE.Box3(new THREE.Vector3(minX,minY,minZ),new THREE.Vector3(maxX,maxY,maxZ));
  if (!_viewportBoundsHelper) {
    _viewportBoundsHelper = new THREE.Box3Helper(box, 0xc8ff00);
    _viewportBoundsHelper.material.transparent = true;
    _viewportBoundsHelper.material.opacity = 0.8;
    _viewportBoundsHelper.renderOrder = 4;
    scene.add(_viewportBoundsHelper);
  } else _viewportBoundsHelper.box.copy(box);
  _viewportBoundsHelper.visible = true;
  _viewportBoundsHelper.updateMatrixWorld(true);
}

function selectedPointCount() {
  let n=0;
  if (S.selected) for(let i=0;i<S.selected.length;i++) if(S.alive?.[i] && S.selected[i]) n++;
  window.dispatchEvent(new CustomEvent('fumoca:selectionChanged', { detail: { count: n } }));
  return n;
}
function _updateGroundGrid(recenter = false) {
  if (!S.positions || !S.alive) return;
  const pointCount=S.alive.length,stride=Math.max(1,Math.floor(pointCount/12000)),xs=[],ys=[],zs=[];
  for(let i=0;i<pointCount;i+=stride){
    if(!S.alive[i])continue;
    const x=S.positions[i*3],y=S.positions[i*3+1],z=S.positions[i*3+2];
    if(Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(z)){xs.push(x);ys.push(y);zs.push(z);}
  }
  if(!xs.length)return;
  const q=(a,p)=>{a.sort((x,y)=>x-y);return a[Math.min(a.length-1,Math.floor((a.length-1)*p))];};
  const x0=q(xs,.002),x1=q(xs,.998),y0=q(ys,.002),y1=q(ys,.998),z0=q(zs,.002),z1=q(zs,.998);
  const center=new THREE.Vector3((x0+x1)/2,(y0+y1)/2,(z0+z1)/2);
  // Keep the floor below the Gaussian tails and wheel/body silhouette.
  const groundMargin = Math.max((y1-y0)*0.08, 1e-4);
  // After “Sit flat” the base is exactly y = 0: keep the grid there.
  orientationGrid.position.set(S._sitFlat ? 0 : center.x, S._sitFlat ? 0 : y0-groundMargin, S._sitFlat ? 0 : center.z);
  orientationGrid.scale.setScalar(Math.max(.1,Math.max(x1-x0,z1-z0)*.15));
  const axes=scene.children.find(obj=>obj.isAxesHelper);
  if(axes){axes.position.copy(center);axes.scale.setScalar(Math.max(.1,Math.max(x1-x0,y1-y0,z1-z0)*.1));}
  if(recenter)S.pivot=center;
}
function _refreshSceneReference(recenter = false) {
  const oldTarget=controls.target.clone();
  _updateGroundGrid(recenter);
  if(recenter&&S.pivot){
    const delta=S.pivot.clone().sub(oldTarget);
    controls.target.copy(S.pivot);camera.position.add(delta);camera.lookAt(controls.target);controls.update();
  }
}
function _syncViewportHud() {
  const ready = !!(S.positions && S.alive?.length);
  const selected = selectedPointCount();
  const posterState = window.FumocaPoster?.getState?.();
  const posterActive = !!posterState?.enabled;
  const posterSubjects = posterState?.composition?.subjects || [];
  const posterSubject = posterSubjects.find(item => item.id === posterState?.selectedSubjectId) ||
    posterSubjects.find(item => item.id === 'subject_main');
  const count = $('hudSelectionCount');
  if (count) count.textContent = posterActive
    ? (posterSubject?.label || '3D subject') + ' · Poster'
    : ready ? (S.transformScope === 'scene' ? 'Whole scene' : (selected ? `${fmt(selected)} selected` : 'No selection')) : 'No scene';
  document.querySelectorAll('[data-transform-scope]').forEach(button => {
    button.disabled = !ready || posterActive;
    button.classList.toggle('active', button.dataset.transformScope === S.transformScope);
  });
  document.querySelectorAll('[data-hud-mode]').forEach(button => {
    const posterUnsupported = posterActive && ['rotate','scale-tool','measure'].includes(button.dataset.hudMode);
    button.disabled = !ready || posterUnsupported;
    button.classList.toggle('active', button.dataset.hudMode === S.mode);
    if (posterActive && button.dataset.hudMode === 'move') button.title = 'Move the poster 3D subject';
    else if (button.dataset.hudMode === 'move') button.title = 'Move selected points (V)';
  });
  document.querySelectorAll('[data-hud-view]').forEach(button => { button.disabled = !ready; });
  const hint = $('viewportHudHint');
  if (hint) {
    if (!ready) hint.textContent = 'Open a splat to enable viewport tools.';
    else if (posterActive && S.mode === 'move') hint.textContent = 'Drag anywhere on the poster to move the 3D subject. Use the ↗ and ↻ handles to resize and rotate.';
    else if (posterActive && S.mode === 'pan') hint.textContent = 'Drag to pan the camera. The poster subject stays in place.';
    else if (posterActive && S.mode === 'orbit') hint.textContent = 'Drag to orbit the 3D subject. The poster composition stays in place.';
    else if (posterActive && S.mode === 'zoom-tool') hint.textContent = 'Drag up or down to zoom the 3D camera.';
    else if (S.mode === 'measure') hint.textContent = 'Click two points on the model to measure.';
    else if (['move', 'rotate', 'scale-tool'].includes(S.mode)) {
      hint.textContent = S.transformScope === 'scene'
        ? 'Transforming the whole splat. Every live point will change.'
        : selected
          ? `Transforming ${fmt(selected)} selected points. Only this selection will change.`
          : 'Nothing selected. Select points or switch scope to Whole scene.';
    } else if (S.mode === 'pan') hint.textContent = 'Drag the viewport to pan the camera. Scroll or use Zoom to change distance.';
    else if (S.mode === 'zoom-tool') hint.textContent = 'Drag up or down to zoom the camera.';
    else hint.textContent = 'Drag to orbit. Use Front, Side or Top for a fixed camera view.';
  }
}
function syncTransformGizmo() {
  const count = S.alive?.length || 0;
  const selectedCount = selectedPointCount();
  const canTransform = S.transformScope === 'scene' ? count > 0 : selectedCount > 0;
  if (!count || !S.positions || !canTransform || !['move','scale-tool','rotate'].includes(S.mode)) {
    transformControls.detach();
    transformControls.enabled = false;
    transformGizmo.visible = false;
    _syncViewportHud();
    return;
  }
  let x=0,y=0,z=0,n=0;
  const useSelection = S.transformScope === 'selection';
  for (let i = 0; i < count; i++) {
    if (!S.alive[i] || (useSelection && !S.selected[i]) || S.layerLocked?.[i]) continue;
    x += S.positions[i * 3];
    y += S.positions[i * 3 + 1];
    z += S.positions[i * 3 + 2];
    n++;
  }
  if (!n) {
    transformControls.detach();
    transformControls.enabled = false;
    transformGizmo.visible = false;
    _syncViewportHud();
    return;
  }
  transformTarget.position.set(x / n, y / n, z / n);
  transformTarget.rotation.set(0, 0, 0);
  transformTarget.scale.set(1, 1, 1);
  transformControls.attach(transformTarget);
  const mode = S.mode === 'move' ? 'translate' : S.mode === 'rotate' ? 'rotate' : 'scale';
  transformControls.setMode(mode);
  // Move uses screen-space free-drag (reliable bake). Gizmo is a pivot marker only.
  // Rotate/scale still use TransformControls handles.
  transformControls.enabled = (S.mode === 'rotate' || S.mode === 'scale-tool');
  transformGizmo.visible = true;
  _syncViewportHud();
}
function refreshTransformSourceMap() {
  const indices = S.points?.geometry?.getAttribute('sourceIndex');
  if (!indices || !S.alive) { _sourceToRender=null; return; }
  const map = new Int32Array(S.alive.length); map.fill(-1);
  for(let out=0;out<indices.count;out++) map[indices.array[out]]=out;
  _sourceToRender=map;
}
function captureGizmoTransform() {
  _previousGizmoTransform = {
    position: transformTarget.position.clone(),
    quaternion: transformTarget.quaternion.clone(),
    scale: transformTarget.scale.clone(),
  };
}

/** Snapshot selection at gesture start — absolute bake prevents snap-back. */
let _gizmoGestureSnap = null; // { indices:number[], positions:Float32Array, centroid:THREE.Vector3, startPos, startQuat, startScale }

function _gizmoCollectIndices() {
  const indices = [];
  if (!S.alive || !S.positions) return indices;
  const useSelection = S.transformScope === 'selection';
  if (useSelection && !selectedPointCount()) return indices;
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i]) continue;
    if (useSelection && !(S.selected && S.selected[i])) continue;
    if (S.layerLocked?.[i]) continue;   // locked layers don't move with the scene
    indices.push(i);
  }
  return indices;
}

function beginGizmoGesture() {
  _noteMoveStart();
  const indices = _gizmoCollectIndices();
  if (!indices.length || !S.positions) {
    _gizmoGestureSnap = null;
    return;
  }
  const positions = new Float32Array(indices.length * 3);
  let cx = 0, cy = 0, cz = 0;
  for (let k = 0; k < indices.length; k++) {
    const i = indices[k];
    const x = S.positions[i * 3], y = S.positions[i * 3 + 1], z = S.positions[i * 3 + 2];
    positions[k * 3] = x; positions[k * 3 + 1] = y; positions[k * 3 + 2] = z;
    cx += x; cy += y; cz += z;
  }
  const n = indices.length;
  _gizmoGestureSnap = {
    indices,
    positions,
    scales: S.scale ? Float32Array.from(indices.map((i) => S.scale[i])) : null,
    scaleXYZ: S.scaleXYZ ? Float32Array.from(indices.flatMap((i) => [S.scaleXYZ[i*3], S.scaleXYZ[i*3+1], S.scaleXYZ[i*3+2]])) : null,
    rotations: S.rotation ? Float32Array.from(indices.flatMap((i) => [S.rotation[i*4], S.rotation[i*4+1], S.rotation[i*4+2], S.rotation[i*4+3]])) : null,
    centroid: new THREE.Vector3(cx / n, cy / n, cz / n),
    // every live splat moves together: the photoreal scan can follow the drag as one piece
    whole: n === S.alive.reduce((c, a) => c + (a ? 1 : 0), 0),
    startPos: transformTarget.position.clone(),
    startQuat: transformTarget.quaternion.clone(),
    startScale: transformTarget.scale.clone(),
  };
  captureGizmoTransform();
}

function applyGizmoDelta() {
  const snap = _gizmoGestureSnap;
  if (!snap || !S.positions || !S.alive) return;

  const tool = S.mode;
  const allowScale = tool === 'scale-tool';
  const allowRotate = tool === 'rotate' || tool === 'scale-tool';
  const allowMove = tool === 'move' || tool === 'rotate' || tool === 'scale-tool';

  // Absolute delta from gesture start (not frame-to-frame) — cannot drift or snap back.
  const startC = snap.centroid;
  const curPos = transformTarget.position;
  const curQuat = transformTarget.quaternion;
  const curScale = transformTarget.scale;

  const qDelta = curQuat.clone().multiply(snap.startQuat.clone().invert());
  let rx = 1, ry = 1, rz = 1;
  if (allowScale) {
    rx = curScale.x / Math.max(1e-6, snap.startScale.x);
    ry = curScale.y / Math.max(1e-6, snap.startScale.y);
    rz = curScale.z / Math.max(1e-6, snap.startScale.z);
    if (Math.abs(rx - ry) < 1e-5 && Math.abs(ry - rz) < 1e-5) { ry = rx; rz = rx; }
  }
  const uniformScale = Math.cbrt(Math.abs(rx * ry * rz));

  const move = allowMove
    ? new THREE.Vector3(curPos.x - snap.startPos.x, curPos.y - snap.startPos.y, curPos.z - snap.startPos.z)
    : new THREE.Vector3(0, 0, 0);

  const rotate = (x, y, z, q, out) => {
    const ax = 2 * (q.y * z - q.z * y), ay = 2 * (q.z * x - q.x * z), az = 2 * (q.x * y - q.y * x);
    out[0] = x + q.w * ax + (q.y * az - q.z * ay);
    out[1] = y + q.w * ay + (q.z * ax - q.x * az);
    out[2] = z + q.w * az + (q.x * ay - q.y * ax);
  };
  const v = new Float64Array(3);
  const posAttr = S.points?.geometry?.getAttribute('position');
  const scaleAttr = S.points?.geometry?.getAttribute('aScaleXYZ');
  const rotationAttr = S.points?.geometry?.getAttribute('aRotation');
  const sizeAttr = S.points?.geometry?.getAttribute('size');

  for (let k = 0; k < snap.indices.length; k++) {
    const i = snap.indices[k];
    // Start from original snapshot positions (absolute)
    let x = snap.positions[k * 3] - startC.x;
    let y = snap.positions[k * 3 + 1] - startC.y;
    let z = snap.positions[k * 3 + 2] - startC.z;
    if (allowScale) { x *= rx; y *= ry; z *= rz; }
    if (allowRotate) { rotate(x, y, z, qDelta, v); x = v[0]; y = v[1]; z = v[2]; }
    x += startC.x + move.x;
    y += startC.y + move.y;
    z += startC.z + move.z;
    S.positions[i * 3] = x;
    S.positions[i * 3 + 1] = y;
    S.positions[i * 3 + 2] = z;

    if (allowScale && S.scaleXYZ && snap.scaleXYZ) {
      S.scaleXYZ[i * 3] = snap.scaleXYZ[k * 3] * rx;
      S.scaleXYZ[i * 3 + 1] = snap.scaleXYZ[k * 3 + 1] * ry;
      S.scaleXYZ[i * 3 + 2] = snap.scaleXYZ[k * 3 + 2] * rz;
    }
    if (allowScale && S.scale && snap.scales) S.scale[i] = snap.scales[k] * uniformScale;
    if (allowRotate && S.rotation && snap.rotations) {
      const aw = qDelta.w, ax = qDelta.x, ay = qDelta.y, az = qDelta.z;
      const bw = snap.rotations[k * 4], bx = snap.rotations[k * 4 + 1], by = snap.rotations[k * 4 + 2], bz = snap.rotations[k * 4 + 3];
      let qw = aw * bw - ax * bx - ay * by - az * bz;
      let qx = aw * bx + ax * bw + ay * bz - az * by;
      let qy = aw * by - ax * bz + ay * bw + az * bx;
      let qz = aw * bz + ax * by - ay * bx + az * bw;
      const ql = Math.hypot(qw, qx, qy, qz) || 1;
      S.rotation[i * 4] = qw / ql;
      S.rotation[i * 4 + 1] = qx / ql;
      S.rotation[i * 4 + 2] = qy / ql;
      S.rotation[i * 4 + 3] = qz / ql;
    }

    const out = _sourceToRender?.[i];
    if (out !== undefined && out >= 0) {
      if (posAttr) {
        posAttr.array[out * 3] = x;
        posAttr.array[out * 3 + 1] = y;
        posAttr.array[out * 3 + 2] = z;
      }
      if (allowScale && scaleAttr && snap.scaleXYZ) {
        scaleAttr.array[out * 3] = S.scaleXYZ[i * 3];
        scaleAttr.array[out * 3 + 1] = S.scaleXYZ[i * 3 + 1];
        scaleAttr.array[out * 3 + 2] = S.scaleXYZ[i * 3 + 2];
      }
      if (allowScale && sizeAttr && snap.scales) sizeAttr.array[out] = S.scale[i];
      if (allowRotate && rotationAttr && S.rotation) {
        for (let a = 0; a < 4; a++) rotationAttr.array[out * 4 + a] = S.rotation[i * 4 + a];
      }
    }
  }
  if (posAttr) posAttr.needsUpdate = true;
  if (scaleAttr) scaleAttr.needsUpdate = true;
  if (sizeAttr) sizeAttr.needsUpdate = true;
  if (rotationAttr) rotationAttr.needsUpdate = true;
  if (S.points?.geometry) S.points.geometry.boundingSphere = null;
  // Moving the whole subject: the photoreal scan follows the drag at once (it is rebuilt when you let go)
  if (snap.whole && window.FumocaSubjectPose) {
    try {
      window.FumocaSubjectPose.setGizmoDelta({ centre: startC, move,
        quaternion: allowRotate ? qDelta : new THREE.Quaternion(),
        scale: new THREE.Vector3(allowScale ? rx : 1, allowScale ? ry : 1, allowScale ? rz : 1) });
    } catch (_) {}
  }
}


function _pokePositionAttribute() {
  // Push S.positions into the live GPU buffer without full rebuild (smooth drag).
  if (!S.positions || !S.alive) return;
  const posAttr = S.points?.geometry?.getAttribute('position');
  const srcIdx = S.points?.geometry?.getAttribute('sourceIndex');
  if (!posAttr) return;
  const arr = posAttr.array;
  const n = posAttr.count;
  if (srcIdx) {
    for (let o = 0; o < n; o++) {
      const i = srcIdx.array[o];
      arr[o * 3] = S.positions[i * 3];
      arr[o * 3 + 1] = S.positions[i * 3 + 1];
      arr[o * 3 + 2] = S.positions[i * 3 + 2];
    }
  } else if (_sourceToRender) {
    for (let i = 0; i < S.alive.length; i++) {
      const o = _sourceToRender[i];
      if (o === undefined || o < 0) continue;
      arr[o * 3] = S.positions[i * 3];
      arr[o * 3 + 1] = S.positions[i * 3 + 1];
      arr[o * 3 + 2] = S.positions[i * 3 + 2];
    }
  } else {
    // 1:1 layout fallback
    const m = Math.min(n, S.alive.length);
    for (let i = 0; i < m; i++) {
      arr[i * 3] = S.positions[i * 3];
      arr[i * 3 + 1] = S.positions[i * 3 + 1];
      arr[i * 3 + 2] = S.positions[i * 3 + 2];
    }
  }
  posAttr.needsUpdate = true;
  if (S.points?.geometry) S.points.geometry.boundingSphere = null;
  window.FumocaGaussianRenderer?.invalidateSort?.();
}

function endGizmoGesture() {
  // Final absolute apply then bake into renderer buffers
  applyGizmoDelta();
  if (_gizmoGestureSnap?.whole) { try { window.FumocaSubjectPose?.setGizmoDelta(null); } catch (_) {} }
  window.FumocaGaussianRenderer?.invalidateSort?.();
  const allLiveSelected = S.selected?.every((value, i) => !S.alive[i] || value);
  rebuildGeometry();
  _refreshSceneReference(allLiveSelected);
  refreshTransformSourceMap();
  syncTransformGizmo();
  captureGizmoTransform();
  renderMeasurementList();
  renderMeasurementOverlay();
  _gizmoGesture = false;
  _gizmoGestureSnap = null;
  _collideAfterMove();
  _xformIndices = null;
  _xformPivot = null;
  _xformStartPos = null;
  _xformStartScale = null;
  _xformStartScaleXYZ = null;
  _xformStartRot = null;
  _xformAccum = null;
}

transformControls.addEventListener('mouseDown', () => {
  _gizmoGesture = true;
  pushHistory('transform gizmo');
  beginGizmoGesture();
});
transformControls.addEventListener('objectChange', applyGizmoDelta);
transformControls.addEventListener('mouseUp', endGizmoGesture);
transformControls.addEventListener('dragging-changed',event=>{controls.enabled=!event.value && S.mode==='orbit';});

let _lidarPreviewObject = null;
let _lidarPreviewCloud = null;
let _lidarPreviewColors = null;
let _lidarPreviewPositions = null;
let _lidarMergeUndo = null;
function _boundsForPositions(positions, alive = null) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length / 3; i++) {
    if (alive && !alive[i]) continue;
    for (let c = 0; c < 3; c++) {
      const v = positions[i * 3 + c];
      if (!Number.isFinite(v)) continue;
      min[c] = Math.min(min[c], v); max[c] = Math.max(max[c], v);
    }
  }
  return min.every(Number.isFinite) ? { min, max, center: min.map((v, i) => (v + max[i]) / 2), size: min.map((v, i) => max[i] - v) } : null;
}
function _lidarTransformFromControls() {
  return {
    scale: Math.max(0.0001, Number(document.getElementById('lidarScale')?.value) || 1),
    offset: ['X', 'Y', 'Z'].map((axis) => Number(document.getElementById(`lidarOffset${axis}`)?.value) || 0),
  };
}
function _lidarDisplayColors(cloud) {
  const count = cloud.count || Math.floor(cloud.positions.length / 3);
  const out = new Float32Array(count * 3);
  const mode = document.getElementById('lidarColorMode')?.value || 'rgb';
  const classes = [
    [0.5,0.5,0.5], [0.75,0.72,0.58], [0.44,0.35,0.2], [0.48,0.72,0.25],
    [0.28,0.62,0.19], [0.13,0.42,0.12], [0.85,0.28,0.16], [0.66,0.52,0.28],
    [0.62,0.42,0.25], [0.12,0.42,0.9], [0.8,0.72,0.52], [0.62,0.62,0.62],
  ];
  const returns = [[0.1,0.1,0.1],[0.1,0.55,1],[0.1,0.9,0.6],[1,0.7,0.1],[1,0.2,0.15]];
  let intensityMin = 0, intensityMax = 1;
  if (mode === 'intensity' && cloud.intensities) {
    intensityMin = Infinity; intensityMax = -Infinity;
    for (let i = 0; i < count; i++) { intensityMin = Math.min(intensityMin, cloud.intensities[i]); intensityMax = Math.max(intensityMax, cloud.intensities[i]); }
    if (intensityMax <= 1) intensityMin = 0;
    if (intensityMax === intensityMin) intensityMax = intensityMin + 1;
  }
  for (let i = 0; i < count; i++) {
    const p = i * 3;
    if (mode === 'intensity' && cloud.intensities) {
      const intensity = Math.max(0, Math.min(1, (Number(cloud.intensities[i]) - intensityMin) / (intensityMax - intensityMin)));
      // Compact blue-cyan-yellow-red intensity ramp.
      if (intensity < 0.33) { const t = intensity / 0.33; out[p] = 0.05; out[p+1] = 0.1 + t * 0.75; out[p+2] = 0.35 + t * 0.65; }
      else if (intensity < 0.66) { const t = (intensity - 0.33) / 0.33; out[p] = t; out[p+1] = 0.85; out[p+2] = 1 - t; }
      else { const t = (intensity - 0.66) / 0.34; out[p] = 1; out[p+1] = 0.85 * (1 - t); out[p+2] = 0.05; }
    } else if (mode === 'classification' && cloud.classifications) {
      const color = classes[cloud.classifications[i] % classes.length];
      out[p] = color[0]; out[p+1] = color[1]; out[p+2] = color[2];
    } else if (mode === 'return' && cloud.returnNumbers) {
      const color = returns[Math.min(returns.length - 1, cloud.returnNumbers[i])];
      out[p] = color[0]; out[p+1] = color[1]; out[p+2] = color[2];
    } else if (cloud.colors) {
      out[p] = cloud.colors[p]; out[p+1] = cloud.colors[p+1]; out[p+2] = cloud.colors[p+2];
    } else {
      out[p] = 0.55; out[p+1] = 0.7; out[p+2] = 0.75;
    }
  }
  return out;
}
function _renderLidarPreview() {
  if (!_lidarPreviewCloud) return;
  if (_lidarPreviewObject) { scene.remove(_lidarPreviewObject); _lidarPreviewObject.geometry.dispose(); _lidarPreviewObject.material.dispose(); }
  const cloud = _lidarPreviewCloud, transform = _lidarTransformFromControls();
  const positions = new Float32Array(cloud.positions.length);
  for (let i = 0; i < positions.length / 3; i++) {
    positions[i * 3] = cloud.positions[i * 3] * transform.scale + transform.offset[0];
    positions[i * 3 + 1] = cloud.positions[i * 3 + 1] * transform.scale + transform.offset[1];
    positions[i * 3 + 2] = cloud.positions[i * 3 + 2] * transform.scale + transform.offset[2];
  }
  _lidarPreviewPositions = positions;
  _lidarPreviewColors = _lidarDisplayColors(cloud);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(_lidarPreviewColors, 3));
  const material = new THREE.PointsMaterial({ color: 0xffffff, size: 0.009, sizeAttenuation: true, vertexColors: true, transparent: true, opacity: 0.78, depthWrite: false });
  _lidarPreviewObject = new THREE.Points(geometry, material);
  _lidarPreviewObject.name = 'FUMOCA LiDAR preview';
  _lidarPreviewObject.renderOrder = 5;
  scene.add(_lidarPreviewObject);
  window._fumocaLidarPreviewObject = _lidarPreviewObject;
}
window.previewLidarCloud = (cloud) => {
  _lidarPreviewCloud = cloud;
  window._fumocaLidarCloud = cloud;
  const colorMode = document.getElementById('lidarColorMode');
  if (colorMode) {
    const has = { intensity: !!cloud.intensities, classification: !!cloud.classifications, return: !!cloud.returnNumbers };
    for (const option of colorMode.options) if (option.value !== 'rgb') option.disabled = !has[option.value];
    if (colorMode.value !== 'rgb' && !has[colorMode.value]) colorMode.value = 'rgb';
  }
  _applyLidarSceneColorMode();
  _renderLidarPreview();
};
document.getElementById('lidarColorMode')?.addEventListener('change', () => { if (_lidarPreviewCloud) _renderLidarPreview(); });
function _applyLidarSceneColorMode() {
  if (!S.positions || !S.lidarIntensity && !S.lidarClassification && !S.lidarReturnNumber) {
    S.lidarDisplayColors = null;
  } else {
    S.lidarDisplayColors = _lidarDisplayColors({
      positions: S.positions, colors: S.colors, intensities: S.lidarIntensity,
      classifications: S.lidarClassification, returnNumbers: S.lidarReturnNumber,
      count: S.alive?.length || 0,
    });
  }
  if (S.points) rebuildGeometry();
}
document.getElementById('lidarColorMode')?.addEventListener('change', _applyLidarSceneColorMode);
function _renderLidarSourceLinks(meta = {}) {
  const panel = document.getElementById('lidarSourceCapture');
  if (!panel) return;
  panel.replaceChildren();
  const sources = [meta.source_capture, ...(meta.lidar_sources || [])].filter(item => item?.public_url && /^https?:\/\//i.test(item.public_url));
  if (!sources.length) { panel.style.display = 'none'; return; }
  panel.append(document.createTextNode('Original scan files are preserved: '));
  sources.forEach((source, index) => {
    if (index) panel.append(document.createTextNode(' · '));
    const link = document.createElement('a');
    link.href = source.public_url;
    link.textContent = source.filename || `source ${index + 1}`;
    link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.style.cssText = 'color:#0ef;text-decoration:underline';
    panel.append(link);
  });
  panel.style.display = 'block';
}
window.preserveImportedLidarSource = async (cloud) => {
  const file = cloud?.originalFile;
  if (!file) return null;
  const sb = window._fumocaSupabase || window.supabase;
  if (!sb) throw new Error('Cannot preserve the original scan until the account connection is ready.');
  const { data: { user }, error: authError } = await sb.auth.getUser();
  if (authError || !user) throw new Error('Sign in before merging so the original scan can be stored with the scene.');
  const safeName = file.name.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9._-]/g, '') || 'lidar-source';
  const sourcePath = `${user.id}/${Date.now()}_${safeName}`;
  const r2 = await getR2Client();
  const { publicUrl, fileKey, error } = await r2.from('nif-files').upload(sourcePath, file, { contentType: file.type || 'application/octet-stream' });
  if (error || !publicUrl || !fileKey) throw new Error(error?.message || 'Original scan upload failed.');
  const capture = {
    public_url: publicUrl, r2_key: fileKey, filename: file.name,
    format: file.name.split('.').pop().toLowerCase(), byte_size: file.size,
    point_count: cloud.sourcePointCount || cloud.count,
  };
  const record = window._fumocaCurrentRecord || {};
  const meta = { ...(record.meta || S.nifMeta || {}) };
  meta.lidar_sources = [...(meta.lidar_sources || []), capture];
  S.nifMeta = meta;
  if (record.id) {
    const { error: updateError } = await sb.from('nif_files').update({ meta }).eq('id', record.id);
    if (updateError) throw new Error(`Original scan uploaded but could not be linked to the scene: ${updateError.message}`);
    record.meta = meta;
  }
  _renderLidarSourceLinks(meta);
  return capture;
};
let _solidMeshPreviewObject = null;
let _solidMeshPreviewData = null;
window.previewSolidMesh = (mesh, options = {}) => {
  if (!mesh) {
    if (_solidMeshPreviewObject) {
      scene.remove(_solidMeshPreviewObject);
      _solidMeshPreviewObject.geometry.dispose();
      _solidMeshPreviewObject.material.dispose();
      _solidMeshPreviewObject = null;
      _solidMeshPreviewData = null;
    }
    return;
  }
  if (_solidMeshPreviewObject && _solidMeshPreviewData !== mesh) {
    scene.remove(_solidMeshPreviewObject);
    _solidMeshPreviewObject.geometry.dispose();
    _solidMeshPreviewObject.material.dispose();
    _solidMeshPreviewObject = null;
  }
  if (!_solidMeshPreviewObject) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(mesh.vertices, 3));
    if (mesh.colours) {
      const color = new Float32Array(mesh.colours.length);
      for (let i = 0; i < color.length; i++) color[i] = mesh.colours[i] / 255;
      geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
    }
    geometry.setIndex(new THREE.BufferAttribute(mesh.triangles, 1));
    geometry.computeVertexNormals();
    const initialOpacity = Math.max(0.05, Math.min(1, Number(options.opacity ?? 0.38)));
    const material = new THREE.MeshStandardMaterial({
      vertexColors: !!mesh.colours,
      color: mesh.colours ? 0xffffff : 0x9ab3c7,
      roughness: 0.72,
      metalness: 0.05,
      side: THREE.DoubleSide,
      transparent: initialOpacity < 0.999,
      opacity: initialOpacity,
      depthWrite: initialOpacity >= 0.999,
    });
    _solidMeshPreviewObject = new THREE.Mesh(geometry, material);
    _solidMeshPreviewObject.name = 'FUMOCA extracted solid mesh';
    // Draw the translucent reconstruction after the Gaussian layer so both
    // representations remain legible in hybrid mode.
    _solidMeshPreviewObject.renderOrder = 10;
    _solidMeshPreviewObject.frustumCulled = false;
    scene.add(_solidMeshPreviewObject);
    _solidMeshPreviewData = mesh;
  }
  const previewVisible = options.visible !== false;
  _solidMeshPreviewObject.visible = previewVisible;
  // Mesh and splats are independent scene objects. Their layer controls live
  // in Mesh & Print so users can inspect either object or intentionally overlay.
  _solidMeshPreviewObject.material.emissive.set(0xffffff);
  _solidMeshPreviewObject.material.emissiveIntensity = Math.max(0, Math.min(2, Number(options.light) || 0));
  _solidMeshPreviewObject.material.roughness = Math.max(0.05, Math.min(1, Number(options.roughness) || 0.72));
  _solidMeshPreviewObject.material.metalness = Math.max(0, Math.min(1, Number(options.metalness) || 0));
  const opacity = Math.max(0.05, Math.min(1, Number(options.opacity ?? 0.38)));
  _solidMeshPreviewObject.material.opacity = opacity;
  _solidMeshPreviewObject.material.transparent = opacity < 0.999;
  _solidMeshPreviewObject.material.depthWrite = opacity >= 0.999;
  _solidMeshPreviewObject.material.needsUpdate = true;
};
let _solidMeshComponentsGroup = null;
const _solidMeshComponentObjects = new Map();
const clearSolidMeshComponents = () => {
  if (_solidMeshComponentsGroup) {
    scene.remove(_solidMeshComponentsGroup);
    _solidMeshComponentsGroup.traverse(object => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) {
        if (Array.isArray(object.material)) object.material.forEach(material => material.dispose());
        else object.material.dispose();
      }
    });
  }
  _solidMeshComponentsGroup = null;
  _solidMeshComponentObjects.clear();
};
window.previewSolidMeshComponents = (components = [], options = {}) => {
  clearSolidMeshComponents();
  if (!Array.isArray(components) || !components.length) return;
  const group = new THREE.Group();
  group.name = 'FUMOCA independent reconstructed components';
  const opacity = Math.max(0.05, Math.min(1, Number(options.opacity ?? 0.9)));
  for (const component of components) {
    const positions = component.vertices || component.positions;
    const faces = component.triangles || component.faces;
    const colours = component.colours || component.colors;
    if (!positions?.length || !faces?.length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (colours?.length === positions.length) {
      const color = new Float32Array(colours.length);
      for (let i = 0; i < color.length; i++) color[i] = colours[i] / 255;
      geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
    }
    geometry.setIndex(new THREE.BufferAttribute(faces, 1));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: !!colours,
      color: colours ? 0xffffff : 0x9ab3c7,
      roughness: Math.max(0.05, Math.min(1, Number(options.roughness ?? 0.72))),
      metalness: Math.max(0, Math.min(1, Number(options.metalness ?? 0.05))),
      side: THREE.DoubleSide,
      transparent: opacity < 0.999,
      opacity,
      depthWrite: opacity >= 0.999,
    });
    const object = new THREE.Mesh(geometry, material);
    object.name = component.id || 'FUMOCA mesh component';
    object.userData.meshComponentId = component.id || object.name;
    object.visible = component.visible !== false && options.visible !== false;
    object.renderOrder = 10;
    object.frustumCulled = false;
    group.add(object);
    _solidMeshComponentObjects.set(object.userData.meshComponentId, object);
  }
  _solidMeshComponentsGroup = group;
  scene.add(group);
};
window.setSolidMeshComponentVisibility = (id, visible) => {
  const object = _solidMeshComponentObjects.get(String(id));
  if (!object) return false;
  object.visible = !!visible;
  return true;
};
window.setSolidMeshComponentsVisibility = (visible) => {
  // Global layer visibility belongs to the group. Do not overwrite each
  // component's own visibility flag: a user-hidden support plane/object must
  // remain hidden when the complete reconstructed layer is toggled back on.
  if (!_solidMeshComponentsGroup) return false;
  _solidMeshComponentsGroup.visible = !!visible;
  return true;
};
window.highlightSolidMeshComponent = (id) => {
  for (const [componentId, object] of _solidMeshComponentObjects) {
    object.material.emissive.set(componentId === String(id) ? 0x334400 : 0x000000);
    object.material.emissiveIntensity = componentId === String(id) ? 0.45 : 0;
  }
};

window.fitLidarToScene = () => {
  if (!_lidarPreviewCloud) return false;
  const cloudBounds = _boundsForPositions(_lidarPreviewCloud.positions);
  const sceneBounds = S.positions && S.alive ? _boundsForPositions(S.positions, S.alive) : null;
  if (!cloudBounds) return false;
  const cloudSize = Math.max(...cloudBounds.size, 1e-6);
  const sceneSize = sceneBounds ? Math.max(...sceneBounds.size, 1e-6) : cloudSize;
  const scale = sceneSize * 0.9 / cloudSize;
  const target = sceneBounds?.center || [0, 0, 0];
  document.getElementById('lidarScale').value = String(scale);
  ['X', 'Y', 'Z'].forEach((axis, i) => {
    document.getElementById(`lidarOffset${axis}`).value = String(target[i] - cloudBounds.center[i] * scale);
  });
  _renderLidarPreview();
  return true;
};
window.mergePointCloudIntoStudio = (cloud = _lidarPreviewCloud) => {
  if (!cloud?.positions?.length) throw new Error('Import a LiDAR/point cloud file first.');
  _lidarPreviewCloud = cloud;
  if (!_lidarPreviewPositions) _renderLidarPreview();
  const added = _lidarPreviewPositions.length / 3;
  const oldCount = S.alive?.length || 0;
  _lidarMergeUndo = {
    positions: S.positions, colors: S.colors, opacity: S.opacity, scale: S.scale, paintColors: S.paintColors,
    lidarDisplayColors: S.lidarDisplayColors,
    lidarIntensity: S.lidarIntensity, lidarClassification: S.lidarClassification, lidarReturnNumber: S.lidarReturnNumber,
    alive: S.alive, selected: S.selected, sourceBuffer: S.sourceBuffer,
    fileType: S.fileType, fileName: S.fileName, splatRowSize: S.splatRowSize,
    documentModel: S.documentModel,
  };
  const join = (a, b, stride = 1, fill = 0) => {
    const out = new Float32Array((a?.length || 0) + b.length);
    if (a) out.set(a);
    if (fill !== null && stride === 1 && a) out.fill(fill, a.length);
    out.set(b, a?.length || 0);
    return out;
  };
  const addedColors = new Float32Array(added * 3);
  const addedOpacity = new Float32Array(added).fill(0.92);
  const addedScale = new Float32Array(added);
  const modelBounds = oldCount ? _boundsForPositions(S.positions, S.alive) : null;
  const pointSize = Math.max(...(modelBounds?.size || [1, 1, 1]), 1e-4) * 0.0015;
  for (let i = 0; i < added; i++) {
    // The selected LiDAR palette is a viewport analysis mode, not source data.
    for (let c = 0; c < 3; c++) addedColors[i * 3 + c] = cloud.colors?.[i * 3 + c] ?? 0.72;
    addedScale[i] = pointSize;
  }
  S.positions = join(S.positions, _lidarPreviewPositions);
  if (S.documentModel) {
    const allocation = allocateGaussianIds(added, S.documentModel.nextGaussianId);
    const joinedIds = new Uint32Array(S.documentModel.gaussianIds.length + allocation.ids.length);
    joinedIds.set(S.documentModel.gaussianIds);
    joinedIds.set(allocation.ids, S.documentModel.gaussianIds.length);
    S.documentModel = createDocumentModel({ ...S.documentModel, gaussianIds: joinedIds, nextGaussianId: allocation.nextId });
  }
  S.colors = join(S.colors, addedColors);
  S.opacity = join(S.opacity, addedOpacity);
  S.scale = join(S.scale, addedScale);
  const joinLidarAttribute = (existing, incoming, Type) => {
    if (!existing && !incoming) return null;
    const out = new Type(oldCount + added);
    if (existing) out.set(existing.subarray ? existing.subarray(0, oldCount) : existing);
    if (incoming) out.set(incoming.subarray ? incoming.subarray(0, added) : incoming, oldCount);
    return out;
  };
  S.lidarIntensity = joinLidarAttribute(S.lidarIntensity, cloud.intensities, Uint16Array);
  S.lidarClassification = joinLidarAttribute(S.lidarClassification, cloud.classifications, Uint8Array);
  S.lidarReturnNumber = joinLidarAttribute(S.lidarReturnNumber, cloud.returnNumbers, Uint8Array);
  S.lidarDisplayColors = null;
  const liveAdded = new Uint8Array(added).fill(1);
  const noSelection = new Uint8Array(added);
  const currentAlive = S.alive?.length ? S.alive : new Uint8Array(oldCount).fill(1);
  const currentSelected = S.selected?.length ? S.selected : new Uint8Array(oldCount);
  const alive = new Uint8Array(oldCount + added); alive.set(currentAlive); alive.set(liveAdded, oldCount); S.alive = alive;
  const selected = new Uint8Array(oldCount + added); selected.set(currentSelected); selected.set(noSelection, oldCount); S.selected = selected;
  if (S.paintColors) {
    const paintColors = new Float32Array((oldCount + added) * 3).fill(-1);
    paintColors.set(S.paintColors);
    S.paintColors = paintColors;
  }
  if (_lidarMergeUndo.sourceBuffer && _lidarMergeUndo.sourceBuffer.byteLength === oldCount * (S.splatRowSize || 32) && (S.splatRowSize || 32) === 32) {
    const bytes = new Uint8Array(oldCount * 32 + added * 32);
    bytes.set(new Uint8Array(_lidarMergeUndo.sourceBuffer));
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < added; i++) {
      const at = (oldCount + i) * 32;
      for (let c = 0; c < 3; c++) view.setFloat32(at + c * 4, _lidarPreviewPositions[i * 3 + c], true);
      view.setFloat32(at + 12, pointSize, true); view.setFloat32(at + 16, pointSize, true); view.setFloat32(at + 20, pointSize, true);
      for (let c = 0; c < 3; c++) view.setUint8(at + 24 + c, Math.round(addedColors[i * 3 + c] * 255));
      view.setUint8(at + 27, Math.round(addedOpacity[i] * 255));
      view.setUint8(at + 28, 128); view.setUint8(at + 29, 128); view.setUint8(at + 30, 128); view.setUint8(at + 31, 255);
    }
    S.sourceBuffer = bytes.buffer;
  } else if (oldCount && S.fileType !== 'ply') {
    S.fileType = 'ply'; S.sourceBuffer = null;
  }
  if (!oldCount) { S.fileType = 'ply'; S.fileName = cloud.filename || 'lidar-import.ply'; }
  rebuildGeometry();
  setStatus(`Merged ${fmt(added)} LiDAR points into the editable scene.`);
  showToast('LiDAR merged', `${fmt(added)} points added. Undo is available in the Import tab.`);
  return added;
};
window.undoLidarMergeIntoStudio = () => {
  if (!_lidarMergeUndo) return false;
  Object.assign(S, _lidarMergeUndo);
  _lidarMergeUndo = null;
  rebuildGeometry();
  setStatus('LiDAR merge undone.');
  return true;
};
window.clearLidarPreview = () => {
  if (_lidarPreviewObject) { scene.remove(_lidarPreviewObject); _lidarPreviewObject.geometry.dispose(); _lidarPreviewObject.material.dispose(); }
  _lidarPreviewObject = null; _lidarPreviewCloud = null; _lidarPreviewColors = null; _lidarPreviewPositions = null;
  window._fumocaLidarCloud = null; window._fumocaLidarPreviewObject = null;
};

// ─── PARSE ──────────────────────────────────────────────────────────────────
function parseSplat(buffer) {
  const parsed = parseSplatRows(buffer);
  S.splatRowSize = parsed.splatRowSize || 32;
  return parsed;
}
function parsePLY(buffer) {
  try {
    const parsed = parsePly(buffer);
    S.metricApp = parsed.metricApp || null;
    return parsed;
  } catch (e) {
    console.error('[parsePLY] failed:', e);
    throw e;
  }
}
async function parsePLYAsync(buffer) {
  try {
    const parsed = await decodeStudioBuffer(buffer, 'scene.ply');
    S.metricApp = parsed.metricApp || null;
    return parsed;
  } catch (e) {
    console.error('[parsePLY] failed:', e);
    throw e;
  }
}
// ─── LOAD ────────────────────────────────────────────────────────────────────
async function loadFile(file, urlOverride) {
  clearTimeout(_compareCaptureTimer);
  controls.autoRotate=false;
  S.pivot=null;
  compareActive = false;
  $('compareBeforeImage').style.display = 'none';
  $('compareSlider').classList.remove('active');
  $('compareBtn').textContent = '◧ Compare'; $('viewSplit').classList.remove('active');
  $('compareBtn').disabled = true; $('viewSplit').disabled = true;
  setStatus(`Loading ${file.name}…`, 'busy'); setProgress(10);
  const buf = await file.arrayBuffer(); setProgress(40);
  // Tear down the previous photoreal layer before switching assets.
  try { window.FumocaSparkGaussian?.disable(); } catch (_) {}
  try { window.FumocaGaussianRenderer?.disable?.(); } catch (_) {}
  S.gaussianSourceBytes = null;
  S.nifSourceBytes = null;
  S.isGaussianPly = false;
  window._fumocaLastGaussianBytes = null;
  const extSource = (urlOverride || file.name).split(/[?#]/, 1)[0];
  const ext = extSource.split('.').pop().toLowerCase();
  S.nifMesh = null;
  S.nifMeshComponents = [];
  S.activeMeshComponentId = null;
  S.nifPassthroughChunks = [];
  S.lidarIntensity = S.lidarClassification = S.lidarReturnNumber = null;
  window.previewSolidMesh?.(null, { visible: false });
  window.previewSolidMeshComponents?.([], { visible: false });
  let parsed;
  let decodedDocumentModel = null;
  if (ext === 'nif') {
    // Real .nif — decode canonical 14-float/point geometry, then convert to
    // the same 32-byte splat-row layout the rest of this editor already
    // understands (brush erase, export, save) so nothing else needs to change.
    const decoded = await decodeNif(buf);         // canonical NIF geometry + optional full-fidelity Gaussian PLY
    const rows = geometryToSplatRows(decoded.gaussians); // Uint8Array, 32 bytes/point
    decodedDocumentModel = decoded.documentModel || null;
    if (decoded.gaussianPlyBytes?.byteLength) {
      const plyBytes = decoded.gaussianPlyBytes;
      const plyBuffer = plyBytes.buffer.slice(plyBytes.byteOffset, plyBytes.byteOffset + plyBytes.byteLength);
      parsed = await parsePLYAsync(plyBuffer);
      // Older saves embedded ASCII PLY, which Spark's in-place editing can't
      // map; let Studio rebuild a binary copy from the decoded data instead.
      const plyHead = new TextDecoder().decode(new Uint8Array(plyBuffer, 0, Math.min(400, plyBuffer.byteLength)));
      if (/format\s+binary_little_endian/.test(plyHead)) S.gaussianSourceBytes = plyBuffer.slice(0);
      S.isGaussianPly = true;
      window._fumocaLastGaussianBytes = S.gaussianSourceBytes;
    }
    S.fileType = 'nif';
    // The original NIF (for the Manual Gaussian Lab and re-encoding). Spark
    // needs Gaussian PLY bytes: the embedded GAUSSIAN_PLY chunk if present,
    // otherwise one built from the decoded Gaussians once they are loaded
    // (see _ensureSparkSourceFromState). Overwriting gaussianSourceBytes with
    // the NIF here made Spark fail on every NIF, which left Studio on the
    // soft, smoky legacy renderer.
    S.nifSourceBytes = buf.slice(0);
    S.sourceBuffer = rows.buffer;
    S.nifMeta = decoded.meta || {};
    S.nifThumbnailBytes = decoded.thumbnailBytes || null;
    S.nifPassthroughChunks = decoded.reader.chunks.filter(chunk => ![0x0001, 0x0003, 0x0004, 0x0015, 0x0019, 0x001A, 0x001B, 0x001C].includes(chunk.type));
    S.nifMesh = decoded.mesh ? {
      vertices: decoded.mesh.positions, colours: decoded.mesh.colors,
      triangles: decoded.mesh.faces,
    } : null;
    S.nifMeshComponents = normalizeMeshComponents((decoded.meshComponents || []).map(component => ({
      ...component,
      vertices: component.positions,
      colours: component.colors,
      triangles: component.faces,
      visible: component.visible !== false,
      supportSurfaceCandidate: component.supportSurfaceCandidate === true,
      diagnostics: decoded.meta?.mesh_diagnostics?.mesh_components?.find(item => item.id === component.id) || null,
    })));
    S.activeMeshComponentId = decoded.documentModel?.activeComponentId && S.nifMeshComponents.some(component => component.id === decoded.documentModel.activeComponentId)
      ? decoded.documentModel.activeComponentId : (S.nifMeshComponents[0]?.id || null);
    S.lidarIntensity = decoded.lidarAttributes?.intensity || null;
    S.lidarClassification = decoded.lidarAttributes?.classification || null;
    S.lidarReturnNumber = decoded.lidarAttributes?.returnNumber || null;
    if (!parsed) parsed = parseSplat(rows.buffer);
  } else if (ext === 'splat') {
    S.fileType = 'splat'; S.sourceBuffer = buf;
    S.gaussianSourceBytes = buf.slice(0);
    window._fumocaLastGaussianBytes = S.gaussianSourceBytes;
    parsed = await decodeStudioBuffer(buf, file.name || 'scene.splat');
    S.splatRowSize = parsed.splatRowSize || 32;
  } else if (ext === 'ply') {
    S.fileType = 'ply';
    S.isGaussianPly = isGaussianPlyHeader(buf);
    if (S.isGaussianPly) {
      S.gaussianSourceBytes = buf.slice(0);
      window._fumocaLastGaussianBytes = S.gaussianSourceBytes;
    }
    parsed = await parsePLYAsync(buf);
  } else if (ext === 'spz' || ext === 'sog' || ext === 'ksplat') {
    S.fileType = ext;
    S.gaussianSourceBytes = buf.slice(0);
    window._fumocaLastGaussianBytes = S.gaussianSourceBytes;
    S.isGaussianPly = false;
    parsed = await decodeWithSpark(buf, file.name || ('scene.' + ext));
  } else {
    throw new Error(unsupportedFormatMessage(file.name || urlOverride || ''));
  }
  if (!parsed?.count) throw new Error(emptySceneMessage(file.name));
  applyUprightIfNeeded(parsed, { metricApp: parsed.metricApp || S.metricApp, fileName: file.name });
  if (parsed.orientationFlipped) {
    S.orientationFlipped = true;
    S.vertical = 'y-up';
    // Spark must draw the same upright coordinates the tools edit.
    const uprightIdx = Array.from({ length: parsed.count }, (_, i) => i);
    const uprightState = {
      positions: parsed.positions, colors: parsed.colors, opacity: parsed.opacity,
      scale: parsed.scale, scaleXYZ: parsed.scaleXYZ, scaleRawXYZ: parsed.scaleRawXYZ,
      rotation: parsed.rotation, shAttributes: parsed.shAttributes || [], shCoefficients: parsed.shCoefficients || null,
      paintColors: null,
    };
    S.gaussianSourceBytes = encodeGaussianPlyBytes(uprightState, clamp, uprightIdx).buffer;
    window._fumocaLastGaussianBytes = S.gaussianSourceBytes;
    S.isGaussianPly = true;
  } else {
    S.orientationFlipped = false;
    S.vertical = parsed.vertical || 'y-up';
  }
  setProgress(70);
  S.fileName = file.name;
  S.positions = parsed.positions; S.colors = parsed.colors;
  S.sourceColorAvailable = parsed.hasSourceColor !== false;
  S.measurements = []; S.measurementStart = null; renderMeasurementList();
  $('measureMultiplier').value='1';$('measureUnit').value='units';$('measureKnownLength').value='';
  $('measureCalibrationStatus').textContent='Uncalibrated — distances display in source units.';
  S.opacity = parsed.opacity; S.scale = parsed.scale; S._sitFlat = false;
  S.scaleXYZ = parsed.scaleXYZ || new Float32Array(parsed.count * 3).fill(0.01);
  S.scaleRawXYZ = parsed.scaleRawXYZ || null;
  S.rotation = parsed.rotation || new Float32Array(parsed.count * 4);
  if (!parsed.rotation) for (let i = 0; i < parsed.count; i++) S.rotation[i * 4] = 1;
  S.shAttributes = parsed.shAttributes || [];
  S.shCoefficients = parsed.shCoefficients || null;
  S.lidarIntensity = parsed.intensities || S.lidarIntensity || null;
  S.lidarClassification = parsed.classifications || S.lidarClassification || null;
  S.lidarReturnNumber = parsed.returnNumbers || S.lidarReturnNumber || null;
  S.lidarDisplayColors = null;
  S.alive = new Uint8Array(parsed.count).fill(1);
  S.selected = new Uint8Array(parsed.count);
  // Gaussian IDs are stable document identities, never array offsets. Legacy
  // NIF/PLY/splat files receive a fresh identity table on first editor load.
  if (decodedDocumentModel && decodedDocumentModel.gaussianIds?.length === parsed.count) {
    S.documentModel = decodedDocumentModel;
  } else {
    if (decodedDocumentModel) console.warn('[document-model] Stored Gaussian identity count does not match loaded geometry; allocating a new identity table.');
    S.documentModel = createDocumentModel({
      gaussianIds: allocateGaussianIds(parsed.count).ids,
      components: (S.nifMeshComponents || []).map(component => ({
        id: component.id, gaussianIds: [], visible: component.visible !== false,
        geometrySource: 'gaussian-derived',
        provenance: { source: 'legacy-nif-mesh-component' },
      })),
      activeComponentId: S.nifMeshComponents[0]?.id || null,
    });
  }
  // Rehydrate per-component Gaussian membership from the document graph before
  // using the conservative spatial fallback for legacy files without it.
  if (S.nifMeshComponents?.length) {
    const documentComponents = new Map((S.documentModel.components || []).map(component => [component.id, component]));
    S.nifMeshComponents = S.nifMeshComponents.map(component => {
      const stored = documentComponents.get(component.id);
      return stored ? {
        ...component,
        gaussianIds: stored.gaussianIds || component.gaussianIds,
        parentIds: stored.parentIds || component.parentIds,
        provenance: stored.provenance || component.provenance,
        geometrySource: stored.geometrySource || component.geometrySource,
        selected: stored.selected === true,
      } : component;
    });
    if (!S.nifMeshComponents.some(component => component.gaussianIds?.length)) {
      const membership = assignGaussianMemberships(S.nifMeshComponents, {
        positions: S.positions,
        gaussianIds: S.documentModel.gaussianIds,
        alive: S.alive,
      });
      S.nifMeshComponents = membership.components;
      console.info('[document-model] Conservative component membership:', {
        assigned: membership.assignedCount,
        ambiguous: membership.ambiguousCount,
        unassigned: membership.unassignedCount,
      });
    }
  }
  S.paintColors = new Float32Array(parsed.count * 3).fill(-1);
  S.layers = []; S.activeLayerId = null; S.layerHidden = new Uint8Array(parsed.count); S.layerLocked = null; S._lockFreeze = null;
  const lidarColorMode = document.getElementById('lidarColorMode');
  if (lidarColorMode) {
    const has = { intensity: !!S.lidarIntensity, classification: !!S.lidarClassification, return: !!S.lidarReturnNumber };
    for (const option of lidarColorMode.options) if (option.value !== 'rgb') option.disabled = !has[option.value];
    // Source RGB is the faithful default; LiDAR attribute palettes are opt-in.
    lidarColorMode.value = 'rgb';
    _applyLidarSceneColorMode();
  }
  _pendingUnifiedHistory = null;
  studioEditHistory.clear();
  updateHistoryBtns();
  rebuildGeometry(); setProgress(100);
  if (S.nifMeshComponents?.length) {
    window.previewSolidMeshComponents?.(S.nifMeshComponents, { visible: true });
  } else if (S.nifMesh) {
    window.previewSolidMesh?.(S.nifMesh, { visible: true });
  }
  window.dispatchEvent(new CustomEvent('fumoca:nifMeshLoaded', { detail: { mesh: S.nifMesh } }));
  window.dispatchEvent(new CustomEvent('fumoca:nifMeshComponentsLoaded', { detail: { components: S.nifMeshComponents || [] } }));
  renderLayers();
  $('fileName').textContent = file.name;
  $('fileMeta').textContent = `${fmt(parsed.count)} points · ${(file.size / 1024 / 1024).toFixed(1)} MB · ${ext.toUpperCase()} · ${S.sourceColorAvailable ? 'source color' : 'no RGB color (neutral preview)'}`;
  ['exportBtn', 'saveCloudBtn', 'exportSplatBtn', 'exportNifBtn', 'exportPlyBtn', 'exportSpzBtn', 'saveSupabaseBtn', 'renderImageBtn', 'renderSequenceBtn', 'captureVideoBtn2', 'deleteBtn', 'publishTopBtn'].forEach(id => { const el = $(id); if (el) el.disabled = false; });
  updateStats();
  setStatus(`Loaded ${fmt(parsed.count)} points`, 'ok');
  showToast('File Loaded', `${file.name} — ${fmt(parsed.count)} points ready`);

  // Prevent auto-fix from overriding our camera fit after this point
  window._fumocaCameraFitted = true;

  // Auto-fit camera to the loaded point cloud so it's always visible
  try {
    if (S.positions && S.positions.length >= 3) {
      // Use a bounded sample for the initial view. A few floating Gaussians
      // should not pull the car off the floor or make the fitted model tiny.
      const pointCount=S.positions.length/3, stride=Math.max(1,Math.floor(pointCount/12000));
      const xs=[],ys=[],zs=[];
      for(let i=0;i<pointCount;i+=stride){
        const x=S.positions[i*3],y=S.positions[i*3+1],z=S.positions[i*3+2];
        if(Number.isFinite(x)&&Number.isFinite(y)&&Number.isFinite(z)){xs.push(x);ys.push(y);zs.push(z);}
      }
      const quantile=(values,q)=>{values.sort((a,b)=>a-b);return values[Math.min(values.length-1,Math.floor((values.length-1)*q))];};
      const xMin=quantile(xs,0.002),xMax=quantile(xs,0.998);
      const yFloor=quantile(ys,0.002),yMin=quantile(ys,0.002),yMax=quantile(ys,0.998);
      const zMin=quantile(zs,0.002),zMax=quantile(zs,0.998);
      const cx=(xMin+xMax)/2, cy=(yMin+yMax)/2, cz=(zMin+zMax)/2;
      const sizeX=xMax-xMin,sizeY=yMax-yMin,sizeZ=zMax-zMin;
      const radius=Math.max(sizeX,sizeY,sizeZ)/2||1;
      orientationGrid.position.set(cx,yFloor-Math.max(sizeY*0.08,1e-4),cz);
      orientationGrid.scale.setScalar(Math.max(0.1,Math.max(sizeX,sizeZ)*0.15));
      const axes = scene.children.find(obj => obj.isAxesHelper);
      if (axes) { axes.position.set(cx,cy,cz); axes.scale.setScalar(Math.max(0.1,radius * 0.2)); }
      const viewDirection=new THREE.Vector3(0.6,0.35,0.8).normalize();
      const initialDistance=Math.max(1.5,radius*2);
      camera.position.set(cx+viewDirection.x*initialDistance,cy+viewDirection.y*initialDistance,cz+viewDirection.z*initialDistance);
      camera.lookAt(cx, cy, cz);
      camera.updateMatrixWorld(true);
      const cameraRight=new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
      const cameraUp=new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
      const tanHalfVertical=Math.tan(THREE.MathUtils.degToRad(camera.fov/2));
      const tanHalfHorizontal=tanHalfVertical*Math.max(0.1,viewport.clientWidth/Math.max(1,viewport.clientHeight));
      let fitDistance=0;
      for(const x of [xMin,xMax])for(const y of [yMin,yMax])for(const z of [zMin,zMax]){
        const offset=new THREE.Vector3(x-cx,y-cy,z-cz);
        fitDistance=Math.max(fitDistance,
          viewDirection.dot(offset)+Math.abs(cameraRight.dot(offset))/tanHalfHorizontal,
          viewDirection.dot(offset)+Math.abs(cameraUp.dot(offset))/tanHalfVertical);
      }
      const dist=Math.max(1.5,fitDistance*1.12);
      camera.position.set(cx+viewDirection.x*dist,cy+viewDirection.y*dist,cz+viewDirection.z*dist);
      camera.lookAt(cx,cy,cz);
      controls.target.set(cx, cy, cz);
      S.pivot=new THREE.Vector3(cx,cy,cz);
      controls.minDistance = Math.max(0.000001, radius * 0.0001);
      controls.maxDistance = Math.max(1000, radius * 1000);
      camera.near = Math.max(0.000001, radius * 0.000001);
      camera.far = Math.max(2000, radius * 2000);
      camera.updateProjectionMatrix();
      controls.update();
      console.log(`[Edit] Camera fitted — radius:${radius.toFixed(2)} center:(${cx.toFixed(2)},${cy.toFixed(2)},${cz.toFixed(2)})`);
    }
  } catch(e) { console.warn('[Edit] Camera fit failed:', e); }

  // Keep _fumocaCurrentRecord in sync for any load path (drag-drop, Open button, URL)
  const splatIdParam = new URLSearchParams(location.search).get('splatId');
  if (!window._fumocaCurrentRecord) {
    window._fumocaCurrentRecord = {
      id: splatIdParam || null,
      splat_url: S.splatSourceUrl || null,
      output_url: S.splatSourceUrl || null,
      title: file.name
    };
  }
  if (window._fumocaCurrentRecord?.id && window.FumocaMaster?.load) {
    window.FumocaMaster.load(window._fumocaCurrentRecord.id).catch(() => {});
  }

  // Run PLY validation and load camera positions
  try {
    if (window.FumocaPLYValidator && S.fileType === 'ply') {
      const report = window.FumocaPLYValidator.sceneReport(buf, file.name);
      S._plyReport = report;

      // Show validation result in status
      if (report.warnings.length > 0) {
        console.log(`%c[PLY] ${report.warnings.join(' · ')}`, 'color:#ffaa00');
      }
      if (report.recommendations.length > 0) {
        console.log(`%c[PLY] ${report.recommendations.join(' · ')}`, 'color:#c8ff00');
      }

      // Load camera positions into camera view panel
      if (report.cameras && report.cameras.length > 0 && window.FumocaCameraView) {
        window.FumocaCameraView.loadCameras(report.cameras);
        showToast('Cameras Loaded', `${report.cameras.length} capture positions found`, 'lime');
      }

      // Update scene quality indicator
      const scoreEl = document.getElementById('v60QualityScore');
      if (scoreEl) scoreEl.textContent = report.score;
    }
  } catch (e) { console.warn('[PLY Validate]', e); }

  // Show validation banner in drop zone
  try {
    const banner = document.getElementById('plyValidationBanner');
    if (banner && S._plyReport) {
      const r = S._plyReport;
      const lines = [];
      if (r.isGaussianSplat) lines.push('✅ Full NIF data — all tools available');
      else if (r.isPointCloud) lines.push('📍 Point cloud — colour editing available');
      if (!S.sourceColorAvailable) lines.push('⚠ No RGB source colors found — preview uses neutral gray; color cannot be recovered from this file.');
      if (r.hasCameras) lines.push(`📷 ${r.info?.cameraCount || 0} camera positions embedded`);
      r.warnings.forEach(w => lines.push(`⚠️ ${w}`));
      if (lines.length) {
        banner.innerHTML = lines.join('<br>');
        banner.style.display = 'block';
      }
    }
  } catch(e) { /* non-critical */ }

  // Update scene info panel with PLY details
  try {
    const infoEl = document.getElementById('v61SceneInfo');
    if (infoEl && S._plyReport) {
      const r = S._plyReport;
      const rows = [
        ['Points', r.info?.gaussianCount?.toLocaleString() || parsed.count.toLocaleString()],
        ['Format', r.info?.format || S.fileType.toUpperCase()],
        ['Has Colour', r.info?.hasColor ? '✅ Yes' : '❌ No'],
        ['Has Opacity', r.info?.hasOpacity ? '✅ Yes' : '⚠️ No'],
        ['Has Scale', r.info?.hasScale ? '✅ Yes' : '⚠️ No'],
        ['Cameras', r.hasCameras ? `📷 ${r.info?.cameraCount || 0} positions` : '—'],
        ['Scene', r.estimatedSize || '—'],
        ['Score', `${r.score}/100`],
      ];
      infoEl.innerHTML = rows.map(([k,v]) =>
        `<div style="display:flex;justify-content:space-between;padding:2px 0;border-bottom:1px solid rgba(255,255,255,.04);">
           <span style="opacity:.6;">${k}</span><span style="color:#fff;">${v}</span>
         </div>`
      ).join('');

      // Update camera count badge
      const badge = document.getElementById('camPosBadge');
      if (badge) badge.textContent = r.hasCameras ? (r.info?.cameraCount || 0) : 0;
    } else if (infoEl) {
      // PLY report not available (splat file)
      infoEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;padding:2px 0;">
          <span style="opacity:.6;">Points</span>
          <span>${parsed.count.toLocaleString()}</span>
        </div>
        <div style="display:flex;justify-content:space-between;padding:2px 0;">
          <span style="opacity:.6;">Format</span>
          <span>${S.fileType.toUpperCase()}</span>
        </div>`;
    }
  } catch(e) { /* non-critical */ }

  // Publish the actual file identity before notifying dependent modules.
  // This gives local/imported scenes a stable fallback identity even when a
  // renderer does not expose a CPU position buffer for geometry fingerprinting.
  window._fumocaLoadedFile = file;
  window._fumocaLoadedFormat = S.fileType;
  const localSceneId = [file.name, file.size, file.lastModified || 0].join(':');
  window._fumocaPrevSceneIdentity = window._fumocaSceneIdentity || null;
  window._fumocaSceneIdentity = localSceneId;
  window._fumocaSceneFromUrl = !!urlOverride;
  window.dispatchEvent(new CustomEvent('fumoca:fileLoaded', {
    detail: { count: parsed.count, file, format:S.fileType, sceneId:localSceneId }
  }));

  // Prefer Spark for original Gaussian data, with the existing renderer as fallback.
  setTimeout(async () => {
    const spark = window.FumocaSparkGaussian;
    const gr = window.FumocaGaussianRenderer;
    let sparkOn = false;
    if (spark && !S.gaussianSourceBytes && S.positions?.length && S.alive?.length && S.fileType === 'nif') {
      // NIFs without an embedded Gaussian PLY (and other Gaussian sources):
      // build one from the decoded Gaussians so Spark — the crisp renderer —
      // is used instead of the legacy point view.
      try {
        const all = Array.from({ length: S.alive.length }, (_, i) => i);
        S.gaussianSourceBytes = await _encodeGaussianPly(all).arrayBuffer();
        window._fumocaLastGaussianBytes = S.gaussianSourceBytes;
        S.isGaussianPly = true;
        S.gaussianSourceSynthesized = true;
      } catch (e) { console.warn('[FUMOCA] could not prepare Gaussian data for Spark', e); }
    }
    if (spark && S.gaussianSourceBytes) {
      try { sparkOn = await spark.enable(); } catch (e) { console.warn('[FUMOCA] Spark auto-enable failed', e); }
    }
    let legacyOn = false;
    if (!sparkOn && gr && !gr.isEnabled()) {
      try {
        gr.enable(false);
        legacyOn = !!gr.isEnabled?.();
        if (legacyOn) {
          rebuildGeometry();
          setTimeout(() => gr.playReveal?.(2400), 80);
        }
      } catch (e) { console.warn('[FUMOCA] Legacy fallback failed', e); }
    } else if (gr) {
      legacyOn = !!gr.isEnabled?.();
    }
    const ok = sparkOn || legacyOn;
    const lbl = document.getElementById('photorealLabel');
    const tog = document.getElementById('photorealToggle');
    const revRow = document.getElementById('revealRow');
    if (lbl) lbl.textContent = ok ? '✨ Photoreal: ON  ●' : '✨ Photoreal: OFF';
    if (tog) { tog.style.background=ok?'rgba(200,255,0,.1)':'rgba(255,255,255,.04)'; tog.style.borderColor=ok?'rgba(200,255,0,.4)':'rgba(255,255,255,.1)'; }
    if (revRow) revRow.style.display = (legacyOn && !sparkOn) ? 'flex' : 'none';
  }, 350);
  // The initial Gaussian reveal runs for 2.4s. Capture the comparison source
  // after it completes so the saved baseline contains the full scene.
  _compareCaptureTimer = setTimeout(_captureCompareBaseline, 2900);
}

// ─── GEOMETRY REBUILD ────────────────────────────────────────────────────────

function rebuildGeometry() {

  window.rebuildGeometry = rebuildGeometry; // keep window ref up to date
  if (S._lockFreeze) _enforceLayerLocks();   // locked layers never change
  // Invalidate hotspot point cloud cache so anchors use fresh edited positions
  if (window.FumocaHotspotProCache !== undefined) {
    window.FumocaHotspotProCache = false;
  }
  // Tell hotspot-pro to refresh its cache on next anchor pick
  const hsCache = window._fumocaHotspotPointCloudCache;
  if (hsCache) { hsCache.loaded = false; hsCache.url = ''; }
  if (!S.positions) return;
  const count = S.alive.length;
  // Bounding box for the environment-light gradient (computed once, not per-point)
  let envMinX=Infinity,envMinY=Infinity,envMinZ=Infinity,envMaxX=-Infinity,envMaxY=-Infinity,envMaxZ=-Infinity;
  const envLightingActive = (S.envAmbient!==1 || S.envKey || S.envFill || S.envRim);
  if (envLightingActive) {
    for (let i=0;i<count;i++) {
      if (!S.alive[i]) continue;
      const x=S.positions[i*3],y=S.positions[i*3+1],z=S.positions[i*3+2];
      if(x<envMinX)envMinX=x; if(x>envMaxX)envMaxX=x;
      if(y<envMinY)envMinY=y; if(y>envMaxY)envMaxY=y;
      if(z<envMinZ)envMinZ=z; if(z>envMaxZ)envMaxZ=z;
    }
  }
  const envCx=(envMinX+envMaxX)/2, envCy=(envMinY+envMaxY)/2, envCz=(envMinZ+envMaxZ)/2;
  const envRadius = Math.max(0.001, Math.sqrt((envMaxX-envMinX)**2+(envMaxY-envMinY)**2+(envMaxZ-envMinZ)**2)/2);
  const envLightDir = { x: 0.577, y: 0.577, z: 0.577 }; // fixed key-light axis (top-right-front)
  const envLightRgb = hexToRgb01(S.envColor||'#ffffff');
  const camPos = camera.position;

  const layerHidden = S.layerHidden || new Uint8Array(count);
  let alive = 0; for (let i = 0; i < count; i++) if (S.alive[i] && !layerHidden[i]) alive++;
  // Adaptive display stride (full point data kept for export/mesh; viewport draws subset)
  S._renderStride = alive > 280000 ? Math.ceil(alive / 220000) : 1;
  if (S._renderStride > 1) alive = Math.ceil(alive / S._renderStride);
  const pos = new Float32Array(alive * 3);
  const col = new Float32Array(alive * 3);
  const sizes = new Float32Array(alive);
  const sourceIndices = new Uint32Array(alive);
  // Per-point layer opacity — precomputed once, not per-point in the hot loop
  const pointLayerOpacity = (S.layers && S.layers.length)
    ? (() => { const o = new Float32Array(count).fill(1); S.layers.forEach(L => { if (L.opacity===undefined) return; for (let i=0;i<count;i++) if (L.mask[i]) o[i]=L.opacity; }); return o; })()
    : null;
  let idx = 0;
  let _strideCounter = 0;
  for (let i = 0; i < count; i++) {
    if (!S.alive[i] || layerHidden[i]) continue;
    if (S._renderStride > 1 && ((_strideCounter++) % S._renderStride) !== 0) continue;
    const glitch = S.glitchStrength / 100;
    const noise = Math.abs(Math.sin(i * 12.9898) * 43758.5453) % 1 - 0.5;
    pos[idx * 3] = S.positions[i * 3] + noise * glitch * 0.025;
    pos[idx * 3 + 1] = S.positions[i * 3 + 1];
    pos[idx * 3 + 2] = S.positions[i * 3 + 2] - noise * glitch * 0.025;
    const isSelected = S.selected[i];
    const pc = S.paintColors;
    const viewColors = S.lidarDisplayColors;
    let r = pc && pc[i * 3] >= 0 ? pc[i * 3] : (viewColors?.[i * 3] ?? S.colors[i * 3]);
    let g = pc && pc[i * 3 + 1] >= 0 ? pc[i * 3 + 1] : (viewColors?.[i * 3 + 1] ?? S.colors[i * 3 + 1]);
    let b = pc && pc[i * 3 + 2] >= 0 ? pc[i * 3 + 2] : (viewColors?.[i * 3 + 2] ?? S.colors[i * 3 + 2]);
    // apply color grade
    r = clamp(r * (1 + S.exposure / 100), 0, 1);
    g = clamp(g * (1 + S.exposure / 100), 0, 1);
    b = clamp(b * (1 + S.exposure / 100), 0, 1);
    // contrast — pivot around mid-gray, same curve drawToneCurve() already visualizes
    if (S.contrast) {
      const cf = 1 + (S.contrast / 100) * 1.5;
      r = clamp(0.5 + (r - 0.5) * cf, 0, 1);
      g = clamp(0.5 + (g - 0.5) * cf, 0, 1);
      b = clamp(0.5 + (b - 0.5) * cf, 0, 1);
    }
    if (S.curvePoints) {
      const master=S.curvePoints.master;
      r=applyToneCurveValue(r,master);g=applyToneCurveValue(g,master);b=applyToneCurveValue(b,master);
      r=applyToneCurveValue(r,S.curvePoints.red);g=applyToneCurveValue(g,S.curvePoints.green);b=applyToneCurveValue(b,S.curvePoints.blue);
    }
    // highlights / shadows — tonal-range-selective brightness, weighted by
    // how far this pixel's luminance sits into the highlight/shadow range
    if (S.highlights || S.shadows || S.whites || S.blacks) {
      const lumHS = 0.299*r + 0.587*g + 0.114*b;
      let adj = 0;
      if (S.highlights) adj += (S.highlights/100) * Math.max(0, (lumHS-0.5)*2) * 0.4;
      if (S.shadows)    adj += (S.shadows/100)    * Math.max(0, (0.5-lumHS)*2) * 0.4;
      if (S.whites)     adj += (S.whites/100)     * Math.max(0, (lumHS-0.75)*4) * 0.5;
      if (S.blacks)     adj += (S.blacks/100)     * Math.max(0, (0.25-lumHS)*4) * 0.5;
      r = clamp(r + adj, 0, 1); g = clamp(g + adj, 0, 1); b = clamp(b + adj, 0, 1);
    }
    // saturation
    if (S.saturation !== 0) {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const f = 1 + S.saturation / 100;
      r = clamp(lum + (r - lum) * f, 0, 1);
      g = clamp(lum + (g - lum) * f, 0, 1);
      b = clamp(lum + (b - lum) * f, 0, 1);
    }
    // vibrance — like saturation but tapers off for pixels already highly
    // saturated, so it lifts muted colors without blowing out vivid ones
    if (S.vibrance) {
      const mx=Math.max(r,g,b), mn=Math.min(r,g,b), currentSat=mx-mn;
      const vf = 1 + (S.vibrance/100) * (1 - currentSat);
      const lumV = 0.299*r + 0.587*g + 0.114*b;
      r = clamp(lumV + (r-lumV)*vf, 0, 1);
      g = clamp(lumV + (g-lumV)*vf, 0, 1);
      b = clamp(lumV + (b-lumV)*vf, 0, 1);
    }
    // temperature
    if (S.temperature > 0) { r = clamp(r + S.temperature / 400, 0, 1); b = clamp(b - S.temperature / 400, 0, 1); }
    else if (S.temperature < 0) { b = clamp(b - S.temperature / 400, 0, 1); r = clamp(r + S.temperature / 400, 0, 1); }
    // tint — green/magenta axis
    if (S.tint) { g = clamp(g - S.tint/400, 0, 1); r = clamp(r + S.tint/800, 0, 1); b = clamp(b + S.tint/800, 0, 1); }
    // global hue rotation
    if (S.hueShift) {
      const hh = (rgbToHue(r,g,b) + S.hueShift + 360) % 360;
      const lumHue = 0.299*r+0.587*g+0.114*b;
      const mx=Math.max(r,g,b), mn=Math.min(r,g,b), sat = mx===0 ? 0 : (mx-mn)/mx;
      const c = (1-Math.abs(2*lumHue-1))*sat, x2 = c*(1-Math.abs((hh/60)%2-1)), m = lumHue-c/2;
      let rr,gg,bb;
      if (hh<60){rr=c;gg=x2;bb=0;} else if (hh<120){rr=x2;gg=c;bb=0;} else if (hh<180){rr=0;gg=c;bb=x2;}
      else if (hh<240){rr=0;gg=x2;bb=c;} else if (hh<300){rr=x2;gg=0;bb=c;} else {rr=c;gg=0;bb=x2;}
      r=clamp(rr+m,0,1); g=clamp(gg+m,0,1); b=clamp(bb+m,0,1);
    }
    // HSL — per-hue-range saturation (Reds/Oranges/Yellows/Greens/Blues/Purples)
    if (S.hsl && (S.hsl.red||S.hsl.orange||S.hsl.yellow||S.hsl.green||S.hsl.blue||S.hsl.purple)) {
      const hue = rgbToHue(r,g,b);
      const w = hueWeights(hue);
      let hslAdjust = 0;
      for (const k in HSL_ANCHORS) hslAdjust += (S.hsl[k]/100) * w[k];
      if (hslAdjust !== 0) {
        if (S.hslMode === 'hue') {
          const lum = 0.299*r + 0.587*g + 0.114*b;
          const sat = Math.max(r,g,b) - Math.min(r,g,b);
          [r,g,b] = hueToRgb((hue + hslAdjust * 90 + 360) % 360, sat, lum);
        } else if (S.hslMode === 'lum') {
          const lift = hslAdjust * 0.35;
          r = clamp(r + lift, 0, 1); g = clamp(g + lift, 0, 1); b = clamp(b + lift, 0, 1);
        } else {
          const lum = 0.299*r + 0.587*g + 0.114*b;
          const factor = clamp(1 + hslAdjust, 0, 2.5);
          r = clamp(lum + (r-lum)*factor, 0, 1);
          g = clamp(lum + (g-lum)*factor, 0, 1);
          b = clamp(lum + (b-lum)*factor, 0, 1);
        }
      }
    }
    if (S.scanStrength) {
      const stripe = Math.max(0, Math.sin(S.positions[i * 3 + 1] * 90));
      const factor = 1 - (S.scanStrength / 100) * (0.08 + stripe * 0.12);
      r *= factor; g *= factor; b *= factor;
    }
    if (isSelected) { r = clamp(r * 0.5 + 0.4, 0, 1); g = clamp(g * 0.5 + 0.7, 0, 1); b = clamp(b * 0.5 + 1.0, 0, 1); }
    if (envLightingActive) {
      const nx=(S.positions[i*3]-envCx)/envRadius, ny=(S.positions[i*3+1]-envCy)/envRadius, nz=(S.positions[i*3+2]-envCz)/envRadius;
      const keyDot = Math.max(0, nx*envLightDir.x + ny*envLightDir.y + nz*envLightDir.z);
      let lightMul = S.envAmbient + S.envKey*keyDot + S.envFill*(1-keyDot)*0.5;
      // Rim: brighten points whose outward normal direction (approximated by
      // position relative to center) faces away from the camera — the
      // classic "edge glow" look, without needing true surface normals.
      if (S.envRim) {
        const toCam = { x: camPos.x-S.positions[i*3], y: camPos.y-S.positions[i*3+1], z: camPos.z-S.positions[i*3+2] };
        const toCamLen = Math.sqrt(toCam.x**2+toCam.y**2+toCam.z**2) || 1;
        const facingAway = 1 - Math.max(0, (nx*toCam.x+ny*toCam.y+nz*toCam.z)/toCamLen);
        lightMul += S.envRim * facingAway * 0.6;
      }
      r = clamp(r*lightMul*envLightRgb[0] + (lightMul-1)*0.02*envLightRgb[0], 0, 1.5);
      g = clamp(g*lightMul*envLightRgb[1] + (lightMul-1)*0.02*envLightRgb[1], 0, 1.5);
      b = clamp(b*lightMul*envLightRgb[2] + (lightMul-1)*0.02*envLightRgb[2], 0, 1.5);
    }
    const layerOp = pointLayerOpacity ? pointLayerOpacity[i] : 1;
    col[idx * 3] = r * S.brightness * layerOp; col[idx * 3 + 1] = g * S.brightness * layerOp; col[idx * 3 + 2] = b * S.brightness * layerOp;
    sizes[idx] = (S.scale[i] || 0.01) * S.ptScale * 80;
    sourceIndices[idx] = i;
    idx++;
  }
  if (S.geometry) S.geometry.dispose();

  let geo;
  // Use Gaussian renderer geometry (with per-point opacity + selected attrs) when enabled
  if (window.FumocaGaussianRenderer?.isEnabled()) {
    const gr = window.FumocaGaussianRenderer;
    geo = gr.getSortIndices()
      ? gr.buildSortedGeometry(S, gr.getSortIndices(), camera)
      : gr.buildGeometry(S, camera);
    if (!geo) {
      // Fallback to standard geometry
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color',    new THREE.BufferAttribute(col, 3));
      geo.setAttribute('size',     new THREE.BufferAttribute(sizes, 1));
      geo.setAttribute('sourceIndex', new THREE.BufferAttribute(sourceIndices,1));
    }
  } else {
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color',    new THREE.BufferAttribute(col, 3));
    geo.setAttribute('size',     new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('sourceIndex', new THREE.BufferAttribute(sourceIndices,1));
  }

  S.geometry = geo;
  if (S.points) { scene.remove(S.points); S.points.geometry.dispose(); }
  const mat = buildMaterial();
  S.points = new THREE.Points(geo, mat);
  scene.add(S.points);
  // Spark is the visible Gaussian surface; keep the editor point cloud hidden and
  // mirror selection/deletion/position changes into Spark after every rebuild.
  if (window.FumocaSparkGaussian?.isEnabled()) {
    window.FumocaSparkGaussian.refreshEditorState(S);
  }
  refreshTransformSourceMap();
  if (window.FumocaGaussianRenderer?.isEnabled()) _requestGaussianDepthSort();
  updateStats();
  _updateViewportBounds();
  _syncViewportHud();
  renderMeasurementOverlay();
}

function _requestGaussianDepthSort() {
  const gr = window.FumocaGaussianRenderer;
  if (!gr?.isEnabled() || !S?.positions || !S.alive || S.alive.length < 2) return;
  const eye = [camera.position.x, camera.position.y, camera.position.z];
  const directionVector = camera.getWorldDirection(new THREE.Vector3());
  const direction = [directionVector.x, directionVector.y, directionVector.z];
  gr.requestDepthSort(S.positions, S.alive.length, eye, indices => {
    if (!S.points || !gr.isEnabled()) return;
    const sorted = gr.buildSortedGeometry(S, indices, camera);
    const previous = S.points.geometry;
    S.points.geometry = sorted; S.geometry = sorted;
    previous?.dispose();
    refreshTransformSourceMap();
    if (S.shCoefficients) gr.updateViewColors(S, camera);
  }, 5, direction);
}

function buildMaterial() {
  // Photoreal Gaussian shader mode
  if (window.FumocaGaussianRenderer?.isEnabled()) {
    return window.FumocaGaussianRenderer.buildMaterial(S.ptScale, S.brightness);
  }

  const dm = S.displayMode;
  if (dm === 'blob') {
    return new THREE.PointsMaterial({
      vertexColors: true, sizeAttenuation: true,
      size: 0.05 * S.ptScale,
      transparent: true, opacity: 0.85,
      map: buildBlobTexture(1 - S.blobSoftness * 0.7),
      alphaTest: 0.01, depthWrite: false, blending: THREE.NormalBlending
    });
  } else if (dm === 'dot') {
    return new THREE.PointsMaterial({ vertexColors: true, sizeAttenuation: false, size: 2.5 * S.ptScale, transparent: true, opacity: 0.9, depthWrite: false });
  } else if (dm === 'color') {
    return new THREE.PointsMaterial({ vertexColors: true, sizeAttenuation: true, size: 0.04 * S.ptScale, transparent: true, opacity: 0.9, depthWrite: false });
  } else if (dm === 'opacity') {
    return new THREE.PointsMaterial({ color: 0x88aaff, sizeAttenuation: false, size: 2, transparent: true, opacity: 0.7, depthWrite: false });
  } else if (dm === 'scale') {
    return new THREE.PointsMaterial({ color: 0xffaa44, sizeAttenuation: true, size: 0.03 * S.ptScale, transparent: true, opacity: 0.8, depthWrite: false });
  } else {
    return new THREE.PointsMaterial({
      vertexColors: true, sizeAttenuation: true, size: 0.04 * S.ptScale,
      transparent: true, opacity: 0.9,
      map: buildBlobTexture(0.5),
      alphaTest: 0.005, depthWrite: false, blending: THREE.AdditiveBlending
    });
  }
}

const _blobTexCache = {};
function buildBlobTexture(sharpness = 0.5) {
  const key = sharpness.toFixed(2);
  if (_blobTexCache[key]) return _blobTexCache[key];
  const size = 128; const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const center = size / 2;
  const grd = ctx.createRadialGradient(center, center, 0, center, center, center);
  const falloffStart = clamp(sharpness * 0.6, 0.05, 0.85);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(falloffStart, 'rgba(255,255,255,0.85)');
  grd.addColorStop(0.85, 'rgba(255,255,255,0.15)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  _blobTexCache[key] = tex;
  return tex;
}

// ─── STATS ──────────────────────────────────────────────────────────────────
function updateStats() {
  if (!S.alive) return;
  const total = S.alive.length;
  let alive = 0, sel = 0;
  for (let i = 0; i < total; i++) { if (S.alive[i]) alive++; if (S.selected[i]) sel++; }
  $('statTotal').textContent = fmt(total);
  $('statAlive').textContent = fmt(alive);
  $('statDeleted').textContent = fmt(total - alive);
  $('statSel').textContent = fmt(sel);
  $('selCount').textContent = fmt(sel);
  _syncViewportHud();
}

// ─── HISTORY ────────────────────────────────────────────────────────────────
function pushHistory(label) {
  // Most Studio operations call this immediately before mutating authored data.
  // Close the previous gesture now, then hold a single pending label for this one.
  flushPendingUnifiedHistory();
  studioEditHistory.syncBaseline();
  _pendingUnifiedHistory = { label: String(label || 'Edit'), coalesceKey: null };
  updateHistoryBtns();
}
function undo() {
  if (_pendingUnifiedHistory && !flushPendingUnifiedHistory() && _pendingUnifiedHistory) return;
  if (!studioEditHistory.undo()) return;
  setStatus('Undone', 'ok');
}
function redo() {
  if (!studioEditHistory.redo()) return;
  setStatus('Redone', 'ok');
}
function updateHistoryBtns() {
  const state = studioEditHistory.state();
  $('undoBtn').disabled = !state.canUndo && !_pendingUnifiedHistory;
  $('redoBtn').disabled = !state.canRedo;
}
window.beginStudioHistory = label => pushHistory(label);
window.commitStudioHistory = () => flushPendingUnifiedHistory();
window.syncStudioDocumentModelFromMesh = () => {
  if (Array.isArray(S.nifMeshComponents) && S.documentModel) {
    S.documentModel = syncDocumentComponentsFromMesh(S.documentModel, S.nifMeshComponents, S.activeMeshComponentId);
  }
  return S.documentModel || null;
};
window.commitStudioPatch = (label, options) => {
  if (_pendingUnifiedHistory) throw new Error('Cannot commit a scoped patch while a full-snapshot edit is pending');
  const applyPatch = options?.applyPatch;
  if (typeof applyPatch !== 'function') throw new TypeError('A scoped patch requires applyPatch');
  window.syncStudioDocumentModelFromMesh();
  return studioEditHistory.commitPatch(label, {
    ...options,
    applyPatch: (patch, context) => {
      const result = applyPatch(patch, context);
      if (result && typeof result.then === 'function') throw new TypeError('Studio history patches must be synchronous');
      if (Array.isArray(S.nifMeshComponents) && S.documentModel) {
        S.documentModel = syncDocumentComponentsFromMesh(S.documentModel, S.nifMeshComponents, S.activeMeshComponentId);
      }
      window.refreshStudioMeshDerivedState?.();
      return result;
    },
  });
};
window.cancelStudioHistory = () => {
  if (!_pendingUnifiedHistory) return false;
  try {
    studioEditHistory.cancelPending();
    _pendingUnifiedHistory = null;
    updateHistoryBtns();
    return true;
  } catch (error) {
    // Keep the pending marker so the user can retry recovery; the journal
    // has already attempted to restore the pre-cancel scene on failure.
    console.error('[Studio history] Could not cancel pending edit:', error);
    setStatus('Could not safely cancel this edit. The scene was preserved; retry or reload before continuing.', 'error');
    updateHistoryBtns();
    return false;
  }
};

// ─── SELECTION ──────────────────────────────────────────────────────────────
function clearSelection() { if (S.selected) S.selected.fill(0); rebuildGeometry(); syncTransformGizmo(); selectedPointCount(); }
// Invert for splats. Selection tools pick the front surface you can see, so a
// plain flip also grabbed the part's own back and inside. Here the part is
// taken through its depth: splats behind the selected surface (within the
// part's size) stay with it, and everything else is selected.
// Shift+Invert does a plain flip.
function invertSelection(e) {
  if (!S.alive) return;
  pushHistory('invert selection');
  const n = S.alive.length, sel = [];
  for (let i = 0; i < n; i++) if (S.alive[i] && S.selected[i] && !S.layerHidden?.[i]) sel.push(i);
  if (e?.shiftKey || !sel.length || !window.camera) {
    for (let i = 0; i < n; i++) if (S.alive[i] && !S.layerHidden?.[i]) S.selected[i] ^= 1;
  } else {
    const vp = document.getElementById('viewport'), W = vp.clientWidth || 1, H = vp.clientHeight || 1;
    camera.updateMatrixWorld(true);
    const V = camera.matrixWorldInverse.elements, Pm = camera.projectionMatrix.elements, CELL = 6;
    const proj = (i) => {
      const x = S.positions[i * 3], y = S.positions[i * 3 + 1], z = S.positions[i * 3 + 2];
      const vx = V[0] * x + V[4] * y + V[8] * z + V[12], vy = V[1] * x + V[5] * y + V[9] * z + V[13], vz = V[2] * x + V[6] * y + V[10] * z + V[14];
      if (vz >= 0) return null;
      const cx = Pm[0] * vx + Pm[4] * vy + Pm[8] * vz + Pm[12], cy = Pm[1] * vx + Pm[5] * vy + Pm[9] * vz + Pm[13], cw = Pm[3] * vx + Pm[7] * vy + Pm[11] * vz + Pm[15];
      return { cx: Math.floor((cx / cw * 0.5 + 0.5) * W / CELL), cy: Math.floor((-cy / cw * 0.5 + 0.5) * H / CELL), d: -vz };
    };
    // the part's size (robust) and its front depth per screen cell (dilated by one cell)
    const ext = [0, 1, 2].map(k => { const v = sel.filter((_, j) => j % Math.max(1, Math.floor(sel.length / 20000)) === 0).map(i => S.positions[i * 3 + k]).sort((a, b) => a - b); return v[Math.floor(v.length * 0.98)] - v[Math.floor(v.length * 0.02)]; });
    const size = Math.max(...ext, 1e-6);
    const front = new Map(), key = (x, y) => x * 100003 + y;
    for (const i of sel) {
      const p = proj(i); if (!p) continue;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const k = key(p.cx + dx, p.cy + dy), f = front.get(k);
        if (f === undefined || p.d < f) front.set(k, p.d);
      }
    }
    let kept = 0;
    for (let i = 0; i < n; i++) {
      if (!S.alive[i] || S.layerHidden?.[i]) continue;
      if (S.selected[i]) { S.selected[i] = 0; continue; }
      const p = proj(i), f = p && front.get(key(p.cx, p.cy));
      if (f !== undefined && f !== null && p.d >= f - size * 0.05 && p.d <= f + size) { kept++; continue; }   // the part's hidden side
      S.selected[i] = 1;
    }
    setStatus(`Selected everything around your part (kept ${fmt(kept)} splats of its hidden side with it). Shift+Invert flips plainly.`, 'ok');
  }
  rebuildGeometry(); syncTransformGizmo(); selectedPointCount();
}
function deleteSelected() {
  if (!S.alive) return;
  pushHistory('delete');
  let del = 0;
  let left = 0;
  for (let i = 0; i < S.alive.length; i++) if (S.selected[i] && S.alive[i]) { S.alive[i] = 0; S.selected[i] = 0; del++; } else if (S.alive[i]) left++;
  rebuildGeometry(); _refreshSceneReference(true); setStatus(`Deleted ${fmt(del)} points`, 'ok');
  // a crop (most of the scan gone): bring what's left into view
  if (left && del > left * 1.5) { try { frameSplats({ selectedOnly: false }); } catch (_) {} }
  showToast('Deleted', `${fmt(del)} points removed`);
}

function selectSubjectAtScreen(x, y, radius = 28) {
  if (!S.positions || !S.alive?.length) return false;
  const vp = document.getElementById('viewport');
  const W = vp.clientWidth, H = vp.clientHeight;
  const ndc = new THREE.Vector3();
  let best = -1, bestDist = radius * radius, bestDepth = Infinity;
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i] || S.layerHidden?.[i]) continue;
    ndc.set(S.positions[i*3], S.positions[i*3+1], S.positions[i*3+2]).project(camera);
    if (ndc.z < -1 || ndc.z > 1) continue;
    const sx = (ndc.x * 0.5 + 0.5) * W;
    const sy = (-ndc.y * 0.5 + 0.5) * H;
    const dx = sx - x, dy = sy - y, dist = dx*dx + dy*dy;
    if (dist < bestDist || (dist === bestDist && ndc.z < bestDepth)) {
      best = i; bestDist = dist; bestDepth = ndc.z;
    }
  }
  if (best < 0) return false;

  // Hit in a layer → that subject. Else whole live cloud (single PLY has no layers).
  const layer = (S.layers || []).find(L => L.visible !== false && L.mask?.[best]);
  if (layer?.locked) { setStatus(`${layer.name} is locked — unlock it in Layers to move it`, 'warn'); return true; }
  S.selected.fill(0);
  if (layer) {
    S.activeLayerId = layer.id;
    for (let i = 0; i < S.selected.length; i++) {
      if (S.alive[i] && layer.mask[i] && !S.layerHidden?.[i]) S.selected[i] = 1;
    }
  } else {
    S.activeLayerId = null;
    for (let i = 0; i < S.selected.length; i++) {
      if (S.alive[i] && !S.layerHidden?.[i]) S.selected[i] = 1;
    }
  }
  renderLayers();
  rebuildGeometry();
  refreshTransformSourceMap();
  syncTransformGizmo();
  setStatus(`Selected subject (${fmt(selectedPointCount())} points)`, 'ok');
  return true;
}

// Selection is depth-aware: only the front visible layer in each small
// screen cell is selected. Shift adds another camera view; Alt subtracts.
function selectVisibleRegion(contains, bounds = null, surfaceCache = null) {
  const vp = document.getElementById('viewport');
  const W = vp.clientWidth, H = vp.clientHeight;
  camera.updateMatrixWorld(true);
  const view = new THREE.Vector3(), projected = new THREE.Vector3();
  const focalPx = H / (2 * Math.tan((camera.fov || 50) * Math.PI / 360));
  return selectVisibleScreenPoints({
    count: S.alive.length,
    isAlive: i => !!S.alive[i] && !S.layerHidden?.[i],
    project: i => {
      const x = S.positions[i * 3], y = S.positions[i * 3 + 1], z = S.positions[i * 3 + 2];
      view.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
      projected.set(x, y, z).project(camera);
      const depth = -view.z;
      return {
        x: (projected.x * 0.5 + 0.5) * W,
        y: (-projected.y * 0.5 + 0.5) * H,
        depth,
        visible: depth > 0 && projected.z >= -1 && projected.z <= 1
      };
    },
    contains,
    cellSize: 4,
    // a splat surface has thickness: 2.5 % of the distance keeps the whole skin
    depthTolerance: 0.025,
    isOccluder: i => (S.opacity?.[i] ?? 1) >= 0.35,
    // the visible surface: where the splats stacked front to back become half solid
    alpha: i => S.opacity?.[i] ?? 1,
    bounds,
    surfaceCache,
    // each solid splat blocks what's behind its whole footprint, so the far
    // side of an object can't leak through gaps between front splat centres
    width: W, height: H,
    radius: (i, p) => {
      const s = S.scale?.[i]; if (!(s > 0)) return 0;
      return Math.min(24, s * 1.5 * focalPx / p.depth);
    }
  });
}

function applyVisibleSelection(indices, { additive = false, subtract = false, label = 'selection' } = {}) {
  pushHistory(label);
  if (!additive && !subtract) clearSelection();
  for (const i of indices) S.selected[i] = subtract ? 0 : 1;
  rebuildGeometry();
  syncTransformGizmo();
  const selectedTotal = selectedPointCount();
  window.dispatchEvent(new CustomEvent('fumoca:selectionChanged', { detail: { count: selectedTotal, changed: indices.length } }));
  setStatus(`${subtract ? 'Removed' : 'Selected'} ${fmt(indices.length)} visible points · ${fmt(selectedTotal)} total selected`);
}

// ── Cut out from several angles (carving): each box / lasso keeps only what's inside it,
// through the whole scan, front and back. Two or three angles give the object's own shape,
// whatever its colours — a silver car on a grey road, a black shoe on a dark floor.
function _throughIndices(contains) {
  const vp = document.getElementById('viewport'), W = vp.clientWidth, H = vp.clientHeight, v = new THREE.Vector3(), out = [];
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i] || S.layerHidden?.[i]) continue;
    v.set(S.positions[i * 3], S.positions[i * 3 + 1], S.positions[i * 3 + 2]);
    if (S.points) v.applyMatrix4(S.points.matrixWorld);
    v.project(camera);
    if (v.z < -1 || v.z > 1) continue;
    if (contains((v.x * 0.5 + 0.5) * W, (-v.y * 0.5 + 0.5) * H)) out.push(i);
  }
  return out;
}
function _carveWith(contains) {
  const inside = _throughIndices(contains);
  pushHistory(S._carve.n ? 'cut out: another angle' : 'cut out: first angle');
  if (!S._carve.n) { S.selected.fill(0); for (const i of inside) S.selected[i] = 1; }
  else { const keep = new Uint8Array(S.selected.length); for (const i of inside) keep[i] = 1; for (let i = 0; i < S.selected.length; i++) if (S.selected[i] && !keep[i]) S.selected[i] = 0; }
  S._carve.n++;
  rebuildGeometry(); syncTransformGizmo();
  const total = selectedPointCount();
  window.dispatchEvent(new CustomEvent('fumoca:selectionChanged', { detail: { count: total, changed: inside.length } }));
  window.dispatchEvent(new CustomEvent('fumoca:carveStep', { detail: { n: S._carve.n, count: total } }));
  setStatus(`Cut out, angle ${S._carve.n}: ${fmt(total)} splats kept. Turn the view and draw round it again, or press Done.`, 'ok');
}
window.FumocaCarve = {
  start() { S._carve = { n: 0 }; setMode('lasso'); setStatus('Cut out: draw round the object (lasso or box). Then turn the view and draw round it again — 2 or 3 angles.', 'ok'); },
  stop() { const n = S._carve?.n || 0; S._carve = null; return n; },
  get active() { return !!S._carve; },
};
function selectByBox(x0, y0, x1, y1, options = {}) {
  if (!S.positions || !S.alive) return;
  if (S._carve && !options.through) { const l = Math.min(x0, x1), r = Math.max(x0, x1), t = Math.min(y0, y1), b = Math.max(y0, y1); _carveWith((x, y) => x >= l && x <= r && y >= t && y <= b); return; }
  const left = Math.min(x0, x1), right = Math.max(x0, x1);
  const top = Math.min(y0, y1), bottom = Math.max(y0, y1);
  let indices;
  if (options.through) {
    // Scene crop is intentionally a through-selection: preserve every point
    // projected into the rectangle, including hidden/back-side geometry.
    const vp = document.getElementById('viewport');
    const W = vp.clientWidth, H = vp.clientHeight;
    const projected = new THREE.Vector3();
    indices = [];
    for (let i = 0; i < S.alive.length; i++) {
      if (!S.alive[i] || S.layerHidden?.[i]) continue;
      projected.set(S.positions[i * 3], S.positions[i * 3 + 1], S.positions[i * 3 + 2]).project(camera);
      if (projected.z < -1 || projected.z > 1) continue;
      const x = (projected.x * 0.5 + 0.5) * W;
      const y = (-projected.y * 0.5 + 0.5) * H;
      if (x >= left && x <= right && y >= top && y <= bottom) indices.push(i);
    }
  } else {
    indices = selectVisibleRegion((x, y) => x >= left && x <= right && y >= top && y <= bottom);
  }
  applyVisibleSelection(indices, { ...options, label: 'box select' });
}

function selectByLasso(pts, options = {}) {
  if (!S.positions || !S.alive || pts.length < 3) return;
  function inPoly(px, py) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  if (S._carve) { _carveWith(inPoly); return; }
  const indices = selectVisibleRegion(inPoly);
  applyVisibleSelection(indices, { ...options, label: 'lasso select' });
}

function applyBrush(cx, cy) {
  if (!S.positions) return;
  const vp = document.getElementById('viewport');
  const W = vp.clientWidth, H = vp.clientHeight;
  const r2 = S.brushSize * S.brushSize;
  if (S.mode === 'fill') {
    if (window.FumocaGapFill?.fillStroke) {
      const n = window.FumocaGapFill.fillStroke(cx, cy, W, H, Math.max(S.brushSize || 28, 16));
      if (!n) {
        // soft fallback: still try once with larger brush
        window.FumocaGapFill.fillStroke(cx, cy, W, H, Math.max((S.brushSize || 28) * 1.5, 24));
      }
    } else {
      setStatus('Fill engine not loaded — hard-refresh (Ctrl+Shift+R)', 'warn');
    }
    return;
  }
  if (S.mode === 'smear') {
    if (!S.paintColors) S.paintColors = S.colors.slice();
    let ar=0,ag=0,ab=0,n=0;
    const p=new THREE.Vector3();
    for(let i=0;i<S.alive.length;i++) if(S.alive[i]) {
      p.set(S.positions[i*3],S.positions[i*3+1],S.positions[i*3+2]).project(camera);
      const dx=(p.x*.5+.5)*W-cx,dy=(-p.y*.5+.5)*H-cy;
      if(dx*dx+dy*dy<=r2){ar+=S.paintColors[i*3];ag+=S.paintColors[i*3+1];ab+=S.paintColors[i*3+2];n++;}
    }
    if(n) { ar/=n;ag/=n;ab/=n; for(let i=0;i<S.alive.length;i++) if(S.alive[i]) {
      p.set(S.positions[i*3],S.positions[i*3+1],S.positions[i*3+2]).project(camera);
      const dx=(p.x*.5+.5)*W-cx,dy=(-p.y*.5+.5)*H-cy;
      if(dx*dx+dy*dy<=r2) { S.paintColors[i*3]=S.paintColors[i*3]*.65+ar*.35;S.paintColors[i*3+1]=S.paintColors[i*3+1]*.65+ag*.35;S.paintColors[i*3+2]=S.paintColors[i*3+2]*.65+ab*.35; }
    }}
    rebuildGeometry(); return;
  }
  // Screen-space brushes otherwise hit every point along the camera ray,
  // painting the far side of thin shells and making color bleed through.
  let paintFrontDepth = Infinity;
  let paintDepthTolerance = 0;
  if (S.mode === 'paint') {
    const viewPoint = new THREE.Vector3();
    for (let i = 0; i < S.alive.length; i++) {
      if (!S.alive[i]) continue;
      viewPoint.set(S.positions[i*3], S.positions[i*3+1], S.positions[i*3+2]);
      const depth = -viewPoint.applyMatrix4(camera.matrixWorldInverse).z;
      viewPoint.set(S.positions[i*3], S.positions[i*3+1], S.positions[i*3+2]).project(camera);
      const sx = (viewPoint.x * 0.5 + 0.5) * W, sy = (-viewPoint.y * 0.5 + 0.5) * H;
      const dx = sx - cx, dy = sy - cy;
      if (dx*dx + dy*dy <= r2 && depth > 0 && depth < paintFrontDepth) paintFrontDepth = depth;
    }
    if (Number.isFinite(paintFrontDepth)) {
      const worldPerPixel = 2 * paintFrontDepth * Math.tan(THREE.MathUtils.degToRad(camera.fov/2)) / Math.max(1,H);
      paintDepthTolerance = Math.max(worldPerPixel * S.brushSize * 0.28, 1e-4);
    }
  }
  if (S.mode === 'brush-select' || S.mode === 'brush-erase') {
    // Only what you can see under the brush — not the back of the object behind it.
    // One surface per stroke (reset when the stroke starts), so repeated dabs don't dig in.
    if (!S._strokeSurface) S._strokeSurface = new Map();
    const hits = selectVisibleRegion((x, y) => { const dx = x - cx, dy = y - cy; return dx * dx + dy * dy <= r2; }, { x0: cx - S.brushSize, y0: cy - S.brushSize, x1: cx + S.brushSize, y1: cy + S.brushSize }, S._strokeSurface);
    if (S.mode === 'brush-erase') for (const i of hits) { S.alive[i] = 0; S.selected[i] = 0; }
    else for (const i of hits) S.selected[i] = 1;
    rebuildGeometry();
    return;
  }
  const proj = new THREE.Vector3();
  const viewDepthPoint = new THREE.Vector3();
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i]) continue;
    proj.set(S.positions[i * 3], S.positions[i * 3 + 1], S.positions[i * 3 + 2]).project(camera);
    const sx = (proj.x * 0.5 + 0.5) * W, sy = (-proj.y * 0.5 + 0.5) * H;
    const dx = sx - cx, dy = sy - cy;
    if (dx * dx + dy * dy <= r2) {
      if (S.mode === 'brush-erase') { S.alive[i] = 0; S.selected[i] = 0; }
      else if (S.mode === 'brush-select' || S.mode === 'sphere') { S.selected[i] = 1; }
      else if (S.mode === 'paint') {
        const depth = -viewDepthPoint.set(S.positions[i*3], S.positions[i*3+1], S.positions[i*3+2]).applyMatrix4(camera.matrixWorldInverse).z;
        if (depth > paintFrontDepth + paintDepthTolerance) continue;
        const pc = S.activePaintColor;
        S.paintColors[i * 3] = pc[0]; S.paintColors[i * 3 + 1] = pc[1]; S.paintColors[i * 3 + 2] = pc[2];
      }
    }
  }
  rebuildGeometry();
}

function transformSelection(mode, dx, dy, redraw = true) {
  if (!S.positions || !S.alive) return;
  // Fixed pivot + start positions for the whole gesture (absolute apply — no snap-back)
  if (!_xformPivot || !_xformIndices?.length) {
    const indices = [];
    let cx = 0, cy = 0, cz = 0;
    const hasSel = selectedPointCount() > 0;
    for (let i = 0; i < S.alive.length; i++) {
      if (!S.alive[i]) continue;
      if (hasSel && !(S.selected && S.selected[i])) continue;
      indices.push(i);
      cx += S.positions[i * 3]; cy += S.positions[i * 3 + 1]; cz += S.positions[i * 3 + 2];
    }
    if (!indices.length) return;
    _xformIndices = indices;
    _xformPivot = new THREE.Vector3(cx / indices.length, cy / indices.length, cz / indices.length);
    _xformStartPos = new Float32Array(indices.length * 3);
    _xformStartScale = S.scale ? new Float32Array(indices.length) : null;
    _xformStartScaleXYZ = S.scaleXYZ ? new Float32Array(indices.length * 3) : null;
    _xformStartRot = S.rotation ? new Float32Array(indices.length * 4) : null;
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      _xformStartPos[k * 3] = S.positions[i * 3];
      _xformStartPos[k * 3 + 1] = S.positions[i * 3 + 1];
      _xformStartPos[k * 3 + 2] = S.positions[i * 3 + 2];
      if (_xformStartScale) _xformStartScale[k] = S.scale[i];
      if (_xformStartScaleXYZ) {
        _xformStartScaleXYZ[k * 3] = S.scaleXYZ[i * 3];
        _xformStartScaleXYZ[k * 3 + 1] = S.scaleXYZ[i * 3 + 1];
        _xformStartScaleXYZ[k * 3 + 2] = S.scaleXYZ[i * 3 + 2];
      }
      if (_xformStartRot) {
        _xformStartRot[k * 4] = S.rotation[i * 4];
        _xformStartRot[k * 4 + 1] = S.rotation[i * 4 + 1];
        _xformStartRot[k * 4 + 2] = S.rotation[i * 4 + 2];
        _xformStartRot[k * 4 + 3] = S.rotation[i * 4 + 3];
      }
    }
    _xformAccum = { x: 0, y: 0, z: 0, angle: 0, factor: 1 };
  }
  const indices = _xformIndices;
  const pivot = _xformPivot;
  if (mode === 'move') {
    const distance = camera.position.distanceTo(controls.target);
    const unitsPerPixel = 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(1, viewport.clientHeight);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const delta = right.multiplyScalar(dx * unitsPerPixel).addScaledVector(up, -dy * unitsPerPixel);
    _xformAccum.x += delta.x; _xformAccum.y += delta.y; _xformAccum.z += delta.z;
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      S.positions[i * 3] = _xformStartPos[k * 3] + _xformAccum.x;
      S.positions[i * 3 + 1] = _xformStartPos[k * 3 + 1] + _xformAccum.y;
      S.positions[i * 3 + 2] = _xformStartPos[k * 3 + 2] + _xformAccum.z;
    }
    pivot.set(
      _xformStartPos[0] + _xformAccum.x, // will fix centroid below
      0, 0
    );
    // recompute pivot display from accum
    let sx=0,sy=0,sz=0;
    for (let k = 0; k < indices.length; k++) {
      sx += _xformStartPos[k*3] + _xformAccum.x;
      sy += _xformStartPos[k*3+1] + _xformAccum.y;
      sz += _xformStartPos[k*3+2] + _xformAccum.z;
    }
    pivot.set(sx/indices.length, sy/indices.length, sz/indices.length);
    _pokePositionAttribute();
  } else if (mode === 'scale-tool') {
    // Absolute scale from gesture start — no cumulative drift / snap-back
    _xformAccum.factor *= Math.exp(-dy * 0.01);
    // Clamp so a wild drag cannot collapse or explode the cloud
    _xformAccum.factor = Math.min(20, Math.max(0.05, _xformAccum.factor));
    const factor = _xformAccum.factor;
    const px = pivot.x, py = pivot.y, pz = pivot.z;
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      let x = _xformStartPos[k * 3] - px;
      let y = _xformStartPos[k * 3 + 1] - py;
      let z = _xformStartPos[k * 3 + 2] - pz;
      x *= factor; y *= factor; z *= factor;
      S.positions[i * 3] = x + px;
      S.positions[i * 3 + 1] = y + py;
      S.positions[i * 3 + 2] = z + pz;
      if (S.scale && _xformStartScale) S.scale[i] = _xformStartScale[k] * factor;
      if (S.scaleXYZ && _xformStartScaleXYZ) {
        S.scaleXYZ[i * 3] = _xformStartScaleXYZ[k * 3] * factor;
        S.scaleXYZ[i * 3 + 1] = _xformStartScaleXYZ[k * 3 + 1] * factor;
        S.scaleXYZ[i * 3 + 2] = _xformStartScaleXYZ[k * 3 + 2] * factor;
      }
    }
    _pokePositionAttribute();
  } else {
    // rotate — absolute angle from gesture start around fixed pivot
    _xformAccum.angle += dx * 0.01;
    const axis = camera.getWorldDirection(new THREE.Vector3()).normalize();
    const q = new THREE.Quaternion().setFromAxisAngle(axis, _xformAccum.angle);
    const p = new THREE.Vector3();
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      p.set(_xformStartPos[k * 3], _xformStartPos[k * 3 + 1], _xformStartPos[k * 3 + 2]).sub(pivot);
      p.applyQuaternion(q);
      S.positions[i * 3] = p.x + pivot.x;
      S.positions[i * 3 + 1] = p.y + pivot.y;
      S.positions[i * 3 + 2] = p.z + pivot.z;
      if (S.rotation && _xformStartRot) {
        const oldQ = new THREE.Quaternion(
          _xformStartRot[k * 4 + 1], _xformStartRot[k * 4 + 2], _xformStartRot[k * 4 + 3], _xformStartRot[k * 4]
        );
        oldQ.premultiply(q).normalize();
        S.rotation[i * 4] = oldQ.w;
        S.rotation[i * 4 + 1] = oldQ.x;
        S.rotation[i * 4 + 2] = oldQ.y;
        S.rotation[i * 4 + 3] = oldQ.z;
      }
    }
    _pokePositionAttribute();
  }
  if (redraw) { window.FumocaGaussianRenderer?.invalidateSort(); rebuildGeometry(); }
}
let _xformPivot = null;
let _xformStartPos = null;
let _xformStartScale = null;
let _xformStartScaleXYZ = null;
let _xformStartRot = null;
let _xformAccum = null;
let _xformIndices = null;


// ─── SPHERE BRUSH (3D, like SuperSplat) ─────────────────────────────────────
// The sphere sits on the surface under the cursor (the front-most splat along
// the view ray), and only what is inside the ball is selected — the far side
// of the object and the background behind it are left alone.
// Alt = remove from the selection. [ and ] change the size.
let _sphereGizmo = null, _sphereLast = null, _sphereSubtract = false;
function _sphereWorldRadius(anchor) {
  const H = Math.max(1, viewport.clientHeight);
  const depth = Math.max(1e-4, anchor.clone().applyMatrix4(camera.matrixWorldInverse).z * -1);
  return S.brushSize * (2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / H);
}
// depth: 0 = centred on the surface; +1 = pushed one radius into it; −1 = pulled one radius out
let _sphereDepth = 0, _sphereLockZ = null;
const _sphereRay = new THREE.Raycaster();
function _sphereRayAt(sx, sy) {
  const r = viewport.getBoundingClientRect();
  _sphereRay.setFromCamera(new THREE.Vector2((sx / r.width) * 2 - 1, -(sy / r.height) * 2 + 1), camera);
  return _sphereRay.ray;
}
function _sphereSurfaceAt(sx, sy) {
  const r = viewport.getBoundingClientRect();
  const hit = _surfacePointAt(r.left + sx, r.top + sy);
  return hit ? hit.point.clone() : null;
}
function _sphereAnchorAt(sx, sy) {
  const ray = _sphereRayAt(sx, sy), dir = ray.direction;
  // dragging with the depth kept: the ball slides at the depth the stroke started at
  if (_sphereLockZ != null) return ray.origin.clone().addScaledVector(dir, _sphereLockZ);
  const surf = _sphereSurfaceAt(sx, sy);
  if (!surf) return null;
  if (!_sphereDepth) return surf;
  const rad = _sphereWorldRadius(surf);
  return surf.addScaledVector(dir, _sphereDepth * rad);   // along the view ray: in, or out in front
}
function _sphereDepthLabel() {
  const v = Math.round(_sphereDepth * 100), el = document.getElementById('sphereDepthVal');
  if (el) el.textContent = v === 0 ? 'on the surface' : v > 0 ? `${v}% into it` : `${-v}% in front`;
}
function _setSphereDepth(v) {
  _sphereDepth = Math.max(-1, Math.min(1.5, v));
  const sl = document.getElementById('sphereDepth'); if (sl) sl.value = Math.round(_sphereDepth * 100);
  _sphereDepthLabel();
  if (_sphereLastScreen) { const a = _sphereAnchorAt(_sphereLastScreen.x, _sphereLastScreen.y); if (a) _sphereShow(a, _sphereWorldRadius(a)); }
}
let _sphereLastScreen = null;
document.getElementById('sphereDepth')?.addEventListener('input', (e) => _setSphereDepth(+e.target.value / 100));
function _sphereShow(anchor, radius) {
  if (!_sphereGizmo) {
    const g = new THREE.Group(); g.name = 'fumoca-sphere-brush'; g.renderOrder = 999;
    const fill = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.MeshBasicMaterial({ color: 0xc8ff00, transparent: true, opacity: 0.12, depthWrite: false, depthTest: false }));
    const wire = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1, 2)), new THREE.LineBasicMaterial({ color: 0xc8ff00, transparent: true, opacity: 0.55, depthTest: false }));
    fill.renderOrder = wire.renderOrder = 999; g.add(fill, wire); g.userData.fill = fill; g.userData.wire = wire;
    scene.add(g); _sphereGizmo = g;
  }
  const col = _sphereSubtract ? 0xff5a4a : 0xc8ff00;
  _sphereGizmo.userData.fill.material.color.setHex(col); _sphereGizmo.userData.wire.material.color.setHex(col);
  _sphereGizmo.position.copy(anchor); _sphereGizmo.scale.setScalar(radius); _sphereGizmo.visible = true;
}
function _sphereHide() { if (_sphereGizmo) _sphereGizmo.visible = false; }
window.FumocaSphereBrush = {
  hide: _sphereHide, get gizmo() { return _sphereGizmo; },
  /** A see-through wire ball (unit radius) in the scene: tools use it to show where they act. */
  makeMarker(color = 0xc8ff00) {
    const g = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1, 2)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7, depthTest: false }));
    g.renderOrder = 999; g.visible = false; scene.add(g); return g;
  },
};
function selectSphereAtScreen(sx, sy, subtract = _sphereSubtract) {
  if (!S.positions || !S.alive) return 0;
  const anchor = _sphereAnchorAt(sx, sy);
  if (!anchor) return 0;
  const radius = _sphereWorldRadius(anchor), r2 = radius * radius;
  _sphereShow(anchor, radius); _sphereLast = { anchor, radius };
  let count = 0;
  const P = S.positions, ax = anchor.x, ay = anchor.y, az = anchor.z;
  // front only: nothing further from the camera than the surface you aim at
  const front = document.getElementById('sphereFront')?.checked, dir = _sphereRayAt(sx, sy).direction;
  const surf = front ? (_sphereSurfaceAt(sx, sy) || anchor) : null, lim = surf ? (surf.x - ax) * dir.x + (surf.y - ay) * dir.y + (surf.z - az) * dir.z + radius * 0.15 : Infinity;
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i]) continue;
    const dx = P[i*3] - ax, dy = P[i*3+1] - ay, dz = P[i*3+2] - az;
    if (dx*dx + dy*dy + dz*dz <= r2 && (!front || dx * dir.x + dy * dir.y + dz * dir.z <= lim)) { S.selected[i] = subtract ? 0 : 1; count++; }
  }
  return count;
}
// hover preview: the ball follows the surface under the cursor
let _sphereHoverT = 0;
window.addEventListener('pointermove', (e) => {
  if (S.mode !== 'sphere') { _sphereHide(); return; }
  _sphereSubtract = !!e.altKey;
  const now = performance.now(); if (now - _sphereHoverT < 40) return; _sphereHoverT = now;
  const r = viewport.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) { _sphereHide(); return; }
  _sphereLastScreen = { x: e.clientX - r.left, y: e.clientY - r.top };
  const anchor = _sphereAnchorAt(e.clientX - r.left, e.clientY - r.top);
  if (anchor) _sphereShow(anchor, _sphereWorldRadius(anchor)); else _sphereHide();
});
// Shift + wheel: push the ball into the object or pull it out in front
viewport.addEventListener('wheel', (e) => {
  if (S.mode !== 'sphere' || !e.shiftKey) return;
  e.preventDefault(); e.stopImmediatePropagation();
  _setSphereDepth(_sphereDepth + (e.deltaY > 0 ? 0.1 : -0.1));
  setStatus(`Sphere depth: ${document.getElementById('sphereDepthVal')?.textContent}`);
}, { capture: true, passive: false });
// the stroke keeps its starting depth (optional)
viewport.addEventListener('pointerdown', (e) => {
  if (S.mode !== 'sphere' || e.button !== 0 || !document.getElementById('sphereLock')?.checked) return;
  const r = viewport.getBoundingClientRect(), a = _sphereAnchorAt(e.clientX - r.left, e.clientY - r.top);
  if (a) _sphereLockZ = a.distanceTo(_sphereRayAt(e.clientX - r.left, e.clientY - r.top).origin);
}, true);
window.addEventListener('pointerup', () => { _sphereLockZ = null; }, true);
window.addEventListener('blur', () => { _sphereLockZ = null; });
window.addEventListener('keydown', (e) => {
  if (S.mode !== 'sphere' || /INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '')) return;
  if (e.key === '[' || e.key === ']') {
    S.brushSize = Math.max(4, Math.min(400, Math.round(S.brushSize * (e.key === ']' ? 1.15 : 1 / 1.15))));
    const sl = document.getElementById('brushSize'); if (sl) { sl.value = S.brushSize; sl.dispatchEvent(new Event('input')); }
    if (_sphereLast) _sphereShow(_sphereLast.anchor, _sphereWorldRadius(_sphereLast.anchor));
    setStatus(`Sphere size ${S.brushSize}px`);
    e.preventDefault();
  }
  if (e.key === ',' || e.key === '.') {
    _setSphereDepth(_sphereDepth + (e.key === '.' ? 0.1 : -0.1));
    setStatus(`Sphere depth: ${document.getElementById('sphereDepthVal')?.textContent}`);
    e.preventDefault();
  }
});

// ─── AUTO CLEANUP ────────────────────────────────────────────────────────────
function estimateCore() {
  if (!S.positions) return null;
  const n = S.alive.length;
  let ax = 0, ay = 0, az = 0, cnt = 0;
  for (let i = 0; i < n; i++) if (S.alive[i]) { ax += S.positions[i * 3]; ay += S.positions[i * 3 + 1]; az += S.positions[i * 3 + 2]; cnt++; }
  if (!cnt) return null;
  ax /= cnt; ay /= cnt; az /= cnt;
  let sx = 0, sy = 0, sz = 0;
  for (let i = 0; i < n; i++) if (S.alive[i]) { sx += (S.positions[i * 3] - ax) ** 2; sy += (S.positions[i * 3 + 1] - ay) ** 2; sz += (S.positions[i * 3 + 2] - az) ** 2; }
  sx = Math.sqrt(sx / cnt); sy = Math.sqrt(sy / cnt); sz = Math.sqrt(sz / cnt);
  return { c: [ax, ay, az], s: [Math.max(sx * 3, 0.05), Math.max(sy * 3, 0.05), Math.max(sz * 3, 0.05)] };
}

// ─── SOLID SPLATS (js/modules/solidify.js) ──────────────────────────────────
// Always computed from the scan's own values, so the slider re-applies cleanly.
function _solidOrig() {
  const n = S.alive?.length || 0;
  if (!S._solidOrig || S._solidOrig.n !== n) {
    S._solidOrig = { n, opacity: Float32Array.from(S.opacity || new Float32Array(n).fill(1)), scaleXYZ: Float32Array.from(S.scaleXYZ || new Float32Array(n * 3).fill(0.01)), removed: new Uint8Array(n) };
  }
  return S._solidOrig;
}
function _markAttrEdited(edited) {
  const prev = S.attrEdited, touched = new Uint8Array(edited.length);
  if (prev) for (let i = 0; i < touched.length; i++) touched[i] = prev[i] || prev.touched?.[i] || 0;
  edited.touched = touched;
  S.attrEdited = edited;
  S.attrVersion = (S.attrVersion || 0) + 1;
}
async function makeSolid() {
  if (!S.alive?.length || !S.opacity || !S.scaleXYZ) { showToast('Make solid', 'Open a Gaussian splat (.ply) first', 'warn'); return; }
  const { solidify } = await import('../modules/solidify.js?v=20261217-solid02');
  const orig = _solidOrig();
  pushHistory('make solid');
  for (let i = 0; i < orig.n; i++) if (orig.removed[i]) S.alive[i] = 1;   // haze from an earlier pass comes back first
  orig.removed.fill(0);
  const r = solidify(orig, S.alive, { strength: Number($('solidStrength').value) / 100, removeHaze: $('solidHaze').checked });
  S.opacity.set(r.opacity); S.scaleXYZ.set(r.scaleXYZ);
  if (S.scale) for (let i = 0; i < orig.n; i++) if (r.edited[i]) S.scale[i] = (S.scaleXYZ[i * 3] + S.scaleXYZ[i * 3 + 1] + S.scaleXYZ[i * 3 + 2]) / 3;
  for (let i = 0; i < orig.n; i++) if (r.remove[i] && S.alive[i]) { S.alive[i] = 0; orig.removed[i] = 1; }
  _markAttrEdited(r.edited);
  rebuildGeometry();
  const st = r.stats;
  setStatus(`Solid: ${fmt(st.solid)} splats made opaque, ${fmt(st.flattened)} flattened, ${fmt(st.capped)} streaks trimmed, ${fmt(st.haze)} haze removed`, 'ok');
  showToast('Solid splats', 'Undo or “Back to original” returns the scan exactly');
}
function solidBackToOriginal() {
  const orig = S._solidOrig;
  if (!orig || orig.n !== (S.alive?.length || 0)) { setStatus('The scan is already original'); return; }
  pushHistory('back to original');
  S.opacity.set(orig.opacity); S.scaleXYZ.set(orig.scaleXYZ);
  if (S.scale) for (let i = 0; i < orig.n; i++) S.scale[i] = (S.scaleXYZ[i * 3] + S.scaleXYZ[i * 3 + 1] + S.scaleXYZ[i * 3 + 2]) / 3;
  for (let i = 0; i < orig.n; i++) if (orig.removed[i]) S.alive[i] = 1;
  orig.removed.fill(0);
  _markAttrEdited(new Uint8Array(orig.n));
  rebuildGeometry();
  setStatus('Back to the original scan', 'ok');
}
$('solidStrength')?.addEventListener('input', () => { $('solidVal').textContent = $('solidStrength').value + '%'; });
$('solidBtn')?.addEventListener('click', makeSolid);
$('solidOffBtn')?.addEventListener('click', solidBackToOriginal);
window.addEventListener('fumoca:fileLoaded', () => { S._solidOrig = null; S.attrEdited = null; S.attrVersion = 0; });

// Density + connectivity floater finder (js/modules/floater-clean.js).
async function _floaterMask() {
  const { floaterMask } = await import('../modules/floater-clean.js?v=20261217-fl02');
  const aggr = Math.max(0, Math.min(1, Number($('cleanAggr')?.value ?? 50) / 100));
  return floaterMask(S.positions, S.alive, { aggression: aggr, opacity: S.opacity || null });
}
window.FumocaStudioClean = {
  // The Isolation panel's slider is 0–100 like Clean › Aggressiveness.
  isolate: async (agg = 50) => { const el = $('cleanAggr'); const prev = el?.value; if (el) el.value = String(Math.max(10, Math.min(100, Math.round(agg)))); try { await autoClean(); } finally { if (el && prev != null) el.value = prev; } },
};
async function autoClean() {
  const core = estimateCore(); if (!core) return;
  pushHistory('auto clean');
  let floaters = 0;
  try {
    setStatus('Finding floaters…');
    const mask = await _floaterMask();
    for (let i = 0; i < S.alive.length; i++) if (mask[i] && S.alive[i]) { S.alive[i] = 0; floaters++; }
  } catch (error) { console.warn('[Auto clean] floater pass skipped', error); }
  const aggr = Number($('cleanAggr').value) / 100;
  const factor = 1.0 + (1 - aggr) * 0.5;
  const [cx, cy, cz] = core.c, [sx, sy, sz] = core.s;
  let removed = 0;
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i]) continue;
    const nx = Math.abs((S.positions[i * 3] - cx) / sx);
    const ny = Math.abs((S.positions[i * 3 + 1] - cy) / sy);
    const nz = Math.abs((S.positions[i * 3 + 2] - cz) / sz);
    const op = S.opacity?.[i] ?? 1, sc = S.scale?.[i] ?? 0.01;
    const opT = Number($('opacThresh').value), scT = Number($('scaleThresh').value);
    const far = nx > factor || ny > factor || nz > factor || (nx + ny + nz) > factor * 2.5;
    const weak = op < opT || sc > scT;
    if (far && weak) { S.alive[i] = 0; removed++; }
  }
  removed += floaters;
  rebuildGeometry(); setStatus(`Auto-removed ${fmt(removed)} noise points (${fmt(floaters)} floaters) — Undo brings them back`, 'ok');
  showToast('Auto Clean', `${fmt(removed)} points removed`);
}

async function selectFloaters() {
  if (!S.positions || !S.alive) return;
  clearSelection();
  let hits = 0;
  try {
    setStatus('Finding floaters…');
    const mask = await _floaterMask();
    for (let i = 0; i < S.alive.length; i++) if (mask[i] && S.alive[i] && !S.layerHidden?.[i]) { S.selected[i] = 1; hits++; }
  } catch (error) {
    console.warn('[Select floaters]', error);
  }
  rebuildGeometry(); _warnBigSelection(hits, `Selected ${fmt(hits)} floaters`, 'lower Aggression');
}

function selectLowOpacity() {
  if (!S.opacity) return; clearSelection();
  const thresh = Number($('selOpac').value);
  let hits = 0;
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && S.opacity[i] < thresh) { S.selected[i] = 1; hits++; }
  rebuildGeometry(); _warnBigSelection(hits, `Selected ${fmt(hits)} low-opacity points`, 'lower “Opacity ≤”');
}
// Real objects are built from many faint splats. If a clean-up selection grabs a
// big share of the scan, say so before someone presses Delete and hollows it out.
function _warnBigSelection(hits, msg, hint) {
  const live = S.alive.reduce((a, b) => a + b, 0) || 1, pct = Math.round(100 * hits / live);
  if (pct > 25) { setStatus(`${msg} — that’s ${pct}% of the scan. Deleting this many usually eats into the object; ${hint} first.`, 'warn'); showToast('Big selection', `${pct}% of the scan is selected`, 'warn'); }
  else setStatus(`${msg} (${pct}% of the scan) — press Delete to remove, Ctrl+Z to undo.`, 'ok');
}
// Outer noise: weak splats (faint or oversized) far outside the object's core.
function selectOuterNoise() {
  if (!S.positions || !S.alive) return;
  const core = estimateCore(); if (!core) { setStatus('Load a scan first.'); return; }
  clearSelection();
  const aggr = Number($('cleanAggr')?.value ?? 50) / 100, factor = 1.0 + (1 - aggr) * 0.5;
  const [cx, cy, cz] = core.c, [sx, sy, sz] = core.s;
  const opT = Number($('opacThresh')?.value ?? 0.2), scT = Number($('scaleThresh')?.value ?? 0.08);
  let hits = 0;
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i] || S.layerHidden?.[i]) continue;
    const nx = Math.abs((S.positions[i * 3] - cx) / sx), ny = Math.abs((S.positions[i * 3 + 1] - cy) / sy), nz = Math.abs((S.positions[i * 3 + 2] - cz) / sz);
    const far = nx > factor || ny > factor || nz > factor || (nx + ny + nz) > factor * 2.5;
    const weak = (S.opacity?.[i] ?? 1) < opT || (S.scale?.[i] ?? 0.01) > scT;
    if (far && weak) { S.selected[i] = 1; hits++; }
  }
  rebuildGeometry(); _warnBigSelection(hits, `Selected ${fmt(hits)} outer-noise points`, 'lower Aggression');
}


/** Pre-preview selection backup so Apply/Undo do not treat highlight as authored state. */
let _beautifyPrePreviewSelected = null;

function _beautifySavePrePreviewSelection() {
  if (_beautifyPrePreviewSelected != null) return; // keep first pre-preview selection for this session
  if (S.selected) _beautifyPrePreviewSelected = Uint8Array.from(S.selected);
  else _beautifyPrePreviewSelected = null;
}

function _beautifyRestorePrePreviewSelection() {
  if (!S.selected || !_beautifyPrePreviewSelected) return;
  if (_beautifyPrePreviewSelected.length === S.selected.length) {
    S.selected.set(_beautifyPrePreviewSelected);
  } else {
    // A mismatched saved selection cannot safely be restored.
    S.selected.fill(0);
  }
}

function _beautifyClearPreviewSession() {
  _beautifyPrePreviewSelected = null;
}

/** Preview: temporary highlight only — does not push history or mutate gaussian attrs. */
function beautifyPreview() {
  if (!S?.alive || !S.positions) { showToast('Smooth Soften', 'Load a splat first', 'warn'); return; }
  _beautifySavePrePreviewSelection();
  if (S.selected) S.selected.fill(0);
  const strength = Number($('beautifyStrength')?.value ?? 40);
  const removeOutliers = !!$('beautifyRemoveOutliers')?.checked;
  const plan = planSmoothSoften(
    { positions: S.positions, alive: S.alive, scale: S.scale, scaleXYZ: S.scaleXYZ, opacity: S.opacity, rotation: S.rotation, selected: S.selected },
    { strength, removeOutliers },
  );
  if (!plan.ok) { showToast('Smooth Soften', plan.error || 'Unavailable', 'warn'); return; }
  for (const item of plan.soften) S.selected[item.i] = 1;
  for (const i of plan.remove) S.selected[i] = 1;
  rebuildGeometry();
  const msg = `Preview: ${fmt(plan.stats.softenCount)} streak candidates` +
    (removeOutliers ? `, ${fmt(plan.stats.removeCount)} optional outliers` : ' (deletion off)') +
    ` · ${plan.ms} ms · strength ${plan.stats.strength}%`;
  setStatus(msg);
  const report = $('beautifyReport');
  if (report) report.textContent = msg + ' — Apply Soften to commit.';
  showToast('Smooth Soften preview', msg, 'lime');
  console.info('[Smooth Soften] preview', plan.stats, plan.ms + 'ms');
}

/**
 * Apply: restore pre-preview selection BEFORE pushHistory so undo baseline is the
 * user's real selection (not the temporary highlight), then mutate scales.
 * After apply, clear highlights so redo does not leave preview selection.
 */
function beautifyApply() {
  if (!S?.alive || !S.positions) { showToast('Smooth Soften', 'Load a splat first', 'warn'); return; }
  const strength = Number($('beautifyStrength')?.value ?? 40);
  const removeOutliers = !!$('beautifyRemoveOutliers')?.checked;
  if (strength <= 0 && !removeOutliers) {
    showToast('Smooth Soften', 'Strength 0 — nothing to apply', 'warn');
    return;
  }
  // Restore authored selection before baseline capture
  _beautifyRestorePrePreviewSelection();
  const state = { positions: S.positions, alive: S.alive, scale: S.scale, scaleXYZ: S.scaleXYZ, opacity: S.opacity, rotation: S.rotation, selected: S.selected };
  const plan = planSmoothSoften(state, { strength, removeOutliers });
  if (!plan.ok) { showToast('Smooth Soften', plan.error || 'Unavailable', 'warn'); return; }
  if (!plan.soften.length && !(removeOutliers && plan.remove.length)) {
    showToast('Smooth Soften', 'Nothing to change at this strength', 'warn');
    _beautifyClearPreviewSession();
    rebuildGeometry();
    return;
  }
  pushHistory('smooth soften');
  const result = applySmoothSoften(state, plan, { strength, removeOutliers });
  // size edits must reach the Spark renderer (it only re-reads flagged splats)
  if (plan.soften?.length) {
    const edited = new Uint8Array(S.alive.length);
    for (const item of plan.soften) edited[item.i] = 1;
    _markAttrEditedUnion(edited);
  }
  // Authored after-state: no stale preview highlights
  if (S.selected) S.selected.fill(0);
  _beautifyClearPreviewSession();
  rebuildGeometry();
  const msg = `Modified ${fmt(result.modified)} elongated Gaussians, removed ${fmt(result.removed)} · plan ${plan.ms} ms · strength ${plan.stats.strength}%`;
  setStatus('Smooth Soften: ' + msg, 'ok');
  const report = $('beautifyReport');
  if (report) report.textContent = msg + ' — Undo restores pre-preview selection and scales.';
  showToast('Smooth Soften', msg, 'ok');
  console.info('[Smooth Soften] apply', result, plan.stats);
}

// ─── CLEAN SPIKES (js/modules/despike.js) ───────────────────────────────────
/** Flag size/opacity edits for Spark without un-flagging earlier edits (Solid, Soften). */
function _markAttrEditedUnion(edited) {
  const prev = S.attrEdited;
  if (prev && prev.length === edited.length) for (let i = 0; i < edited.length; i++) if (prev[i]) edited[i] = 1;
  _markAttrEdited(edited);
}
function _despikeState() {
  return { positions: S.positions, alive: S.alive, scaleXYZ: S.scaleXYZ, scale: S.scale, opacity: S.opacity, rotation: S.rotation, selected: S.selected };
}
function _despikeOpts() {
  const strength = Number($('despikeStrength').value);
  const only = $('despikeSelOnly')?.checked && S.selected?.some?.(v => v) ? Uint8Array.from(S.selected) : null;
  return { strength, removeLoose: $('despikeRemove').checked, flatten: $('despikeFlatten')?.checked !== false, precise: $('despikePrecise')?.checked !== false, only };
}
/** Plan both passes: flatten (on a scratch copy) then trim spikes on the flattened result. */
function _planCleanFlatten(state, o) {
  let flat = null, work = state;
  if (o.flatten) {
    flat = o.precise
      ? planFlattenPasses(state, { strength: o.strength, only: o.only, passes: 2 })
      : planFlatten(state, { strength: o.strength, only: o.only });
    if (!flat.ok) return { ok: false, error: flat.error };
    // despike must see the flattened sizes: plan it on copies
    work = { ...state, positions: Float32Array.from(state.positions), scaleXYZ: Float32Array.from(state.scaleXYZ), rotation: state.rotation ? Float32Array.from(state.rotation) : null, scale: null, selected: null };
    applyFlatten(work, flat);
  }
  const spikes = planDespike(work, { strength: o.strength, removeLoose: o.removeLoose });
  if (!spikes.ok) return { ok: false, error: spikes.error };
  if (o.only) {
    for (const i of [...spikes.edits.keys()]) if (!o.only[i]) spikes.edits.delete(i);
    spikes.remove = spikes.remove.filter(i => o.only[i]);
  }
  return { ok: true, flat, spikes };
}
let _despikePreSel = null;
function despikePreview() {
  if (!S?.alive || !S.positions) { showToast('Clean & flatten', 'Load a splat first', 'warn'); return; }
  const o = _despikeOpts();
  const t0 = performance.now();
  const plan = _planCleanFlatten(_despikeState(), o);
  if (!plan.ok) { showToast('Clean & flatten', plan.error, 'warn'); return; }
  if (S.selected) {
    if (!_despikePreSel) _despikePreSel = Uint8Array.from(S.selected);
    S.selected.fill(0);
    if (plan.flat) for (const i of plan.flat.rot.keys()) S.selected[i] = 1;
    for (const i of plan.spikes.edits.keys()) S.selected[i] = 1;
    for (const i of plan.spikes.remove) S.selected[i] = 1;
  }
  rebuildGeometry();
  const st = plan.spikes.stats;
  const msg = (plan.flat ? `${fmt(plan.flat.stats.flattened)} laid flat, ` : '') + `${fmt(st.needles)} needles, ${fmt(st.oversized)} oversized` + (o.removeLoose ? `, ${fmt(st.removed)} to delete` : '') + ` · ${Math.round(performance.now() - t0)} ms`;
  $('despikeReport').textContent = 'Preview: ' + msg + ' (highlighted). Apply to clean.';
  setStatus('Clean & flatten preview: ' + msg);
}
function despikeApply() {
  if (!S?.alive || !S.positions) { showToast('Clean & flatten', 'Load a splat first', 'warn'); return; }
  if (_despikePreSel && S.selected && _despikePreSel.length === S.selected.length) S.selected.set(_despikePreSel);
  _despikePreSel = null;
  const o = _despikeOpts();
  const state = _despikeState();
  const plan = _planCleanFlatten(state, o);
  if (!plan.ok) { showToast('Clean & flatten', plan.error, 'warn'); return; }
  const nothing = (!plan.flat || !plan.flat.rot.size) && !plan.spikes.edits.size && !plan.spikes.remove.length;
  if (nothing) { rebuildGeometry(); showToast('Clean & flatten', 'Already clean at this strength'); return; }
  pushHistory('clean & flatten');
  const edited = new Uint8Array(S.alive.length);
  let flatCount = 0;
  if (plan.flat) { const f = applyFlatten(state, plan.flat); flatCount = f.turned; for (let i = 0; i < edited.length; i++) if (f.edited[i]) edited[i] = 1; }
  const r = applyDespike(state, plan.spikes);
  for (let i = 0; i < edited.length; i++) if (r.edited[i]) edited[i] = 1;
  _markAttrEditedUnion(edited);
  window.FumocaGaussianRenderer?.invalidateSort?.();
  rebuildGeometry();
  const msg = (flatCount ? `Laid ${fmt(flatCount)} splats flat, ` : '') + `trimmed ${fmt(r.changed)} spikes` + (r.removed ? `, deleted ${fmt(r.removed)}` : '');
  $('despikeReport').textContent = msg + ' — Undo restores them.';
  setStatus('Clean & flatten: ' + msg, 'ok');
  showToast('Clean & flatten', msg + '. Publish to update the shared scan.', 'ok');
}

function selectLargeScale() {
  if (!S.scale) return; clearSelection();
  const thresh = Number($('selScale').value);
  let hits = 0;
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && S.scale[i] > thresh) { S.selected[i] = 1; hits++; }
  rebuildGeometry(); setStatus(`Selected ${fmt(hits)} large-scale points`);
}

// ─── EXPORT ──────────────────────────────────────────────────────────────────
function _splatColorAt(i) {
  return splatColorAt(S, clamp, i);
}

function _rotationAt(i) {
  return rotationAt(S, i);
}

function _encodeSplatRows(indices) {
  return encodeSplatRows(S, clamp, indices);
}

function _fileScaleAt(i, c) {
  return fileScaleAt(S, i, c);
}

function _encodeGaussianPly(indices) {
  return new Blob([encodeGaussianPlyBytes(S, clamp, indices)], { type: 'application/octet-stream' });
}

// Rebuild the photoreal source payload after geometric transforms so toggling
// Spark off/on cannot reload stale pre-transform coordinates.
// Hooks for Studio modules that edit splats in bulk (scan linking).
// Older plain (non-module) scripts in this page call these by name; module
// functions aren't global, so those buttons crashed ("setStatus is not defined").
for (const [name, fn] of Object.entries({ setStatus, showToast, pushHistory, fmt, setMode })) {
  if (typeof window[name] !== 'function') window[name] = fn;
}

window.FumocaStudioHooks = {
  pushHistory: (label) => pushHistory(label),
  setStatus: (msg, type) => setStatus(msg, type),
  /** The scan as it is now (edits included) for the device preview. */
  /** These splats as a binary PLY (a Blob) — e.g. one object to keep in the library. */
  plyOf: (indices) => _encodeGaussianPly(indices),
  previewPly: () => { if (!S.alive?.length) return null; const idx = []; for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) idx.push(i); return _encodeGaussianPly(idx); },
  setMode: (mode) => { try { setMode(mode); } catch (_) {} },
  /**
   * Turn Photoreal (Spark) on if it is off — lighting, parts and the rig work
   * on the Spark splats. Builds the Gaussian data from the scene when needed.
   */
  async ensureSpark() {
    const spark = window.FumocaSparkGaussian;
    if (!spark || !S.alive?.length) return null;
    if (spark.isEnabled?.()) return spark.getMesh?.() || null;
    let ok = false;
    try {
      const all = Array.from({ length: S.alive.length }, (_, i) => i);
      const bytes = new Uint8Array(await _encodeGaussianPly(all).arrayBuffer());
      S.isGaussianPly = true;
      ok = await spark.enable({ bytes });
    } catch (e) { console.warn('[Studio] could not turn Photoreal on', e); }
    if (ok) {
      try { window.FumocaGaussianRenderer?.disable?.(); } catch (_) {}
      const lbl = document.getElementById('photorealLabel'); if (lbl) lbl.textContent = '✨ Photoreal: ON';
      setStatus('Photoreal (Spark) turned on', 'ok');
    }
    return ok ? (spark.getMesh?.() || null) : null;
  },
  /** After a bulk edit of S: redraw, and keep Spark on with the new data. */
  async commit() {
    rebuildGeometry(); try { renderLayers(); } catch (_) {} try { updateStats(); } catch (_) {}
    if (window.FumocaSparkGaussian?.isEnabled?.()) {
      const all = Array.from({ length: S.alive.length }, (_, i) => i);
      const bytes = new Uint8Array(await _encodeGaussianPly(all).arrayBuffer());
      S.isGaussianPly = true;
      await window.FumocaSparkGaussian.rebase(bytes, S);
    }
    window.dispatchEvent(new CustomEvent('fumoca:splatsEdited'));
  },
};

/**
 * Export the live Studio state as a binary Gaussian PLY for publishing.
 * Used for legacy .splat sources, which Spark can display but its PLY editor
 * bridge cannot round-trip directly. The NIF remains the canonical asset;
 * this companion preserves the current live Gaussian attributes for Spark.
 */
window.exportGaussianPlyForPublish = async () => {
  if (!S.positions?.length || !S.alive?.length || S.positions.length !== S.alive.length * 3) {
    throw new Error('Studio Gaussian arrays are incomplete; cannot build the Spark companion.');
  }
  const indices = [];
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) indices.push(i);
  if (!indices.length) throw new Error('There are no live Gaussians to publish.');
  return new Uint8Array(await _encodeGaussianPly(indices).arrayBuffer());
};

window.refreshGaussianSourceBytes = async () => {
  if (!S.isGaussianPly || !S.positions?.length) return false;
  const indices = Array.from({ length: S.positions.length / 3 }, (_, index) => index);
  const bytes = await _encodeGaussianPly(indices).arrayBuffer();
  S.gaussianSourceBytes = bytes;
  window._fumocaLastGaussianBytes = bytes;
  return true;
};

function _compactLidarAttributes(indices) {
  const compact = (source) => source ? indices.map(i => source[i] ?? 0) : null;
  const intensity = S.lidarIntensity ? Uint16Array.from(compact(S.lidarIntensity)) : null;
  const classification = S.lidarClassification ? Uint8Array.from(compact(S.lidarClassification)) : null;
  const returnNumber = S.lidarReturnNumber ? Uint8Array.from(compact(S.lidarReturnNumber)) : null;
  return intensity || classification || returnNumber ? { intensity, classification, returnNumber } : null;
}

function _documentModelForSave(retainedIndices) {
  const pointCount = Math.floor((S.positions?.length || 0) / 3);
  let base = S.documentModel;
  let changed = false;
  if (!base) {
    base = createDocumentModel({ gaussianIds: allocateGaussianIds(pointCount).ids });
    changed = true;
  }
  if (base.gaussianIds.length > pointCount) {
    throw new Error('Document Gaussian identity count exceeds the live point array. Refusing to save mismatched component identities.');
  }
  if (base.gaussianIds.length < pointCount) {
    const allocation = allocateGaussianIds(pointCount - base.gaussianIds.length, base.nextGaussianId);
    const extended = new Uint32Array(pointCount);
    extended.set(base.gaussianIds);
    extended.set(allocation.ids, base.gaussianIds.length);
    base = createDocumentModel({ ...base, gaussianIds: extended, nextGaussianId: allocation.nextId });
    changed = true;
  }
  const arraysEqual = (a, b) => {
    if ((a?.length || 0) !== (b?.length || 0)) return false;
    for (let i = 0; i < (a?.length || 0); i++) if (a[i] !== b[i]) return false;
    return true;
  };
  const liveComponents = Array.isArray(S.nifMeshComponents) ? S.nifMeshComponents : [];
  const liveById = new Map(liveComponents.map(component => [component.id, component]));
  const knownIds = new Set((base.components || []).map(component => component.id));
  const components = (base.components || []).map(component => {
    const live = liveById.get(component.id);
    if (!live) {
      if (component.deleted !== true || component.visible !== false || component.selected === true) changed = true;
      return { ...component, visible: false, selected: false, deleted: true };
    }
    const gaussianIds = live.gaussianIds || component.gaussianIds || [];
    const visible = live.visible !== false;
    const selected = live.selected === true;
    const parentIds = [...new Set((live.parentIds || component.parentIds || []).map(String))];
    const geometrySource = live.geometrySource || component.geometrySource || 'gaussian-derived';
    const provenance = live.provenance || component.provenance || null;
    const metadataChanged = JSON.stringify(component.parentIds || []) !== JSON.stringify(parentIds)
      || component.geometrySource !== geometrySource
      || JSON.stringify(component.provenance || null) !== JSON.stringify(provenance);
    if (component.visible !== visible || component.selected !== selected
        || component.deleted === true
        || (live.watertight !== undefined && component.watertight !== (live.watertight === true))
        || (live.supportSurfaceCandidate !== undefined && component.supportSurfaceCandidate !== (live.supportSurfaceCandidate === true))
        || !arraysEqual(component.gaussianIds, gaussianIds)
        || metadataChanged) changed = true;
    return {
      ...component,
      parentIds,
      gaussianIds,
      visible,
      selected,
      geometrySource,
      provenance,
      ...(live.watertight !== undefined ? { watertight: live.watertight === true } : {}),
      ...(live.supportSurfaceCandidate !== undefined ? { supportSurfaceCandidate: live.supportSurfaceCandidate === true } : {}),
      deleted: false,
    };
  });
  for (const live of liveComponents) {
    if (knownIds.has(live.id)) continue;
    changed = true;
    components.push({
      id: live.id,
      parentIds: live.parentIds || [],
      gaussianIds: live.gaussianIds || [],
      visible: live.visible !== false,
      selected: live.selected === true,
      ...(live.watertight !== undefined ? { watertight: live.watertight === true } : {}),
      ...(live.supportSurfaceCandidate !== undefined ? { supportSurfaceCandidate: live.supportSurfaceCandidate === true } : {}),
      geometrySource: live.geometrySource || 'gaussian-derived',
      provenance: live.provenance || { source: 'mesh-reconstruction' },
    });
  }
  const activeComponentId = Array.isArray(S.nifMeshComponents)
    ? (liveById.has(S.activeMeshComponentId) ? S.activeMeshComponentId : null)
    : (base.activeComponentId || null);
  if (activeComponentId !== (base.activeComponentId || null)) changed = true;
  const sourceSignature = window.FUMOCA_StudioMeshPrint?.getSourceSignature?.()
    || S.nifMeta?.dual_surface_source_signature;
  const source = {
    ...(base.source || {}),
    ...(sourceSignature ? { geometrySignature: sourceSignature } : {}),
  };
  if (sourceSignature && base.source?.geometrySignature !== sourceSignature) changed = true;
  if (sourceSignature) S.nifMeta = { ...(S.nifMeta || {}), dual_surface_source_signature: sourceSignature };
  const updated = createDocumentModel({
    ...base,
    revision: base.revision + (changed ? 1 : 0),
    source,
    components,
    activeComponentId,
  });
  S.documentModel = updated;
  return compactDocumentModel(updated, retainedIndices);
}

async function exportFile(type = 'ply') {
  if (!S.alive) return;
  if (!settlePendingStudioHistory('export')) return;
  const idx = []; for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) idx.push(i);
  let blob, name;
  const currentRows = _encodeSplatRows(idx);
  if (type === 'nif') {
    // A mesh is derived from a specific Gaussian state. Never package a stale
    // solid with edited source points and imply that the two still correspond.
    const meshFreshness = window.FUMOCA_StudioMeshPrint?.checkSourceFreshness?.();
    if (meshFreshness && !meshFreshness.ok) {
      showToast('Solid mesh needs refresh', meshFreshness.message, 'warn');
      setStatus(meshFreshness.message, 'warn');
      return;
    }
    // Real .nif export — canonical 14-float/point chunked binary, not a
    // renamed .splat. Carries forward the source file's meta/thumbnail when
    // this file was itself loaded from a .nif (S.nifMeta/S.nifThumbnailBytes).
    const meshComponents = S.nifMeshComponents?.length ? S.nifMeshComponents : [];
    const savedDocumentModel = _documentModelForSave(idx);
    const hasSh = (S.shAttributes || []).length > 0;
    const gaussianPlyBytes = hasSh
      ? new Uint8Array(await _encodeGaussianPly(idx).arrayBuffer())
      : undefined;
    const buf = encodeNif({
      sourceBuffer: currentRows,
      aliveIndices: Array.from({ length: idx.length }, (_, i) => i),
      rowSize: 32,
      meta: S.nifMeta || {},
      thumbnailBytes: S.nifThumbnailBytes || undefined,
      mesh: S.nifMesh || undefined,
      meshComponents: meshComponents.length ? meshComponents : undefined,
      documentModel: savedDocumentModel,
      gaussianPlyBytes,
      lidarAttributes: _compactLidarAttributes(idx),
      passthroughChunks: S.nifPassthroughChunks || [],
      vertical: (S.nifMeta && S.nifMeta.vertical) || 'generic',
    });
    name = S.fileName.replace(/\.[^.]+$/, '').replace(/(\.edited)+$/, '') + '.edited.nif';
    downloadNif(buf, name);
    const meshNote = S.nifMesh?.triangles?.length ? ` · ${fmt(S.nifMesh.triangles.length / 3)} mesh faces` : '';
    showToast('Exported', `${name} · ${fmt(idx.length)} points${meshNote} · real .nif`);
    return;
  }
  if (type === 'splat') {
    blob = new Blob([currentRows], { type: 'application/octet-stream' });
    name = S.fileName.replace(/\.[^.]+$/, '').replace(/(\.edited)+$/, '') + '.edited.splat';
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href);
    showToast('Exported .splat (lossy)', `${name} · ${fmt(idx.length)} points. ${SPLAT_QUALITY_NOTE}`, 'warn');
    setStatus(SPLAT_QUALITY_NOTE, 'warn');
    return;
  }
  if (type === 'spz') {
    try {
      const plyBytes = encodeGaussianPlyBytes(S, clamp, idx);
      const { PackedSplats, writeSpz } = await import('@sparkjsdev/spark');
      const packed = new PackedSplats({ fileBytes: plyBytes, fileName: 'export.ply' });
      await packed.initialized;
      const written = await writeSpz(packed, { maxSh: 3 });
      blob = new Blob([written.fileBytes], { type: 'application/octet-stream' });
      name = S.fileName.replace(/\.[^.]+$/, '').replace(/(\.edited)+$/, '') + '.edited.spz';
    } catch (error) {
      showToast('SPZ export failed', error.message || String(error), 'warn');
      setStatus('SPZ export failed: ' + (error.message || error), 'warn');
      return;
    }
  } else {
    blob = _encodeGaussianPly(idx);
    name = S.fileName.replace(/\.[^.]+$/, '').replace(/(\.edited)+$/, '') + '.edited.ply';
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href);
  showToast('Exported', `${name} · ${fmt(idx.length)} points`);
}

// ─── BACKGROUND RENDERING ────────────────────────────────────────────────────
const bgCanvas = $('bgPreviewCanvas');
const bgCtx = bgCanvas.getContext('2d');
let bgImageEl = null;
let _bgAnimFrame = null;

function resizeBgCanvas() {
  bgCanvas.width = window.innerWidth;
  bgCanvas.height = window.innerHeight;
  drawBackground();
}

const BG_CSS = {
  transparent: 'transparent',
  solid: '#111111',
  'gradient-radial': 'radial-gradient(circle,#1a2a3a,#000)',
  'gradient-linear': 'linear-gradient(135deg,#0d1b2a,#1a0d2e)',
  studio: 'radial-gradient(ellipse at 30% 30%,#1e1e1e,#000)',
  'neon-dark': 'radial-gradient(ellipse,rgba(212,255,0,.15) 0%,#040508 55%)',
  'purple-haze': 'radial-gradient(ellipse at 40% 60%,rgba(139,92,246,.3),#060310 60%)',
  ocean: 'radial-gradient(ellipse,rgba(0,200,255,.2) 0%,#030a10 55%)',
  sunset: 'linear-gradient(160deg,#1a0510,#3a1210,#2a0d00)',
  arctic: 'radial-gradient(ellipse,rgba(180,240,255,.2),#0a0f14)',
  white: '#f5f5f5',
  custom: 'linear-gradient(135deg,#111,#000)',
};
function bgLayer(host) {
  if (!host) return null;
  let layer = host.querySelector(':scope > .fumoca-bg-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'fumoca-bg-layer';
    layer.style.cssText = 'position:absolute;inset:0;z-index:0;pointer-events:none;';
    host.insertBefore(layer, host.firstChild);
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  }
  return layer;
}
function applySplatBackground() {
  const fit = document.getElementById('bgImageFit')?.value || 'contain';
  const size = fit === 'cover' ? 'cover' : fit === 'native' ? 'auto' : 'contain';
  const scale = Math.max(0.2, S.bgScale || 1);
  const css = S.bgImageUrl
    ? `url("${S.bgImageUrl}") center / ${size} no-repeat`
    : (BG_CSS[S.bgType] || 'transparent');
  ['viewport', 'fumocaSplatPane'].forEach((id) => {
    const host = document.getElementById(id);
    if (!host) return;
    host.style.setProperty('background', 'transparent', 'important');
    host.style.removeProperty('filter');
    const layer = bgLayer(host);
    if (!layer) return;
    layer.style.setProperty('background', css, 'important');
    layer.style.setProperty('opacity', String(S.bgOpacity ?? 1), 'important');
    if (S.bgImageUrl) {
      layer.style.setProperty('background-size', scale === 1 ? size : `${Math.round(scale * 100)}%`, 'important');
      layer.style.setProperty('filter', S.bgBlur ? `blur(${S.bgBlur}px)` : 'none', 'important');
    } else {
      layer.style.removeProperty('filter');
    }
  });
  const scene = window._fumocaScene || window.scene;
  if (scene) scene.background = null;
  const renderer = window._fumocaGlRenderer;
  if (renderer) {
    renderer.setClearColor(0x000000, 0);
    if (renderer.domElement) {
      renderer.domElement.style.setProperty('background', 'transparent', 'important');
      renderer.domElement.style.setProperty('position', 'relative', 'important');
      renderer.domElement.style.setProperty('z-index', '1', 'important');
    }
  }
}
function drawBackground() {
  applySplatBackground();
  const W = bgCanvas.width, H = bgCanvas.height;
  bgCtx.clearRect(0, 0, W, H);
  const bt = S.bgType;
  if (bt === 'transparent' && !bgImageEl) return;
  const op = S.bgOpacity;
  bgCtx.save(); bgCtx.globalAlpha = op;

  const BGTYPES = {
    'solid': () => { bgCtx.fillStyle = S.bgColorA; bgCtx.fillRect(0, 0, W, H); },
    'gradient-radial': () => {
      const grd = bgCtx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.7);
      grd.addColorStop(0, '#1a2a3a'); grd.addColorStop(1, '#000000');
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
    'gradient-linear': () => {
      const a = S.bgAngle * Math.PI / 180;
      const grd = bgCtx.createLinearGradient(W / 2 - Math.cos(a) * W, H / 2 - Math.sin(a) * H, W / 2 + Math.cos(a) * W, H / 2 + Math.sin(a) * H);
      grd.addColorStop(0, S.bgColorA); grd.addColorStop(1, S.bgColorB);
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
    'studio': () => {
      const grd = bgCtx.createRadialGradient(W * 0.3, H * 0.3, 0, W / 2, H / 2, Math.max(W, H));
      grd.addColorStop(0, '#1e1e1e'); grd.addColorStop(0.5, '#141414'); grd.addColorStop(1, '#000000');
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
    'neon-dark': () => {
      bgCtx.fillStyle = '#040508'; bgCtx.fillRect(0, 0, W, H);
      const grd = bgCtx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W * 0.55);
      grd.addColorStop(0, 'rgba(212,255,0,0.14)'); grd.addColorStop(1, 'transparent');
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
    'purple-haze': () => {
      bgCtx.fillStyle = '#060310'; bgCtx.fillRect(0, 0, W, H);
      const grd = bgCtx.createRadialGradient(W * 0.4, H * 0.6, 0, W * 0.4, H * 0.6, W * 0.6);
      grd.addColorStop(0, 'rgba(139,92,246,0.28)'); grd.addColorStop(1, 'transparent');
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
    'ocean': () => {
      bgCtx.fillStyle = '#030a10'; bgCtx.fillRect(0, 0, W, H);
      const grd = bgCtx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W * 0.5);
      grd.addColorStop(0, 'rgba(0,200,255,0.2)'); grd.addColorStop(1, 'transparent');
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
    'sunset': () => {
      const grd = bgCtx.createLinearGradient(0, 0, 0, H);
      grd.addColorStop(0, '#1a0510'); grd.addColorStop(0.5, '#3a1210'); grd.addColorStop(1, '#2a0d00');
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
    'arctic': () => {
      bgCtx.fillStyle = '#0a0f14'; bgCtx.fillRect(0, 0, W, H);
      const grd = bgCtx.createRadialGradient(W / 2, H * 0.3, 0, W / 2, H * 0.3, W * 0.6);
      grd.addColorStop(0, 'rgba(180,240,255,0.18)'); grd.addColorStop(1, 'transparent');
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
    'white': () => { bgCtx.fillStyle = '#f5f5f5'; bgCtx.fillRect(0, 0, W, H); },
    'custom': () => {
      const a = S.bgAngle * Math.PI / 180;
      const grd = bgCtx.createLinearGradient(W / 2 - Math.cos(a) * W, H / 2 - Math.sin(a) * H, W / 2 + Math.cos(a) * W, H / 2 + Math.sin(a) * H);
      grd.addColorStop(0, S.bgColorA); grd.addColorStop(1, S.bgColorB);
      bgCtx.fillStyle = grd; bgCtx.fillRect(0, 0, W, H);
    },
  };
  if (bt !== 'transparent') (BGTYPES[bt] || BGTYPES['solid'])();
  if (bgImageEl && S.bgImageUrl) {
    const fit = $('bgImageFit')?.value || 'contain';
    const iw = bgImageEl.naturalWidth, ih = bgImageEl.naturalHeight;
    const fitScale = fit === 'cover' ? Math.max(W / iw, H / ih) : fit === 'contain' ? Math.min(W / iw, H / ih) : 1;
    const scale = fitScale * S.bgScale;
    const dw = iw * scale, dh = ih * scale;
    bgCtx.filter = `blur(${S.bgBlur}px)`;
    bgCtx.drawImage(bgImageEl, (W - dw) / 2, (H - dh) / 2, dw, dh);
    bgCtx.filter = 'none';
  }
  bgCtx.restore();
}

// ─── BLOB PARTICLE CAPTURE EFFECT ────────────────────────────────────────────
const blobCanvas = $('blobCanvas');
const blobCtx = blobCanvas.getContext('2d');
let blobParticles = [];
let blobAnimActive = false;

function resizeBlobCanvas() { blobCanvas.width = window.innerWidth; blobCanvas.height = window.innerHeight; }

function initBlobParticles() {
  blobParticles = Array.from({ length: 60 }, () => ({
    x: Math.random() * window.innerWidth,
    y: Math.random() * window.innerHeight,
    vx: (Math.random() - 0.5) * 1.5,
    vy: (Math.random() - 0.5) * 1.5,
    r: 4 + Math.random() * 20,
    life: Math.random(),
    decay: 0.003 + Math.random() * 0.006,
    hue: Math.random() > 0.6 ? [212, 255, 0] : Math.random() > 0.5 ? [0, 229, 255] : [139, 92, 246],
  }));
}

function animateBlobCapture() {
  if (!blobAnimActive) { blobCtx.clearRect(0, 0, blobCanvas.width, blobCanvas.height); return; }
  blobCtx.clearRect(0, 0, blobCanvas.width, blobCanvas.height);
  const W = blobCanvas.width, H = blobCanvas.height;
  blobParticles.forEach(p => {
    p.x += p.vx; p.y += p.vy; p.life -= p.decay;
    if (p.life <= 0) {
      p.x = Math.random() * W; p.y = Math.random() * H;
      p.vx = (Math.random() - 0.5) * 1.5; p.vy = (Math.random() - 0.5) * 1.5;
      p.r = 4 + Math.random() * 20; p.life = 0.5 + Math.random() * 0.5;
      p.decay = 0.003 + Math.random() * 0.006;
      p.hue = Math.random() > 0.6 ? [212, 255, 0] : Math.random() > 0.5 ? [0, 229, 255] : [139, 92, 246];
    }
    const [r, g, b] = p.hue;
    const alpha = p.life * 0.45;
    const grd = blobCtx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
    grd.addColorStop(0, `rgba(${r},${g},${b},${alpha})`);
    grd.addColorStop(0.5, `rgba(${r},${g},${b},${alpha * 0.4})`);
    grd.addColorStop(1, `rgba(${r},${g},${b},0)`);
    blobCtx.fillStyle = grd;
    blobCtx.beginPath(); blobCtx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    blobCtx.fill();
  });
  requestAnimationFrame(animateBlobCapture);
}

function startBlobEffect() {
  if (!blobAnimActive) {
    blobAnimActive = true;
    blobCanvas.classList.add('active');
    initBlobParticles();
    animateBlobCapture();
    setTimeout(() => { blobAnimActive = false; blobCanvas.classList.remove('active'); }, 3000);
  }
}

// ─── VIDEO CAPTURE ────────────────────────────────────────────────────────────
let mediaRecorder, recordedChunks = [];
async function startCapture(event) {
  if (!window.MediaRecorder) { showToast('Not supported', 'MediaRecorder unavailable in this browser', 'warn'); return; }
  // Export › Record Video uses its own panel's length, fps, quality and camera path.
  const fromExport = event?.currentTarget?.id === 'captureVideoBtn2';
  const dur = Number($(fromExport ? 'vidDur' : 'capDur').value) || 6000;
  const fps = Number($(fromExport ? 'vidFps' : 'capFps').value) || 30;
  if (fromExport) $('capturePanel')?.classList.add('open');
  const qual = fromExport ? ($('vidQual')?.value || 'High') : 'High';
  const bitrate = Math.round(({ Draft: 4e6, High: 12e6, Ultra: 30e6 }[qual] || 12e6) * fps / 30);
  const camPath = fromExport ? ($('vidCamPath')?.value || 'Auto orbit') : null;
  let pathRestore = null, pathTick = null;
  if (camPath) {
    const p0 = camera.position.clone(), q0 = camera.quaternion.clone(), t0 = controls.target.clone(), en = controls.enabled;
    const off = p0.clone().sub(t0), r = Math.hypot(off.x, off.z), a0 = Math.atan2(off.x, off.z), h0 = off.y;
    const span = window.Fumoca4D?.timelineSpan?.();
    if (camPath.startsWith('Custom') && !span) showToast('Camera path', 'Add at least two keyframes for a custom path — using an orbit instead', 'warn');
    controls.enabled = false;
    pathTick = (u) => {
      if (camPath.startsWith('Custom') && span) {
        const st = window.Fumoca4D.cameraAt(span.start + u * (span.end - span.start));
        if (st?.position) { camera.position.fromArray(st.position); camera.lookAt(st.target ? new THREE.Vector3().fromArray(st.target) : t0); if (st.fov) { camera.fov = st.fov; camera.updateProjectionMatrix(); } return; }
      }
      if (camPath.startsWith('Slow zoom')) { camera.position.copy(t0).addScaledVector(off, 1 - 0.3 * (u * u * (3 - 2 * u))); camera.lookAt(t0); return; }
      const a = a0 + u * Math.PI * 2, h = camPath.startsWith('Fly') ? h0 + r * 0.35 * Math.sin(u * Math.PI * 2) : h0;
      camera.position.set(t0.x + Math.sin(a) * r, t0.y + h, t0.z + Math.cos(a) * r); camera.lookAt(t0);
    };
    pathRestore = () => { camera.position.copy(p0); camera.quaternion.copy(q0); controls.target.copy(t0); controls.enabled = en; controls.update(); };
  }
  $('capStatus').textContent = '🔴 Recording…';
  $('capProgressFill').style.width = '0%';
  $('capRecordBtn').textContent = 'Recording…';
  $('capRecordBtn').disabled = true;
  startBlobEffect();
  try {
    // Record what you see: the Effects-panel overlay when it's on.
    const vpCanvas = window.FumocaViewportFX?.isActive?.() ? window.FumocaViewportFX.canvas : renderer.domElement;
    const stream = vpCanvas.captureStream(fps);
    const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find(t => MediaRecorder.isTypeSupported?.(t)) || '';
    mediaRecorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: bitrate });
    recordedChunks = [];
    mediaRecorder.ondataavailable = e => { if (e.data.size > 0) recordedChunks.push(e.data); };
    mediaRecorder.onstop = () => {
      pathRestore?.(); pathRestore = null;
      const blob = new Blob(recordedChunks, { type: 'video/webm' });
      const url = URL.createObjectURL(blob);
      $('capVideo').src = url; $('capPreview').style.display = 'block';
      $('capStatus').textContent = '✓ Done! Ready to download.';
      $('capPostBtns').style.display = 'flex';
      $('capDownloadBtn').onclick = () => { const a = document.createElement('a'); a.href = url; a.download = 'fumoca_capture.webm'; a.click(); };
      $('capShareBtn').onclick = async () => {
        const file = new File([blob], 'fumoca_capture.webm', { type: 'video/webm' });
        if (navigator.canShare?.({ files: [file] })) {
          try { await navigator.share({ files: [file], title: 'FUMOCA capture' }); }
          catch (e) { if (e.name !== 'AbortError') showToast('Share failed', e.message, 'warn'); }
        } else if (navigator.share) {
          try { await navigator.share({ title: 'FUMOCA capture', url }); }
          catch (e) { if (e.name !== 'AbortError') showToast('Share failed', e.message, 'warn'); }
        } else {
          // No Web Share API (most desktop browsers) — copy the blob URL so
          // there's still a real, usable action instead of the button doing
          // nothing silently. Note: this URL is only valid in this tab session.
          try { await navigator.clipboard.writeText(url); showToast('Link copied', 'Paste it to share this capture (valid in this session)'); }
          catch (_) { showToast('Share unavailable', 'Use Download instead on this browser', 'warn'); }
        }
      };
      $('capRecordBtn').textContent = '⏺ Record Again'; $('capRecordBtn').disabled = false;
      showToast('Video Ready', 'Your capture is ready to download!');
    };
    mediaRecorder.start(100);
    const startTime = Date.now();
    const tick = () => {
      const elapsed = Date.now() - startTime;
      $('capProgressFill').style.width = Math.min(100, (elapsed / dur) * 100) + '%';
      pathTick?.(Math.min(1, elapsed / dur));
      if (mediaRecorder?.state !== 'recording') return;
      if (elapsed < dur) requestAnimationFrame(tick);
      else mediaRecorder.stop();
    };
    requestAnimationFrame(tick);
  } catch (err) {
    pathRestore?.();
    $('capStatus').textContent = `Error: ${err.message}`;
    $('capRecordBtn').disabled = false;
    $('capRecordBtn').textContent = '⏺ Start Recording';
    showToast('Capture Error', err.message, 'warn');
  }
}

// ─── MODE SWITCHING ──────────────────────────────────────────────────────────
document.querySelectorAll('[data-transform-scope]').forEach(button => {
  button.addEventListener('click', () => {
    const scope = button.dataset.transformScope;
    if (!['selection', 'scene'].includes(scope)) return;
    S.transformScope = scope;
    syncTransformGizmo();
    setStatus(scope === 'scene' ? 'Transform scope: whole scene' : 'Transform scope: selected points');
  });
});

const toolMap = {
  toolOrbit: 'orbit', toolPan: 'pan', toolZoom: 'zoom-tool',
  toolBox: 'box', toolSphere: 'sphere', toolLasso: 'lasso', toolOutline: 'outline', toolMagic: 'magic',
  toolBrushErase: 'brush-erase', toolBrushSelect: 'brush-select',
  toolPaint: 'paint', toolSmear: 'smear', toolFill: 'fill',
  toolMove: 'move', toolScale: 'scale-tool', toolRotate: 'rotate', toolCrop: 'crop', toolMeasure: 'measure'
};

function setMode(mode) {
  S.mode = mode;
  // Poster composition has its own object transform model. Publish the active
  // Studio navigation mode so the poster overlay can route pointer gestures
  // before the point-cloud editor tries to select or transform raw points.
  window._fumocaStudioMode = mode;
  const posterCompositionEnabled = !!window.FumocaPoster?.getState?.().enabled;
  if (!posterCompositionEnabled && ['move','scale-tool','rotate'].includes(mode) && S.transformScope === 'selection' && !selectedPointCount()) {
    setStatus('Select an object or points first. The whole scene will not be moved automatically.', 'warn');
  }
  const orbiting = mode === 'orbit' || mode === 'pan' || mode === 'zoom-tool';
  controls.enabled = mode === 'orbit';
  // In orbit mode: renderer canvas captures pointer events (OrbitControls needs them)
  // In edit mode: renderer canvas still captures, but we handle them ourselves
  renderer.domElement.style.cursor = mode === 'orbit' ? 'grab' : mode.includes('brush') || mode === 'paint' || mode === 'smear' || mode === 'fill' ? 'none' : mode === 'pan' ? 'move' : 'crosshair';
  Object.entries(toolMap).forEach(([id, m]) => {
    const el = $(id); if (el) el.className = `tool-btn${m === mode ? ' active' : ''}`;
  });
  const ring = $('brushRing');
  if (mode !== 'sphere') window.FumocaSphereBrush?.hide();
  if (mode.includes('brush') || mode === 'paint' || mode === 'smear' || mode === 'fill') {
    ring.style.display = 'block';
    ring.className = mode === 'brush-erase' ? 'erase' : (mode === 'fill' ? 'fill' : '');
  } else { ring.style.display = 'none'; }
  setStatus(`Mode: ${mode.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}`);
  syncTransformGizmo();
  _syncViewportHud();
}

// ─── DISPLAY MODE ────────────────────────────────────────────────────────────
const dispMap = { dispBlob: 'blob', dispDot: 'dot', dispSplat: 'splat', dispColor: 'color', dispOpacity: 'opacity', dispScale: 'scale' };
function setDisplayMode(mode) {
  S.displayMode = mode;
  Object.entries(dispMap).forEach(([id, m]) => {
    const el = $(id); if (el) { el.className = `tool-btn${m === mode ? ' active-lime' : ''}`; }
  });
  rebuildGeometry();
}

// ─── TONE CURVE ──────────────────────────────────────────────────────────────
function _defaultToneCurves() {
  const points = () => [{x:1/3,y:1/3},{x:2/3,y:2/3}];
  return { master:points(), red:points(), green:points(), blue:points() };
}
S.curvePoints = _defaultToneCurves();
function applyToneCurveValue(value, points) {
  const x=clamp(value,0,1),[a,b]=points;
  if(x<=a.x)return a.x>0?x*a.y/a.x:0;
  if(x<=b.x)return a.y+(x-a.x)*(b.y-a.y)/Math.max(1e-5,b.x-a.x);
  return b.x<1?b.y+(x-b.x)*(1-b.y)/(1-b.x):1;
}
function drawToneCurve() {
  const canvas = $('toneCurveCanvas'); if (!canvas) return;
  const ctx = canvas.getContext('2d'), W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 0.5;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath(); ctx.moveTo(W / 4 * i, 0); ctx.lineTo(W / 4 * i, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, H / 4 * i); ctx.lineTo(W, H / 4 * i); ctx.stroke();
  }
  const channels=[['master','#c8ff00'],['red','#ff6b77'],['green','#55e896'],['blue','#68a9ff']];
  for(const [key,color] of channels){
    if(key!=='master'&&S.curveChannel!=='master'&&S.curveChannel!==key)continue;
    const points=S.curvePoints[key];ctx.strokeStyle=color;ctx.globalAlpha=key===S.curveChannel?1:.32;ctx.lineWidth=key===S.curveChannel?2:1;
    ctx.beginPath();ctx.moveTo(0,H);for(const point of points)ctx.lineTo(point.x*W,(1-point.y)*H);ctx.lineTo(W,0);ctx.stroke();
    if(key===S.curveChannel)for(const point of points){ctx.beginPath();ctx.arc(point.x*W,(1-point.y)*H,4,0,Math.PI*2);ctx.fillStyle='#101216';ctx.fill();ctx.strokeStyle=color;ctx.lineWidth=1.5;ctx.stroke();}
  }
  ctx.globalAlpha=1;
}
const curveChannelButtons={curveMaster:'master',curveR:'red',curveG:'green',curveB:'blue'};
$("curveMaster")?.classList.add('active');
for(const [id,channel] of Object.entries(curveChannelButtons))$(id)?.addEventListener('click',()=>{
  S.curveChannel=channel;
  for(const [buttonId,key] of Object.entries(curveChannelButtons))$(buttonId)?.classList.toggle('active',key===channel);
  drawToneCurve();
});
let _curveDragIndex=-1;
const _curveCanvas=$('toneCurveCanvas');
_curveCanvas?.addEventListener('pointerdown',event=>{
  const rect=_curveCanvas.getBoundingClientRect(),points=S.curvePoints[S.curveChannel],x=(event.clientX-rect.left)/rect.width,y=1-(event.clientY-rect.top)/rect.height;
  const nearest=points.map((point,index)=>({index,distance:Math.hypot((point.x-x)*rect.width,(point.y-y)*rect.height)})).sort((a,b)=>a.distance-b.distance)[0];
  if(!nearest||nearest.distance>24)return;
  _curveDragIndex=nearest.index;_curveCanvas.setPointerCapture(event.pointerId);event.preventDefault();
});
_curveCanvas?.addEventListener('pointermove',event=>{
  if(_curveDragIndex<0)return;
  const rect=_curveCanvas.getBoundingClientRect(),points=S.curvePoints[S.curveChannel],point=points[_curveDragIndex];
  point.x=clamp((event.clientX-rect.left)/rect.width,_curveDragIndex===0?0.02:points[0].x+0.04,_curveDragIndex===0?points[1].x-0.04:0.98);
  point.y=clamp(1-(event.clientY-rect.top)/rect.height,0,1);
  drawToneCurve();rebuildGeometry();
});
const finishCurveDrag=()=>{_curveDragIndex=-1;};
_curveCanvas?.addEventListener('pointerup',finishCurveDrag);_curveCanvas?.addEventListener('pointercancel',finishCurveDrag);

// ─── LASSO RENDER ────────────────────────────────────────────────────────────
const lassoSvg = $('lassoSvg');
function renderLasso() {
  lassoSvg.innerHTML = '';
  if (S.mode === 'box' && S.dragStart && S.dragCurrent) {
    const x = Math.min(S.dragStart.x, S.dragCurrent.x), y = Math.min(S.dragStart.y, S.dragCurrent.y);
    const w = Math.abs(S.dragCurrent.x - S.dragStart.x), h = Math.abs(S.dragCurrent.y - S.dragStart.y);
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', x); rect.setAttribute('y', y); rect.setAttribute('width', w); rect.setAttribute('height', h);
    rect.setAttribute('class', 'lasso-shape'); lassoSvg.appendChild(rect);
  } else if (S.lassoPoints.length >= 2) {
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    poly.setAttribute('points', S.lassoPoints.map(p => `${p.x},${p.y}`).join(' '));
    poly.setAttribute('class', 'lasso-ghost'); lassoSvg.appendChild(poly);
  }
  _outlineBar(S.outlinePts?.length && S.mode === 'outline' ? _outlineScreen() : (S.outlinePts?.length ? _outlineScreen() : null));
  if (S.outlinePts?.length) {
    const NS = 'http://www.w3.org/2000/svg', pts = _outlineScreen();
    if (pts.length >= 2) {
      const poly = document.createElementNS(NS, 'polygon');
      poly.setAttribute('points', pts.map(p => `${p.x},${p.y}`).join(' '));
      poly.setAttribute('style', 'fill:rgba(200,255,0,.10);stroke:#c8ff00;stroke-width:1.5;stroke-dasharray:5 4');
      lassoSvg.appendChild(poly);
    }
    pts.forEach((p, i) => {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', p.x); c.setAttribute('cy', p.y); c.setAttribute('r', i === 0 ? 6 : 4);
      c.setAttribute('style', `fill:${i === 0 ? '#c8ff00' : '#ffffff'};stroke:#05070b;stroke-width:1.5;opacity:${p.behind ? 0.3 : 1}`);
      lassoSvg.appendChild(c);
    });
  }
  renderMeasurementOverlay();
}

const _measureRaycaster = new THREE.Raycaster();
function _measurementPointAt(clientX, clientY) {
  if (!S.points || !S.positions) return null;
  const rect = viewport.getBoundingClientRect();
  const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  const distance = camera.position.distanceTo(controls.target);
  _measureRaycaster.params.Points.threshold = Math.max(1e-6, 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 10 / Math.max(1, rect.height));
  _measureRaycaster.setFromCamera(ndc, camera);
  const hit = _measureRaycaster.intersectObject(S.points, false)[0];
  if (!hit) return null;
  const indices = S.points.geometry.getAttribute('sourceIndex');
  const sourceIndex = indices ? Math.round(indices.array[hit.index]) : hit.index;
  if (!Number.isFinite(sourceIndex) || sourceIndex < 0 || sourceIndex * 3 + 2 >= S.positions.length) return { point: hit.point.clone(), index: null };
  return { point: new THREE.Vector3(S.positions[sourceIndex * 3], S.positions[sourceIndex * 3 + 1], S.positions[sourceIndex * 3 + 2]), index: sourceIndex };
}
// the splat under the cursor (Clone Stamp and other tools): on the real surface,
// not the first faint floater the ray happens to graze in front of it
function _surfacePointAt(clientX, clientY) {
  if (!S.points || !S.positions) return null;
  const rect = viewport.getBoundingClientRect();
  const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  const distance = camera.position.distanceTo(controls.target);
  const px = 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(1, rect.height);
  // the cursor's reach is a few pixels on screen: wide far away, narrow up close
  const far = Math.max(distance * 4, camera.position.distanceTo(controls.target) + 10);
  _measureRaycaster.params.Points.threshold = Math.max(1e-6, px * 6 * far / Math.max(1e-6, distance));
  _measureRaycaster.setFromCamera(ndc, camera);
  const raw = _measureRaycaster.intersectObject(S.points, false).filter(h => (h.distanceToRay ?? 0) <= px * 6 * Math.max(h.distance, 1e-6) / Math.max(1e-6, distance));
  if (!raw.length) return null;
  const idxAttr = S.points.geometry.getAttribute('sourceIndex');
  const hits = [];
  for (const h of raw) {
    const i = idxAttr ? Math.round(idxAttr.array[h.index]) : h.index;
    if (!(i >= 0) || i * 3 + 2 >= S.positions.length || (S.alive && !S.alive[i])) continue;
    if (S.opacity && S.opacity[i] < 0.25) continue;   // mist and haze are not the surface
    hits.push({ i, d: h.distance, ray: h.distanceToRay ?? 0 });
  }
  if (!hits.length) return _measurementPointAt(clientX, clientY);
  hits.sort((a, b) => a.d - b.d);
  // the first depth where splats pile up is the surface; lone splats in front are floaters
  const win = Math.max(px * 4, distance * 0.006);
  // a window's depth scales with how far it is (a thin skin far away, thinner up close)
  const counts = [];
  for (let a = 0, b = 0; a < hits.length; a++) { const w = win * Math.max(0.2, hits[a].d / Math.max(1e-6, distance)); while (b < hits.length && hits[b].d - hits[a].d <= w) b++; counts.push([a, b]); }
  const most = Math.max(...counts.map(([a, b]) => b - a));
  let best = null;
  for (const [a, b] of counts) if (b - a >= Math.max(Math.min(4, hits.length), most * 0.3)) { best = hits.slice(a, b); break; }
  best ||= hits.slice(0, 1);
  // the splat of that layer closest to the cursor's ray
  best.sort((a, b) => a.ray - b.ray);
  const i = best[0].i;
  return { point: new THREE.Vector3(S.positions[i * 3], S.positions[i * 3 + 1], S.positions[i * 3 + 2]), index: i };
}
window.FumocaPickSplat = (clientX, clientY) => _surfacePointAt(clientX, clientY);
window.FumocaPickSurface = window.FumocaPickSplat;
function _plainEndpoint(e) { if (!e) return null; const p = e.point; return { index: e.index ?? null, sigma: e.sigma || 0, point: p ? (Array.isArray(p) ? p.slice(0, 3) : [p.x, p.y, p.z]) : null }; }
function _liveEndpoint(e) { if (!e) return null; const p = e.point; return { index: e.index ?? null, sigma: e.sigma || 0, point: p ? (Array.isArray(p) ? new THREE.Vector3(p[0], p[1], p[2]) : (p.isVector3 ? p.clone() : new THREE.Vector3(p.x, p.y, p.z))) : null }; }
function _measurementPosition(endpoint) {
  if (endpoint?.index != null && S.positions && endpoint.index * 3 + 2 < S.positions.length) {
    return new THREE.Vector3(S.positions[endpoint.index * 3], S.positions[endpoint.index * 3 + 1], S.positions[endpoint.index * 3 + 2]);
  }
  return endpoint?.point?.clone?.() || null;
}
// how far an end can be off: splats are soft, so the surface is only as sharp as the splats around it are close
function _endpointSigma(endpoint) {
  const p = _measurementPosition(endpoint); if (!p || !S.positions) return 0;
  const P = S.positions, n = S.alive?.length || 0, K = 10, best = new Float64Array(K).fill(Infinity);
  for (let i = 0; i < n; i++) {
    if (S.alive && !S.alive[i]) continue;
    const dx = P[i * 3] - p.x, dy = P[i * 3 + 1] - p.y, dz = P[i * 3 + 2] - p.z, d = dx * dx + dy * dy + dz * dz;
    if (d >= best[K - 1] || d === 0) continue;
    let j = K - 1; while (j > 0 && best[j - 1] > d) { best[j] = best[j - 1]; j--; } best[j] = d;
  }
  const ds = [...best].filter(Number.isFinite).map(Math.sqrt);
  if (!ds.length) return 0;
  // the typical gap between splats here; an end sits somewhere within about half of it
  return ds[Math.floor(ds.length / 2)] * 0.6;
}
function _measureLabel(distance, item = null) {
  const multiplier = Math.max(0.000001, Number($('measureMultiplier')?.value) || 1);
  const unit = $('measureUnit')?.value || 'units';
  const base = `${(distance * multiplier).toPrecision(4)} ${unit}`;
  const err = (item ? Math.hypot(item.a?.sigma || 0, item.b?.sigma || 0) : 0) * multiplier + distance * multiplier * (S._measureCalRel || 0);
  if (!(err > 0)) return base;
  if (unit === 'm' && err < 0.1) return `${base} ± ${(err * 100).toPrecision(2)} cm`;
  if (unit === 'cm' && err < 1) return `${base} ± ${(err * 10).toPrecision(2)} mm`;
  return `${base} ± ${err.toPrecision(2)} ${unit}`;
}
function renderMeasurementOverlay() {
  const svg = $('lassoSvg');
  if (!svg) return;
  svg.querySelectorAll('.measurement-mark').forEach(node => node.remove());
  const rect = viewport.getBoundingClientRect(), w = rect.width, h = rect.height;
  if (!w || !h) return;
  const project = point => {
    const p = point.clone().project(camera);
    if (p.z < -1 || p.z > 1) return null;
    return { x: (p.x * .5 + .5) * w, y: (-p.y * .5 + .5) * h };
  };
  const marker = p => {
    const el = document.createElementNS('http://www.w3.org/2000/svg','circle');
    el.setAttribute('cx',p.x);el.setAttribute('cy',p.y);el.setAttribute('r','5');el.setAttribute('fill','#c8ff00');el.setAttribute('stroke','#101208');el.setAttribute('stroke-width','2');el.setAttribute('class','measurement-mark');svg.appendChild(el);
  };
  const addLabel = (p,text) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg','text');
    el.setAttribute('x',p.x);el.setAttribute('y',p.y-8);el.setAttribute('text-anchor','middle');el.setAttribute('fill','#dfff72');el.setAttribute('font-size','12');el.setAttribute('font-weight','700');el.setAttribute('paint-order','stroke');el.setAttribute('stroke','#090b07');el.setAttribute('stroke-width','4');el.setAttribute('class','measurement-mark');el.textContent=text;svg.appendChild(el);
  };
  // finished measurements are drawn in the 3D scene (measure-studio.js) so they show in recordings too
  for (const item of (window.FumocaMeasureStudio ? [] : S.measurements)) {
    const pa=_measurementPosition(item.a), pb=_measurementPosition(item.b); if(!pa||!pb) continue;
    const a=project(pa), b=project(pb); if(!a||!b) continue;
    const el=document.createElementNS('http://www.w3.org/2000/svg','line');
    el.setAttribute('x1',a.x);el.setAttribute('y1',a.y);el.setAttribute('x2',b.x);el.setAttribute('y2',b.y);el.setAttribute('stroke','#c8ff00');el.setAttribute('stroke-width','2');el.setAttribute('stroke-dasharray','5 3');el.setAttribute('class','measurement-mark');svg.appendChild(el);
    marker(a);marker(b);addLabel({x:(a.x+b.x)/2,y:(a.y+b.y)/2},_measureLabel(pa.distanceTo(pb),item));
  }
  if (S.measurementStart) { const point=_measurementPosition(S.measurementStart); const p=point&&project(point); if(p) marker(p); }
}
window._fumocaMeasurePos = (endpoint) => _measurementPosition(endpoint);
window.renderMeasurementList = () => renderMeasurementList();
function renderMeasurementList() {
  window.dispatchEvent(new CustomEvent('fumoca:measurementsChanged'));
  const list=$('measurementsList'); if(!list) return;
  list.replaceChildren();
  if(!S.measurements.length){list.textContent='No measurements yet.';return;}
  S.measurements.forEach((item,index)=>{
    const row=document.createElement('div');row.style.cssText='display:flex;align-items:center;justify-content:space-between;gap:8px;margin:4px 0';
    const text=document.createElement('span');text.textContent=`${index+1}. ${_measureLabel(_measurementPosition(item.a).distanceTo(_measurementPosition(item.b)),item)}`;
    const name=document.createElement('input');name.type='text';name.placeholder='Name (e.g. Wheel)';name.value=item.label||'';name.maxLength=40;
    name.style.cssText='flex:1;min-width:0;padding:4px 6px;background:var(--surface2);border:1px solid var(--border2);border-radius:6px;color:var(--text);font-size:11px';
    name.addEventListener('change',()=>{item.label=name.value.trim();window.dispatchEvent(new CustomEvent('fumoca:measurementsChanged'));});
    row.append(name);
    const remove=document.createElement('button');remove.type='button';remove.className='ac-btn';remove.textContent='Remove';remove.addEventListener('click',()=>{S.measurements.splice(index,1);renderMeasurementList();renderMeasurementOverlay();});
    row.append(text,remove);list.appendChild(row);
  });
}
controls.addEventListener('change',renderMeasurementOverlay);
$('measureMultiplier')?.addEventListener('input',()=>{renderMeasurementList();renderMeasurementOverlay();});
$('measureUnit')?.addEventListener('change',()=>{renderMeasurementList();renderMeasurementOverlay();});
$('calibrateMeasureBtn')?.addEventListener('click',()=>{
  const item=S.measurements[S.measurements.length-1],known=Number($('measureKnownLength')?.value);
  if(!item)return showToast('Measure a known distance first','Create a measurement on the subject, then enter its real length.','warn');
  if(!(known>0&&Number.isFinite(known)))return showToast('Enter a known length','Use a real measurement in the selected unit.','warn');
  const a=_measurementPosition(item.a),b=_measurementPosition(item.b),sourceDistance=a&&b?a.distanceTo(b):0;
  if(!(sourceDistance>0))return showToast('Invalid measurement','Select two distinct points on the subject.','warn');
  const unit=$('measureUnit').value||'units';
  $('measureMultiplier').value=String(known/sourceDistance);
  // the scale is only as sure as that measurement's two ends were: longer known things calibrate better
  S._measureCalRel=Math.min(0.3,Math.hypot(item.a?.sigma||0,item.b?.sigma||0)/sourceDistance);
  $('measureCalibrationStatus').textContent=`Calibrated from the latest measurement: ${sourceDistance.toPrecision(4)} source units = ${known} ${unit}. Scale good to about ±${(S._measureCalRel*100).toPrecision(2)}%${S._measureCalRel>0.02?' — measure something longer to calibrate more precisely':''}.`;
  renderMeasurementList();renderMeasurementOverlay();showToast('Scale calibrated',`Measurements now use ${unit}.`,'ok');
});
$('measurePreset')?.addEventListener('change',()=>{
  const v=$('measurePreset').value; if(!v) return;
  const [len,unit]=v.split('|'); $('measureKnownLength').value=len; $('measureUnit').value=unit;
  $('measurePreset').value='';
  $('calibrateMeasureBtn').click();
});
$('measureMetric')?.addEventListener('change',()=>{
  // LiDAR / AR phone scans are typically within about 1–2 % of real size
  if($('measureMetric').checked){ S._measureCalRel=0.015; $('measureMultiplier').value='1'; $('measureUnit').value='m'; $('measureCalibrationStatus').textContent='Real size: this scan is in metres (phone LiDAR / AR scans are typically within about 1–2 %).'; }
  else { S._measureCalRel=0; $('measureCalibrationStatus').textContent='Uncalibrated — distances display in source units.'; }
  $('measureMultiplier').dispatchEvent(new Event('input')); renderMeasurementList(); renderMeasurementOverlay();
});
// a scan from a LiDAR / AR app says so in its file: then it is already in metres
window.addEventListener('fumoca:fileLoaded',()=>{
  const app=S.metricApp; S.metricApp=null; if(!app||!$('measureMetric')) return;
  $('measureMetric').checked=true; $('measureMetric').dispatchEvent(new Event('change'));
  $('measureCalibrationStatus').textContent=`Real size: made with ${app}, which saves real metres.`;
});
$('clearMeasurementsBtn')?.addEventListener('click',()=>{S.measurements=[];S.measurementStart=null;renderMeasurementList();renderMeasurementOverlay();showToast('Measurements cleared');});

// ─── POINTER EVENTS ──────────────────────────────────────────────────────────
// Helper: get viewport-relative coordinates from a pointer event
function _vpCoords(e) {
  const vp = document.getElementById('viewport');
  const rect = vp.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

let _brushActive = false, _brushTimer;
renderer.domElement.addEventListener('dblclick', e => {
  if (!S.positions || !S.alive?.length) return;
  if (S.mode === 'outline') { e.preventDefault(); e.stopPropagation(); finishOutline(e); return; }
  if (S.mode === 'measure' || S.mode === 'paint' || S.mode === 'brush-erase') return;
  e.preventDefault();
  e.stopPropagation();
  const { x, y } = _vpCoords(e);
  if (!selectSubjectAtScreen(x, y, 48)) {
    S.selected.fill(0);
    for (let i = 0; i < S.alive.length; i++) {
      if (S.alive[i] && !S.layerHidden?.[i]) S.selected[i] = 1;
    }
    rebuildGeometry();
    if (typeof refreshTransformSourceMap === 'function') refreshTransformSourceMap();
    syncTransformGizmo();
    setStatus(`Double-click: selected whole subject (${fmt(selectedPointCount())} points)`, 'ok');
  } else {
    setStatus(`Double-click: selected subject (${fmt(selectedPointCount())} points)`, 'ok');
  }
});

// ─── OUTLINE WITH POINTS ─────────────────────────────────────────────────────
// Dots sit on the scan's surface (3D), so you can orbit between clicks. Closing
// the outline selects only the visible surface inside it (never the far side).
S.outlinePts = [];
function _outlineScreen() {
  const vp = document.getElementById('viewport'); const W = vp.clientWidth, H = vp.clientHeight;
  camera.updateMatrixWorld(true);
  return S.outlinePts.map(p => { const v = p.clone().project(camera); return { x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H, behind: v.z > 1 }; });
}
// The dot stays exactly under the cursor, at the depth of the nearest surface there.
function _outlineDotAt(clientX, clientY) {
  if (!S.points || !S.positions) return null;
  const rect = viewport.getBoundingClientRect();
  const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  const distance = camera.position.distanceTo(controls.target);
  _measureRaycaster.params.Points.threshold = Math.max(1e-6, 2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 6 / Math.max(1, rect.height));
  _measureRaycaster.setFromCamera(ndc, camera);
  const hits = _measureRaycaster.intersectObject(S.points, false);
  if (!hits.length) return null;
  // the first SOLID splat along the ray (haze and floaters in front don't count)
  const src = S.points.geometry.getAttribute('sourceIndex');
  const solid = hits.filter(h => { const i = src ? Math.round(src.array[h.index]) : h.index; return (S.opacity?.[i] ?? 1) >= 0.35 && !S.layerHidden?.[i]; });
  const use = solid.length ? solid : hits;
  const d = Math.min(...use.slice(0, 8).map(h => h.distance));
  return _measureRaycaster.ray.at(d, new THREE.Vector3());
}
function finishOutline(e = {}) {
  if (S.outlinePts.length < 3) { setStatus('Place at least 3 dots around the area first', 'warn'); return false; }
  const pts = _outlineScreen();
  if (pts.some(p => p.behind)) { setStatus('Turn the view so every dot is in front of you, then finish the outline', 'warn'); return false; }
  S.outlinePts = [];
  selectByLasso(pts, { additive: !!e.shiftKey, subtract: !!e.altKey });
  renderLasso(); syncTransformGizmo();
  setStatus(`Outline selected ${fmt(selectedPointCount())} splats on the visible surface`, 'ok');
  return true;
}
function cancelOutline() { if (S.outlinePts.length) { S.outlinePts = []; renderLasso(); setStatus('Outline cleared'); } }
// Floating bar next to the outline, so finishing is obvious.
function _outlineBar(pts) {
  let bar = document.getElementById('outlineBar');
  if (!pts || pts.length < 1) { if (bar) bar.style.display = 'none'; return; }
  if (!bar) {
    bar = document.createElement('div'); bar.id = 'outlineBar';
    bar.style.cssText = 'position:absolute;z-index:30;display:flex;gap:6px;padding:6px;border-radius:10px;background:rgba(5,7,11,.88);border:1px solid rgba(200,255,0,.35);box-shadow:0 6px 20px rgba(0,0,0,.4);font:600 12px/1 inherit;pointer-events:auto';
    bar.innerHTML = '<button type="button" class="ac-btn lime" data-o="ok">✓ Select inside</button><button type="button" class="ac-btn" data-o="undo">↶ Undo dot</button><button type="button" class="ac-btn" data-o="clear">✕ Clear</button>';
    bar.addEventListener('pointerdown', e => e.stopPropagation());
    bar.addEventListener('click', e => {
      const b = e.target.closest('[data-o]'); if (!b) return; e.stopPropagation();
      if (b.dataset.o === 'ok') finishOutline(e); else if (b.dataset.o === 'undo') { S.outlinePts.pop(); renderLasso(); } else cancelOutline();
    });
    document.getElementById('viewport').appendChild(bar);
  }
  const ok = bar.querySelector('[data-o=ok]');
  ok.disabled = pts.length < 3; ok.style.opacity = pts.length < 3 ? .5 : 1;
  ok.textContent = pts.length < 3 ? `Place ${3 - pts.length} more dot${3 - pts.length === 1 ? '' : 's'}` : '✓ Select inside';
  const vp = document.getElementById('viewport'), W = vp.clientWidth, H = vp.clientHeight;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const x = Math.max(8, Math.min(W - 300, (Math.min(...xs) + Math.max(...xs)) / 2 - 140));
  const y = Math.max(8, Math.min(H - 48, Math.max(...ys) + 18));
  bar.style.left = x + 'px'; bar.style.top = y + 'px'; bar.style.display = 'flex';
}
window.FumocaOutline = { finish: finishOutline, cancel: cancelOutline, points: () => S.outlinePts.length, dotAt: (x, y) => _outlineDotAt(x, y) };
window.addEventListener('keydown', e => {
  if (!S.outlinePts?.length || /input|textarea|select/i.test(e.target?.tagName || '')) return;
  if (e.key === 'Enter') { e.preventDefault(); finishOutline(e); }
  else if (e.key === 'Escape') { e.preventDefault(); cancelOutline(); }
  else if (e.key === 'Backspace') { e.preventDefault(); S.outlinePts.pop(); renderLasso(); }
});

renderer.domElement.addEventListener('pointerdown', e => {
  if (S.mode === 'orbit') return;
  if (S.mode === 'outline') {
    e.preventDefault(); e.stopPropagation();
    const { x, y } = _vpCoords(e);
    const pts = _outlineScreen();
    if (pts.length >= 3 && Math.hypot(pts[0].x - x, pts[0].y - y) <= 12) { finishOutline(e); return; }
    const dot = _outlineDotAt(e.clientX, e.clientY);
    if (!dot) { setStatus('Click on the scan itself to place a dot (zoom closer if needed)', 'warn'); return; }
    S.outlinePts.push(dot);
    renderLasso();
    setStatus(`${S.outlinePts.length} dot${S.outlinePts.length === 1 ? '' : 's'} — keep going around the edge; click the first dot, double-click or press Enter to select. Backspace undoes a dot, Esc clears.`);
    return;
  }
  if (S.mode === 'measure') {
    e.preventDefault();e.stopPropagation();
    // on the real surface, not a faint floater in front of it (measurements were off by the mist)
    const endpoint=_surfacePointAt(e.clientX,e.clientY);
    if(!endpoint){showToast('No splat point hit','Zoom closer and click directly on the subject.','warn');return;}
    endpoint.sigma=_endpointSigma(endpoint);
    if(!S.measurementStart){S.measurementStart=endpoint;setStatus('First endpoint set — click the second point','ok');}
    else {const start=S.measurementStart;const it={a:start,b:endpoint};S.measurements.push(it);S.measurementStart=null;renderMeasurementList();setStatus(`Measured ${_measureLabel(_measurementPosition(start).distanceTo(_measurementPosition(endpoint)),it)}`,'ok');}
    renderMeasurementOverlay();return;
  }
  // Let TransformControls handle the event when the pointer is on the gizmo.
  // Do NOT block free-drag move on the cloud — that was leaving the model "stuck"
  // when objectChange did not fire. Only skip if a gizmo drag already started.
  if (_gizmoGesture) return;
  e.stopPropagation();
  _brushActive = true;
  const {x, y} = _vpCoords(e);
  S.dragging = true; S.dragStart = { x, y }; S.dragCurrent = { x, y };
  if (['move', 'scale-tool', 'rotate'].includes(S.mode)) _noteMoveStart();
  if (S.mode === 'lasso') S.lassoPoints = [{ x, y }];
  if (S.mode === 'magic') { window._smartSelectPending = true; _brushActive = false; S.dragging = false; return; }
  if (['move','scale-tool','rotate'].includes(S.mode)) {
    if (!selectedPointCount()) {
      // Never grab the whole scan by surprise: moving needs a selection (or the gizmo / Transform tab)
      setStatus(`Select what to ${S.mode === 'move' ? 'move' : S.mode === 'rotate' ? 'turn' : 'scale'} first — nothing was changed`, 'warn');
      S.dragging = false; _brushActive = false; return;
    }
    // nothing moves until the pointer really travels (a long, still hold never drags)
    S._moveArmed = false; S._movePressAt = { x, y };
    pushHistory(`${S.mode} selection`);
  }
  if (S.mode === 'brush-erase' || S.mode === 'brush-select' || S.mode === 'paint' || S.mode === 'smear' || S.mode === 'fill' || S.mode === 'sphere') {
    S._strokeSurface = null;
    pushHistory(S.mode);
    const depthOn = document.getElementById('depthBrushToggle')?.checked;
    if (S.mode === 'sphere') {
      _sphereSubtract = !!e.altKey;
      const n = selectSphereAtScreen(x,y); rebuildGeometry();
      setStatus(n ? `Sphere: ${fmt(selectedPointCount())} selected` : 'Sphere: point at the object (nothing under the cursor)', n ? 'ok' : 'warn');
    } else if (depthOn && S.mode === 'brush-select' && window.FumocaSmartSelect) {
      window.FumocaSmartSelect.smartBrush(x, y, S.brushSize, true);
      rebuildGeometry();
    } else {
      applyBrush(x, y);
    }
  }
  renderLasso();
});
function _endStuckDrag(reason) {
  if (!S.dragging && !_brushActive && !_gizmoGesture) return;
  _brushActive = false; clearTimeout(_brushTimer);
  if (_gizmoGesture) { try { endGizmoGesture(); } catch (_) { _gizmoGesture = false; } }
  if (['move','scale-tool','rotate'].includes(S.mode) && S.dragging) { window.FumocaGaussianRenderer?.invalidateSort(); rebuildGeometry(); syncTransformGizmo(); captureGizmoTransform?.(); }
  _xformPivot = null; _xformIndices = null;
  S.dragging = false; S.dragStart = null; S.dragCurrent = null; S.lassoPoints = []; S._moveArmed = false;
  renderLasso();
  if (reason) console.info('[Studio] drag ended:', reason);
}
window.addEventListener('pointercancel', () => _endStuckDrag('cancelled'));
window.addEventListener('blur', () => _endStuckDrag('window lost focus'));
document.addEventListener('visibilitychange', () => { if (document.hidden) _endStuckDrag('tab hidden'); });
window.addEventListener('pointermove', e => {
  // the button was let go somewhere we didn't hear about (outside the window, over a popup): stop
  if ((S.dragging || _brushActive) && e.pointerType === 'mouse' && e.buttons === 0) { _endStuckDrag('button released outside'); return; }
  const ring = $('brushRing');
  if (S.mode.includes('brush') || S.mode === 'paint' || S.mode === 'smear' || S.mode === 'fill') {
    ring.style.left = e.clientX + 'px'; ring.style.top = e.clientY + 'px';
    const d = S.brushSize * 2;
    ring.style.width = d + 'px'; ring.style.height = d + 'px';
    ring.style.display = 'block';
  } else { ring.style.display = 'none'; }
  if (_gizmoGesture) {
    // Poll gizmo target every move so we are not solely dependent on objectChange events.
    applyGizmoDelta();
    return;
  }
  if (!S.dragging) return;
  const {x, y} = _vpCoords(e);
  S.dragCurrent = { x, y };
  if (S.mode === 'lasso') {
    const last = S.lassoPoints[S.lassoPoints.length - 1];
    if (!last || Math.hypot(last.x - x, last.y - y) > 4) S.lassoPoints.push({ x, y });
  }
  if (['move','scale-tool','rotate'].includes(S.mode) && S.dragStart && !S._moveArmed) {
    const p0 = S._movePressAt || S.dragStart;
    if (Math.hypot(x - p0.x, y - p0.y) < 6) return;   // still holding: nothing moves
    S._moveArmed = true; S.dragStart = { x, y };
  }
  if (['move','scale-tool','rotate'].includes(S.mode) && S.dragStart) {
    const dx=x-S.dragStart.x, dy=y-S.dragStart.y;
    if (dx || dy) {
      transformSelection(S.mode, dx, dy, false);
      S.dragStart = { x, y };
      _pokePositionAttribute();
    }
  }
  if ((S.mode === 'pan' || S.mode === 'zoom-tool') && S.dragStart) {
    const dx=x-S.dragStart.x,dy=y-S.dragStart.y;
    if(S.mode==='pan') {
      const distance=camera.position.distanceTo(controls.target),units=2*distance*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))/Math.max(1,viewport.clientHeight);
      const delta=new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion).multiplyScalar(-dx*units).addScaledVector(new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion),dy*units);
      camera.position.add(delta);controls.target.add(delta);controls.update();
    } else {
      const factor=Math.exp(dy*.01),offset=camera.position.clone().sub(controls.target).multiplyScalar(factor);camera.position.copy(controls.target).add(offset);controls.update();
    }
    S.dragStart={x,y};
  }
  if ((S.mode === 'brush-erase' || S.mode === 'brush-select' || S.mode === 'paint' || S.mode === 'smear' || S.mode === 'fill' || S.mode === 'sphere') && _brushActive) {
    clearTimeout(_brushTimer);
    const _ex = x, _ey = y;
    _brushTimer = setTimeout(() => {
      const depthOn = document.getElementById('depthBrushToggle')?.checked;
      if (S.mode === 'sphere') {
        selectSphereAtScreen(_ex,_ey); rebuildGeometry();
      } else if (depthOn && S.mode === 'brush-select' && window.FumocaSmartSelect) {
        window.FumocaSmartSelect.smartBrush(_ex, _ey, S.brushSize, true);
        rebuildGeometry();
      } else {
        applyBrush(_ex, _ey);
      }
    }, 8);
  }
  renderLasso();
});
window.addEventListener('pointerup', e => {
  // One-shot smart object select mode
  if (window._smartSelectPending && window.FumocaSmartSelect && S.alive) {
    window._smartSelectPending = false;
    pushHistory('smart select object');
    const {x, y} = _vpCoords(e);
    const count = window.FumocaSmartSelect.selectObject(x, y);
    rebuildGeometry();
    setStatus(`Smart selected ${fmt(count)} points`, 'ok');
    return;
  }
  _brushActive = false;
  if (!S.dragging) return;
  const {x, y} = _vpCoords(e);
  if (['move', 'scale-tool', 'rotate'].includes(S.mode) && S._moveStart) _collideAfterMove();
  if (S.mode === 'box' && S.dragStart && S.dragCurrent) {
    const dx = Math.abs(S.dragCurrent.x - S.dragStart.x), dy = Math.abs(S.dragCurrent.y - S.dragStart.y);
    if (dx <= 7 && dy <= 7) {
      // A click in Select mode picks the nearest visible subject/layer. Dragging
      // still performs normal box selection.
      if (!selectSubjectAtScreen(x, y)) selectByBox(S.dragStart.x, S.dragStart.y, S.dragCurrent.x, S.dragCurrent.y, { additive: e.shiftKey, subtract: e.altKey });
    } else selectByBox(S.dragStart.x, S.dragStart.y, S.dragCurrent.x, S.dragCurrent.y, { additive: e.shiftKey, subtract: e.altKey });
  }
  if (S.mode === 'crop' && S.dragStart && S.dragCurrent) {
    // Cropping deletes everything outside the box: never on a stray drag. The box is
    // shown as a selection first and only applied when you confirm.
    if (Math.abs(S.dragCurrent.x - S.dragStart.x) < 12 || Math.abs(S.dragCurrent.y - S.dragStart.y) < 12) {
      setStatus('Crop: drag a box around what you want to keep (nothing was removed).', 'warn');
    } else {
      selectByBox(S.dragStart.x,S.dragStart.y,S.dragCurrent.x,S.dragCurrent.y,{ through: true });
      rebuildGeometry(); _askCrop();
    }
  }
  if (S.mode === 'lasso' && S.lassoPoints.length >= 3) selectByLasso(S.lassoPoints, { additive: e.shiftKey, subtract: e.altKey });
  if (['box','sphere','lasso'].includes(S.mode)) syncTransformGizmo();
  if (['move','scale-tool','rotate'].includes(S.mode)) { window.FumocaGaussianRenderer?.invalidateSort(); rebuildGeometry(); syncTransformGizmo(); captureGizmoTransform(); _xformIndices = null; _xformPivot = null; _xformStartPos = null; _xformStartScale = null; _xformStartScaleXYZ = null; _xformStartRot = null; _xformAccum = null; }
  _xformPivot = null; _xformIndices = null;
  S.dragging = false; S.dragStart = null; S.dragCurrent = null; S.lassoPoints = [];
  renderLasso();
});
window.addEventListener('mouseleave', () => $('brushRing').style.display = 'none');
// Crop confirmation: keep only the box's contents, or not
function _askCrop() {
  let bar = document.getElementById('fumocaCropConfirm');
  const keep = selectedPointCount(), total = S.alive.reduce((a, b) => a + b, 0);
  if (!bar) {
    bar = document.createElement('div'); bar.id = 'fumocaCropConfirm';
    bar.style.cssText = 'position:absolute;top:56px;left:50%;transform:translateX(-50%);z-index:60;display:flex;gap:8px;align-items:center;padding:8px 12px;border-radius:12px;background:rgba(12,14,18,.92);border:1px solid rgba(200,255,0,.45);color:#eee;font:600 12px system-ui;box-shadow:0 8px 24px rgba(0,0,0,.4)';
    bar.innerHTML = '<span id="fumocaCropText"></span><button type="button" class="ac-btn lime" id="fumocaCropYes">✂️ Crop to this</button><button type="button" class="ac-btn" id="fumocaCropNo">Cancel</button>';
    ($('viewport') || document.body).appendChild(bar);
    bar.querySelector('#fumocaCropYes').addEventListener('click', () => _doCrop(true));
    bar.querySelector('#fumocaCropNo').addEventListener('click', () => _doCrop(false));
  }
  bar.querySelector('#fumocaCropText').textContent = keep ? `Keep ${fmt(keep)} of ${fmt(total)} splats and remove the rest?` : 'The box holds nothing: nothing will be removed.';
  bar.querySelector('#fumocaCropYes').disabled = !keep;
  bar.style.display = 'flex';
  setStatus('Crop: the highlighted part stays. Confirm (Enter) or cancel (Esc).', 'ok');
}
function _doCrop(yes) {
  const bar = document.getElementById('fumocaCropConfirm'); if (bar) bar.style.display = 'none';
  if (!yes || !selectedPointCount()) { S.selected.fill(0); rebuildGeometry(); setStatus('Crop cancelled: nothing was removed.', 'ok'); return; }
  pushHistory('crop to box');
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && !S.selected[i]) S.alive[i] = 0;
  S.selected.fill(0); rebuildGeometry(); setStatus('Cropped to the box. Ctrl+Z brings the rest back.', 'ok');
}
window.addEventListener('keydown', (e) => {
  const bar = document.getElementById('fumocaCropConfirm'); if (!bar || bar.style.display === 'none') return;
  if (e.key === 'Enter') { e.preventDefault(); _doCrop(true); } else if (e.key === 'Escape') { e.preventDefault(); _doCrop(false); }
});

// ─── RESIZE ──────────────────────────────────────────────────────────────────
function onResize() {
  const pane = document.getElementById('fumocaSplatPane');
  const usePane = pane && pane.clientWidth > 2 && pane.clientHeight > 2;
  const vp = usePane ? pane : $('viewport');
  const W = vp.clientWidth, H = vp.clientHeight;
  camera.aspect = W / Math.max(H, 1); camera.updateProjectionMatrix();
  renderer.setSize(W, H, false); // false = don't set canvas CSS size (already 100%)
  window.FumocaGaussianRenderer?.setViewport(W, H);
  resizeBgCanvas(); resizeBlobCanvas();
  drawToneCurve();
  renderMeasurementOverlay();
}


// ── Gap fill / collect from image UI ─────────────────────────────
(function setupGapFillUI() {
  const $id = (id) => document.getElementById(id);
  const syncFillState = () => {
    const GF = window.FumocaGapFill;
    if (!GF) return;
    const mode = $id('fillColourMode')?.value || 'hybrid';
    GF.setColourMode(mode);
    const dens = (Number($id('fillDensity')?.value) || 100) / 100;
    GF.setDensity(dens);
    if ($id('fillDensityVal')) $id('fillDensityVal').textContent = dens.toFixed(1) + '×';
    GF.state.opacity = (Number($id('fillOverlay')?.value) || 45) / 100;
    if ($id('fillOverlayVal')) $id('fillOverlayVal').textContent = Math.round(GF.state.opacity * 100) + '%';
    GF.state.offsetX = Number($id('fillOffX')?.value) || 0;
    GF.state.offsetY = Number($id('fillOffY')?.value) || 0;
    GF.state.scale = (Number($id('fillImgScale')?.value) || 100) / 100;
    if ($id('fillImgScaleVal')) $id('fillImgScaleVal').textContent = GF.state.scale.toFixed(2) + '×';
    GF.state.showOverlay = $id('fillShowOverlay')?.checked !== false;
  };
  ['fillColourMode','fillDensity','fillOverlay','fillOffX','fillOffY','fillImgScale','fillShowOverlay'].forEach((id) => {
    $id(id)?.addEventListener('input', syncFillState);
    $id(id)?.addEventListener('change', syncFillState);
  });
  $id('fillImagePickBtn')?.addEventListener('click', () => $id('fillImageFile')?.click());
  $id('fillImageFile')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f || !window.FumocaGapFill) return;
    try {
      await window.FumocaGapFill.loadImageFromFile(f);
      if ($id('fillImageName')) $id('fillImageName').textContent = f.name + ' · align overlay, then Fill brush';
      setStatus('Reference image loaded — activate Fill (I) and paint gaps', 'ok');
      syncFillState();
    } catch (err) {
      setStatus(err.message || 'Image load failed', 'warn');
    }
  });
  $id('fillClearImgBtn')?.addEventListener('click', () => {
    window.FumocaGapFill?.clearImage();
    if ($id('fillImageName')) $id('fillImageName').textContent = 'No image — using neighbours';
    setStatus('Reference image cleared', 'ok');
  });
  $id('fillActivateBtn')?.addEventListener('click', () => {
    setMode('fill');
    syncFillState();
    const ring = document.getElementById('brushRing');
    if (ring) {
      const d = (window.S?.brushSize || 28) * 2;
      ring.style.width = d + 'px';
      ring.style.height = d + 'px';
      ring.className = 'fill';
      ring.style.display = 'block';
    }
    setStatus('Fill brush active — drag over the gap on the scan. Tip: raise Point scale if gaps are hard to see', 'ok');
  });
  syncFillState();
})();

// ─── ANIMATE ────────────────────────────────────────────────────────────────
let _lastViewportRender = 0;
function animate(now = performance.now()) {
  requestAnimationFrame(animate);
  // something full-screen is on top (the 360° player): don't draw the scan behind it
  if (window._fumocaViewPaused) return;
  const nPts = S.alive?.length || 0;
  // Big scans used to be held to ~20 fps here. With smooth view on (lighter splats / fewer pixels
  // while moving) every frame is drawn; without it, the old caps keep weak computers responsive.
  const smooth = window.FumocaSmoothView?.on;
  const frameInterval = smooth ? 0 : nPts > 600000 ? 48 : nPts > 350000 ? 33 : nPts > 150000 ? 22 : 16;
  if (now - _lastViewportRender < frameInterval) return;
  _lastViewportRender = now;
  controls.update();
  renderer.render(scene, camera);
  if (S.outlinePts?.length) renderLasso();   // keep outline dots on the surface while orbiting
  // Reference photo overlay for Fill / collect-from-image
  try {
    const GF = window.FumocaGapFill;
    if (GF?.state?.showOverlay && GF.state.image && S.mode === 'fill') {
      let ov = document.getElementById('fillImageOverlay');
      if (!ov) {
        ov = document.createElement('canvas');
        ov.id = 'fillImageOverlay';
        ov.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:6;';
        document.getElementById('viewport')?.appendChild(ov);
      }
      const vp = document.getElementById('viewport');
      const w = vp?.clientWidth || 0, h = vp?.clientHeight || 0;
      if (w && h && (ov.width !== w || ov.height !== h)) { ov.width = w; ov.height = h; }
      const ctx = ov.getContext('2d');
      ctx.clearRect(0, 0, ov.width, ov.height);
      GF.drawOverlay(ctx, ov.width, ov.height);
    } else {
      const ov = document.getElementById('fillImageOverlay');
      if (ov) ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
    }
  } catch (_) {}
}
animate();

// ─── PANEL TABS ─────────────────────────────────────────────────────────────
function setupTabs(containerId, prefix) {
  const container = $(containerId);
  container.querySelectorAll('.ptab').forEach(tab => {
    tab.addEventListener('click', () => {
      container.querySelectorAll('.ptab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const tabName = tab.dataset.tab;
      document.querySelectorAll(`[id^="${prefix}tab-"], [id^="${prefix}rtab-"]`).forEach(p => p.style.display = 'none');
      const panel = $(`${prefix}tab-${tabName}`) || $(`${prefix}rtab-${tabName}`);
      if (panel) panel.style.display = 'flex'; // handled below with correct display
    });
  });
}

// Left tabs
$('leftTabs').querySelectorAll('.ptab').forEach(tab => {
  tab.addEventListener('click', () => {
    $('leftTabs').querySelectorAll('.ptab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    document.querySelectorAll('#panelLeft .panel-body').forEach(el => { el.style.display = 'none'; });
    const panel = $(`tab-${tab.dataset.tab}`);
    if (panel) panel.style.display = 'block';
  });
});

// Right tabs
$('rightTabs').querySelectorAll('.ptab').forEach(tab => {
  tab.addEventListener('click', () => {
    $('rightTabs').querySelectorAll('.ptab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    ['bg', 'color', 'effects', 'export'].forEach(t => {
      const el = $(`rtab-${t}`); if (el) el.style.display = t === tab.dataset.tab ? 'block' : 'none';
    });
  });
});

// Section toggles
document.querySelectorAll('.sec-head').forEach(h => {
  h.addEventListener('click', () => h.closest('.section')?.classList.toggle('collapsed'));
});

// ─── RANGE BINDINGS ──────────────────────────────────────────────────────────
function bindRange(id, valId, onChange, fmt2 = v => v) {
  const el = $(id), vEl = $(valId);
  if (!el) return;
  el.addEventListener('input', e => { if (vEl) vEl.textContent = fmt2(Number(e.target.value)); if (onChange) onChange(Number(e.target.value)); });
}

bindRange('brushSize', 'brushSizeVal', v => { S.brushSize = v; const d = v * 2; const r = $('brushRing'); r.style.width = d + 'px'; r.style.height = d + 'px'; }, v => v + 'px');
bindRange('brushStr', 'brushStrVal', v => S.brushStrength = v / 100, v => v + '%');
bindRange('brushHard', 'brushHardVal', v => S.brushHardness = v / 100, v => v + '%');
bindRange('brushSpac', 'brushSpacVal', null, v => v + '%');
bindRange('paintOpac', 'paintOpacVal', null, v => v + '%');
bindRange('brightness', 'brightnessVal', v => { S.brightness = v / 100; rebuildGeometry(); }, v => (v / 100).toFixed(1) + '×');
bindRange('ptScale', 'ptScaleVal', v => { S.ptScale = v / 100; rebuildGeometry(); }, v => (v / 100).toFixed(1) + '×');
$('brightnessVal').textContent=(Number($('brightness').value)/100).toFixed(1)+'×';
$('ptScaleVal').textContent=(Number($('ptScale').value)/100).toFixed(1)+'×';

// ── HSL (per-hue-range saturation) ──────────────────────────────────────────
S.hsl = { red:0, orange:0, yellow:0, green:0, blue:0, purple:0 };
[['hslRed','hslR','red'],['hslOrange','hslO','orange'],['hslYellow','hslY','yellow'],
 ['hslGreen','hslG','green'],['hslBlue','hslB2','blue'],['hslPurple','hslP','purple']]
  .forEach(([rangeId,valId,key])=>{
    bindRange(rangeId, valId, v=>{ S.hsl[key]=v; rebuildGeometry(); });
  });
// Anchor hues in degrees (0-360) matching the 6 named bands, with a 45°
// half-width triangular falloff so adjacent sliders blend smoothly instead
// of producing hard color-band edges.
const HSL_ANCHORS = { red:0, orange:30, yellow:60, green:120, blue:220, purple:280 };
function hueWeights(hueDeg){
  const w = {};
  for (const k in HSL_ANCHORS) {
    let d = Math.abs(hueDeg - HSL_ANCHORS[k]);
    if (d > 180) d = 360 - d;
    w[k] = Math.max(0, 1 - d/45);
  }
  return w;
}
function rgbToHue(r,g,b){
  const max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min;
  if (d===0) return 0;
  let h;
  if (max===r) h = ((g-b)/d) % 6;
  else if (max===g) h = (b-r)/d + 2;
  else h = (r-g)/d + 4;
  h *= 60; if (h<0) h += 360;
  return h;
}
function hueToRgb(h,s,l){
  const c=(1-Math.abs(2*l-1))*s, x=c*(1-Math.abs((h/60)%2-1)), m=l-c/2;
  const rgb=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];
  return rgb.map(v=>clamp(v+m,0,1));
}
S.hslMode = 'sat';
document.querySelectorAll('[data-hsl]').forEach(button => button.addEventListener('click', () => {
  S.hslMode = button.dataset.hsl;
  document.querySelectorAll('[data-hsl]').forEach(item => item.classList.toggle('active', item === button));
  rebuildGeometry();
}));
bindRange('blobSoft', 'blobSoftVal', v => { S.blobSoftness = v / 100; Object.keys(_blobTexCache).forEach(k => delete _blobTexCache[k]); rebuildGeometry(); }, v => v + '%');
bindRange('dofRange', 'dofVal', null, v => v === 0 ? 'Off' : v + '%');
bindRange('selOpac', 'selOpacVal', null, v => v.toFixed(2));
bindRange('selScale', 'selScaleVal', null, v => v.toFixed(2));
bindRange('selRad', 'selRadVal', null, v => v.toFixed(2));
bindRange('selNeigh', 'selNeighVal', null, v => v + '%');
// One aggressiveness setting, shown in both Select and Clean.
for (const [from, to] of [['selNeigh', 'cleanAggr'], ['cleanAggr', 'selNeigh']]) $(from)?.addEventListener('input', () => { const t = $(to); if (t && t.value !== $(from).value) { t.value = $(from).value; const lbl = $(to + 'Val'); if (lbl) lbl.textContent = t.value + '%'; } });
bindRange('cleanAggr', 'cleanAggrVal', null, v => v + '%');
bindRange('opacThresh', 'opacThreshVal', null, v => v.toFixed(2));
bindRange('scaleThresh', 'scaleThreshVal', null, v => v.toFixed(2));
bindRange('pruneRange', 'pruneVal', null, v => v + '%');
bindRange('fillRad', 'fillRadVal', null, v => v.toFixed(2));
bindRange('bgOpac', 'bgOpacVal', v => { S.bgOpacity = v / 100; drawBackground(); }, v => v + '%');
bindRange('bgBlur', 'bgBlurVal', v => { S.bgBlur = v; drawBackground(); }, v => v + 'px');
bindRange('bgScale', 'bgScaleVal', v => { S.bgScale = v / 100; drawBackground(); }, v => v + '%');
bindRange('bgAngle', 'bgAngleVal', v => { S.bgAngle = v; drawBackground(); }, v => v + '°');
const colorAdjIds = ['adjExp', 'adjCon', 'adjHi', 'adjSh', 'adjW', 'adjB', 'adjSat', 'adjVib', 'adjTemp', 'adjTint', 'adjHue'];
const colorAdjVals = ['adjExpVal', 'adjConVal', 'adjHiVal', 'adjShVal', 'adjWVal', 'adjBVal', 'adjSatVal', 'adjVibVal', 'adjTempVal', 'adjTintVal', 'adjHueVal'];
colorAdjIds.forEach((id, i) => {
  const el = $(id); if (!el) return;
  el.addEventListener('input', () => {
    const v = Number(el.value);
    const vEl = $(colorAdjVals[i]);
    if (vEl) vEl.textContent = id === 'adjHue' ? v + '°' : v;
    if (id === 'adjExp') S.exposure = v;
    if (id === 'adjCon') S.contrast = v;
    if (id === 'adjHi') S.highlights = v;
    if (id === 'adjSh') S.shadows = v;
    if (id === 'adjW') S.whites = v;
    if (id === 'adjB') S.blacks = v;
    if (id === 'adjSat') S.saturation = v;
    if (id === 'adjVib') S.vibrance = v;
    if (id === 'adjTemp') S.temperature = v;
    if (id === 'adjTint') S.tint = v;
    if (id === 'adjHue') S.hueShift = v;
    drawToneCurve();
    window.FumocaGaussianRenderer?.setQuality?.({
      brightness: 1 + (S.exposure || 0) / 100,
      contrast: 1 + (S.contrast || 0) / 100,
      saturation: 1 + (S.saturation || 0) / 100,
    });
    rebuildGeometry();
  });
});
['bloomStr', 'bloomRad', 'bloomTh'].forEach((id, i) => {
  const valIds = ['bloomStrVal', 'bloomRadVal', 'bloomThVal'];
  const el = $(id); if (!el) return;
  el.addEventListener('input', () => { const vEl = $(valIds[i]); if (vEl) vEl.textContent = el.value + '%'; });
});
['vigStr', 'grainStr', 'caStr', 'lensDist', 'mbStr', 'mbDir', 'glitchStr', 'scanStr'].forEach((id) => {
  const valMap = { vigStr: 'vignetteVal', grainStr: 'grainStrVal', caStr: 'caVal', lensDist: 'lensDistVal', mbStr: 'mbStrVal', mbDir: 'mbDirVal', glitchStr: 'glitchVal', scanStr: 'scanVal' };
  const el = $(id); if (!el) return;
  el.addEventListener('input', () => {
    const vEl = $(valMap[id]); if (!vEl) return;
    const v = Number(el.value);
    vEl.textContent = id === 'mbDir' ? v + '°' : id === 'lensDist' ? v + '%' : v + '%';
    if (id === 'glitchStr') { S.glitchStrength = v; rebuildGeometry(); }
    if (id === 'scanStr') { S.scanStrength = v; rebuildGeometry(); }
  });
});
['envAmbient', 'envKey', 'envFill', 'envRim'].forEach(id => {
  const valId = id + 'Val';
  bindRange(id, valId, v => {
    const lights = scene.children.filter(c => c.isLight);
    lights.forEach(l => { if (l.isAmbientLight && id === 'envAmbient') l.intensity = v / 80; });
  }, v => v + '%');
});
bindRange('dofDist', 'dofDistVal', null, v => v + '%');
bindRange('dofApert', 'dofApertVal', null, v => +v >= 22 ? 'Off' : 'f/' + v);
bindRange('dofBokeh', 'dofBokehVal', null, v => ['Low', 'Med', 'High'][v - 1] || 'Med');
bindRange('layerOpac', 'layerOpacVal', null, v => v + '%');
bindRange('trnScale', 'trnScaleVal', null, v => (v / 100).toFixed(1) + '×');
bindRange('trnOpac', 'trnOpacVal', null, v => (v > 0 ? '+' : '') + v + '%');
bindRange('trnTemp', 'trnTempVal', null, v => (v > 0 ? '+' : '') + v);

// ─── PAINT SWATCHES ──────────────────────────────────────────────────────────
document.querySelectorAll('.swatch').forEach(sw => {
  sw.addEventListener('click', () => {
    document.querySelectorAll('.swatch').forEach(s => s.classList.remove('active'));
    sw.classList.add('active');
    S.activePaintColor = hexToRgb(sw.dataset.color);
  });
});
$('customPaintColor').addEventListener('input', e => {
  S.activePaintColor = hexToRgb(e.target.value);
});

// ─── BG TYPE SELECTOR ────────────────────────────────────────────────────────
$('bgTypeGrid').querySelectorAll('.bg-tile').forEach(tile => {
  tile.addEventListener('click', () => {
    document.querySelectorAll('.bg-tile').forEach(t => t.classList.remove('active'));
    tile.classList.add('active');
    S.bgType = tile.dataset.bg;
    $('bgCustomControls').style.display = ['custom', 'gradient-linear'].includes(S.bgType) ? 'block' : 'none';
    drawBackground();
  });
});
['bgColorA', 'bgColorB'].forEach(id => {
  const el = $(id); if (!el) return;
  el.addEventListener('input', () => { S[id === 'bgColorA' ? 'bgColorA' : 'bgColorB'] = el.value; drawBackground(); });
});

// BG Image
$('loadBgImageBtn').addEventListener('click', () => $('bgImageInput').click());
$('bgImageInput').addEventListener('change', e => {
  const f = e.target.files?.[0]; if (!f) return;
  const url = URL.createObjectURL(f);
  S.bgImageUrl = url;
  const img = new Image(); img.src = url;
  img.onload = () => { bgImageEl = img; drawBackground(); };
  $('bgImageThumb').src = url; $('bgImagePreview').style.display = 'block';
  showToast('Background Set', f.name);
});
$('bgImageFit')?.addEventListener('change', drawBackground);
$('removeBgImageBtn')?.addEventListener('click', () => {
  S.bgImageUrl = null; bgImageEl = null;
  $('bgImagePreview').style.display = 'none';
  drawBackground();
});

// ─── TOOLBAR BUTTONS ────────────────────────────────────────────────────────
Object.entries(toolMap).forEach(([id, mode]) => {
  const el = $(id); if (el) el.addEventListener('click', () => setMode(mode));
});
document.querySelectorAll('[data-hud-mode]').forEach(button => {
  button.addEventListener('click', () => setMode(button.dataset.hudMode));
});
document.querySelectorAll('[data-hud-view]').forEach(button => {
  button.addEventListener('click', () => {
    if(!S.positions)return;
    const target=S.pivot||controls.target, distance=camera.position.distanceTo(controls.target);
    const directions={front:new THREE.Vector3(0,0,1),side:new THREE.Vector3(1,0,0),top:new THREE.Vector3(0,1,0)};
    camera.up.copy(button.dataset.hudView==='top'?new THREE.Vector3(0,0,-1):new THREE.Vector3(0,1,0));
    camera.position.copy(target).addScaledVector(directions[button.dataset.hudView],distance);
    controls.target.copy(target);camera.lookAt(target);controls.update();
    renderMeasurementOverlay();
  });
});
// Fit: frame the live splats (or the selection) from the current angle. After a
// crop the object used to sit as a dot in the middle of where the room had been.
function frameSplats({ selectedOnly = null } = {}) {
  if (!S.positions || !S.alive) return false;
  const n = S.alive.length;
  let useSel = selectedOnly;
  if (useSel === null) { useSel = false; for (let i = 0; i < n; i++) if (S.alive[i] && S.selected?.[i]) { useSel = true; break; } }
  const st = Math.max(1, Math.floor(n / 40000)), xs = [], ys = [], zs = [];
  for (let i = 0; i < n; i += useSel ? 1 : st) {
    if (!S.alive[i] || S.layerHidden?.[i] || (useSel && !S.selected[i])) continue;
    xs.push(S.positions[i*3]); ys.push(S.positions[i*3+1]); zs.push(S.positions[i*3+2]);
  }
  if (xs.length < 3) return false;
  const qt = (v, f) => { v.sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor((v.length - 1) * f))]; };
  const lo = [qt(xs, 0.005), qt(ys, 0.005), qt(zs, 0.005)], hi = [qt(xs, 0.995), qt(ys, 0.995), qt(zs, 0.995)];
  const c = new THREE.Vector3((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
  const radius = Math.max(1e-6, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
  const dir = camera.position.clone().sub(controls.target); if (dir.lengthSq() < 1e-12) dir.set(0.6, 0.35, 0.8); dir.normalize();
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.05;
  controls.target.copy(c); camera.position.copy(c).addScaledVector(dir, dist); camera.lookAt(c);
  if (camera.near > radius * 0.01) camera.near = Math.max(1e-6, radius * 1e-4);
  if (camera.far < dist + radius * 4) camera.far = dist + radius * 50;
  controls.minDistance = Math.min(controls.minDistance, radius * 1e-3);
  camera.updateProjectionMatrix(); controls.update();
  try { renderMeasurementOverlay(); } catch (_) {}
  return true;
}
window.FumocaFrameSplats = frameSplats;
$('hudFitView')?.addEventListener('click', () => frameSplats());
window.addEventListener('keydown', (e) => {
  if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey && !/INPUT|TEXTAREA|SELECT/.test(e.target?.tagName || '') && !e.target?.isContentEditable) frameSplats();
});

// Sit flat: find what the object stands on (or use the selected base), turn
// it to face down, and put it on the grid at y = 0, centred.
window.FumocaSitFlat = async function sitFlatNow() {
  if (!S.positions || !S.alive) return null;
  const { sitFlat } = await import('../modules/sit-flat.js?v=20261126-flat01');
  pushHistory('sit flat');
  let res;
  try { res = sitFlat(S); }
  catch (e) { showToast('Could not sit it flat', e.message, 'warn'); return null; }
  S._sitFlat = true;
  S.pivot = new THREE.Vector3(0, 0, 0);
  window.FumocaGaussianRenderer?.invalidateSort?.(); rebuildGeometry(); _refreshSceneReference(true); syncTransformGizmo();
  try { renderMeasurementList(); renderMeasurementOverlay(); } catch (_) {}
  const r = Math.max(0.05, (() => { let m = 0; for (let i = 0; i < S.alive.length; i += 37) if (S.alive[i]) m = Math.max(m, Math.hypot(S.positions[i*3], S.positions[i*3+2])); return m; })());
  controls.target.set(0, r * 0.35, 0); camera.position.set(r * 2.4, r * 1.8, r * 3.4); camera.lookAt(controls.target); controls.update();
  window.dispatchEvent(new CustomEvent('fumoca:sitFlat', { detail: { angle: res.angleDeg, source: res.base.source } }));
  showToast('Sitting flat', `${res.base.source === 'selection' ? 'Used your selected base' : 'Found the base it stands on'} — turned ${res.angleDeg.toFixed(1)}° and set it on the grid. ${res.base.source === 'selection' ? 'Undo restores it.' : 'Wrong way up or on its side? Undo, select the floor (or the sole, the table) and press Sit flat again.'}`, 'ok');
  return res;
};
$('levelSubjectBtn')?.addEventListener('click', () => window.FumocaSitFlat());
$('centerSubjectBtn')?.addEventListener('click',()=>{
  if(!S.positions||!S.alive)return;
  const pivot=S.pivot||controls.target,delta=pivot.clone().negate();
  pushHistory('transform center');
  for(let i=0;i<S.alive.length;i++)if(S.alive[i]){S.positions[i*3]+=delta.x;S.positions[i*3+1]+=delta.y;S.positions[i*3+2]+=delta.z;}
  S.pivot=new THREE.Vector3(0,0,0);controls.target.set(0,0,0);camera.position.add(delta);camera.lookAt(controls.target);
  window.FumocaGaussianRenderer?.invalidateSort();rebuildGeometry();_updateGroundGrid();syncTransformGizmo();
  renderMeasurementList();renderMeasurementOverlay();setStatus('Subject centered at origin','ok');
});
$('[data-hud-tab="transform"]')?.addEventListener('click', () => {
  document.querySelector('#leftTabs .ptab[data-tab="transform"]')?.click();
});
Object.entries(dispMap).forEach(([id, mode]) => {
  const el = $(id); if (el) el.addEventListener('click', () => setDisplayMode(mode));
});

$('viewGrid').addEventListener('click', () => {
  const grid = $('viewportGrid');
  const visible = !orientationGrid.visible;
  grid.classList.toggle('show', visible);
  orientationGrid.visible = visible;
  $('viewGrid').classList.toggle('active', visible);
});

$('viewWire').addEventListener('click', () => {
  if (!S.positions || !S.alive) { showToast('No scene loaded', 'Load a splat before showing its bounds.', 'warn'); return; }
  _viewportBoundsVisible = !_viewportBoundsVisible;
  $('viewWire').classList.toggle('active', _viewportBoundsVisible);
  $('viewWire').title = _viewportBoundsVisible ? 'Hide scene bounds' : 'Show scene bounds';
  if (_viewportBoundsVisible) _updateViewportBounds();
  else if (_viewportBoundsHelper) _viewportBoundsHelper.visible = false;
});

$('viewSplit').addEventListener('click', () => $('compareBtn').click());

$('viewFull').addEventListener('click', () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => { });
  else document.exitFullscreen().catch(() => { });
});

// ─── COMPARE SLIDER ──────────────────────────────────────────────────────────
let compareActive = false;
$('compareBtn').addEventListener('click', () => {
  if (!_compareBaselineUrl) { showToast('Compare not ready', 'Load a scene and wait for its original view to be captured.', 'warn'); return; }
  compareActive = !compareActive;
  const cs = $('compareSlider'), img = $('compareBeforeImage');
  cs.classList.toggle('active', compareActive);
  img.style.display = compareActive ? 'block' : 'none';
  $('compareBtn').textContent = compareActive ? '◧ Exit Compare' : '◧ Compare';
  $('viewSplit').classList.toggle('active', compareActive);
  if (compareActive) showToast('Compare Mode', 'Loaded scene is on the left; current edits are on the right.', '');
});
const cmpDiv = $('cmpDivider');
if (cmpDiv) {
  let draggingCmp = false;
  const placeDivider = clientX => {
    const rect = viewport.getBoundingClientRect();
    const pct = Math.max(0, Math.min(100, (clientX - rect.left) / Math.max(1, rect.width) * 100));
    cmpDiv.style.left = `${pct}%`;
    $('compareBeforeImage').style.clipPath = `inset(0 ${100-pct}% 0 0)`;
  };
  cmpDiv.addEventListener('pointerdown', e => { draggingCmp = true; cmpDiv.setPointerCapture?.(e.pointerId); e.stopPropagation(); });
  cmpDiv.addEventListener('pointermove', e => { if (draggingCmp) placeDivider(e.clientX); });
  cmpDiv.addEventListener('pointerup', () => draggingCmp = false);
  cmpDiv.addEventListener('pointercancel', () => draggingCmp = false);
  window.addEventListener('pointermove', e => { if (draggingCmp) placeDivider(e.clientX); });
  window.addEventListener('pointerup', () => draggingCmp = false);
}

// ════════════════════════════════════════════════════════════════════════════
// SAVE LIVE EDIT — writes current editor state back to Supabase instantly
// Called by: Save Live Changes to Feed, Solidify, Hotspot saves, Teaser
// ════════════════════════════════════════════════════════════════════════════
window.saveLiveEdit = async function saveLiveEdit(extra = {}) {
  const params  = new URLSearchParams(location.search);
  const splatId = params.get('splatId') || params.get('nifId') || window._fumocaCurrentRecord?.id;
  if (!splatId) { console.warn('[saveLiveEdit] No splatId — cannot save'); return false; }
  if (!settlePendingStudioHistory('save')) return false;

  let sb = window._fumocaSupabase || window.supabase;
  if (!sb) {
    try { const m = await import('../supabaseClient.js'); sb = m.supabase; window._fumocaSupabase = sb; }
    catch(e) { console.error('[saveLiveEdit] Supabase unavailable', e); return false; }
  }

  const aliveCount = S.alive ? Array.from(S.alive).filter(Boolean).length : 0;

  // ── Build the alive-only 32-byte-row buffer ───────────────────────────────
  // Same two paths as before (raw sourceBuffer slice vs manual PLY encode) —
  // this part of the original logic was fine, it just fed the wrong upload
  // target below. rowBytes ends up containing ONLY the alive points.
  let rowBytes = null;
  if (S.alive && S.positions && S.colors) {
    try {
      const aliveIdx = [];
      for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) aliveIdx.push(i);

      if (S.sourceBuffer && S.splatRowSize && (S.fileType === 'splat' || S.fileType === 'nif')) {
        const src = new Uint8Array(S.sourceBuffer);
        rowBytes = new Uint8Array(aliveIdx.length * S.splatRowSize);
        aliveIdx.forEach((gi, row) => rowBytes.set(src.subarray(gi * S.splatRowSize, (gi+1) * S.splatRowSize), row * S.splatRowSize));
      } else {
        const ROW = 32;
        rowBytes = new Uint8Array(aliveIdx.length * ROW);
        const view = new DataView(rowBytes.buffer);
        aliveIdx.forEach((gi, row) => {
          const off = row * ROW;
          view.setFloat32(off,    S.positions[gi*3],   true);
          view.setFloat32(off+4,  S.positions[gi*3+1], true);
          view.setFloat32(off+8,  S.positions[gi*3+2], true);
          const sc = S.scale?.[gi] || 0.01;
          view.setFloat32(off+12, sc, true);
          const pc = S.paintColors;
          const r = pc && pc[gi*3]>=0   ? pc[gi*3]   : (S.colors[gi*3]   ?? 0);
          const g = pc && pc[gi*3+1]>=0 ? pc[gi*3+1] : (S.colors[gi*3+1] ?? 0);
          const b = pc && pc[gi*3+2]>=0 ? pc[gi*3+2] : (S.colors[gi*3+2] ?? 0);
          rowBytes[off+16] = Math.round(r * 255);
          rowBytes[off+17] = Math.round(g * 255);
          rowBytes[off+18] = Math.round(b * 255);
          rowBytes[off+19] = Math.round((S.opacity?.[gi] ?? 1) * 255);
          rowBytes[off+20]=128; rowBytes[off+21]=128; rowBytes[off+22]=128; rowBytes[off+23]=128;
          rowBytes[off+24]=0;rowBytes[off+25]=0;rowBytes[off+26]=0;rowBytes[off+27]=0;
          rowBytes[off+28]=0;rowBytes[off+29]=0;rowBytes[off+30]=0;rowBytes[off+31]=0;
        });
      }
      rowBytes = _encodeSplatRows(aliveIdx);
    } catch(e) { console.warn('[saveLiveEdit] Row encode failed:', e); }
  }

  // ── Primary path: nif_files (the real, live table for pipeline-produced
  // captures — this is what window._fumocaCurrentRecord actually is in the
  // normal flow). Build a real .nif via encodeNif and upload to R2, exactly
  // the same encoder the "Export .nif" button uses, rather than uploading a
  // bare .splat to a Supabase Storage bucket the new pipeline never reads. ──
  let savedToNifFiles = false;
  if (rowBytes) {
    try {
      const aliveIdx = [];
      for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) aliveIdx.push(i);
      const hasSh = (S.shAttributes || []).length > 0;
      const meshFreshness = window.FUMOCA_StudioMeshPrint?.checkSourceFreshness?.();
      if (meshFreshness && !meshFreshness.ok) throw new Error(meshFreshness.message);
      const meshComponents = S.nifMeshComponents?.length ? S.nifMeshComponents : [];
      const savedDocumentModel = _documentModelForSave(aliveIdx);
      // GAUSSIAN_ANIMATION (0x001D) tracks address every base splat by position
      // in KEYFRAME_GEO. The chunk is carried through unchanged, so deleting
      // splats here leaves it pointing at the wrong records and viewers will
      // ignore it. Warn instead of silently losing the animation.
      if (aliveIdx.length !== S.alive.length &&
          (S.nifPassthroughChunks || []).some(chunk => chunk.type === 0x001D)) {
        const animationWarning = 'This NIF has Gaussian animation tracks. Deleting splats in Studio invalidates them — re-open it in the Manual Gaussian Lab to re-author the animation.';
        console.warn('[Studio save]', animationWarning);
        showToast('Animation tracks need re-authoring', animationWarning, 'warn');
      }
      const gaussianPlyBytes = hasSh
        ? new Uint8Array(await _encodeGaussianPly(aliveIdx).arrayBuffer())
        : undefined;
      const savedBlob = new Blob([encodeNif({
        sourceBuffer: rowBytes,
        aliveIndices: Array.from({ length: aliveIdx.length }, (_, i) => i),
        rowSize: 32,
        meta: S.nifMeta || {},
        thumbnailBytes: S.nifThumbnailBytes || undefined,
        mesh: S.nifMesh || undefined,
        meshComponents: meshComponents.length ? meshComponents : undefined,
        documentModel: savedDocumentModel,
        gaussianPlyBytes,
        lidarAttributes: _compactLidarAttributes(aliveIdx),
        passthroughChunks: S.nifPassthroughChunks || [],
        vertical: S.nifMeta?.vertical || 'generic',
      })], { type: 'application/octet-stream' });
      const savedExt = 'nif';
      const savedContentType = 'application/octet-stream';
      const path = `${splatId}/edited_${Date.now()}.${savedExt}`;
      const r2 = await getR2Client();
      const { fileKey, error: upErr } = await r2.from('nif-files')
        .upload(path, savedBlob, { contentType: savedContentType });

      if (!upErr && fileKey) {
        const currentMeta = window._fumocaCurrentRecord?.meta || {};
        const meta = {
          ...currentMeta,
          last_edited_at: new Date().toISOString(),
          edit_completed: true,
          ...(extra.hotspots !== undefined ? { hotspots: extra.hotspots } : {}),
          ...(extra.teaser_video_url ? { teaser_video_url: extra.teaser_video_url } : {}),
          ...(extra.type === 'solidify_to_object' ? { asset_type: 'object' } : {}),
        };
        const { data, error } = await sb.from('nif_files')
          .update({ r2_key: fileKey, gaussian_count: aliveCount, meta })
          .eq('id', splatId)
          .select('id');

        if (!error && data && data.length > 0) {
          savedToNifFiles = true;
          if (window._fumocaCurrentRecord) Object.assign(window._fumocaCurrentRecord, { r2_key: fileKey, gaussian_count: aliveCount, meta });
          console.log('%c[saveLiveEdit] ✅ Saved to nif_files', 'color:#c8ff00;font-weight:700');
        } else if (error) {
          console.warn('[saveLiveEdit] nif_files update failed, will try legacy splats path:', error);
        }
        // data.length === 0 with no error means splatId isn't a nif_files row
        // at all (legacy content) — fall through to the splats path below.
      } else if (upErr) {
        console.warn('[saveLiveEdit] R2 upload failed, will try legacy splats path:', upErr);
      }
    } catch (e) {
      console.warn('[saveLiveEdit] nif_files save path failed, will try legacy splats path:', e);
    }
  }

  if (savedToNifFiles) return true;

  // ── Fallback: legacy splats + Supabase Storage path ───────────────────────
  // Only reached if splatId genuinely isn't a nif_files row (old content from
  // before the new pipeline), or the R2/nif_files path threw. Unchanged from
  // the original implementation.
  let outputUrl = null;
  if (rowBytes) {
    try {
      const hasSh = (S.shAttributes || []).length > 0;
      const blob = hasSh ? _encodeGaussianPly(Array.from({ length: S.alive.length }, (_, i) => i).filter(i => S.alive[i])) : new Blob([rowBytes], { type: 'application/octet-stream' });
      const extension = hasSh ? 'ply' : 'splat';
      const contentType = hasSh ? 'text/plain' : 'application/octet-stream';
      const path = `${splatId}/edited_${Date.now()}.${extension}`;
      const { error: upErr } = await sb.storage.from('splat-files').upload(path, await blob.arrayBuffer(), { upsert: true, contentType });
      if (!upErr) {
        const { data: pub } = sb.storage.from('splat-files').getPublicUrl(path);
        outputUrl = pub.publicUrl;
      } else { console.warn('[saveLiveEdit] Legacy upload error:', upErr); }
    } catch(e) { console.warn('[saveLiveEdit] Legacy export failed:', e); }
  }

  const payload = {
    last_edited_at: new Date().toISOString(),
    edit_completed:  true,
    gaussian_count:  aliveCount,
    ...(outputUrl   ? { output_url: outputUrl } : {}),
    ...(extra.hotspots !== undefined ? { metadata: { ...(window._fumocaCurrentRecord?.metadata || {}), hotspots: extra.hotspots } } : {}),
    ...(extra.teaser_video_url      ? { teaser_video_url: extra.teaser_video_url } : {}),
    ...(extra.type === 'solidify_to_object' ? { asset_type: 'object' } : {}),
  };

  const { error } = await sb.from('splats').update(payload).eq('id', splatId);
  if (error) { console.error('[saveLiveEdit] Legacy DB update failed too — nothing worked:', error); return false; }

  if (window._fumocaCurrentRecord) Object.assign(window._fumocaCurrentRecord, payload);
  console.log('%c[saveLiveEdit] ✅ Saved to legacy splats table', 'color:#c8ff00;font-weight:700', payload);
  return true;
};

// ── Teaser preview modal ──────────────────────────────────────────────────────
window._showTeaserModal = (...a) => _showTeaserModal(...a);
function _showTeaserModal(blobUrl, uploadedUrl) {
  document.getElementById('fumoca-teaser-modal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'fumoca-teaser-modal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.92);display:flex;align-items:center;justify-content:center;font-family:Outfit,sans-serif;';
  const shareUrl = uploadedUrl || '';
  modal.innerHTML = `
    <div style="position:relative;width:min(500px,94vw);background:#0d0d10;border-radius:18px;overflow:hidden;border:1px solid rgba(200,255,0,.25);box-shadow:0 0 80px rgba(200,255,0,.15);">
      <div style="padding:16px 20px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid rgba(255,255,255,.07);">
        <span style="font-size:15px;font-weight:800;color:#c8ff00;letter-spacing:.04em;">🎬 Your Social Teaser</span>
        <button onclick="document.getElementById('fumoca-teaser-modal').remove()" style="background:none;border:none;color:rgba(255,255,255,.5);font-size:22px;cursor:pointer;line-height:1;padding:2px 8px;border-radius:6px;">✕</button>
      </div>
      <video autoplay loop muted playsinline controls style="width:100%;max-height:58vh;object-fit:contain;background:#000;display:block;" src="${blobUrl}"></video>
      <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;">
        ${shareUrl
          ? `<div style="background:rgba(200,255,0,.06);border:1px solid rgba(200,255,0,.2);border-radius:10px;padding:10px 12px;">
               <div style="font-size:10px;color:rgba(255,255,255,.35);margin-bottom:5px;letter-spacing:.08em;">SHAREABLE LINK</div>
               <div style="display:flex;gap:8px;align-items:center;">
                 <span style="font-size:11px;color:#c8ff00;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${shareUrl}</span>
                 <button onclick="navigator.clipboard.writeText('${shareUrl}').then(()=>{this.textContent='✅ Copied!';setTimeout(()=>this.textContent='Copy',2000)})" style="flex-shrink:0;padding:5px 12px;border-radius:7px;background:rgba(200,255,0,.15);border:1px solid rgba(200,255,0,.3);color:#c8ff00;font-size:11px;font-weight:700;cursor:pointer;">Copy</button>
               </div>
             </div>`
          : `<div style="background:rgba(255,160,0,.07);border:1px solid rgba(255,160,0,.2);border-radius:10px;padding:10px 12px;font-size:11px;color:rgba(255,200,80,.85);line-height:1.5;">
               ⚠️ Cloud upload skipped — video ready locally. Make sure the <strong>preview-videos</strong> bucket exists in Supabase (run V63_PUBLISH_FLOW_SCHEMA.sql).
             </div>`
        }
        <div style="display:flex;gap:8px;">
          <a href="${blobUrl}" download="fumoca_teaser.webm" style="flex:1;padding:11px;border-radius:10px;background:rgba(200,255,0,.1);border:1px solid rgba(200,255,0,.3);color:#c8ff00;font-size:12px;font-weight:800;text-align:center;text-decoration:none;">⬇ Download .webm</a>
          ${shareUrl ? `<button onclick="navigator.share?.({title:'FUMOCA Capture',url:'${shareUrl}'})||navigator.clipboard.writeText('${shareUrl}')" style="flex:1;padding:11px;border-radius:10px;background:rgba(255,45,120,.1);border:1px solid rgba(255,45,120,.3);color:#ff2d78;font-size:12px;font-weight:800;cursor:pointer;">↗ Share</button>` : ''}
        </div>
        <div style="font-size:10px;color:rgba(255,255,255,.22);text-align:center;">Ready for Instagram Reels · TikTok · YouTube Shorts · WhatsApp Status</div>
      </div>
    </div>`;
  document.body.appendChild(modal);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
}

// ─── TOPBAR BUTTONS ──────────────────────────────────────────────────────────
// clear the picker first, so choosing the same file again really opens it again
$('openBtn').addEventListener('click', () => { $('fileInput').value = ''; $('fileInput').click(); });
$('fileInput').addEventListener('change', async e => { const f = e.target.files?.[0]; if (f) await loadFile(f).catch(err => { setStatus(err.message, 'warn'); showToast('Could not open file', err.message, 'warn'); }); });
window.addEventListener('fumoca:openReconstructedSplat', async (event) => {
  const { bytes, filename } = event.detail || {};
  if (!bytes?.byteLength) return setStatus('Image reconstruction returned no splat data.', 'warn');
  try {
    await loadFile(new File([bytes], filename || 'image-popout.splat', { type: 'application/octet-stream' }));
    const living = event.detail?.kind === 'living-photo';
    const photo3d = event.detail?.kind === 'photo-to-3d';
    S.reconstructionMeta = { kind: living ? 'living-photo' : photo3d ? 'photo-to-3d' : 'inferred-2.5d', source: filename || 'image' };
    if (living) showToast('Living photo ready', 'Built from one photo — a moving 2.5D moment, not a multi-view scan.');
    else if (photo3d) showToast('Photo → 3D loaded', 'Single-image depth reconstruction is ready to edit. Hidden sides are inferred, not measured.');
    else showToast('Inferred 2.5D scene loaded', 'This depth-based result is not a measured multi-view scan.');
  } catch (err) { setStatus(err.message || String(err), 'warn'); }
});
// Photo → 3D and other pages hand generated splats to Studio through a
// one-time IndexedDB record, avoiding large base64 URLs or a storage upload.
{
  const handoffId = new URLSearchParams(location.search).get('handoff');
  if (handoffId) {
    const openHandoff = async () => {
      try {
        const { takeHandoff } = await import('../modules/handoff-store.js');
        const item = await takeHandoff(handoffId);
        const clean = new URL(location.href);
        clean.searchParams.delete('handoff');
        history.replaceState(null, '', clean.pathname + clean.search + clean.hash);
        if (!item?.bytes) {
          setStatus('That hand-off has expired. Generate the splat again.', 'warn');
          return;
        }
        window.dispatchEvent(new CustomEvent('fumoca:openReconstructedSplat', {
          detail: { bytes: item.bytes, filename: item.filename, kind: item.kind || 'photo-to-3d' },
        }));
      } catch (err) {
        setStatus('Could not open the generated splat: ' + (err.message || err), 'warn');
      }
    };
    if (document.readyState === 'complete') setTimeout(openHandoff, 300);
    else window.addEventListener('load', () => setTimeout(openHandoff, 300), { once: true });
  }
}
$('addSplatBtn')?.addEventListener('click', () => $('addSplatInput')?.click());
$('addSplatInput')?.addEventListener('change', async e => {
  const files = Array.from(e.target.files || []); e.target.value = '';
  if (!S.alive || !S.positions) { showToast('Load a base splat first', 'Then add more files to the same scene', 'warn'); return; }
  for (const file of files) {
    try {
      const ext = file.name.split('.').pop().toLowerCase();
      const buffer = await file.arrayBuffer();
      let parsed;
      if (ext === 'nif') {
        const decoded = await decodeNif(buffer);
        if (decoded.gaussianPlyBytes?.byteLength) {
          const plyBytes = decoded.gaussianPlyBytes;
          parsed = parsePLY(plyBytes.buffer.slice(plyBytes.byteOffset, plyBytes.byteOffset + plyBytes.byteLength));
        } else {
          parsed = parseSplat(geometryToSplatRows(decoded.gaussians).buffer);
        }
      } else if (ext === 'splat' || ext === 'ply' || ext === 'spz' || ext === 'sog' || ext === 'ksplat') {
        parsed = await decodeStudioBuffer(buffer, file.name);
        applyUprightIfNeeded(parsed, { metricApp: parsed.metricApp, fileName: file.name });
      }
      else throw new Error(unsupportedFormatMessage(file.name));
      if (!parsed.count) throw new Error(`${file.name} has no readable points`);
      const oldN = S.alive.length, addN = parsed.count;
      const currentDocument = S.documentModel || createDocumentModel({ gaussianIds: allocateGaussianIds(oldN).ids });
      const newGaussianIds = allocateGaussianIds(addN, currentDocument.nextGaussianId);
      const joinedGaussianIds = new Uint32Array(currentDocument.gaussianIds.length + newGaussianIds.ids.length);
      joinedGaussianIds.set(currentDocument.gaussianIds);
      joinedGaussianIds.set(newGaussianIds.ids, currentDocument.gaussianIds.length);
      S.documentModel = createDocumentModel({
        ...currentDocument,
        gaussianIds: joinedGaussianIds,
        nextGaussianId: newGaussianIds.nextId,
      });
      const append = (a, b, stride = 1, fallback = 0) => {
        const out = new Float32Array((oldN + addN) * stride);
        if (a) out.set(a);
        for (let i = 0; i < addN * stride; i++) out[oldN * stride + i] = b?.[i] ?? fallback;
        return out;
      };
      S.positions = append(S.positions, parsed.positions, 3);
      S.colors = append(S.colors, parsed.colors, 3, 0.7);
      S.scale = append(S.scale, parsed.scale, 1, 0.01);
      S.scaleXYZ = append(S.scaleXYZ, parsed.scaleXYZ || new Float32Array(addN * 3).fill(0.01), 3, 0.01);
      const addRotation = parsed.rotation || new Float32Array(addN * 4);
      if (!parsed.rotation) for (let i = 0; i < addN; i++) addRotation[i * 4] = 1;
      S.rotation = append(S.rotation, addRotation, 4);
      S.opacity = append(S.opacity, parsed.opacity, 1, 1);
      S.paintColors = append(S.paintColors, new Float32Array(addN * 3).fill(-1), 3, -1);
      const shNames = [...new Set([...(S.shAttributes || []), ...(parsed.shAttributes || [])])].sort((a, b) => {
        const ga = a.startsWith('f_dc_') ? 0 : 1, gb = b.startsWith('f_dc_') ? 0 : 1;
        return ga - gb || Number(a.split('_').pop()) - Number(b.split('_').pop());
      });
      if (shNames.length) {
        const sh = Object.fromEntries(shNames.map(name => [name,new Float32Array(oldN+addN)]));
        const copySh = (src, srcNames, srcOffset, dstOffset, length) => {
          if (!src || !srcNames?.length) return;
          srcNames.forEach((name, inIndex) => {
            if (!sh[name]) return;
            for (let i = 0; i < length; i++) sh[name][dstOffset+i] = src[name]?.[srcOffset+i] ?? src[(srcOffset+i)*srcNames.length+inIndex] ?? 0;
          });
        };
        copySh(S.shCoefficients, S.shAttributes, 0, 0, oldN);
        copySh(parsed.shCoefficients, parsed.shAttributes, 0, oldN, addN);
        const shC0 = 0.28209479177387814;
        for (let c = 0; c < 3; c++) {
          const name = `f_dc_${c}`;
          if (!sh[name]) continue;
          if (!(S.shAttributes || []).includes(name)) for (let i = 0; i < oldN; i++) sh[name][i] = ((S.colors[i * 3 + c] ?? 0.7) - 0.5) / shC0;
          if (!(parsed.shAttributes || []).includes(name)) for (let i = 0; i < addN; i++) sh[name][oldN+i] = ((S.colors[(oldN + i) * 3 + c] ?? 0.7) - 0.5) / shC0;
        }
        S.shAttributes = shNames; S.shCoefficients = sh;
      }
      const alive = new Uint8Array(oldN + addN);
      alive.set(S.alive);
      alive.fill(1, oldN);
      S.alive = alive;

      // Preserve existing object masks and register the appended file as its own
      // layer. Previously this block erased every layer and left the new points
      // selected but ungrouped, which made object selection and gizmo transforms
      // ambiguous in multi-file scenes.
      const extendMask = mask => {
        const next = new Uint8Array(oldN + addN);
        if (mask) next.set(mask.subarray ? mask.subarray(0, oldN) : mask);
        return next;
      };
      if (!Array.isArray(S.layers)) S.layers = [];
      if (S.layers.length === 0) {
        const baseMask = new Uint8Array(oldN);
        for (let i = 0; i < oldN; i++) if (S.alive[i]) baseMask[i] = 1;
        if (baseMask.some(Boolean)) {
          S.layers.push({
            id: `layer_base_${Date.now()}`,
            name: S.fileName || 'Original model',
            icon: '🧊',
            mask: extendMask(baseMask),
            visible: true,
            opacity: 1
          });
        }
      } else {
        S.layers = S.layers.map(layer => ({ ...layer, mask: extendMask(layer.mask) }));
      }

      const newMask = new Uint8Array(oldN + addN);
      newMask.fill(1, oldN);
      const layerId = `layer_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      S.layers.push({
        id: layerId,
        name: file.name,
        icon: ext === 'ply' ? '🔷' : ext === 'nif' ? '🧊' : '✨',
        mask: newMask,
        visible: true,
        opacity: 1
      });
      S.activeLayerId = layerId;
      S.selected = new Uint8Array(oldN + addN);
      S.selected.fill(1, oldN);

      const hidden = new Uint8Array(oldN + addN);
      if (S.layerHidden) hidden.set(S.layerHidden.subarray(0, oldN));
      S.layerHidden = hidden;
      S.layers.forEach(layer => {
        if (!layer.visible) for (let i = 0; i < layer.mask.length; i++) if (layer.mask[i]) S.layerHidden[i] = 1;
      });

      S.lidarIntensity = S.lidarClassification = S.lidarReturnNumber = S.lidarDisplayColors = null;
      S.sourceBuffer = null; S.fileType = 'scene';
      S.fileName = `${S.fileName.replace(/\\.[^.]+$/, '')} + ${file.name}`;
      setStatus(`Added ${file.name} as a separate layer (${fmt(addN)} points)`, 'ok');
    } catch (err) { showToast('Could not add splat', err.message || String(err), 'warn'); }
  }
  rebuildGeometry();
  renderLayers();
  updateStats();
  // Spark draws from one source file; give it the joined scene so it stays on
  // (otherwise the counts no longer match and Studio fell back to the soft renderer).
  if (window.FumocaSparkGaussian?.isEnabled?.() && files.length) {
    try { await window.FumocaStudioHooks.commit(); } catch (err) { console.warn('[Studio] Spark rebase after add', err); }
  }
  window.dispatchEvent(new CustomEvent('fumoca:splatAdded'));
  // Rebuild the source-index map and attach the gizmo after the appended layer
  // is selected, so transforms immediately target the newly added subject.
  refreshTransformSourceMap();
  syncTransformGizmo();
  _syncViewportHud();
  $('fileName').textContent = S.fileName;
  $('fileMeta').textContent = `${fmt(S.positions.length / 3)} points · multi-splat scene`;
});
$('undoBtn').addEventListener('click', undo);
$('redoBtn').addEventListener('click', redo);
$('exportBtn').addEventListener('click', () => exportFile('ply'));
$('exportSplatBtn')?.addEventListener('click', () => exportFile('splat'));
$('exportNifBtn')?.addEventListener('click', () => exportFile('nif'));
$('exportPlyBtn')?.addEventListener('click', () => exportFile('ply'));
$('exportSpzBtn')?.addEventListener('click', () => exportFile('spz'));
$('screenshotBtn').addEventListener('click', () => {
  startBlobEffect();
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/png');
  const a = document.createElement('a'); a.href = url; a.download = 'fumoca_render.png'; a.click();
  showToast('Screenshot Saved', 'fumoca_render.png downloaded');
});
$('captureVideoBtn').addEventListener('click', () => {
  $('capturePanel').classList.toggle('open');
});
$('captureVideoBtn2')?.addEventListener('click', startCapture);
$('capCloseBtn').addEventListener('click', () => $('capturePanel').classList.remove('open'));
$('capRecordBtn').addEventListener('click', startCapture);
$('openMeshBtn')?.addEventListener('click', () => {
  const params = new URLSearchParams(location.search);
  const file = params.get('file') || S.splatSourceUrl || '';
  window.location.href = 'splat-edit-engine.html' + (file ? `?file=${encodeURIComponent(file)}&mesh=1` : '');
});
$('saveCloudBtn').addEventListener('click', () => {
  showToast('Save to Cloud', 'Use Export tab → Save to Supabase to save back to your account', '');
  $('rightTabs').querySelectorAll('.ptab').forEach(t => t.classList.remove('active'));
  $('rightTabs').querySelector('[data-tab=export]').classList.add('active');
  ['bg', 'color', 'effects', 'export'].forEach(t => { const el = $(`rtab-${t}`); if (el) el.style.display = t === 'export' ? 'block' : 'none'; });
});
$('saveSupabaseBtn')?.addEventListener('click', async () => {
  // Delegate to saveLiveEdit which uses the correct bucket + format
  if (!S.alive) { showToast('Cannot Save', 'No file loaded', 'warn'); return; }
  const btn = $('saveSupabaseBtn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
  const ok = await window.saveLiveEdit({ type: 'manual_save' });
  if (btn) { btn.disabled = false; btn.textContent = '☁️ Save to Supabase'; }
  if (ok) {
    showToast('Saved!', `${fmt(Array.from(S.alive).filter(Boolean).length)} points saved`, 'ok');
  } else {
    showToast('Save Failed', 'Check console for details', 'warn');
  }
});

// ─── LEFT PANEL BUTTONS ──────────────────────────────────────────────────────
$('deleteBtn').addEventListener('click', deleteSelected);
$('clearSelBtn').addEventListener('click', clearSelection);
$('invertSelBtn').addEventListener('click', (e) => invertSelection(e));
$('growSelBtn').addEventListener('click', () => {
  if (!S.alive) return;
  // simple grow: also select neighbours
  let added = 0;
  const newSel = S.selected.slice();
  const thresh = Number($('selRad').value) || 0.08;
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i] || S.selected[i]) continue;
    for (let j = 0; j < S.alive.length; j++) {
      if (!S.selected[j]) continue;
      const dx = S.positions[i * 3] - S.positions[j * 3];
      const dy = S.positions[i * 3 + 1] - S.positions[j * 3 + 1];
      const dz = S.positions[i * 3 + 2] - S.positions[j * 3 + 2];
      if (Math.sqrt(dx * dx + dy * dy + dz * dz) < thresh) { newSel[i] = 1; added++; break; }
    }
  }
  S.selected = newSel; rebuildGeometry(); setStatus(`Grew selection by ${fmt(added)}`);
});
$('shrinkSelBtn').addEventListener('click', () => {
  if (!S.alive) return;
  const newSel = S.selected.slice(); let removed = 0;
  const thresh = Number($('selRad').value) || 0.08;
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i] || !S.selected[i]) continue;
    let isEdge = false;
    for (let j = 0; j < S.alive.length; j++) {
      if (S.alive[j] && !S.selected[j]) {
        const dx = S.positions[i * 3] - S.positions[j * 3];
        const dy = S.positions[i * 3 + 1] - S.positions[j * 3 + 1];
        const dz = S.positions[i * 3 + 2] - S.positions[j * 3 + 2];
        if (Math.sqrt(dx * dx + dy * dy + dz * dz) < thresh) { isEdge = true; break; }
      }
    }
    if (isEdge) { newSel[i] = 0; removed++; }
  }
  S.selected = newSel; rebuildGeometry(); setStatus(`Shrunk selection by ${fmt(removed)}`);
});
$('selAllBtn')?.addEventListener('click', () => { if (!S.alive) return; for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) S.selected[i] = 1; rebuildGeometry(); syncTransformGizmo(); setStatus(`All selected (${fmt(selectedPointCount())} points)`); });
$('expandSelBtn')?.addEventListener('click', () => {
  if (!S.alive) return;
  // Stronger, multi-pass version of Grow — 3 iterations of the same real
  // neighbor-radius dilation, not a separate/fake algorithm.
  const thresh = Number($('selRad').value) || 0.08;
  let totalAdded = 0;
  for (let pass = 0; pass < 3; pass++) {
    const newSel = S.selected.slice(); let added = 0;
    for (let i = 0; i < S.alive.length; i++) {
      if (!S.alive[i] || S.selected[i]) continue;
      for (let j = 0; j < S.alive.length; j++) {
        if (!S.selected[j]) continue;
        const dx = S.positions[i*3]-S.positions[j*3], dy = S.positions[i*3+1]-S.positions[j*3+1], dz = S.positions[i*3+2]-S.positions[j*3+2];
        if (Math.sqrt(dx*dx+dy*dy+dz*dz) < thresh) { newSel[i]=1; added++; break; }
      }
    }
    S.selected = newSel; totalAdded += added;
    if (added === 0) break;
  }
  rebuildGeometry(); setStatus(`Expanded selection by ${fmt(totalAdded)}`);
  showToast('Expanded', `+${fmt(totalAdded)} points`);
});
$('selSimilarBtn')?.addEventListener('click', () => {
  if (!S.alive) return;
  let n=0, sr=0, sg=0, sb=0;
  for (let i=0;i<S.alive.length;i++) if (S.alive[i] && S.selected[i]) { sr+=S.colors[i*3]; sg+=S.colors[i*3+1]; sb+=S.colors[i*3+2]; n++; }
  if (!n) { showToast('Select Similar', 'Select at least one point first', 'warn'); return; }
  const avgR=sr/n, avgG=sg/n, avgB=sb/n;
  const thresh = 0.12; // color-distance tolerance
  let added=0;
  for (let i=0;i<S.alive.length;i++) {
    if (!S.alive[i] || S.selected[i]) continue;
    const dr=S.colors[i*3]-avgR, dg=S.colors[i*3+1]-avgG, db=S.colors[i*3+2]-avgB;
    if (Math.sqrt(dr*dr+dg*dg+db*db) < thresh) { S.selected[i]=1; added++; }
  }
  rebuildGeometry(); setStatus(`Selected ${fmt(added)} similar points`);
  showToast('Select Similar', `+${fmt(added)} points matching color`);
});
$('selRegionBtn')?.addEventListener('click', () => {
  if (!S.alive) return;
  let n=0, cx=0,cy=0,cz=0;
  for (let i=0;i<S.alive.length;i++) if (S.alive[i] && S.selected[i]) { cx+=S.positions[i*3]; cy+=S.positions[i*3+1]; cz+=S.positions[i*3+2]; n++; }
  if (!n) { showToast('Select Region', 'Select at least one point first', 'warn'); return; }
  cx/=n; cy/=n; cz/=n;
  let radius=0;
  for (let i=0;i<S.alive.length;i++) if (S.alive[i] && S.selected[i]) {
    const dx=S.positions[i*3]-cx, dy=S.positions[i*3+1]-cy, dz=S.positions[i*3+2]-cz;
    radius = Math.max(radius, Math.sqrt(dx*dx+dy*dy+dz*dz));
  }
  radius = Math.max(radius, 0.05);
  let added=0;
  for (let i=0;i<S.alive.length;i++) {
    if (!S.alive[i] || S.selected[i]) continue;
    const dx=S.positions[i*3]-cx, dy=S.positions[i*3+1]-cy, dz=S.positions[i*3+2]-cz;
    if (Math.sqrt(dx*dx+dy*dy+dz*dz) <= radius) { S.selected[i]=1; added++; }
  }
  rebuildGeometry(); setStatus(`Selected ${fmt(added)} points in region`);
  showToast('Select Region', `+${fmt(added)} points inside bounding sphere`);
});
$('selNoneBtn')?.addEventListener('click', clearSelection);
$('selLowOpacBtn')?.addEventListener('click', selectLowOpacity);
$('selLargeScaleBtn')?.addEventListener('click', selectLargeScale);
$('beautifyPreviewBtn')?.addEventListener('click', beautifyPreview);
$('despikePreviewBtn')?.addEventListener('click', despikePreview);
$('despikeApplyBtn')?.addEventListener('click', despikeApply);
$('despikeStrength')?.addEventListener('input', () => { $('despikeVal').textContent = $('despikeStrength').value + '%'; });
$('beautifyApplyBtn')?.addEventListener('click', beautifyApply);
if (typeof bindRange === 'function') bindRange('beautifyStrength', 'beautifyStrengthVal', null, v => Math.round(v) + '%');

$('selFloatersBtn')?.addEventListener('click', selectFloaters);
$('selFloatersBtn2')?.addEventListener('click', selectFloaters);
$('selOuterBtn')?.addEventListener('click', selectOuterNoise);
$('selOuterBtn2')?.addEventListener('click', selectOuterNoise);
$('selLowOpBtn2')?.addEventListener('click', selectLowOpacity);
$('selLargeBtn2')?.addEventListener('click', selectLargeScale);
$('autoCleanBtn').addEventListener('click', autoClean);
$('opacSharpenBtn')?.addEventListener('click', () => {
  if (!S.opacity) return; pushHistory('opacity sharpen');
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) S.opacity[i] = S.opacity[i] > 0.5 ? Math.min(1, S.opacity[i] * 1.3) : Math.max(0, S.opacity[i] * 0.7);
  rebuildGeometry(); setStatus('Opacity sharpened', 'ok');
});
$('densityPruneBtn')?.addEventListener('click', () => {
  if (!S.alive) return; pushHistory('density prune');
  const pct = Number($('pruneRange').value) / 100; let removed = 0;
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && Math.random() < pct * 0.3) { S.alive[i] = 0; removed++; }
  rebuildGeometry(); setStatus(`Pruned ${fmt(removed)} low-density points`, 'ok');
});
$('lidarCleanOutliersBtn')?.addEventListener('click', () => {
  if (!S.positions || !S.alive?.length) { setStatus('Load or merge a point cloud before cleaning it.'); return; }
  const liveIds = [];
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i]) continue;
    const x = S.positions[i * 3], y = S.positions[i * 3 + 1], z = S.positions[i * 3 + 2];
    if (![x, y, z].every(Number.isFinite)) continue;
    liveIds.push(i);
    min[0] = Math.min(min[0], x); min[1] = Math.min(min[1], y); min[2] = Math.min(min[2], z);
    max[0] = Math.max(max[0], x); max[1] = Math.max(max[1], y); max[2] = Math.max(max[2], z);
  }
  if (liveIds.length < 8) { setStatus('At least 8 live points are needed for isolated-point cleanup.'); return; }
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const cellSize = Math.max(1e-9, diag * Number($('lidarCleanRadius').value || 0.6) / 100);
  const minNeighbors = Math.max(2, Math.min(32, Math.floor(Number($('lidarCleanNeighbors').value || 4))));
  const coords = new Int32Array(S.alive.length * 3);
  const key = (x, y, z) => `${x},${y},${z}`;
  const bins = new Map();
  for (const i of liveIds) {
    const x = Math.floor((S.positions[i * 3] - min[0]) / cellSize);
    const y = Math.floor((S.positions[i * 3 + 1] - min[1]) / cellSize);
    const z = Math.floor((S.positions[i * 3 + 2] - min[2]) / cellSize);
    coords[i * 3] = x; coords[i * 3 + 1] = y; coords[i * 3 + 2] = z;
    const k = key(x, y, z); bins.set(k, (bins.get(k) || 0) + 1);
  }
  const keep = new Uint8Array(S.alive.length);
  let removed = 0;
  for (const i of liveIds) {
    const x = coords[i * 3], y = coords[i * 3 + 1], z = coords[i * 3 + 2];
    let neighbors = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      neighbors += bins.get(key(x + dx, y + dy, z + dz)) || 0;
    }
    if (neighbors >= minNeighbors) keep[i] = 1;
    else removed++;
  }
  if (!removed) { setStatus('No isolated points found at this radius.'); return; }
  pushHistory('LiDAR isolated point cleanup');
  for (const i of liveIds) if (!keep[i]) S.alive[i] = 0;
  rebuildGeometry();
  setStatus(`Removed ${fmt(removed)} isolated points; ${fmt(liveIds.length - removed)} remain.`, 'ok');
  showToast('Point cloud cleaned', `${fmt(removed)} isolated points removed. Undo is available.`);
});
$('removeBgBtn')?.addEventListener('click', () => {
  const core = estimateCore(); if (!core) return;
  pushHistory('remove bg');
  const [cx, cy, cz] = core.c, [sx, sy, sz] = core.s;
  let removed = 0;
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i]) continue;
    const nx = Math.abs((S.positions[i * 3] - cx) / sx);
    const ny = Math.abs((S.positions[i * 3 + 1] - cy) / sy);
    const nz = Math.abs((S.positions[i * 3 + 2] - cz) / sz);
    if (nx > 1.2 || ny > 1.2 || nz > 1.2) { S.alive[i] = 0; removed++; }
  }
  rebuildGeometry(); setStatus(`Removed ${fmt(removed)} background points`, 'ok');
  showToast('BG Removed', `${fmt(removed)} points removed`);
});
$('fillHolesBtn')?.addEventListener('click', () => {
  if (!S.alive) { showToast('Fill Holes', 'Load a file first', 'warn'); return; }
  pushHistory('fill holes');
  // Bounding box + grid setup
  let mnX=Infinity,mnY=Infinity,mnZ=Infinity,mxX=-Infinity,mxY=-Infinity,mxZ=-Infinity;
  for (let i=0;i<S.alive.length;i++) {
    if (!S.alive[i]) continue;
    const x=S.positions[i*3],y=S.positions[i*3+1],z=S.positions[i*3+2];
    if(x<mnX)mnX=x; if(x>mxX)mxX=x; if(y<mnY)mnY=y; if(y>mxY)mxY=y; if(z<mnZ)mnZ=z; if(z>mxZ)mxZ=z;
  }
  // Gap size: the Radius slider sets how fine the density grid is (default 0.05 ≈ 28 cells across).
  const GRID = Math.max(8, Math.min(96, Math.round(1.4 / (Number($('fillRad')?.value) || 0.05))));
  const sizeX=Math.max(1e-6,mxX-mnX), sizeY=Math.max(1e-6,mxY-mnY), sizeZ=Math.max(1e-6,mxZ-mnZ);
  const cellOf = (x,y,z) => {
    const cx=Math.min(GRID-1,Math.floor((x-mnX)/sizeX*GRID));
    const cy=Math.min(GRID-1,Math.floor((y-mnY)/sizeY*GRID));
    const cz=Math.min(GRID-1,Math.floor((z-mnZ)/sizeZ*GRID));
    return cx*GRID*GRID + cy*GRID + cz;
  };
  const density = new Uint16Array(GRID*GRID*GRID);
  for (let i=0;i<S.alive.length;i++) { if (!S.alive[i]) continue; density[cellOf(S.positions[i*3],S.positions[i*3+1],S.positions[i*3+2])]++; }
  // Average density across occupied cells, to judge "sparse" relative to this model's own point spacing
  let occCells=0, totalDensity=0;
  for (let c=0;c<density.length;c++) if (density[c]>0) { occCells++; totalDensity+=density[c]; }
  const avgDensity = occCells ? totalDensity/occCells : 1;
  let filled=0;
  const edited = new Uint8Array(S.alive.length);
  const denseNear = (cell) => {
    // A thin cell next to a solid one is a gap in a real surface; a thin cell
    // out on its own is a floater and must not be inflated.
    const cx = Math.floor(cell / (GRID*GRID)), cy = Math.floor(cell / GRID) % GRID, cz = cell % GRID;
    for (const [dx,dy,dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
      const x=cx+dx,y=cy+dy,z=cz+dz; if (x<0||y<0||z<0||x>=GRID||y>=GRID||z>=GRID) continue;
      if (density[x*GRID*GRID+y*GRID+z] >= avgDensity) return true;
    }
    return false;
  };
  for (let i=0;i<S.alive.length;i++) {
    if (!S.alive[i]) continue;
    const cell = cellOf(S.positions[i*3],S.positions[i*3+1],S.positions[i*3+2]);
    const localDensity = density[cell];
    if (localDensity < avgDensity*0.4 && localDensity > 1 && denseNear(cell)) {
      // Grow the splat's real footprint (all three axes) to cover the gap,
      // capped so it doesn't balloon into an obviously oversized blob.
      const boost = Math.min(2.2, 1 + (avgDensity*0.4 - localDensity)/avgDensity);
      if (S.scaleXYZ) for (let a=0;a<3;a++) S.scaleXYZ[i*3+a] *= boost;
      if (S.scale) S.scale[i] *= boost;
      edited[i] = 1; filled++;
    }
  }
  if (filled) _markAttrEdited(edited);
  rebuildGeometry();
  setStatus(`Filled ${fmt(filled)} sparse points`, 'ok');
  showToast('Fill Holes', filled ? `Adjusted ${fmt(filled)} points in sparse regions` : 'No significant gaps detected');
});
$('isolateSubjectBtn')?.addEventListener('click', () => { autoClean(); });
function _gradeRgbForCommit(red,green,blue,out) {
  let r=red,g=green,b=blue;
  const exposure=1+S.exposure/100;r=clamp(r*exposure,0,1);g=clamp(g*exposure,0,1);b=clamp(b*exposure,0,1);
  if(S.contrast){const cf=1+(S.contrast/100)*1.5;r=clamp(.5+(r-.5)*cf,0,1);g=clamp(.5+(g-.5)*cf,0,1);b=clamp(.5+(b-.5)*cf,0,1);}
  if(S.curvePoints){const m=S.curvePoints.master;r=applyToneCurveValue(r,m);g=applyToneCurveValue(g,m);b=applyToneCurveValue(b,m);r=applyToneCurveValue(r,S.curvePoints.red);g=applyToneCurveValue(g,S.curvePoints.green);b=applyToneCurveValue(b,S.curvePoints.blue);}
  if(S.highlights||S.shadows||S.whites||S.blacks){const lum=.299*r+.587*g+.114*b;let adj=0;if(S.highlights)adj+=(S.highlights/100)*Math.max(0,(lum-.5)*2)*.4;if(S.shadows)adj+=(S.shadows/100)*Math.max(0,(.5-lum)*2)*.4;if(S.whites)adj+=(S.whites/100)*Math.max(0,(lum-.75)*4)*.5;if(S.blacks)adj+=(S.blacks/100)*Math.max(0,(.25-lum)*4)*.5;r=clamp(r+adj,0,1);g=clamp(g+adj,0,1);b=clamp(b+adj,0,1);}
  if(S.saturation){const lum=.299*r+.587*g+.114*b,f=1+S.saturation/100;r=clamp(lum+(r-lum)*f,0,1);g=clamp(lum+(g-lum)*f,0,1);b=clamp(lum+(b-lum)*f,0,1);}
  if(S.vibrance){const sat=Math.max(r,g,b)-Math.min(r,g,b),f=1+(S.vibrance/100)*(1-sat),lum=.299*r+.587*g+.114*b;r=clamp(lum+(r-lum)*f,0,1);g=clamp(lum+(g-lum)*f,0,1);b=clamp(lum+(b-lum)*f,0,1);}
  if(S.temperature>0){r=clamp(r+S.temperature/400,0,1);b=clamp(b-S.temperature/400,0,1);}else if(S.temperature<0){b=clamp(b-S.temperature/400,0,1);r=clamp(r+S.temperature/400,0,1);}
  if(S.tint){g=clamp(g-S.tint/400,0,1);r=clamp(r+S.tint/800,0,1);b=clamp(b+S.tint/800,0,1);}
  if(S.hueShift){const hue=(rgbToHue(r,g,b)+S.hueShift+360)%360,lum=.299*r+.587*g+.114*b,max=Math.max(r,g,b),min=Math.min(r,g,b),sat=max===0?0:(max-min)/max,c=(1-Math.abs(2*lum-1))*sat,x=c*(1-Math.abs((hue/60)%2-1)),m=lum-c/2;let rr,gg,bb;if(hue<60){rr=c;gg=x;bb=0;}else if(hue<120){rr=x;gg=c;bb=0;}else if(hue<180){rr=0;gg=c;bb=x;}else if(hue<240){rr=0;gg=x;bb=c;}else if(hue<300){rr=x;gg=0;bb=c;}else{rr=c;gg=0;bb=x;}r=clamp(rr+m,0,1);g=clamp(gg+m,0,1);b=clamp(bb+m,0,1);}
  if(S.hsl&&(S.hsl.red||S.hsl.orange||S.hsl.yellow||S.hsl.green||S.hsl.blue||S.hsl.purple)){const weights=hueWeights(rgbToHue(r,g,b));let adjustment=0;for(const key in HSL_ANCHORS)adjustment+=(S.hsl[key]/100)*weights[key];if(adjustment){if(S.hslMode==='hue'){const hue=rgbToHue(r,g,b),lum=.299*r+.587*g+.114*b,sat=Math.max(r,g,b)-Math.min(r,g,b);[r,g,b]=hueToRgb((hue+adjustment*90+360)%360,sat,lum);}else if(S.hslMode==='lum'){const lift=adjustment*.35;r=clamp(r+lift,0,1);g=clamp(g+lift,0,1);b=clamp(b+lift,0,1);}else{const lum=.299*r+.587*g+.114*b,f=clamp(1+adjustment,0,2.5);r=clamp(lum+(r-lum)*f,0,1);g=clamp(lum+(g-lum)*f,0,1);b=clamp(lum+(b-lum)*f,0,1);}}}
  out[0]=r;out[1]=g;out[2]=b;
}
$('applyColorBtn')?.addEventListener('click', () => {
  if(!S.alive||!S.colors){showToast('No scene loaded','Load a splat before applying a color grade.','warn');return;}
  pushHistory('color grade');
  if(!S.paintColors)S.paintColors=new Float32Array(S.colors.length).fill(-1);
  const rgb=new Float32Array(3),hidden=S.layerHidden;
  for(let i=0;i<S.alive.length;i++){
    if(!S.alive[i]||hidden?.[i])continue;
    const o=i*3;_gradeRgbForCommit(S.paintColors[o]>=0?S.paintColors[o]:S.colors[o],S.paintColors[o+1]>=0?S.paintColors[o+1]:S.colors[o+1],S.paintColors[o+2]>=0?S.paintColors[o+2]:S.colors[o+2],rgb);
    S.paintColors[o]=rgb[0];S.paintColors[o+1]=rgb[1];S.paintColors[o+2]=rgb[2];
  }
  S.exposure=S.contrast=S.highlights=S.shadows=S.whites=S.blacks=0;S.saturation=S.vibrance=S.temperature=S.tint=S.hueShift=0;
  S.hsl={red:0,orange:0,yellow:0,green:0,blue:0,purple:0};S.curvePoints=_defaultToneCurves();S.curveChannel='master';
  colorAdjIds.forEach(id=>{const el=$(id);if(el)el.value=0;});colorAdjVals.forEach(id=>{const el=$(id);if(el)el.textContent='0';});
  ['hslRed','hslOrange','hslYellow','hslGreen','hslBlue','hslPurple'].forEach(id=>{const el=$(id);if(el)el.value=0;});
  ['hslR','hslO','hslY','hslG','hslB2','hslP'].forEach(id=>{const el=$(id);if(el)el.textContent='0';});
  for(const[id,channel]of Object.entries(curveChannelButtons))$(id)?.classList.toggle('active',channel==='master');
  rebuildGeometry();drawToneCurve();
  showToast('Color grade applied','The visible points now keep this grade in exports. Undo restores their previous colors.','ok');
});
// ─── LAYER LOCKS ─────────────────────────────────────────────────────────────
// A locked layer is frozen: whatever tool runs (move, rotate, whole-scene,
// brush, paint, clean-ups, Solidify…), its splats are put back exactly and
// never stay selected. Done centrally in rebuildGeometry so new tools are
// covered too.
const _LOCK_FIELDS = [['positions', 3], ['rotation', 4], ['opacity', 1], ['scaleXYZ', 3], ['scale', 1], ['colors', 3], ['paintColors', 3], ['alive', 1]];
function _refreshLayerLocks() {
  const n = S.alive?.length || 0;
  const locked = new Uint8Array(n); let any = false;
  (S.layers || []).forEach(L => { if (!L.locked || !L.mask) return; for (let i = 0; i < Math.min(n, L.mask.length); i++) if (L.mask[i]) { locked[i] = 1; any = true; } });
  if (!any) { S.layerLocked = null; S._lockFreeze = null; return; }
  const prev = S._lockFreeze, prevAt = new Map();
  if (prev) prev.idx.forEach((i, k) => prevAt.set(i, k));
  const idx = []; for (let i = 0; i < n; i++) if (locked[i]) idx.push(i);
  const freeze = { idx, data: {} };
  for (const [key, w] of _LOCK_FIELDS) {
    const src = S[key]; if (!src || typeof src.length !== 'number') continue;
    const out = new (src.constructor)(idx.length * w);
    idx.forEach((i, k) => {
      const pk = prevAt.get(i), old = prev?.data?.[key];
      for (let j = 0; j < w; j++) out[k * w + j] = (pk !== undefined && old) ? old[pk * w + j] : src[i * w + j];
    });
    freeze.data[key] = out;
  }
  S.layerLocked = locked; S._lockFreeze = freeze;
}
function _enforceLayerLocks() {
  const f = S._lockFreeze; if (!f || !S.alive) return 0;
  let restored = 0;
  for (const [key, w] of _LOCK_FIELDS) {
    const dst = S[key], src = f.data[key]; if (!dst || !src) continue;
    f.idx.forEach((i, k) => {
      if (i * w + w > dst.length) return;
      for (let j = 0; j < w; j++) if (dst[i * w + j] !== src[k * w + j]) { dst[i * w + j] = src[k * w + j]; restored++; }
    });
  }
  if (S.selected) for (const i of f.idx) if (i < S.selected.length) S.selected[i] = 0;
  if (restored && !_enforceLayerLocks._warned) {
    _enforceLayerLocks._warned = true; setTimeout(() => { _enforceLayerLocks._warned = false; }, 2500);
    setStatus('Locked layers stay as they are — unlock them in Layers to edit', 'warn');
  }
  return restored;
}
window.FumocaLayerLocks = { refresh: _refreshLayerLocks, enforce: _enforceLayerLocks };

function renderLayers() {
  const list = $('layerList'); if (!list) return;
  list.innerHTML = '';
  const mainRow = document.createElement('div');
  mainRow.className = 'layer-item' + (S.activeLayerId === null ? ' active' : '');
  mainRow.dataset.layer = 'main';
  mainRow.innerHTML = `<div class="layer-icon">🧊</div><div class="layer-name">Main (ungrouped)</div><span class="layer-vis">👁</span>`;
  mainRow.addEventListener('click', (e) => {
    if (e.target.classList.contains('layer-vis')) return;
    S.activeLayerId = null;
    if (!S.alive) return;
    const grouped = new Uint8Array(S.alive.length);
    S.layers.forEach(L => { for (let i=0;i<L.mask.length;i++) if (L.mask[i]) grouped[i]=1; });
    for (let i=0;i<S.alive.length;i++) S.selected[i] = (S.alive[i] && !grouped[i] && !S.layerHidden?.[i]) ? 1 : 0;
    rebuildGeometry();
    renderLayers();
    refreshTransformSourceMap();
    syncTransformGizmo();
    _syncViewportHud();
  });
  list.appendChild(mainRow);

  S.layers.forEach(L => {
    const row = document.createElement('div');
    row.className = 'layer-item' + (S.activeLayerId === L.id ? ' active' : '');
    row.dataset.layer = L.id;
    const safeName = String(L.name || 'Layer').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    row.innerHTML = `<div class="layer-icon">${L.icon||'📦'}</div><div class="layer-name" title="Double-click to rename">${safeName}</div><span class="layer-lock" title="${L.locked ? 'Locked — click to unlock' : 'Lock: nothing can move or change it'}" style="cursor:pointer;padding:0 4px;opacity:${L.locked ? 1 : .45}">${L.locked ? '🔒' : '🔓'}</span><span class="layer-vis">${L.visible ? '👁' : '🚫'}</span>`;
    if (L.locked) row.style.boxShadow = 'inset 3px 0 0 #f5b301';
    row.querySelector('.layer-name').addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const name = prompt('Layer name', L.name || '');
      if (!name || !name.trim()) return;
      S.layers = S.layers.map(x => (x.id === L.id ? { ...x, name: name.trim().slice(0, 60) } : x));
      renderLayers(); setStatus(`Renamed to “${name.trim().slice(0, 60)}”`, 'ok');
    });
    row.querySelector('.layer-lock').addEventListener('click', (e) => {
      e.stopPropagation();
      const curL = S.layers.find(x => x.id === L.id) || L;   // undo may have swapped the objects
      pushHistory(curL.locked ? 'unlock layer' : 'lock layer');
      const next = { ...curL, locked: !curL.locked };
      S.layers = S.layers.map(x => (x.id === L.id ? next : x));
      _refreshLayerLocks();
      if (next.locked) { for (let i = 0; i < S.selected.length; i++) if (next.mask[i]) S.selected[i] = 0; if (S.activeLayerId === L.id) S.activeLayerId = null; }
      rebuildGeometry(); renderLayers(); refreshTransformSourceMap(); syncTransformGizmo(); _syncViewportHud();
      setStatus(next.locked ? `${next.name} is locked — it stays exactly where it is` : `${next.name} unlocked — you can move and edit it`, 'ok');
    });
    row.addEventListener('click', (e) => {
      if (L.locked && !e.target.classList.contains('layer-vis')) { setStatus(`${L.name} is locked — click 🔒 to unlock it first`, 'warn'); return; }
      if (e.target.classList.contains('layer-vis')) {
        L.visible = !L.visible;
        S.layerHidden = new Uint8Array(S.alive.length);
        S.layers.forEach(LL => { if (!LL.visible) for (let i=0;i<LL.mask.length;i++) if (LL.mask[i]) S.layerHidden[i]=1; });
        if (!L.visible && S.activeLayerId === L.id) {
          S.selected.fill(0);
          S.activeLayerId = null;
        } else {
          for (let i=0;i<S.selected.length;i++) if (L.mask[i] && !L.visible) S.selected[i] = 0;
        }
        rebuildGeometry();
        renderLayers();
        syncTransformGizmo();
        _syncViewportHud();
        return;
      }
      S.activeLayerId = L.id;
      // Selecting a layer must select only its live, visible points and attach
      // the transform gizmo immediately; otherwise Move/Rotate can remain
      // detached or continue targeting a previous point selection.
      for (let i=0;i<S.selected.length;i++) {
        S.selected[i] = (S.alive[i] && L.mask[i] && !S.layerHidden?.[i]) ? 1 : 0;
      }
      $('layerOpac').value = Math.round((L.opacity??1)*100);
      if ($('layerSolid')) $('layerSolid').checked = !!L.solid;
      $('layerOpacVal').textContent = Math.round((L.opacity??1)*100)+'%';
      rebuildGeometry();
      renderLayers();
      refreshTransformSourceMap();
      syncTransformGizmo();
      _syncViewportHud();
      setStatus(`Selected subject: ${L.name} (${fmt(selectedPointCount())} points)`, 'ok');
    });
    list.appendChild(row);
  });
}
// ── ENVIRONMENT LIGHTING ─────────────────────────────────────────────────────
// This renderer has no per-point surface normals (it's unlit point
// rendering — each point shows its stored color directly), so true
// directional/Lambertian lighting isn't available without adding normal
// estimation first, which is a much bigger feature on its own. This is a
// real, working, honestly-scoped approximation instead: Ambient is a
// uniform multiplier, Key/Fill are gradients along a fixed light axis
// relative to the model's own bounding box, Rim brightens points near the
// silhouette edge relative to the current camera. Different from true
// per-normal lighting, but genuinely computed from real geometry — not
// decorative sliders.
S.envAmbient = 0.8; S.envKey = 0.6; S.envFill = 0.3; S.envRim = 0.4; S.envColor = '#ffffff';
[['envAmbient','envAmbientVal','envAmbient'],['envKey','envKeyVal','envKey'],
 ['envFill','envFillVal','envFill'],['envRim','envRimVal','envRim']].forEach(([id,valId,key])=>{
  $(id)?.addEventListener('input', e=>{
    const v=Number(e.target.value);
    S[key]=v/100;
    const vEl=$(valId); if(vEl) vEl.textContent=v+'%';
    rebuildGeometry();
  });
});
$('envLightColor')?.addEventListener('input', e=>{ S.envColor=e.target.value; rebuildGeometry(); });
function hexToRgb01(hex){
  const n = parseInt(hex.replace('#',''),16);
  return [((n>>16)&255)/255, ((n>>8)&255)/255, (n&255)/255];
}

// ─── COLLISION BETWEEN LAYERS (js/modules/splat-collision.js) ───────────────
const _collision = import('../modules/splat-collision.js?v=20261127-collide01');
const _activeLayer = () => (S.layers || []).find(x => x.id === S.activeLayerId) || null;
const _layerIdx = (L) => { const out = []; for (let i = 0; i < Math.min(L.mask.length, S.alive.length); i++) if (L.mask[i] && S.alive[i]) out.push(i); return out; };
const _centroidOf = (idx) => { const c = [0, 0, 0]; for (const i of idx) for (let k = 0; k < 3; k++) c[k] += S.positions[i * 3 + k]; return c.map(v => v / Math.max(1, idx.length)); };
function _obstacleIdx(except, { solidOnly = true } = {}) {
  const inOther = new Uint8Array(S.alive.length), grouped = new Uint8Array(S.alive.length);
  (S.layers || []).forEach(L => { for (let i = 0; i < Math.min(L.mask.length, S.alive.length); i++) if (L.mask[i]) { grouped[i] = 1; if (L.id !== except.id && L.visible !== false && (!solidOnly || L.solid)) inOther[i] = 1; } });
  const out = [];
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && !S.layerHidden?.[i] && (inOther[i] || (!solidOnly && !grouped[i]))) out.push(i);
  return out;
}
// remember where a solid layer started, so a move into something stops at contact
function _noteMoveStart() {
  const L = _activeLayer();
  S._moveStart = L?.solid ? { id: L.id, c: _centroidOf(_layerIdx(L)) } : null;
}
async function _collideAfterMove() {
  const start = S._moveStart; S._moveStart = null;
  const L = _activeLayer(); if (!start || !L || L.id !== start.id || !L.solid) return;
  const C = await _collision, idx = _layerIdx(L), obst = _obstacleIdx(L);
  if (!idx.length || !obst.length) return;
  const now = _centroidOf(idx), delta = now.map((v, k) => v - start.c[k]);
  if (Math.hypot(...delta) < 1e-9) return;
  const cell = C.cellFor(S.positions, S.alive), vox = C.voxelize(S.positions, obst, cell, { opacity: S.opacity });
  const f = C.backOff(C.samplePoints(S.positions, idx, { opacity: S.opacity }), vox, delta);
  if (f === null || f >= 1) return;
  const back = delta.map(v => -(1 - f) * v);
  for (const i of idx) for (let k = 0; k < 3; k++) S.positions[i * 3 + k] += back[k];
  rebuildGeometry(); refreshTransformSourceMap(); syncTransformGizmo();
  setStatus(`${L.name} stopped where it meets another solid object`, 'ok');
}
window.FumocaLayerCollision = { noteStart: _noteMoveStart, afterMove: _collideAfterMove };
$('layerSolid')?.addEventListener('change', (e) => {
  const L = _activeLayer(); if (!L) { e.target.checked = false; setStatus('Click a layer first', 'warn'); return; }
  S.layers = S.layers.map(x => (x.id === L.id ? { ...x, solid: e.target.checked } : x));
  setStatus(e.target.checked ? `${L.name} is solid — it stops when it meets other solid layers` : `${L.name} can pass through others`, 'ok');
});
$('layerDropBtn')?.addEventListener('click', async () => {
  const L = _activeLayer(); if (!L) { setStatus('Click a layer first', 'warn'); return; }
  if (L.locked) { setStatus(`${L.name} is locked`, 'warn'); return; }
  const C = await _collision, idx = _layerIdx(L), obst = _obstacleIdx(L, { solidOnly: false });
  if (!idx.length) return;
  const cell = C.cellFor(S.positions, S.alive), vox = C.voxelize(S.positions, obst, cell, { opacity: S.opacity });
  // the floor: the lowest solid point of everything else, or the layer's own ground if it's alone
  let floor = Infinity; for (const i of obst) floor = Math.min(floor, S.positions[i * 3 + 1]);
  if (!Number.isFinite(floor)) floor = 0;
  const pts = C.samplePoints(S.positions, idx, { opacity: S.opacity });
  const d = C.dropDistance(pts, vox, floor);
  if (d < cell * 0.25) { setStatus(`${L.name} is already resting on something`, 'ok'); return; }
  pushHistory('drop layer');
  // fall with a little acceleration
  const steps = 14; let done = 0;
  for (let k = 1; k <= steps; k++) {
    const target = d * (k / steps) ** 2, dy = target - done; done = target;
    for (const i of idx) S.positions[i * 3 + 1] -= dy;
    rebuildGeometry();
    await new Promise(r => requestAnimationFrame(r));
  }
  refreshTransformSourceMap(); syncTransformGizmo();
  setStatus(`${L.name} dropped ${d.toFixed(3)} and is resting on what's below`, 'ok');
});
let _voxView = null;
$('layerVoxBtn')?.addEventListener('click', async () => {
  if (_voxView) { scene.remove(_voxView); _voxView.geometry.dispose(); _voxView.material.dispose(); _voxView = null; $('layerVoxBtn').textContent = '▦ Show voxels'; return; }
  const L = _activeLayer(); if (!L) { setStatus('Click a layer first', 'warn'); return; }
  const C = await _collision, cell = C.cellFor(S.positions, S.alive), vox = C.voxelize(S.positions, _layerIdx(L), cell, { opacity: S.opacity });
  const keys = [...vox.set].slice(0, 40000);
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(cell * 0.92, cell * 0.92, cell * 0.92), new THREE.MeshBasicMaterial({ color: 0xc8ff00, wireframe: true, transparent: true, opacity: 0.35, depthWrite: false }), keys.length);
  const m = new THREE.Matrix4();
  keys.forEach((k, j) => { const [x, y, z] = k.split(',').map(Number); m.makeTranslation((x + 0.5) * cell, (y + 0.5) * cell, (z + 0.5) * cell); mesh.setMatrixAt(j, m); });
  mesh.name = 'fumoca-voxels'; mesh.frustumCulled = false;
  scene.add(mesh); _voxView = mesh;
  $('layerVoxBtn').textContent = '▦ Hide voxels';
  setStatus(`${L.name}: ${fmt(vox.set.size)} voxels (${cell.toFixed(3)} each) — its collision shape, filled inside where it's closed`, 'ok');
});
$('layerFocusBtn')?.addEventListener('click', () => {
  const L = (S.layers || []).find(x => x.id === S.activeLayerId);
  if (!L) { setStatus('Click a layer first', 'warn'); return; }
  const box = new THREE.Box3(), p = new THREE.Vector3(); let n = 0;
  for (let i = 0; i < L.mask.length; i++) if (L.mask[i] && S.alive[i]) { box.expandByPoint(p.set(S.positions[i*3], S.positions[i*3+1], S.positions[i*3+2])); n++; }
  if (!n) return;
  const c = box.getCenter(new THREE.Vector3()), r = Math.max(1e-3, box.getSize(new THREE.Vector3()).length() / 2);
  const dir = camera.position.clone().sub(controls.target).normalize();
  controls.target.copy(c); camera.position.copy(c).addScaledVector(dir, r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.1);
  camera.updateProjectionMatrix(); controls.update();
  setStatus(`Focused on ${L.name}`, 'ok');
});
$('layerSoloBtn')?.addEventListener('click', () => {
  const L = (S.layers || []).find(x => x.id === S.activeLayerId);
  const soloing = (S.layers || []).some(x => x._soloHidden);
  if (soloing) {
    S.layers = S.layers.map(x => (x._soloHidden ? { ...x, visible: true, _soloHidden: false } : x));
  } else {
    if (!L) { setStatus('Click a layer first', 'warn'); return; }
    S.layers = S.layers.map(x => (x.id !== L.id && x.visible !== false ? { ...x, visible: false, _soloHidden: true } : x));
  }
  S.layerHidden = new Uint8Array(S.alive.length);
  S.layers.forEach(LL => { if (!LL.visible) for (let i = 0; i < LL.mask.length; i++) if (LL.mask[i]) S.layerHidden[i] = 1; });
  for (let i = 0; i < S.selected.length; i++) if (S.layerHidden[i]) S.selected[i] = 0;
  rebuildGeometry(); renderLayers(); syncTransformGizmo(); _syncViewportHud();
  $('layerSoloBtn').textContent = soloing ? '◎ Solo' : '◎ Show all';
  setStatus(soloing ? 'Showing every layer' : `Only ${L.name} is showing`, 'ok');
});
$('addLayerBtn')?.addEventListener('click', () => {
  if (!S.alive) { showToast('Add Layer', 'Load a file first', 'warn'); return; }
  let n=0; for (let i=0;i<S.selected.length;i++) if (S.selected[i]) n++;
  if (!n) { showToast('Add Layer', 'Select some points first (lasso/box/brush), then Add', 'warn'); return; }
  const name = prompt('Layer name', `Layer ${S.layers.length+1}`);
  if (!name) return;
  S.layers.push({ id: 'layer_'+Date.now(), name, icon:'📦', mask: S.selected.slice(), visible: true, opacity: 1 });
  S.selected.fill(0);
  renderLayers(); rebuildGeometry();
  showToast('Layer added', `"${name}" — ${fmt(n)} points`);
});
$('delLayerBtn')?.addEventListener('click', () => {
  if (S.activeLayerId === null) { showToast('Delete Layer', 'Select a layer (not Main) first', 'warn'); return; }
  const idx = S.layers.findIndex(L => L.id === S.activeLayerId);
  if (idx === -1) return;
  const removed = S.layers[idx].name;
  S.layers.splice(idx, 1);
  S.activeLayerId = null;
  S.layerHidden = new Uint8Array(S.alive.length);
  S.layers.forEach(LL => { if (!LL.visible) for (let i=0;i<LL.mask.length;i++) if (LL.mask[i]) S.layerHidden[i]=1; });
  renderLayers(); rebuildGeometry();
  showToast('Layer removed', `"${removed}" — points returned to Main`);
});
$('layerOpac')?.addEventListener('input', (e) => {
  const v = Number(e.target.value);
  $('layerOpacVal').textContent = v + '%';
  if (S.activeLayerId === null) return; // opacity only applies to a selected named layer, not Main
  const L = S.layers.find(l => l.id === S.activeLayerId);
  if (L) { L.opacity = v/100; rebuildGeometry(); }
});
$('resetColorBtn')?.addEventListener('click', () => {
  S.exposure = S.contrast = S.saturation = S.temperature = 0;
  S.curvePoints = _defaultToneCurves(); S.curveChannel = 'master';
  for(const [id,channel] of Object.entries(curveChannelButtons))$(id)?.classList.toggle('active',channel==='master');
  S.highlights = S.shadows = S.whites = S.blacks = S.vibrance = S.tint = S.hueShift = 0;
  S.hsl = { red:0, orange:0, yellow:0, green:0, blue:0, purple:0 };
  colorAdjIds.forEach(id => { const el = $(id); if (el) el.value = 0; });
  colorAdjVals.forEach(id => { const el = $(id); if (el) el.textContent = '0'; });
  ['hslRed','hslOrange','hslYellow','hslGreen','hslBlue','hslPurple'].forEach(id => { const el=$(id); if (el) el.value=0; });
  ['hslR','hslO','hslY','hslG','hslB2','hslP'].forEach(id => { const el=$(id); if (el) el.textContent='0'; });
  rebuildGeometry(); drawToneCurve();
  showToast('Reset', 'Color grade reset to defaults');
});
$('resetCurveBtn')?.addEventListener('click', () => {
  S.exposure = S.contrast = 0;
  S.curvePoints = _defaultToneCurves();
  $('adjExp').value='0';$('adjCon').value='0';$('adjExpVal').textContent='0';$('adjConVal').textContent='0';
  rebuildGeometry();drawToneCurve();showToast('Tone curve reset','RGB and channel curves returned to neutral.');
});
$('applyTrnBtn')?.addEventListener('click', () => {
  if (!S.alive) return;
  const scl = Number($('trnScale').value) / 100;
  const opDelta = Number($('trnOpac').value) / 100;
  const tempDelta = Number($('trnTemp')?.value) / 400;
  const rx = THREE.MathUtils.degToRad(Number($('trnRotX')?.value) || 0);
  const ry = THREE.MathUtils.degToRad(Number($('trnRotY')?.value) || 0);
  const rz = THREE.MathUtils.degToRad(Number($('trnRotZ')?.value) || 0);
  let cx = 0, cy = 0, cz = 0, n = 0;
  for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && S.selected[i]) { cx += S.positions[i*3]; cy += S.positions[i*3+1]; cz += S.positions[i*3+2]; n++; }
  if (!n) { showToast('Select points first', 'Use box, lasso, or brush select', 'warn'); return; }
  let liveCount=0;for(let i=0;i<S.alive.length;i++)if(S.alive[i])liveCount++;
  const allSelected=n===liveCount;
  pushHistory('transform');
  cx /= n; cy /= n; cz /= n;
  const rotation = new THREE.Euler(rx, ry, rz, 'XYZ');
  const rotationQ = new THREE.Quaternion().setFromEuler(rotation);
  const pivot = new THREE.Vector3(cx, cy, cz);
  const move = new THREE.Vector3(Number($('trnMoveX')?.value) || 0, Number($('trnMoveY')?.value) || 0, Number($('trnMoveZ')?.value) || 0);
  for (let i = 0; i < S.alive.length; i++) {
    if (!S.alive[i] || !S.selected[i]) continue;
    const p = new THREE.Vector3(S.positions[i*3], S.positions[i*3+1], S.positions[i*3+2]);
    p.sub(pivot).multiplyScalar(scl).applyEuler(rotation).add(pivot).add(move);
    S.positions[i*3] = p.x; S.positions[i*3+1] = p.y; S.positions[i*3+2] = p.z;
    if (S.scale) S.scale[i] *= scl;
    if (S.scaleXYZ) for (let axis = 0; axis < 3; axis++) S.scaleXYZ[i*3+axis] *= scl;
    if (S.rotation) {
      const oldQ = new THREE.Quaternion(S.rotation[i*4+1], S.rotation[i*4+2], S.rotation[i*4+3], S.rotation[i*4]);
      oldQ.premultiply(rotationQ).normalize();
      S.rotation.set([oldQ.w, oldQ.x, oldQ.y, oldQ.z], i * 4);
    }
    if (S.opacity) S.opacity[i] = clamp(S.opacity[i] + opDelta, 0, 1);
    if (tempDelta && S.paintColors && S.colors) {
      const r = S.paintColors[i*3] >= 0 ? S.paintColors[i*3] : S.colors[i*3];
      const g = S.paintColors[i*3+1] >= 0 ? S.paintColors[i*3+1] : S.colors[i*3+1];
      const b = S.paintColors[i*3+2] >= 0 ? S.paintColors[i*3+2] : S.colors[i*3+2];
      S.paintColors[i*3] = clamp(r + tempDelta, 0, 1);
      S.paintColors[i*3+1] = clamp(g, 0, 1);
      S.paintColors[i*3+2] = clamp(b - tempDelta, 0, 1);
    }
  }
  window.FumocaGaussianRenderer?.invalidateSort();
  rebuildGeometry(); _refreshSceneReference(allSelected); syncTransformGizmo(); renderMeasurementList(); renderMeasurementOverlay(); setStatus('Transform applied', 'ok');
});
function rotateEntireScene(axis, degrees) {
  if (!S.alive) return;
  const previous = S.selected.slice();
  const previousTemp = $('trnTemp').value;
  S.selected.fill(0);
  for(let i=0;i<S.alive.length;i++) if(S.alive[i]) S.selected[i]=1;
  $('trnRotX').value = axis==='x' ? degrees : 0;
  $('trnRotY').value = axis==='y' ? degrees : 0;
  $('trnRotZ').value = axis==='z' ? degrees : 0;
  $('trnScale').value = '100'; $('trnMoveX').value='0'; $('trnMoveY').value='0'; $('trnMoveZ').value='0'; $('trnOpac').value='0'; $('trnTemp').value='0';
  $('applyTrnBtn').click();
  $('trnTemp').value = previousTemp;
  S.selected.set(previous); rebuildGeometry(); syncTransformGizmo();
}
$('orientXPosBtn')?.addEventListener('click',()=>rotateEntireScene('x',90));
$('orientXNegBtn')?.addEventListener('click',()=>rotateEntireScene('x',-90));
$('orientYPosBtn')?.addEventListener('click',()=>rotateEntireScene('y',90));
$('orientYNegBtn')?.addEventListener('click',()=>rotateEntireScene('y',-90));
$('orientFlipBtn')?.addEventListener('click',()=>rotateEntireScene('x',180));
$('orientZPosBtn')?.addEventListener('click',()=>rotateEntireScene('z',90));
$('orientZNegBtn')?.addEventListener('click',()=>rotateEntireScene('z',-90));
const fxPresets = {
  fxHologram: { hue: 175, saturation: 18, temperature: -8, scan: 42, glitch: 0 },
  fxMatrix: { hue: 115, saturation: 5, temperature: -12, scan: 24, glitch: 0 },
  fxGlitch: { hue: 28, saturation: 24, temperature: 0, scan: 65, glitch: 72 },
  fxRetro: { hue: 0, saturation: -24, temperature: 28, scan: 0, glitch: 0 },
};
Object.entries(fxPresets).forEach(([id, preset]) => $(id)?.addEventListener('click', () => {
  S.hueShift = preset.hue;
  S.saturation = preset.saturation;
  S.temperature = preset.temperature;
  $('adjHue').value = preset.hue; $('adjHueVal').textContent = `${preset.hue}°`;
  $('adjSat').value = preset.saturation; $('adjSatVal').textContent = preset.saturation;
  $('adjTemp').value = preset.temperature; $('adjTempVal').textContent = preset.temperature;
  $('scanStr').value = preset.scan; $('scanVal').textContent = `${preset.scan}%`;
  $('glitchStr').value = preset.glitch; $('glitchVal').textContent = `${preset.glitch}%`;
  rebuildGeometry();
  showToast('FX Preset', `${id.replace('fx', '')} color treatment applied to the current scene.`);
}));
$('renderImageBtn')?.addEventListener('click', async () => {
  if (!S.positions) { showToast('No File', 'Load a splat first', 'warn'); return; }
  // Honour the panel: size (1×–8×), format (PNG / JPEG / WebP) and background.
  const scale = { '1x': 1, '2x': 2, '4x': 4, '8x': 8 }[$('exportRes')?.value] || 2;
  const fmtText = ($('exportFmt')?.selectedOptions?.[0]?.textContent || 'PNG').toUpperCase();
  const [mime, ext] = fmtText.startsWith('JPEG') ? ['image/jpeg', 'jpg'] : fmtText.startsWith('WEBP') ? ['image/webp', 'webp'] : ['image/png', 'png'];
  const bgText = ($('exportBg')?.selectedOptions?.[0]?.textContent || 'Transparent').toLowerCase();
  const prevPR = renderer.getPixelRatio(), size = renderer.getSize(new THREE.Vector2());
  const maxDim = Math.min(renderer.capabilities.maxTextureSize || 4096, 8192);
  const pr = Math.max(0.5, Math.min(prevPR * scale, maxDim / Math.max(size.x, size.y, 1)));
  try {
    startBlobEffect();
    renderer.setPixelRatio(pr); renderer.setSize(size.x, size.y, false);
    renderer.render(scene, camera);
    const src = renderer.domElement, out = document.createElement('canvas');
    out.width = src.width; out.height = src.height;
    const ctx = out.getContext('2d');
    const opaque = mime === 'image/jpeg' || bgText !== 'transparent';
    if (opaque) {
      if (bgText.startsWith('white')) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, out.width, out.height); }
      else if (bgText.startsWith('current') && bgCanvas?.width) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, out.width, out.height); ctx.drawImage(bgCanvas, 0, 0, out.width, out.height); }
      else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, out.width, out.height); }
    }
    // Effects panel (bloom, depth of field, grain…) are baked in too.
    ctx.drawImage(window.FumocaViewportFX?.isActive?.() ? window.FumocaViewportFX.process(src) : src, 0, 0);
    const blob = await new Promise(r => out.toBlob(r, mime, 0.92));
    if (!blob) throw new Error('This browser could not encode the image.');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `fumoca_render_${out.width}x${out.height}.${ext}`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast('Rendered', `${out.width}×${out.height} ${ext.toUpperCase()} saved`);
  } catch (error) {
    showToast('Render failed', error.message || String(error), 'warn');
  } finally {
    renderer.setPixelRatio(prevPR); renderer.setSize(size.x, size.y, false); onResize();
  }
});
$('renderSequenceBtn')?.addEventListener('click', async event => {
  if (!S.positions) { showToast('No File', 'Load a splat first', 'warn'); return; }
  const button = event.currentTarget, originalText = button.textContent;
  button.disabled = true; button.textContent = 'Rendering views…';
  const cameraPosition = camera.position.clone(), cameraQuaternion = camera.quaternion.clone();
  const target = controls.target.clone(), previousEnabled = controls.enabled, previousAutoRotate = controls.autoRotate;
  const files = [];
  try {
    controls.enabled = false; controls.autoRotate = false;
    const dx = cameraPosition.x - target.x, dz = cameraPosition.z - target.z;
    for (let i = 0; i < 12; i++) {
      const angle = (Math.PI * 2 * i) / 12, c = Math.cos(angle), s = Math.sin(angle);
      camera.position.set(target.x + dx*c - dz*s, cameraPosition.y, target.z + dx*s + dz*c);
      camera.lookAt(target); camera.updateMatrixWorld(true);
      renderer.render(scene, camera);
      const blob = await new Promise(resolve => renderer.domElement.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error(`Could not render view ${i + 1}.`);
      files.push({ name: `view-${String(i + 1).padStart(2,'0')}.png`, bytes: new Uint8Array(await blob.arrayBuffer()) });
      button.textContent = `Rendering ${i + 1}/12…`;
    }
    const crcTable = new Uint32Array(256);
    for (let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);crcTable[n]=c>>>0;}
    const crc32 = bytes => { let c=0xffffffff;for(const byte of bytes)c=crcTable[(c^byte)&255]^(c>>>8);return (c^0xffffffff)>>>0; };
    const encoder = new TextEncoder(), localParts=[], centralParts=[];
    let offset=0;
    for (const file of files) {
      const name=encoder.encode(file.name), crc=crc32(file.bytes), local=new Uint8Array(30+name.length), lv=new DataView(local.buffer);
      lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x0800,true);lv.setUint16(8,0,true);
      lv.setUint32(14,crc,true);lv.setUint32(18,file.bytes.length,true);lv.setUint32(22,file.bytes.length,true);lv.setUint16(26,name.length,true);local.set(name,30);
      localParts.push(local,file.bytes);
      const central=new Uint8Array(46+name.length),cv=new DataView(central.buffer);
      cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x0800,true);cv.setUint16(10,0,true);
      cv.setUint32(16,crc,true);cv.setUint32(20,file.bytes.length,true);cv.setUint32(24,file.bytes.length,true);cv.setUint16(28,name.length,true);cv.setUint32(42,offset,true);central.set(name,46);
      centralParts.push(central);offset+=local.length+file.bytes.length;
    }
    const centralSize=centralParts.reduce((sum,part)=>sum+part.length,0), end=new Uint8Array(22), ev=new DataView(end.buffer);
    ev.setUint32(0,0x06054b50,true);ev.setUint16(8,files.length,true);ev.setUint16(10,files.length,true);ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
    const zip=new Blob([...localParts,...centralParts,end],{type:'application/zip'}),url=URL.createObjectURL(zip),a=document.createElement('a');
    a.href=url;a.download='fumoca-12-views.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
    showToast('Views exported', '12 orbit PNGs were saved in fumoca-12-views.zip.', 'ok');
  } catch(error) { showToast('Sequence render failed', error.message || String(error), 'warn'); }
  finally {
    camera.position.copy(cameraPosition);camera.quaternion.copy(cameraQuaternion);controls.target.copy(target);
    controls.enabled=previousEnabled;controls.autoRotate=previousAutoRotate;controls.update();renderer.render(scene,camera);
    button.disabled=false;button.textContent=originalText;
  }
});
$('addKeyframeBtn')?.addEventListener('click', async () => {
  if (!window.FumocaStudio?.addKeyframeFromCurrentView) {
    showToast('Keyframe unavailable', 'The 4D timeline is still initializing. Try again in a moment.', 'warn');
    return;
  }
  await window.FumocaStudio.addKeyframeFromCurrentView();
  const states = window.Fumoca4D?.getStates?.() || [];
  const clip = $('timelineKeyframeClip');
  if (clip && states.length) clip.textContent = `${states.length} camera keyframe${states.length === 1 ? '' : 's'}`;
});
$('tlPlay')?.addEventListener('click', () => {
  if (!S.alive) return showToast('Load a scene', 'Import a point cloud before recording a timeline preview.', 'warn');
  $('capturePanel')?.classList.add('open');
  $('capRecordBtn')?.click();
});
$('tlStop')?.addEventListener('click', () => {
  if (mediaRecorder?.state === 'recording') mediaRecorder.stop();
  else showToast('Timeline', 'There is no recording in progress to stop.', 'warn');
});

// ─── KEYBOARD SHORTCUTS ──────────────────────────────────────────────────────
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); return; }
  if (e.key === 'Escape') { clearSelection(); S.lassoPoints = []; renderLasso(); return; }
  const keyMap = { b: 'orbit', h: 'pan', z: 'zoom-tool', x: 'box', l: 'lasso', o: 'outline', m: 'magic', e: 'brush-erase', s: 'brush-select', p: 'paint', v: 'move', r: 'rotate' };
  if (keyMap[e.key.toLowerCase()]) setMode(keyMap[e.key.toLowerCase()]);
  if (e.key.toLowerCase() === 'i') { setMode('fill'); setStatus('Fill gaps — paint holes; load a photo to match real colour', 'ok'); }
  if (e.key.toLowerCase() === 'g') setDisplayMode(S.displayMode === 'blob' ? 'dot' : 'blob');
  if (e.key.toLowerCase() === 'd') setDisplayMode('dot');
  if (e.key === '[') { S.brushSize = Math.max(4, S.brushSize - 4); $('brushSize').value = S.brushSize; $('brushSizeVal').textContent = S.brushSize + 'px'; }
  if (e.key === ']') { S.brushSize = Math.min(200, S.brushSize + 4); $('brushSize').value = S.brushSize; $('brushSizeVal').textContent = S.brushSize + 'px'; }
});

// ─── DRAG & DROP ─────────────────────────────────────────────────────────────
['dragenter', 'dragover'].forEach(t => window.addEventListener(t, e => { e.preventDefault(); document.body.classList.add('drag-on'); }));
['dragleave', 'drop'].forEach(t => window.addEventListener(t, e => { e.preventDefault(); document.body.classList.remove('drag-on'); }));
window.addEventListener('drop', async e => { const f = e.dataTransfer?.files?.[0]; if (f) await loadFile(f).catch(err => { setStatus(err.message, 'warn'); showToast('Could not open file', err.message, 'warn'); }); });
$('dropZone').addEventListener('click', () => { $('fileInput').value = ''; $('fileInput').click(); });

// ─── MOBILE PANEL TOGGLES ────────────────────────────────────────────────────
function closeMobilePanels(){
  $('panelLeft')?.classList.remove('mobile-open');
  $('panelRight')?.classList.remove('mobile-open');
  $('mobileToolsToggle')?.classList.remove('active');
  $('mobileEffectsToggle')?.classList.remove('active');
  $('mobilePanelBackdrop')?.classList.remove('show');
}
$('mobileToolsToggle')?.addEventListener('click',()=>{
  const opening = !$('panelLeft').classList.contains('mobile-open');
  closeMobilePanels();
  if(opening){ $('panelLeft').classList.add('mobile-open'); $('mobileToolsToggle').classList.add('active'); $('mobilePanelBackdrop').classList.add('show'); }
});
$('mobileEffectsToggle')?.addEventListener('click',()=>{
  const opening = !$('panelRight').classList.contains('mobile-open');
  closeMobilePanels();
  if(opening){ $('panelRight').classList.add('mobile-open'); $('mobileEffectsToggle').classList.add('active'); $('mobilePanelBackdrop').classList.add('show'); }
});
$('mobilePanelBackdrop')?.addEventListener('click', closeMobilePanels);

// ─── URL BOOTSTRAP ───────────────────────────────────────────────────────────
(async function bootstrap() {
  const params  = new URLSearchParams(location.search);
  let fileUrl   = params.get('file');
  const splatId = params.get('splatId') || params.get('nifId');

  // Await the same module import used by the early bootstrap. The previous
  // polling loop could add a full 3-second delay before every cloud NIF lookup.
  if (!window._fumocaSupabase) {
    try {
      const mod = await import('../supabaseClient.js');
      window._fumocaSupabase = mod.supabase;
    } catch (_) { /* local file editing remains available without cloud auth */ }
  }

  // Load the live NIF record even when the editor was opened with a direct
  // file URL, so source-capture links and metadata survive later edits.
  if (params.get('nifId')) {
    try {
      const sb = window._fumocaSupabase || window.supabase;
      if (sb) {
        const { data } = await sb.from('nif_files').select('*').eq('id', params.get('nifId')).maybeSingle();
        if (data) {
          // The database row is authoritative. A page may already hold an
          // older in-memory record (or a stale URL from a shared link), so
          // never let that cached r2_key overwrite the freshly fetched one.
          window._fumocaCurrentRecord = { ...(window._fumocaCurrentRecord || {}), ...data };
          window._fumocaCurrentRecord.meta = data.meta || {};
          // Always prefer the canonical R2 key for a NIF record. saveLiveEdit
          // writes a new immutable object and advances nif_files.r2_key; using
          // an old output_url/fileUrl here would silently reopen the old scan.
          if (data.r2_key) {
            try {
              const r2mod = await import('../r2Client.js');
              const client = r2mod.default || r2mod;
              fileUrl = client.publicUrl('nif-files', data.r2_key);
            } catch (resolveError) {
              console.warn('[Bootstrap] Could not resolve current NIF R2 key:', resolveError);
              fileUrl = data.output_url || data.nif_url || data.splat_url || null;
            }
          } else if (!fileUrl) {
            fileUrl = data.output_url || data.nif_url || data.splat_url || null;
          }
          _renderLidarSourceLinks(data.meta || {});
        }
      }
    } catch (e) { console.warn('[Bootstrap] NIF record lookup failed:', e); }
  }

  // If we have a splatId but no file URL, look it up from Supabase
  if (!fileUrl && splatId) {
    try {
      setStatus('Looking up splat…', 'busy'); setProgress(10);
      const sb = window._fumocaSupabase || window.supabase;
      if (sb) {
        const { data, error } = await sb.from('splats')
          .select('splat_url,output_url,ply_url,title,metadata,bounding_box,camera_views')
          .eq('id', splatId).single();
        if (!error && data) {
          fileUrl = data.output_url || data.ply_url || data.splat_url || null;
          if (!window._fumocaCurrentRecord) window._fumocaCurrentRecord = { id: splatId, ...data };
        }
      }
    } catch (e) { console.warn('[Bootstrap] Supabase lookup failed:', e); }
  }

  // Ensure _fumocaCurrentRecord exists for publish/save guards
  if (splatId && !window._fumocaCurrentRecord) {
    window._fumocaCurrentRecord = { id: splatId, splat_url: fileUrl, output_url: fileUrl };
  }

  if (!fileUrl) { setStatus('Ready — drop a .ply, .splat, .spz, .sog, .ksplat or .nif to begin editing'); return; }

  try {
    setStatus('Loading from URL…', 'busy'); setProgress(20);
    const res = await fetch(fileUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status} — ${res.statusText}`);
    const blob2 = await res.blob();
    const name  = decodeURIComponent((fileUrl.split('/').pop() || 'scene').split('?')[0]);
    const file  = new File([blob2], name, { type: blob2.type || 'application/octet-stream' });
    S.splatSourceUrl = fileUrl;
    await loadFile(file, fileUrl);
  } catch (err) {
    setStatus(`Load failed: ${err.message}`, 'warn');
    showToast('Load Failed', err.message, 'warn');
    console.error('[Bootstrap] URL load failed:', err);
  }
})();

// ─── INIT ────────────────────────────────────────────────────────────────────
window.addEventListener('resize', onResize);
resizeBgCanvas(); resizeBlobCanvas(); onResize();
drawToneCurve();
drawBackground();
setStatus('Ready — drop a .ply, .splat, .spz, .sog, .ksplat or .nif to begin editing');
if ($('fileInput')) $('fileInput').accept = STUDIO_IMPORT_ACCEPT;
if ($('addSplatInput')) $('addSplatInput').accept = STUDIO_IMPORT_ACCEPT;

// Init display
setDisplayMode('blob');
setMode('orbit');

// Add a subtle animated BG grid on load
let _animBgT = 0;
function animBg() {
  _animBgT++;
  if (_animBgT % 120 === 0) drawBackground(); // refresh occasionally
  requestAnimationFrame(animBg);
}
animBg();
