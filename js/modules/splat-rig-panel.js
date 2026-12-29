/**
 * Studio "Rig" tab: put a skeleton inside the splat, pose it, animate it.
 * Everything runs on the CPU (no AI, no server GPU). The rig and its motion
 * are saved with the NIF and play back in the public viewer.
 */
import * as THREE from 'three';
import { TEMPLATES, PRESETS_FOR, presetClip, normalizeClip, sampleClip, sampleRoot, solvePose, posedJoints, qFromEulerDeg, qIdentity, quatToEulerDeg } from './splat-rig.js';
import { SplatRigDriver, fitTemplate, looksUpsideDown, uprightFrame, poseToLocal, normalizeRigState, readRest } from './splat-rig-driver.js';
import { MotionRecorder, toRigClip } from './motion-recorder.js';

const EPS = 1e-6;
const conj = (q) => [-q[0], -q[1], -q[2], q[3]];
function rotVec(q, v) {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function mountSplatRigPanel(container, { onStatus } = {}) {
  if (!container) return null;
  container.innerHTML = `
    <div class="section" id="rigSection">
      <div class="sec-head"><span class="sec-label">Skeleton · rig</span><span class="sec-badge">CPU</span></div>
      <div class="sec-body" style="padding:10px">
        <div class="hint">Put bones inside the splat, then pose or animate it. Each splat follows the nearest bones, so arms, heads and tails bend smoothly. Needs Photoreal (Spark) on.</div>
        <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">Body type</span></div>
        <select id="rigTemplate" class="ac-select" style="width:100%">${Object.entries(TEMPLATES).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('')}</select>
        <button type="button" class="ac-btn lime full" id="rigFit" style="margin-top:6px">Add skeleton</button>
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="rigShowBones" checked> Show bones</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px" title="Some scans are saved upside down. Ticked, the head bone goes at the other end."><input type="checkbox" id="rigFlip"> Scan is upside down (refits the skeleton)</label>
      </div>
    </div>
    <div class="section" id="rigBonesSection" style="display:none">
      <div class="sec-head"><span class="sec-label">Bones</span></div>
      <div class="sec-body" style="padding:10px">
        <select id="rigBone" class="ac-select" style="width:100%"></select>
        <div class="hint" style="margin-top:6px">Place the joint where the bone starts (its pivot):</div>
        <div id="rigJoint"></div>
        <div class="hint" style="margin-top:6px">Pose (degrees):</div>
        <div id="rigPose"></div>
        <div style="display:flex;gap:6px;margin-top:6px">
          <button type="button" class="ac-btn" id="rigResetBone" style="flex:1">Reset bone</button>
          <button type="button" class="ac-btn" id="rigResetAll" style="flex:1">Reset pose</button>
        </div>
      </div>
    </div>
    <div class="section" id="rigMotionSection" style="display:none">
      <div class="sec-head"><span class="sec-label">Motion</span></div>
      <div class="sec-body" style="padding:10px">
        <div style="display:flex;gap:6px"><select id="rigPreset" class="ac-select" style="flex:1"></select><button type="button" class="ac-btn" id="rigUsePreset">Use</button></div>
        <div style="display:flex;gap:6px;margin-top:6px">
          <button type="button" class="ac-btn lime" id="rigPlay" style="flex:1">▶ Play</button>
          <button type="button" class="ac-btn" id="rigKey" style="flex:1" title="Save the current pose as a keyframe at this time">◆ Add key</button>
          <button type="button" class="ac-btn" id="rigClear" style="flex:1">Clear</button>
        </div>
        <div class="rig-act" style="margin-top:10px;padding:8px;border:1px solid #2b313a;border-radius:10px">
          <div class="ctrl-row"><span class="ctrl-label">🎬 Act it out</span><span class="ctrl-val" id="rigActTime"></span></div>
          <div class="hint">Press Record, then drag the pad (or any pose slider) the way it should move. Your timing is kept exactly: slow starts, pushes, little bounces.</div>
          <div style="display:flex;gap:6px;margin:6px 0">
            <select id="rigActWhat" class="ac-select" style="flex:1"><option value="bone">Pad moves: selected bone</option><option value="root">Pad moves: whole object</option></select>
            <label style="display:flex;gap:4px;align-items:center;font-size:11px"><input type="checkbox" id="rigActLoop" checked> Loop</label>
          </div>
          <div id="rigActPad" style="position:relative;height:150px;border-radius:10px;background:#11151a;border:1px dashed #3a414b;touch-action:none;cursor:grab;user-select:none">
            <div style="position:absolute;left:50%;top:0;bottom:0;border-left:1px solid #252b33"></div><div style="position:absolute;top:50%;left:0;right:0;border-top:1px solid #252b33"></div>
            <div id="rigActDot" style="position:absolute;width:26px;height:26px;margin:-13px 0 0 -13px;left:50%;top:50%;border-radius:50%;background:#c8ff00;box-shadow:0 0 10px #c8ff0088;pointer-events:none"></div>
            <div id="rigActCount" style="position:absolute;inset:0;display:none;align-items:center;justify-content:center;font:800 46px/1 system-ui;color:#fff;pointer-events:none"></div>
          </div>
          <button type="button" class="ac-btn full" id="rigActRec" style="margin-top:6px">● Record</button>
        </div>
        <div class="hint" style="margin-top:8px">Move the whole object (key it like a bone pose):</div>
        <div id="rigRoot"></div>
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="rigGround" checked> Ground collision — never sink through the floor</label>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Time</span><span class="ctrl-val" id="rigTimeVal">0.00 s</span></div>
        <input type="range" id="rigTime" min="0" max="2" step="0.01" value="0" style="width:100%">
        <div class="ctrl-row"><span class="ctrl-label">Length</span><span class="ctrl-val" id="rigDurVal">2.0 s</span></div>
        <input type="range" id="rigDur" min="0.4" max="12" step="0.1" value="2" style="width:100%">
        <div class="ctrl-row"><span class="ctrl-label">Speed</span><span class="ctrl-val" id="rigSpeedVal">1.0×</span></div>
        <input type="range" id="rigSpeed" min="0.1" max="3" step="0.1" value="1" style="width:100%">
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="rigAutoplay" checked> Play in the published viewer</label>
        <button type="button" class="ac-btn full" id="rigRemove" style="margin-top:8px">Remove skeleton</button>
      </div>
    </div>
    <div class="hint" id="rigStatus" role="status" style="margin:8px 10px">Load a splat to start.</div>`;

  const q = (s) => container.querySelector(s);
  const status = (m) => { q('#rigStatus').textContent = m; onStatus?.(m); };

  let rig = null, clip = null, speed = 1, autoplay = true, time = 0;
  let driver = null, overlay = null, bounds = null, selected = 0;
  const manual = {};          // bone → [ex, ey, ez] degrees (upright frame)
  let manualRoot = [0, 0, 0]; // whole-object offset (upright frame)
  let ground = true;
  let weightTimer = 0;

  const sparkMesh = () => window.FumocaSparkGaussian?.isEnabled?.() ? window.FumocaSparkGaussian.getMesh?.() : null;
  const manualPose = () => Object.fromEntries(Object.entries(manual).map(([b, e]) => [b, qFromEulerDeg(...e)]));
  const currentRoot = () => (clip ? sampleRoot(clip, time) : [0, 0, 0]).map((v, i) => v + manualRoot[i]);
  const currentPose = () => ({ ...(clip ? sampleClip(clip, time) : {}), ...manualPose(), __root: clip ? sampleRoot(clip, time) : [0, 0, 0] });

  function uprightBounds(rest, frame, keep = null) {
    const n = rest.count, step = Math.max(1, Math.floor(n / 40000));
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i += step) {
      if (keep && !keep(i)) continue;
      const p = rotVec(frame, [rest.positions[i * 3], rest.positions[i * 3 + 1], rest.positions[i * 3 + 2]]);
      for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; }
    }
    return { min, max };
  }

  // ── overlay (child of the Spark mesh → same local space as the bones) ──
  function drawOverlay() {
    const mesh = driver?.mesh;
    if (!rig || !mesh || !q('#rigShowBones').checked) { if (overlay) overlay.visible = false; return; }
    if (!overlay) {
      overlay = new THREE.Group(); overlay.name = 'fumoca-rig-overlay';
      const lm = new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true });
      const pm = new THREE.PointsMaterial({ size: 9, sizeAttenuation: false, vertexColors: true, depthTest: false, transparent: true });
      overlay.add(new THREE.LineSegments(new THREE.BufferGeometry(), lm), new THREE.Points(new THREE.BufferGeometry(), pm));
      overlay.renderOrder = 999; overlay.children.forEach(c => { c.renderOrder = 999; c.frustumCulled = false; });
    }
    if (overlay.parent !== mesh) { overlay.parent?.remove(overlay); mesh.add(overlay); }
    overlay.visible = true;
    const inv = [-(rig.frame?.[0] || 0), -(rig.frame?.[1] || 0), -(rig.frame?.[2] || 0), rig.frame?.[3] ?? 1];
    const joints = posedJoints(rig, solvePose(rig, poseToLocal(currentPose(), rig.frame), rotVec(inv, currentRoot().map((v, i) => v + (i === 1 ? (driver?.lastLift || 0) : 0)))));
    const lp = [], lc = [], pp = [], pc = [];
    joints.forEach((j, i) => {
      const c = i === selected ? [1, 0.85, 0.1] : [0.78, 1, 0];
      lp.push(...j.head, ...j.tail); lc.push(...c, ...c);
      pp.push(...j.head); pc.push(...(i === selected ? [1, 0.3, 0.2] : [1, 1, 1]));
    });
    const [lines, points] = overlay.children;
    lines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    lines.geometry.setAttribute('color', new THREE.Float32BufferAttribute(lc, 3));
    points.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3));
    points.geometry.setAttribute('color', new THREE.Float32BufferAttribute(pc, 3));
  }

  // Spark rebuilds its mesh after every edit; follow it and keep the pose.
  function ensureDriver({ rebind = false, rest: given = null } = {}) {
    const mesh = sparkMesh();
    if (!mesh || !rig) return null;
    if (driver && driver.mesh === mesh && !rebind) return driver;
    const wasPlaying = driver?.playing;
    if (driver && driver.mesh === mesh) { try { driver.reset(); } catch (_) {} }
    driver?.stop();
    const rest = given || (driver && driver.mesh === mesh ? driver.rest : readRest(mesh));
    if (!rest) return null;
    driver = new SplatRigDriver(THREE, mesh, rig, { rest });
    driver.onFrame = (t) => { time = t % (clip?.duration || 1); syncTime(); drawOverlay(); };
    driver.onError = (e) => status('Playback stopped: ' + (e?.message || e));
    driver.manualPose = manualPose();
    driver.manualRoot = manualRoot;
    driver.groundCollision = ground;
    if (clip) driver.setClip(clip, speed);
    driver.time = time;
    if (wasPlaying) driver.play(); else apply();
    return driver;
  }

  function apply() {
    if (!driver) return;
    try { driver.applyPose(currentPose()); } catch (e) { status(e.message); }
    drawOverlay();
  }

  function changed() {
    window.dispatchEvent(new CustomEvent('fumoca:rigChange', { detail: getState() }));
  }

  // ── UI building ──
  function sliderRow(id, label, min, max, step, value, fmt) {
    return `<div class="ctrl-row"><span class="ctrl-label">${label}</span><span class="ctrl-val" id="${id}Val">${fmt(value)}</span></div>
      <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${value}" style="width:100%">`;
  }

  function renderBoneControls() {
    if (!rig) return;
    const bone = rig.bones[selected];
    const head = rotVec(rig.frame, bone.head);
    const span = [0, 1, 2].map(k => (bounds.max[k] - bounds.min[k]) || 1);
    q('#rigJoint').innerHTML = ['X', 'Y', 'Z'].map((a, k) => sliderRow('rigJ' + a, a, (bounds.min[k] - span[k] * 0.1).toFixed(4), (bounds.max[k] + span[k] * 0.1).toFixed(4), (span[k] / 400).toFixed(5), head[k].toFixed(4), v => (+v).toFixed(3))).join('');
    const e = manual[bone.name] || [0, 0, 0];
    q('#rigPose').innerHTML = [['X', 'tilt'], ['Y', 'turn'], ['Z', 'swing']].map(([a, l], k) => sliderRow('rigP' + a, `${a} · ${l}`, -180, 180, 1, e[k], v => Math.round(v) + '°')).join('');
    const size = Math.max(...span);
    q('#rigRoot').innerHTML = ['X', 'Y', 'Z'].map((a, k) => sliderRow('rigR' + a, a, (-size).toFixed(4), size.toFixed(4), (size / 200).toFixed(5), manualRoot[k].toFixed(4), v => (+v).toFixed(3))).join('');
    ['X', 'Y', 'Z'].forEach((a, k) => q('#rigR' + a).addEventListener('input', (ev) => {
      manualRoot[k] = +ev.target.value;
      q('#rigR' + a + 'Val').textContent = manualRoot[k].toFixed(3);
      if (driver) { driver.manualRoot = manualRoot; if (!driver.playing) apply(); }
    }));
    ['X', 'Y', 'Z'].forEach((a, k) => {
      q('#rigJ' + a).addEventListener('input', (ev) => moveJoint(k, +ev.target.value));
      q('#rigP' + a).addEventListener('input', (ev) => {
        const cur = manual[bone.name] || [0, 0, 0];
        cur[k] = +ev.target.value; manual[bone.name] = cur;
        q('#rigP' + a + 'Val').textContent = Math.round(cur[k]) + '°';
        if (driver) { driver.manualPose = manualPose(); if (!driver.playing) apply(); }
      });
    });
  }

  function renderAll() {
    const on = !!rig;
    q('#rigBonesSection').style.display = on ? '' : 'none';
    q('#rigMotionSection').style.display = on ? '' : 'none';
    q('#rigFit').textContent = on ? 'Refit skeleton' : 'Add skeleton';
    if (!on) return;
    q('#rigBone').innerHTML = rig.bones.map((b, i) => `<option value="${i}"${i === selected ? ' selected' : ''}>${esc(b.name)}</option>`).join('');
    const presets = PRESETS_FOR[rig.template] || ['spin'];
    q('#rigPreset').innerHTML = presets.map(p => `<option value="${p}">${p[0].toUpperCase() + p.slice(1)}</option>`).join('');
    q('#rigSpeed').value = speed; q('#rigSpeedVal').textContent = speed.toFixed(1) + '×';
    q('#rigAutoplay').checked = autoplay;
    syncDuration();
    renderBoneControls();
  }

  function syncTime() {
    q('#rigTime').value = time; q('#rigTimeVal').textContent = time.toFixed(2) + ' s';
  }
  function syncDuration() {
    const d = clip?.duration || +q('#rigDur').value || 2;
    q('#rigDur').value = d; q('#rigDurVal').textContent = d.toFixed(1) + ' s'; q('#rigTime').max = d;
    q('#rigPlay').disabled = !clip;
  }

  // Move every bone end that sits on the selected joint, so connected bones stay connected.
  function moveJoint(axis, value) {
    const bone = rig.bones[selected];
    const old = bone.head.slice();
    const up = rotVec(rig.frame, old); up[axis] = value;
    const next = rotVec(conj(rig.frame), up);
    const same = (p) => Math.abs(p[0] - old[0]) + Math.abs(p[1] - old[1]) + Math.abs(p[2] - old[2]) < EPS * 10;
    for (const b of rig.bones) { if (same(b.head)) b.head = next.slice(); if (same(b.tail)) b.tail = next.slice(); }
    q('#rigJ' + 'XYZ'[axis] + 'Val').textContent = value.toFixed(3);
    drawOverlay();
    clearTimeout(weightTimer);
    weightTimer = setTimeout(() => { ensureDriver({ rebind: true }); changed(); status('Skin updated.'); }, 300);
  }

  // ── actions ──
  async function fit({ fromToggle = false } = {}) {
    let mesh = sparkMesh();
    if (!mesh) {
      status('Turning Photoreal (Spark) on — the rig moves the photoreal splats…');
      mesh = await window.FumocaStudioHooks?.ensureSpark?.();
      if (!mesh) { status('Photoreal (Spark) could not start on this device — the rig needs it.'); return; }
      await new Promise(r => setTimeout(r, 600));
    }
    const rest = readRest(mesh);
    if (!rest) { status('The splat is still loading. Try again in a moment.'); return; }
    driver?.reset(); driver = null;
    const frame = uprightFrame(THREE, mesh), tpl = q('#rigTemplate').value;
    // only what's left after deleting: the mesh keeps deleted splats (hidden) so indices still match
    const S = window.S, keep = S?.alive?.length === rest.count ? (i) => S.alive[i] && !S.layerHidden?.[i] : null;
    if (keep && rest.opacity) for (let i = 0; i < rest.count; i++) if (!keep(i)) rest.opacity[i] = 0;
    let flip = q('#rigFlip').checked, guessed = false;
    if (!fromToggle && tpl === 'human') { try { flip = looksUpsideDown(rest, frame, keep).flipped; guessed = flip; q('#rigFlip').checked = flip; } catch (_) {} }
    try { rig = fitTemplate(tpl, rest, frame, { keep, flip }); }
    catch (e) { status(e.message); return; }
    bounds = uprightBounds(rest, rig.frame, keep);
    clip = null; time = 0; selected = 0;
    for (const k of Object.keys(manual)) delete manual[k];
    const t0 = performance.now();
    ensureDriver({ rest });
    renderAll(); apply(); changed();
    const used = keep ? S.alive.reduce((a, v) => a + (v ? 1 : 0), 0) : rest.count;
    status(`Skeleton added: ${rig.bones.length} bones on ${used.toLocaleString()} splats in ${Math.round(performance.now() - t0)} ms.${guessed ? ' This scan looks upside down, so the head goes at the other end (untick “upside down” if that’s wrong).' : ''} Drag the joint sliders to line the bones up with the body.`);
  }

  function togglePlay() {
    const d = ensureDriver();
    if (!d || !clip) return;
    if (d.playing) { d.stop(); q('#rigPlay').textContent = '▶ Play'; status('Paused.'); return; }
    d.setClip(clip, speed); d.time = time; d.manualPose = manualPose(); d.play();
    q('#rigPlay').textContent = '❚❚ Pause';
    status(d.lastFrameMs > 30 ? 'Playing (large scan — frames are skipped to stay smooth).' : 'Playing.');
  }

  function addKey() {
    if (!rig) return;
    const duration = clip?.duration || +q('#rigDur').value || 2;
    const base = clip || { name: 'Custom', duration, loop: true, tracks: {} };
    const pose = currentPose();
    const tracks = { ...base.tracks };
    const bones = new Set([...Object.keys(manual), ...Object.keys(tracks)]);
    if (!bones.size && !manualRoot.some(v => Math.abs(v) > 1e-9) && !(base.root || []).length) { status('Pose a bone or move the object first, then add a key.'); return; }
    for (const name of bones) {
      const keys = (tracks[name] || []).filter(k => Math.abs(k.t - time) > 1e-3);
      if (!keys.length && time > 0) keys.push({ t: 0, q: qIdentity(), ease: 'ease-in-out' });
      keys.push({ t: time, q: pose[name] || qIdentity(), ease: 'ease-in-out' });
      tracks[name] = keys;
    }
    let root = Array.isArray(base.root) ? base.root.slice() : [];
    if (root.length || manualRoot.some(v => Math.abs(v) > 1e-9)) {
      const p = currentRoot();
      root = root.filter(k => Math.abs(k.t - time) > 1e-3);
      if (!root.length && time > 0) root.push({ t: 0, p: [0, 0, 0], ease: 'ease-in-out' });
      root.push({ t: time, p, ease: 'ease-in-out' });
    }
    clip = normalizeClip({ ...base, name: base.name === 'Custom' ? 'Custom' : base.name + ' (edited)', tracks, root }, rig);
    for (const k of Object.keys(manual)) delete manual[k];
    manualRoot = [0, 0, 0];
    if (driver) driver.manualRoot = manualRoot;
    if (driver) { driver.manualPose = {}; driver.setClip(clip, speed); }
    renderAll(); apply(); changed();
    status(`Key added at ${time.toFixed(2)} s.`);
  }

  // ── Act it out: record the pose live while the user moves it ──
  const recorder = new MotionRecorder({ rate: 30 });
  let actRaf = 0, actCount = 0, padHome = null, takeBackup = null;
  const sizeOf = () => bounds ? Math.max(...[0, 1, 2].map(k => (bounds.max[k] - bounds.min[k]) || 1)) : 1;
  const actValues = () => {
    const v = { root: manualRoot.slice() };
    for (const [b, e] of Object.entries(manual)) v['bone:' + b] = qFromEulerDeg(...e);
    return v;
  };
  function padTo(nx, ny) {                       // nx, ny in -1…1 (right, up)
    const dot = q('#rigActDot');
    dot.style.left = (50 + nx * 50) + '%'; dot.style.top = (50 - ny * 50) + '%';
    if (!rig) return;
    if (q('#rigActWhat').value === 'root') {
      const h = padHome || manualRoot.slice(), s = sizeOf() * 0.5;
      manualRoot = [h[0] + nx * s, h[1] + Math.max(-0.2, ny) * s, h[2]];
      if (driver) driver.manualRoot = manualRoot;
    } else {
      const name = rig.bones[selected].name, h = padHome || (manual[name] || [0, 0, 0]).slice();
      manual[name] = [h[0] - ny * 90, h[1] + nx * 120, h[2]];
      if (driver) driver.manualPose = manualPose();
    }
    if (driver && !driver.playing) apply();
    drawOverlay();
  }
  function padPointer(ev) {
    const r = q('#rigActPad').getBoundingClientRect();
    padTo(Math.max(-1, Math.min(1, ((ev.clientX - r.left) / r.width) * 2 - 1)), Math.max(-1, Math.min(1, 1 - ((ev.clientY - r.top) / r.height) * 2)));
  }
  const pad = q('#rigActPad');
  pad.addEventListener('pointerdown', (ev) => {
    if (!rig) return;
    pad.setPointerCapture(ev.pointerId); pad.style.cursor = 'grabbing';
    padHome = q('#rigActWhat').value === 'root' ? manualRoot.slice() : (manual[rig.bones[selected].name] || [0, 0, 0]).slice();
    padPointer(ev);
  });
  pad.addEventListener('pointermove', (ev) => { if (pad.hasPointerCapture?.(ev.pointerId)) padPointer(ev); });
  const padUp = (ev) => {
    if (!pad.hasPointerCapture?.(ev.pointerId)) return;
    pad.releasePointerCapture(ev.pointerId); pad.style.cursor = 'grab';
    q('#rigActDot').style.left = '50%'; q('#rigActDot').style.top = '50%';
    padHome = null; renderBoneControls();
  };
  pad.addEventListener('pointerup', padUp); pad.addEventListener('pointercancel', padUp);

  function actLoop() {
    if (!recorder.recording) return;
    recorder.sample(actValues());
    q('#rigActTime').textContent = '● ' + recorder.elapsed.toFixed(1) + ' s';
    actRaf = requestAnimationFrame(actLoop);
  }
  function startRecording() {
    if (!rig || recorder.recording || actCount) return;
    ensureDriver();
    if (driver?.playing) { driver.stop(); q('#rigPlay').textContent = '▶ Play'; }
    // a take starts from the pose you see now; the old motion is replaced when you stop
    const posed = currentPose();
    takeBackup = { clip, time, manual: JSON.parse(JSON.stringify(manual)), root: manualRoot.slice() };
    if (clip) {
      for (const b of rig.bones) if (posed[b.name] && !manual[b.name]) {
        const qq = posed[b.name]; if (Math.abs(qq[3]) < 0.99995) manual[b.name] = quatToEulerDeg(qq);
      }
      manualRoot = currentRoot(); clip = null; time = 0;
      if (driver) { driver.manualPose = manualPose(); driver.manualRoot = manualRoot; driver.setClip(null, speed); }
    }
    let n = 3; actCount = 1;
    const c = q('#rigActCount'); c.style.display = 'flex'; c.textContent = n;
    const tick = () => {
      n--;
      if (n > 0) { c.textContent = n; actCount = setTimeout(tick, 650); return; }
      c.style.display = 'none'; actCount = 0;
      recorder.start(); recorder.sample(actValues(), { force: true });
      q('#rigActRec').textContent = '■ Stop'; q('#rigActRec').classList.add('lime');
      status('Recording… move it now. Press Stop when done.');
      actLoop();
    };
    actCount = setTimeout(tick, 650);
  }
  function restoreBackup() {
    if (!takeBackup) return;
    clip = takeBackup.clip; time = takeBackup.time; manualRoot = takeBackup.root;
    for (const k of Object.keys(manual)) delete manual[k];
    Object.assign(manual, takeBackup.manual); takeBackup = null;
    if (driver) { driver.manualPose = manualPose(); driver.manualRoot = manualRoot; driver.setClip(clip, speed); }
    renderAll(); apply();
  }
  function stopRecording() {
    if (actCount) { clearTimeout(actCount); actCount = 0; q('#rigActCount').style.display = 'none'; restoreBackup(); return; }
    if (!recorder.recording) return;
    cancelAnimationFrame(actRaf);
    const take = recorder.stop(actValues());
    q('#rigActRec').textContent = '● Record'; q('#rigActRec').classList.remove('lime'); q('#rigActTime').textContent = '';
    const made = toRigClip(take, { name: 'Acted', loop: q('#rigActLoop').checked, size: sizeOf() });
    if (!made) { restoreBackup(); status('Nothing moved during the take, so your motion is unchanged. Press Record, then drag the pad or a pose slider.'); return; }
    takeBackup = null;
    clip = normalizeClip(made, rig);
    for (const k of Object.keys(manual)) delete manual[k];
    manualRoot = [0, 0, 0]; time = 0;
    if (driver) { driver.manualPose = {}; driver.manualRoot = manualRoot; driver.setClip(clip, speed); }
    renderAll(); apply(); changed();
    const keys = Object.values(clip.tracks).reduce((a, t) => a + t.length, 0) + (clip.root?.length || 0);
    status(`Recorded ${clip.duration.toFixed(1)} s → ${keys} keys. Press ▶ Play to watch it.`);
  }
  q('#rigActRec').addEventListener('click', () => (recorder.recording || actCount ? stopRecording() : startRecording()));

  q('#rigFit').addEventListener('click', () => fit());
  q('#rigFlip').addEventListener('change', () => { if (rig) fit({ fromToggle: true }); });
  q('#rigGround').addEventListener('change', (e) => { ground = e.target.checked; if (driver) { driver.groundCollision = ground; if (!driver.playing) apply(); } changed(); });
  q('#rigShowBones').addEventListener('change', drawOverlay);
  q('#rigBone').addEventListener('change', (e) => { selected = +e.target.value; renderBoneControls(); drawOverlay(); });
  q('#rigResetBone').addEventListener('click', () => { delete manual[rig.bones[selected].name]; renderBoneControls(); if (driver) driver.manualPose = manualPose(); apply(); });
  q('#rigResetAll').addEventListener('click', () => { for (const k of Object.keys(manual)) delete manual[k]; renderBoneControls(); if (driver) driver.manualPose = {}; apply(); });
  q('#rigUsePreset').addEventListener('click', () => {
    clip = normalizeClip(presetClip(q('#rigPreset').value, rig), rig);
    time = 0; for (const k of Object.keys(manual)) delete manual[k];
    renderAll(); ensureDriver(); driver?.setClip(clip, speed);
    if (!driver?.playing) togglePlay();
    changed();
  });
  q('#rigPlay').addEventListener('click', togglePlay);
  q('#rigKey').addEventListener('click', addKey);
  q('#rigClear').addEventListener('click', () => {
    driver?.stop(); clip = null; time = 0; q('#rigPlay').textContent = '▶ Play';
    renderAll(); apply(); changed(); status('Motion cleared.');
  });
  q('#rigTime').addEventListener('input', (e) => { time = +e.target.value; if (driver) driver.time = time; syncTime(); if (!driver?.playing) apply(); });
  q('#rigDur').addEventListener('input', (e) => {
    const d = +e.target.value; q('#rigDurVal').textContent = d.toFixed(1) + ' s';
    if (clip) {
      const f = d / clip.duration;
      clip = normalizeClip({ ...clip, duration: d, tracks: Object.fromEntries(Object.entries(clip.tracks).map(([b, ks]) => [b, ks.map(k => ({ ...k, t: k.t * f }))])), root: (clip.root || []).map(k => ({ ...k, t: k.t * f })) }, rig);
      driver?.setClip(clip, speed); time = Math.min(time, d);
    }
    q('#rigTime').max = d; syncTime();
  });
  q('#rigDur').addEventListener('change', changed);
  q('#rigSpeed').addEventListener('input', (e) => { speed = +e.target.value; q('#rigSpeedVal').textContent = speed.toFixed(1) + '×'; if (driver) driver.speed = speed; });
  q('#rigSpeed').addEventListener('change', changed);
  q('#rigAutoplay').addEventListener('change', (e) => { autoplay = e.target.checked; changed(); });
  q('#rigRemove').addEventListener('click', () => {
    driver?.reset(); driver = null; rig = null; clip = null;
    overlay?.parent?.remove(overlay); overlay = null;
    renderAll(); changed(); status('Skeleton removed; the splat is back to its original shape.');
  });

  // Follow Spark mesh swaps (edits rebuild the mesh).
  const follow = setInterval(() => {
    if (!rig) return;
    const mesh = sparkMesh();
    if (mesh && driver && mesh !== driver.mesh && mesh.initialized !== undefined) {
      Promise.resolve(mesh.initialized).then(() => { try { ensureDriver(); status('Rig re-attached after edit.'); } catch (e) { status(e.message); } });
    }
  }, 700);

  // ── persistence ──
  function getState() {
    if (!rig) return null;
    return { version: 1, rig: { ...rig, bones: rig.bones.map(b => ({ ...b })) }, clip, speed, autoplay, ground, splatCount: driver?.rest?.count ?? null };
  }

  async function setState(saved) {
    const st = normalizeRigState(saved);
    if (!st) return false;
    const mesh = sparkMesh();
    if (!mesh) { status('A skeleton is saved with this splat — turn on Photoreal to see it move.'); return false; }
    if (mesh.initialized) await mesh.initialized;
    const rest = readRest(mesh);
    if (!rest) return false;
    driver?.reset(); driver = null;
    rig = st.rig; clip = st.clip; speed = st.speed; autoplay = st.clip ? st.autoplay : true; time = 0; selected = 0;
    ground = st.ground; manualRoot = [0, 0, 0]; q('#rigGround').checked = ground;
    bounds = uprightBounds(rest, rig.frame);
    ensureDriver({ rest });
    renderAll(); apply();
    status(`Skeleton restored (${rig.bones.length} bones${clip ? ', motion: ' + clip.name : ''}).`);
    return true;
  }

  window.addEventListener('fumoca:fileLoaded', () => {
    driver?.stop(); driver = null; rig = null; clip = null; overlay?.parent?.remove(overlay); overlay = null; renderAll();
    const saved = window._fumocaCurrentRecord?.meta?.present?.rig;
    if (saved) {
      let tries = 0;
      const attempt = () => setState(saved).then(ok => { if (!ok && ++tries < 10 && !rig) setTimeout(attempt, 1500); }).catch(e => status(e.message));
      setTimeout(attempt, 1500);
    }
    else q('#rigStatus').textContent = 'Pick a body type and add a skeleton.';
  });

  const api = { getState, setState, fit, get driver() { return driver; }, dispose() { clearInterval(follow); driver?.dispose(); } };
  window.FumocaRig = api;
  return api;
}
