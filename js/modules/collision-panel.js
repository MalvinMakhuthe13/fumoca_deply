/**
 * Studio "Solid" tab: make the scan solid so the camera stops at walls,
 * visitors can walk around, balls bounce off it and press buttons.
 * The method follows how SuperSplat / splat-transform make splats solid
 * (density voxels → clean up → fill outside / floor → carve where you can go).
 */
import * as THREE from 'three';
import { normalizeCollision, CollisionPlay, splatSource, buildShellAsync } from './collision-play.js';
import { readRest } from './splat-rig-driver.js';

export function mountCollisionPanel(container, { onStatus } = {}) {
  if (!container) return null;
  container.innerHTML = `
    <div class="section">
      <div class="sec-head"><span class="sec-label">Make it solid (collision)</span><span class="sec-badge">NEW</span></div>
      <div class="sec-body" style="padding:10px">
        <div class="hint">A splat is a cloud: the camera and objects pass straight through it. This builds an invisible solid shell from the scan, so the camera stops at walls, visitors can walk around, and balls bounce off it.</div>
        <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">What is it?</span></div>
        <select id="clMode" style="width:100%">
          <option value="object">A product or object (solid all through)</option>
          <option value="room">A room or inside (walk around in it)</option>
          <option value="outdoor">Outdoors (ground and open sky)</option>
        </select>
        <div class="btn-grid col2" style="margin-top:8px">
          <button type="button" class="ac-btn full" id="clLevel" title="Sets the floor flat on the grid (same as Sit flat)">⊥ Level it</button>
          <button type="button" class="ac-btn full" id="clFlip" title="Turns the whole scan over (Undo puts it back). Up must be up for walking and balls">↕ Flip upside down</button>
        </div>
        <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">Detail</span><span class="ctrl-val" id="clDetailVal">1.0×</span></div>
        <input type="range" id="clDetail" min="0.4" max="2.5" step="0.1" value="1" style="width:100%" title="Smaller voxels follow the shape more closely but take longer">
        <div class="ctrl-row"><span class="ctrl-label">How solid</span><span class="ctrl-val" id="clSolidVal">50%</span></div>
        <input type="range" id="clSolid" min="0" max="1" step="0.05" value="0.5" style="width:100%" title="Higher: thin, misty parts count as solid too. Lower: only dense surfaces">
        <button type="button" class="ac-btn full" id="clSeed" style="margin-top:8px" title="Rooms: where a visitor can stand. Everything a person can't reach from here stays solid">📍 Visitors start where the camera is</button>
        <div class="hint" id="clSeedVal" style="margin-top:4px"></div>
        <button type="button" class="ac-btn lime full" id="clBuild" style="margin-top:8px">🧱 Build collision</button>
        <div class="hint" id="clInfo" style="margin-top:6px"></div>
        <button type="button" class="ac-btn full" id="clShow" style="margin-top:6px" disabled>👁 Show collision (V)</button>
        <div style="margin-top:8px;border-top:1px solid #2b313a;padding-top:8px">
          <div class="hint">Fix the walls by hand: add an invisible wall where visitors shouldn't go (a glass door, an open window, a railing), or carve a way through (a doorway the scan closed up).</div>
          <div class="btn-grid col2" style="margin-top:6px">
            <button type="button" class="ac-btn full" id="clPaintAdd" disabled>🧱 Add walls</button>
            <button type="button" class="ac-btn full" id="clPaintCut" disabled>⛏ Carve a way</button>
          </div>
          <div class="ctrl-row"><span class="ctrl-label">Brush</span><span class="ctrl-val" id="clBrushVal">3</span></div>
          <input type="range" id="clBrush" min="1" max="12" value="3" style="width:100%">
          <div style="display:flex;gap:6px;margin-top:4px"><button type="button" class="ac-btn" id="clEditUndo" style="flex:1" disabled>↶ Undo last</button><button type="button" class="ac-btn" id="clEditClear" style="flex:1" disabled>Clear hand-made</button></div>
        </div>
      </div>
    </div>
    <div class="section">
      <div class="sec-head"><span class="sec-label">Play with it</span></div>
      <div class="sec-body" style="padding:10px">
        <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="clCam" checked> Camera stops at walls and floors</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:4px"><input type="checkbox" id="clWalkOn" checked> Visitors can walk around (rooms, outdoors)</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:4px"><input type="checkbox" id="clBallsOn" checked> Visitors can throw balls (they press “press button” hotspots)</label>
        <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">Eye height</span><span class="ctrl-val" id="clEyeVal">55%</span></div>
        <input type="range" id="clEye" min="0.05" max="0.95" step="0.01" value="0.55" style="width:100%" title="Share of the scene's height">
        <div class="ctrl-row"><span class="ctrl-label">Ball size</span><span class="ctrl-val" id="clBallVal">1.0×</span></div>
        <input type="range" id="clBall" min="0.3" max="4" step="0.1" value="1" style="width:100%">
        <div class="ctrl-row"><span class="ctrl-label">Bounciness</span><span class="ctrl-val" id="clBounceVal">60%</span></div>
        <input type="range" id="clBounce" min="0" max="0.95" step="0.05" value="0.6" style="width:100%">
        <div class="btn-grid col2" style="margin-top:8px">
          <button type="button" class="ac-btn full" id="clWalk" disabled>🚶 Try walking</button>
          <button type="button" class="ac-btn full" id="clBallMode" disabled>⚽ Click to throw</button>
          <button type="button" class="ac-btn full" id="clThrow" disabled>⚽ Throw one (B)</button>
          <button type="button" class="ac-btn full" id="clClear" disabled>✕ Clear balls</button>
        </div>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:10px"><input type="checkbox" id="clOn"> Use it on the published page</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:6px" title="Even without building collision, visitors zoom right up to the scan but never through it"><input type="checkbox" id="clCamSolid" checked> Visitors' camera never goes through the scan (any scene)</label>
      </div>
    </div>`;
  const q = (s) => container.querySelector(s);
  const status = (m) => { q('#clInfo').textContent = m; onStatus?.(m); };
  let play = null, seed = null, building = false;

  const splatMesh = () => {
    const sg = window.FumocaSparkGaussian;
    const m = sg?.isEnabled?.() ? sg.getMesh?.() : null;
    if (m) return m;
    // no photoreal mesh: an anchor at the scene root (editor points are in world space)
    if (!window._fumocaCollisionAnchor && window.scene) { const g = new THREE.Group(); g.name = 'fumoca-collision-anchor'; window.scene.add(g); window._fumocaCollisionAnchor = g; }
    return window._fumocaCollisionAnchor;
  };
  const dom = () => window.renderer?.domElement || document.getElementById('fumocaWebGLCanvas') || document.getElementById('viewport');

  function settings() {
    return normalizeCollision({
      enabled: q('#clOn').checked, mode: q('#clMode').value, detail: +q('#clDetail').value, solidness: +q('#clSolid').value, seed,
      cameraStops: q('#clCam').checked, walk: q('#clWalkOn').checked, balls: q('#clBallsOn').checked,
      eye: +q('#clEye').value, ballSize: +q('#clBall').value, bounce: +q('#clBounce').value, edits,
    });
  }
  function labels() {
    q('#clDetailVal').textContent = (+q('#clDetail').value).toFixed(1) + '×';
    q('#clSolidVal').textContent = Math.round(q('#clSolid').value * 100) + '%';
    q('#clEyeVal').textContent = Math.round(q('#clEye').value * 100) + '%';
    q('#clBallVal').textContent = (+q('#clBall').value).toFixed(1) + '×';
    q('#clBounceVal').textContent = Math.round(q('#clBounce').value * 100) + '%';
    q('#clSeedVal').textContent = seed ? 'Start point set.' : (q('#clMode').value === 'object' ? '' : 'No start point yet: the middle of the scan is used.');
    q('#clSeed').style.display = q('#clMode').value === 'object' ? 'none' : '';
  }
  function changed() { labels(); if (play) { const s = settings(); Object.assign(play.s, s); play.cameraStops = s.cameraStops; } window.dispatchEvent(new CustomEvent('fumoca:collisionChange')); }
  function enable(on) { ['#clShow', '#clWalk', '#clBallMode', '#clThrow', '#clClear', '#clPaintAdd', '#clPaintCut'].forEach(id => { q(id).disabled = !on; }); q('#clWalk').disabled = !on; }
  function syncButtons() {
    q('#clShow').textContent = play?.showing ? '🙈 Hide collision (V)' : '👁 Show collision (V)';
    q('#clWalk').textContent = play?.walking ? '■ Stop walking' : '🚶 Try walking';
    q('#clBallMode').textContent = play?.ballMode ? '■ Stop throwing' : '⚽ Click to throw';
    q('#clBallMode').classList.toggle('lime', !!play?.ballMode); q('#clWalk').classList.toggle('lime', !!play?.walking);
  }
  // hand-made walls
  let edits = [], painting = null;
  const paintBtns = () => {
    q('#clPaintAdd').classList.toggle('lime', painting === 'add'); q('#clPaintCut').classList.toggle('lime', painting === 'remove');
    q('#clPaintAdd').textContent = painting === 'add' ? '■ Stop adding' : '🧱 Add walls';
    q('#clPaintCut').textContent = painting === 'remove' ? '■ Stop carving' : '⛏ Carve a way';
    q('#clEditUndo').disabled = q('#clEditClear').disabled = !edits.length;
  };
  const setPaint = (m) => {
    painting = painting === m ? null : m;
    if (painting && play) { play.setShow(true); play._flash = false; syncButtons(); window.FumocaStudioHooks?.setMode?.('orbit'); status(painting === 'add' ? 'Click on the walls / floor to build up invisible walls (drag to paint).' : 'Click on the voxels to carve them away (drag to paint).'); }
    paintBtns();
  };
  q('#clPaintAdd').addEventListener('click', () => setPaint('add'));
  q('#clPaintCut').addEventListener('click', () => setPaint('remove'));
  q('#clBrush').addEventListener('input', () => { q('#clBrushVal').textContent = q('#clBrush').value; });
  let painterDown = false, lastPaint = 0;
  const paintAt = (e) => {
    if (!painting || !play) return;
    const now = performance.now(); if (now - lastPaint < 45) return; lastPaint = now;
    const hit = play.surfaceAt(e.clientX, e.clientY); if (!hit) return;
    const r = +q('#clBrush').value, c = play.shell.cell;
    // add on the surface's near side; carve into it
    const p = hit.point.map((v, i) => v + hit.normal[i] * c * (painting === 'add' ? r * 0.6 : -r * 0.6));
    const n = play.editAt(p, painting, r);
    if (n) { edits.push({ op: painting, p, r }); changed(); paintBtns(); }
  };
  window.addEventListener('pointerdown', (e) => {
    if (!painting || e.button !== 0) return;
    const c = dom(), r = c?.getBoundingClientRect(); if (!r || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom || e.target !== c) return;
    e.preventDefault(); e.stopPropagation(); painterDown = true; window.controls && (window.controls.enabled = false); paintAt(e);
  }, true);
  window.addEventListener('pointermove', (e) => { if (painterDown) paintAt(e); }, true);
  const upPaint = () => { if (painterDown) { painterDown = false; if (window.controls) window.controls.enabled = true; } };
  window.addEventListener('pointerup', upPaint, true); window.addEventListener('blur', upPaint);
  q('#clEditUndo').addEventListener('click', () => { if (!edits.length || !play) return; edits.pop(); rebuildFromEdits(); });
  q('#clEditClear').addEventListener('click', () => { edits = []; rebuildFromEdits(); });
  async function rebuildFromEdits() { await build(); paintBtns(); changed(); }

  function stop() { play?.dispose(); play = null; window.FumocaCollision.play = null; enable(false); syncButtons(); }

  async function build() {
    if (building) return;
    const mesh = splatMesh();
    const src = splatSource(window.FumocaSparkGaussian?.isEnabled?.() ? mesh : null, readRest);
    if (!src) return status('Open a scan first.');
    building = true; q('#clBuild').disabled = true; q('#clBuild').textContent = 'Building…';
    const s = settings(), t0 = performance.now();
    status(`Making ${src.count.toLocaleString()} splats solid…`);
    try {
      // rooms: carve from where you stand (the camera), unless a start point was set
      let sd = s.seed;
      if (!sd && s.mode !== 'object' && window.camera) { mesh.updateMatrixWorld(true); const l = window.camera.position.clone().applyMatrix4(mesh.matrixWorld.clone().invert()); sd = [l.x, l.y, l.z]; }
      mesh.updateMatrixWorld(true);
      const upL = new THREE.Vector3(0, 1, 0).transformDirection(mesh.matrixWorld.clone().invert());
      const shell = await buildShellAsync(src, { mode: s.mode, detail: s.detail, solidness: s.solidness, seed: sd, up: [upL.x, upL.y, upL.z] },
        (p) => status(`Making it solid… ${Math.round(p.done / p.total * 100)}%`));
      play?.dispose();
      play = new CollisionPlay(THREE, { mesh, camera: () => window.camera, controls: () => window.controls, dom: dom(), settings: { ...s, enabled: true }, shell, onStatus: status,
        keyGate: () => document.getElementById('tab-solid')?.style.display !== 'none' && !document.getElementById('tab-solid')?.closest('[hidden]') });
      play.onChange = syncButtons;
      window.FumocaCollision.play = play;
      enable(true); syncButtons();
      status(`Solid: ${shell.solidCount.toLocaleString()} voxels of ${(shell.cell * play._localScale()).toPrecision(2)} units (${((performance.now() - t0) / 1000).toFixed(1)} s). It's invisible — balls and walls still work. 👁 Show (or V) to check it.`);
      // the shell works hidden: show it only on request (flash it briefly so you know where it is)
      play.setShow(true); syncButtons(); setTimeout(() => { if (play && play._flash) { play.setShow(false); syncButtons(); } }, 1600); play._flash = true;
      window.dispatchEvent(new CustomEvent('fumoca:collisionBuilt', { detail: { shell } }));
    } catch (e) { status(e.message || String(e)); }
    finally { building = false; q('#clBuild').disabled = false; q('#clBuild').textContent = '🧱 Rebuild collision'; }
  }

  q('#clBuild').addEventListener('click', build);
  q('#clFlip').addEventListener('click', () => { const b = document.getElementById('orientFlipBtn'); if (!b) return status('Use Transform → Flip upside down.'); b.click(); stop(); status('Turned over. Build the collision again.'); });
  q('#clLevel').addEventListener('click', async () => { const r = await window.FumocaSitFlat?.(); if (r) { stop(); changed(); status(`Levelled (turned ${r.angleDeg.toFixed(1)}°). Rebuild the collision.`); } });
  q('#clShow').addEventListener('click', () => { if (play) play._flash = false; play?.setShow(!play.showing); syncButtons(); });
  q('#clWalk').addEventListener('click', () => { if (!play) return; if (q('#clMode').value === 'object' && !play.walking) { status('Walking is for rooms and outdoor scans: set “What is it?” to A room (or Outdoors), rebuild, then walk.'); return; } play.ballMode = false; play.setWalk(!play.walking); syncButtons(); });
  q('#clBallMode').addEventListener('click', () => { if (!play) return; play.ballMode = !play.ballMode; if (play.ballMode) window.FumocaStudioHooks?.setMode?.('orbit'); syncButtons(); status(play.ballMode ? 'Click in the viewport to throw balls at that spot.' : ''); });
  q('#clThrow').addEventListener('click', () => play?.throwBall());
  q('#clClear').addEventListener('click', () => play?.clearBalls());
  q('#clSeed').addEventListener('click', () => {
    const mesh = splatMesh(); if (!mesh || !window.camera) return;
    mesh.updateMatrixWorld(true);
    const l = window.camera.position.clone().applyMatrix4(mesh.matrixWorld.clone().invert());
    seed = [l.x, l.y, l.z]; changed(); status('Start point set. Build (or rebuild) the collision.');
  });
  ['#clDetail', '#clSolid', '#clEye', '#clBall', '#clBounce'].forEach(id => q(id).addEventListener('input', changed));
  ['#clMode', '#clCam', '#clWalkOn', '#clBallsOn', '#clOn'].forEach(id => q(id).addEventListener('change', () => { if (id === '#clMode') { seed = null; enable(!!play); } changed(); }));

  const api = { get: () => (q('#clOn').checked ? settings() : (seed || play ? { ...settings(), enabled: false } : null)), build, stop, play: null };
  window.FumocaCollision = api;

  q('#clCamSolid').addEventListener('change', () => window.dispatchEvent(new CustomEvent('fumoca:collisionChange')));
  window.FumocaCameraSolid = { get: () => q('#clCamSolid').checked };
  function load() {
    stop();
    const c = normalizeCollision(window._fumocaCurrentRecord?.meta?.present?.collision || window.__FUMOCA_PRESENT__?.collision);
    q('#clOn').checked = !!c?.enabled;
    q('#clCamSolid').checked = (window._fumocaCurrentRecord?.meta?.present?.cameraSolid) !== false;
    if (c) {
      q('#clMode').value = c.mode; q('#clDetail').value = c.detail; q('#clSolid').value = c.solidness; seed = c.seed;
      q('#clCam').checked = c.cameraStops; q('#clWalkOn').checked = c.walk || c.mode === 'object'; q('#clBallsOn').checked = c.balls;
      edits = c.edits || [];
      q('#clEye').value = c.eye; q('#clBall').value = c.ballSize; q('#clBounce').value = c.bounce;
    } else { seed = null; edits = []; }
    labels(); paintBtns?.();
  }
  window.addEventListener('fumoca:fileLoaded', load);
  load();

  return api;
}
