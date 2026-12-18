/**
 * 🛣️ Camera route — where the camera goes and what it sees, set by you and drawn in the scene.
 *
 * Each stop is a camera keyframe (the same ones as the timeline): where the camera stands and
 * what it looks at. The route is drawn in the viewport — a line where the camera travels, a
 * numbered marker at each stop and an arrow to what it looks at — so the path is always visible.
 * The 360° video (and the cinematic video) ride this route; viewers can still look around.
 *
 * Guides are named "fumoca-route-guide", so recordings leave them out of shot.
 */
import * as THREE from 'three';

const F4 = () => window.Fumoca4D;
const stops = () => (F4()?.getStates?.() || []).filter(s => s?.camera_state?.position?.length === 3)
  .map((s, i) => ({ s, i })).sort((a, b) => (+a.s.time_offset || 0) - (+b.s.time_offset || 0));

// ── the route drawn in the scene ──
let group = null, shown = true, lastKey = '';
function label(n, size) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = '#ffd24a'; x.beginPath(); x.arc(64, 64, 54, 0, Math.PI * 2); x.fill();
  x.lineWidth = 8; x.strokeStyle = '#0b0e14'; x.stroke();
  x.fillStyle = '#0b0e14'; x.font = 'bold 64px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(String(n), 64, 68);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
  sp.scale.setScalar(size); sp.renderOrder = 60; return sp;
}
function draw() {
  const scene = window.scene; if (!scene) return;
  const list = stops();
  const key = shown + '|' + list.map(({ s }) => [s.time_offset, ...s.camera_state.position, ...(s.camera_state.target || [])].map(v => (+v).toFixed(3)).join(',')).join(';');
  // while a 360° ride or recording runs, leave the scene alone (they take the guides out of shot)
  if (window._fumocaFilming) return;
  if (key === lastKey && group) return;
  lastKey = key;
  if (group) { group.parent?.remove(group); group.traverse(o => { o.geometry?.dispose?.(); o.material?.map?.dispose?.(); o.material?.dispose?.(); }); }
  group = new THREE.Group(); group.name = 'fumoca-route-guide';
  // one clean path: the older camera guides (wire cones, their own line and tags) step aside while the route shows
  try { if (list.length && F4()?.areCameraGizmosVisible?.()) F4().setCameraGizmosVisible(false); } catch (_) {}
  if (!shown || !list.length) { scene.add(group); return; }
  const P = list.map(({ s }) => new THREE.Vector3(...s.camera_state.position));
  const box = new THREE.Box3().setFromPoints(P);
  const sm = window.scene.getObjectByName('fumoca-spark-splat');
  if (sm) box.union(new THREE.Box3().setFromObject(sm));
  const span = box.getSize(new THREE.Vector3()).length() || 1, sz = span * 0.025;
  // where the camera travels (the same curve the video follows)
  if (list.length >= 2 && F4()?.cameraAt) {
    const t0 = +list[0].s.time_offset || 0, t1 = +list[list.length - 1].s.time_offset || 0, pts = [];
    for (let k = 0; k <= 200; k++) { const st = F4().cameraAt(t0 + (t1 - t0) * k / 200); if (st?.position) pts.push(new THREE.Vector3(...st.position)); }
    if (pts.length >= 2) {
      const curve = new THREE.CatmullRomCurve3(pts);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.min(600, pts.length * 2), sz * 0.12, 6, false), new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.9, depthTest: false }));
      tube.renderOrder = 58; group.add(tube);
      // little chevrons showing which way it goes
      for (let k = 1; k < 10; k++) {
        const u = k / 10, p = curve.getPointAt(u), d = curve.getTangentAt(u);
        const cone = new THREE.Mesh(new THREE.ConeGeometry(sz * 0.32, sz * 0.8, 10), new THREE.MeshBasicMaterial({ color: 0xffd24a, depthTest: false }));
        cone.position.copy(p); cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d); cone.renderOrder = 59; group.add(cone);
      }
    }
  }
  // each stop: a numbered marker and an arrow to what it looks at
  list.forEach(({ s }, n) => {
    const p = new THREE.Vector3(...s.camera_state.position);
    const lab = label(n + 1, sz * 1.6); lab.position.copy(p); group.add(lab);
    const tgt = s.camera_state.target ? new THREE.Vector3(...s.camera_state.target) : null;
    if (tgt) {
      const dir = tgt.clone().sub(p), len = Math.min(dir.length(), span * 0.2);
      if (len > 1e-6) {
        dir.normalize();
        const arrow = new THREE.ArrowHelper(dir, p, len, 0x22d3ee, sz * 0.7, sz * 0.45);
        arrow.traverse(o => { if (o.material) { o.material.depthTest = false; o.material.transparent = true; } o.renderOrder = 59; });
        arrow.name = 'fumoca-route-guide-arrow';
        group.add(arrow);
      }
    }
  });
  scene.add(group);
}

export function mountRouteBuilder(host, before = null) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'routeSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🛣️ Camera route — where it goes, what it sees</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">Stand where the camera should be and aim at what people should see, then add a stop. The route is drawn in the scene: <b style="color:#ffd24a">yellow line</b> = where the camera travels, <b style="color:#ffd24a">numbers</b> = your stops, <b style="color:#22d3ee">blue arrows</b> = what it looks at. The 360° video rides this route; viewers can still look around.</div>
      <div id="rtOld" hidden style="margin-top:8px;padding:8px;border-radius:8px;background:rgba(255,210,74,.08);border:1px solid rgba(255,210,74,.35);font-size:12px">
        <div id="rtOldTxt"></div>
        <div style="display:flex;gap:6px;margin-top:6px"><button type="button" class="ac-btn" id="rtOldRestore" style="flex:1">↩ Restore it</button><button type="button" class="ac-btn" id="rtOldDrop" style="flex:1">✕ Dismiss</button></div>
      </div>
      <button type="button" class="ac-btn lime full" id="rtAdd" style="margin-top:8px">＋ Add this view as a stop</button>
      <div id="rtList" style="margin-top:8px;display:flex;flex-direction:column;gap:6px"></div>
      <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:6px"><input type="checkbox" id="rtShow" checked> Show the route in the scene</label>
      <div class="btn-grid col2" style="margin-top:6px">
        <button type="button" class="ac-btn cyan full" id="rtRide">👁 Ride it in 360°</button>
        <button type="button" class="ac-btn full" id="rtMake">● Make the 360° video</button>
      </div>
      <div class="hint" id="rtNote" style="margin-top:4px"></div>
    </div>`;
  if (before && before.parentElement === host) host.insertBefore(sec, before); else host.appendChild(sec);
  const q = (s) => sec.querySelector(s), note = (m) => { q('#rtNote').textContent = m; };
  const fmt = (t) => `${(+t).toFixed(1)} s`;

  function render() {
    const list = stops();
    const L = q('#rtList');
    if (!list.length) { L.innerHTML = '<div class="hint">No stops yet. Frame your first view and press ＋.</div>'; }
    else {
      L.innerHTML = list.map(({ s, i }, n) => `
        <div data-i="${i}" style="display:flex;align-items:center;gap:6px;padding:6px;border-radius:8px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08)">
          <span style="flex:none;width:22px;height:22px;border-radius:50%;background:#ffd24a;color:#0b0e14;font:700 12px system-ui;display:grid;place-items:center">${n + 1}</span>
          <input data-a="name" value="" aria-label="Stop name" style="flex:1;min-width:0;font-size:12px;background:transparent;border:0;color:inherit">
          <label style="font-size:11px;opacity:.75;white-space:nowrap" title="When the camera reaches this stop">at <input data-a="time" type="number" min="0" step="0.5" style="width:52px;font-size:12px"> s</label>
          <button type="button" class="ac-btn" data-a="go" title="Go to this stop" style="padding:3px 7px">Go</button>
          <button type="button" class="ac-btn" data-a="set" title="Replace with the view you have now" style="padding:3px 7px">⟳</button>
          <button type="button" class="ac-btn" data-a="del" title="Remove this stop" style="padding:3px 7px;color:#ff8299">✕</button>
        </div>`).join('');
      list.forEach(({ s }, n) => {
        const row = L.children[n];
        row.querySelector('[data-a="name"]').value = s.step_label || `Stop ${n + 1}`;
        row.querySelector('[data-a="time"]').value = (+s.time_offset || 0).toFixed(1);
      });
      const span = (+list[list.length - 1].s.time_offset || 0) - (+list[0].s.time_offset || 0);
      L.insertAdjacentHTML('beforeend', `<div class="hint">${list.length} stop${list.length === 1 ? '' : 's'} · ${list.length >= 2 ? fmt(span) + ' route' : 'add one more stop to make a route'}</div>`);
    }
    q('#rtRide').disabled = q('#rtMake').disabled = list.length < 2;
    draw();
  }
  q('#rtList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]'); const row = e.target.closest('[data-i]'); if (!b || !row || b.tagName === 'INPUT') return;
    const i = +row.dataset.i, a = b.dataset.a;
    try {
      if (a === 'go') F4().flyToKeyframe(i);
      if (a === 'set') { const c = window.camera, ct = window.controls; await F4().updateKeyframe(i, { camera_state: { position: c.position.toArray(), target: (ct?.target || new THREE.Vector3()).toArray(), fov: c.fov } }); note('Stop updated to this view.'); }
      if (a === 'del') { await F4().removeKeyframe(i); note('Stop removed.'); }
    } catch (err) { note('Could not change the stop: ' + (err.message || err)); }
    render();
  });
  q('#rtList').addEventListener('change', async (e) => {
    const inp = e.target.closest('[data-a]'); const row = e.target.closest('[data-i]'); if (!inp || !row) return;
    const i = +row.dataset.i;
    try {
      if (inp.dataset.a === 'name') await (F4().renameKeyframe ? F4().renameKeyframe(i, inp.value) : F4().updateKeyframe(i, { step_label: inp.value }));
      if (inp.dataset.a === 'time') await F4().updateKeyframe(i, { time_offset: Math.max(0, +inp.value || 0) });
    } catch (err) { note('Could not change the stop: ' + (err.message || err)); }
    render();
  });
  // one stop at a time: a second click while the first is saving would overwrite it
  let adding = null;
  q('#rtAdd').addEventListener('click', async () => {
    if (!F4()?.captureKeyframe) return note('Open a scan first.');
    if (adding) { note('Still saving the last stop — one moment.'); return; }
    const btn = q('#rtAdd'); btn.disabled = true; btn.textContent = '⏳ Saving the stop…';
    adding = (async () => {
      try { const n = stops().length + 1; await F4().captureKeyframe(`Stop ${n}`); note(`Stop ${n} added. Move to the next spot, aim, and add again.`); }
      catch (err) { note('Could not add the stop: ' + (err.message || err)); }
    })();
    await adding; adding = null;
    btn.disabled = false; btn.textContent = '＋ Add this view as a stop';
    render();
  });
  // hidden = nothing drawn at all (the older camera guides stay off too); the camera still follows the route
  q('#rtShow').addEventListener('change', () => { shown = q('#rtShow').checked; lastKey = ''; try { F4()?.setCameraGizmosVisible?.(false); } catch (_) {} draw(); });
  const use360 = () => {
    const len = document.getElementById('r360Len'), face = document.getElementById('r360Face');
    if (len) { len.value = 'keys'; len.dispatchEvent(new Event('change')); }
    if (face) { face.value = 'camera'; face.dispatchEvent(new Event('change')); }
  };
  q('#rtRide').addEventListener('click', () => { use360(); window.FumocaRecorder360?.startPreview?.(); });
  q('#rtMake').addEventListener('click', () => { use360(); document.getElementById('r360Go')?.click(); note('Filming the route in 360° — progress is in the 360° video section below.'); document.getElementById('r360Go')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
  for (const ev of ['fumoca:4dKeyframeSaved', 'fumoca:4dKeyframesChanged', 'fumoca:4dKeyframeRemoved', 'fumoca:fileLoaded']) window.addEventListener(ev, () => setTimeout(render, 50));

  // ── A freshly opened scan file starts with a clean route ──
  // Stops are remembered per scan, so reopening a file used to bring its old route straight back.
  // Now the old route is set aside (kept in this browser) and offered back with one click.
  // Scenes opened from the saved library (not a local file) keep their route: it's part of the project.
  const STASH = 'fumoca.routeStash.';
  let stashKey = null;
  // after a file opens, the camera-stop system loads that scan's stops and then says "ready": act then
  let pending = 0;
  async function freshStart() {
    const F = F4(); if (!F?.getStates) return;
    const key = F.getSceneKey?.();
    if (!key?.startsWith('local:')) return;          // a saved project keeps its route
    const old = F.getStates().filter(st => st?.camera_state?.position?.length === 3);
    if (!old.length) { q('#rtOld').hidden = true; return; }
    try { localStorage.setItem(STASH + key, JSON.stringify(old)); } catch (_) { return; }   // can't keep it safe: leave it be
    for (let i = F.getStates().length - 1; i >= 0; i--) { try { await F.removeKeyframe(i); } catch (_) {} }
    stashKey = key;
    q('#rtOldTxt').innerHTML = `This scan had a route from before (<b>${old.length} stops</b>). It starts fresh — want the old one back?`;
    q('#rtOld').hidden = false;
    render();
  }
  window.addEventListener('fumoca:fileLoaded', () => { q('#rtOld').hidden = true; stashKey = null; pending = performance.now(); });
  window.addEventListener('fumoca:4dReady', () => { if (pending && performance.now() - pending < 60000) { pending = 0; freshStart(); } });
  q('#rtOldDrop').addEventListener('click', () => { q('#rtOld').hidden = true; });
  q('#rtOldRestore').addEventListener('click', async () => {
    const F = F4(); let old = [];
    try { old = JSON.parse(localStorage.getItem(STASH + stashKey) || '[]'); } catch (_) {}
    if (!old.length) { q('#rtOld').hidden = true; return; }
    const btn = q('#rtOldRestore'); btn.disabled = true; btn.textContent = '⏳ Restoring…';
    try {
      for (const st of old) {
        await F.captureKeyframe(st.step_label || 'Stop');
        const i = F.getStates().length - 1;
        await F.updateKeyframe(i, { camera_state: st.camera_state, time_offset: +st.time_offset || 0, step_label: st.step_label });
      }
      note(`Restored ${old.length} stops.`);
    } catch (err) { note('Could not restore the route: ' + (err.message || err)); }
    btn.disabled = false; btn.textContent = '↩ Restore it'; q('#rtOld').hidden = true; render();
  });
  // stops can change elsewhere (the timeline, or a different scan opening with its own route — or none):
  // redraw the list and the route whenever they do, so nothing from the last scan lingers
  let listKey = '';
  const stopKey = () => (F4()?.getSceneKey?.() || '') + '|' + stops().map(({ s }) => s.id + '@' + s.time_offset + ':' + (s.step_label || '')).join(',');
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    const k = stopKey();
    if (k !== listKey) { listKey = k; render(); window.dispatchEvent(new CustomEvent('fumoca:routeChanged')); } else draw();
  }, 700);
  render();
  window.FumocaRoute = { render, draw, setShown: (v) => { q('#rtShow').checked = !!v; shown = !!v; lastKey = ''; draw(); } };
  return sec;
}
