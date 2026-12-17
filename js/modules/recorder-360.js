/**
 * 🎥 360° video: film the scene in every direction at once, along your camera
 * keyframes (or a slow orbit), with your song — a video people can look around
 * in on YouTube, Facebook and VR headsets.
 *
 * Each frame: six square views from where the camera is (a cube) → one
 * equirectangular picture → VP9 (WebCodecs) with the time it belongs at, so it
 * plays at the right speed however slow the computer renders. Saved as WebM
 * with 360° metadata (webm-360.js).
 */
import * as THREE from 'three';
import { writeWebm } from './webm-360.js';

const EQUI_FRAG = `
precision highp float;
uniform samplerCube cube; varying vec2 vUv;
void main() {
  // the picture's rows run top (up) to bottom; columns all the way round, the front in the middle
  float lon = (vUv.x - 0.5) * 6.28318530718;
  float lat = (0.5 - vUv.y) * 3.14159265359;
  vec3 d = vec3(cos(lat) * sin(lon), sin(lat), -cos(lat) * cos(lon));
  gl_FragColor = textureCube(cube, d);
}`;
const EQUI_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

export async function pickVideoCodec(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') throw new Error('This browser cannot make video files (no WebCodecs). Use Chrome or Edge on a computer.');
  for (const [codec, id] of [['vp09.00.51.08', 'V_VP9'], ['vp09.00.41.08', 'V_VP9'], ['vp8', 'V_VP8']]) {
    const cfg = { codec, width, height, bitrate, framerate: fps, latencyMode: 'quality' };
    try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return { cfg: r.config, id }; } catch { /* next */ }
  }
  throw new Error(`This computer cannot encode ${width}×${height} video. Try a smaller size.`);
}

/** Audio file → Opus chunks (WebCodecs), cut to `seconds`. */
export async function encodeAudio(file, seconds) {
  if (!file || typeof AudioEncoder === 'undefined') return null;
  const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, 48000, 48000);
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  // resample to 48 kHz stereo
  const len = Math.min(Math.ceil(seconds * 48000), Math.ceil(buf.duration * 48000));
  const off = new OfflineAudioContext(2, Math.max(1, len), 48000), src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  const pcm = await off.startRendering();
  const chunks = []; let desc = null, err = null;
  const ae = new AudioEncoder({ output: (c, meta) => { const d = new Uint8Array(c.byteLength); c.copyTo(d); chunks.push({ data: d, timestampUs: c.timestamp }); if (meta?.decoderConfig?.description) desc = new Uint8Array(meta.decoderConfig.description); }, error: (e) => { err = e; } });
  ae.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 });
  const L = pcm.getChannelData(0), R = pcm.getChannelData(1), step = 960 * 10;
  for (let i = 0; i < len; i += step) {
    const n = Math.min(step, len - i), planar = new Float32Array(n * 2);
    planar.set(L.subarray(i, i + n), 0); planar.set(R.subarray(i, i + n), n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(i / 48000 * 1e6), data: planar });
    ae.encode(ad); ad.close();
  }
  await ae.flush(); ae.close();
  if (err) throw err;
  return { channels: 2, rate: 48000, codecPrivate: desc, chunks, seconds: len / 48000 };
}

/**
 * Record. opts: renderer, scene, camera, controls, seconds, fps, width (equirect; height = width/2),
 * face (cube face size), path(time) → { position:[3], target:[3] } | null (null = stay),
 * audioFile, level (keep the horizon level), onProgress(done, total), signal ({ cancelled }).
 */
export async function record360(opts) {
  const { renderer, scene, camera, controls = null, seconds = 20, fps = 30, width = 3840, audioFile = null, path = null, level = true, onProgress = null, signal = {} } = opts;
  const W = Math.round(width / 2) * 2, H = W / 2, face = opts.face || Math.min(2048, Math.max(512, Math.round(W / 3.2 / 16) * 16));
  const frames = Math.max(1, Math.round(seconds * fps));
  const bitrate = Math.round(W * H * fps * 0.12);   // ~30 Mb/s at 4K, what YouTube asks for 360°
  const { cfg, id } = await pickVideoCodec(W, H, fps, bitrate);
  const audio = audioFile ? await encodeAudio(audioFile, seconds) : null;

  const cubeRT = new THREE.WebGLCubeRenderTarget(face, { type: THREE.UnsignedByteType, generateMipmaps: false });
  const cubeCam = new THREE.CubeCamera(Math.max(1e-3, camera.near), camera.far, cubeRT);
  scene.add(cubeCam);
  const equiRT = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType, depthBuffer: false });
  const quadScene = new THREE.Scene(), quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const mat = new THREE.ShaderMaterial({ uniforms: { cube: { value: cubeRT.texture } }, vertexShader: EQUI_VERT, fragmentShader: EQUI_FRAG, depthTest: false, depthWrite: false });
  quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  const pixels = new Uint8Array(W * H * 4);

  const chunks = []; let encErr = null;
  const ve = new VideoEncoder({ output: (c) => { const d = new Uint8Array(c.byteLength); c.copyTo(d); chunks.push({ data: d, timestampUs: c.timestamp, key: c.type === 'key' }); }, error: (e) => { encErr = e; } });
  ve.configure(cfg);

  // what the camera shows: hide Studio's own helpers (grid, gizmos, guides) while filming
  const hidden = [];
  scene.traverse(o => { if (o.visible && (o.isGridHelper || o.isAxesHelper || o.isTransformControlsRoot || o.type === 'TransformControlsGizmo' || /gizmo|helper|guide|marker|fumoca-camera-path/i.test(o.name || ''))) { o.visible = false; hidden.push(o); } });
  const saved = { p: camera.position.clone(), q: camera.quaternion.clone(), t: controls?.target?.clone?.() };
  const spark = scene.getObjectByName?.('fumoca-spark-renderer');
  const target = new THREE.Vector3(), fwd = new THREE.Vector3();
  try {
    for (let f = 0; f < frames; f++) {
      if (signal.cancelled) throw new Error('Cancelled.');
      if (encErr) throw encErr;
      const t = f / fps, pose = path ? path(t) : null;
      if (pose?.position) {
        camera.position.set(...pose.position);
        if (pose.target) { target.set(...pose.target); camera.lookAt(target); if (controls?.target) controls.target.copy(target); }
        else if (pose.quaternion) camera.quaternion.set(...pose.quaternion);
      }
      camera.updateMatrixWorld(true);
      // the 360° picture's front is where the camera looks; the horizon stays level
      cubeCam.position.copy(camera.position);
      camera.getWorldDirection(fwd);
      if (level) { cubeCam.rotation.set(0, Math.atan2(-fwd.x, -fwd.z), 0); } else cubeCam.quaternion.copy(camera.quaternion);
      cubeCam.updateMatrixWorld(true);
      // splats drawn in the right order for this spot (the order only depends on where we are)
      if (spark?.update) { try { await spark.update({ scene, camera }); } catch { /* it sorts as it draws anyway */ } }
      // parts / effects that move on their own get their frame
      window.dispatchEvent(new CustomEvent('fumoca:render360Frame', { detail: { time: t } }));
      cubeCam.update(renderer, scene);
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(equiRT); renderer.render(quadScene, quadCam);
      renderer.readRenderTargetPixels(equiRT, 0, 0, W, H, pixels);
      renderer.setRenderTarget(prev);
      const frame = new VideoFrame(pixels, { format: 'RGBA', codedWidth: W, codedHeight: H, timestamp: Math.round(t * 1e6), duration: Math.round(1e6 / fps) });
      ve.encode(frame, { keyFrame: f % (fps * 2) === 0 });
      frame.close();
      // don't let the encoder queue grow without bound (memory)
      while (ve.encodeQueueSize > 4) await new Promise(r => setTimeout(r, 5));
      onProgress?.(f + 1, frames);
      if (f % 3 === 2) await new Promise(r => setTimeout(r, 0));   // keep the page responsive
    }
    await ve.flush();
  } finally {
    try { ve.close(); } catch { /* closed */ }
    for (const o of hidden) o.visible = true;
    camera.position.copy(saved.p); camera.quaternion.copy(saved.q); if (saved.t && controls?.target) { controls.target.copy(saved.t); controls.update?.(); }
    scene.remove(cubeCam); cubeRT.dispose(); equiRT.dispose(); mat.dispose();
  }
  if (encErr) throw encErr;
  const blob = writeWebm({ video: { codec: id, width: W, height: H, chunks }, audio, spherical: true, durationMs: seconds * 1000 });
  return { blob, width: W, height: H, frames, seconds, codec: id, audio: !!audio };
}

// ── Studio panel ──
export function mountRecorder360(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'rec360Sec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🌐 360° video (YouTube, VR)</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">Films the scene in every direction at once along your camera keyframes (the timeline below), with your song. Upload it to YouTube or Facebook: viewers drag — or turn their phone / VR headset — to look anywhere while it plays. No keyframes? It drifts in a gentle arc from where you're looking.</div>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Song / sound (optional)</span></div>
      <div style="display:flex;gap:6px"><button type="button" class="ac-btn" id="r360Audio" style="flex:2">🎵 Choose audio</button><button type="button" class="ac-btn" id="r360AudioX" style="flex:1" disabled>✕</button></div>
      <input type="file" id="r360AudioFile" accept="audio/*,video/mp4" style="display:none">
      <div class="hint" id="r360AudioName"></div>
      <div class="ctrl-row"><span class="ctrl-label">Length</span><span class="ctrl-val" id="r360LenVal"></span></div>
      <select id="r360Len" style="width:100%"><option value="keys">Along my camera keyframes</option><option value="song">As long as the song (orbit if no keyframes)</option><option value="20">20 s orbit</option><option value="60">60 s orbit</option></select>
      <div class="ctrl-row"><span class="ctrl-label">Size</span></div>
      <select id="r360Size" style="width:100%"><option value="3840">4K — 3840 × 1920 (YouTube's minimum for sharp 360°)</option><option value="5760">5.7K — 5760 × 2880 (sharpest, slow)</option><option value="2560">2.5K — quick preview</option></select>
      <div class="ctrl-row"><span class="ctrl-label">Smoothness</span></div>
      <select id="r360Fps" style="width:100%"><option value="30">30 frames a second</option><option value="60">60 (smoother, twice as long to make)</option><option value="24">24 (film)</option></select>
      <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="r360Level" checked> Keep the horizon level (recommended for VR)</label>
      <div style="display:flex;gap:6px;margin-top:8px"><button type="button" class="ac-btn lime" id="r360Go" style="flex:2">● Make the 360° video</button><button type="button" class="ac-btn" id="r360Stop" style="flex:1" disabled>Stop</button></div>
      <div style="height:6px;border-radius:3px;background:var(--surface2);margin-top:8px;overflow:hidden"><div id="r360Bar" style="height:100%;width:0;background:#c8ff00"></div></div>
      <div class="hint" id="r360Info"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s), info = (m) => { q('#r360Info').textContent = m; };
  let audioFile = null, songSeconds = 0, job = null;
  const span = () => window.Fumoca4D?.timelineSpan?.() || null;
  function lenText() {
    const s = span(), v = q('#r360Len').value;
    q('#r360LenVal').textContent = v === 'keys' ? (s ? `${(s.end - s.start).toFixed(1)} s` : 'no keyframes: 20 s gentle arc') : v === 'song' ? (songSeconds ? `${songSeconds.toFixed(1)} s` : 'choose a song') : `${v} s`;
  }
  q('#r360Len').addEventListener('change', lenText); sec.addEventListener('pointerenter', lenText);
  q('#r360Audio').addEventListener('click', () => q('#r360AudioFile').click());
  q('#r360AudioFile').addEventListener('change', async () => {
    audioFile = q('#r360AudioFile').files?.[0] || null; q('#r360AudioX').disabled = !audioFile;
    q('#r360AudioName').textContent = audioFile ? `🎵 ${audioFile.name}` : '';
    songSeconds = 0;
    if (audioFile) { try { const a = new Audio(URL.createObjectURL(audioFile)); await new Promise((r) => { a.onloadedmetadata = r; a.onerror = r; }); songSeconds = a.duration || 0; } catch { /* unknown */ } }
    lenText();
  });
  q('#r360AudioX').addEventListener('click', () => { audioFile = null; songSeconds = 0; q('#r360AudioFile').value = ''; q('#r360AudioName').textContent = ''; q('#r360AudioX').disabled = true; lenText(); });
  q('#r360Stop').addEventListener('click', () => { if (job) job.cancelled = true; });
  q('#r360Go').addEventListener('click', async () => {
    const renderer = window._fumocaStudioRenderer?.renderer || window.renderer, scene = window.scene, camera = window.camera, controls = window.controls;
    if (!renderer?.render || !scene || !camera) return info('Open a scan first.');
    const s = span(), mode = q('#r360Len').value;
    // the path: keyframes if there are any, else a slow orbit around what you're looking at
    let path = null, seconds;
    const orbit = () => {
      const c = controls?.target?.clone?.() || new THREE.Vector3(), r = camera.position.distanceTo(c), h = camera.position.y - c.y, a0 = Math.atan2(camera.position.x - c.x, camera.position.z - c.z);
      const flat = Math.sqrt(Math.max(1e-9, r * r - h * h));
      // a gentle arc around where you are (a full circle would leave rooms through their walls)
      return (t) => { const a = a0 + (t / seconds - 0.5) * Math.PI * 0.35; return { position: [c.x + Math.sin(a) * flat, c.y + h, c.z + Math.cos(a) * flat], target: [c.x, c.y, c.z] }; };
    };
    if (mode === 'keys' && s) { seconds = s.end - s.start; path = (t) => window.Fumoca4D.cameraAt(s.start + t); }
    else if (mode === 'song') { seconds = songSeconds || 20; path = s ? (t) => window.Fumoca4D.cameraAt(s.start + Math.min(t, s.end - s.start)) : null; }
    else seconds = mode === 'keys' ? 20 : +mode;
    if (!path) path = orbit();
    const fps = +q('#r360Fps').value, width = +q('#r360Size').value;
    job = { cancelled: false };
    q('#r360Go').disabled = true; q('#r360Stop').disabled = false;
    const t0 = performance.now();
    try {
      info('Preparing…');
      const r = await record360({ renderer, scene, camera, controls, seconds, fps, width, audioFile, path, level: q('#r360Level').checked, signal: job,
        onProgress: (d, n) => { q('#r360Bar').style.width = (d / n * 100).toFixed(1) + '%'; const el = (performance.now() - t0) / 1000, left = el / d * (n - d); info(`Frame ${d} of ${n} — about ${left < 90 ? Math.round(left) + ' s' : Math.round(left / 60) + ' min'} left. Keep this tab open.`); } });
      const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = `fumoca-360-${r.width}x${r.height}.webm`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      info(`Done: ${r.seconds.toFixed(1)} s of 360° video (${r.width}×${r.height}${r.audio ? ', with sound' : ''}, ${(r.blob.size / 1e6).toFixed(1)} MB). Upload it to YouTube as it is — it already carries the 360° tag; YouTube shows it as 360° once it has processed (can take an hour).`);
      window.dispatchEvent(new CustomEvent('fumoca:360Done', { detail: { size: r.blob.size, width: r.width, frames: r.frames } }));
      window._fumocaLast360 = r;
    } catch (e) { info(e.message === 'Cancelled.' ? 'Stopped.' : 'Could not make it: ' + (e.message || e)); }
    finally { job = null; q('#r360Go').disabled = false; q('#r360Stop').disabled = true; }
  });
  lenText();
  window.FumocaRecorder360 = { record: record360 };
  return sec;
}
