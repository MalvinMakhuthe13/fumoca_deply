/**
 * Colour the selection (like SuperSplat's Colour panel): tint, temperature,
 * saturation, brightness, black / white point and transparency on just the
 * selected splats. Changes the splats' own colour (the view-dependent shine is
 * kept), is undoable and is saved with the scan.
 */
const C0 = 0.28209479177387814;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const hexRgb = (h) => { const n = parseInt(String(h).replace('#', ''), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };

/** Pure colour maths (tested): one splat colour through the adjustments. */
export function adjustColour([r, g, b], a) {
  // white / black point
  const lo = a.black || 0, hi = 1 - (a.white || 0), span = Math.max(0.02, hi - lo);
  r = (r - lo) / span; g = (g - lo) / span; b = (b - lo) / span;
  // brightness
  const k = 1 + (a.brightness || 0);
  r *= k; g *= k; b *= k;
  // temperature: warm (+) adds red, takes blue
  const t = (a.temperature || 0) * 0.18;
  r += t; b -= t; g += t * 0.15;
  // saturation
  const lum = 0.299 * r + 0.587 * g + 0.114 * b, s = 1 + (a.saturation || 0);
  r = lum + (r - lum) * s; g = lum + (g - lum) * s; b = lum + (b - lum) * s;
  // tint: blend toward the tint colour, keeping the shading
  if (a.tintAmount > 0 && a.tint) {
    const [tr, tg, tb] = hexRgb(a.tint), m = a.tintAmount, L = 0.299 * r + 0.587 * g + 0.114 * b;
    const tl = Math.max(0.05, 0.299 * tr + 0.587 * tg + 0.114 * tb);
    // the tint colour at this splat's brightness; if that runs past white, ease toward white (keeps the shading)
    let cr = tr * (L / tl), cg = tg * (L / tl), cb = tb * (L / tl);
    const mx = Math.max(cr, cg, cb);
    if (mx > 1) { const k = (1 - L) / Math.max(1e-6, mx - L); cr = L + (cr - L) * k; cg = L + (cg - L) * k; cb = L + (cb - L) * k; }
    r = r * (1 - m) + cr * m; g = g * (1 - m) + cg * m; b = b * (1 - m) + cb * m;
  }
  return [clamp01(r), clamp01(g), clamp01(b)];
}

export function mountSelectionColour(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'selColourSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🎨 Colour the selection</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body">
      <div class="hint">Select splats (sphere brush ◯, lasso, box…), then adjust. Only the selection changes; Undo puts it back.</div>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Tint</span><input type="color" id="scTint" value="#ff6a3d" style="width:44px;height:22px;border:none;background:none"><span class="ctrl-val" id="scTintAmtVal">0%</span></div>
      <input type="range" id="scTintAmt" min="0" max="100" value="0">
      ${[['scTemp', 'Temperature', -100, 100], ['scSat', 'Saturation', -100, 100], ['scBright', 'Brightness', -100, 100], ['scBlack', 'Black point', 0, 50], ['scWhite', 'White point', 0, 50], ['scAlpha', 'Transparency', 0, 100]]
        .map(([id, l, mn, mx]) => `<div class="ctrl-row"><span class="ctrl-label">${l}</span><span class="ctrl-val" id="${id}Val">0</span></div><input type="range" id="${id}" min="${mn}" max="${mx}" value="0">`).join('')}
      <div class="btn-grid col2" style="margin-top:6px">
        <button type="button" class="ac-btn lime full" id="scApply">✓ Apply</button>
        <button type="button" class="ac-btn full" id="scReset">↺ Reset sliders</button>
      </div>
      <div class="hint" id="scInfo" style="margin-top:4px"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s);
  const ids = ['scTintAmt', 'scTemp', 'scSat', 'scBright', 'scBlack', 'scWhite', 'scAlpha'];
  let snap = null, commitT = 0;

  const vals = () => ({
    tint: q('#scTint').value, tintAmount: +q('#scTintAmt').value / 100,
    temperature: +q('#scTemp').value / 100, saturation: +q('#scSat').value / 100, brightness: +q('#scBright').value / 100,
    black: +q('#scBlack').value / 100, white: +q('#scWhite').value / 100, alpha: +q('#scAlpha').value / 100,
  });
  const info = (m) => { q('#scInfo').textContent = m; };

  /** Remember the selected splats' colours before changing them. */
  function take() {
    const S = window.S;
    if (!S?.selected || !S.alive) return null;
    const idx = [];
    for (let i = 0; i < S.selected.length; i++) if (S.selected[i] && S.alive[i]) idx.push(i);
    if (!idx.length) return null;
    window.beginStudioHistory?.('Colour the selection');
    const base = new Float32Array(idx.length * 3), op = new Float32Array(idx.length), painted = new Uint8Array(idx.length);
    idx.forEach((i, k) => {
      const p = S.paintColors, isP = p && p[i * 3] >= 0;
      painted[k] = isP ? 1 : 0;
      for (let c = 0; c < 3; c++) base[k * 3 + c] = isP ? p[i * 3 + c] : (S.colors?.[i * 3 + c] ?? 0.7);
      op[k] = S.opacity?.[i] ?? 1;
    });
    return { idx, base, op, painted };
  }
  function setDc(S, i, c, v) {
    const sh = S.shCoefficients, attr = `f_dc_${c}`;
    if (!sh) return;
    const dc = (v - 0.5) / C0;
    if (sh[attr] && typeof sh[attr] === 'object') sh[attr][i] = dc;
    else if (Array.isArray(S.shAttributes)) { const j = S.shAttributes.indexOf(attr); if (j >= 0 && sh.length) sh[i * S.shAttributes.length + j] = dc; }
  }
  function apply(preview = true) {
    const S = window.S;
    if (!snap) snap = take();
    if (!snap) { info('Select some splats first.'); return; }
    const a = vals();
    const { idx, base, op, painted } = snap;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k], out = adjustColour([base[k * 3], base[k * 3 + 1], base[k * 3 + 2]], a);
      for (let c = 0; c < 3; c++) {
        if (painted[k]) S.paintColors[i * 3 + c] = out[c];
        else { if (S.colors) S.colors[i * 3 + c] = out[c]; setDc(S, i, c, out[c]); }
      }
      if (S.opacity) S.opacity[i] = Math.max(0.002, op[k] * (1 - a.alpha));
    }
    window.rebuildGeometry?.();
    info(`${idx.length.toLocaleString()} splats${preview ? ' — release to see it photoreal' : ''}`);
  }
  // the photoreal view re-encodes the scan: only when a slider is let go
  const commit = () => { clearTimeout(commitT); commitT = setTimeout(() => window.FumocaStudioHooks?.commit?.(), 250); };
  function finish(label = 'Applied') {
    if (!snap) return;
    window.commitStudioHistory?.();
    info(`${label} to ${snap.idx.length.toLocaleString()} splats.`);
    snap = null;
    ids.forEach(id => { q('#' + id).value = 0; }); labels();
  }
  function labels() {
    q('#scTintAmtVal').textContent = q('#scTintAmt').value + '%';
    for (const id of ids.slice(1)) q('#' + id + 'Val').textContent = q('#' + id).value;
  }
  ids.forEach(id => {
    q('#' + id).addEventListener('input', () => { labels(); apply(true); });
    q('#' + id).addEventListener('change', commit);
  });
  q('#scTint').addEventListener('input', () => { if (+q('#scTintAmt').value === 0) { q('#scTintAmt').value = 60; labels(); } apply(true); });
  q('#scTint').addEventListener('change', commit);
  q('#scApply').addEventListener('click', () => { if (!snap) { info('Nothing changed yet.'); return; } window.FumocaStudioHooks?.commit?.(); finish(); });
  q('#scReset').addEventListener('click', () => { ids.forEach(id => { q('#' + id).value = 0; }); labels(); if (snap) { apply(false); commit(); } });
  // a new selection starts a new colour edit
  let lastSel = -1;
  setInterval(() => {
    const S = window.S; if (!S?.selected) return;
    let n = 0; for (let i = 0; i < S.selected.length; i += 97) n += S.selected[i];
    if (lastSel >= 0 && n !== lastSel && snap) finish('Kept');
    lastSel = n;
  }, 800);
  window.FumocaSelectionColour = { apply: (a = {}) => { for (const [k, v] of Object.entries(a)) { const el = q('#' + k); if (el) el.value = v; } labels(); apply(false); window.FumocaStudioHooks?.commit?.(); finish(); } };
  labels();
  return sec;
}
