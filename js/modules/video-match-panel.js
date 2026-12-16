/**
 * Studio: "🎬 Video in the scene (matched)". Load a clip of the same place,
 * line the camera up with it (the clip shows see-through over the scan), lock
 * it, and the clip is laid onto the scan with depth.
 */
import * as THREE from 'three';
import { normalizeVideoMatch, traceDepth, VideoMatchView } from './video-match.js';
import { splatSource, buildShellAsync } from './collision-play.js';
import { readRest } from './splat-rig-driver.js';

export function mountVideoMatch(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'vmSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🎬 Video in the scene (matched)</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">A clip of the same place plays <b>on</b> the scan, with depth: line the camera up with it, lock, and visitors can walk around it. (YouTube: download the clip you have the rights to and choose the file — a YouTube link itself can't be painted into 3D.)</div>
      <div style="display:flex;gap:6px;margin-top:8px">
        <input id="vmUrl" placeholder="Video link (mp4 / webm)…" style="flex:1;min-width:0;padding:6px;background:var(--surface2);border:1px solid var(--border2);border-radius:6px;color:var(--text)">
        <button type="button" class="ac-btn" id="vmPick" title="Choose a video file">📎</button>
        <input type="file" id="vmFile" accept="video/mp4,video/webm,video/quicktime" hidden>
      </div>
      <div class="hint" id="vmNote"></div>
      <div id="vmMatchUi" style="display:none;margin-top:6px">
        <div class="hint">① Move the camera until the scan lines up with the video (see-through). ② Lock.</div>
        <div class="ctrl-row"><span class="ctrl-label">See-through</span><span class="ctrl-val" id="vmSeeVal">50%</span></div>
        <input type="range" id="vmSee" min="10" max="90" value="50">
        <div class="ctrl-row"><span class="ctrl-label">Lens (field of view)</span><span class="ctrl-val" id="vmFovVal">50°</span></div>
        <input type="range" id="vmFov" min="15" max="110" value="50">
        <div class="ctrl-row"><span class="ctrl-label">Video time</span><span class="ctrl-val" id="vmTimeVal">0 s</span></div>
        <input type="range" id="vmTime" min="0" max="1000" value="0">
        <button type="button" class="ac-btn lime full" id="vmLock" style="margin-top:6px">🔒 Lock the match here</button>
      </div>
      <div id="vmLockedUi" style="display:none;margin-top:6px">
        <div class="ctrl-row"><span class="ctrl-label">Video strength</span><span class="ctrl-val" id="vmOpVal">100%</span></div>
        <input type="range" id="vmOp" min="10" max="100" value="100">
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="vmFade" checked> Fade it when looking from the side</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="vmSound"> Visitors can turn the sound on</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="vmShow" checked> Show on the published page</label>
        <div class="btn-grid col2" style="margin-top:6px">
          <button type="button" class="ac-btn full" id="vmRematch">↺ Match again</button>
          <button type="button" class="ac-btn rose full" id="vmRemove">✕ Remove</button>
        </div>
      </div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s);
  const note = (m) => { q('#vmNote').textContent = m; };
  let data = null, view = null, overlay = null, fovWas = null;

  const mesh = () => { const sg = window.FumocaSparkGaussian; return (sg?.isEnabled?.() ? sg.getMesh?.() : null) || window.S?.points || window.scene; };
  const canvas = () => window.renderer?.domElement;

  function showOverlay(url) {
    hideOverlay();
    const c = canvas(); if (!c) return;
    const v = document.createElement('video');
    Object.assign(v, { src: url, muted: true, loop: true, playsInline: true, crossOrigin: 'anonymous' });
    v.style.cssText = 'position:fixed;pointer-events:none;z-index:40;object-fit:fill;opacity:.5;outline:2px solid rgba(200,255,0,.6)';
    document.body.appendChild(v);
    const place = () => {
      if (!overlay) return;
      const r = c.getBoundingClientRect(), a = (v.videoWidth || 16) / (v.videoHeight || 9);
      // same height as the view, the video's own width, centred: the camera's vertical lens matches it
      const w = r.height * a;
      Object.assign(v.style, { left: `${r.left + (r.width - w) / 2}px`, top: `${r.top}px`, width: `${w}px`, height: `${r.height}px` });
      overlay.raf = requestAnimationFrame(place);
    };
    overlay = { v, raf: 0 };
    v.addEventListener('loadedmetadata', () => { q('#vmTime').max = Math.max(1, Math.round(v.duration * 10)); v.pause(); });
    v.play().catch(() => {}).finally(() => v.pause());
    overlay.raf = requestAnimationFrame(place);
    q('#vmMatchUi').style.display = ''; q('#vmLockedUi').style.display = 'none';
    if (window.camera) { fovWas = fovWas ?? window.camera.fov; q('#vmFov').value = Math.round(window.camera.fov); q('#vmFovVal').textContent = Math.round(window.camera.fov) + '°'; }
    window.FumocaStudioHooks?.setMode?.('orbit');
  }
  function hideOverlay() { if (overlay) { cancelAnimationFrame(overlay.raf); overlay.v.pause(); overlay.v.remove(); overlay = null; } }

  async function setUrl(url) {
    if (!url) return;
    data = { url, opacity: 1, fadeSide: true, sound: false, show: true };
    view?.dispose(); view = null;
    showOverlay(url);
    note('Line the scan up with the video, then lock.');
  }

  q('#vmPick').addEventListener('click', () => { q('#vmFile').value = ''; q('#vmFile').click(); });
  q('#vmFile').addEventListener('change', async () => {
    const f = q('#vmFile').files?.[0]; if (!f) return;
    if (f.size > 200 * 1024 * 1024) return note('That video is over 200 MB: trim it first.');
    note(`Uploading ${f.name}…`);
    let url = '', kept = false;
    try { const { default: r2 } = await import('../r2Client.js'); const res = await r2.upload(`video-match/${Date.now()}_${f.name.replace(/[^\w.-]+/g, '_')}`, f); if (res?.publicUrl) { url = res.publicUrl; kept = true; } } catch (_) {}
    if (!url) url = URL.createObjectURL(f);
    q('#vmUrl').value = kept ? url : '';
    await setUrl(url);
    if (!kept) note(`${f.name} works here for now. Sign in and choose it again so it shows on the published page.`);
  });
  q('#vmUrl').addEventListener('change', () => { const u = q('#vmUrl').value.trim(); if (/youtu\.?be/.test(u)) return note('A YouTube link can’t be painted into 3D: download the clip (if you have the rights) and choose the file with 📎.'); if (/^https?:\/\//.test(u)) setUrl(u); });
  q('#vmSee').addEventListener('input', () => { q('#vmSeeVal').textContent = q('#vmSee').value + '%'; if (overlay) overlay.v.style.opacity = q('#vmSee').value / 100; });
  q('#vmFov').addEventListener('input', () => { const f = +q('#vmFov').value; q('#vmFovVal').textContent = f + '°'; if (window.camera) { window.camera.fov = f; window.camera.updateProjectionMatrix(); } });
  q('#vmTime').addEventListener('input', () => { if (overlay) { overlay.v.currentTime = q('#vmTime').value / 10; q('#vmTimeVal').textContent = (q('#vmTime').value / 10).toFixed(1) + ' s'; } });

  q('#vmLock').addEventListener('click', async () => {
    if (!data || !overlay || !window.camera) return;
    const m = mesh(), src = splatSource(window.FumocaSparkGaussian?.isEnabled?.() ? m : null, readRest);
    if (!src) return note('Open a scan first.');
    q('#vmLock').disabled = true; note('Reading the scan’s depth…');
    try {
      const shell = await buildShellAsync(src, { mode: 'surface', detail: 1.3, solidness: 0.45, maxCells: 5_000_000 });
      m.updateMatrixWorld(true);
      const inv = m.matrixWorld.clone().invert(), cam = window.camera;
      const p = cam.position.clone().applyMatrix4(inv);
      const qL = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(inv)).multiply(cam.quaternion);
      const a = (overlay.v.videoWidth || 16) / (overlay.v.videoHeight || 9);
      data.cam = { position: [p.x, p.y, p.z].map(v => +v.toFixed(5)), quaternion: [qL.x, qL.y, qL.z, qL.w].map(v => +v.toFixed(6)), fov: cam.fov, aspect: +a.toFixed(4) };
      data.grid = traceDepth(THREE, shell, data.cam, 144);
      const hits = data.grid.depth.filter(d => d !== null).length;
      if (hits < data.grid.depth.length * 0.05) { note('The camera isn’t looking at the scan: line it up first.'); return; }
      hideOverlay();
      if (fovWas && window.camera) { window.camera.fov = fovWas; window.camera.updateProjectionMatrix(); fovWas = null; }
      build();
      q('#vmMatchUi').style.display = 'none'; q('#vmLockedUi').style.display = '';
      note('Locked: the video now plays on the scan. Orbit around to see it hold.');
      save();
    } catch (e) { note(e.message || String(e)); }
    finally { q('#vmLock').disabled = false; }
  });

  function build() {
    view?.dispose(); view = null;
    try { view = new VideoMatchView(THREE, mesh(), data, { camera: () => window.camera }); window.FumocaVideoMatch.view = view; }
    catch (e) { note(e.message); }
  }
  const patch = () => { if (!data) return; data.opacity = q('#vmOp').value / 100; data.fadeSide = q('#vmFade').checked; data.sound = q('#vmSound').checked; data.show = q('#vmShow').checked; q('#vmOpVal').textContent = q('#vmOp').value + '%'; view?.set({ opacity: data.opacity, fadeSide: data.fadeSide }); save(); };
  ['#vmOp'].forEach(id => q(id).addEventListener('input', patch));
  ['#vmFade', '#vmSound', '#vmShow'].forEach(id => q(id).addEventListener('change', patch));
  q('#vmRematch').addEventListener('click', () => { if (!data) return; view?.dispose(); view = null; showOverlay(data.url); });
  q('#vmRemove').addEventListener('click', () => { view?.dispose(); view = null; hideOverlay(); data = null; q('#vmMatchUi').style.display = q('#vmLockedUi').style.display = 'none'; q('#vmUrl').value = ''; note('Removed.'); save(); });
  function save() { window.dispatchEvent(new CustomEvent('fumoca:videoMatchChange')); }

  function load() {
    view?.dispose(); view = null; hideOverlay();
    const prev = window._fumocaPrevSceneIdentity, cur = window._fumocaSceneIdentity;
    const fresh = prev && cur && prev !== cur && !window._fumocaSceneFromUrl;
    const d = fresh ? null : normalizeVideoMatch(window._fumocaCurrentRecord?.meta?.present?.videoMatch);
    data = d && d.grid ? d : null;
    q('#vmMatchUi').style.display = 'none'; q('#vmLockedUi').style.display = data ? '' : 'none';
    if (data) {
      q('#vmUrl').value = /^https?:/.test(data.url) ? data.url : '';
      q('#vmOp').value = Math.round(data.opacity * 100); q('#vmFade').checked = data.fadeSide; q('#vmSound').checked = data.sound; q('#vmShow').checked = data.show;
      q('#vmOpVal').textContent = q('#vmOp').value + '%';
      setTimeout(build, 500);
    }
  }
  window.addEventListener('fumoca:fileLoaded', () => setTimeout(load, 400));
  const api = { get: () => (data?.grid ? normalizeVideoMatch(data) : null), view: null, setUrl, lock: () => q('#vmLock').click() };
  window.FumocaVideoMatch = api;
  return api;
}
