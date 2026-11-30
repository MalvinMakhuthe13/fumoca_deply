/**
 * FUMOCA 4D camera animation engine.
 * Camera keyframes are persisted in the owning asset's metadata contract:
 * nif_files.meta.motion_states for NIF, splats.metadata.motion_states for legacy.
 */
import { captureCameraState, interpolateCameraState } from './camera-keyframe-utils.js';
import { persistMotionStates } from './motion-state-persistence.js';

const Fumoca4D = (() => {
  const S = {
    active: false,
    states: [],
    startTime: 0,
    frameToken: 0,
    audioCtx: null,
    panner: null,
    audioEl: null,
    renderer: null,
    record: null,
  };

  function getCamera() {
    return window._fumocaViewerCamera ||
      S.renderer?.camera ||
      S.renderer?._camera ||
      window._fumocaViewer?.camera ||
      window._fumocaViewer?._camera ||
      null;
  }

  function getControls() {
    return window._fumocaViewerControls ||
      S.renderer?.controls ||
      S.renderer?._controls ||
      window._fumocaViewer?.controls ||
      null;
  }

  function readSavedStates(record) {
    const metadata = record?.meta ?? record?.metadata ?? {};
    return Array.isArray(metadata.motion_states)
      ? metadata.motion_states.slice().sort((a, b) => Number(a.time_offset || 0) - Number(b.time_offset || 0))
      : [];
  }

  async function init(record, renderer) {
    stopPlayback();
    S.record = record || null;
    S.renderer = renderer || null;
    S.states = readSavedStates(record);

    if (!record?.id) {
      console.info('[4D] No asset record ID; camera keyframes are unavailable until an asset is loaded.');
      return false;
    }

    // Keep the current audio behaviour, but do not make audio a prerequisite
    // for camera animation or metadata persistence.
    if (record.ambient_audio_url) _initSpatialAudio(record);
    console.info(`[4D] Loaded ${S.states.length} persisted camera keyframe(s)`);
    window.dispatchEvent(new CustomEvent('fumoca:4dReady', {
      detail: { splatId: record.id, states: S.states.length },
    }));
    return S.states.length > 0;
  }

  function applyCameraState(state) {
    const camera = getCamera();
    const controls = getControls();
    if (!camera || !state) return false;

    const [x, y, z] = state.position;
    const [qx, qy, qz, qw] = state.quaternion;
    camera.position?.set?.(x, y, z);
    camera.quaternion?.set?.(qx, qy, qz, qw);

    if (controls?.target?.set && state.target) {
      controls.target.set(...state.target);
    }
    if (Number.isFinite(state.fov) && Number.isFinite(camera.fov)) {
      camera.fov = state.fov;
      camera.updateProjectionMatrix?.();
    }
    if (Number.isFinite(state.zoom) && Number.isFinite(camera.zoom)) {
      camera.zoom = state.zoom;
      camera.updateProjectionMatrix?.();
    }
    controls?.update?.();
    if (!controls) camera.updateMatrixWorld?.();
    return true;
  }

  function stopPlayback() {
    S.active = false;
    S.frameToken++;
  }

  function _blendLoop(ts, token) {
    if (!S.active || token !== S.frameToken) return;
    if (S.states.length < 2) {
      stopPlayback();
      window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackUnavailable', {
        detail: { message: 'Add at least two camera keyframes to play an animation.' },
      }));
      return;
    }

    const first = Number(S.states[0].time_offset || 0);
    const last = Number(S.states[S.states.length - 1].time_offset || 0);
    const duration = last - first;
    if (!(duration > 0)) {
      stopPlayback();
      window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackUnavailable', {
        detail: { message: 'Keyframes need increasing timestamps before playback.' },
      }));
      return;
    }

    const elapsed = (ts - S.startTime) / 1000;
    const time = first + (elapsed % duration);
    let left = S.states[0], right = S.states[S.states.length - 1];
    for (let i = 0; i < S.states.length - 1; i++) {
      if (time >= Number(S.states[i].time_offset || 0) &&
          time <= Number(S.states[i + 1].time_offset || 0)) {
        left = S.states[i];
        right = S.states[i + 1];
        break;
      }
    }
    const span = Number(right.time_offset || 0) - Number(left.time_offset || 0);
    const raw = span > 0 ? (time - Number(left.time_offset || 0)) / span : 0;
    const eased = 0.5 - 0.5 * Math.cos(Math.max(0, Math.min(1, raw)) * Math.PI);
    const blended = interpolateCameraState(left, right, eased);
    applyCameraState(blended);

    if (left.viewport_anchor && right.viewport_anchor) {
      const a = left.viewport_anchor, b = right.viewport_anchor;
      const x = Number(a.x ?? 50) + (Number(b.x ?? 50) - Number(a.x ?? 50)) * eased;
      const y = Number(a.y ?? 42) + (Number(b.y ?? 42) - Number(a.y ?? 42)) * eased;
      document.documentElement.style.setProperty('--focus-x', `${x.toFixed(2)}%`);
      document.documentElement.style.setProperty('--focus-y', `${y.toFixed(2)}%`);
    }

    if (S.panner) _updateSpatialAudio();
    requestAnimationFrame(next => _blendLoop(next, token));
  }

  function toggle4D() {
    if (S.active) {
      stopPlayback();
      return false;
    }
    if (S.states.length < 2) {
      window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackUnavailable', {
        detail: { message: 'Add at least two camera keyframes before starting playback.' },
      }));
      return false;
    }
    S.active = true;
    S.startTime = performance.now();
    const token = ++S.frameToken;
    requestAnimationFrame(ts => _blendLoop(ts, token));
    return true;
  }

  async function captureKeyframe(label) {
    const record = S.record || window._fumocaCurrentRecord;
    if (!record?.id) {
      const error = new Error('No saved asset is active. Open a NIF or legacy asset before adding a keyframe.');
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaveFailed', { detail: { message: error.message } }));
      throw error;
    }

    const camera = getCamera();
    const controls = getControls();
    let cameraState;
    try {
      cameraState = captureCameraState(camera, controls);
    } catch (error) {
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaveFailed', { detail: { message: error.message } }));
      throw error;
    }

    const nextTime = S.states.length
      ? Math.max(...S.states.map(state => Number(state.time_offset) || 0)) + 2
      : 0;
    const anchor = {
      x: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--focus-x')) || 50,
      y: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--focus-y')) || 42,
      wx: cameraState.target[0],
      wy: cameraState.target[1],
      wz: cameraState.target[2],
    };
    const state = {
      id: globalThis.crypto?.randomUUID?.() || `kf-${Date.now()}-${S.states.length + 1}`,
      step_label: String(label || `Camera ${S.states.length + 1}`).trim().slice(0, 100),
      time_offset: nextTime,
      viewport_anchor: anchor,
      camera_state: cameraState,
      pose_data: null,
      created_at: new Date().toISOString(),
    };

    const sb = window._fumocaSupabase;
    if (!sb) {
      const error = new Error('Supabase client unavailable. Camera keyframe was not saved.');
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaveFailed', { detail: { message: error.message } }));
      throw error;
    }

    const nextStates = [...S.states, state];
    try {
      await persistMotionStates(record, nextStates, sb);
      S.record = record;
      S.states = nextStates;
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaved', {
        detail: { splatId: record.id, state, count: nextStates.length },
      }));
      console.info(`[4D] Saved camera keyframe "${state.step_label}" at ${nextTime}s`);
      return state;
    } catch (error) {
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaveFailed', {
        detail: { splatId: record.id, message: error.message || String(error) },
      }));
      throw error;
    }
  }

  function _initSpatialAudio(record) {
    try {
      S.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      S.audioEl = new Audio(record.ambient_audio_url);
      S.audioEl.loop = record.ambient_audio_loop !== false;
      S.audioEl.volume = record.ambient_audio_volume || 0.35;
      const source = S.audioCtx.createMediaElementSource(S.audioEl);
      S.panner = S.audioCtx.createPanner();
      S.panner.panningModel = 'HRTF';
      S.panner.distanceModel = 'inverse';
      S.panner.refDistance = 1;
      S.panner.maxDistance = 50;
      source.connect(S.panner).connect(S.audioCtx.destination);
      S.audioEl.play().catch(() => {});
    } catch (error) {
      console.warn('[4D] Spatial audio init failed:', error);
    }
  }

  function _updateSpatialAudio() {
    const camera = getCamera();
    if (!camera || !S.panner) return;
    try {
      S.panner.positionX.value = camera.position.x;
      S.panner.positionY.value = camera.position.y;
      S.panner.positionZ.value = camera.position.z;
    } catch (_) {}
  }

  return {
    init,
    captureKeyframe,
    toggle4D,
    isActive: () => S.active,
    getStates: () => S.states.slice(),
    dispose: () => {
      stopPlayback();
      S.audioEl?.pause();
      S.audioCtx?.close();
      S.audioEl = null;
      S.audioCtx = null;
      S.panner = null;
    },
  };
})();

window.Fumoca4D = Fumoca4D;
export default Fumoca4D;
