/**
 * FUMOCA 4D camera-keyframe gizmos.
 * Uses scene-relative frustum dimensions so cameras remain visible at real
 * capture distances. Animation cameras are distinct from source PLY cameras.
 */
import * as THREE from 'three';

let objects = [];
let pathLine = null;
let enabled = true;
let pickTargets = [];
let pickEntries = [];
let boundCanvas = null;
let pointerDown = null;
let pickCallback = null;
let lastStates = [];
let lastRenderOptions = {};
let selectedIndex = -1;
let proximityEntries = [];
const hookedScenes = new WeakSet();
const pickRaycaster = new THREE.Raycaster();

// While the viewport camera stands at (or inside the frustum of) a saved
// view, that view's own guide would fill the screen. Hide just that guide,
// every frame, and show it again as soon as the camera moves away.
function hookProximity(scene) {
  if (!scene || hookedScenes.has(scene)) return;
  hookedScenes.add(scene);
  const previous = scene.onBeforeRender;
  scene.onBeforeRender = function (renderer, sceneArg, camera, ...rest) {
    if (typeof previous === 'function') previous.call(this, renderer, sceneArg, camera, ...rest);
    const eye = camera?.position;
    if (!eye) return;
    for (const entry of proximityEntries) {
      const near = eye.distanceTo(entry.position) < entry.radius;
      for (const object of entry.objects) object.visible = !near;
    }
  };
}
pickRaycaster.params.Line.threshold = 0.12;

function clear(scene) {
  for (const object of objects) {
    scene?.remove(object);
    object.traverse?.(child => {
      child.geometry?.dispose?.();
      if (Array.isArray(child.material)) child.material.forEach(m => { m.map?.dispose?.(); m.dispose?.(); });
      else { child.material?.map?.dispose?.(); child.material?.dispose?.(); }
    });
  }
  objects = [];
  proximityEntries = [];
  pickTargets = [];
  pickEntries = [];
  if (pathLine) {
    scene?.remove(pathLine);
    pathLine.geometry?.dispose?.();
    pathLine.material?.dispose?.();
    pathLine = null;
  }
}

function getSceneScale() {
  const positions = window.S?.positions || window._fumocaState?.positions;
  if (!positions || positions.length < 3) return 1;
  const stride = Math.max(3, Math.floor(positions.length / 30000 / 3) * 3);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += stride) {
    for (let axis = 0; axis < 3; axis++) {
      const value = Number(positions[i + axis]);
      if (!Number.isFinite(value)) continue;
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  const size = Math.hypot(max[0]-min[0], max[1]-min[1], max[2]-min[2]);
  return Number.isFinite(size) && size > 0.001 ? size : 1;
}

export function renderCameraKeyframeGizmos(states = [], options = {}) {
  const scene = options.scene || window._fumocaScene;
  if (!scene) return { rendered: 0, reason: 'Studio scene is unavailable.' };
  lastStates = states.slice();
  lastRenderOptions = { ...options };
  selectedIndex = Number.isInteger(options.selectedIndex) ? options.selectedIndex : selectedIndex;
  clear(scene);
  hookProximity(scene);
  if (!enabled) return { rendered: 0, hidden: true };

  const valid = states.map((state,originalIndex)=>({state,originalIndex})).filter(({state}) =>
    Array.isArray(state?.camera_state?.position) &&
    state.camera_state.position.length === 3 &&
    Array.isArray(state.camera_state?.quaternion) &&
    state.camera_state.quaternion.length === 4
  );
  if (!valid.length) return { rendered: 0 };

  const sceneScale = getSceneScale();
  const cameraReach = Math.max(...states.map(state => {
    const p=state?.camera_state?.position||[0,0,0];
    return Math.hypot(Number(p[0])||0,Number(p[1])||0,Number(p[2])||0);
  }),0);
  const far = Math.max(sceneScale * 0.42, cameraReach * 0.18, 0.5);
  const markerRadius = Math.max(sceneScale * 0.02, cameraReach * 0.006, 0.05);
  const points = [];

  valid.forEach(({state,originalIndex}) => {
    const index = originalIndex;
    const data = state.camera_state;
    const isSelected = index === selectedIndex;
    const color = isSelected ? 0xffbf47 : (index === valid.length - 1 ? 0x00e5ff : 0xb7e900);
    const camera = new THREE.PerspectiveCamera(
      Number.isFinite(data.fov) ? data.fov : 60,
      Number.isFinite(options.aspect) ? options.aspect : 1.4,
      Math.max(sceneScale * 0.001, 0.005),
      far
    );
    camera.name = `FUMOCA animation camera ${index + 1}`;
    camera.position.fromArray(data.position);
    camera.quaternion.fromArray(data.quaternion);
    camera.updateMatrixWorld(true);

    const group = new THREE.Group();
    group.name = `FUMOCA camera keyframe ${index + 1}`;
    group.userData.fumocaCameraKeyframeIndex = index;
    group.userData.fumocaCameraKeyframeId = state.id || null;
    group.position.copy(camera.position);
    group.quaternion.copy(camera.quaternion);

    // A compact camera silhouette: body, lens barrel and glass.
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(markerRadius * 2.7, markerRadius * 1.75, markerRadius * 1.35),
      new THREE.MeshBasicMaterial({ color, depthTest:false, toneMapped:false })
    );
    body.name = `Camera ${index + 1} body`;
    body.renderOrder = 100;
    group.add(body);
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(markerRadius * 0.62, markerRadius * 0.72, markerRadius * 0.9, 16),
      new THREE.MeshBasicMaterial({ color:isSelected ? 0xffe1a3 : 0xdffaff, depthTest:false, toneMapped:false })
    );
    lens.rotation.x = Math.PI / 2;
    lens.position.z = -markerRadius * 1.05;
    lens.renderOrder = 101;
    group.add(lens);
    const glass = new THREE.Mesh(
      new THREE.CircleGeometry(markerRadius * 0.48, 16),
      new THREE.MeshBasicMaterial({ color:isSelected ? 0xff8c32 : 0x28dfff, depthTest:false, toneMapped:false })
    );
    glass.position.z = -markerRadius * 1.53;
    glass.renderOrder = 102;
    group.add(glass);

    const top = new THREE.Mesh(
      new THREE.BoxGeometry(markerRadius * 0.95, markerRadius * 0.28, markerRadius * 0.55),
      new THREE.MeshBasicMaterial({ color, depthTest:false, toneMapped:false })
    );
    top.position.set(-markerRadius * 0.55, markerRadius * 0.98, 0);
    top.renderOrder = 100;
    group.add(top);

    if (isSelected) {
      const halo = new THREE.Mesh(
        new THREE.RingGeometry(markerRadius * 2.0, markerRadius * 2.28, 32),
        new THREE.MeshBasicMaterial({ color:0xffbf47, transparent:true, opacity:0.95, side:THREE.DoubleSide, depthTest:false, toneMapped:false })
      );
      halo.renderOrder = 103;
      group.add(halo);
    }

    // Screen-facing numbered label makes every saved view easy to identify.
    const labelCanvas = document.createElement('canvas');
    labelCanvas.width = 128; labelCanvas.height = 64;
    const ctx = labelCanvas.getContext('2d');
    ctx.fillStyle = isSelected ? '#ffbf47' : '#0b1820';
    ctx.strokeStyle = isSelected ? '#fff0c7' : '#54dfff';
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.roundRect(5, 5, 118, 54, 14); ctx.fill(); ctx.stroke();
    ctx.fillStyle = isSelected ? '#101010' : '#ffffff';
    ctx.font = 'bold 34px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(index + 1), 64, 32);
    const labelTexture = new THREE.CanvasTexture(labelCanvas);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map:labelTexture, transparent:true, depthTest:false, toneMapped:false }));
    label.scale.set(markerRadius * 5.0, markerRadius * 2.5, 1);
    label.position.set(0, markerRadius * 2.8, 0);
    label.renderOrder = 110;
    group.add(label);

    // Invisible, forgiving hit target makes the camera selectable without
    // changing the visible marker or frustum geometry.
    const hitTarget = new THREE.Mesh(
      new THREE.SphereGeometry(Math.max(markerRadius * 3.2, sceneScale * 0.022, 0.09), 12, 8),
      new THREE.MeshBasicMaterial({
        transparent: true, opacity: 0, colorWrite: false,
        depthWrite: false, depthTest: false
      })
    );
    hitTarget.name = `FUMOCA camera ${index + 1} hit target`;
    hitTarget.userData.fumocaCameraKeyframeIndex = index;
    hitTarget.userData.fumocaCameraKeyframeId = state.id || null;
    group.add(hitTarget);
    pickTargets.push(hitTarget);
    pickEntries.push({ target:hitTarget, index, id:state.id || null });

    // Direction arrow points along the camera's local -Z viewing axis.
    const arrowLength = Math.max(sceneScale * 0.075, markerRadius * 5);
    const arrow = new THREE.Mesh(
      new THREE.ConeGeometry(markerRadius * 0.72, arrowLength, 10),
      new THREE.MeshBasicMaterial({ color, depthTest: false, toneMapped: false })
    );
    arrow.position.set(0, 0, -arrowLength * 0.85);
    arrow.rotation.x = -Math.PI / 2;
    arrow.renderOrder = 100;
    group.add(arrow);

    scene.add(group);
    objects.push(group);

    const helper = new THREE.CameraHelper(camera);
    helper.name = `FUMOCA camera frustum ${index + 1}`;
    helper.setColors(color, color, 0xffffff, color, color);
    helper.material.depthTest = false;
    helper.material.transparent = true;
    helper.material.opacity = isSelected ? 1 : 0.62;
    helper.material.toneMapped = false;
    helper.renderOrder = 99;
    scene.add(helper);
    objects.push(helper);
    proximityEntries.push({ position:camera.position.clone(), radius:Math.max(markerRadius * 6, far * 0.35), objects:[group, helper] });
    points.push(camera.position.clone());
  });

  if (points.length > 1) {
    const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.45);
    const tube = new THREE.TubeGeometry(curve, Math.max(48, points.length * 24), Math.max(sceneScale * 0.0014, 0.004), 5, false);
    const material = new THREE.MeshBasicMaterial({
      color:0x28dfff, transparent:true, opacity:0.88,
      depthTest:false, toneMapped:false
    });
    pathLine = new THREE.Mesh(tube, material);
    pathLine.name = 'FUMOCA smooth 4D camera path';
    pathLine.renderOrder = 98;
    scene.add(pathLine);

    const glow = new THREE.Mesh(
      new THREE.TubeGeometry(curve, Math.max(48, points.length * 24), Math.max(sceneScale * 0.0034, 0.009), 5, false),
      new THREE.MeshBasicMaterial({ color:0x00bfff, transparent:true, opacity:0.12, depthTest:false, toneMapped:false })
    );
    glow.name = 'FUMOCA camera path glow';
    glow.renderOrder = 97;
    scene.add(glow);
    objects.push(glow);
  }

  return { rendered: valid.length, path: Boolean(pathLine), sceneScale, frustumFar: far };
}

/** Bind click-to-select on the Studio WebGL canvas. A click on a camera
 * marker selects that saved keyframe; a drag remains an OrbitControls gesture. */
export function setSelectedCameraKeyframe(index) {
  selectedIndex = Number.isInteger(Number(index)) ? Number(index) : -1;
  renderCameraKeyframeGizmos(lastStates, { ...lastRenderOptions, selectedIndex });
}

export function bindCameraKeyframePicking({ canvas, camera, getCamera, onSelect } = {}) {
  const targetCanvas = canvas || document.querySelector('#viewport canvas:last-of-type');
  const eventSurface = targetCanvas?.closest('#viewport') || targetCanvas;
  if (!targetCanvas || !eventSurface) return false;
  pickCallback = typeof onSelect === 'function' ? onSelect : pickCallback;

  if (boundCanvas === eventSurface) return true;
  if (boundCanvas) {
    boundCanvas.removeEventListener('pointerdown', handlePointerDown, true);
    boundCanvas.removeEventListener('pointerup', handlePointerUp, true);
  }
  boundCanvas = eventSurface;
  boundCanvas.addEventListener('pointerdown', handlePointerDown, true);
  boundCanvas.addEventListener('pointerup', handlePointerUp, true);
  return true;

  function handlePointerDown(event) {
    if (event.button !== 0 || event.isPrimary === false) {
      pointerDown = null;
      return;
    }
    pointerDown = { id:event.pointerId, x:event.clientX, y:event.clientY };
  }

  function handlePointerUp(event) {
    const start = pointerDown;
    pointerDown = null;
    if (!start || start.id !== event.pointerId || event.button !== 0) return;
    if (event.target !== targetCanvas && event.target !== eventSurface) return;
    // Do not interpret OrbitControls drags as camera selections.
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    if (!pickEntries.length) return;

    const activeCamera = (typeof getCamera === 'function' ? getCamera() : null) ||
      camera || window._fumocaStudioCamera || window._fumocaCamera || window._fumocaViewerCamera;
    if (!activeCamera) return;
    const rect = targetCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    window._fumocaScene?.updateMatrixWorld?.(true);
    activeCamera.updateMatrixWorld?.(true);
    activeCamera.updateProjectionMatrix?.();

    // First use a true ray/sphere intersection.
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    pickRaycaster.setFromCamera(pointer, activeCamera);
    const rayHit = pickRaycaster.intersectObjects(pickTargets, false)[0];
    let selected = rayHit
      ? pickEntries.find(entry => entry.target === rayHit.object)
      : null;

    // Fallback to a screen-space hit radius around each visible camera body.
    // This remains reliable when the scene has unusual scale or camera clipping.
    if (!selected) {
      const projected = new THREE.Vector3();
      let bestDistance = 26;
      for (const entry of pickEntries) {
        entry.target.getWorldPosition(projected);
        projected.project(activeCamera);
        if (projected.z < -1 || projected.z > 1) continue;
        const sx = rect.left + (projected.x + 1) * 0.5 * rect.width;
        const sy = rect.top + (1 - projected.y) * 0.5 * rect.height;
        const distance = Math.hypot(event.clientX - sx, event.clientY - sy);
        if (distance < bestDistance) {
          bestDistance = distance;
          selected = entry;
        }
      }
    }
    if (selected) pickCallback?.(selected.index, selected.id);
  }
}

export function areCameraKeyframeGizmosVisible() { return enabled; }

export function setCameraKeyframeGizmosVisible(value) {
  enabled = Boolean(value);
  if (!enabled) clear(window._fumocaScene);
  else window.Fumoca4D?.refreshCameraGizmos?.();
  return enabled;
}

export function clearCameraKeyframeGizmos() {
  clear(window._fumocaScene);
}
