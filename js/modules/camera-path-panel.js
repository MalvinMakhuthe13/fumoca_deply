/** Studio: "🎥 Camera path" — show where the camera went, with a moving pyramid camera. */
import * as THREE from 'three';
import { normalizeCameraPath, parseCameraFile, CameraPathView } from './camera-path.js';

export function mountCameraPath(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'cpSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🎥 Camera path</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">Show the path the camera took — a line with little pyramid cameras and one travelling along it. Load the capture's cameras (cameras.json, transforms.json or COLMAP images.txt), or record your own moves.</div>
      <div class="btn-grid col2" style="margin-top:8px">
        <button type="button" class="ac-btn full" id="cpLoad">📂 Load cameras</button>
        <button type="button" class="ac-btn full" id="cpRec">⏺ Record my moves</button>
      </div>
      <input type="file" id="cpFile" accept=".json,.txt" hidden>
      <div class="hint" id="cpNote" style="margin-top:4px"></div>
      <div id="cpOpts" style="display:none;margin-top:6px">
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpAnim" checked> A camera travels the path</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpFr" checked> Little cameras along it</label>
        <div class="ctrl-row"><span class="ctrl-label">Speed</span><span class="ctrl-val" id="cpSpdVal">1.0×</span></div>
        <input type="range" id="cpSpd" min="0.2" max="4" step="0.1" value="1">
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpPub" checked> Show on the published page</label>
        <div class="btn-grid col2" style="margin-top:6px">
          <button type="button" class="ac-btn full" id="cpFly">▶ Fly along it</button>
          <button type="button" class="ac-btn rose full" id="cpDel">✕ Remove</button>
        </div>
      </div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s);
  const note = (m) => { q('#cpNote').textContent = m; };
  let data = null, view = null, rec = null;
  const mesh = () => { const sg = window.FumocaSparkGaussian; return (sg?.isEnabled?.() ? sg.getMesh?.() : null) || window.S?.points || window.scene; };

  function show() {
    view?.dispose(); view = null;
    q('#cpOpts').style.display = data ? '' : 'none';
    if (!data) return;
    view = new CameraPathView(THREE, mesh(), { ...data, show: true });
    window.FumocaCameraPath.view = view;
  }
  const save = () => window.dispatchEvent(new CustomEvent('fumoca:cameraPathChange'));
  const opts = () => { if (!data) return; data.animate = q('#cpAnim').checked; data.frustums = q('#cpFr').checked; data.speed = +q('#cpSpd').value; data.show = q('#cpPub').checked; q('#cpSpdVal').textContent = (+q('#cpSpd').value).toFixed(1) + '×'; view?.set({ ...data, show: true }); save(); };

  q('#cpLoad').addEventListener('click', () => { q('#cpFile').value = ''; q('#cpFile').click(); });
  q('#cpFile').addEventListener('change', async () => {
    const f = q('#cpFile').files?.[0]; if (!f) return;
    try {
      const poses = parseCameraFile(await f.text(), f.name);
      if (poses.length < 2) return note('No camera positions found in that file.');
      data = normalizeCameraPath({ poses, animate: q('#cpAnim').checked, frustums: q('#cpFr').checked, speed: +q('#cpSpd').value, show: q('#cpPub').checked });
      show(); save(); note(`${poses.length} camera positions loaded.`);
    } catch (e) { note('Could not read that file: ' + (e.message || e)); }
  });
  q('#cpRec').addEventListener('click', () => {
    if (rec) {   // stop
      clearInterval(rec.t); const poses = rec.poses; rec = null; q('#cpRec').textContent = '⏺ Record my moves'; q('#cpRec').classList.remove('rose');
      if (poses.length < 2) return note('Move the camera while recording.');
      data = normalizeCameraPath({ poses, animate: true, frustums: true, speed: 1, show: true });
      show(); save(); note(`Recorded ${poses.length} positions.`);
      return;
    }
    rec = { poses: [], t: 0 };
    q('#cpRec').textContent = '■ Stop recording'; q('#cpRec').classList.add('rose');
    note('Recording: orbit, zoom and pan; press Stop when done.');
    let last = null;
    rec.t = setInterval(() => {
      const cam = window.camera, m = mesh(); if (!cam || !m) return;
      m.updateMatrixWorld(true);
      const inv = m.matrixWorld.clone().invert(), p = cam.position.clone().applyMatrix4(inv);
      if (last && p.distanceTo(last) < 1e-5) return;
      const ql = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(inv)).multiply(cam.quaternion);
      rec.poses.push({ p: [p.x, p.y, p.z].map(v => +v.toFixed(5)), q: [ql.x, ql.y, ql.z, ql.w].map(v => +v.toFixed(6)) }); last = p;
      if (rec.poses.length >= 1500) q('#cpRec').click();
    }, 100);
  });
  ['#cpAnim', '#cpFr', '#cpPub'].forEach(id => q(id).addEventListener('change', opts));
  q('#cpSpd').addEventListener('input', opts);
  q('#cpFly').addEventListener('click', () => view?.fly(window.camera, window.controls));
  q('#cpDel').addEventListener('click', () => { data = null; show(); save(); note('Removed.'); });

  window.addEventListener('fumoca:fileLoaded', () => setTimeout(() => {
    const prev = window._fumocaPrevSceneIdentity, cur = window._fumocaSceneIdentity;
    const fresh = prev && cur && prev !== cur && !window._fumocaSceneFromUrl;
    data = fresh ? null : normalizeCameraPath(window._fumocaCurrentRecord?.meta?.present?.cameraPath);
    if (data) { q('#cpAnim').checked = data.animate; q('#cpFr').checked = data.frustums; q('#cpSpd').value = data.speed; q('#cpPub').checked = data.show; }
    show();
  }, 500));
  const api = { get: () => data, view: null, load: (poses) => { data = normalizeCameraPath({ poses }); show(); save(); } };
  window.FumocaCameraPath = api;
  return api;
}
