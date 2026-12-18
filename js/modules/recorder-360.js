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

/** While riding or filming: guides out of sight (route, camera keyframe guides), put back after. */
function filmingOn() {
  if (window._fumocaFilming++) return;
  const F = window.Fumoca4D;
  try { window._fumocaFilmGizmos = !!F?.areCameraGizmosVisible?.(); if (window._fumocaFilmGizmos) F.setCameraGizmosVisible(false); } catch (_) {}
}
function filmingOff() {
  window._fumocaFilming = Math.max(0, (window._fumocaFilming || 1) - 1);
  if (window._fumocaFilming) return;
  try { if (window._fumocaFilmGizmos) window.Fumoca4D?.setCameraGizmosVisible?.(true); } catch (_) {}
  window._fumocaFilmGizmos = false;
}
if (typeof window !== 'undefined') window._fumocaFilming = window._fumocaFilming || 0;

/** Read a render target into CPU memory. Spark reads its sort data back through a pixel-pack buffer and
 *  can leave it bound; a plain read then fails (WebGL INVALID_OPERATION) and the frame comes out black. */
export function readTargetPixels(renderer, rt, W, H, pixels) {
  const gl = renderer.getContext(), isGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  const pbo = isGL2 ? gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) : null;
  if (pbo) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  try { renderer.readRenderTargetPixels(rt, 0, 0, W, H, pixels); }
  finally { if (pbo) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo); }
}

function isAncestor(a, b) { for (let p = b.parent; p; p = p.parent) if (p === a) return true; return false; }

export async function pickVideoCodec(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') throw new Error('This browser cannot make video files (no WebCodecs). Use Chrome or Edge on a computer.');
  // Software encoding first: graphics-card (hardware) VP9 encoders can write streams that play
  // only their first frame in the browser — the video then sits at 0:00. Encoding is not the slow
  // part here (filming six views a frame is), so the dependable encoder costs little.
  for (const accel of ['prefer-software', 'no-preference']) {
    for (const [codec, id] of [['vp09.00.51.08', 'V_VP9'], ['vp09.00.41.08', 'V_VP9'], ['vp8', 'V_VP8']]) {
      const cfg = { codec, width, height, bitrate, framerate: fps, latencyMode: 'quality', hardwareAcceleration: accel };
      try { const r = await VideoEncoder.isConfigSupported(cfg); if (r.supported) return { cfg: r.config, id }; } catch { /* next */ }
    }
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
  // Studio helpers come out of the scene while filming. Hiding isn't enough:
  // the move/rotate gizmo switches itself back on every frame.
  filmingOn();
  const hidden = [];
  const isHelper = (o) => o.isGridHelper || o.isAxesHelper || o.type === 'GridHelper' || o.type === 'AxesHelper' || o.isTransformControlsRoot || o.type === 'TransformControlsGizmo' || o.type === 'TransformControlsPlane' || /gizmo|helper|guide|marker|fumoca-camera-path/i.test(o.name || '');
  scene.traverse(o => { if (o !== scene && o.parent && isHelper(o) && !hidden.some(h => h.o === o || isAncestor(h.o, o))) hidden.push({ o: o.type === 'TransformControlsGizmo' && o.parent !== scene ? o.parent : o }); });
  for (const h of hidden) { h.parent = h.o.parent; h.parent?.remove(h.o); }
  const saved = { p: camera.position.clone(), q: camera.quaternion.clone(), t: controls?.target?.clone?.() };
  const spark = scene.getObjectByName?.('fumoca-spark-renderer');
  const target = new THREE.Vector3(), fwd = new THREE.Vector3();
  try {
    // warm up on the first pose: Spark needs a few passes after the subject is re-posed
    // (or the camera jumps) before the picture is complete — otherwise the first frames come out black
    {
      const pose = path ? path(0) : null;
      if (pose?.position) { camera.position.set(...pose.position); if (pose.target) camera.lookAt(target.set(...pose.target)); }
      camera.updateMatrixWorld(true); cubeCam.position.copy(camera.position); cubeCam.updateMatrixWorld(true);
      for (let w = 0; w < 4; w++) {
        if (spark?.update) { try { await spark.update({ scene, camera }); } catch { /* fine */ } }
        cubeCam.update(renderer, scene);
        await new Promise(r => requestAnimationFrame(r));
      }
    }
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
      readTargetPixels(renderer, equiRT, W, H, pixels);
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
    for (const h of hidden) if (h.parent && !h.o.parent) h.parent.add(h.o);
    filmingOff();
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
      <div class="hint">A video people can look around in on YouTube, Facebook or a VR headset — they drag, or turn their phone, to look anywhere while it plays. Three steps:</div>
      <div style="margin-top:8px;font:600 12px system-ui">① The route</div>
      <div class="hint" id="r360RouteTxt"></div>
      <div style="margin-top:8px;font:600 12px system-ui">② Check it</div>
      <button type="button" class="ac-btn cyan full" id="r360Preview" style="margin-top:4px" title="Stand where the 360° camera films and look around — exactly what viewers get">👁 Preview the 360° camera here</button>
      <div style="margin-top:8px;font:600 12px system-ui">③ Make it</div>
      <div style="display:flex;gap:6px;margin-top:4px"><button type="button" class="ac-btn lime" id="r360Go" style="flex:2">● Make the 360° video</button><button type="button" class="ac-btn" id="r360Stop" style="flex:1" disabled>Stop</button></div>
      <div style="height:6px;border-radius:3px;background:var(--surface2);margin-top:8px;overflow:hidden"><div id="r360Bar" style="height:100%;width:0;background:#c8ff00"></div></div>
      <div class="hint" id="r360Info"></div>
      <button type="button" class="ac-btn cyan full" id="r360Watch" style="margin-top:6px" disabled title="Look around inside the video you just made">▶ Watch the finished 360° video</button>
      <button type="button" class="ac-btn full" id="r360Open" style="margin-top:6px" title="Open a 360° video you made before (the .webm or .mp4 you downloaded) and look around in it">📂 Watch a 360° video file</button>
      <details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px">⚙ More settings — song, size, facing, spin</summary>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Song / sound (optional)</span></div>
      <div style="display:flex;gap:6px"><button type="button" class="ac-btn" id="r360Audio" style="flex:2">🎵 Choose audio</button><button type="button" class="ac-btn" id="r360AudioX" style="flex:1" disabled>✕</button></div>
      <input type="file" id="r360AudioFile" accept="audio/*,video/mp4" style="display:none">
      <div class="hint" id="r360AudioName"></div>
      <div class="ctrl-row"><span class="ctrl-label">Length</span><span class="ctrl-val" id="r360LenVal"></span></div>
      <select id="r360Len" style="width:100%"><option value="keys">Along my camera keyframes</option><option value="moves">Along my recorded moves (Video → 3D › Camera path)</option><option value="song">As long as the song (orbit if no keyframes)</option><option value="20">20 s orbit</option><option value="60">60 s orbit</option></select>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">The 360° view faces</span></div>
      <select id="r360Face" style="width:100%" title="Where the front of the 360° video looks as the camera travels — viewers start facing this way and can still turn"><option value="camera">Where the camera looks (keyframes / your take)</option><option value="ahead">Ahead — the way it's moving</option><option value="point">A point I choose 🎯</option></select>
      <div style="display:flex;gap:6px;margin-top:4px" id="r360PointRow" hidden><button type="button" class="ac-btn" id="r360PointSet" style="flex:2" title="Aim the view at what the 360° should keep facing, then press">🎯 Face what I'm looking at</button><span class="hint" id="r360PointTxt" style="flex:3;align-self:center">Not set — uses the start view's target</span></div>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Spin the subject</span></div>
      <select id="r360Spin" style="width:100%" title="Turns the scan itself round while the camera films"><option value="0">No spin</option><option value="0.5">Half a turn</option><option value="1">One full turn</option><option value="2">Two turns</option><option value="-1">One full turn, the other way</option></select>
      <div class="ctrl-row"><span class="ctrl-label">Size</span></div>
      <select id="r360Size" style="width:100%"><option value="2560" selected>2.5K — quick to make, plays smoothly anywhere (for checking)</option><option value="3840">4K — 3840 × 1920 (the final for YouTube: sharp 360°)</option><option value="5760">5.7K — 5760 × 2880 (sharpest, slow)</option></select>
      <div class="ctrl-row"><span class="ctrl-label">Smoothness</span></div>
      <select id="r360Fps" style="width:100%"><option value="30">30 frames a second</option><option value="60">60 (smoother, twice as long to make)</option><option value="24">24 (film)</option></select>
      <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="r360Level" checked> Keep the horizon level (recommended for VR)</label>
      </details>
      <details style="margin-top:6px"><summary style="cursor:pointer;font-size:12px">🔴 Drive it yourself instead (record a take)</summary>
      <button type="button" class="ac-btn rose full" id="r360Live" style="margin-top:8px" title="You drive: walk through the scene, look around, rotate and flip the subject. Studio notes it all as you go and then films it smoothly in 360°.">🔴 Record a take — I drive the 360° camera</button>
      <div class="hint" id="r360LiveHint">Starts at your start view (📍 Start here in the camera bar). Move through the scene, look around, rotate or flip the whole subject — your view stays smooth. Press Stop and Studio films it in 360° at full quality. (Spin, if set, plays while you drive.)</div>
      </details>
      <input type="file" id="r360OpenFile" accept="video/*,.webm,.mp4" style="display:none">
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s), info = (m) => { q('#r360Info').textContent = m; };
  // ① the route, in words
  function routeText() {
    const n = (window.Fumoca4D?.getStates?.() || []).filter(st => st?.camera_state?.position?.length === 3).length, sp = span();
    q('#r360RouteTxt').innerHTML = n >= 2 && sp
      ? `Uses your <b>🛣️ Camera route</b> above: <b>${n} stops, ${(sp.end - sp.start).toFixed(1)} s</b>. Change it there.`
      : `No route yet — add stops in <b>🛣️ Camera route</b> just above (stand, aim, ＋). Without a route it drifts in a gentle arc from your start view.`;
  }
  for (const ev of ['fumoca:4dKeyframeSaved', 'fumoca:4dKeyframesChanged', 'fumoca:4dKeyframeRemoved', 'fumoca:fileLoaded', 'fumoca:routeChanged']) window.addEventListener(ev, () => setTimeout(routeText, 60));
  sec.addEventListener('pointerenter', routeText);
  // while filming: a clear screen over the view (it jumps around as each frame is filmed)
  let film = null;
  function filmShow() {
    const host = (window._fumocaStudioRenderer?.renderer || window.renderer)?.domElement?.parentElement; if (!host || film) return;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    film = document.createElement('div'); film.id = 'r360FilmScreen';
    film.style.cssText = 'position:absolute;inset:0;z-index:60;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:rgba(5,7,11,.82);color:#e8ecf2;font:14px system-ui;text-align:center;padding:20px';
    film.innerHTML = '<div style="font:700 20px system-ui">🎬 Filming your 360° video</div><div data-f="pct" style="font:600 34px system-ui;color:#c8ff00">0%</div><div style="width:min(420px,80%);height:8px;border-radius:4px;background:#ffffff1a;overflow:hidden"><div data-f="bar" style="height:100%;width:0;background:#c8ff00"></div></div><div data-f="txt" style="opacity:.8"></div><div style="opacity:.55;font-size:12px;max-width:420px">Each frame is filmed in every direction at full quality, so this takes a while on big scans. It opens to watch when it\'s done.</div><button type="button" class="ac-btn" data-f="stop" style="padding:6px 16px">Stop</button>';
    film.querySelector('[data-f="stop"]').addEventListener('click', () => q('#r360Stop').click());
    host.appendChild(film);
  }
  function filmProgress(d, n, left) {
    if (!film) filmShow(); if (!film) return;
    const pct = Math.round(d / n * 100);
    film.querySelector('[data-f="pct"]').textContent = pct + '%';
    film.querySelector('[data-f="bar"]').style.width = pct + '%';
    film.querySelector('[data-f="txt"]').textContent = `Frame ${d} of ${n}` + (left != null ? ` — about ${left < 90 ? Math.round(left) + ' s' : Math.round(left / 60) + ' min'} left` : '');
  }
  function filmHide() { film?.remove(); film = null; }
  let audioFile = null, songSeconds = 0, job = null;
  const span = () => window.Fumoca4D?.timelineSpan?.() || null;
  function lenText() {
    const s = span(), v = q('#r360Len').value;
    const mv = movesPath(); q('#r360LenVal').textContent = v === 'moves' ? (mv ? `${mv.seconds.toFixed(1)} s of your moves` : 'record your moves first: Video → 3D › 🎥 Camera path › ⏺ Record my moves') : v === 'keys' ? (s ? `${(s.end - s.start).toFixed(1)} s` : 'no keyframes: 20 s gentle arc') : v === 'song' ? (songSeconds ? `${songSeconds.toFixed(1)} s` : 'choose a song') : `${v} s`;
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
  // The camera path both the preview and the recording follow.
  function makePath(camera, controls) {
    const s = span(), mode = q('#r360Len').value;
    // the path: keyframes if there are any, else a slow orbit around what you're looking at
    let path = null, seconds;
    const orbit = () => {
      // from the scene's start view if there is one, else from where you're looking
      const sv = window.FumocaStartView?.get?.();
      const cp = sv ? new THREE.Vector3(...sv.position) : camera.position.clone();
      const c = sv ? new THREE.Vector3(...sv.target) : (controls?.target?.clone?.() || new THREE.Vector3()), r = cp.distanceTo(c), h = cp.y - c.y, a0 = Math.atan2(cp.x - c.x, cp.z - c.z);
      const flat = Math.sqrt(Math.max(1e-9, r * r - h * h));
      // a gentle arc around where you are (a full circle would leave rooms through their walls)
      return (t) => { const a = a0 + (t / seconds - 0.5) * Math.PI * 0.35; return { position: [c.x + Math.sin(a) * flat, c.y + h, c.z + Math.cos(a) * flat], target: [c.x, c.y, c.z] }; };
    };
    if (mode === 'moves') { const mv = movesPath(); if (mv) { path = mv.path; seconds = mv.seconds; } else seconds = 20; }
    else if (mode === 'keys' && s) { seconds = s.end - s.start; path = (t) => window.Fumoca4D.cameraAt(s.start + t); }
    else if (mode === 'song') { seconds = songSeconds || 20; path = s ? (t) => window.Fumoca4D.cameraAt(s.start + Math.min(t, s.end - s.start)) : null; }
    else seconds = mode === 'keys' ? 20 : +mode;
    if (!path) path = orbit();
    return withSpin(withFace(path, seconds), seconds);
  }
  /** Where the 360° video's front faces along the way: the camera's own look, ahead, or one point. */
  let facePoint = null;
  function withFace(path, seconds) {
    const mode = q('#r360Face')?.value || 'camera';
    if (mode === 'camera') return path;
    if (mode === 'point') {
      const sv = window.FumocaStartView?.get?.();
      const pt = facePoint || (sv ? sv.target : (window.controls?.target ? window.controls.target.toArray() : [0, 0, 0]));
      return (t) => { const p = path(t); return { ...p, target: [...pt] }; };
    }
    // ahead: look the way the camera is travelling (held while it pauses)
    let last = null;
    return (t) => {
      const dt = Math.max(0.05, seconds / 400);
      // the moment just after first: a take's path also poses the subject, so "now" must come last
      const b = new THREE.Vector3(...path(Math.min(seconds, t + dt)).position), p = path(t), a = new THREE.Vector3(...p.position);
      let d = b.sub(a); d.y *= 0.25;
      if (d.lengthSq() < 1e-10) d = last ? last.clone() : (p.target ? new THREE.Vector3(...p.target).sub(a) : new THREE.Vector3(0, 0, -1));
      d.normalize(); last = d.clone();
      return { ...p, target: a.clone().add(d).toArray() };
    };
  }
  q('#r360Face').addEventListener('change', () => { q('#r360PointRow').hidden = q('#r360Face').value !== 'point'; });
  q('#r360PointSet').addEventListener('click', () => {
    const c = window.controls; if (!c?.target) return;
    facePoint = c.target.toArray();
    q('#r360PointTxt').textContent = `Set — faces (${facePoint.map(v => v.toFixed(1)).join(', ')})`;
  });
  /** Your recorded moves (Camera path › Record my moves), replayed at the speed you made them. */
  function movesPath() {
    const v = window.FumocaCameraPath?.view, d = v?.d, m = v?.parent;
    if (!d?.poses?.length || d.poses.length < 2 || !m) return null;
    const seconds = Math.max(1, (d.poses.length - 1) * 0.1), P = d.poses, n = P.length;
    // where the scan stood when you made the moves: a spin turns the scan, not your camera
    m.updateMatrixWorld(true);
    const MW = m.matrixWorld.clone(), MQ = m.getWorldQuaternion(new THREE.Quaternion());
    const path = (t) => {
      const f = Math.min(n - 1.0001, Math.max(0, t / seconds * (n - 1))), i = Math.floor(f), k = f - i;
      const a = P[i], b = P[Math.min(n - 1, i + 1)];
      const pos = new THREE.Vector3(...a.p).lerp(new THREE.Vector3(...b.p), k).applyMatrix4(MW);
      const q = new THREE.Quaternion(...a.q).slerp(new THREE.Quaternion(...b.q), k);
      const wq = MQ.clone().multiply(q);
      return { position: pos.toArray(), target: pos.clone().add(new THREE.Vector3(0, 0, -1).applyQuaternion(wq)).toArray() };
    };
    return { path, seconds };
  }
  /** Turn the scan itself about its centre while filming; restore() puts it back exactly. */
  function withSpin(path, seconds) {
    const turns = +(q('#r360Spin')?.value || 0);
    const m = window.scene?.getObjectByName?.('fumoca-spark-splat');
    if (!turns || !m) return { path, seconds, restore: () => {} };
    m.updateMatrixWorld(true);
    const p0 = m.position.clone(), q0 = m.quaternion.clone();
    const c = new THREE.Box3().setFromObject(m).getCenter(new THREE.Vector3());
    const up = new THREE.Vector3(0, 1, 0), qa = new THREE.Quaternion();
    const spin = (t) => {
      const ease = t / seconds;   // steady turn, like a turntable
      qa.setFromAxisAngle(up, ease * turns * Math.PI * 2);
      m.quaternion.copy(qa).multiply(q0);
      m.position.copy(p0).sub(c).applyQuaternion(qa).add(c);
      m.updateMatrixWorld(true);
    };
    let restored = false;
    return {
      seconds,
      path: (t) => { spin(Math.min(seconds, Math.max(0, t))); return path(t); },
      restore: () => { if (restored) return; restored = true; m.position.copy(p0); m.quaternion.copy(q0); m.updateMatrixWorld(true); },
    };
  }
  q('#r360Go').addEventListener('click', async () => {
    const renderer = window._fumocaStudioRenderer?.renderer || window.renderer, scene = window.scene, camera = window.camera, controls = window.controls;
    if (!renderer?.render || !scene || !camera) return info('Open a scan first.');
    if (preview) stopPreview();
    const { path, seconds, restore } = makePath(camera, controls);
    const fps = +q('#r360Fps').value, width = +q('#r360Size').value;
    job = { cancelled: false };
    q('#r360Go').disabled = true; q('#r360Stop').disabled = false;
    const t0 = performance.now();
    try {
      info('Preparing…'); filmShow();
      const r = await record360({ renderer, scene, camera, controls, seconds, fps, width, audioFile, path, level: q('#r360Level').checked, signal: job,
        onProgress: (d, n) => { q('#r360Bar').style.width = (d / n * 100).toFixed(1) + '%'; const el = (performance.now() - t0) / 1000, left = el / d * (n - d); filmProgress(d, n, left); info(`Frame ${d} of ${n} — about ${left < 90 ? Math.round(left) + ' s' : Math.round(left / 60) + ' min'} left. Keep this tab open.`); } });
      const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = `fumoca-360-${r.width}x${r.height}.webm`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      q('#r360Watch').disabled = false;
      r.kind = 'route'; watch(r.blob, `Your 360° video (along your route) · ${r.width}×${r.height}`, `fumoca-360-${r.width}x${r.height}.webm`);
      info(`Done: ${r.seconds.toFixed(1)} s of 360° video (${r.width}×${r.height}${r.audio ? ', with sound' : ''}, ${(r.blob.size / 1e6).toFixed(1)} MB). Upload it to YouTube as it is — it already carries the 360° tag; YouTube shows it as 360° once it has processed (can take an hour).`);
      window.dispatchEvent(new CustomEvent('fumoca:360Done', { detail: { size: r.blob.size, width: r.width, frames: r.frames } }));
      window._fumocaLast360 = r;
    } catch (e) { info(e.message === 'Cancelled.' ? 'Stopped.' : 'Could not make it: ' + (e.message || e)); }
    finally { filmHide(); restore(); job = null; q('#r360Go').disabled = false; q('#r360Stop').disabled = true; }
  });
  // ── Recorded take: you drive, then it films smoothly ──
  // While you work Studio only notes where your camera is and how the subject is posed (next to
  // free), so your view stays smooth; on Stop the 360° video is filmed from those notes at full quality.
  let take = null;
  q('#r360Live').addEventListener('click', async () => {
    const SP = window.FumocaSubjectPose;
    if (take) {   // stop → film
      const T = take; take = null;
      cancelAnimationFrame(T.raf); T.music?.pause();
      if (T.turns) SP?.setSpin(null);
      const Bend = SP?.takeEnd?.() || new THREE.Matrix4();
      T.badge.remove();
      q('#r360Live').textContent = '🔴 Record a take — I drive the 360° camera'; q('#r360Live').classList.add('rose');
      const smp = T.samples;
      if (smp.length < 2) { q('#r360Go').disabled = false; q('#r360Preview').disabled = false; return info('That take was too short — move around for a few seconds.'); }
      const seconds = smp[smp.length - 1].t;
      const renderer = window._fumocaStudioRenderer?.renderer || window.renderer, scene = window.scene, camera = window.camera, controls = window.controls;
      const mesh = () => scene.getObjectByName('fumoca-spark-splat');
      const m0 = mesh(); m0?.updateMatrix(); const base = m0 ? m0.matrix.clone() : new THREE.Matrix4();
      const Binv = Bend.clone().invert();
      const at = (t) => { let lo = 0, hi = smp.length - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (smp[mid].t <= t) lo = mid; else hi = mid; } const a = smp[lo], b = smp[hi]; return { a, b, k: b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0 }; };
      const pa = new THREE.Vector3(), pb = new THREE.Vector3(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), Ma = new THREE.Matrix4(), dec = { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() }, dec2 = { p: new THREE.Vector3(), q: new THREE.Quaternion(), s: new THREE.Vector3() };
      const path = (t) => {
        const { a, b, k } = at(t);
        const pos = pa.fromArray(a.p).lerp(pb.fromArray(b.p), k), rot = qa.fromArray(a.q).slerp(qb.fromArray(b.q), k);
        // the subject as it looked then, on the scan as it is now
        const m = mesh();
        if (m) {
          Ma.fromArray(a.M).decompose(dec.p, dec.q, dec.s); new THREE.Matrix4().fromArray(b.M).decompose(dec2.p, dec2.q, dec2.s);
          const M = new THREE.Matrix4().compose(dec.p.lerp(dec2.p, k), dec.q.slerp(dec2.q, k), dec.s.lerp(dec2.s, k)).multiply(Binv).multiply(base);
          M.decompose(m.position, m.quaternion, m.scale); m.updateMatrixWorld(true);
        }
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(rot);
        return { position: pos.toArray(), target: pos.clone().add(fwd).toArray() };
      };
      const facing = withFace(path, seconds);
      const fps = +q('#r360Fps').value, width = +q('#r360Size').value;
      job = { cancelled: false }; q('#r360Go').disabled = true; q('#r360Stop').disabled = false; q('#r360Preview').disabled = true;
      const t0 = performance.now();
      try {
        info('Filming your take in 360°…'); filmShow();
        const r = await record360({ renderer, scene, camera, controls, seconds, fps, width, audioFile, path: facing, level: q('#r360Level').checked, signal: job,
          onProgress: (d, n) => { q('#r360Bar').style.width = (d / n * 100).toFixed(1) + '%'; const el = (performance.now() - t0) / 1000, left = el / d * (n - d); filmProgress(d, n, left); info(`Filming your take: frame ${d} of ${n} — about ${left < 90 ? Math.round(left) + ' s' : Math.round(left / 60) + ' min'} left.`); } });
        const dl = document.createElement('a'); dl.href = URL.createObjectURL(r.blob); dl.download = `fumoca-360-take-${r.width}x${r.height}.webm`; dl.click(); setTimeout(() => URL.revokeObjectURL(dl.href), 10000);
        window._fumocaLast360 = r; q('#r360Watch').disabled = false;
        r.kind = 'take'; watch(r.blob, `Your 360° take (you drove) · ${r.width}×${r.height}`, `fumoca-360-take-${r.width}x${r.height}.webm`);
        info(`Done: ${r.seconds.toFixed(1)} s of 360° video, ${r.width}×${r.height}, ${(r.blob.size / 1e6).toFixed(1)} MB — downloaded.`);
      } catch (e) { info(e.message === 'Cancelled.' ? 'Stopped.' : 'Could not film the take: ' + (e.message || e)); }
      finally {
        filmHide();
        const m = mesh(); if (m) { base.decompose(m.position, m.quaternion, m.scale); m.updateMatrixWorld(true); }
        job = null; q('#r360Go').disabled = false; q('#r360Stop').disabled = true; q('#r360Preview').disabled = false;
      }
      return;
    }
    const camera = window.camera, renderer = window._fumocaStudioRenderer?.renderer || window.renderer;
    if (!camera || !renderer) return info('Open a scan first.');
    if (typeof VideoEncoder === 'undefined') return info('This browser can’t make videos — use Chrome or Edge.');
    if (preview) stopPreview();
    await window.FumocaStartView?.go?.({ animate: 500 });
    try { if (window.S?.mode && !['orbit', 'rotate', 'move', 'scale-tool', 'navigate'].includes(window.S.mode)) window.FumocaStudioHooks?.setMode?.('orbit'); } catch (_) {}
    const turns = +(q('#r360Spin')?.value || 0);
    SP?.takeBegin?.();
    const centre = turns ? SP?.subjectCentre?.() : null;
    const host = renderer.domElement.parentElement; if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const badge = document.createElement('div'); badge.id = 'r360LiveBadge';
    badge.style.cssText = 'position:absolute;left:12px;top:12px;z-index:45;padding:6px 12px;border-radius:999px;background:rgba(160,0,20,.85);color:#fff;font:600 12px system-ui;pointer-events:none;box-shadow:0 4px 18px #0007';
    host.appendChild(badge);
    const music = audioFile ? new Audio(URL.createObjectURL(audioFile)) : null; music?.play().catch(() => {});
    const T = take = { samples: [], badge, turns, raf: 0, music };
    const start = performance.now();
    const len = q('#r360Len').value === 'song' && songSeconds ? songSeconds : 0;   // "as long as the song": stops itself
    const tick = (now) => {
      if (take !== T) return;
      const t = (now - start) / 1000;
      if (centre) SP.setSpin((t / 20) * turns * Math.PI * 2, T.samples.length ? null : centre);   // one "turn" every 20 s
      camera.updateMatrixWorld(true);
      T.samples.push({ t, p: camera.position.toArray(), q: camera.quaternion.toArray(), M: SP?.takePose ? SP.takePose().toArray() : new THREE.Matrix4().toArray() });
      badge.textContent = `🔴 REC 360° take ${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')} — move, look, rotate · Stop in the 360° panel`;
      if (len && t >= len) { q('#r360Live').click(); return; }
      T.raf = requestAnimationFrame(tick);
    };
    T.raf = requestAnimationFrame(tick);
    T.badge.textContent = '🔴 REC 360° take 0:00';
    q('#r360Live').textContent = '■ Stop and film it'; q('#r360Live').classList.remove('rose');
    q('#r360Go').disabled = true; q('#r360Preview').disabled = true;
    info('Recording your take — move through the scene, look around, rotate or flip the subject. Your view stays smooth.');
  });

  // ── Live 360° preview ────────────────────────────────────────────────
  // A 360° video is what you'd see standing at the camera and looking any way
  // you like. So the preview puts Studio's camera on the path and lets you look
  // around freely while it plays — live, no recording needed.
  let preview = null;
  function startPreview() {
    const scene = window.scene, camera = window.camera, controls = window.controls, canvas = (window._fumocaStudioRenderer?.renderer || window.renderer)?.domElement;
    if (!scene || !camera || !canvas) return info('Open a scan first.');
    const { path, seconds, restore } = makePath(camera, controls);
    const saved = { p: camera.position.clone(), q: camera.quaternion.clone(), fov: camera.fov, t: controls?.target?.clone?.(), en: controls?.enabled, mode: window.S?.mode };
    try { if (window.S?.mode && window.S.mode !== 'orbit') window.FumocaStudioHooks?.setMode?.('orbit'); } catch (_) {}
    if (controls) controls.enabled = false;
    filmingOn();
    // Studio helpers out of the way, as when filming.
    const stash = [];
    scene.traverse(o => { if (o !== scene && o.parent && (o.isGridHelper || o.isAxesHelper || o.type === 'GridHelper' || o.type === 'AxesHelper' || o.isTransformControlsRoot || o.type === 'TransformControlsGizmo' || /gizmo|helper|guide|marker|fumoca-camera-path/i.test(o.name || '')) && !stash.some(h => isAncestor(h.o, o))) stash.push({ o }); });
    for (const h of stash) { h.parent = h.o.parent; h.parent.remove(h.o); }
    const dist = Math.max(controls?.minDistance ? controls.minDistance * 1.05 : 0, Math.min(controls?.maxDistance || Infinity, saved.t ? saved.p.distanceTo(saved.t) : 1)) || 1;
    const bar = document.createElement('div');
    bar.id = 'r360PreviewBar';
    bar.style.cssText = 'position:absolute;left:50%;bottom:58px;transform:translateX(-50%);z-index:40;display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:14px;background:rgba(5,7,11,.88);border:1px solid rgba(200,255,0,.45);font:12px system-ui;color:#e8ecf2;width:min(640px,92%);box-shadow:0 8px 30px #0008';
    bar.innerHTML = '<b style="color:#c8ff00;white-space:nowrap">🌐 360° preview</b><button type="button" data-a="play" class="ac-btn" style="padding:4px 10px">⏸</button><input type="range" data-a="seek" min="0" max="1000" value="0" style="flex:1;accent-color:#c8ff00" aria-label="Where on the path"><span data-a="time" style="font-variant-numeric:tabular-nums;min-width:80px;text-align:center">0.0 / 0.0 s</span><button type="button" data-a="front" class="ac-btn" style="padding:4px 8px" title="Face the front again">⟲ Front</button><button type="button" data-a="exit" class="ac-btn rose" style="padding:4px 10px" title="Back to editing (Esc)">✕ Exit</button>';
    const hint = document.createElement('div');
    hint.style.cssText = 'position:absolute;left:50%;top:14px;transform:translateX(-50%);z-index:40;padding:6px 14px;border-radius:20px;background:#000a;border:1px solid #fff2;font:12px system-ui;color:#e8ecf2;pointer-events:none;transition:opacity .8s';
    hint.textContent = 'This is what viewers see — drag to look around, scroll to zoom. Press ▶ to ride the camera path.';
    const host = canvas.parentElement; if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.appendChild(bar); host.appendChild(hint);
    const st = { t: 0, playing: true, lon: 0, lat: 0, fov: 60, last: performance.now(), raf: 0, drag: null };
    const B = (a) => bar.querySelector(`[data-a="${a}"]`);
    const level = () => q('#r360Level').checked;
    const fwd = new THREE.Vector3();
    function pose() {
      const p = path(Math.min(st.t, seconds));
      const pos = new THREE.Vector3().fromArray(p.position), tgt = p.target ? new THREE.Vector3().fromArray(p.target) : pos.clone().add(new THREE.Vector3(0, 0, -1));
      fwd.copy(tgt).sub(pos).normalize();
      const yaw0 = Math.atan2(fwd.x, -fwd.z), pitch0 = level() ? 0 : Math.asin(Math.max(-1, Math.min(1, fwd.y)));
      const yaw = yaw0 + st.lon, pitch = Math.max(-1.5, Math.min(1.5, pitch0 + st.lat));
      const d = new THREE.Vector3(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), -Math.cos(pitch) * Math.cos(yaw));
      camera.position.copy(pos);
      if (controls?.target) controls.target.copy(pos).addScaledVector(d, dist);
      camera.lookAt(pos.clone().add(d));
      if (camera.fov !== st.fov) { camera.fov = st.fov; camera.updateProjectionMatrix(); }
      B('time').textContent = `${Math.min(st.t, seconds).toFixed(1)} / ${seconds.toFixed(1)} s`;
      if (document.activeElement !== B('seek')) B('seek').value = Math.round(Math.min(1, st.t / seconds) * 1000);
    }
    function frame(now) {
      st.raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - st.last) / 1000); st.last = now;
      if (st.playing) { st.t += dt; if (st.t > seconds) st.t = 0; }
      pose();
    }
    const per = () => (st.fov * Math.PI / 180) / Math.max(1, canvas.clientHeight);
    const onDown = (e) => { if (e.button !== 0) return; e.stopImmediatePropagation(); canvas.setPointerCapture?.(e.pointerId); st.drag = { x: e.clientX, y: e.clientY }; hint.style.opacity = '0'; };
    const onMove = (e) => { if (!st.drag) return; e.stopImmediatePropagation(); const k = per(); st.lon -= (e.clientX - st.drag.x) * k; st.lat += (e.clientY - st.drag.y) * k; st.lat = Math.max(-1.5, Math.min(1.5, st.lat)); st.drag = { x: e.clientX, y: e.clientY }; };
    const onUp = (e) => { if (st.drag) e.stopImmediatePropagation(); st.drag = null; };
    const onWheel = (e) => { e.preventDefault(); e.stopImmediatePropagation(); st.fov = Math.max(30, Math.min(100, st.fov + e.deltaY * 0.04)); hint.style.opacity = '0'; };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); stopPreview(); } else if (e.key === ' ' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) { e.preventDefault(); togglePlay(); } };
    const togglePlay = () => { st.playing = !st.playing; B('play').textContent = st.playing ? '⏸' : '▶'; };
    canvas.addEventListener('pointerdown', onDown, true); canvas.addEventListener('pointermove', onMove, true); window.addEventListener('pointerup', onUp, true);
    canvas.addEventListener('wheel', onWheel, { capture: true, passive: false }); window.addEventListener('keydown', onKey, true);
    B('play').addEventListener('click', togglePlay);
    B('seek').addEventListener('input', () => { st.t = B('seek').value / 1000 * seconds; });
    B('front').addEventListener('click', () => { st.lon = st.lat = 0; st.fov = 60; });
    B('exit').addEventListener('click', () => stopPreview());
    setTimeout(() => { hint.style.opacity = '0'; }, 5000);
    st.raf = requestAnimationFrame(frame);
    preview = { st, stop: () => {
      cancelAnimationFrame(st.raf);
      canvas.removeEventListener('pointerdown', onDown, true); canvas.removeEventListener('pointermove', onMove, true); window.removeEventListener('pointerup', onUp, true);
      canvas.removeEventListener('wheel', onWheel, { capture: true }); window.removeEventListener('keydown', onKey, true);
      bar.remove(); hint.remove(); restore(); filmingOff();
      for (const h of stash) if (h.parent && !h.o.parent) h.parent.add(h.o);
      camera.position.copy(saved.p); camera.quaternion.copy(saved.q); camera.fov = saved.fov; camera.updateProjectionMatrix();
      if (controls) { if (saved.t) controls.target.copy(saved.t); controls.enabled = saved.en ?? true; controls.update?.(); }
    } };
    q('#r360Preview').textContent = '✕ Stop the 360° preview';
    info(`Previewing ${seconds.toFixed(1)} s of 360° camera — drag the view to look around.`);
    window.FumocaRecorder360.preview = preview;
  }
  function stopPreview() {
    if (!preview) return;
    preview.stop(); preview = null;
    q('#r360Preview').textContent = '👁 Preview the 360° camera here';
    info('');
  }
  q('#r360Preview').addEventListener('click', () => { if (preview) stopPreview(); else startPreview(); });
  // Leaving the Present tab ends the preview.
  document.addEventListener('click', (e) => { if (preview && e.target.closest?.('.ptab') && !e.target.closest('[data-tab="present"]')) stopPreview(); }, true);

  // Watch the finished video in the drag-to-look player.
  async function watch(fileOrBlob, title, fileName = null) {
    try { const { open360Player } = await import('./player-360.js?v=20261218-pbo1'); open360Player(fileOrBlob, { title, fileName }); }
    catch (e) { info('Could not open the 360° player: ' + (e.message || e)); }
  }
  q('#r360Open').addEventListener('click', () => q('#r360OpenFile').click());
  q('#r360OpenFile').addEventListener('change', () => { const f = q('#r360OpenFile').files?.[0]; if (f) watch(f, f.name); q('#r360OpenFile').value = ''; });
  q('#r360Watch').addEventListener('click', () => { const r = window._fumocaLast360; if (r?.blob) watch(r.blob, r.kind === 'take' ? `Your 360° take (you drove) · ${r.width}×${r.height}` : `Your 360° video (along your route) · ${r.width}×${r.height}`, `fumoca-360-${r.kind === 'take' ? 'take-' : ''}${r.width}x${r.height}.webm`); });
  lenText(); routeText();
  window.FumocaRecorder360 = { record: record360, watch, startPreview: () => startPreview(), stopPreview: () => stopPreview() };
  return sec;
}
