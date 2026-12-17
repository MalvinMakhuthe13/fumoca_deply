/**
 * Grow the selection to the whole piece: from a sphere-brush dab on a door,
 * spread through the splats that touch it and look like it, and stop at the
 * seams (gaps, colour changes, and inside corners where it stands on a table or
 * against a wall — even the same colour) — then make it a part in one click.
 */
/** Pure: grow a selection through touching voxels of similar colour. Returns a Uint8Array mask. */
export function growPiece(positions, colors, alive, selected, { cell, tolerance = 0.12, maxSteps = 4e6, shape = true, crease = 35, viewFrom = null } = {}) {
  const n = alive.length, key = (x, y, z) => `${x},${y},${z}`;
  const vox = new Map();   // key → { idx:[], r,g,b }
  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    const k = key(Math.floor(positions[i * 3] / cell), Math.floor(positions[i * 3 + 1] / cell), Math.floor(positions[i * 3 + 2] / cell));
    let v = vox.get(k); if (!v) vox.set(k, v = { idx: [], r: 0, g: 0, b: 0 });
    v.idx.push(i); v.r += colors[i * 3]; v.g += colors[i * 3 + 1]; v.b += colors[i * 3 + 2];
    v.x = (v.x || 0) + positions[i * 3]; v.y = (v.y || 0) + positions[i * 3 + 1]; v.z = (v.z || 0) + positions[i * 3 + 2];
  }
  for (const v of vox.values()) { const m = v.idx.length; v.r /= m; v.g /= m; v.b /= m; v.x /= m; v.y /= m; v.z /= m; }
  // ── the shape: which way each bit of surface faces (outward, toward empty space) ──
  const cosCrease = Math.cos(crease * Math.PI / 180);
  const normalOf = (k) => {
    const v = vox.get(k); if (v.n !== undefined) return v.n;
    const [x, y, z] = k.split(',').map(Number), pts = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) { const w = vox.get(key(x + dx, y + dy, z + dz)); if (w) pts.push(w); }
    if (pts.length < 4) return (v.n = null);
    let mx = 0, my = 0, mz = 0; for (const w of pts) { mx += w.x; my += w.y; mz += w.z; } mx /= pts.length; my /= pts.length; mz /= pts.length;
    let a = 0, b = 0, c = 0, d = 0, e = 0, f = 0;
    for (const w of pts) { const px = w.x - mx, py = w.y - my, pz = w.z - mz; a += px * px; b += px * py; c += px * pz; d += py * py; e += py * pz; f += pz * pz; }
    // the flattest direction: power iteration on (trace·I − C)
    const t = a + d + f + 1e-12; let n = [0.577, 0.577, 0.577];
    for (let it = 0; it < 24; it++) {
      const m0 = (t - a) * n[0] - b * n[1] - c * n[2], m1 = -b * n[0] + (t - d) * n[1] - e * n[2], m2 = -c * n[0] - e * n[1] + (t - f) * n[2];
      const l = Math.hypot(m0, m1, m2) || 1; n = [m0 / l, m1 / l, m2 / l];
    }
    // how flat it is around here (a corner where two surfaces meet is not)
    const lmin = n[0] * (a * n[0] + b * n[1] + c * n[2]) + n[1] * (b * n[0] + d * n[1] + e * n[2]) + n[2] * (c * n[0] + e * n[1] + f * n[2]);
    v.flat = lmin / t < 0.045;
    // which way it faces: toward where you look from (every surface of a scan was seen from outside);
    // without a viewpoint, toward the emptier side
    if (viewFrom) { if (n[0] * (viewFrom[0] - v.x) + n[1] * (viewFrom[1] - v.y) + n[2] * (viewFrom[2] - v.z) < 0) n = n.map(q => -q); }
    else {
      let plus = 0, minus = 0;
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (let dz = -2; dz <= 2; dz++) {
        if (!vox.has(key(x + dx, y + dy, z + dz))) continue;
        const s2 = dx * n[0] + dy * n[1] + dz * n[2]; if (s2 > 0.5) plus++; else if (s2 < -0.5) minus++;
      }
      if (plus > minus || (plus === minus && n[1] < 0)) n = n.map(q => -q);
    }
    return (v.n = n);
  };
  // a step from A to B crosses an inside corner (a cup meeting the table, a box against a wall)
  // the facing a path last saw on flat surface: corner cells (half cup, half table) don't count
  const trusted = new Map();
  // where a path stands: a corner cell (half cup, half table) counts as the flat, selected surface around it
  const isCrease = (ka, kb) => {
    const A = vox.get(ka), B = vox.get(kb); normalOf(ka);
    const t = trusted.get(ka), na = t ? t.n : A.n, nb = normalOf(kb); if (!na || !nb || !B.flat) return false;   // a corner cell is the seam itself
    if (Math.abs(na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]) > cosCrease) return false;   // the surface carries on smoothly
    // the piece stands ON B's surface (a cup on the table, a box against the wall): we came from in front of it.
    // A convex edge (a rim, a box corner) has us level with or behind it — that one we cross.
    const pa = t ? t.p : [A.x, A.y, A.z];
    return nb[0] * (pa[0] - B.x) + nb[1] * (pa[1] - B.y) + nb[2] * (pa[2] - B.z) > 0.3 * cell;
  };
  // a big flat surface the piece rests on or stands against (floor, table, wall): found by
  // spreading over flat cells in the same plane; the selection's own faces don't count
  const planeOf = new Map(), MIN_PLANE = 160;
  const bigPlane = (kb) => {
    if (planeOf.has(kb)) return planeOf.get(kb);
    const B = vox.get(kb); normalOf(kb); if (!B.flat || !B.n) return false;
    const nb = B.n, region = [kb], seenP = new Set([kb]);
    for (let r = 0; r < region.length && region.length < MIN_PLANE * 4; r++) {
      const [x, y, z] = region[r].split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const kk = key(x + dx, y + dy, z + dz); if (seenP.has(kk) || !vox.has(kk)) continue; seenP.add(kk);
        const w = vox.get(kk); normalOf(kk);
        if (!w.flat || !w.n || Math.abs(w.n[0] * nb[0] + w.n[1] * nb[1] + w.n[2] * nb[2]) < 0.95) continue;
        if (Math.abs(nb[0] * (w.x - B.x) + nb[1] * (w.y - B.y) + nb[2] * (w.z - B.z)) > cell * 0.5) continue;
        region.push(kk);
      }
    }
    const big = region.length >= MIN_PLANE && !region.some(kk => seedSet.has(kk));
    for (const kk of region) planeOf.set(kk, big);
    return big;
  };
  // what the piece looks like: the selection's own colours
  const seeds = []; let sr = 0, sg = 0, sb = 0, sn = 0;
  for (const [k, v] of vox) if (v.idx.some(i => selected[i])) { seeds.push(k); sr += v.r; sg += v.g; sb += v.b; sn++; }
  if (!sn) return null;
  const seedSet = new Set(seeds);
  sr /= sn; sg /= sn; sb /= sn;
  const seen = new Set(seeds), queue = seeds.slice(), stopped = new Map();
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
      // …and the shape: stop where it meets something at an inside corner, even if the colour matches
      // a big floor / table / wall the piece stands on: never walk onto it — from a corner cell, a leg or
      // anything in front of it. (Over a convex edge onto the piece's own big face is fine: we come from behind its plane.)
      if (shape && bigPlane(nk) && (() => { const A = vox.get(k), B = vox.get(nk); return !A.flat || B.n[0] * (A.x - B.x) + B.n[1] * (A.y - B.y) + B.n[2] * (A.z - B.z) > 0.3 * cell; })()) { (stopped.get(k) || stopped.set(k, []).get(k)).push(nk); continue; }
      if (shape && isCrease(k, nk)) { (stopped.get(k) || stopped.set(k, []).get(k)).push(nk); continue; }
      // a corner cell takes the facing and place of the flat, already-selected surface around it (local: never drifts)
      if (shape) {
        normalOf(nk); const B = vox.get(nk);
        if (!(B.n && B.flat)) {
          const [x2, y2, z2] = nk.split(',').map(Number); let sx = 0, sy = 0, sz = 0, px = 0, py = 0, pz = 0, c = 0;
          for (let ex = -1; ex <= 1; ex++) for (let ey = -1; ey <= 1; ey++) for (let ez = -1; ez <= 1; ez++) {
            const kk = key(x2 + ex, y2 + ey, z2 + ez); if (!seen.has(kk) && kk !== k) continue;
            const w = vox.get(kk); if (!w?.flat || !w.n) continue;
            sx += w.n[0]; sy += w.n[1]; sz += w.n[2]; px += w.x; py += w.y; pz += w.z; c++;
          }
          const l = Math.hypot(sx, sy, sz);
          if (c && l > 1e-6) trusted.set(nk, { n: [sx / l, sy / l, sz / l], p: [px / c, py / c, pz / c] });
          else if (trusted.has(k)) trusted.set(nk, trusted.get(k));
        }
      }
      seen.add(nk); queue.push(nk);
    }
  }
  const out = new Uint8Array(n);
  for (const k of seen) {
    // at the edge: leave out the splats lying in the table's / wall's own surface
    const planes = (stopped.get(k) || []).map(kb => { const B = vox.get(kb); return { n: normalOf(kb), c: [B.x, B.y, B.z] }; }).filter(pl => pl.n);
    for (const i of vox.get(k).idx) {
      if (planes.length && !selected[i]) {
        const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
        if (planes.some(pl => Math.abs(pl.n[0] * (x - pl.c[0]) + pl.n[1] * (y - pl.c[1]) + pl.n[2] * (z - pl.c[2])) < cell * 0.3)) continue;
      }
      out[i] = 1;
    }
  }
  return out;
}

/**
 * Cell size for growing: from how close the splats sit where you dabbed (a whole-scene
 * average is far too coarse in a room — mostly air — and lets a cup melt into the table).
 */
export function growCell(positions, alive, selected, lo, hi, count) {
  const coarse = Math.cbrt(Math.max(1e-12, (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])) / Math.max(1, count)) * 2.2;
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const sel = []; for (let i = 0; i < alive.length; i++) if (selected[i] && alive[i]) sel.push(i);
  if (sel.length < 8) return coarse;
  const step = Math.max(1, Math.floor(sel.length / 1500)), pool = sel.filter((_, j) => j % step === 0), probe = pool.filter((_, j) => j % Math.max(1, Math.floor(pool.length / 150)) === 0);
  const nn = probe.map(i => { let best = Infinity; for (const j of pool) { if (j === i) continue; const d = Math.hypot(positions[i * 3] - positions[j * 3], positions[i * 3 + 1] - positions[j * 3 + 1], positions[i * 3 + 2] - positions[j * 3 + 2]); if (d > 0 && d < best) best = d; } return best; }).filter(Number.isFinite).sort((a, b) => a - b);
  if (!nn.length) return coarse;
  const near = nn[Math.floor(nn.length / 2)] * step ** (1 / 3);
  // a few splats across each cell; never so fine that a room takes forever
  return Math.min(coarse, Math.max(near * 6, diag / 350));
}

export function mountPieceGrow(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'growSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🧲 Whole piece</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body">
      <div class="hint">Dab the door (or any piece) with the sphere brush ◯, then grow: the selection spreads over the piece and stops at its seams and where it meets the table or wall — even a white cup on a white table. Then make it a part that opens.</div>
      <div class="ctrl-row"><span class="ctrl-label">Stop at colour changes</span><span class="ctrl-val" id="growTolVal">12</span></div>
      <input type="range" id="growTol" min="3" max="40" value="12" title="Lower: stops at smaller colour changes">
      <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px" title="Stops where the object meets the table, floor or wall (an inside corner), even when they are the same colour"><input type="checkbox" id="growShape" checked> Stop where it meets the table / wall (shape, not just colour)</label>
      <div class="ctrl-row" id="growCreaseRow"><span class="ctrl-label">Corner sharpness</span><span class="ctrl-val" id="growCreaseVal">35°</span></div>
      <input type="range" id="growCrease" min="15" max="80" value="35" title="Lower: stops at gentler bends (use if it still spills onto the table)">
      <div class="btn-grid col2" style="margin-top:6px">
        <button type="button" class="ac-btn lime full" id="growGo">🧲 Grow to the whole piece</button>
        <button type="button" class="ac-btn full" id="growPart">🚪 Make it a part</button>
      </div>
      <div class="hint" style="margin-top:8px">Big things, or the same colour as around them (a silver car on a grey road)? <b>Cut it out from 2–3 angles</b>: draw round it, turn the view, draw round it again — only what's inside every outline stays.</div>
      <div style="display:flex;gap:6px;margin-top:4px"><button type="button" class="ac-btn full" id="growCarve" style="flex:2">✂️ Cut out from angles</button><button type="button" class="ac-btn full" id="growCarveDone" style="flex:1" disabled>Done</button></div>
      <button type="button" class="ac-btn lime full" id="growSplit" style="margin-top:6px;width:100%" title="The cap and the table become two separate things: the table is filled where the cap hid it, the cap can be picked up and moved">✂️ Separate it from the table &amp; fill under it</button>
      <div class="hint" id="growInfo"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s), info = (m) => { q('#growInfo').textContent = m; };
  q('#growTol').addEventListener('input', () => { q('#growTolVal').textContent = q('#growTol').value; });
  q('#growCrease').addEventListener('input', () => { q('#growCreaseVal').textContent = q('#growCrease').value + '°'; });
  q('#growShape').addEventListener('change', () => { q('#growCreaseRow').style.display = q('#growCrease').style.display = q('#growShape').checked ? '' : 'none'; });
  q('#growGo').addEventListener('click', () => {
    const S = window.S; if (!S?.selected) return;
    let sel = 0; for (let i = 0; i < S.selected.length; i++) sel += S.selected[i];
    if (!sel) return info('Select a bit of the piece first (sphere brush ◯).');
    // voxel size from how dense the scan is
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], n = 0;
    for (let i = 0; i < S.alive.length; i += 7) if (S.alive[i]) { n++; for (let k = 0; k < 3; k++) { const v = S.positions[i * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } }
    const cell = growCell(S.positions, S.alive, S.selected, lo, hi, n * 7);
    window.FumocaStudioHooks?.pushHistory?.('Grow to the whole piece');
    const mask = growPiece(S.positions, S.colors, S.alive, S.selected, { cell, tolerance: +q('#growTol').value / 100, shape: q('#growShape').checked, crease: +q('#growCrease').value, viewFrom: (() => { const c = window.camera?.position?.clone?.(); if (!c) return null; if (S.points?.worldToLocal) S.points.worldToLocal(c); return [c.x, c.y, c.z]; })() });
    if (!mask) return info('Nothing selected.');
    let m = 0; for (let i = 0; i < mask.length; i++) { if (mask[i]) { S.selected[i] = 1; m++; } }
    window.rebuildGeometry?.();
    info(`${m.toLocaleString()} splats selected (was ${sel.toLocaleString()}). Spilled onto the table? Undo, lower “Corner sharpness” or the colour slider. Too little? Raise them.`);
  });
  q('#growCarve').addEventListener('click', () => {
    if (!window.FumocaCarve) return;
    window.FumocaCarve.start(); q('#growCarveDone').disabled = false; q('#growCarve').classList.add('lime');
    info('Draw round the object with the lasso (or a box). Turn the view, draw round it again. 2–3 angles, then Done.');
  });
  q('#growCarveDone').addEventListener('click', () => {
    const n = window.FumocaCarve?.stop() || 0; q('#growCarveDone').disabled = true; q('#growCarve').classList.remove('lime');
    let k = 0; const S = window.S; for (let i = 0; i < (S?.selected?.length || 0); i++) k += S.selected[i];
    info(n ? `Cut out from ${n} angle${n > 1 ? 's' : ''}: ${k.toLocaleString()} splats. Now ✂️ Separate it (the ground it stands on is left behind).` : 'Nothing drawn.');
  });
  window.addEventListener('fumoca:carveStep', (e) => info(`Angle ${e.detail.n}: ${e.detail.count.toLocaleString()} splats kept. Turn the view and draw round it again, or press Done.`));
  q('#growSplit').addEventListener('click', async () => {
    const S = window.S; if (!S?.selected) return;
    const idx = []; for (let i = 0; i < S.selected.length; i++) if (S.selected[i] && S.alive[i]) idx.push(i);
    if (idx.length < 20) return info('Select the object first: dab it with the sphere brush ◯, then 🧲 Grow.');
    info('Separating…'); await new Promise(r => setTimeout(r, 30));
    try {
      const { separateFromSupport } = await import('./separate-object.js');
      window.beginStudioHistory?.('Separate from the table');
      const r = separateFromSupport(S, idx);
      if (S.fileType !== 'ply') S.fileType = 'ply';
      S.sourceBuffer = null;   // rows were added: export rebuilds the file from the arrays
      S.selected.fill(0); for (const i of r.object) S.selected[i] = 1;
      window.commitStudioHistory?.();
      window.rebuildGeometry?.(); window.FumocaGaussianRenderer?.invalidateSort?.();
      info(`Separated (${r.completed ? r.completed.toLocaleString() + ' more of it found down to the table, ' : ''}the table got ${r.toTable.length.toLocaleString()} splats back and ${r.added.toLocaleString()} new ones where the object hid it). Making the object a part you can pick up…`);
      // Photoreal reloads with the new rows, then the object becomes a part visitors can pick up, carry and put down
      await Promise.resolve(window.FumocaStudioHooks?.commit?.()).catch(() => {});
      window.dispatchEvent(new CustomEvent('fumoca:splatsAdded'));
      document.querySelector('#leftTabs .ptab[data-tab="parts"]')?.click();
      await new Promise(res => setTimeout(res, 400));
      const k = document.getElementById('ptKind'); if (k) { k.value = 'grabbable'; k.dispatchEvent(new Event('change')); }
      document.getElementById('ptMake')?.click();
      // its baked shadow was lifted off the table: a soft one now goes with it
      await new Promise(res => setTimeout(res, 300));
      { const p = window.FumocaParts?.list?.().slice(-1)[0]; if (p) window.FumocaParts.updatePart?.(p.id, { shadow: true }); }
      info(`Done: two separate things. The surface under it is filled in (${r.added.toLocaleString()} new splats); the object is a part you can pick up — try 🎮 Play in Parts. Fix any seam with Repair → Clone stamp / Copy & drop.`);
    } catch (e) { info(e.message || String(e)); }
  });
  q('#growPart').addEventListener('click', () => {
    const tabs = document.querySelector('#leftTabs .ptab[data-tab="parts"]'); tabs?.click();
    setTimeout(() => { const b = document.getElementById('ptMake'); if (b) { b.scrollIntoView({ block: 'center' }); b.click(); } }, 250);
  });
  return sec;
}
