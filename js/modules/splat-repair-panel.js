/**
 * Studio "Repair" section: Fast Fill and Clone Stamp (see splat-repair.js).
 * Every change is one undo step; new splats are full copies of real ones.
 */
import * as THREE from 'three';
import { copyPiece, placePiece, pasteLook, pasteSplats, surfaceAt } from './splat-repair.js';
import { fastFill, cloneStamp, cloneLook, buildGrid, surfaceFill, planSurfaceFill, patchFromSource, findPatchSource } from './splat-repair.js';

export function mountRepairPanel(body) {
  if (!body || body.dataset.mounted) return null;
  body.dataset.mounted = '1';
  body.innerHTML = `
    <div class="hint">Like Photoshop, for splats. No AI: everything added is a copy of real splats from your scan.</div>
    <div id="rpGuide" style="margin:8px 0;padding:10px;border-radius:10px;border:1px solid rgba(200,255,0,.35);background:rgba(200,255,0,.05)">
      <div style="font-weight:700;margin-bottom:6px">Remove a logo, sticker, stain or hole in 3 steps</div>
      <div class="hint" style="margin:0 0 4px"><b>1. Select it</b> — only the surface you can see is picked, never the back of the object.</div>
      <div style="display:flex;gap:4px;margin-bottom:6px">
        <button type="button" class="ac-btn" data-rpsel="brush-select" style="flex:1" title="Paint over it (S)">🖌 Brush</button>
        <button type="button" class="ac-btn" data-rpsel="lasso" style="flex:1" title="Draw round it (L)">➰ Lasso</button>
        <button type="button" class="ac-btn" data-rpsel="box" style="flex:1" title="Drag a box over it (X)">⬚ Box</button>
      </div>
      <div class="hint" style="margin:0 0 4px" id="rpSelCount">Nothing selected yet.</div>
      <div class="hint" style="margin:0 0 4px"><b>2. Repair it</b> — <b>Content-Aware Fill</b> gives the cleanest result for logos and print; <b>Patch</b> copies a clean area of the same fabric; <b>Fast Fill</b> is quickest for holes and ragged edges.</div>
      <div class="hint" style="margin:0"><b>3. Not right?</b> Ctrl+Z undoes it — try another tool, or “Try another spot” for Patch. The view takes a moment to update after each repair.</div>
    </div>
    <div id="rpUpdating" style="display:none;margin:6px 0;padding:6px 10px;border-radius:8px;background:rgba(0,200,255,.12);border:1px solid rgba(0,200,255,.4);font-size:12px">⏳ Updating the view with your repair…</div>
    <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">🩹 Fast Fill</span></div>
    <div class="hint">Select what should go (a sticker, a reflection, a stand, the ragged edge of a hole), then press Fast Fill. It is removed and the surface around it is rebuilt across.</div>
    <div class="ctrl-row"><span class="ctrl-label">Look around it</span><span class="ctrl-val" id="rpRingVal">60%</span></div>
    <input type="range" id="rpRing" min="20" max="150" value="60" style="width:100%">
    <div class="ctrl-row"><span class="ctrl-label">Density</span><span class="ctrl-val" id="rpDensVal">1.0×</span></div>
    <input type="range" id="rpDens" min="50" max="200" value="100" style="width:100%">
    <button type="button" class="ac-btn lime full" id="rpFill" style="margin-top:4px">🩹 Fast Fill selection</button>
    <div class="ctrl-row" style="margin-top:12px"><span class="ctrl-label">🩹 Patch — two-area copy & replace</span><span class="ctrl-val">YOU CONTROL BOTH AREAS</span></div>
    <div class="hint">Select exactly what should disappear, capture it, then select and capture the clean fabric to copy. Both areas support Brush, Lasso and Box. Preview before applying.</div>
    <div style="padding:8px;border:1px solid rgba(200,255,0,.25);border-radius:9px;margin:6px 0">
      <b style="font-size:11px;color:#c8ff00">1 · TARGET — REMOVE THIS</b><div id="rpTargetCount" class="hint">No target captured.</div>
      <button type="button" class="ac-btn lime full" id="rpCaptureTarget">① Capture target selection</button>
    </div>
    <div style="padding:8px;border:1px solid rgba(80,190,255,.25);border-radius:9px;margin:6px 0">
      <b style="font-size:11px;color:#7fcfff">2 · SOURCE — COPY THIS CLEAN AREA</b><div id="rpSourceCount" class="hint">No source captured.</div>
      <div style="display:flex;gap:5px"><button type="button" class="ac-btn" data-rpsource="brush-select" style="flex:1">Brush</button><button type="button" class="ac-btn" data-rpsource="lasso" style="flex:1">Lasso</button><button type="button" class="ac-btn" data-rpsource="box" style="flex:1">Box</button></div>
      <button type="button" class="ac-btn full" id="rpCaptureSource" style="margin-top:5px">② Capture clean source selection</button>
    </div>
    <button type="button" class="ac-btn lime full" id="rpPatchPreviewBtn" disabled>③ Preview replacement</button>
    <button type="button" class="ac-btn full" id="rpPatchAuto" style="margin-top:4px">Auto-find source instead</button>
    <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px"><input type="checkbox" id="rpHeal" checked> Heal: match the copy's light and colour to around it</label>
    <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Turn the copy</span><span class="ctrl-val" id="rpPatchTurnVal">0°</span></div>
    <input type="range" id="rpPatchTurn" min="-180" max="180" step="5" value="0" style="width:100%" title="Line the weave, grain or stripes up with the surface around it">
    <div style="display:flex;gap:6px;margin-top:4px"><button type="button" class="ac-btn" id="rpPatchAgain" style="flex:1" disabled>↺ Try another spot</button><button type="button" class="ac-btn lime" id="rpPatchApply" style="flex:1" disabled>✓ Apply patch</button><button type="button" class="ac-btn" id="rpPatchCancel" disabled>Cancel</button></div>
    <div class="ctrl-row" style="margin-top:12px"><span class="ctrl-label">🎨 Content-Aware Fill</span><span class="ctrl-val">DEEP FILL · NO GPU</span></div>
    <div class="hint">For patterns and detail Fast Fill can't copy (brick lines, stitching, labels, wood grain). Select it (or a hole's edge). Fumoca flattens the surface there into a picture made of the splats' own colours, fills it the way Photoshop's Content-Aware Fill does (patch matching, no AI, no GPU), and repaints the splats from it, adding splats only where there is a real hole. It's the surface itself, so it looks right from every side. Nothing else is touched.</div>
    <button type="button" class="ac-btn lime full" id="rpDeep" style="margin-top:4px">🎨 Content-Aware Fill selection</button>
    <div id="rpDeepPrev" style="display:none;margin-top:6px;gap:4px;grid-template-columns:1fr 1fr"><img id="rpDeepBefore" style="width:100%;border-radius:6px;background:#000"><img id="rpDeepAfter" style="width:100%;border-radius:6px;background:#000"></div>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button type="button" class="ac-btn" id="rpPsOut" style="flex:1" title="Download this view with the selection cut out (transparent), fill it in Photoshop or any editor">⬇ Send to Photoshop</button>
      <button type="button" class="ac-btn" id="rpPsIn" style="flex:1" title="Bring the filled picture back: it becomes real splats" disabled>⬆ Bring it back</button>
      <input type="file" id="rpPsFile" accept="image/png,image/jpeg,image/webp" hidden>
    </div>
    <div class="ctrl-row" style="margin-top:12px"><span class="ctrl-label">🖌 Clone Stamp</span></div>
    <div class="hint">Turn it on, <b>Alt+click</b> (or press “Set source”, then click) on what to copy, then click or drag where it should go. Copies bend onto the surface there.</div>
    <div class="ctrl-row"><span class="ctrl-label">Stamp size</span><span class="ctrl-val" id="rpSizeVal">5%</span></div>
    <input type="range" id="rpSize" min="1" max="25" value="5" style="width:100%">
    <select id="rpMode" style="width:100%;margin-top:4px" title="How the stamp works">
      <option value="look">Paint the look onto the splats there (recommended — nothing floats)</option>
      <option value="shape">Copy the splats themselves (rebuilds a missing bit)</option>
    </select>
    <div class="ctrl-row" id="rpStrRow"><span class="ctrl-label">Strength</span><span class="ctrl-val" id="rpStrVal">70%</span></div>
    <input type="range" id="rpStr" min="10" max="100" value="70" style="width:100%">
    <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px" id="rpSharpRow"><input type="checkbox" id="rpSharp" checked> Make it as crisp as the source (fixes misty, blurry splats)</label>
    <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px;display:none" id="rpReplaceRow"><input type="checkbox" id="rpReplace" checked> Replace what's there (off = add on top)</label>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button type="button" class="ac-btn" id="rpStamp" style="flex:2">🖌 Clone Stamp: off</button>
      <button type="button" class="ac-btn" id="rpSource" style="flex:1" disabled>Set source</button>
    </div>
    <div class="ctrl-row" style="margin-top:12px"><span class="ctrl-label">📋 Copy &amp; drop a fix</span><span class="ctrl-val">LIKE PHOTOSHOP</span></div>
    <div class="hint">Select a clear, good area (brush, lasso or box) and press <b>Copy</b>. Then <b>Place</b>: the copy follows your mouse on the scan — <b>drag it onto the problem area</b>, turn it with <b>Q / E</b> (or the slider), and press <b>Drop it</b> (or Enter). Esc cancels.</div>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button type="button" class="ac-btn" id="rpCopy" style="flex:1">📋 Copy selection</button>
      <button type="button" class="ac-btn" id="rpPlace" style="flex:1" disabled>📍 Place</button>
    </div>
    <select id="rpPasteMode" style="width:100%;margin-top:4px" title="How the copy goes in">
      <option value="look">Paint its look onto the splats there (recommended)</option>
      <option value="add">Put the copied splats there (replace what's under)</option>
      <option value="addTop">Put the copied splats there (keep what's under)</option>
    </select>
    <div class="ctrl-row"><span class="ctrl-label">Turn</span><span class="ctrl-val" id="rpCopyTurnVal">0°</span></div>
    <input type="range" id="rpCopyTurn" min="-180" max="180" value="0" style="width:100%">
    <div class="ctrl-row" id="rpPStrRow"><span class="ctrl-label">Strength</span><span class="ctrl-val" id="rpPStrVal">100%</span></div>
    <input type="range" id="rpPStr" min="10" max="100" value="100" style="width:100%">
    <div style="display:flex;gap:6px;margin-top:6px">
      <button type="button" class="ac-btn lime" id="rpDrop" style="flex:2" disabled>✓ Drop it here</button>
      <button type="button" class="ac-btn" id="rpPCancel" style="flex:1" disabled>Cancel</button>
    </div>
    <div class="hint" id="rpStatus" role="status" style="margin-top:6px"></div>`;
  const q = (s) => body.querySelector(s);
  const status = (m, kind) => { q('#rpStatus').textContent = m; window.setStatus?.(m, kind); };
  const S = () => window.S;

  q('#rpRing').addEventListener('input', (e) => { q('#rpRingVal').textContent = e.target.value + '%'; });
  q('#rpDens').addEventListener('input', (e) => { q('#rpDensVal').textContent = (e.target.value / 100).toFixed(1) + '×'; });
  q('#rpSize').addEventListener('input', (e) => { q('#rpSizeVal').textContent = e.target.value + '%'; });

  // Step 1 buttons, the live selection count, and repair buttons that wait for a selection.
  body.querySelectorAll('[data-rpsel]').forEach(b => b.addEventListener('click', () => {
    window.FumocaStudioHooks?.setMode?.(b.dataset.rpsel);
    status(b.dataset.rpsel === 'brush-select' ? 'Brush: paint over what should go (Alt paints it back out). Then press a repair.' : b.dataset.rpsel === 'lasso' ? 'Lasso: draw round what should go. Then press a repair.' : 'Box: drag a box over what should go. Then press a repair.', 'ok');
  }));
  const needsSel = ['#rpFill', '#rpDeep'];
  function refreshSelCount() {
    const s = S(); let n = 0;
    if (s?.selected && s.alive) for (let i = 0; i < s.alive.length; i++) if (s.alive[i] && s.selected[i]) n++;
    q('#rpSelCount').innerHTML = n ? `<b style="color:#c8ff00">${n.toLocaleString()} splats selected</b> — now pick a repair below.` : 'Nothing selected yet.';
    // Dimmed, not disabled: a press still says what to do, and never gets swallowed while the count catches up.
    for (const id of needsSel) { const b = q(id); if (b) { b.style.opacity = n ? '' : '0.55'; b.title = n ? '' : 'Select what should go first (step 1)'; } }
  }
  window.addEventListener('fumoca:selectionChanged', refreshSelCount);
  body.addEventListener('pointerenter', refreshSelCount);
  setInterval(() => { if (body.offsetParent) refreshSelCount(); }, 1500);
  refreshSelCount();

  /** After splats were added: Studio + Spark redraw from the arrays (one undo step). */
  let reloadTimer = 0;
  function finish() {
    const s = S();
    if (s.fileType !== 'ply') { s.fileType = 'ply'; }
    s.sourceBuffer = null;        // rows were added: export rebuilds the file from the arrays
    window.commitStudioHistory?.();
    try { window.rebuildGeometry?.(); window.FumocaGaussianRenderer?.invalidateSort?.(); } catch (e) { console.warn('[repair] rebuild', e); }
    // Photoreal holds the old rows (it can only move splats in place): reload it from the
    // arrays, or the removed object keeps showing and the copied splats stay invisible.
    // Clone Stamp calls this on every dab: reload once the strokes pause.
    clearTimeout(reloadTimer);
    const updating = q('#rpUpdating'); if (updating) updating.style.display = 'block';
    reloadTimer = setTimeout(() => {
      const hooks = window.FumocaStudioHooks;
      Promise.resolve(hooks?.commit?.()).catch((e) => console.warn('[repair] photoreal reload', e))
        .finally(() => {
          // Keep the notice up until the view really shows the new splats.
          const t0 = performance.now();
          const shown = () => { const m = window.scene?.getObjectByName?.('fumoca-spark-splat'); const n = m?.packedSplats?.numSplats ?? m?.numSplats; if (n == null) return true; const a = S()?.alive; let live = 0; if (a) for (let i = 0; i < a.length; i++) live += a[i]; return n === live; };
          const wait = () => { if (shown() || performance.now() - t0 > 60000) { if (updating) updating.style.display = 'none'; refreshSelCount(); } else setTimeout(wait, 200); };
          wait();
          window.dispatchEvent(new CustomEvent('fumoca:splatsAdded'));
        });
    }, 250);
  }

  q('#rpFill').addEventListener('click', () => {
    const s = S();
    if (!s?.alive) { status('Load a scan first.', 'warn'); return; }
    window.beginStudioHistory?.('Fast Fill');
    try {
      const t0 = performance.now();
      const r = fastFill(s, { ring: +q('#rpRing').value / 100, density: +q('#rpDens').value / 100 });
      finish();
      status(`Fast Fill: removed ${r.removed.toLocaleString()}, rebuilt with ${r.added.toLocaleString()} copied splats${r.curved ? ' on the curved surface' : ''} in ${Math.round(performance.now() - t0)} ms. The new splats are selected; Ctrl+Z undoes.`, 'ok');
    } catch (e) {
      window.cancelStudioHistory?.();
      status(e.message || String(e), 'warn');
    }
  });

  // ── Content-Aware Fill (Deep Fill on the CPU) and the Photoshop round trip ──
  let psCtx = null;
  function selectedIdx() { const s = S(), out = []; for (let i = 0; i < s.alive.length; i++) if (s.alive[i] && s.selected?.[i]) out.push(i); return out; }
  const viewDir = () => { const c = window.camera; if (!c) return null; const d = new c.position.constructor(); c.getWorldDirection(d); return [d.x, d.y, d.z]; };
  function texURL(rgba, W, H, mask, tint) {
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d'), im = g.createImageData(W, H);
    for (let i = 0; i < W * H; i++) { for (let k = 0; k < 3; k++) im.data[i * 4 + k] = rgba[i * 4 + k]; im.data[i * 4 + 3] = 255; if (tint && mask[i]) { im.data[i * 4] = 255; im.data[i * 4 + 1] = 0; im.data[i * 4 + 2] = 255; } }
    g.putImageData(im, 0, 0); return cv;
  }
  function workerFill(rgba, W, H, mask) {
    return new Promise((resolve, reject) => {
      let wk; try { wk = new Worker(new URL('./content-fill-worker.js', import.meta.url), { type: 'module' }); } catch (e) { reject(e); return; }
      wk.onmessage = (e) => { if (e.data.type === 'progress') { status(`Filling… level ${e.data.level + 1} of ${e.data.levels}`); return; } wk.terminate(); if (e.data.type === 'error') reject(new Error(e.data.message)); else resolve(e.data.rgba); };
      wk.onerror = (e) => { wk.terminate(); reject(new Error(e.message || 'Fill worker failed')); };
      const copy = new Uint8ClampedArray(rgba), m = Uint8Array.from(mask);
      wk.postMessage({ rgba: copy, w: W, h: H, mask: m, opts: {} }, [copy.buffer, m.buffer]);
    });
  }
  async function runSurfaceFill(label, image = null, plan = null) {
    const s = S(), sel = plan ? plan.sel : selectedIdx();
    if (sel.length < 3) throw new Error('Select the logo, sticker, stain or hole first.');
    const t0 = performance.now();
    window.beginStudioHistory?.(label);
    try {
      const r = await surfaceFill(s, sel, { viewDir: viewDir(), fillFn: workerFill, image, plan });
      const pm = r.size;
      q('#rpDeepPrev').style.display = 'grid';
      q('#rpDeepBefore').src = texURL(r.texture, pm[0], pm[1], plan?.mask || (r.mask || new Uint8Array(0)), false).toDataURL();
      q('#rpDeepAfter').src = texURL(r.filled, pm[0], pm[1], null, false).toDataURL();
      if (s.selected) for (const i of sel) s.selected[i] = 0;
      finish();
      status(`${label}: repainted ${r.repainted.toLocaleString()} of the scan's own splats${r.added ? ` and added ${r.added.toLocaleString()} to close a hole` : ''} from the filled surface in ${((performance.now() - t0) / 1000).toFixed(1)} s. It is the surface itself, so it looks right from every side. Ctrl+Z undoes.`, 'ok');
    } catch (e) { window.cancelStudioHistory?.(); throw e; }
  }
  q('#rpDeep').addEventListener('click', async () => {
    const btn = q('#rpDeep');
    try { if (!S()?.alive) throw new Error('Load a scan first.'); btn.disabled = true; status('Flattening the surface and filling it…'); await runSurfaceFill('Content-Aware Fill'); }
    catch (e) { status(e.message || String(e), 'warn'); }
    finally { btn.disabled = false; }
  });
  q('#rpPsOut').addEventListener('click', () => {
    try {
      const sel = selectedIdx(); if (sel.length < 3) throw new Error('Select the logo, sticker, stain or hole first.');
      const plan = planSurfaceFill(S(), sel, { viewDir: viewDir() }); plan.sel = sel; psCtx = plan;
      const cv = document.createElement('canvas'); cv.width = plan.W; cv.height = plan.H;
      const g = cv.getContext('2d'), im = g.createImageData(plan.W, plan.H);
      for (let i = 0; i < plan.W * plan.H; i++) { for (let k = 0; k < 3; k++) im.data[i * 4 + k] = plan.tex[i * 4 + k]; im.data[i * 4 + 3] = plan.mask[i] ? 0 : 255; }
      g.putImageData(im, 0, 0);
      cv.toBlob((b) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = (S().fileName || 'fumoca').replace(/\.[^.]+$/, '') + '-surface-fill-me.png'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }, 'image/png');
      q('#rpPsIn').disabled = false;
      status(`Downloaded the flattened surface (${plan.W}×${plan.H}, the area to fill is transparent). In Photoshop: Ctrl+click the layer to select the transparent area, Edit → Content-Aware Fill (or paint / clone it), save as PNG, then ⬆ Bring it back. Keep the same size.`, 'ok');
    } catch (e) { status(e.message || String(e), 'warn'); }
  });
  q('#rpPsIn').addEventListener('click', () => { q('#rpPsFile').value = ''; q('#rpPsFile').click(); });
  q('#rpPsFile').addEventListener('change', async () => {
    const f = q('#rpPsFile').files?.[0]; if (!f || !psCtx) return;
    try {
      const img = await createImageBitmap(f);
      if (img.width !== psCtx.W || img.height !== psCtx.H) throw new Error(`The picture is ${img.width}×${img.height}; it must stay ${psCtx.W}×${psCtx.H} (don't crop or resize it).`);
      const cv = document.createElement('canvas'); cv.width = psCtx.W; cv.height = psCtx.H;
      const g = cv.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, psCtx.W, psCtx.H).data;
      let empty = 0, n = 0; for (let i = 0; i < psCtx.W * psCtx.H; i++) if (psCtx.mask[i]) { n++; if (data[i * 4 + 3] < 128) empty++; }
      if (empty > n * 0.5) throw new Error('The area is still see-through in that picture: fill it first, then save as PNG.');
      await runSurfaceFill('Fill from Photoshop', new Uint8ClampedArray(data), psCtx);
      psCtx = null; q('#rpPsIn').disabled = true;
    } catch (e) { status(e.message || String(e), 'warn'); }
  });

  // ── Patch: independently captured target and source selections ──
  let targetSelection = null, sourceSelection = null, lastPatch = null, patchPreview = null, patchGhost = null;
  const vpEl = document.getElementById('viewport');
  const vdir = () => { const c=window.camera; if(!c)return null; const d=new c.position.constructor(); c.getWorldDirection(d); return [d.x,d.y,d.z]; };
  function clearPatchPreview() {
    if(patchGhost){patchGhost.parent?.remove(patchGhost);patchGhost.geometry.dispose();patchGhost.material.dispose();patchGhost=null;}
    patchPreview=null; q('#rpPatchApply').disabled=true; q('#rpPatchCancel').disabled=true;
  }
  function setSelection(indices) {
    const s=S(); if(!s?.selected)return; s.selected.fill(0);
    for(const i of indices||[])if(s.alive[i])s.selected[i]=1;
    window.dispatchEvent(new CustomEvent('fumoca:selectionChanged')); window.rebuildGeometry?.();
  }
  function selectedCentre(indices) {
    const s=S(), c=[0,0,0]; for(const i of indices)for(let k=0;k<3;k++)c[k]+=s.positions[i*3+k];
    return c.map(v=>v/indices.length);
  }
  function capture(which) {
    const picked=selectedIdx(); if(picked.length<6){status('Select a visible surface area first (at least 6 splats).','warn');return;}
    if(which==='target'){
      targetSelection=[...picked]; sourceSelection=null;
      q('#rpTargetCount').textContent=targetSelection.length.toLocaleString()+' target splats captured.';
      q('#rpSourceCount').textContent='No source captured yet.'; q('#rpPatchPreviewBtn').disabled=true;
      setSelection([]); status('Target locked. Now select clean fabric with Brush, Lasso or Box.','ok');
    }else{
      if(!targetSelection){status('Capture the target area first.','warn');return;}
      sourceSelection=[...picked]; q('#rpSourceCount').textContent=sourceSelection.length.toLocaleString()+' source splats captured.';
      q('#rpPatchPreviewBtn').disabled=false; setSelection(targetSelection);
      status('Source locked. Preview the replacement.','ok');
    }
  }
  q('#rpCaptureTarget').addEventListener('click',()=>capture('target'));
  q('#rpCaptureSource').addEventListener('click',()=>capture('source'));
  body.querySelectorAll('[data-rpsource]').forEach(b=>b.addEventListener('click',()=>{
    window.FumocaStudioHooks?.setMode?.(b.dataset.rpsource);
    status('Select the clean source fabric, then capture the source selection.','ok');
  }));
  function showPatchPreview(sel, from, turnDeg, source=null) {
    const s=S(), preview=patchFromSource(s,sel,from,{viewDir:vdir(),turnDeg,heal:q('#rpHeal').checked,dryRun:true,sourceSelection:source});
    if(!Number.isFinite(preview.score)||!preview.positions?.length)throw new Error('The source selection is too small or unsuitable. Select a larger, clean, flatter fabric area.');
    clearPatchPreview(); const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(preview.positions,3));
    geometry.setAttribute('color',new THREE.BufferAttribute(preview.colors,3));
    patchGhost=new THREE.Points(geometry,new THREE.PointsMaterial({size:4,sizeAttenuation:false,vertexColors:true,transparent:true,opacity:.9,depthTest:false}));
    patchGhost.renderOrder=999;patchGhost.name='fumoca-repair-patch-preview';
    (s.points?.parent||window.scene)?.add(patchGhost);
    if(s.points){patchGhost.position.copy(s.points.position);patchGhost.quaternion.copy(s.points.quaternion);patchGhost.scale.copy(s.points.scale);}
    patchPreview={sel:[...sel],from:[...from],turnDeg,source:source?[...source]:null};
    q('#rpPatchApply').disabled=false;q('#rpPatchCancel').disabled=false;
    status('Preview ready: '+(preview.positions.length/3).toLocaleString()+' copied splats mapped into '+sel.length.toLocaleString()+' target splats. Inspect the fabric, adjust rotation if needed, then Apply.','ok');
  }
  function doPatch(sel,from,turnDeg,source=null,label='Patch') {
    const s=S();window.beginStudioHistory?.(label);
    try{
      const r=patchFromSource(s,sel,from,{viewDir:vdir(),turnDeg,heal:q('#rpHeal').checked,sourceSelection:source});
      finish();lastPatch={sel:[...sel],from:[...from],turnDeg,source:source?[...source]:null};
      q('#rpPatchAgain').disabled=false;
      status('Applied: removed '+r.removed.toLocaleString()+' target splats and copied '+r.copied.toLocaleString()+' source splats. Ctrl+Z undoes.','ok');
    }catch(e){window.cancelStudioHistory?.();throw e;}
  }
  q('#rpPatchPreviewBtn').addEventListener('click',()=>{
    try{if(!targetSelection?.length)throw new Error('Capture the target first.');if(!sourceSelection?.length)throw new Error('Capture a clean source first.');
      showPatchPreview(targetSelection,selectedCentre(sourceSelection),+q('#rpPatchTurn').value,sourceSelection);
    }catch(e){status(e.message||String(e),'warn');}
  });
  q('#rpPatchAuto').addEventListener('click',async()=>{
    if(!targetSelection?.length){status('Capture the target area first.','warn');return;}
    const b=q('#rpPatchAuto');b.disabled=true;status('Finding a clean source…');
    try{const best=findPatchSource(S(),targetSelection,{viewDir:vdir()});showPatchPreview(targetSelection,best.from,+q('#rpPatchTurn').value,null);}
    catch(e){status(e.message||String(e),'warn');}finally{b.disabled=false;}
  });
  q('#rpPatchTurn').addEventListener('input',e=>{
    q('#rpPatchTurnVal').textContent=e.target.value+'°';
    if(patchPreview)try{showPatchPreview(patchPreview.sel,patchPreview.from,+e.target.value,patchPreview.source);}catch(err){clearPatchPreview();status(err.message||String(err),'warn');}
  });
  q('#rpPatchApply').addEventListener('click',()=>{
    if(!patchPreview)return;const v=patchPreview;clearPatchPreview();
    try{doPatch(v.sel,v.from,v.turnDeg,v.source,'Patch');}catch(e){status(e.message||String(e),'warn');}
  });
  q('#rpPatchCancel').addEventListener('click',()=>{clearPatchPreview();status('Preview cancelled. Scan unchanged.');});
  q('#rpPatchAgain').addEventListener('click',()=>{
    if(!lastPatch)return;targetSelection=[...lastPatch.sel];sourceSelection=null;setSelection(targetSelection);
    q('#rpTargetCount').textContent=targetSelection.length.toLocaleString()+' target splats captured.';
    q('#rpSourceCount').textContent='Choose and capture another source.';q('#rpPatchPreviewBtn').disabled=true;
    clearPatchPreview();status('Target restored. Select another clean source area.','ok');
  });
  window.FumocaRepairPatch={patch:(from,turnDeg=0)=>doPatch(selectedIdx(),from,turnDeg),auto:()=>q('#rpPatchAuto').click()};

  // ── Clone Stamp ──
  let stamping = false, source = null, offset = null, lastStamp = null, wantSource = false, down = false;
  const vp = document.getElementById('viewport');
  const objectSize = () => {
    const s = S(); if (!s?.positions) return 1;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], n = s.alive.length, st = Math.max(1, Math.floor(n / 20000));
    for (let i = 0; i < n; i += st) if (s.alive[i]) for (let k = 0; k < 3; k++) { const v = s.positions[i * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    return Math.max(...hi.map((v, k) => v - lo[k])) || 1;
  };
  const radius = () => objectSize() * (+q('#rpSize').value / 100) / 2;
  const pick = (ev) => { const h = window.FumocaPickSplat?.(ev.clientX, ev.clientY); return h?.point ? [h.point.x, h.point.y, h.point.z] : null; };
  function setStamping(on) {
    stamping = on; source = null; offset = null; wantSource = false;
    q('#rpStamp').textContent = on ? '🖌 Clone Stamp: ON' : '🖌 Clone Stamp: off';
    q('#rpStamp').classList.toggle('lime', on);
    q('#rpSource').disabled = !on;
    if (vp) vp.style.cursor = on ? 'crosshair' : '';
    status(on ? 'Alt+click on what to copy (or press Set source, then click).' : '');
  }
  const lookMode = () => q('#rpMode').value === 'look';
  const syncMode = () => { const look = lookMode(); q('#rpStrRow').style.display = q('#rpStr').style.display = look ? '' : 'none'; q('#rpSharpRow').style.display = look ? 'flex' : 'none'; q('#rpReplaceRow').style.display = look ? 'none' : 'flex'; };
  q('#rpMode').addEventListener('change', syncMode); syncMode();
  q('#rpStr').addEventListener('input', () => { q('#rpStrVal').textContent = q('#rpStr').value + '%'; });
  // where the stamp copies from: a lime ball that follows the brush (aligned), like Photoshop's + cursor
  let ghost = null;
  const showGhost = (p) => {
    if (!ghost) ghost = window.FumocaSphereBrush?.makeMarker?.(0xc8ff00) || null;
    if (!ghost) return;
    if (!p) { ghost.visible = false; return; }
    ghost.position.set(p[0], p[1], p[2]); ghost.scale.setScalar(radius()); ghost.visible = true;
  };
  let strokeGrid = null;
  function stampAt(p) {
    const s = S();
    // aligned, like Photoshop: the source moves with you as you drag
    const from = offset ? p.map((v, k) => v - offset[k]) : source;
    if (!offset) offset = p.map((v, k) => v - source[k]);
    if (lookMode()) {
      // the look only: the splats stay where they are on the surface
      if (!strokeGrid) { window.beginStudioHistory?.('Clone the look'); strokeGrid = buildGrid(s, radius() / 3); }
      try {
        const r = cloneLook(s, from, p, radius(), { strength: +q('#rpStr').value / 100, sharpen: q('#rpSharp').checked, grid: strokeGrid });
        window.rebuildGeometry?.();
        lastStamp = p; showGhost(from);
        status(`Painted ${r.changed.toLocaleString()} splats from the source. Keep dragging; Alt+click for a new source.`, 'ok');
      } catch (e) { status(e.message || String(e), 'warn'); }
      return;
    }
    window.beginStudioHistory?.('Clone Stamp');
    try {
      const r = cloneStamp(s, from, p, radius(), { replace: q('#rpReplace').checked });
      finish();
      lastStamp = p;
      status(`Stamped ${r.copied.toLocaleString()} splats${r.removed ? `, replaced ${r.removed.toLocaleString()}` : ''}. Keep clicking or dragging; Alt+click for a new source.`, 'ok');
    } catch (e) { window.cancelStudioHistory?.(); status(e.message || String(e), 'warn'); }
  }
  q('#rpStamp').addEventListener('click', () => setStamping(!stamping));
  q('#rpSource').addEventListener('click', () => { wantSource = true; status('Click on what to copy.'); });
  if (vp) {
    // capture phase: while stamping, the click belongs to the stamp, not to selection or orbit
    vp.addEventListener('pointerdown', (ev) => {
      if (!stamping || ev.button !== 0) return;
      ev.preventDefault(); ev.stopImmediatePropagation();
      const p = pick(ev);
      if (!p) { status('No splat under the cursor: zoom in and click right on the surface.', 'warn'); return; }
      if (ev.altKey || wantSource || !source) { source = p; offset = null; wantSource = false; status('Source set. Now click or drag where the copy should go.', 'ok'); return; }
      down = true; offset = null; stampAt(p);
    }, true);
    vp.addEventListener('pointermove', (ev) => {
      if (stamping && source && !down && lookMode()) { const p = pick(ev); if (p) showGhost(offset ? p.map((v, k) => v - offset[k]) : source); }
      if (!stamping || !down) return;
      ev.stopImmediatePropagation();
      const p = pick(ev); if (!p || !lastStamp) return;
      if (Math.hypot(p[0] - lastStamp[0], p[1] - lastStamp[1], p[2] - lastStamp[2]) > radius() * 0.8) stampAt(p);
    }, true);
    window.addEventListener('pointerup', () => {
      if (down && strokeGrid) { strokeGrid = null; finish(); }
      down = false; if (ghost) ghost.visible = false;
    }, true);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stamping) setStamping(false); });
  }

  // ── 📋 Copy & drop a fix ──
  let piece = null, placing = false, dragging = false, at = null, ghostPts = null, placed = null;
  const tag = (e) => e.target?.closest?.('input,textarea,select,[contenteditable]');
  const pasteBtns = () => {
    q('#rpPlace').disabled = !piece; q('#rpDrop').disabled = !(placing && placed); q('#rpPCancel').disabled = !placing;
    q('#rpPlace').textContent = placing ? '📍 Placing… (drag it)' : '📍 Place'; q('#rpPlace').classList.toggle('lime', placing);
    q('#rpPStrRow').style.display = q('#rpPStr').style.display = q('#rpPasteMode').value === 'look' ? '' : 'none';
  };
  q('#rpPasteMode').addEventListener('change', pasteBtns);
  q('#rpPStr').addEventListener('input', () => { q('#rpPStrVal').textContent = q('#rpPStr').value + '%'; });
  function clearGhost() { if (ghostPts) { ghostPts.parent?.remove(ghostPts); ghostPts.geometry.dispose(); ghostPts.material.dispose(); ghostPts = null; } }
  function drawGhost() {
    if (!placed) return;
    const s = S(), N = piece.idx.length;
    if (!ghostPts) {
      const g = new THREE.BufferGeometry(), col = new Float32Array(N * 3);
      for (let k = 0; k < N; k++) for (let c = 0; c < 3; c++) col[k * 3 + c] = piece.colors ? piece.colors[k * 3 + c] : 0.8;
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      ghostPts = new THREE.Points(g, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.85, depthTest: false }));
      ghostPts.renderOrder = 998; ghostPts.name = 'fumoca-paste-ghost';
      (s.points?.parent || window.scene)?.add(ghostPts);
      if (s.points) { ghostPts.position.copy(s.points.position); ghostPts.quaternion.copy(s.points.quaternion); ghostPts.scale.copy(s.points.scale); }
    }
    ghostPts.geometry.attributes.position.array.set(placed.pos); ghostPts.geometry.attributes.position.needsUpdate = true; ghostPts.geometry.computeBoundingSphere();
  }
  let surfGrid = null, lastMove = 0;
  function placeAt(p) {
    if (!piece || !p) return;
    const s = S(); surfGrid ||= buildGrid(s, Math.max(piece.radius / 3, piece.sp * 2));
    const sf = surfaceAt(s, p, Math.max(piece.radius * 0.8, piece.sp * 6), surfGrid);
    // sit on the splat under the mouse (the real surface), facing the way the surface faces
    const cam = window.camera?.position, view = cam ? [p[0] - cam.x, p[1] - cam.y, p[2] - cam.z] : null;
    at = p; placed = placePiece(piece, p, sf?.n || piece.n, +q('#rpCopyTurn').value, view);
    drawGhost(); pasteBtns();
  }
  function endPlacing(msg) {
    placing = false; dragging = false; placed = null; at = null; surfGrid = null; clearGhost();
    if (window.controls) window.controls.enabled = true;
    if (vp) vp.style.cursor = '';
    pasteBtns(); if (msg) status(msg);
  }
  q('#rpCopy').addEventListener('click', () => {
    const s = S(); if (!s?.selected) return;
    const idx = []; for (let i = 0; i < s.alive.length; i++) if (s.selected[i] && s.alive[i]) idx.push(i);
    try {
      piece = copyPiece(s, idx);
      status(`Copied ${idx.length.toLocaleString()} splats. Press 📍 Place and drag it onto the problem area.`, 'ok');
    } catch (e) { piece = null; status(e.message, 'warn'); }
    pasteBtns();
  });
  q('#rpPlace').addEventListener('click', () => {
    if (!piece) return;
    if (placing) { endPlacing('Placing cancelled.'); return; }
    if (stamping) setStamping(false);
    placing = true; if (vp) vp.style.cursor = 'move';
    status('Move the mouse over the scan: the copy follows. Drag it into place, Q / E to turn, then ✓ Drop it.');
    pasteBtns();
  });
  q('#rpCopyTurn').addEventListener('input', () => { q('#rpCopyTurnVal').textContent = q('#rpCopyTurn').value + '°'; if (at) placeAt(at); });
  q('#rpPCancel').addEventListener('click', () => endPlacing('Placing cancelled.'));
  function drop() {
    if (!piece || !placed) return;
    const s = S(), mode = q('#rpPasteMode').value;
    window.beginStudioHistory?.('Drop a copied fix');
    try {
      if (mode === 'look') {
        const r = pasteLook(s, piece, placed, { strength: +q('#rpPStr').value / 100, sharpen: true });
        window.commitStudioHistory?.(); window.rebuildGeometry?.();
        window.dispatchEvent(new CustomEvent('fumoca:splatsEdited'));
        endPlacing(`Done: ${r.changed.toLocaleString()} splats there took the copy's look. Ctrl+Z to undo. Place again for another spot.`);
      } else {
        const r = pasteSplats(s, piece, placed, { replace: mode === 'add' });
        finish();
        window.dispatchEvent(new CustomEvent('fumoca:splatsAdded'));
        endPlacing(`Done: ${r.added.toLocaleString()} splats put in${r.removed ? `, ${r.removed.toLocaleString()} under them removed` : ''}. Ctrl+Z to undo.`);
      }
    } catch (e) { window.cancelStudioHistory?.(); status(e.message || String(e), 'warn'); }
  }
  q('#rpDrop').addEventListener('click', drop);
  if (vp) {
    vp.addEventListener('pointerdown', (ev) => {
      if (!placing || ev.button !== 0) return;
      ev.preventDefault(); ev.stopImmediatePropagation();
      dragging = true; if (window.controls) window.controls.enabled = false;
      placeAt(pick(ev));
    }, true);
    vp.addEventListener('pointermove', (ev) => {
      if (!placing) return;
      // follows the mouse until you've dragged it somewhere; then it stays where you let go
      if (dragging || !placed) { ev.stopImmediatePropagation(); const now = performance.now(); if (now - lastMove < 33) return; lastMove = now; const p = pick(ev); if (p) placeAt(p); }
    }, true);
    window.addEventListener('pointerup', () => { if (dragging) { dragging = false; if (window.controls) window.controls.enabled = true; if (placed) status('Placed. Drag again to move it, Q / E to turn, Enter or ✓ Drop it.'); } }, true);
    window.addEventListener('keydown', (e) => {
      if (!placing || tag(e)) return;
      if (e.key === 'Escape') { endPlacing('Placing cancelled.'); return; }
      if (e.key === 'Enter') { e.preventDefault(); drop(); return; }
      const k = e.key.toLowerCase();
      if (k === 'q' || k === 'e') { e.preventDefault(); e.stopImmediatePropagation(); const t = q('#rpCopyTurn'); t.value = ((+t.value + (k === 'e' ? 15 : -15) + 540) % 360) - 180; t.dispatchEvent(new Event('input')); }
    }, true);
  }
  pasteBtns();
  return { setStamping, get stamping() { return stamping; } };
}

// Studio: mount into the Repair section when it exists
const mount = () => mountRepairPanel(document.getElementById('repairBody'));
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
