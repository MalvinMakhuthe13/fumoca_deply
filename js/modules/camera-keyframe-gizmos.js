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
const pickRaycaster = new THREE.Raycaster();
pickRaycaster.params.Line.threshold = 0.12;

function clear(scene) {
  for (const object of objects) {
    scene?.remove(object);
    object.traverse?.(child => {
      child.geometry?.dispose?.();
      if (Array.isArray(child.material)) child.material.forEach(m => m.dispose?.());
      else child.material?.dispose?.();
    });
  }
  objects = [];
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
  clear(scene);
  if (!enabled) return { rendered: 0, hidden: true };

  const valid = states.filter(state =>
    Array.isArray(state?.camera_state?.position) &&
    state.camera_state.position.length === 3 &&
    Array.isArray(state.camera_state?.quaternion) &&
    state.camera_state.quaternion.length === 4
  );
  if (!valid.length) return { rendered: 0 };

  const sceneScale = getSceneScale();
  const far = Math.max(sceneScale * 0.32, 0.5);
  const markerRadius = Math.max(sceneScale * 0.012, 0.035);
  const points = [];

  valid.forEach((state, index) => {
    const data = state.camera_state;
    const color = index === valid.length - 1 ? 0x00e5ff : 0xd4ff00;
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

    // Bright camera-body marker at the exact saved camera position.
    const body = new THREE.Mesh(
      new THREE.SphereGeometry(markerRadius, 12, 8),
      new THREE.MeshBasicMaterial({ color, depthTest: false, toneMapped: false })
    );
    body.name = `Camera ${index + 1} position marker`;
    body.renderOrder = 100;
    group.add(body);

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
    helper.material.opacity = 0.95;
    helper.material.toneMapped = false;
    helper.renderOrder = 99;
    scene.add(helper);
    objects.push(helper);
    points.push(camera.position.clone());
  });

  if (points.length > 1) {
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({
      color: 0x00e5ff, transparent: true, opacity: 0.95,
      depthTest: false, toneMapped: false
    });
    pathLine = new THREE.Line(geometry, material);
    pathLine.name = 'FUMOCA 4D camera animation path';
    pathLine.renderOrder = 98;
    scene.add(pathLine);
  }

  return { rendered: valid.length, path: Boolean(pathLine), sceneScale, frustumFar: far };
}

/** Bind click-to-select on the Studio WebGL canvas. A click on a camera
 * marker selects that saved keyframe; a drag remains an OrbitControls gesture. */
export function bindCameraKeyframePicking({ canvas, camera, onSelect } = {}) {
  const targetCanvas = canvas || document.querySelector('#viewport canvas');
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
    // Do not interpret OrbitControls drags as camera selections.
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    if (!pickEntries.length) return;

    const activeCamera = camera || window._fumocaViewerCamera || window._fumocaCamera;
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
