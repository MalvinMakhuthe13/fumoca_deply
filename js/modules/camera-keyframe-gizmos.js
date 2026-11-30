/**
 * FUMOCA 4D camera-keyframe gizmos.
 * Uses scene-relative frustum dimensions so cameras remain visible at real
 * capture distances. Animation cameras are distinct from source PLY cameras.
 */
import * as THREE from 'three';

let objects = [];
let pathLine = null;
let enabled = true;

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

export function setCameraKeyframeGizmosVisible(value) {
  enabled = Boolean(value);
  if (!enabled) clear(window._fumocaScene);
  else window.Fumoca4D?.refreshCameraGizmos?.();
  return enabled;
}

export function clearCameraKeyframeGizmos() {
  clear(window._fumocaScene);
}
