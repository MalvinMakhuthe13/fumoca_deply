/**
 * Grow the selection to the whole piece: from a sphere-brush dab on a door,
 * spread through the splats that touch it and look like it, and stop at the
 * seams (gaps and colour changes) — then make it a part in one click.
 */
/** Pure: grow a selection through touching voxels of similar colour. Returns a Uint8Array mask. */
export function growPiece(positions, colors, alive, selected, { cell, tolerance = 0.12, maxSteps = 4e6 } = {}) {
  const n = alive.length, key = (x, y, z) => `${x},${y},${z}`;
  const vox = new Map();   // key → { idx:[], r,g,b }
  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    const k = key(Math.floor(positions[i * 3] / cell), Math.floor(positions[i * 3 + 1] / cell), Math.floor(positions[i * 3 + 2] / cell));
    let v = vox.get(k); if (!v) vox.set(k, v = { idx: [], r: 0, g: 0, b: 0 });
    v.idx.push(i); v.r += colors[i * 3]; v.g += colors[i * 3 + 1]; v.b += colors[i * 3 + 2];
  }
  for (const v of vox.values()) { v.r /= v.idx.length; v.g /= v.idx.length; v.b /= v.idx.length; }
  // what the piece looks like: the selection's own colours
  const seeds = []; let sr = 0, sg = 0, sb = 0, sn = 0;
  for (const [k, v] of vox) if (v.idx.some(i => selected[i])) { seeds.push(k); sr += v.r; sg += v.g; sb += v.b; sn++; }
  if (!sn) return null;
  sr /= sn; sg /= sn; sb /= sn;
  const seen = new Set(seeds), queue = seeds.slice();
  let steps = 0;
  while (queue.length && steps++ < maxSteps) {
    const k = queue.pop(), [x, y, z] = k.split(',').map(Number);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dy && !dz) continue;
      const nk = key(x + dx, y + dy, z + dz);
      if (seen.has(nk)) continue;
      const v = vox.get(nk); if (!v) continue;
      // looks like the piece (a seam, a window, a handle in another colour stops it)
      const d = Math.hypot(v.r - sr, v.g - sg, v.b - sb);
      if (d > tolerance) continue;
      seen.add(nk); queue.push(nk);
    }
  }
  const out = new Uint8Array(n);
  for (const k of seen) for (const i of vox.get(k).idx) out[i] = 1;
  return out;
}

export function mountPieceGrow(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'growSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🧲 Whole piece</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body">
      <div class="hint">Dab the door (or any piece) with the sphere brush ◯, then grow: the selection spreads over the piece and stops at its seams. Then make it a part that opens.</div>
      <div class="ctrl-row"><span class="ctrl-label">Stop at colour changes</span><span class="ctrl-val" id="growTolVal">12</span></div>
      <input type="range" id="growTol" min="3" max="40" value="12" title="Lower: stops at smaller colour changes">
      <div class="btn-grid col2" style="margin-top:6px">
        <button type="button" class="ac-btn lime full" id="growGo">🧲 Grow to the whole piece</button>
        <button type="button" class="ac-btn full" id="growPart">🚪 Make it a part</button>
      </div>
      <div class="hint" id="growInfo"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s), info = (m) => { q('#growInfo').textContent = m; };
  q('#growTol').addEventListener('input', () => { q('#growTolVal').textContent = q('#growTol').value; });
  q('#growGo').addEventListener('click', () => {
    const S = window.S; if (!S?.selected) return;
    let sel = 0; for (let i = 0; i < S.selected.length; i++) sel += S.selected[i];
    if (!sel) return info('Select a bit of the piece first (sphere brush ◯).');
    // voxel size from how dense the scan is
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], n = 0;
    for (let i = 0; i < S.alive.length; i += 7) if (S.alive[i]) { n++; for (let k = 0; k < 3; k++) { const v = S.positions[i * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } }
    const vol = Math.max(1e-12, (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])), count = n * 7;
    const cell = Math.cbrt(vol / count) * 2.2;
    window.FumocaStudioHooks?.pushHistory?.('Grow to the whole piece');
    const mask = growPiece(S.positions, S.colors, S.alive, S.selected, { cell, tolerance: +q('#growTol').value / 100 });
    if (!mask) return info('Nothing selected.');
    let m = 0; for (let i = 0; i < mask.length; i++) { if (mask[i]) { S.selected[i] = 1; m++; } }
    window.rebuildGeometry?.();
    info(`${m.toLocaleString()} splats selected (was ${sel.toLocaleString()}). Too much? Lower the slider and Undo. Too little? Raise it.`);
  });
  q('#growPart').addEventListener('click', () => {
    const tabs = document.querySelector('#leftTabs .ptab[data-tab="parts"]'); tabs?.click();
    setTimeout(() => { const b = document.getElementById('ptMake'); if (b) { b.scrollIntoView({ block: 'center' }); b.click(); } }, 250);
  });
  return sec;
}
