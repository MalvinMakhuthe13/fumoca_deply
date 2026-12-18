/**
 * Studio: "🎬 Make a reel" — the reconstruction-video looks, played live or filmed.
 *
 *  Capture story (needs a camera path):
 *    1. the scan builds up as a white point cloud around a glowing camera on a red path,
 *       new points flashing orange, the view chasing the camera; title, point count, frame counter
 *    2. the view swoops down to where the capture started while the dots swell into the real scan
 *    3. a fly-through along the capture path, in the real scan
 *
 *  Room reveal (any scan):
 *    the room starts as a faint ghost of dots, then colour spreads out from the spot you're
 *    looking at with a glittering, bubbly edge while the view drifts round; at the end it
 *    dissolves back into the dark.
 *
 * Everything is a function of time, so the live preview and the filmed video are the same.
 */
import * as THREE from 'three';
import { SplatFx } from './splat-fx.js?v=20261218-fx1';
import { recordCinematic, FORMATS } from './cinematic-recorder.js?v=20261218-start1';

const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };
const lerp = (a, b, t) => a + (b - a) * t;
const seg = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)));

function sparkMesh() { const sg = window.FumocaSparkGaussian; return sg?.isEnabled?.() ? sg.getMesh?.() : null; }

/** A reel as a function of time. Returns { pose(t) → {position,target,fov}, frame(t) → hud info, end() }. */
export function makeReel(kind, { seconds = 15, camera, controls, title = '', aspect = null } = {}) {
  const mesh = sparkMesh();
  if (!mesh) throw new Error('Switch the view to Photoreal (the real scan) first.');
  mesh.updateMatrixWorld(true);
  const M = mesh.matrixWorld, MQ = mesh.getWorldQuaternion(new THREE.Quaternion());
  const toWorld = (v) => v.clone().applyMatrix4(M);
  const box = mesh.getBoundingBox(true).clone().applyMatrix4(M), centre = box.getCenter(new THREE.Vector3()), span = box.getSize(new THREE.Vector3()).length() || 1;
  const up = new THREE.Vector3(0, 1, 0);
  const fov0 = camera.fov;

  if (kind === 'story') {
    const view = window.FumocaCameraPath?.view;
    if (!view?.d || !view.curve) throw new Error('Load or record a camera path first: Video → 3D › 🎥 Camera path › 📂 Load cameras or ⏺ Record my moves.');
    view.external = true;
    const keepLook = { ...view.d };
    view.d.build = true; view.d.glow = true; view.d.thick = true; view.d.dots = true; view.d.trail = true; view.d.animate = true;
    view.set({ ...view.d, color: keepLook.color === '#c8ff00' ? '#ff2d2d' : keepLook.color, camSize: Math.min(Math.max(keepLook.camSize || 1, 1.6), 3), show: true });
    view.external = true;
    const nPoses = view.qs.length;
    const pb = new THREE.Box3().setFromPoints(view.d.poses.map(p => toWorld(new THREE.Vector3(...p.p))));
    const pathSpan = pb.getSize(new THREE.Vector3()).length() || span, pathMid = pb.getCenter(new THREE.Vector3());
    const asp = aspect || camera.aspect || 1;
    const D = Math.max(view.size * 9, pathSpan * 0.42) * (asp < 1 ? Math.min(1.6, 1 / Math.sqrt(asp)) : 1);   // tall frames: step back so the path fits   // far enough back to see the cloud grow round the camera
    const A = 0.55, B = 0.72;   // phase ends, as parts of the reel
    // chase view: behind and above the travelling camera, along the path's direction
    const chase = (u) => {
      const pl = view.curve.getPointAt(Math.min(1, Math.max(0, u)));
      const tan = view.curve.getTangentAt(Math.min(0.999, Math.max(0.001, u))).transformDirection(M);
      tan.y *= 0.3; if (tan.lengthSq() < 1e-6) tan.set(1, 0, 0); tan.normalize();
      const p = toWorld(pl);
      // stand outside the path and a little behind the camera, looking back across it towards the
      // middle of the capture: loops round an object keep the object in frame, straight walks keep the street
      const out = p.clone().sub(pathMid); out.y = 0;
      const back = out.lengthSq() > 1e-6 ? out.normalize().multiplyScalar(0.8).addScaledVector(tan, -0.6).normalize() : tan.clone().negate();
      return { position: p.clone().addScaledVector(back, D).addScaledVector(up, D * 0.85), target: p.clone().lerp(pathMid, 0.3) };
    };
    // fly-through: where the capture camera was, looking where it looked
    const fly = (v) => {
      const { p, q } = view.poseAt(Math.min(1, Math.max(0, v)));
      const wp = toWorld(p), wq = MQ.clone().multiply(q);
      return { position: wp, target: wp.clone().add(new THREE.Vector3(0, 0, -1).applyQuaternion(wq).multiplyScalar(span * 0.08)) };
    };
    let count = 0, frameNo = 0;
    const r = {
      kind, seconds,
      pose(t) {
        const x = t / seconds;
        if (x < A) {
          const u = smooth(x / A) * 0.98 + 0.01;
          view.group.visible = true;
          count = view.showAt(u, u, { points: 1, hot: [255, 150, 40] });
          frameNo = Math.max(1, Math.round(u * nPoses));
          // average a few chase poses so the view glides instead of jerking with every step
          const c = [chase(u - 0.02), chase(u), chase(u + 0.02)];
          return { position: c[0].position.add(c[1].position).add(c[2].position).divideScalar(3), target: c[0].target.add(c[1].target).add(c[2].target).divideScalar(3), fov: 50 };
        }
        if (x < B) {
          const k = smooth(seg(x, A, B));
          view.group.visible = k < 0.6;
          count = view.showAt(1, 1.2, { points: 1 - smooth(seg(x, A + 0.04, B)), hot: null });
          frameNo = nPoses;
          const a = chase(0.99), b = fly(0.02);
          // swoop: up and over, then down into the start of the path
          const pos = a.position.clone().lerp(b.position, k).addScaledVector(up, Math.sin(k * Math.PI) * D * 0.6);
          return { position: pos, target: a.target.clone().lerp(b.target, k), fov: lerp(50, fov0, k) };
        }
        view.group.visible = false;
        count = view.showAt(1, 1.2, { points: 0, hot: null });
        return { ...fly(0.02 + smooth(seg(x, B, 1)) * 0.96), fov: fov0 };
      },
      hud(t) {
        const x = t / seconds;
        return x < B ? { title: title || 'Scan', right: 'Fumoca', points: count, counter: `${String(frameNo).padStart(3, '0')} / ${String(nPoses).padStart(3, '0')}`, top: true }
          : { badge: x < B + 0.12 ? '3D Gaussian splat' : null, badgeSub: 'Fumoca Studio' };
      },
      end() {
        view.external = false; view.set({ ...keepLook, show: true }); view.group.visible = true;
      },
    };
    return r;
  }

  // room reveal
  const fx = new SplatFx(mesh);
  if (!fx.ok) throw new Error('This scan can’t be revealed (no splats loaded yet).');
  const pathView = window.FumocaCameraPath?.view; const pathWas = pathView?.group?.visible;
  if (pathView) { pathView.external = true; pathView._buildRestore?.(); pathView.group.visible = false; }
  // the reveal spreads from where the start view looks (📍 Start here), else from where you're looking
  const sv = window.FumocaStartView?.get?.();
  const tgt = sv ? new THREE.Vector3(...sv.target) : (controls?.target?.clone?.() || centre.clone());
  const spotLocal = tgt.clone().applyMatrix4(M.clone().invert());
  fx.keysFromSpot([spotLocal.x, spotLocal.y, spotLocal.z]);
  const start = sv ? new THREE.Vector3(...sv.position) : camera.position.clone(), off = start.clone().sub(tgt);
  let count = 0;
  return {
    kind, seconds,
    pose(t) {
      const x = t / seconds;
      let p, ghost = 1;
      if (x < 0.1) p = 0;
      else if (x < 0.7) p = smooth(seg(x, 0.1, 0.7)) * 1.08;
      else if (x < 0.84) p = 1.08;
      else { p = (1 - smooth(seg(x, 0.84, 1))) * 1.08; ghost = 1 - smooth(seg(x, 0.92, 1)); }
      count = fx.apply({ p, ghost, hot: [255, 255, 255], hotSpan: 0.065, glitter: true, time: t });
      // drift: a slow turn round the spot and a gentle push in
      const ang = lerp(-0.35, 0.35, smooth(x)), push = lerp(1, 0.82, smooth(x));
      const o = off.clone().applyAxisAngle(up, ang).multiplyScalar(push);
      return { position: tgt.clone().add(o), target: tgt.clone(), fov: fov0 };
    },
    hud(t) { const x = t / seconds; return title && x > 0.12 && x < 0.6 ? { caption: title } : {}; },
    end() { fx.restore(); if (pathView) { pathView.external = false; pathView.group.visible = pathWas !== false; } },
  };
}

/** Draw the reel's labels (used for the filmed video and, as HTML, in the live preview). */
export function drawHud(ctx, h, W, H) {
  if (!h) return;
  const u = Math.min(W, H) / 1080, pad = 60 * u;
  ctx.save(); ctx.textBaseline = 'alphabetic';
  if (h.top) {
    ctx.fillStyle = 'rgba(10,10,16,0.72)'; ctx.fillRect(0, 0, W, 150 * u);
    ctx.fillStyle = '#fff'; ctx.font = `600 ${58 * u}px system-ui, -apple-system, Segoe UI, sans-serif`; ctx.fillText(h.title || '', pad, 100 * u);
    ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = `500 ${42 * u}px system-ui, sans-serif`; ctx.textAlign = 'right'; ctx.fillText(h.right || '', W - pad, 98 * u); ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(10,10,16,0.72)'; ctx.fillRect(0, H - 150 * u, W, 150 * u);
    ctx.fillStyle = '#fff'; ctx.font = `600 ${46 * u}px system-ui, sans-serif`;
    if (h.points >= 0) ctx.fillText(`${Number(h.points).toLocaleString('en-US')} points`, pad, H - 58 * u);
    ctx.fillStyle = 'rgba(255,255,255,0.7)'; ctx.textAlign = 'right'; ctx.fillText(h.counter || '', W - pad, H - 58 * u); ctx.textAlign = 'left';
  }
  if (h.badge) {
    const bw = 520 * u, bh = 120 * u, x = pad, y = H - bh - 120 * u;
    ctx.fillStyle = 'rgba(12,12,16,0.85)'; ctx.fillRect(x, y, bw, bh); ctx.fillStyle = '#ff2d2d'; ctx.fillRect(x, y, 8 * u, bh);
    ctx.fillStyle = '#fff'; ctx.font = `600 ${44 * u}px system-ui, sans-serif`; ctx.fillText(h.badge, x + 34 * u, y + 56 * u);
    ctx.fillStyle = 'rgba(255,255,255,0.6)'; ctx.font = `500 ${30 * u}px system-ui, sans-serif`; ctx.fillText(h.badgeSub || '', x + 34 * u, y + 98 * u);
  }
  if (h.caption) {
    ctx.font = `800 ${74 * u}px system-ui, sans-serif`; ctx.textAlign = 'center';
    ctx.lineWidth = 10 * u; ctx.strokeStyle = 'rgba(0,0,0,0.65)'; ctx.strokeText(h.caption, W / 2, H * 0.78);
    ctx.shadowColor = '#7CFF3A'; ctx.shadowBlur = 28 * u; ctx.fillStyle = '#eaffdf'; ctx.fillText(h.caption, W / 2, H * 0.78);
  }
  ctx.restore();
}

export function mountReelMaker(host) {
  if (!host) return null;
  // its own section in Present, next to the cinematic and 360° recorders
  const box = document.createElement('div');
  box.className = 'section'; box.id = 'reelSec';
  box.innerHTML = `
    <div class="sec-head"><span class="sec-label">✨ Scan reel (point cloud build-up, room reveal)</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
    <div class="hint">The looks from reconstruction videos, made from your scan. Capture story uses the camera path from <b>Video → 3D › 🎥 Camera path</b>.</div>
    <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Style</span>
      <select id="rlKind" style="font-size:12px;max-width:200px">
        <option value="story">Capture story</option>
        <option value="room">Room reveal</option>
      </select></div>
    <div class="hint" id="rlKindHint"></div>
    <div class="ctrl-row"><span class="ctrl-label">Title</span><input id="rlTitle" type="text" maxlength="40" placeholder="City street" style="font-size:12px;width:150px"></div>
    <div class="ctrl-row"><span class="ctrl-label">Format</span>
      <select id="rlFmt" style="font-size:12px"><option value="shorts">Reels / TikTok 9:16</option><option value="portrait">Instagram 4:5</option><option value="square">Square</option><option value="youtube">YouTube 16:9</option></select></div>
    <div class="ctrl-row"><span class="ctrl-label">Length</span><span class="ctrl-val" id="rlLenVal">15 s</span></div>
    <input type="range" id="rlLen" min="8" max="40" step="1" value="15">
    <div class="btn-grid col2" style="margin-top:6px">
      <button type="button" class="ac-btn cyan full" id="rlPlay">▶ Preview here</button>
      <button type="button" class="ac-btn full" id="rlRec">⏺ Record video</button>
    </div>
    <div class="hint" id="rlNote" style="margin-top:4px"></div>
    </div>`;
  host.appendChild(box);
  const q = (s) => box.querySelector(s), note = (m) => { q('#rlNote').textContent = m; };
  const hint = () => {
    q('#rlKindHint').textContent = q('#rlKind').value === 'room' ? 'A faint ghost of dots, then colour spreads from where you are looking with a glittering edge, then it dissolves.'
      : 'A point cloud builds up round a glowing camera on the path, turns into the real scan, then flies through.'; q('#rlNote').textContent = q('#rlKind').value === 'room' ? 'Room reveal spreads out from the point you are looking at — aim the view at the subject first.' : (window.FumocaCameraPath?.get?.() ? 'Uses your camera path.' : 'Needs a camera path: Video → 3D › 🎥 Camera path › Load cameras or Record my moves.'); };
  window.addEventListener('fumoca:cameraPathChange', hint);
  box.addEventListener('pointerenter', hint);
  q('#rlKind').addEventListener('change', hint); hint();
  q('#rlLen').addEventListener('input', () => { q('#rlLenVal').textContent = q('#rlLen').value + ' s'; });

  let live = null, busy = false;
  function stopLive() {
    if (!live) return;
    cancelAnimationFrame(live.raf); live.reel.end();
    const cam = window.camera, c = window.controls;
    cam.position.copy(live.saved.p); cam.quaternion.copy(live.saved.q); cam.fov = live.saved.fov; cam.updateProjectionMatrix();
    if (c) { c.target.copy(live.saved.t); c.enabled = live.saved.en; c.update?.(); }
    live.hud.remove(); window.removeEventListener('keydown', live.key, true);
    live = null; q('#rlPlay').textContent = '▶ Preview here';
  }
  function startLive() {
    const cam = window.camera, c = window.controls;
    let reel;
    try { reel = makeReel(q('#rlKind').value, { seconds: +q('#rlLen').value, camera: cam, controls: c, title: q('#rlTitle').value.trim() }); } catch (e) { return note(e.message || String(e)); }
    const vp = window.renderer?.domElement?.parentElement || document.body;
    const hud = document.createElement('canvas'); hud.id = 'rlHud';
    hud.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40';
    if (getComputedStyle(vp).position === 'static') vp.style.position = 'relative';
    vp.appendChild(hud);
    const saved = { p: cam.position.clone(), q: cam.quaternion.clone(), fov: cam.fov, t: c?.target?.clone?.() || new THREE.Vector3(), en: c ? c.enabled : true };
    if (c) c.enabled = false;
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); stopLive(); } };
    window.addEventListener('keydown', key, true);
    const t0 = performance.now();
    live = { reel, saved, hud, key, raf: 0 };
    q('#rlPlay').textContent = '■ Stop preview';
    note('Playing — Esc or Stop to end.');
    const step = (now) => {
      if (!live) return;
      const t = ((now - t0) / 1000) % reel.seconds;
      const ps = reel.pose(t);
      cam.position.copy(ps.position); cam.lookAt(ps.target); if (ps.fov) { cam.fov = ps.fov; cam.updateProjectionMatrix(); }
      const r = hud.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      if (hud.width !== Math.round(r.width * dpr)) { hud.width = Math.round(r.width * dpr); hud.height = Math.round(r.height * dpr); }
      const ctx = hud.getContext('2d'); ctx.clearRect(0, 0, hud.width, hud.height); drawHud(ctx, reel.hud(t), hud.width, hud.height);
      live.raf = requestAnimationFrame(step);
    };
    live.raf = requestAnimationFrame(step);
  }
  q('#rlPlay').addEventListener('click', () => { if (live) stopLive(); else startLive(); });

  q('#rlRec').addEventListener('click', async () => {
    if (busy) return;
    stopLive();
    const cam = window.camera, c = window.controls, fmt = q('#rlFmt').value, seconds = +q('#rlLen').value;
    let reel;
    const F = FORMATS[fmt] || FORMATS.shorts;
    try { reel = makeReel(q('#rlKind').value, { seconds, camera: cam, controls: c, title: q('#rlTitle').value.trim(), aspect: F.w / F.h }); } catch (e) { return note(e.message || String(e)); }
    busy = true; q('#rlRec').textContent = '⏳ Filming…';
    try {
      const r = await recordCinematic({
        renderer: window.renderer, scene: window.scene, camera: cam, controls: c, format: fmt, seconds, fps: 30,
        fadeIn: reel.kind === 'room' ? 0 : 0.3, fadeOut: reel.kind === 'room' ? 0 : 0.5, keepPath: reel.kind === 'story',
        path: (t) => { const p = reel.pose(t); return { position: p.position.toArray(), target: p.target.toArray(), fov: p.fov }; },
        overlay: (ctx, t, W, H) => drawHud(ctx, reel.hud(t), W, H),
        onProgress: (f, n) => note(`Filming… ${Math.round(f / n * 100)}%`),
      });
      const a = document.createElement('a'); a.href = URL.createObjectURL(r.blob);
      a.download = `fumoca-reel-${reel.kind}-${r.width}x${r.height}.webm`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 20000);
      window.FumocaReelLast = r;
      note(`Done — ${r.seconds} s, ${r.width}×${r.height}, downloaded.`);
    } catch (e) { note('Filming stopped: ' + (e.message || e)); }
    finally { reel.end(); busy = false; q('#rlRec').textContent = '⏺ Record video'; }
  });
  window.FumocaReel = { makeReel, play: startLive, stop: stopLive, drawHud };
  return window.FumocaReel;
}
