/** Studio: "🎥 Camera path" — show where the camera went, with a moving pyramid camera. */
import * as THREE from 'three';
import { normalizeCameraPath, parseCameraFile, CameraPathView } from './camera-path.js?v=20261218-fx2';

export function mountCameraPath(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'cpSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🎥 Camera path</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">Show the path the camera took: a line through every camera position and a big camera riding along it. Load the capture's cameras (cameras.json, transforms.json or COLMAP images.txt), or record your own moves.</div>
      <div class="btn-grid col2" style="margin-top:8px">
        <button type="button" class="ac-btn full" id="cpLoad">📂 Load cameras</button>
        <button type="button" class="ac-btn full" id="cpRec">⏺ Record my moves</button>
      </div>
      <input type="file" id="cpFile" accept=".json,.txt" hidden>
      <div class="hint" id="cpNote" style="margin-top:4px"></div>
      <div id="cpOpts" style="display:none;margin-top:6px">
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpAnim" checked> A camera travels the path</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpFr" checked> Little cameras along it</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px" title="Each part of the scan appears once a camera on the path has seen it, so the scan grows as the camera travels"><input type="checkbox" id="cpBuild" checked> <b>The scan builds up as the camera travels</b></label>
        <div class="ctrl-row" style="margin-top:2px"><span class="ctrl-label">Scan look</span>
          <select id="cpLook" style="font-size:12px"><option value="splat">Real scan</option><option value="points">Point cloud (white dots)</option></select></div>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpGlow" checked> New parts glow orange as they appear</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpThick" checked> Thick path</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpDots" checked> A dot at every camera position</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cpTrail" checked> Glowing trail behind the camera</label>
        <div class="ctrl-row" style="margin-top:4px"><span class="ctrl-label">Colour</span><span style="display:flex;gap:6px" id="cpCols">
          <button type="button" data-cpcol="#ff2d2d" title="Red" style="width:20px;height:20px;border-radius:50%;background:#ff2d2d;border:2px solid #fff;cursor:pointer"></button>
          <button type="button" data-cpcol="#c8ff00" title="Lime" style="width:20px;height:20px;border-radius:50%;background:#c8ff00;border:2px solid transparent;cursor:pointer"></button>
          <button type="button" data-cpcol="#22d3ee" title="Cyan" style="width:20px;height:20px;border-radius:50%;background:#22d3ee;border:2px solid transparent;cursor:pointer"></button>
          <button type="button" data-cpcol="#ffffff" title="White" style="width:20px;height:20px;border-radius:50%;background:#fff;border:2px solid transparent;cursor:pointer"></button>
          <input type="color" id="cpColor" value="#ff2d2d" title="Any colour" style="width:24px;height:22px;padding:0;border:0;background:none;cursor:pointer"></span></div>
        <div class="ctrl-row"><span class="ctrl-label">Camera size</span><span class="ctrl-val" id="cpSizeVal">3.0×</span></div>
        <input type="range" id="cpSize" min="0.5" max="8" step="0.25" value="3">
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
  const ui = () => ({ animate: q('#cpAnim').checked, frustums: q('#cpFr').checked, speed: +q('#cpSpd').value, show: q('#cpPub').checked,
    dots: q('#cpDots').checked, build: q('#cpBuild').checked, look: q('#cpLook').value, glow: q('#cpGlow').checked, thick: q('#cpThick').checked, trail: q('#cpTrail').checked, color: q('#cpColor').value, camSize: +q('#cpSize').value });
  const marks = () => {
    q('#cpSpdVal').textContent = (+q('#cpSpd').value).toFixed(1) + '×'; q('#cpSizeVal').textContent = (+q('#cpSize').value).toFixed(1) + '×';
    sec.querySelectorAll('[data-cpcol]').forEach(b => { b.style.borderColor = b.dataset.cpcol === q('#cpColor').value ? (b.dataset.cpcol === '#ffffff' ? '#22d3ee' : '#fff') : 'transparent'; });
  };
  const opts = () => { marks(); if (!data) return; Object.assign(data, ui()); view?.set({ ...data, show: true }); save(); };

  q('#cpLoad').addEventListener('click', () => { q('#cpFile').value = ''; q('#cpFile').click(); });
  q('#cpFile').addEventListener('change', async () => {
    const f = q('#cpFile').files?.[0]; if (!f) return;
    try {
      const poses = parseCameraFile(await f.text(), f.name);
      if (poses.length < 2) return note('No camera positions found in that file.');
      data = normalizeCameraPath({ poses, ...ui() });
      show(); save(); note(`${poses.length} camera positions loaded.`);
    } catch (e) { note('Could not read that file: ' + (e.message || e)); }
  });
  q('#cpRec').addEventListener('click', () => {
    if (rec) {   // stop
      clearInterval(rec.t); const poses = rec.poses; rec = null; q('#cpRec').textContent = '⏺ Record my moves'; q('#cpRec').classList.remove('rose');
      if (poses.length < 2) return note('Move the camera while recording.');
      data = normalizeCameraPath({ poses, ...ui() });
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
  ['#cpAnim', '#cpFr', '#cpPub', '#cpDots', '#cpTrail', '#cpBuild', '#cpLook', '#cpGlow', '#cpThick'].forEach(id => q(id).addEventListener('change', opts));
  q('#cpSpd').addEventListener('input', opts); q('#cpSize').addEventListener('input', opts); q('#cpColor').addEventListener('input', opts);
  sec.querySelectorAll('[data-cpcol]').forEach(b => b.addEventListener('click', () => { q('#cpColor').value = b.dataset.cpcol; opts(); }));
  marks();
  q('#cpFly').addEventListener('click', () => view?.fly(window.camera, window.controls));
  q('#cpDel').addEventListener('click', () => { data = null; show(); save(); note('Removed.'); });

  window.addEventListener('fumoca:fileLoaded', () => setTimeout(() => {
    const prev = window._fumocaPrevSceneIdentity, cur = window._fumocaSceneIdentity;
    const fresh = prev && cur && prev !== cur && !window._fumocaSceneFromUrl;
    data = fresh ? null : normalizeCameraPath(window._fumocaCurrentRecord?.meta?.present?.cameraPath);
    if (data) { q('#cpAnim').checked = data.animate; q('#cpFr').checked = data.frustums; q('#cpSpd').value = data.speed; q('#cpPub').checked = data.show;
      q('#cpDots').checked = data.dots; q('#cpBuild').checked = data.build; q('#cpLook').value = data.look; q('#cpGlow').checked = data.glow; q('#cpThick').checked = data.thick; q('#cpTrail').checked = data.trail; q('#cpColor').value = data.color; q('#cpSize').value = data.camSize; marks(); }
    show();
  }, 500));
  const api = { get: () => data, view: null, load: (poses) => { data = normalizeCameraPath({ poses, ...ui() }); show(); save(); } };
  window.FumocaCameraPath = api;
  return api;
}
