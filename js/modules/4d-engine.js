/**
 * FUMOCA 4D camera animation engine.
 * Camera tracks belong to a scene session, not to a particular asset table.
 * NIF/legacy cloud metadata remains an optional sync target; IndexedDB is the
 * durable offline source for imported PLY, SPLAT and NIF scenes.
 */
import { captureCameraState, interpolateCameraState } from './camera-keyframe-utils.js';
import {
  renderCameraKeyframeGizmos, setCameraKeyframeGizmosVisible,
  bindCameraKeyframePicking,
} from './camera-keyframe-gizmos.js';
import { persistMotionStates } from './motion-state-persistence.js';
import {
  loadCameraSession, saveCameraSession, exportCameraSession,
  parseCameraSessionSidecar,
} from './camera-session-store.js';

const Fumoca4D = (() => {
  const S = {
    active:false, states:[], startTime:0, frameToken:0, flyToken:0, audioCtx:null,
    panner:null, audioEl:null, renderer:null, record:null,
    sceneKey:null, sceneName:'', format:'unknown', initialized:false,
  };

  function getCamera() {
    return window._fumocaViewerCamera || S.renderer?.camera || S.renderer?._camera ||
      window._fumocaViewer?.camera || window._fumocaViewer?._camera || null;
  }
  function getControls() {
    return window._fumocaViewerControls || S.renderer?.controls || S.renderer?._controls ||
      window._fumocaViewer?.controls || null;
  }
  function readSavedStates(record) {
    const metadata = record?.meta ?? record?.metadata ?? {};
    return Array.isArray(metadata.motion_states)
      ? metadata.motion_states.slice().sort((a,b) => Number(a.time_offset||0)-Number(b.time_offset||0))
      : [];
  }
  function currentRecord(record) {
    return record || window._fumocaCurrentRecord || null;
  }
  function sceneFormat(record, name = '') {
    const explicit = String(record?._assetKind || record?.assetKind || record?.asset_kind ||
      window._fumocaLoadedFormat || window._fumocaOpenedMeta?.source_format ||
      window._fumocaOpenedMeta?.format || window._fumocaOpenedMeta?.kind ||
      (window.S || window._fumocaState)?.reconstructionMeta?.kind || '').toLowerCase();
    if (['nif','legacy','ply','splat'].includes(explicit)) return explicit === 'legacy' ? 'splat' : explicit;
    const source = String(name || record?.source_name || record?.file_name || record?.filename || record?.title || '').toLowerCase();
    const ext = source.match(/\.(ply|splat|nif|fumoc)(?:$|[?#])/);
    if (ext) return ext[1] === 'fumoc' ? 'nif' : ext[1];
    if (record?.r2_key || record?.meta) return 'nif';
    return 'unknown';
  }
  function hashSceneGeometry() {
    const state = window.S || window._fumocaState;
    const positions = state?.positions;
    if (!positions || !Number.isFinite(positions.length) || positions.length < 3) return null;
    const length = positions.length;
    let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    const sampleCount = Math.min(192, length);
    for (let i = 0; i < sampleCount; i++) {
      const index = Math.floor(i * (length - 1) / Math.max(1, sampleCount - 1));
      const value = Number(positions[index]) || 0;
      const scaled = Math.round(value * 10000);
      h1 ^= scaled; h1 = Math.imul(h1, 0x01000193);
      h2 ^= scaled + i; h2 = Math.imul(h2, 0x85ebca6b);
    }
    const count = Number(state.count || state.pointCount || state.aliveCount || length / 3) || length / 3;
    return `geo-${Math.trunc(count)}-${(h1 >>> 0).toString(16)}${(h2 >>> 0).toString(16)}`;
  }
  function resolveScene(record) {
    const rec = currentRecord(record);
    // Keep the first fingerprint for the lifetime of a locally loaded scene:
    // editing geometry must not silently orphan that scene's camera track.
    if (!rec?.id && S.initialized && S.sceneKey?.startsWith('local:')) {
      return { key:S.sceneKey, record:null, format:S.format, name:S.sceneName };
    }
    const opened = window._fumocaOpenedMeta || window._fumocaLoadedAsset || {};
    const selectedFile = Array.from(document.querySelectorAll('input[type="file"]'))
      .reverse().map(input => input.files?.[0]).find(Boolean) || null;
    const file = window._fumocaLoadedFile || window._fumocaOpenedFile || selectedFile;
    const fileName = file?.name || opened?.name || opened?.fileName || opened?.source_name ||
      rec?.source_name || rec?.file_name || rec?.filename || rec?.title || '';
    const format = sceneFormat(rec, fileName);
    if (rec?.id) {
      const kind = String(rec._assetKind || rec.assetKind || rec.asset_kind ||
        (rec.r2_key || rec.meta ? 'nif' : 'legacy')).toLowerCase();
      return {
        key:`asset:${kind}:${rec.id}`, record:rec, format:format === 'unknown' ? kind : format,
        name:String(rec.title || rec.name || fileName || 'FUMOCA scene'),
      };
    }
    const geometryKey = hashSceneGeometry();
    if (geometryKey) {
      return { key:`local:${geometryKey}`, record:null, format, name:String(fileName || opened.title || 'Imported scene') };
    }
    if (fileName && Number.isFinite(Number(file?.size))) {
      const stamp = Number(file.lastModified || 0);
      return {
        key:`local-file:${fileName.toLowerCase()}:${Number(file.size)}:${stamp}`,
        record:null, format, name:fileName,
      };
    }
    const supplied = String(window._fumocaSceneIdentity || '');
    if (supplied) return { key:`local:${supplied}`, record:null, format, name:String(fileName || 'Imported scene') };
    return null;
  }

  async function init(record, renderer, options = {}) {
    stopPlayback();
    const resolved = resolveScene(record);
    S.renderer = renderer || S.renderer || window._fumocaRenderer || window._fumocaViewer || null;
    S.record = resolved?.record || currentRecord(record);
    if (!resolved) {
      S.sceneKey = null; S.states = []; S.initialized = false;
      console.info('[4D] Waiting for a loaded scene identity before restoring camera keyframes.');
      return false;
    }
    if (!options.force && S.initialized && S.sceneKey === resolved.key) return S.states.length > 0;

    S.sceneKey = resolved.key;
    S.sceneName = resolved.name;
    S.format = resolved.format;
    let local = null;
    try { local = await loadCameraSession(S.sceneKey); }
    catch (error) { console.warn('[4D] Local camera-session restore unavailable:', error); }
    const cloudStates = readSavedStates(S.record);
    S.states = (local?.states?.length ? local.states : cloudStates)
      .slice().sort((a,b) => Number(a.time_offset||0)-Number(b.time_offset||0));
    S.initialized = true;
    if (S.record?.ambient_audio_url) _initSpatialAudio(S.record);
    renderCameraKeyframeGizmos(S.states);
    bindCameraKeyframePicking({
      canvas:document.querySelector('#viewport canvas'),
      camera:getCamera(),
      onSelect:(index, id) => {
        window.dispatchEvent(new CustomEvent('fumoca:4dCameraSelected', {
          detail:{ index, id, state:S.states[index] || null },
        }));
        flyToKeyframe(index);
      },
    });
    console.info(`[4D] Scene session ready (${S.format}); restored ${S.states.length} camera keyframe(s)`);
    window.dispatchEvent(new CustomEvent('fumoca:4dReady', {
      detail:{ sceneKey:S.sceneKey, format:S.format, assetId:S.record?.id || null, states:S.states.length },
    }));
    return true;
  }

  function applyCameraState(state) {
    const camera = getCamera();
    const controls = getControls();
    if (!camera || !state) return false;
    camera.position?.set?.(...state.position);
    camera.quaternion?.set?.(...state.quaternion);
    if (controls?.target?.set && state.target) controls.target.set(...state.target);
    if (Number.isFinite(state.fov) && Number.isFinite(camera.fov)) {
      camera.fov = state.fov; camera.updateProjectionMatrix?.();
    }
    if (Number.isFinite(state.zoom) && Number.isFinite(camera.zoom)) {
      camera.zoom = state.zoom; camera.updateProjectionMatrix?.();
    }
    controls?.update?.();
    if (!controls) camera.updateMatrixWorld?.();
    return true;
  }

  function stopPlayback() { S.active = false; S.frameToken++; S.flyToken++; }

  function flyToKeyframe(index, options = {}) {
    const state = S.states[Number(index)];
    const camera = getCamera();
    const controls = getControls();
    if (!state?.camera_state || !camera?.position || !camera?.quaternion) {
      window.dispatchEvent(new CustomEvent('fumoca:4dFlyToUnavailable', {
        detail:{ index:Number(index), message:'Camera or saved camera keyframe is unavailable.' },
      }));
      return false;
    }

    let startState;
    try { startState = captureCameraState(camera, controls); }
    catch (error) {
      window.dispatchEvent(new CustomEvent('fumoca:4dFlyToUnavailable', {
        detail:{ index:Number(index), message:error.message || String(error) },
      }));
      return false;
    }

    stopPlayback();
    const token = ++S.flyToken;
    const duration = Math.max(0, Number(options.duration ?? 850));
    const from = { camera_state:startState };
    const startedAt = performance.now();

    const finish = () => {
      if (token !== S.flyToken) return;
      applyCameraState(state.camera_state);
      window.dispatchEvent(new CustomEvent('fumoca:4dFlyToComplete', {
        detail:{ index:Number(index), id:state.id || null },
      }));
    };

    if (!duration) {
      finish();
      return true;
    }

    const tick = (now) => {
      if (token !== S.flyToken) return;
      const linear = Math.max(0, Math.min(1, (now - startedAt) / duration));
      const eased = linear * linear * (3 - 2 * linear);
      const blended = interpolateCameraState(from, state, eased);
      applyCameraState(blended);
      if (linear >= 1) finish();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  }

  function _blendLoop(ts, token) {
    if (!S.active || token !== S.frameToken) return;
    if (S.states.length < 2) {
      stopPlayback();
      window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackUnavailable', {
        detail:{ message:'Add at least two camera keyframes to play an animation.' }
      }));
      return;
    }
    const first = Number(S.states[0].time_offset || 0);
    const last = Number(S.states[S.states.length-1].time_offset || 0);
    const duration = last - first;
    if (!(duration > 0)) {
      stopPlayback();
      window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackUnavailable', {
        detail:{ message:'Keyframes need increasing timestamps before playback.' }
      }));
      return;
    }
    const elapsed = (ts-S.startTime)/1000;
    const time = first + (elapsed%duration);
    let left=S.states[0], right=S.states[S.states.length-1];
    for (let i=0;i<S.states.length-1;i++) {
      if (time>=Number(S.states[i].time_offset||0) && time<=Number(S.states[i+1].time_offset||0)) {
        left=S.states[i]; right=S.states[i+1]; break;
      }
    }
    const span=Number(right.time_offset||0)-Number(left.time_offset||0);
    const raw=span>0?(time-Number(left.time_offset||0))/span:0;
    const eased=0.5-0.5*Math.cos(Math.max(0,Math.min(1,raw))*Math.PI);
    applyCameraState(interpolateCameraState(left,right,eased));
    if (left.viewport_anchor && right.viewport_anchor) {
      const a=left.viewport_anchor,b=right.viewport_anchor;
      const x=Number(a.x??50)+(Number(b.x??50)-Number(a.x??50))*eased;
      const y=Number(a.y??42)+(Number(b.y??42)-Number(a.y??42))*eased;
      document.documentElement.style.setProperty('--focus-x',`${x.toFixed(2)}%`);
      document.documentElement.style.setProperty('--focus-y',`${y.toFixed(2)}%`);
    }
    if (S.panner) _updateSpatialAudio();
    requestAnimationFrame(next=>_blendLoop(next,token));
  }

  function toggle4D() {
    if (S.active) { stopPlayback(); return false; }
    if (S.states.length<2) {
      window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackUnavailable', {
        detail:{ message:'Add at least two camera keyframes before starting playback.' }
      }));
      return false;
    }
    S.flyToken++; // A new playback run supersedes any in-progress Fly To.
    S.active=true; S.startTime=performance.now();
    const token=++S.frameToken;
    requestAnimationFrame(ts=>_blendLoop(ts,token));
    return true;
  }

  async function persistCurrentStates(record, states) {
    const resolved = resolveScene(record);
    if (!resolved) throw new Error('No loaded PLY, SPLAT or NIF scene could be identified. Load a scene before capturing a camera keyframe.');
    S.sceneKey = resolved.key;
    S.sceneName = resolved.name;
    S.format = resolved.format;
    S.record = resolved.record;
    const session = {
      sceneKey:S.sceneKey, sceneName:S.sceneName, format:S.format,
      assetId:S.record?.id || null, states,
    };
    await saveCameraSession(session);
    // Cloud metadata is a secondary sync target. A cloud failure must not
    // discard the IndexedDB save or block local imported-file workflows.
    if (S.record?.id && window._fumocaSupabase) {
      try {
        await persistMotionStates(S.record, states, window._fumocaSupabase);
        window.dispatchEvent(new CustomEvent('fumoca:4dCloudSynced', {
          detail:{ sceneKey:S.sceneKey, assetId:S.record.id, count:states.length },
        }));
      } catch (error) {
        console.warn('[4D] Camera keyframes saved locally; cloud sync is pending:', error);
        window.dispatchEvent(new CustomEvent('fumoca:4dCloudSyncPending', {
          detail:{ sceneKey:S.sceneKey, assetId:S.record.id, message:error.message || String(error) },
        }));
      }
    }
  }

  async function captureKeyframe(label) {
    const record = currentRecord(S.record);
    const resolved = resolveScene(record);
    if (!resolved) {
      const error = new Error('No loaded scene identity is available. Load a PLY, SPLAT or NIF scene before adding a keyframe.');
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaveFailed',{detail:{message:error.message}}));
      throw error;
    }
    if (!S.initialized || S.sceneKey !== resolved.key) await init(record, S.renderer || window._fumocaRenderer || window._fumocaViewer);
    let cameraState;
    try { cameraState=captureCameraState(getCamera(),getControls()); }
    catch(error) {
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaveFailed',{detail:{message:error.message}}));
      throw error;
    }
    const nextTime=S.states.length?Math.max(...S.states.map(s=>Number(s.time_offset)||0))+2:0;
    const anchor={
      x:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--focus-x'))||50,
      y:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--focus-y'))||42,
      wx:cameraState.target[0], wy:cameraState.target[1], wz:cameraState.target[2],
    };
    const state={
      id:globalThis.crypto?.randomUUID?.()||`kf-${Date.now()}-${S.states.length+1}`,
      step_label:String(label||`Camera ${S.states.length+1}`).trim().slice(0,100),
      time_offset:nextTime, viewport_anchor:anchor, camera_state:cameraState,
      pose_data:null, created_at:new Date().toISOString(),
    };
    const nextStates=[...S.states,state];
    try {
      await persistCurrentStates(record,nextStates);
      S.states=nextStates; S.initialized=true;
      renderCameraKeyframeGizmos(S.states);
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaved',{
        detail:{sceneKey:S.sceneKey,format:S.format,assetId:S.record?.id||null,state,count:nextStates.length,local:true},
      }));
      console.info(`[4D] Saved ${S.format} camera keyframe "${state.step_label}" at ${nextTime}s`);
      return state;
    } catch(error) {
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeSaveFailed',{
        detail:{sceneKey:S.sceneKey,message:error.message||String(error)},
      }));
      throw error;
    }
  }

  async function autoGenerateFromVideo(record) {
    const asset = currentRecord(record) || S.record;
    const tracker = window.FumocaMotionTracking || window._fumocaMotionTracking;
    if (!tracker?.autoGenerateAndSaveSteps) {
      console.warn('[4D] FumocaMotionTracking is not available.');
      return null;
    }
    const result = await tracker.autoGenerateAndSaveSteps(asset);
    if (Array.isArray(result?.steps)) {
      const resolved = resolveScene(asset);
      if (!resolved) throw new Error('Cannot identify the active scene for generated camera steps.');
      if (!S.initialized || S.sceneKey !== resolved.key) await init(asset, S.renderer);
      const states = result.steps.slice().sort((a,b) => Number(a.time_offset||0)-Number(b.time_offset||0));
      await persistCurrentStates(asset,states);
      S.states = states;
    }
    return result;
  }

  async function importSidecar(input) {
    const resolved = resolveScene(currentRecord(S.record));
    if (!resolved) throw new Error('Load the destination PLY, SPLAT or NIF scene before importing a camera sidecar.');
    const sidecar = parseCameraSessionSidecar(input);
    await init(resolved.record,S.renderer || window._fumocaRenderer || window._fumocaViewer);
    await persistCurrentStates(resolved.record,sidecar.states);
    S.states = sidecar.states.slice().sort((a,b)=>Number(a.time_offset||0)-Number(b.time_offset||0));
    window.dispatchEvent(new CustomEvent('fumoca:4dSidecarImported',{
      detail:{sceneKey:S.sceneKey,format:S.format,count:S.states.length},
    }));
    return S.states.length;
  }

  function _initSpatialAudio(record) {
    try {
      if (S.audioCtx) return;
      S.audioCtx=new (window.AudioContext||window.webkitAudioContext)();
      S.audioEl=new Audio(record.ambient_audio_url);
      S.audioEl.loop=record.ambient_audio_loop!==false;
      S.audioEl.volume=record.ambient_audio_volume||0.35;
      const source=S.audioCtx.createMediaElementSource(S.audioEl);
      S.panner=S.audioCtx.createPanner();
      S.panner.panningModel='HRTF'; S.panner.distanceModel='inverse';
      S.panner.refDistance=1; S.panner.maxDistance=50;
      source.connect(S.panner).connect(S.audioCtx.destination);
      S.audioEl.play().catch(()=>{});
    } catch(error) { console.warn('[4D] Spatial audio init failed:',error); }
  }
  function _updateSpatialAudio() {
    const camera=getCamera();
    if (!camera||!S.panner) return;
    try {
      S.panner.positionX.value=camera.position.x;
      S.panner.positionY.value=camera.position.y;
      S.panner.positionZ.value=camera.position.z;
    } catch(_) {}
  }

  return {
    init,captureKeyframe,autoGenerateFromVideo,toggle4D,flyToKeyframe,
    getStates:()=>S.states.slice(),
    refreshCameraGizmos:()=>renderCameraKeyframeGizmos(S.states),
    setCameraGizmosVisible:setCameraKeyframeGizmosVisible,
    getSceneKey:()=>S.sceneKey,
    getSceneFormat:()=>S.format,
    exportSidecar:()=>exportCameraSession(S.sceneKey),
    importSidecar,
    setSceneIdentity:(identity)=>{ window._fumocaSceneIdentity=String(identity||''); S.initialized=false; },
    handleSceneLoaded: async (event = {}) => {
      if (event.detail?.file) window._fumocaLoadedFile = event.detail.file;
      if (event.detail?.format) window._fumocaLoadedFormat = event.detail.format;
      if (event.detail?.sceneId) window._fumocaSceneIdentity = event.detail.sceneId;
      S.initialized = false;
      S.sceneKey = null;
      return init(event.detail?.record || currentRecord(null),
        window._fumocaRenderer || window._fumocaViewer, { force:true });
    },
    isActive:()=>S.active,
    dispose:()=>{stopPlayback();S.audioEl?.pause();S.audioCtx?.close();S.audioEl=null;S.audioCtx=null;S.panner=null;},
  };
})();
window.Fumoca4D=Fumoca4D;

// Restore sessions through the public module API. Keep private state and helpers
// inside the IIFE; referencing them from this module scope caused ReferenceErrors.
for (const eventName of ['fumoca:fileLoaded','fumoca:sceneLoaded','fumoca:assetLoaded','fumoca:recordLoaded','fumoca:viewerReady']) {
  window.addEventListener(eventName, event => {
    Fumoca4D.handleSceneLoaded(event).catch(error =>
      console.warn('[4D] Could not restore camera session after scene load:', error));
  });
}
export default Fumoca4D;
