/**
 * Studio "Repair" section: Fast Fill and Clone Stamp (see splat-repair.js).
 * Every change is one undo step; new splats are full copies of real ones.
 */
import { fastFill, cloneStamp } from './splat-repair.js';

export function mountRepairPanel(body) {
  if (!body || body.dataset.mounted) return null;
  body.dataset.mounted = '1';
  body.innerHTML = `
    <div class="hint">Like Photoshop, for splats. No AI: everything added is a copy of real splats from your scan.</div>
    <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">🩹 Fast Fill</span></div>
    <div class="hint">Select what should go (a sticker, a reflection, a stand, the ragged edge of a hole), then press Fast Fill. It is removed and the surface around it is rebuilt across.</div>
    <div class="ctrl-row"><span class="ctrl-label">Look around it</span><span class="ctrl-val" id="rpRingVal">60%</span></div>
    <input type="range" id="rpRing" min="20" max="150" value="60" style="width:100%">
    <div class="ctrl-row"><span class="ctrl-label">Density</span><span class="ctrl-val" id="rpDensVal">1.0×</span></div>
    <input type="range" id="rpDens" min="50" max="200" value="100" style="width:100%">
    <button type="button" class="ac-btn lime full" id="rpFill" style="margin-top:4px">🩹 Fast Fill selection</button>
    <div class="ctrl-row" style="margin-top:12px"><span class="ctrl-label">🖌 Clone Stamp</span></div>
    <div class="hint">Turn it on, <b>Alt+click</b> (or press “Set source”, then click) on what to copy, then click or drag where it should go. Copies bend onto the surface there.</div>
    <div class="ctrl-row"><span class="ctrl-label">Stamp size</span><span class="ctrl-val" id="rpSizeVal">5%</span></div>
    <input type="range" id="rpSize" min="1" max="25" value="5" style="width:100%">
    <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px"><input type="checkbox" id="rpReplace" checked> Replace what's there (off = add on top)</label>
    <div style="display:flex;gap:6px;margin-top:6px">
      <button type="button" class="ac-btn" id="rpStamp" style="flex:2">🖌 Clone Stamp: off</button>
      <button type="button" class="ac-btn" id="rpSource" style="flex:1" disabled>Set source</button>
    </div>
    <div class="hint" id="rpStatus" role="status" style="margin-top:6px"></div>`;
  const q = (s) => body.querySelector(s);
  const status = (m, kind) => { q('#rpStatus').textContent = m; window.setStatus?.(m, kind); };
  const S = () => window.S;

  q('#rpRing').addEventListener('input', (e) => { q('#rpRingVal').textContent = e.target.value + '%'; });
  q('#rpDens').addEventListener('input', (e) => { q('#rpDensVal').textContent = (e.target.value / 100).toFixed(1) + '×'; });
  q('#rpSize').addEventListener('input', (e) => { q('#rpSizeVal').textContent = e.target.value + '%'; });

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
    reloadTimer = setTimeout(() => {
      const hooks = window.FumocaStudioHooks;
      Promise.resolve(hooks?.commit?.()).catch((e) => console.warn('[repair] photoreal reload', e))
        .finally(() => window.dispatchEvent(new CustomEvent('fumoca:splatsAdded')));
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
  function stampAt(p) {
    const s = S();
    // aligned, like Photoshop: the source moves with you as you drag
    const from = offset ? p.map((v, k) => v - offset[k]) : source;
    if (!offset) offset = p.map((v, k) => v - source[k]);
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
      if (!stamping || !down) return;
      ev.stopImmediatePropagation();
      const p = pick(ev); if (!p || !lastStamp) return;
      if (Math.hypot(p[0] - lastStamp[0], p[1] - lastStamp[1], p[2] - lastStamp[2]) > radius() * 0.8) stampAt(p);
    }, true);
    window.addEventListener('pointerup', () => { down = false; }, true);
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && stamping) setStamping(false); });
  }
  return { setStamping, get stamping() { return stamping; } };
}

// Studio: mount into the Repair section when it exists
const mount = () => mountRepairPanel(document.getElementById('repairBody'));
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
