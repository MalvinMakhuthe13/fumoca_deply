/**
 * 🎬 Cinematic video: the scene filmed like a music video or a car review —
 * pick the format (YouTube, Shorts / TikTok / Reels, square, cinema), the lens
 * (14 mm ultra-wide … 135 mm telephoto, fisheye), a camera move on top of your
 * keyframes (dolly zoom, push in, handheld), a look (colour grade, grain,
 * vignette, glow, colour fringe, letterbox) and timing with the song: speed,
 * fades, and zoom punches / flashes on the beat (found in the audio itself).
 *
 * Rendered frame by frame at exact times (never dropped frames), encoded with
 * WebCodecs into WebM (VP9 + Opus) — what YouTube takes as it is.
 */
import * as THREE from 'three';
import { writeWebm } from './webm-360.js';
import { encodeAudio, pickVideoCodec, readTargetPixels } from './recorder-360.js';

export const FORMATS = {
  youtube: { label: 'YouTube 16:9 — 1920 × 1080', w: 1920, h: 1080 },
  youtube4k: { label: 'YouTube 4K 16:9 — 3840 × 2160', w: 3840, h: 2160 },
  shorts: { label: 'Shorts / TikTok / Reels 9:16 — 1080 × 1920', w: 1080, h: 1920 },
  square: { label: 'Square 1:1 — 1080 × 1080', w: 1080, h: 1080 },
  portrait: { label: 'Instagram 4:5 — 1080 × 1350', w: 1080, h: 1350 },
  cinema: { label: 'Cinema 2.39:1 (letterboxed 1920 × 1080)', w: 1920, h: 1080, letterbox: 2.39 },
};
// focal lengths on a full-frame camera (24 mm sensor height)
export const LENSES = { keys: 'As set in the keyframes', 14: '14 mm — ultra-wide', 24: '24 mm — wide', 35: '35 mm — street / documentary', 50: '50 mm — natural', 85: '85 mm — portrait, flattering', 135: '135 mm — telephoto, compressed', fisheye: 'Fisheye — skate-video bend' };
// vertical field of view: a 36 × 24 mm frame, turned upright for tall formats (Shorts, TikTok)
export const focalToFov = (mm, aspect = 16 / 9) => 2 * Math.atan((aspect < 1 ? 18 : 12) / mm) * 180 / Math.PI;
export const GRADES = {
  none: { label: 'As scanned', m: [1, 1, 1], lift: [0, 0, 0], sat: 1, con: 1 },
  tealOrange: { label: 'Teal & orange (blockbuster)', m: [1.06, 1.0, 0.94], lift: [0, 0.02, 0.05], sat: 1.15, con: 1.1, split: 1 },
  warmFilm: { label: 'Warm film', m: [1.08, 1.02, 0.9], lift: [0.03, 0.02, 0], sat: 0.95, con: 1.05 },
  coldNight: { label: 'Cold night', m: [0.88, 0.97, 1.12], lift: [0, 0.01, 0.04], sat: 0.85, con: 1.12 },
  vivid: { label: 'Vivid (car review)', m: [1, 1, 1], lift: [0, 0, 0], sat: 1.3, con: 1.12 },
  bw: { label: 'Black & white', m: [1, 1, 1], lift: [0, 0, 0], sat: 0, con: 1.2 },
  dream: { label: 'Dreamy pastel', m: [1.04, 1.0, 1.06], lift: [0.06, 0.05, 0.07], sat: 0.8, con: 0.9 },
};

/** Beats from the song: energy jumps (onsets), at least 0.22 s apart. Times in seconds. */
export function findBeats(samples, rate, { hop = 512, minGap = 0.22, sensitivity = 1.4 } = {}) {
  const n = Math.floor(samples.length / hop), env = new Float32Array(n);
  for (let k = 0; k < n; k++) { let e = 0; for (let i = k * hop; i < (k + 1) * hop; i++) e += samples[i] * samples[i]; env[k] = Math.sqrt(e / hop); }
  const flux = new Float32Array(n); for (let k = 1; k < n; k++) flux[k] = Math.max(0, env[k] - env[k - 1]);
  const beats = [], win = Math.round(0.5 * rate / hop);
  let last = -1e9;
  for (let k = 1; k < n - 1; k++) {
    let s = 0, c = 0; for (let j = Math.max(0, k - win); j < Math.min(n, k + win); j++) { s += flux[j]; c++; }
    const thr = (s / c) * sensitivity + 1e-4, t = k * hop / rate;
    if (flux[k] > thr && flux[k] >= flux[k - 1] && flux[k] >= flux[k + 1] && t - last >= minGap) { beats.push(+t.toFixed(3)); last = t; }
  }
  return beats;
}
/** How strongly a beat is hitting at time t (1 on the beat, fading over `decay` s). */
export function beatPulse(beats, t, decay = 0.18) {
  let lo = 0, hi = beats.length - 1, j = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (beats[m] <= t) { j = m; lo = m + 1; } else hi = m - 1; }
  if (j < 0) return 0;
  return Math.exp(-(t - beats[j]) / decay);
}

const POST_FRAG = `
precision highp float;
uniform sampler2D src; uniform vec2 res; uniform float time, grain, vignette, fringe, glow, flash, fade, fisheye, letter;
uniform vec3 gm, lift; uniform float sat, con, split;
varying vec2 vUv;
float rnd(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + time * 37.0) * 43758.5453); }
vec3 sampleAt(vec2 uv){
  vec2 c = uv - 0.5;
  if (fisheye > 0.0) { float r = length(c * vec2(res.x/res.y, 1.0)); c *= 1.0 + fisheye * r * r * 1.4; c /= 1.0 + fisheye * 0.35; }
  vec2 u = c + 0.5;
  vec2 d = c * fringe * 0.012;
  return vec3(texture2D(src, u + d).r, texture2D(src, u).g, texture2D(src, u - d).b);
}
void main(){
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);   // rows top to bottom in the read-back
  vec3 col = sampleAt(uv);
  if (glow > 0.0) {   // a soft bloom from the bright parts
    vec3 b = vec3(0.0); float w = 0.0;
    for (int i = -3; i <= 3; i++) for (int j = -3; j <= 3; j++) { vec2 o = vec2(float(i), float(j)) * 3.0 / res; vec3 s = sampleAt(uv + o); float k = 1.0 / (1.0 + float(i*i + j*j)); b += max(s - 0.6, 0.0) * k; w += k; }
    col += b / w * glow * 4.0;
  }
  col = col * gm + lift;
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  if (split > 0.0) { col = mix(col, col * vec3(0.85, 1.0, 1.12), (1.0 - smoothstep(0.2, 0.55, l)) * 0.35); col = mix(col, col * vec3(1.12, 1.0, 0.86), smoothstep(0.5, 0.9, l) * 0.35); }
  col = mix(vec3(l), col, sat);
  col = (col - 0.5) * con + 0.5;
  vec2 c = uv - 0.5; col *= 1.0 - vignette * smoothstep(0.35, 0.85, length(c * vec2(res.x/res.y, 1.0) * 0.9));
  col += (rnd(uv * res) - 0.5) * grain * 0.12;
  col += flash * 0.35;
  col *= fade;
  if (letter > 0.0 && abs(c.y) > 0.5 * (res.x / res.y) / letter) col = vec3(0.0);
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;
const POST_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

/**
 * opts: renderer, scene, camera, controls, format, lens ('keys' | mm | 'fisheye'), move ('none'|'dollyZoom'|'pushIn'|'handheld'),
 * look: { grade, grain, vignette, fringe, glow, letterbox }, beatZoom, beatFlash, speed, fadeIn, fadeOut,
 * seconds, fps, path(time) → camera state, audioFile, onProgress, signal, still (render one frame only → ImageData)
 */
function isAncestor(a, b) { for (let p = b.parent; p; p = p.parent) if (p === a) return true; return false; }

export async function recordCinematic(opts) {
  const { renderer, scene, camera, controls = null, format = 'youtube', lens = 'keys', move = 'none', look = {}, beatZoom = false, beatFlash = false,
    speed = 1, fadeIn = 0.6, fadeOut = 0.8, seconds = 20, fps = 30, path = null, audioFile = null, onProgress = null, signal = {}, still = null,
    keepPath = false, overlay = null } = opts;
  const F = FORMATS[format] || FORMATS.youtube, W = F.w, H = F.h, aspect = W / H;
  const grade = GRADES[look.grade] || GRADES.none;
  // the song: its beats drive punches and flashes
  let beats = [], audio = null;
  if (audioFile && (beatZoom || beatFlash || !still)) {
    try {
      const ctx = new OfflineAudioContext(1, 44100, 44100), buf = await ctx.decodeAudioData(await audioFile.arrayBuffer());
      const ch = buf.getChannelData(0); beats = findBeats(ch, buf.sampleRate);
    } catch { beats = []; }
  }
  if (audioFile && !still) audio = await encodeAudio(audioFile, seconds);
  const frames = still ? 1 : Math.max(1, Math.round(seconds * fps));
  let ve = null, chunks = [], encErr = null, codec = null;
  if (!still) {
    const pc = await pickVideoCodec(W, H, fps, Math.round(W * H * fps * 0.09));
    codec = pc.id;
    ve = new VideoEncoder({ output: (c) => { const d = new Uint8Array(c.byteLength); c.copyTo(d); chunks.push({ data: d, timestampUs: c.timestamp, key: c.type === 'key' }); }, error: (e) => { encErr = e; } });
    ve.configure(pc.cfg);
  }
  const sceneRT = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType });
  const outRT = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType, depthBuffer: false });
  const quad = new THREE.Scene(), qcam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const U = { src: { value: sceneRT.texture }, res: { value: new THREE.Vector2(W, H) }, time: { value: 0 }, grain: { value: +look.grain || 0 }, vignette: { value: +look.vignette || 0 }, fringe: { value: +look.fringe || 0 }, glow: { value: +look.glow || 0 },
    flash: { value: 0 }, fade: { value: 1 }, fisheye: { value: lens === 'fisheye' ? 0.55 : 0 }, letter: { value: look.letterbox ? (F.letterbox || 2.39) : (F.letterbox || 0) },
    gm: { value: new THREE.Vector3(...grade.m) }, lift: { value: new THREE.Vector3(...grade.lift) }, sat: { value: grade.sat }, con: { value: grade.con }, split: { value: grade.split || 0 } };
  const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: POST_VERT, fragmentShader: POST_FRAG, depthTest: false, depthWrite: false });
  quad.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  const pixels = new Uint8Array(W * H * 4);
  // Studio helpers come out of the scene while filming. Hiding isn't enough:
  // the move/rotate gizmo switches itself back on every frame.
  const hidden = [];
  const isHelper = (o) => o.isGridHelper || o.isAxesHelper || o.type === 'GridHelper' || o.type === 'AxesHelper' || o.isTransformControlsRoot || o.type === 'TransformControlsGizmo' || o.type === 'TransformControlsPlane' || (keepPath ? /gizmo|helper|guide|marker/i : /gizmo|helper|guide|marker|fumoca-camera-path/i).test(o.name || '');
  scene.traverse(o => { if (o !== scene && o.parent && isHelper(o) && !hidden.some(h => h.o === o || isAncestor(h.o, o))) hidden.push({ o: o.type === 'TransformControlsGizmo' && o.parent !== scene ? o.parent : o }); });
  for (const h of hidden) { h.parent = h.o.parent; h.parent?.remove(h.o); }
  const saved = { p: camera.position.clone(), q: camera.quaternion.clone(), fov: camera.fov, aspect: camera.aspect, t: controls?.target?.clone?.() };
  const spark = scene.getObjectByName?.('fumoca-spark-renderer');
  const target = new THREE.Vector3(), start = { p: null, t: null };
  // the lens: a fixed focal length, or the keyframes' own
  const lensFov = lens === 'keys' ? null : lens === 'fisheye' ? 118 : focalToFov(+lens, aspect);
  let result = null, oc = null, octx = null;
  window._fumocaFilming = (window._fumocaFilming || 0) + 1;   // smooth view and guides stand down while filming
  try {
    for (let f = 0; f < frames; f++) {
      if (signal.cancelled) throw new Error('Cancelled.');
      if (encErr) throw encErr;
      const t = still ? (still.time || 0) : f / fps;          // video time
      const pt = t * speed;                                    // where on the path (slow-mo < 1 < fast)
      const pose = path ? path(pt) : null;
      if (pose?.position) { camera.position.set(...pose.position); if (pose.target) target.set(...pose.target); else target.copy(camera.position).add(new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)); }
      else if (controls?.target) target.copy(controls.target);
      if (!start.p) { start.p = camera.position.clone(); start.t = target.clone(); }
      let fov = lensFov ?? (pose?.fov || saved.fov);
      const u = seconds > 0 ? Math.min(1, t / seconds) : 0, dist0 = start.p.distanceTo(start.t);
      // camera moves on top of the path
      if (move === 'dollyZoom') {
        // the subject stays the same size while the room stretches out behind it: the camera moves in as the lens
        // widens (moving in keeps it inside rooms and cars; pulling back would go through the walls)
        const f0 = Math.min(fov, 60), f1 = Math.min(105, f0 * 1.9), fz = f0 + (f1 - f0) * (u * u * (3 - 2 * u));
        const k = Math.tan(f0 * Math.PI / 360) / Math.tan(fz * Math.PI / 360);
        const d0 = camera.position.distanceTo(target), dir = camera.position.clone().sub(target).normalize(); camera.position.copy(target).addScaledVector(dir, d0 * k); fov = fz;
      } else if (move === 'pushIn') {
        const dir = camera.position.clone().sub(target), d = dir.length(); camera.position.copy(target).addScaledVector(dir.normalize(), d * (1 - 0.35 * (u * u * (3 - 2 * u))));
      }
      camera.lookAt(target);
      if (move === 'handheld') {   // a small, breathing shake
        const s = dist0 * 0.004;
        camera.position.x += Math.sin(t * 1.7) * s + Math.sin(t * 4.3) * s * 0.4; camera.position.y += Math.sin(t * 2.3 + 1) * s * 0.8;
        camera.rotateZ(Math.sin(t * 1.1) * 0.006); camera.rotateX(Math.sin(t * 2.9) * 0.004);
      }
      const pulse = beats.length ? beatPulse(beats, t) : 0;
      if (beatZoom) fov *= 1 - 0.07 * pulse;
      camera.fov = fov; camera.aspect = aspect; camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
      U.time.value = t; U.flash.value = beatFlash ? pulse * 0.9 : 0;
      U.fade.value = still ? 1 : Math.min(1, fadeIn > 0 ? t / fadeIn : 1, fadeOut > 0 ? (seconds - t) / fadeOut : 1);
      if (spark?.update) { try { await spark.update({ scene, camera }); } catch { /* sorts as it draws */ } }
      window.dispatchEvent(new CustomEvent('fumoca:render360Frame', { detail: { time: t } }));
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(sceneRT); renderer.clear(); renderer.render(scene, camera);
      renderer.setRenderTarget(outRT); renderer.render(quad, qcam);
      readTargetPixels(renderer, outRT, W, H, pixels);
      renderer.setRenderTarget(prev);
      if (still) { result = new ImageData(new Uint8ClampedArray(pixels), W, H); break; }
      let frame;
      if (overlay) {   // titles and counters drawn on top of the picture
        if (!oc) { oc = new OffscreenCanvas(W, H); octx = oc.getContext('2d'); }
        octx.putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.length), W, H), 0, 0);
        overlay(octx, t, W, H);
        frame = new VideoFrame(oc, { timestamp: Math.round(t * 1e6), duration: Math.round(1e6 / fps) });
      } else frame = new VideoFrame(pixels, { format: 'RGBA', codedWidth: W, codedHeight: H, timestamp: Math.round(t * 1e6), duration: Math.round(1e6 / fps) });
      ve.encode(frame, { keyFrame: f % (fps * 2) === 0 }); frame.close();
      while (ve.encodeQueueSize > 4) await new Promise(r => setTimeout(r, 5));
      onProgress?.(f + 1, frames);
      if (f % 3 === 2) await new Promise(r => setTimeout(r, 0));
    }
    if (ve) await ve.flush();
  } finally {
    window._fumocaFilming = Math.max(0, (window._fumocaFilming || 1) - 1);
    try { ve?.close(); } catch { /* closed */ }
    for (const h of hidden) if (h.parent && !h.o.parent) h.parent.add(h.o);
    camera.position.copy(saved.p); camera.quaternion.copy(saved.q); camera.fov = saved.fov; camera.aspect = saved.aspect; camera.updateProjectionMatrix();
    if (saved.t && controls?.target) { controls.target.copy(saved.t); controls.update?.(); }
    sceneRT.dispose(); outRT.dispose(); mat.dispose();
  }
  if (still) return { image: result, beats };
  if (encErr) throw encErr;
  const blob = writeWebm({ video: { codec, width: W, height: H, chunks }, audio, spherical: false, durationMs: seconds * 1000, app: 'Fumoca' });
  return { blob, width: W, height: H, frames, seconds, beats: beats.length, audio: !!audio };
}

// ── Studio panel ──
export function mountCinematic(host) {
  if (!host) return null;
  const opt = (o) => Object.entries(o).map(([k, v]) => `<option value="${k}">${typeof v === 'string' ? v : v.label}</option>`).join('');
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'cineSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🎬 Cinematic video (YouTube, Shorts, TikTok)</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">Film your scene like a music video or a car review: choose the format, the lens, a camera move, the look, and time it to your song — zooms and flashes land on the beat. Follows your camera keyframes (timeline below), or drifts in a gentle arc from where you're looking.</div>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Format</span></div><select id="cnFormat" style="width:100%">${opt(FORMATS)}</select>
      <div class="ctrl-row"><span class="ctrl-label">Lens</span></div><select id="cnLens" style="width:100%">${['35', '50', '24', 'keys', '85', '135', '14', 'fisheye'].map(k => `<option value="${k}"${k === '35' ? ' selected' : ''}>${LENSES[k]}${k === '35' ? ' (clean, no stretch)' : ''}</option>`).join('')}</select>
      <div class="ctrl-row"><span class="ctrl-label">Camera move (on top of the path)</span></div>
      <select id="cnMove" style="width:100%"><option value="none">Just the path</option><option value="pushIn">Slow push in</option><option value="dollyZoom">Dolly zoom (Vertigo: the room stretches)</option><option value="handheld">Handheld (a little life)</option></select>
      <div class="ctrl-row"><span class="ctrl-label">Look</span></div><select id="cnGrade" style="width:100%">${opt(GRADES)}</select>
      <div class="ctrl-row"><span class="ctrl-label">Film grain</span><span class="ctrl-val" id="cnGrainV">0%</span></div><input type="range" id="cnGrain" min="0" max="100" value="0" style="width:100%">
      <div class="ctrl-row"><span class="ctrl-label">Vignette</span><span class="ctrl-val" id="cnVigV">0%</span></div><input type="range" id="cnVig" min="0" max="100" value="0" style="width:100%">
      <div class="ctrl-row"><span class="ctrl-label">Glow</span><span class="ctrl-val" id="cnGlowV">0%</span></div><input type="range" id="cnGlow" min="0" max="100" value="0" style="width:100%">
      <div class="ctrl-row"><span class="ctrl-label">Colour fringe (lens edge)</span><span class="ctrl-val" id="cnFrV">0%</span></div><input type="range" id="cnFr" min="0" max="100" value="0" style="width:100%">
      <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px"><input type="checkbox" id="cnLetter"> Cinema bars (2.39:1)</label>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Song (optional)</span></div>
      <div style="display:flex;gap:6px"><button type="button" class="ac-btn" id="cnAudio" style="flex:2">🎵 Choose audio</button><button type="button" class="ac-btn" id="cnAudioX" style="flex:1" disabled>✕</button></div>
      <input type="file" id="cnAudioFile" accept="audio/*,video/mp4" style="display:none"><div class="hint" id="cnAudioName"></div>
      <label style="display:flex;gap:6px;align-items:center;font-size:11px"><input type="checkbox" id="cnBeatZoom" checked> Zoom punch on the beat</label>
      <label style="display:flex;gap:6px;align-items:center;font-size:11px"><input type="checkbox" id="cnBeatFlash"> Flash on the beat</label>
      <div class="ctrl-row"><span class="ctrl-label">Speed</span><span class="ctrl-val" id="cnSpeedV">1×</span></div>
      <select id="cnSpeed" style="width:100%"><option value="0.5">0.5× slow motion</option><option value="0.75">0.75×</option><option value="1" selected>1× real time</option><option value="1.5">1.5×</option><option value="2">2× fast</option></select>
      <div class="ctrl-row"><span class="ctrl-label">Length</span><span class="ctrl-val" id="cnLenV"></span></div>
      <select id="cnLen" style="width:100%"><option value="keys">Along my camera keyframes</option><option value="song">As long as the song</option><option value="15">15 s</option><option value="30">30 s</option><option value="60">60 s</option></select>
      <select id="cnFps" style="width:100%;margin-top:4px"><option value="30">30 frames a second</option><option value="60">60 (smooth, slower to make)</option><option value="24">24 (film)</option></select>
      <div style="display:flex;gap:6px;margin-top:8px"><button type="button" class="ac-btn" id="cnStill" style="flex:1">📷 Preview the look</button><button type="button" class="ac-btn lime" id="cnGo" style="flex:2">● Make the video</button><button type="button" class="ac-btn" id="cnStop" style="flex:1" disabled>Stop</button></div>
      <canvas id="cnPreview" style="width:100%;margin-top:6px;border-radius:8px;display:none;background:#000"></canvas>
      <div style="height:6px;border-radius:3px;background:var(--surface2);margin-top:8px;overflow:hidden"><div id="cnBar" style="height:100%;width:0;background:#c8ff00"></div></div>
      <div class="hint" id="cnInfo"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s), info = (m) => { q('#cnInfo').textContent = m; };
  for (const [id, v] of [['cnGrain', 'cnGrainV'], ['cnVig', 'cnVigV'], ['cnGlow', 'cnGlowV'], ['cnFr', 'cnFrV']]) q('#' + id).addEventListener('input', () => { q('#' + v).textContent = q('#' + id).value + '%'; });
  let audioFile = null, songSeconds = 0, job = null;
  const span = () => window.Fumoca4D?.timelineSpan?.() || null;
  const lenText = () => { const s = span(), v = q('#cnLen').value, sp = +q('#cnSpeed').value; q('#cnLenV').textContent = v === 'keys' ? (s ? `${((s.end - s.start) / sp).toFixed(1)} s` : 'no keyframes: 20 s gentle arc') : v === 'song' ? (songSeconds ? `${songSeconds.toFixed(1)} s` : 'choose a song') : `${v} s`; q('#cnSpeedV').textContent = sp + '×'; };
  q('#cnLen').addEventListener('change', lenText); q('#cnSpeed').addEventListener('change', lenText); sec.addEventListener('pointerenter', lenText);
  q('#cnAudio').addEventListener('click', () => q('#cnAudioFile').click());
  q('#cnAudioFile').addEventListener('change', async () => {
    audioFile = q('#cnAudioFile').files?.[0] || null; q('#cnAudioX').disabled = !audioFile; q('#cnAudioName').textContent = audioFile ? `🎵 ${audioFile.name}` : ''; songSeconds = 0;
    if (audioFile) { try { const a = new Audio(URL.createObjectURL(audioFile)); await new Promise((r) => { a.onloadedmetadata = r; a.onerror = r; }); songSeconds = a.duration || 0; } catch { /* unknown */ } }
    lenText();
  });
  q('#cnAudioX').addEventListener('click', () => { audioFile = null; songSeconds = 0; q('#cnAudioFile').value = ''; q('#cnAudioName').textContent = ''; q('#cnAudioX').disabled = true; lenText(); });
  q('#cnStop').addEventListener('click', () => { if (job) job.cancelled = true; });
  function settings() {
    const renderer = window.renderer, scene = window.scene, camera = window.camera, controls = window.controls;
    const s = span(), mode = q('#cnLen').value, sp = +q('#cnSpeed').value;
    let path = null, seconds;
    if (s) path = (pt) => window.Fumoca4D.cameraAt(s.start + Math.min(pt, s.end - s.start));
    if (mode === 'keys') seconds = s ? (s.end - s.start) / sp : 20;
    else if (mode === 'song') seconds = songSeconds || 20;
    else seconds = +mode;
    if (!path) {   // a slow orbit round what you're looking at
      // from the scene's start view (📍 Start here) if there is one, else from where you're looking
      const sv = window.FumocaStartView?.get?.(), cp = sv ? new THREE.Vector3(...sv.position) : camera.position.clone();
      const c = sv ? new THREE.Vector3(...sv.target) : (controls?.target?.clone?.() || new THREE.Vector3()), r = cp.distanceTo(c), h = cp.y - c.y, a0 = Math.atan2(cp.x - c.x, cp.z - c.z), flat = Math.sqrt(Math.max(1e-9, r * r - h * h)), total = seconds * sp;
      // a gentle arc around where you're looking from (a full circle would leave rooms through their walls)
      path = (pt) => { const a = a0 + (pt / total - 0.5) * Math.PI * 0.35; return { position: [c.x + Math.sin(a) * flat, c.y + h, c.z + Math.cos(a) * flat], target: [c.x, c.y, c.z] }; };
    }
    return { renderer, scene, camera, controls, path, seconds, speed: sp, format: q('#cnFormat').value, lens: q('#cnLens').value, move: q('#cnMove').value,
      look: { grade: q('#cnGrade').value, grain: +q('#cnGrain').value / 100, vignette: +q('#cnVig').value / 100, glow: +q('#cnGlow').value / 100, fringe: +q('#cnFr').value / 100, letterbox: q('#cnLetter').checked },
      beatZoom: q('#cnBeatZoom').checked, beatFlash: q('#cnBeatFlash').checked, fps: +q('#cnFps').value, audioFile };
  }
  q('#cnStill').addEventListener('click', async () => {
    const st = settings(); if (!st.renderer || !st.scene) return info('Open a scan first.');
    info('Rendering a preview frame…');
    try {
      const r = await recordCinematic({ ...st, still: { time: st.seconds * 0.4 } });
      const cv = q('#cnPreview'); cv.width = r.image.width; cv.height = r.image.height; cv.getContext('2d').putImageData(r.image, 0, 0); cv.style.display = 'block';
      info(`Preview at 40% of the video${st.audioFile ? ` · ${r.beats.length} beats found in the song` : ''}.`);
    } catch (e) { info('Could not preview: ' + (e.message || e)); }
  });
  q('#cnGo').addEventListener('click', async () => {
    const st = settings(); if (!st.renderer || !st.scene) return info('Open a scan first.');
    job = { cancelled: false }; q('#cnGo').disabled = true; q('#cnStop').disabled = false; const t0 = performance.now();
    try {
      info('Preparing…');
      const r = await recordCinematic({ ...st, signal: job, onProgress: (d, n) => { q('#cnBar').style.width = (d / n * 100).toFixed(1) + '%'; const el = (performance.now() - t0) / 1000, left = el / d * (n - d); info(`Frame ${d} of ${n} — about ${left < 90 ? Math.round(left) + ' s' : Math.round(left / 60) + ' min'} left. Keep this tab open.`); } });
      const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob); a.download = `fumoca-${st.format}-${r.width}x${r.height}.webm`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      window._fumocaLastCinematic = r;
      info(`Done: ${r.seconds.toFixed(1)} s, ${r.width}×${r.height}${r.audio ? `, with the song (${r.beats} beats)` : ''}, ${(r.blob.size / 1e6).toFixed(1)} MB. Upload it to YouTube, Shorts, TikTok or Instagram as it is.`);
    } catch (e) { info(e.message === 'Cancelled.' ? 'Stopped.' : 'Could not make it: ' + (e.message || e)); }
    finally { job = null; q('#cnGo').disabled = false; q('#cnStop').disabled = true; }
  });
  lenText();
  window.FumocaCinematic = { record: recordCinematic, findBeats };
  return sec;
}
