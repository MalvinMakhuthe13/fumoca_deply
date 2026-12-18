// Interactive 360° player: drag (or turn your phone) to look around while the
// video plays. Opens any equirectangular video or photo — the files Studio's
// 360° recorder makes, or 360° footage from anywhere else.
//
// The direction ↔ picture mapping is the exact inverse of recorder-360.js:
//   recorder: lon = (u − 0.5)·2π, lat = (0.5 − v)·π,
//             d = (cos lat·sin lon, sin lat, −cos lat·cos lon)
// so the middle of the frame is straight ahead and its right quarter is to your right.
import * as THREE from 'three';

const VERT = 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const FRAG = `
precision highp float;
uniform sampler2D map; varying vec3 vDir;
const float PI = 3.141592653589793;
void main(){
  vec3 d = normalize(vDir);
  float lon = atan(d.x, -d.z), lat = asin(clamp(d.y, -1.0, 1.0));
  vec2 uv = vec2(lon / (2.0 * PI) + 0.5, 0.5 + lat / PI);   // texture rows are flipped on upload
  gl_FragColor = texture2D(map, uv);
  #include <colorspace_fragment>
}`;

/** Camera look direction for a yaw (lon) and pitch (lat), in radians — same convention as the recorder. */
export function lookDir(lon, lat) {
  return [Math.cos(lat) * Math.sin(lon), Math.sin(lat), -Math.cos(lat) * Math.cos(lon)];
}

/** Picture position (0–1) seen straight ahead for a look direction. Exported for tests. */
export function dirToUV([x, y, z]) {
  const l = Math.hypot(x, y, z) || 1;
  return [Math.atan2(x / l, -z / l) / (2 * Math.PI) + 0.5, 0.5 - Math.asin(Math.max(-1, Math.min(1, y / l))) / Math.PI];
}

const STYLE = `
.f360{position:fixed;inset:0;z-index:2147483600;background:#05070b;display:flex;flex-direction:column;font:13px system-ui,sans-serif;color:#e8ecf2}
.f360 canvas{flex:1;display:block;width:100%;min-height:0;cursor:grab;touch-action:none}
.f360 canvas:active{cursor:grabbing}
.f360-top{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;gap:10px;padding:10px 14px;background:linear-gradient(#000a,#0000)}
.f360-top b{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.f360-hint{position:absolute;left:50%;top:54px;transform:translateX(-50%);background:#000a;border:1px solid #fff2;border-radius:20px;padding:6px 14px;pointer-events:none;transition:opacity .6s}
.f360-bar{display:flex;align-items:center;gap:8px;padding:10px 14px;background:#0b0e14;border-top:1px solid #ffffff14}
.f360 button{background:#ffffff10;border:1px solid #ffffff22;color:#e8ecf2;border-radius:8px;padding:7px 10px;cursor:pointer;font:inherit}
.f360 button:hover{border-color:#c8ff00}
.f360 button.on{background:#c8ff0022;border-color:#c8ff00;color:#c8ff00}
.f360 input[type=range]{flex:1;accent-color:#c8ff00}
.f360-time{font-variant-numeric:tabular-nums;min-width:92px;text-align:center;opacity:.8}
.f360-compass{width:34px;height:34px;border-radius:50%;border:1px solid #ffffff33;position:relative;flex:none}
.f360-compass i{position:absolute;left:50%;top:3px;width:2px;height:14px;margin-left:-1px;background:#c8ff00;transform-origin:1px 14px;border-radius:2px}
`;

/**
 * Open the player. `src` is a URL, a Blob/File, or a `{ blob }` result from record360().
 * Returns a handle with close().
 */
export function open360Player(src, { title = '360° video', onClose = null, fileName = null } = {}) {
  if (!document.getElementById('f360-style')) { const st = document.createElement('style'); st.id = 'f360-style'; st.textContent = STYLE; document.head.appendChild(st); }
  const blob = src?.blob || (src instanceof Blob ? src : null);
  const url = blob ? URL.createObjectURL(blob) : String(src);
  const isImage = blob ? /^image\//.test(blob.type) : /\.(jpe?g|png|webp)(\?|$)/i.test(url);

  const root = document.createElement('div');
  root.className = 'f360'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', title);
  root.innerHTML = `
    <canvas tabindex="0" aria-label="360° view — drag or use the arrow keys to look around"></canvas>
    <div class="f360-top"><div class="f360-compass" title="Which way you're facing"><i></i></div><b></b><button type="button" data-a="dl" title="Save this video to your computer" hidden>⬇ Download</button><button type="button" data-a="full" title="Full screen (F)">⛶</button><button type="button" data-a="close" title="Close (Esc)">✕ Close</button></div>
    <div class="f360-hint">Drag to look around · scroll to zoom · arrow keys work too</div>
    <div class="f360-bar">
      <button type="button" data-a="play" title="Play / pause (space)">⏸</button>
      <span class="f360-time">0:00 / 0:00</span>
      <input type="range" data-a="seek" min="0" max="1000" value="0" aria-label="Seek">
      <button type="button" data-a="mute" title="Sound on / off (M)">🔊</button>
      <button type="button" data-a="spin" title="Slowly look around by itself">↻ Auto look</button>
      <button type="button" data-a="gyro" title="Look around by turning your phone" hidden>📱 Phone motion</button>
      <button type="button" data-a="reset" title="Face the front again (R)">⟲ Front</button>
    </div>`;
  root.querySelector('b').textContent = title;
  document.body.appendChild(root);
  // nothing else should compete for the computer while you watch: pause Studio's own drawing
  window._fumocaViewPaused = (window._fumocaViewPaused || 0) + 1;
  const $ = (s) => root.querySelector(s), btn = (a) => root.querySelector(`[data-a="${a}"]`);
  // one click from you always starts it (Chrome may not let a video start on its own)
  const bigPlay = document.createElement('button');
  bigPlay.type = 'button'; bigPlay.textContent = '▶ Play';
  bigPlay.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:5;font:700 20px system-ui;padding:16px 34px;border-radius:999px;background:#c8ff00;color:#0a0d05;border:0;cursor:pointer;display:none;box-shadow:0 8px 30px #000a';
  root.appendChild(bigPlay);
  function showPlay() { bigPlay.style.display = ''; }
  bigPlay.addEventListener('click', () => {
    bigPlay.style.display = 'none';
    if (!media) return;
    media.muted = false; btn('mute').textContent = '🔊';
    media.play().catch(() => { media.muted = true; btn('mute').textContent = '🔇'; media.play().catch(() => {}); });
  });
  if (blob) {
    btn('dl').hidden = false;
    btn('dl').addEventListener('click', () => {
      const a = document.createElement('a'); a.href = url;
      a.download = fileName || blob.name || ('fumoca-360-video' + (/mp4/.test(blob.type) ? '.mp4' : '.webm'));
      document.body.appendChild(a); a.click(); a.remove();
    });
  }
  const canvas = $('canvas');

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);

  let media, texture;
  if (isImage) {
    texture = new THREE.TextureLoader().load(url);
    for (const a of ['play', 'seek', 'mute']) btn(a).hidden = true; $('.f360-time').hidden = true;
  } else {
    media = document.createElement('video');
    Object.assign(media, { src: url, loop: true, playsInline: true, crossOrigin: 'anonymous', preload: 'auto' });
    media.setAttribute('playsinline', '');
    // on the page and (barely) visible: Chrome holds back muted videos that aren't showing anywhere
    media.style.cssText = 'position:absolute;left:0;bottom:0;width:4px;height:4px;opacity:0.02;pointer-events:none';
    root.appendChild(media);
    texture = new THREE.VideoTexture(media);
    media.play().catch(() => { media.muted = true; btn('mute').textContent = '🔇'; media.play().catch(() => { btn('play').textContent = '▶'; showPlay(); }); });
  }
  texture.colorSpace = THREE.SRGBColorSpace; texture.minFilter = THREE.LinearFilter; texture.generateMipmaps = false;
  const material = new THREE.ShaderMaterial({ uniforms: { map: { value: texture } }, vertexShader: VERT, fragmentShader: FRAG, side: THREE.BackSide, depthWrite: false });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 96, 64), material));

  // Look state (radians). Starts facing the front of the video.
  let lon = 0, lat = 0, vLon = 0, vLat = 0, spin = false, gyro = null;
  const clampLat = () => { lat = Math.max(-1.5, Math.min(1.5, lat)); };
  const look = () => { const d = lookDir(lon, lat); camera.lookAt(d[0], d[1], d[2]); $('.f360-compass i').style.transform = `rotate(${(lon * 180 / Math.PI).toFixed(1)}deg)`; };

  // Drag to look (mouse, pen and touch), with a little momentum.
  let drag = null, pinch = null;
  const perPixel = () => (camera.fov * Math.PI / 180) / Math.max(1, canvas.clientHeight);
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, t: performance.now() }; vLon = vLat = 0; spin = false; btn('spin').classList.remove('on'); hideHint(); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || pinch) return;
    const k = perPixel(), dx = e.clientX - drag.x, dy = e.clientY - drag.y, dt = Math.max(1, performance.now() - drag.t);
    lon -= dx * k; lat += dy * k; clampLat();
    vLon = -dx * k / dt * 16; vLat = dy * k / dt * 16;
    drag = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  const endDrag = () => { drag = null; };
  canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); camera.fov = Math.max(30, Math.min(100, camera.fov + e.deltaY * 0.04)); camera.updateProjectionMatrix(); hideHint(); }, { passive: false });
  canvas.addEventListener('touchstart', (e) => { if (e.touches.length === 2) pinch = { d: Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY), fov: camera.fov }; }, { passive: true });
  canvas.addEventListener('touchmove', (e) => { if (pinch && e.touches.length === 2) { const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY); camera.fov = Math.max(30, Math.min(100, pinch.fov * pinch.d / Math.max(1, d))); camera.updateProjectionMatrix(); } }, { passive: true });
  canvas.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; }, { passive: true });

  // Keyboard
  const keys = new Set();
  const onKey = (e) => {
    if (!root.isConnected) return;
    const k = e.key.toLowerCase();
    if (e.type === 'keydown') {
      if (k === 'escape') { close(); return; }
      if (k === ' ' && media) { e.preventDefault(); togglePlay(); return; }
      if (k === 'm' && media) { toggleMute(); return; }
      if (k === 'f') { full(); return; }
      if (k === 'r') { lon = lat = 0; camera.fov = 60; camera.updateProjectionMatrix(); return; }
      if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'a', 'd', 'w', 's'].includes(k)) { e.preventDefault(); keys.add(k); spin = false; hideHint(); }
    } else keys.delete(k);
  };
  window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey);

  // Controls
  const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  function togglePlay() { if (!media) return; if (media.paused) media.play(); else media.pause(); }
  function toggleMute() { if (!media) return; media.muted = !media.muted; btn('mute').textContent = media.muted ? '🔇' : '🔊'; }
  function full() { if (document.fullscreenElement) document.exitFullscreen?.(); else root.requestFullscreen?.(); }
  if (media) {
    media.addEventListener('play', () => { btn('play').textContent = '⏸'; });
    media.addEventListener('playing', () => { bigPlay.style.display = 'none'; });
    media.addEventListener('pause', () => { btn('play').textContent = '▶'; });
    btn('seek').addEventListener('input', () => { if (media.duration) media.currentTime = btn('seek').value / 1000 * media.duration; });
  }
  btn('play').addEventListener('click', togglePlay);
  btn('mute').addEventListener('click', toggleMute);
  btn('full').addEventListener('click', full);
  btn('reset').addEventListener('click', () => { lon = lat = 0; camera.fov = 60; camera.updateProjectionMatrix(); });
  btn('spin').addEventListener('click', () => { spin = !spin; btn('spin').classList.toggle('on', spin); });
  btn('close').addEventListener('click', () => close());

  // Phone motion (where the browser offers it)
  if (typeof DeviceOrientationEvent !== 'undefined' && matchMedia('(pointer: coarse)').matches) {
    btn('gyro').hidden = false;
    btn('gyro').addEventListener('click', async () => {
      if (gyro) { window.removeEventListener('deviceorientation', gyro); gyro = null; btn('gyro').classList.remove('on'); return; }
      try { if (DeviceOrientationEvent.requestPermission) { const p = await DeviceOrientationEvent.requestPermission(); if (p !== 'granted') return; } } catch { return; }
      let base = null;
      gyro = (e) => {
        if (e.alpha == null) return;
        const yaw = -e.alpha * Math.PI / 180, pitch = ((e.beta ?? 90) - 90) * Math.PI / 180;
        if (base == null) base = { yaw, lon };
        lon = base.lon + (yaw - base.yaw); lat = pitch; clampLat();
      };
      window.addEventListener('deviceorientation', gyro); btn('gyro').classList.add('on');
    });
  }

  let hintTimer = setTimeout(hideHint, 4500);
  function hideHint() { const h = $('.f360-hint'); if (h) h.style.opacity = '0'; clearTimeout(hintTimer); }

  const resize = () => { const w = canvas.clientWidth || 2, h = canvas.clientHeight || 2; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); };
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  ro?.observe(canvas); window.addEventListener('resize', resize); resize();

  let raf = 0, last = performance.now();
  const stall = { t: -1, since: performance.now(), shown: false, retried: false };
  const frame = (now) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const kk = 1.6 * dt;
    if (keys.has('arrowleft') || keys.has('a')) lon -= kk; if (keys.has('arrowright') || keys.has('d')) lon += kk;
    if (keys.has('arrowup') || keys.has('w')) lat += kk; if (keys.has('arrowdown') || keys.has('s')) lat -= kk;
    if (!drag && !gyro) { lon += vLon * dt * 3; lat += vLat * dt * 3; vLon *= 0.9; vLat *= 0.9; }
    if (spin) lon += 0.18 * dt;
    clampLat(); look();
    // stuck? (playing, but the picture hasn't moved for a while) — say so instead of sitting at 0:00
    if (media && !media.paused) {
      if (media.currentTime !== stall.t) { stall.t = media.currentTime; stall.since = now; if (stall.shown) { $('.f360-hint').style.opacity = '0'; stall.shown = false; } }
      else if (now - stall.since > 2500 && !stall.retried) {
        // stuck at the start: reload the video once and play again (a fresh start often unsticks it)
        stall.retried = true; stall.since = now;
        const at = media.currentTime; try { media.load(); media.currentTime = at; media.play().catch(() => { media.muted = true; media.play().catch(() => {}); }); } catch (_) {}
      }
      else if (now - stall.since > 5000 && !stall.shown) {
        stall.shown = true; const h = $('.f360-hint');
        h.textContent = media.videoWidth > 3000 ? 'This computer is struggling to play a 4K 360° video here. It will play on YouTube — or make a 2.5K copy to check it (360° › More settings › Size).' : 'The video is still loading — one moment…';
        h.style.opacity = '1';
        showPlay();
      }
    } else stall.since = now;
    if (media && media.duration) { $('.f360-time').textContent = `${fmt(media.currentTime)} / ${fmt(media.duration)}`; if (document.activeElement !== btn('seek')) btn('seek').value = Math.round(media.currentTime / media.duration * 1000); }
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(frame);
  canvas.focus();

  function close() {
    cancelAnimationFrame(raf); clearTimeout(hintTimer);
    window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey); window.removeEventListener('resize', resize);
    if (gyro) window.removeEventListener('deviceorientation', gyro);
    ro?.disconnect();
    if (media) { media.pause(); media.removeAttribute('src'); media.load(); }
    texture.dispose(); material.dispose(); renderer.dispose();
    if (document.fullscreenElement === root) document.exitFullscreen?.();
    root.remove();
    window._fumocaViewPaused = Math.max(0, (window._fumocaViewPaused || 1) - 1);
    if (blob) setTimeout(() => URL.revokeObjectURL(url), 1000);
    onClose?.();
  }
  const handle = { close, get view() { return { lon, lat, fov: camera.fov }; }, set view(v) { lon = v.lon ?? lon; lat = v.lat ?? lat; if (v.fov) { camera.fov = v.fov; camera.updateProjectionMatrix(); } }, media, root };
  window.FumocaPlayer360 = handle;
  return handle;
}
