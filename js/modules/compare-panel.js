/**
 * Studio: "Before / after" — two scans of the same place in one scene, lined
 * up (automatically, or by matching points in the Inside tab), with what
 * changed found, previewed here and saved for the published page.
 */
import * as THREE from 'three';
import { refineAlignment, transformSplats, estimateSpacing, snapPointToPlane } from './scan-link.js';
import { packMask, findChanges, normalizeCompare, CompareView } from './compare-scenes.js';
import { readRest } from './splat-rig-driver.js';

const take = (idx, n) => { const st = Math.max(1, Math.floor(idx.length / n)), out = []; for (let k = 0; k < idx.length; k += st) out.push(idx[k]); return out; };
const ry = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
const mv = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
function hist(vals, lo, bin, nb) { const h = new Float32Array(nb); for (const v of vals) { const k = Math.floor((v - lo) / bin); if (k >= 0 && k < nb) h[k]++; } return h; }
/** The turn (about up) that makes a scan's walls line up with the axes: where the splats pile up sharpest. */
export function wallYaw(P, idx, sp) {
  const pts = take(idx, 20000).map(i => [P[i * 3], P[i * 3 + 2]]);
  const score = (a) => {
    const c = Math.cos(a), s = Math.sin(a), xs = [], zs = [];
    for (const [x, z] of pts) { xs.push(c * x + s * z); zs.push(-s * x + c * z); }
    let sc = 0;
    for (const v of [xs, zs]) { let lo = Infinity, hi = -Infinity; for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; } const bin = Math.max(sp * 3, (hi - lo) / 1500), h = hist(v, lo, bin, Math.ceil((hi - lo) / bin) + 1); for (const x of h) sc += x * x; }
    return sc;
  };
  let best = 0, bs = -1;
  for (let d = 0; d < 90; d += 1) { const v = score(d * Math.PI / 180); if (v > bs) { bs = v; best = d; } }
  for (let d = best - 1; d <= best + 1; d += 0.2) { const v = score(d * Math.PI / 180); if (v > bs) { bs = v; best = d; } }
  return best * Math.PI / 180;
}
/**
 * The shift that best lays one scan's walls / floor / ceiling over the other's:
 * along each axis, slide the piles of splats over each other (1D cross-correlation).
 * a, b: point lists already turned into the same axis-aligned frame.
 */
export function pileShift(a, b, sp) {
  const t = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    let lo = Infinity, hi = -Infinity;
    for (const p of a) { if (p[k] < lo) lo = p[k]; if (p[k] > hi) hi = p[k]; }
    for (const p of b) { if (p[k] < lo) lo = p[k]; if (p[k] > hi) hi = p[k]; }
    const bin = Math.max(sp * 3, (hi - lo) / 2000), nb = Math.ceil((hi - lo) / bin) + 1;
    const ha = hist(a.map(p => p[k]), lo, bin, nb), hb = hist(b.map(p => p[k]), lo, bin, nb);
    const peak = (h) => { const m = h.reduce((x, y) => x + y, 0) / h.length; for (let i = 0; i < h.length; i++) h[i] = Math.max(0, h[i] - m); };
    peak(ha); peak(hb);
    const reach = Math.floor(nb * 0.4);
    let bestS = 0, bestV = -1;
    for (let sft = -reach; sft <= reach; sft++) { let v = 0; for (let i = Math.max(0, sft); i < Math.min(nb, nb + sft); i++) v += ha[i] * hb[i - sft]; if (v > bestV) { bestV = v; bestS = sft; } }
    t[k] = bestS * bin;
  }
  return t;
}
/** Starting guesses for laying B over A: the wall turn, four ways round, each with its wall shift. */
export function wallStarts(P, A, B, sp) {
  const ya = wallYaw(P, A, sp), yb = wallYaw(P, B, sp);
  const Ra = ry(ya), a = take(A, 60000).map(i => mv(Ra, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]));
  const out = [];
  for (let k = 0; k < 4; k++) {
    const Rb = ry(yb + k * Math.PI / 2), b = take(B, 60000).map(i => mv(Rb, [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]));
    const tl = pileShift(a, b, sp);
    // in the scene: turn B into the walls' frame, shift, turn back to A's frame
    const back = ry(-ya), R = ry(yb + k * Math.PI / 2 - ya);
    out.push({ R, s: 1, t: mv(back, tl) });
  }
  return out;
}

export function mountComparePanel(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'cmpSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">⇆ Before / after</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">Two scans of the same place — before and after renovations, a car before and after a wash, a building site over time. Add the second scan with <b>＋ Add splat</b>, then:</div>
      <div style="display:grid;grid-template-columns:auto 1fr;gap:6px;align-items:center;margin-top:8px;font-size:12px">
        <span>Before</span><select id="cmpA"></select>
        <span>After</span><select id="cmpB"></select>
        <span>Names</span><div style="display:flex;gap:4px"><input id="cmpLA" value="Before" maxlength="24" style="flex:1;min-width:0;padding:4px 6px;background:var(--surface2);border:1px solid var(--border2);border-radius:6px;color:var(--text)"><input id="cmpLB" value="After" maxlength="24" style="flex:1;min-width:0;padding:4px 6px;background:var(--surface2);border:1px solid var(--border2);border-radius:6px;color:var(--text)"></div>
      </div>
      <div class="btn-grid col2" style="margin-top:8px">
        <button type="button" class="ac-btn full" id="cmpAlign" title="Finds the turn and position that lay the scans over each other">🧲 Line them up</button>
        <button type="button" class="ac-btn full" id="cmpDiff">✦ Find what changed</button>
      </div>
      <div class="hint" style="margin-top:4px">Didn't land right? Line them up by hand: <b>Inside</b> tab → pick 3+ matching points on both scans → Line up.</div>
      <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label" id="cmpTL">Before</span><span class="ctrl-val" id="cmpTR">After</span></div>
      <input type="range" id="cmpT" min="0" max="100" value="100" style="width:100%" disabled>
      <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cmpHl" disabled> Show what changed (new in lime, gone in red)</label>
      <label style="display:flex;gap:6px;align-items:center;font-size:12px"><input type="checkbox" id="cmpPub"> Before / after on the published page</label>
      <div class="hint" id="cmpInfo" style="margin-top:4px"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s);
  const info = (m) => { q('#cmpInfo').textContent = m; };
  let changed = null, view = null;
  const restCache = new WeakMap();

  const groups = () => {
    const S = window.S; if (!S?.alive) return [];
    const L = (S.layers || []).filter(l => l.mask);
    const inAny = new Uint8Array(S.alive.length); for (const l of L) for (let i = 0; i < inAny.length; i++) if (l.mask[i]) inAny[i] = 1;
    const base = Uint8Array.from(inAny, (v, i) => (v || !S.alive[i] ? 0 : 1));
    // splats in no layer are the first scan (once a scan is added, the first one usually becomes a layer too)
    const out = base.some(v => v) ? [{ id: '__base', name: 'The first scan', mask: base }] : [];
    for (const l of L) out.push({ id: l.id, name: l.name || 'Added scan', mask: l.mask });
    return out;
  };
  function fill() {
    const g = groups(), a = q('#cmpA').value, b = q('#cmpB').value;
    const opts = g.map(x => `<option value="${String(x.id).replace(/"/g, '')}">${x.name.replace(/</g, '')}</option>`).join('');
    q('#cmpA').innerHTML = opts; q('#cmpB').innerHTML = opts;
    q('#cmpA').value = g.some(x => x.id === a) ? a : g[0]?.id || '';
    q('#cmpB').value = g.some(x => x.id === b) ? b : (g[1]?.id || g[0]?.id || '');
  }
  const idxOf = (id) => { const S = window.S, g = groups().find(x => String(x.id) === String(id)); const out = []; if (!g) return out; for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && g.mask[i]) out.push(i); return out; };
  const busy = async (label, fn) => { info(label + '…'); await new Promise(r => setTimeout(r, 30)); try { await fn(); } catch (e) { info(e.message || String(e)); } };

  q('#cmpAlign').addEventListener('click', () => busy('Lining up', async () => {
    const S = window.S, A = idxOf(q('#cmpA').value), B = idxOf(q('#cmpB').value);
    if (A.length < 100 || B.length < 100 || q('#cmpA').value === q('#cmpB').value) throw new Error('Choose two different scans (add the second with ＋ Add splat).');
    const ctr = (idx) => { const c = [0, 0, 0]; for (const i of idx) for (let k = 0; k < 3; k++) c[k] += S.positions[i * 3 + k]; return c.map(v => v / idx.length); };
    const ca = ctr(A), cb = ctr(B), sp = estimateSpacing(S.positions, A);
    void ca; void cb;
    // try the second scan turned four ways about the up axis; for each, find the shift
    // that lines up its walls, floor and ceiling (where the splats pile up along each axis)
    let best = null;
    for (const [k, T0] of wallStarts(S.positions, A, B, sp).entries()) {
      const yaw = k * Math.PI / 2;
      const fit = refineAlignment(S.positions, A, B, T0, { spacing: sp, scale: false, iterations: 20, samples: 2500, startRadius: sp * 12 });
      if (!best || fit.overlap - fit.rms / (sp * 20) > best.overlap - best.rms / (sp * 20)) best = fit;
      info(`Lining up… trying turn ${Math.round(yaw * 180 / Math.PI)}°`); await new Promise(r => setTimeout(r, 0));
    }
    // then settle the best start properly
    if (best) best = refineAlignment(S.positions, A, B, best.T, { spacing: sp, scale: false, iterations: 60, samples: 8000, startRadius: sp * 12 });
    if (!best || best.overlap < 0.08) throw new Error('Couldn’t find where they match: line them up by hand in the Inside tab.');
    window.FumocaStudioHooks?.pushHistory?.('Line up before / after');
    transformSplats(S, B, best.T);
    // walls and floors are flat: matching along the surface direction stops the scans sliding over each other
    info('Lining up… settling on the walls and floors'); await new Promise(r => setTimeout(r, 0));
    for (let round = 0; round < 3; round++) {
      const I = { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], s: 1, t: [0, 0, 0], q: [1, 0, 0, 0] };
      const snap = snapPointToPlane(S.positions, A, B, I, { spacing: sp, startRadius: sp * (round ? 6 : 20) });
      if (!(snap.overlap > 0.05)) break;
      transformSplats(S, B, snap.T);
      if (Math.hypot(...snap.T.t) < sp * 0.05) break;
    }
    await window.FumocaStudioHooks?.commit?.();
    info(`Lined up: ${(best.overlap * 100).toFixed(0)} % of the surfaces match. Now find what changed.`);
  }));

  q('#cmpDiff').addEventListener('click', () => busy('Comparing', async () => {
    const S = window.S, A = idxOf(q('#cmpA').value), B = idxOf(q('#cmpB').value);
    if (!A.length || !B.length) throw new Error('Choose the two scans first.');
    const r = estimateSpacing(S.positions, A) * 3;
    changed = findChanges(S.positions, A, B, r);
    info(`${changed.size.toLocaleString()} splats changed (${(changed.size / (A.length + B.length) * 100).toFixed(1)} %).`);
    preview();
    save();
  }));

  // ── preview here (Photoreal) ──
  function preview() {
    const mesh = window.FumocaSparkGaussian?.isEnabled?.() ? window.FumocaSparkGaussian.getMesh?.() : null;
    const d = get(true, { all: true });
    if (!mesh || !d) { q('#cmpT').disabled = q('#cmpHl').disabled = true; return; }
    try {
      // the scan's own opacity, read once per mesh (an earlier preview has already faded half of it)
      let rest = restCache.get(mesh);
      if (!rest) { rest = readRest(mesh); restCache.set(mesh, rest); }
      view = new CompareView(THREE, mesh, rest, d); view.set(q('#cmpT').value / 100, { highlight: q('#cmpHl').checked });
      q('#cmpT').disabled = false; q('#cmpHl').disabled = !d.changed;
    } catch (e) { info(e.message); }
  }
  q('#cmpT').addEventListener('input', () => view?.set(q('#cmpT').value / 100));
  q('#cmpHl').addEventListener('change', () => view?.set(view.t, { highlight: q('#cmpHl').checked }));
  ['#cmpA', '#cmpB'].forEach(id => q(id).addEventListener('change', () => { changed = null; preview(); save(); }));
  ['#cmpLA', '#cmpLB'].forEach(id => q(id).addEventListener('change', () => { q('#cmpTL').textContent = q('#cmpLA').value; q('#cmpTR').textContent = q('#cmpLB').value; save(); }));
  q('#cmpPub').addEventListener('change', () => { if (q('#cmpPub').checked && !get(true)) { q('#cmpPub').checked = false; info('Choose two different scans first.'); } save(); preview(); });
  const save = () => window.dispatchEvent(new CustomEvent('fumoca:compareChange'));

  /** Saved in the published file's order (live splats only). */
  function get(force = false, { all = false } = {}) {
    const S = window.S; if (!S?.alive || (!force && !q('#cmpPub').checked)) return null;
    const a = q('#cmpA').value, b = q('#cmpB').value; if (!a || !b || a === b) return null;
    const g = groups(), ga = g.find(x => String(x.id) === a), gb = g.find(x => String(x.id) === b); if (!ga || !gb) return null;
    const live = []; for (let i = 0; i < S.alive.length; i++) if (S.alive[i] || all) live.push(i);
    // Studio's own mesh keeps deleted splats (hidden): those are in neither scan
    const pick = (fn) => Uint8Array.from(live, i => (S.alive[i] ? fn(i) : 0));
    return normalizeCompare({
      before: packMask(pick(i => ga.mask[i])), after: packMask(pick(i => gb.mask[i])),
      changed: changed ? packMask(pick(i => (changed.has(i) ? 1 : 0))) : null,
      count: live.length, start: 1, labels: { before: q('#cmpLA').value, after: q('#cmpLB').value }, show: true,
    });
  }

  const refresh = () => setTimeout(fill, 300);
  window.addEventListener('fumoca:fileLoaded', () => { changed = null; view = null; q('#cmpPub').checked = false; refresh(); });
  for (const ev of ['fumoca:layersChanged', 'fumoca:splatsAdded', 'fumoca:splatsEdited']) window.addEventListener(ev, refresh);
  sec.addEventListener('pointerenter', fill);
  fill();
  const api = { get: () => get(false), preview };
  window.FumocaCompare = api;
  return api;
}
