/**
 * Before / after: two scans of the same place (a house before and after
 * renovations, a car before and after a wash, a site before and after
 * building), lined up in one scene. Visitors slide between them, flip with a
 * button, or show what changed — and can still walk through (collision).
 *
 * Saved as meta.present.compare:
 *   { before: "<base64 bitmask>", after: "<base64 bitmask>", changed: "<base64 bitmask>" | null,
 *     count, start: 0..1, labels: { before, after }, show }
 * The masks are one bit per splat in the published file's order.
 */
const enc = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const dec = (b64) => { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };

export function packMask(flags) { const out = new Uint8Array(Math.ceil(flags.length / 8)); for (let i = 0; i < flags.length; i++) if (flags[i]) out[i >> 3] |= 1 << (i & 7); return enc(out); }
export function unpackMask(b64, count) { const u = dec(b64), out = new Uint8Array(count); for (let i = 0; i < count; i++) out[i] = (u[i >> 3] >> (i & 7)) & 1; return out; }

export function normalizeCompare(c) {
  if (!c || typeof c !== 'object' || typeof c.before !== 'string' || typeof c.after !== 'string' || !(c.count > 0)) return null;
  return {
    before: c.before, after: c.after, changed: typeof c.changed === 'string' ? c.changed : null, count: c.count | 0,
    start: Number.isFinite(+c.start) ? Math.min(1, Math.max(0, +c.start)) : 1,
    labels: { before: String(c.labels?.before || 'Before').slice(0, 24), after: String(c.labels?.after || 'After').slice(0, 24) },
    show: c.show !== false,
  };
}

/**
 * What changed: a splat of one scan with nothing of the other scan near it.
 * positions: all splats; a, b: index lists; r: how near counts as "the same".
 */
export function findChanges(positions, a, b, r) {
  const cell = r, key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  const grid = (idx) => { const g = new Map(); for (const i of idx) { const k = key(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]); let l = g.get(k); if (!l) g.set(k, l = []); l.push(i); } return g; };
  const near = (g, i) => {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const l = g.get(`${cx + dx},${cy + dy},${cz + dz}`); if (!l) continue;
      for (const j of l) { const ex = positions[j * 3] - x, ey = positions[j * 3 + 1] - y, ez = positions[j * 3 + 2] - z; if (ex * ex + ey * ey + ez * ez <= r * r) return true; }
    }
    return false;
  };
  const ga = grid(a), gb = grid(b), changed = new Set();
  for (const i of b) if (!near(ga, i)) changed.add(i);   // new in "after"
  for (const i of a) if (!near(gb, i)) changed.add(i);   // gone from "before"
  return changed;
}

/** Shows before / after / a blend on a Spark splat mesh (rewrites opacity and tint in place). */
export class CompareView {
  constructor(THREE, mesh, rest, data) {
    this.T = THREE; this.mesh = mesh; this.rest = rest;
    this.d = normalizeCompare(data);
    if (!this.d || this.d.count !== rest.count) throw new Error('This before / after doesn’t match the scan.');
    this.before = unpackMask(this.d.before, rest.count); this.after = unpackMask(this.d.after, rest.count);
    this.changed = this.d.changed ? unpackMask(this.d.changed, rest.count) : null;
    this.t = this.d.start; this.highlight = false;
    this._v = { c: new THREE.Vector3(), s: new THREE.Vector3(), q: new THREE.Quaternion(), col: new THREE.Color() };
    this.write();
  }
  /** t: 0 = before only, 1 = after only, between = both, faded. */
  set(t, { highlight = this.highlight } = {}) { this.t = Math.min(1, Math.max(0, t)); this.highlight = highlight; this.write(); }
  write() {
    const splats = this.mesh.packedSplats || this.mesh.splats; if (!splats?.setSplat) return;
    const r = this.rest, { c, s, q, col } = this._v, t = this.t;
    // the fade is short in the middle: a clean swap rather than a double image
    const wa = Math.min(1, Math.max(0, (t - 0.25) / 0.5)), wb = 1 - wa;
    for (let i = 0; i < r.count; i++) {
      const inA = this.before[i], inB = this.after[i];
      if (!inA && !inB) continue;
      let w = inA && inB ? 1 : inA ? wb : wa;
      // showing changes: what was removed stays as a red ghost, what was added shows in lime
      if (this.highlight && this.changed?.[i]) w = Math.max(w, inA ? 0.55 : 0.9);
      c.set(r.positions[i * 3], r.positions[i * 3 + 1], r.positions[i * 3 + 2]);
      s.set(r.scales[i * 3], r.scales[i * 3 + 1], r.scales[i * 3 + 2]);
      q.set(r.rotations[i * 4 + 1], r.rotations[i * 4 + 2], r.rotations[i * 4 + 3], r.rotations[i * 4]);
      let R = r.colors[i * 3], G = r.colors[i * 3 + 1], B = r.colors[i * 3 + 2];
      if (this.highlight && this.changed) {
        if (this.changed[i]) { const k = 0.55, tint = inB ? [0.78, 1, 0] : [1, 0.25, 0.2]; R = R * (1 - k) + tint[0] * k; G = G * (1 - k) + tint[1] * k; B = B * (1 - k) + tint[2] * k; }
        else { R *= 0.45; G *= 0.45; B *= 0.45; }   // what stayed the same steps back
      }
      col.setRGB(R, G, B);
      splats.setSplat(i, c, s, q, r.opacity[i] * w, col);
    }
    splats.needsUpdate = true; this.mesh.updateVersion?.();
  }
  /** Glide to t over ms. */
  go(to, ms = 700) {
    cancelAnimationFrame(this._raf);
    const from = this.t, t0 = performance.now();
    const step = (now) => { const k = Math.min(1, (now - t0) / ms), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; this.set(from + (to - from) * e); if (k < 1) this._raf = requestAnimationFrame(step); };
    this._raf = requestAnimationFrame(step);
  }
  /** Both scans fully shown again, in their own colours (Studio, when the preview is switched off). */
  restore() { this.highlight = false; const a = this.after; this.after = new Uint8Array(a.length).fill(1); this.t = 1; this.write(); this.after = a; }
}

/** The visitor's Before | After bar with a slider and a "what changed" switch. */
export function mountCompareBar(view, host = document.body) {
  const d = view.d, bar = document.createElement('div');
  bar.className = 'fumoca-compare-bar';
  bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);top:calc(14px + env(safe-area-inset-top));z-index:61;display:flex;gap:8px;align-items:center;padding:6px 10px;border-radius:999px;background:rgba(10,12,14,.78);backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.14);font:600 12px/1 system-ui,sans-serif;color:#fff;max-width:calc(100vw - 24px)';
  const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  bar.innerHTML = `<button type="button" data-c="0" style="all:unset;cursor:pointer;padding:6px 10px;border-radius:999px">${esc(d.labels.before)}</button>
    <input type="range" min="0" max="100" value="${Math.round(view.t * 100)}" aria-label="Before to after" style="width:min(36vw,220px);accent-color:#c8ff00">
    <button type="button" data-c="1" style="all:unset;cursor:pointer;padding:6px 10px;border-radius:999px">${esc(d.labels.after)}</button>
    ${view.changed ? '<button type="button" data-c="hl" title="Show what changed" style="all:unset;cursor:pointer;padding:6px 10px;border-radius:999px;border:1px solid rgba(255,255,255,.2)">✦ Changes</button>' : ''}`;
  const slider = bar.querySelector('input');
  const sync = () => {
    bar.querySelectorAll('[data-c="0"],[data-c="1"]').forEach(b => { const on = (b.dataset.c === '1') === (view.t >= 0.5); b.style.background = on ? '#c8ff00' : 'transparent'; b.style.color = on ? '#111' : '#fff'; });
    const hl = bar.querySelector('[data-c="hl"]'); if (hl) { hl.style.background = view.highlight ? '#fff' : 'transparent'; hl.style.color = view.highlight ? '#111' : '#fff'; }
    slider.value = Math.round(view.t * 100);
  };
  let raf = 0;
  slider.addEventListener('input', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { view.set(slider.value / 100); sync(); }); });
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-c]'); if (!b) return;
    if (b.dataset.c === 'hl') { view.set(view.t, { highlight: !view.highlight }); sync(); return; }
    view.go(+b.dataset.c); setTimeout(sync, 750); sync();
  });
  host.appendChild(bar); sync();
  return bar;
}
