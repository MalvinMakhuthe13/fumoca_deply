/**
 * FUMOCA 4D camera-keyframe scene gizmos.
 * Draws animation cameras and their path in the Studio Three.js scene.
 * These are FUMOCA animation cameras, not source capture-camera metadata.
 */
import * as THREE from 'three';

const helpers = [];
let pathLine = null;
let enabled = true;

function clear(scene) {
  for (const helper of helpers) {
    scene?.remove(helper.camera);
    scene?.remove(helper);
    helper.dispose?.();
  }
  helpers.length = 0;
  if (pathLine) {
    scene?.remove(pathLine);
    pathLine.geometry?.dispose();
    pathLine.material?.dispose();
    pathLine = null;
  }
}

export function renderCameraKeyframeGizmos(states = [], options = {}) {
  const scene = options.scene || window._fumocaScene;
  if (!scene) return { rendered: 0, reason: 'Studio scene is unavailable.' };
  clear(scene);
  if (!enabled) return { rendered: 0, hidden: true };

  const valid = states.filter(state =>
    Array.isArray(state?.camera_state?.position) &&
    state.camera_state.position.length === 3 &&
    Array.isArray(state?.camera_state?.quaternion) &&
    state.camera_state.quaternion.length === 4
  );
  if (!valid.length) return { rendered: 0 };

  const points = [];
  valid.forEach((state, index) => {
    const data = state.camera_state;
    const camera = new THREE.PerspectiveCamera(
      Number.isFinite(data.fov) ? data.fov : 60,
      Number.isFinite(options.aspect) ? options.aspect : 1.4,
      0.025,
      0.65
    );
    camera.name = `FUMOCA animation camera ${index + 1}`;
    camera.position.fromArray(data.position);
    camera.quaternion.fromArray(data.quaternion);
    camera.updateMatrixWorld(true);
    scene.add(camera);

    const helper = new THREE.CameraHelper(camera);
    const color = index === valid.length - 1 ? 0x00e5ff : 0xd4ff00;
    helper.setColors(color, color, 0xffffff, color, color);
    helper.name = `FUMOCA keyframe gizmo ${index + 1}`;
    helper.renderOrder = 30;
    scene.add(helper);
    helpers.push(helper);
    points.push(camera.position.clone());
  });

  if (points.length > 1) {
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineDashedMaterial({
      color: 0x00e5ff, dashSize: 0.09, gapSize: 0.045,
      transparent: true, opacity: 0.9, depthTest: false
    });
    pathLine = new THREE.Line(geometry, material);
    pathLine.computeLineDistances();
    pathLine.name = 'FUMOCA 4D camera path';
    pathLine.renderOrder = 29;
    scene.add(pathLine);
  }

  return { rendered: helpers.length, path: Boolean(pathLine) };
}

export function setCameraKeyframeGizmosVisible(value) {
  enabled = Boolean(value);
  if (!enabled) clear(window._fumocaScene);
  return enabled;
}

export function clearCameraKeyframeGizmos() {
  clear(window._fumocaScene);
}
