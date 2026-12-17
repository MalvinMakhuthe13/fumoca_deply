/**
 * Measurements drawn in the 3D scene itself (Studio, published page, and any
 * video recorded from them): dimension lines with end ticks and a size label,
 * plus an optional box around the whole object (length × width × height).
 *
 * Saved as meta.present.measure:
 *   { show, unit, scale, items: [{ a:[x,y,z], b:[x,y,z], label }], box: { min:[..], max:[..] } | null }
 * Points are in the scan's own space; `scale` turns scan units into `unit`.
 */
const UNITS = ['units', 'mm', 'cm', 'm', 'in', 'ft'];
const pt = (p) => (Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) ? p.map(Number) : null);

export function normalizeMeasure(m) {
  if (!m || typeof m !== 'object') return null;
  const items = (Array.isArray(m.items) ? m.items : []).map(it => ({ a: pt(it?.a), b: pt(it?.b), label: String(it?.label || '').slice(0, 40), ...(Number.isFinite(+it?.err) && +it.err >= 0 ? { err: +it.err } : {}) })).filter(it => it.a && it.b).slice(0, 40);
  const box = m.box && pt(m.box.min) && pt(m.box.max) ? { min: pt(m.box.min), max: pt(m.box.max) } : null;
  return {
    show: m.show !== false,
    unit: UNITS.includes(m.unit) ? m.unit : 'units',
    scale: Number.isFinite(+m.scale) && +m.scale > 0 ? +m.scale : 1,
    // how sure the scale is (share of the length): from the calibration, or a LiDAR scan's typical error
    ...(Number.isFinite(+m.rel) && +m.rel >= 0 && +m.rel < 0.5 ? { rel: +m.rel } : {}),
    items, box,
  };
}

/**
 * How far off a measurement can be: where each end really is on the fuzzy splat
 * surface (err, source units) plus how sure the scale is (rel × length).
 */
export function lengthError(d, err = 0, { scale = 1, rel = 0 } = {}) {
  const e = (err || 0) * scale + Math.abs(d * scale) * (rel || 0);
  return Number.isFinite(e) ? e : 0;
}
/** "1.23 m ± 1.5 cm" */
export function formatLengthErr(d, err, m = {}) {
  const base = formatLength(d, m), e = lengthError(d, err, m);
  if (!(e > 0)) return base;
  const unit = m.unit || 'units';
  // small errors read better in a smaller unit
  if (unit === 'm' && e < 0.1) return `${base} ± ${(e * 100).toPrecision(2).replace(/\.0+$/, '')} cm`;
  if (unit === 'cm' && e < 1) return `${base} ± ${(e * 10).toPrecision(2).replace(/\.0+$/, '')} mm`;
  return `${base} ± ${e.toPrecision(2)} ${unit === 'units' ? 'units' : unit}`;
}

/** "4.52 m", "38 cm" — sensible digits for the unit. */
export function formatLength(d, { unit = 'units', scale = 1 } = {}) {
  const v = d * scale;
  if (!Number.isFinite(v)) return '—';
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(digits)} ${unit === 'units' ? 'units' : unit}`;
}

/** Length × width × height lines along the bottom edges of a box (y up). */
export function boxItems(min, max) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const dx = x1 - x0, dz = z1 - z0;
  const longX = dx >= dz;
  return [
    { a: [x0, y0, z1], b: [x1, y0, z1], label: longX ? 'Length' : 'Width' },
    { a: [x1, y0, z0], b: [x1, y0, z1], label: longX ? 'Width' : 'Length' },
    { a: [x1, y0, z0], b: [x1, y1, z0], label: 'Height' },
  ];
}

function labelTexture(THREE, text) {
  const c = document.createElement('canvas'), g = c.getContext('2d');
  const font = '600 44px system-ui, -apple-system, Segoe UI, sans-serif';
  g.font = font;
  const w = Math.ceil(g.measureText(text).width) + 48, h = 72;
  c.width = w; c.height = h;
  g.font = font;
  g.fillStyle = 'rgba(10,12,14,.82)';
  const r = 34; g.beginPath(); g.moveTo(r, 2); g.arcTo(w - 2, 2, w - 2, h - 2, r); g.arcTo(w - 2, h - 2, 2, h - 2, r); g.arcTo(2, h - 2, 2, 2, r); g.arcTo(2, 2, w - 2, 2, r); g.closePath(); g.fill();
  g.strokeStyle = 'rgba(200,255,0,.85)'; g.lineWidth = 3; g.stroke();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, w / 2, h / 2 + 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.minFilter = THREE.LinearFilter;
  return { t, aspect: w / h };
}

export class Measure3D {
  constructor(THREE, parent) {
    this.THREE = THREE; this.parent = parent;
    this.group = new THREE.Group(); this.group.name = 'fumoca-measurements'; this.group.renderOrder = 60;
    parent.add(this.group);
    this.labelHeight = 0.045;   // share of the screen height
  }
  clear() {
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      o.traverse?.(n => { n.geometry?.dispose?.(); if (n.material) { n.material.map?.dispose?.(); n.material.dispose?.(); } });
    }
  }
  set(data) {
    const T = this.THREE, m = normalizeMeasure(data);
    this.clear();
    if (!m || !m.show) return;
    const lineMat = () => new T.LineBasicMaterial({ color: 0xc8ff00, transparent: true, opacity: 0.95, depthTest: false });
    const items = [...m.items, ...(m.box ? boxItems(m.box.min, m.box.max) : [])];
    if (m.box) {
      const [x0, y0, z0] = m.box.min, [x1, y1, z1] = m.box.max;
      const geo = new T.EdgesGeometry(new T.BoxGeometry(x1 - x0, y1 - y0, z1 - z0));
      const box = new T.LineSegments(geo, new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.28, depthTest: false }));
      box.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); box.renderOrder = 60;
      this.group.add(box);
    }
    for (const it of items) {
      const a = new T.Vector3(...it.a), b = new T.Vector3(...it.b), d = a.distanceTo(b);
      if (!(d > 0)) continue;
      const g = new T.Group();
      const line = new T.Line(new T.BufferGeometry().setFromPoints([a, b]), lineMat());
      line.renderOrder = 61; g.add(line);
      // end ticks, square to the line
      const dir = b.clone().sub(a).normalize();
      let side = new T.Vector3(0, 1, 0).cross(dir); if (side.lengthSq() < 1e-6) side = new T.Vector3(1, 0, 0).cross(dir);
      side.normalize().multiplyScalar(d * 0.035);
      for (const p of [a, b]) { const t = new T.Line(new T.BufferGeometry().setFromPoints([p.clone().sub(side), p.clone().add(side)]), lineMat()); t.renderOrder = 61; g.add(t); }
      // the label: always faces you, always the same size on screen
      const text = `${it.label ? it.label + '  ' : ''}${it.err != null || m.rel ? formatLengthErr(d, it.err || 0, m) : formatLength(d, m)}`;
      const { t, aspect } = labelTexture(T, text);
      const sp = new T.Sprite(new T.SpriteMaterial({ map: t, depthTest: false, transparent: true, sizeAttenuation: false }));
      sp.scale.set(this.labelHeight * aspect, this.labelHeight, 1);
      sp.position.copy(a).add(b).multiplyScalar(0.5); sp.renderOrder = 62;
      g.add(sp);
      g.userData = { text, length: d };
      this.group.add(g);
    }
    this.data = m;
  }
  setVisible(on) { this.group.visible = !!on; }
  dispose() { this.clear(); this.parent.remove(this.group); }
}
