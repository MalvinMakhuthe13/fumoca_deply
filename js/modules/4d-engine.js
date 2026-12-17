/**
 * FUMOCA 4D camera animation engine.
 * Camera tracks belong to a scene session, not to a particular asset table.
 * NIF/legacy cloud metadata remains an optional sync target; IndexedDB is the
 * durable offline source for imported PLY, SPLAT and NIF scenes.
 */
import * as THREE from 'three';
import { captureCameraState, interpolateCameraState } from './camera-keyframe-utils.js';
import {
  renderCameraKeyframeGizmos, setCameraKeyframeGizmosVisible,
  areCameraKeyframeGizmosVisible, bindCameraKeyframePicking,
} from './camera-keyframe-gizmos.js?v=20261203-director03';
import { persistMotionStates } from './motion-state-persistence.js';
import { safeMediaUrl, normalizeCameraKeyframe } from './camera-keyframe-compat.js';
export { safeMediaUrl, normalizeCameraKeyframe };
import {
  loadCameraSession, saveCameraSession, exportCameraSession,
  parseCameraSessionSidecar,
} from './camera-session-store.js';

const Fumoca4D = (() => {
  const S = {
    active:false, states:[], selectedIndex:-1, startTime:0, frameToken:0, flyToken:0,
    cloudSyncPromise:null, cloudSyncPending:false,
    playbackDamping:null, flyDamping:null, audioCtx:null, panner:null, audioEl:null,
    renderer:null, record:null, sceneKey:null, sceneName:'', format:'unknown', initialized:false,
  };

  function getCamera() {
    return window._fumocaStudioCamera || window._fumocaCamera ||
      window._fumocaViewerCamera || S.renderer?.camera || S.renderer?._camera ||
      window._fumocaViewer?.camera || window._fumocaViewer?._camera || null;
  }
  function getControls() {
    return window._fumocaStudioControls || window._fumocaControls ||
      window._fumocaViewerControls || S.renderer?.controls || S.renderer?._controls ||
      window._fumocaViewer?.controls || null;
  }
  function getStudioCanvas() {
    return window._fumocaStudioRenderer?.domElement ||
      document.getElementById('fumocaWebGLCanvas') ||
      S.renderer?.domElement || window._fumocaRenderer?.domElement ||
      document.querySelector('#viewport canvas.webgl') ||
      document.querySelector('#viewport canvas:last-of-type') ||
      document.querySelector('#viewport canvas');
  }
  function renderGizmos() {
    renderCameraKeyframeGizmos(S.states, { selectedIndex:S.selectedIndex });
  }
  // The Studio master timeline (bottom timeline, published anim_timeline)
  // replays the same camera views through viewport_anchor.pose.
  function syncMasterCameraTrack() {
    try {
      const master = window.FumocaMaster;
      if (!master?.setCameraTrack) return;
      const track = S.states.filter(state => state?.viewport_anchor?.pose?.position);
      master.setCameraTrack(track);
      if (track.length && master.setDuration) {
        const last = Number(track[track.length - 1].time_offset) || 0;
        const current = Number(master.getDuration?.() ?? master.serialize?.()?.duration) || 0;
        if (last > current) master.setDuration(Math.max(0.1, last));
      }
    } catch (error) { console.warn('[4D] Master timeline camera sync skipped:', error); }
  }
  // Camera paths live in meta.camera_states. meta.motion_states belongs to
  // the Motion States ("moments") feature; older Director builds wrote camera
  // views there, so camera-shaped entries are still read from it.
  const CAMERA_STATES_FIELD = 'camera_states';
  function readSavedStates(record) {
    const metadata = record?.meta ?? record?.metadata ?? {};
    const own = Array.isArray(metadata[CAMERA_STATES_FIELD]) ? metadata[CAMERA_STATES_FIELD] : null;
    const legacy = Array.isArray(metadata.motion_states)
      ? metadata.motion_states.filter(state => Array.isArray(state?.camera_state?.position))
      : [];
    return (own || legacy).slice().sort((a,b) => Number(a.time_offset||0)-Number(b.time_offset||0));
  }
  function ensureKeyframeIds(states = []) {
    return states.map(normalizeCameraKeyframe).map((state,index)=>({
      ...state,
      id:state?.id || globalThis.crypto?.randomUUID?.() || `kf-${Date.now()}-${index+1}`,
      step_label:String(state?.step_label || `Camera view ${index+1}`),
      time_offset:Number.isFinite(Number(state?.time_offset)) ? Number(state.time_offset) : index*2,
    }));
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
    // Prefer a stable geometry fingerprint for local scenes so camera
    // sessions survive file metadata and scene-identity changes.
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

  // Studio's Device Preview: the visitor page inside the frame plays the
  // camera views as they are in Studio right now. Read-only: nothing it does
  // is saved to this browser's camera sessions or to the cloud.
  function studioPreviewStates() {
    try {
      if (typeof location === 'undefined' || window.parent === window) return null;
      if (new URLSearchParams(location.search).get('studioPreview') !== '1') return null;
      const states = window.parent.__FUMOCA_STUDIO_PREVIEW_CAMERA__;
      return Array.isArray(states) ? states : null;
    } catch (_) { return null; }
  }

  async function init(record, renderer, options = {}) {
    stopPlayback();
    const previewStates = studioPreviewStates();
    if (previewStates) {
      S.renderer = renderer || window._fumocaRenderer || window._fumocaViewer || S.renderer || null;
      S.readOnly = true;
      S.record = null;
      S.sceneKey = 'preview:studio';
      S.sceneName = 'Studio preview';
      S.format = 'ply';
      S.states = ensureKeyframeIds(previewStates.map(state => JSON.parse(JSON.stringify(state))))
        .sort((a,b) => Number(a.time_offset||0)-Number(b.time_offset||0));
      S.cloudSyncPending = false;
      S.initialized = true;
      S.selectedIndex = S.states.length ? 0 : -1;
      window.dispatchEvent(new CustomEvent('fumoca:4dReady', {
        detail:{ sceneKey:S.sceneKey, format:S.format, assetId:null, states:S.states.length, preview:true },
      }));
      return S.states.length > 0;
    }
    const resolved = resolveScene(record);
    S.renderer = renderer || window._fumocaStudioRenderer || window._fumocaRenderer || S.renderer || window._fumocaViewer || null;
    S.record = resolved?.record || currentRecord(record);
    if (!resolved) {
      S.sceneKey = null;
      S.states = [];
      S.selectedIndex = -1;
      S.initialized = false;
      // Never leave camera markers from the previous scene floating over a
      // scene whose camera session could not be identified/restored.
      renderGizmos();
      const message='Scene identity is not ready yet. Camera views are not attached to this scene.';
      console.warn('[4D] '+message);
      window.dispatchEvent(new CustomEvent('fumoca:4dSceneUnavailable',{detail:{message}}));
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
    // An existing local session is authoritative even when its state list is
    // empty: deleting the last camera must not resurrect stale cloud keyframes.
    const restoredStates = local && Array.isArray(local.states) ? local.states : cloudStates;
    S.states = ensureKeyframeIds(restoredStates)
      .slice().sort((a,b) => Number(a.time_offset||0)-Number(b.time_offset||0));
    S.cloudSyncPending = Boolean(local?.cloudSyncPending);
    S.initialized = true;
    syncMasterCameraTrack();
    if (S.record?.ambient_audio_url) _initSpatialAudio(S.record);
    S.selectedIndex = S.states.length ? Math.max(0, Math.min(S.selectedIndex, S.states.length - 1)) : -1;
    renderGizmos();
    bindCameraKeyframePicking({
      canvas:getStudioCanvas(),
      getCamera,
      onSelect:(index, id) => {
        selectKeyframe(index, { fly:true, source:'viewport' });
      },
    });
    console.info(`[4D] Scene session ready (${S.format}); restored ${S.states.length} camera keyframe(s)`);
    window.dispatchEvent(new CustomEvent('fumoca:4dReady', {
      detail:{ sceneKey:S.sceneKey, format:S.format, assetId:S.record?.id || null, states:S.states.length },
    }));
    // Retry any cloud write that was interrupted by an offline session or a
    // transient Supabase failure. The local IndexedDB copy remains authoritative
    // until the remote write is confirmed.
    if (S.cloudSyncPending && S.record?.id && window._fumocaSupabase) {
      syncPendingCloudSession().catch(error => console.warn('[4D] Deferred cloud sync remains pending:', error));
    }
    return true;
  }

  function applyCameraState(state) {
    const camera = getCamera();
    const controls = getControls();
    if (!camera || !state?.position || state.position.length !== 3) return false;

    camera.position.set(...state.position);
    if (controls?.target?.set && state.target?.length === 3) {
      controls.target.set(...state.target);
      const damping = controls.enableDamping;
      controls.enableDamping = false;
      controls.update();
      controls.enableDamping = damping;
    } else if (state.quaternion?.length === 4) {
      camera.quaternion.set(...state.quaternion);
      camera.updateMatrixWorld?.();
    }
    if (Number.isFinite(state.fov) && Number.isFinite(camera.fov)) camera.fov = state.fov;
    if (Number.isFinite(state.zoom) && Number.isFinite(camera.zoom)) camera.zoom = state.zoom;
    camera.updateProjectionMatrix?.();
    camera.updateMatrixWorld?.();
    return true;
  }

  function restorePlaybackControls() {
    const controls = getControls();
    if (controls && S.playbackDamping !== null) controls.enableDamping = S.playbackDamping;
    else if (controls && S.flyDamping !== null) controls.enableDamping = S.flyDamping;
    S.playbackDamping = null;
    S.flyDamping = null;
  }

  function stopPlayback() {
    const wasActive = S.active;
    S.active = false;
    S.frameToken++;
    S.flyToken++;
    restorePlaybackControls();
    if (wasActive) window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackStopped'));
  }

  function selectKeyframe(index, options = {}) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= S.states.length) return false;
    S.selectedIndex = i;
    renderGizmos();
    window.dispatchEvent(new CustomEvent('fumoca:4dCameraSelected', {
      detail:{ index:i, id:S.states[i]?.id || null, state:S.states[i] || null, source:options.source || 'director' },
    }));
    if (options.fly) return flyToKeyframe(i, options);
    return true;
  }

  function flyToKeyframe(index, options = {}) {
    const keyframeIndex = Number(index);
    const state = S.states[keyframeIndex];
    const camera = getCamera();
    const controls = getControls();
    const destination = state?.camera_state;
    if (!destination || !camera?.position || !camera?.quaternion ||
        !Array.isArray(destination.position) || destination.position.length !== 3) {
      window.dispatchEvent(new CustomEvent('fumoca:4dFlyToUnavailable', {
        detail:{ index:keyframeIndex, message:'The active Studio camera or saved camera view is unavailable.' },
      }));
      return false;
    }

    stopPlayback();
    const token = ++S.flyToken;
    const fromPosition = camera.position.clone();
    const toPosition = camera.position.clone().fromArray(destination.position);
    const fromTarget = controls?.target?.clone?.() || camera.position.clone().set(0,0,0);
    const fromQuaternion = camera.quaternion.clone();
    const toQuaternion = camera.quaternion.clone().fromArray(destination.quaternion || [0,0,0,1]);
    const toTarget = Array.isArray(destination.target) && destination.target.length===3
      ? camera.position.clone().fromArray(destination.target)
      : toPosition.clone().add(new THREE.Vector3(0,0,-1).applyQuaternion(toQuaternion)
          .multiplyScalar(Math.max(0.1,fromPosition.distanceTo(fromTarget))));
    const fromFov = Number.isFinite(camera.fov) ? camera.fov : 60;
    const toFov = Number.isFinite(destination.fov) ? destination.fov : fromFov;
    const fromZoom = Number.isFinite(camera.zoom) ? camera.zoom : 1;
    const toZoom = Number.isFinite(destination.zoom) ? destination.zoom : fromZoom;
    const duration = Math.max(0, Number(options.duration ?? ((Number(state.transition_duration)||1.05)*1000)));
    const startedAt = performance.now();
    S.flyDamping = controls ? controls.enableDamping : null;
    if (controls) controls.enableDamping = false;
    const apply = amount => {
      camera.position.lerpVectors(fromPosition, toPosition, amount);
      if (controls?.target) {
        controls.target.lerpVectors(fromTarget, toTarget, amount);
        controls.update();
      } else {
        camera.quaternion.slerpQuaternions(fromQuaternion, toQuaternion, amount);
        camera.updateMatrixWorld?.();
      }
      if (Number.isFinite(camera.fov)) camera.fov = fromFov + (toFov - fromFov) * amount;
      if (Number.isFinite(camera.zoom)) camera.zoom = fromZoom + (toZoom - fromZoom) * amount;
      camera.updateProjectionMatrix?.();
    };
    const finish = () => {
      if (token !== S.flyToken) return;
      apply(1);
      restorePlaybackControls();
      S.selectedIndex = keyframeIndex;
      renderGizmos();
      window.dispatchEvent(new CustomEvent('fumoca:4dFlyToComplete', {
        detail:{ index:keyframeIndex, id:state.id || null },
      }));
    };
    if (!duration) { finish(); return true; }
    const tick = now => {
      if (token !== S.flyToken) return;
      const t = Math.max(0, Math.min(1, (now - startedAt) / duration));
      const eased = t < 0.5 ? 4*t*t*t : 1 - Math.pow(-2*t + 2, 3) / 2;
      apply(eased);
      if (t >= 1) finish();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  }

  function catmullRom(values, segment, t, key) {
    const at = index => values[Math.max(0, Math.min(values.length - 1, index))]?.camera_state?.[key] || [0,0,0];
    const p0=at(segment-1), p1=at(segment), p2=at(segment+1), p3=at(segment+2);
    return p1.map((v,i) => 0.5 * (
      2*v + (-p0[i]+p2[i])*t +
      (2*p0[i]-5*v+4*p2[i]-p3[i])*t*t +
      (-p0[i]+3*v-3*p2[i]+p3[i])*t*t*t
    ));
  }

  /** The camera at a time on the keyframe timeline (same easing and curve as playback), not applied. */
  function cameraAt(time) {
    const states = S.states.filter(s => s?.camera_state?.position?.length === 3).sort((a, b) => (Number(a.time_offset) || 0) - (Number(b.time_offset) || 0));
    if (states.length < 2) return null;
    let segment = states.length - 2;
    for (let i = 0; i < states.length - 1; i++) if (time <= Number(states[i + 1].time_offset || 0)) { segment = i; break; }
    const a = states[segment], b = states[segment + 1];
    const ta = Number(a.time_offset) || 0, tb = Math.max(ta + 0.01, Number(b.time_offset) || ta + 2);
    const raw = Math.max(0, Math.min(1, (time - ta) / (tb - ta)));
    const easing = a.easing || b.easing || 'ease-in-out';
    const t = easing === 'linear' ? raw : easing === 'ease-in' ? raw * raw * raw : easing === 'ease-out' ? 1 - Math.pow(1 - raw, 3) : (raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2);
    const mixed = interpolateCameraState(a, b, t);
    mixed.position = catmullRom(states, segment, t, 'position');
    if (a.camera_state.target && b.camera_state.target) mixed.target = catmullRom(states, segment, t, 'target');
    return mixed;
  }
  function timelineSpan() {
    const st = S.states.filter(s => s?.camera_state?.position?.length === 3).map(s => Number(s.time_offset) || 0).sort((x, y) => x - y);
    return st.length >= 2 ? { start: st[0], end: Math.max(st[0] + 0.01, st[st.length - 1]) } : null;
  }

  function toggle4D(options = {}) {
    if (S.active) { stopPlayback(); return false; }
    const states = S.states.filter(s => s?.camera_state?.position?.length === 3)
      .slice().sort((a,b) => Number(a.time_offset||0)-Number(b.time_offset||0));
    if (states.length < 2) {
      window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackUnavailable', {
        detail:{ message:'Add at least two camera views before playing the camera path.' },
      }));
      return false;
    }
    const camera = getCamera();
    if (!camera) return false;
    stopPlayback();
    // One camera owner at a time: pause the Studio master timeline before the
    // Director path takes the camera (main's playback-ownership rule).
    try { if (window.FumocaStudioInit?.isPlaying?.()) window.FumocaStudioInit.pause(); } catch (_) {}
    const token = ++S.frameToken;
    S.active = true;
    S.startTime = performance.now();
    S.playbackLoop = options.loop === true;
    const controls = getControls();
    S.playbackDamping = controls ? controls.enableDamping : null;
    if (controls) controls.enableDamping = false;
    const firstTime = Number(states[0].time_offset) || 0;
    const lastTime = Math.max(firstTime + 0.01, Number(states[states.length-1].time_offset) || firstTime + 2);
    window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackStarted', {
      detail:{ count:states.length, duration:lastTime-firstTime },
    }));

    const tick = now => {
      if (!S.active || token !== S.frameToken) return;
      // If the master timeline starts playing, it owns the camera: yield.
      if (window.FumocaStudioInit?.isPlaying?.()) { stopPlayback(); return; }
      let time = firstTime + (now - S.startTime) / 1000;
      if (time > lastTime) {
        if (S.playbackLoop) {
          S.startTime = now;
          time = firstTime;
        } else {
          applyCameraState(states[states.length-1].camera_state);
          S.active = false;
          S.frameToken++;
          restorePlaybackControls();
          window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackComplete'));
          window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackStopped'));
          return;
        }
      }
      let segment = states.length - 2;
      for (let i=0;i<states.length-1;i++) {
        if (time <= Number(states[i+1].time_offset || 0)) { segment=i; break; }
      }
      const a=states[segment], b=states[segment+1];
      const ta=Number(a.time_offset)||0, tb=Math.max(ta+0.01,Number(b.time_offset)||ta+2);
      const raw=Math.max(0,Math.min(1,(time-ta)/(tb-ta)));
      const easing=a.easing || b.easing || 'ease-in-out';
      const t=easing==='linear'?raw:
        easing==='ease-in'?raw*raw*raw:
        easing==='ease-out'?1-Math.pow(1-raw,3):
        (raw<0.5?4*raw*raw*raw:1-Math.pow(-2*raw+2,3)/2);
      const mixed=interpolateCameraState(a,b,t);
      mixed.position=catmullRom(states,segment,t,'position');
      if (a.camera_state.target && b.camera_state.target) mixed.target=catmullRom(states,segment,t,'target');
      applyCameraState(mixed);
      window.dispatchEvent(new CustomEvent('fumoca:4dPlaybackTick', {
        detail:{ time, progress:(time-firstTime)/(lastTime-firstTime), segment, keyframeCount:states.length },
      }));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  }

  async function updateKeyframe(index, patch = {}) {
    const i=Number(index);
    if (!Number.isInteger(i) || i<0 || i>=S.states.length) return false;
    const selectedId=S.states[i]?.id;
    const next=S.states.map((state,n)=>{
      if(n!==i) return state;
      const updated={...state,...patch};
      if(patch.camera_state) {
        updated.camera_state={...state.camera_state,...patch.camera_state};
        const position=updated.camera_state.position;
        const target=updated.camera_state.target;
        if(position?.length===3 && target?.length===3) {
          const poseCamera=new THREE.PerspectiveCamera();
          poseCamera.position.fromArray(position);
          poseCamera.up.set(0,1,0);
          poseCamera.lookAt(new THREE.Vector3().fromArray(target));
          updated.camera_state.quaternion=poseCamera.quaternion.toArray();
        }
      }
      return updated;
    });
    next.sort((a,b)=>Number(a.time_offset||0)-Number(b.time_offset||0));
    await persistCurrentStates(S.record,next);
    S.states=next;
    S.selectedIndex=next.findIndex(s=>s.id===selectedId);
    renderGizmos();
    window.dispatchEvent(new CustomEvent('fumoca:4dKeyframesChanged',{detail:{count:next.length}}));
    return true;
  }

  async function captureKeyframeThumbnail(index) {
    const state=S.states[Number(index)], camera=getCamera(), controls=getControls();
    const renderer=window._fumocaStudioRenderer;
    const scene=window._fumocaScene;
    if(!state?.camera_state || !camera || !renderer?.render || !scene) return null;
    let before;
    const guidesWereVisible=areCameraKeyframeGizmosVisible();
    try {
      before=captureCameraState(camera,controls);
      if(guidesWereVisible) setCameraKeyframeGizmosVisible(false);
      applyCameraState(state.camera_state);
      renderer.render(scene,camera);
      return renderer.domElement?.toDataURL?.('image/jpeg',0.62) || null;
    } catch(error) {
      console.warn('[4D] Camera thumbnail capture skipped:',error);
      return null;
    } finally {
      if(before) applyCameraState(before);
      if(guidesWereVisible) setCameraKeyframeGizmosVisible(true);
      renderer.render(scene,camera);
    }
  }

  async function updateSelectedViewFromCurrent(index) {
    const i=Number(index);
    if(!Number.isInteger(i)||i<0||i>=S.states.length) return false;
    const camera=getCamera(), controls=getControls();
    const cameraState=captureCameraState(camera,controls);
    return updateKeyframe(i,{camera_state:cameraState});
  }

  async function renameKeyframe(index, label) {
    const clean=String(label||'').trim().slice(0,100);
    if (!clean) throw new Error('Camera view name cannot be empty.');
    return updateKeyframe(index,{step_label:clean});
  }

  async function duplicateKeyframe(index) {
    const i=Number(index), source=S.states[i];
    if (!source) return false;
    const next=JSON.parse(JSON.stringify(S.states));
    const copy=JSON.parse(JSON.stringify(source));
    copy.id=globalThis.crypto?.randomUUID?.()||'kf-'+Date.now();
    copy.step_label=(source.step_label||'Camera view')+' copy';
    copy.time_offset=(Number(source.time_offset)||0)+0.5;
    next.splice(i+1,0,copy);
    next.forEach((state,n)=>{ if(n>i+1 && Number(state.time_offset)<=copy.time_offset) state.time_offset=copy.time_offset+0.5; });
    await persistCurrentStates(S.record,next);
    S.states=next;
    S.selectedIndex=i+1;
    renderGizmos();
    window.dispatchEvent(new CustomEvent('fumoca:4dKeyframesChanged',{detail:{count:next.length}}));
    return true;
  }

  async function removeKeyframe(index) {
    const keyframeIndex = Number(index);
    if (!Number.isInteger(keyframeIndex) || keyframeIndex < 0 || keyframeIndex >= S.states.length) return false;
    stopPlayback();
    const removed = S.states[keyframeIndex];
    const nextStates = S.states.filter((_, i) => i !== keyframeIndex);
    await persistCurrentStates(S.record, nextStates);
    S.states = nextStates;
    S.selectedIndex = nextStates.length ? Math.min(keyframeIndex, nextStates.length - 1) : -1;
    renderGizmos();
    window.dispatchEvent(new CustomEvent('fumoca:4dKeyframeRemoved', {
      detail:{ index:keyframeIndex, id:removed?.id || null, count:nextStates.length },
    }));
    return true;
  }

  async function markCloudSyncPending(pending, error = null) {
    if (S.readOnly) return;
    S.cloudSyncPending = Boolean(pending);
    if (S.sceneKey) {
      await saveCameraSession({
        sceneKey:S.sceneKey, sceneName:S.sceneName, format:S.format,
        assetId:S.record?.id || null, states:S.states,
        cloudSyncPending:S.cloudSyncPending,
        cloudSyncError:error ? String(error.message || error) : null,
      });
    }
  }

  async function syncPendingCloudSession() {
    if (S.readOnly) return false;
    if (!S.cloudSyncPending || !S.record?.id || !window._fumocaSupabase) return false;
    if (S.cloudSyncPromise) return S.cloudSyncPromise;
    const sceneKey=S.sceneKey;
    const assetId=S.record.id;
    const states=S.states.map(state=>({...state}));
    S.cloudSyncPromise=(async()=>{
      try {
        await persistMotionStates(S.record,states,window._fumocaSupabase,{ key:CAMERA_STATES_FIELD });
        if (S.sceneKey!==sceneKey || S.record?.id!==assetId) return false;
        await markCloudSyncPending(false);
        window.dispatchEvent(new CustomEvent('fumoca:4dCloudSynced',{
          detail:{sceneKey,assetId,count:states.length,retried:true},
        }));
        return true;
      } catch(error) {
        console.warn('[4D] Camera keyframes remain saved locally; cloud sync retry is pending:',error);
        window.dispatchEvent(new CustomEvent('fumoca:4dCloudSyncPending',{
          detail:{sceneKey,assetId,message:error.message||String(error),retryable:true},
        }));
        return false;
      } finally {
        S.cloudSyncPromise=null;
      }
    })();
    return S.cloudSyncPromise;
  }

  async function persistCurrentStates(record, states) {
    if (S.readOnly) throw new Error('Camera views cannot be changed inside the device preview.');
    const resolved = resolveScene(record);
    if (!resolved) throw new Error('No loaded PLY, SPLAT or NIF scene could be identified. Load a scene before capturing a camera keyframe.');
    S.sceneKey = resolved.key;
    S.sceneName = resolved.name;
    S.format = resolved.format;
    S.record = resolved.record;
    // Write the local durable copy first. Never report a save as successful
    // until IndexedDB confirms its transaction.
    // Normalise the caller's array in place too: callers assign it back to
    // S.states after this resolves, and every copy must carry the master
    // timeline's viewport_anchor.pose.
    states.forEach((state, index) => { states[index] = normalizeCameraKeyframe({ ...state }); });
    S.states = states.map(state=>({...state}));
    S.cloudSyncPending = Boolean(S.record?.id);
    syncMasterCameraTrack();
    await saveCameraSession({
      sceneKey:S.sceneKey, sceneName:S.sceneName, format:S.format,
      assetId:S.record?.id || null, states:S.states,
      cloudSyncPending:S.cloudSyncPending, cloudSyncError:null,
    });
    // Local/imported scenes have no remote row. For account-backed assets,
    // retry cloud synchronization on load/online/focus until confirmed.
    if (S.record?.id && window._fumocaSupabase) {
      await syncPendingCloudSession();
    } else if (S.record?.id) {
      window.dispatchEvent(new CustomEvent('fumoca:4dCloudSyncPending',{
        detail:{sceneKey:S.sceneKey,assetId:S.record.id,message:'Supabase is not ready yet.',retryable:true},
      }));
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
      S.states=nextStates; S.initialized=true; S.selectedIndex=nextStates.length-1;
      renderGizmos();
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
      const states = ensureKeyframeIds(result.steps).sort((a,b) => Number(a.time_offset||0)-Number(b.time_offset||0));
      await persistCurrentStates(asset,states);
      S.states = states;
      S.selectedIndex = states.length ? 0 : -1;
      renderGizmos();
      window.dispatchEvent(new CustomEvent('fumoca:4dKeyframesChanged',{detail:{count:states.length,source:'video-analysis'}}));
    }
    return result;
  }

  async function importSidecar(input) {
    const resolved = resolveScene(currentRecord(S.record));
    if (!resolved) throw new Error('Load the destination PLY, SPLAT or NIF scene before importing a camera sidecar.');
    const sidecar = parseCameraSessionSidecar(input);
    await init(resolved.record,S.renderer || window._fumocaRenderer || window._fumocaViewer);
    const importedStates = ensureKeyframeIds(sidecar.states).sort((a,b)=>Number(a.time_offset||0)-Number(b.time_offset||0));
    await persistCurrentStates(resolved.record,importedStates);
    S.states = importedStates;
    S.selectedIndex = S.states.length ? 0 : -1;
    renderGizmos();
    window.dispatchEvent(new CustomEvent('fumoca:4dSidecarImported',{
      detail:{sceneKey:S.sceneKey,format:S.format,count:S.states.length},
    }));
    return S.states.length;
  }

  function _initSpatialAudio(record) {
    try {
      if (S.audioCtx) return;
      const audioUrl = safeMediaUrl(record?.ambient_audio_url);
      if (!audioUrl) return;
      S.audioCtx=new (window.AudioContext||window.webkitAudioContext)();
      S.audioEl=new Audio(audioUrl);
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
    init,captureKeyframe,autoGenerateFromVideo,toggle4D,flyToKeyframe,removeKeyframe,
    getStates:()=>S.states.slice(),
    cameraAt,
    timelineSpan,
    getSelectedIndex:()=>S.selectedIndex,
    selectKeyframe,
    renameKeyframe,
    duplicateKeyframe,
    updateKeyframe,
    updateSelectedViewFromCurrent,
    captureKeyframeThumbnail,
    refreshCameraGizmos:renderGizmos,
    setCameraGizmosVisible:setCameraKeyframeGizmosVisible,
    areCameraGizmosVisible:areCameraKeyframeGizmosVisible,
    getSceneKey:()=>S.sceneKey,
    retryCloudSync:()=>syncPendingCloudSession(),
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
        window._fumocaStudioRenderer || window._fumocaRenderer || window._fumocaViewer, { force:true });
    },
    isActive:()=>S.active,
    dispose:()=>{stopPlayback();S.audioEl?.pause();S.audioCtx?.close();S.audioEl=null;S.audioCtx=null;S.panner=null;},
  };
})();
if (typeof window !== 'undefined') window.Fumoca4D=Fumoca4D;

// Retry durable cloud-sync outbox entries when connectivity or app focus returns.
// These listeners do not mutate camera state; they only retry the last locally
// committed snapshot for the currently loaded scene.
if (typeof window !== 'undefined') window.addEventListener('online', () => {
  if (window.Fumoca4D?.getSceneKey?.()) {
    const retry=window.Fumoca4D?.retryCloudSync;
    retry?.().catch(error=>console.warn('[4D] Online cloud-sync retry failed:',error));
  }
});
if (typeof window !== 'undefined') window.addEventListener('focus', () => {
  if (document.visibilityState === 'visible') {
    window.Fumoca4D?.retryCloudSync?.().catch(error=>console.warn('[4D] Focus cloud-sync retry failed:',error));
  }
});

// Restore sessions through the public module API. Keep private state and helpers
// inside the IIFE; referencing them from this module scope caused ReferenceErrors.
if (typeof window !== 'undefined') for (const eventName of ['fumoca:fileLoaded','fumoca:sceneLoaded','fumoca:assetLoaded','fumoca:recordLoaded','fumoca:viewerReady']) {
  window.addEventListener(eventName, event => {
    window.Fumoca4D?.handleSceneLoaded?.(event)?.catch?.(error =>
      console.warn('[4D] Could not restore camera session after scene load:', error));
  });
}
export default Fumoca4D;
