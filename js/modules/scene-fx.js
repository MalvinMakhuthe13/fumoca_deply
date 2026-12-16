/**
 * Living effects placed in the scan: barbecue / frying smoke, steam off a
 * coffee or a pot, a perfume mist cloud, fizz bubbles rising inside a bottle,
 * sparkles. Soft sprites that rise, spread, drift and fade — people can still
 * click, walk and interact through them.
 *
 * Each effect starts: always, when a part opens (the cap comes off → fizz), or
 * when a hotspot is pressed (nothing happens before the visitor sets it off).
 *
 * Saved as meta.present.effects: [{ id, kind, point:[3], size, amount, color, start }]
 *   start: 'always' | 'press' | 'part:<id>'    (point in the scan's own space)
 */
const KINDS = {
  smoke:    { label: '🔥 Barbecue / grill smoke', color: '#9a9a98', rise: 1.0, spread: 1.6, life: 3.2, alpha: 0.32, grow: 3.2, rate: 26, blend: 'normal' },
  frying:   { label: '🍳 Frying / sizzling steam', color: '#f4f1ea', rise: 1.3, spread: 1.1, life: 1.6, alpha: 0.28, grow: 2.4, rate: 34, blend: 'normal' },
  steam:    { label: '☕ Steam (coffee, pot, shower)', color: '#ffffff', rise: 0.8, spread: 0.7, life: 2.4, alpha: 0.22, grow: 2.6, rate: 16, blend: 'normal' },
  mist:     { label: '🧴 Mist cloud (perfume, humidifier)', color: '#eef6ff', rise: 0.15, spread: 1.4, life: 2.2, alpha: 0.2, grow: 2.8, rate: 22, blend: 'normal' },
  bubbles:  { label: '🫧 Fizz bubbles rising (inside a bottle / glass)', color: '#ffffff', rise: 1.6, spread: 0.25, life: 1.8, alpha: 0.75, grow: 1, rate: 40, blend: 'additive', bubble: true },
  sparkles: { label: '✨ Sparkles (magic, reveal)', color: '#fff3c4', rise: 0.4, spread: 1.0, life: 1.3, alpha: 0.9, grow: 0.6, rate: 30, blend: 'additive', sparkle: true },
};
export const FX_KINDS = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.label]));
const fin3 = (a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);

export function normalizeEffects(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 24).map((e, i) => e && fin3(e.point) && KINDS[e.kind] ? {
    id: String(e.id || 'fx' + i).replace(/[^\w-]/g, '').slice(0, 32) || 'fx' + i,
    kind: e.kind, point: e.point.map(Number),
    size: Number.isFinite(+e.size) && +e.size > 0 ? Math.min(1e4, +e.size) : 0.2,
    amount: Number.isFinite(+e.amount) ? Math.min(3, Math.max(0.1, +e.amount)) : 1,
    color: /^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : KINDS[e.kind].color,
    start: /^(always|press|part:[\w-]{1,40})$/.test(e.start || '') ? e.start : 'always',
    name: String(e.name || KINDS[e.kind].label.replace(/^\S+\s/, '')).replace(/[<>]/g, '').slice(0, 40),
  } : null).filter(Boolean);
}

function spriteTexture(THREE, kind) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  if (kind.bubble) {   // a ring with a highlight
    g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 3; g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2); g.stroke();
    g.fillStyle = 'rgba(255,255,255,.85)'; g.beginPath(); g.arc(23, 22, 6, 0, Math.PI * 2); g.fill();
  } else if (kind.sparkle) {
    const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32); grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.15, 'rgba(255,255,255,.6)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    g.fillStyle = 'rgba(255,255,255,.9)'; g.fillRect(31, 4, 2, 56); g.fillRect(4, 31, 56, 2);
  } else {   // a soft, slightly lumpy puff
    for (let k = 0; k < 6; k++) {
      const x = 32 + Math.cos(k) * 7, y = 32 + Math.sin(k * 1.7) * 7, r = 18 + (k % 3) * 4;
      const grd = g.createRadialGradient(x, y, 0, x, y, r); grd.addColorStop(0, 'rgba(255,255,255,.35)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/** One emitter: a pool of sprites. */
class Emitter {
  constructor(THREE, parent, fx, up) {
    this.T = THREE; this.fx = fx; this.k = KINDS[fx.kind]; this.up = up;
    this.on = fx.start === 'always'; this.parts = []; this.acc = 0;
    this.tex = spriteTexture(THREE, this.k);
    this.group = new THREE.Group(); this.group.name = 'fumoca-fx-' + fx.id; this.group.renderOrder = 45;
    parent.add(this.group);
    this.max = Math.round(this.k.rate * this.k.life * fx.amount * 1.3) + 4;
    for (let i = 0; i < this.max; i++) {
      const m = new THREE.SpriteMaterial({ map: this.tex, color: new THREE.Color(fx.color), transparent: true, opacity: 0, depthWrite: false, blending: this.k.blend === 'additive' ? THREE.AdditiveBlending : THREE.NormalBlending });
      const s = new THREE.Sprite(m); s.visible = false; s.renderOrder = 45;
      this.group.add(s); this.parts.push({ s, age: 0, life: 1, v: [0, 0, 0], r0: 1, alive: false, spin: 0 });
    }
  }
  setOn(on) { this.on = on === 'toggle' ? !this.on : !!on; }
  spawn() {
    const p = this.parts.find(x => !x.alive); if (!p) return;
    const k = this.k, sz = this.fx.size, up = this.up;
    const a = Math.random() * Math.PI * 2, r = Math.random() * sz * 0.25 * k.spread;
    // a random sideways direction square to "up"
    let sx = [1, 0, 0]; if (Math.abs(up[0]) > 0.9) sx = [0, 0, 1];
    const sy = [up[1] * sx[2] - up[2] * sx[1], up[2] * sx[0] - up[0] * sx[2], up[0] * sx[1] - up[1] * sx[0]];
    const sxx = [sy[1] * up[2] - sy[2] * up[1], sy[2] * up[0] - sy[0] * up[2], sy[0] * up[1] - sy[1] * up[0]];
    const off = [0, 1, 2].map(i => (sxx[i] * Math.cos(a) + sy[i] * Math.sin(a)) * r);
    p.s.position.set(this.fx.point[0] + off[0], this.fx.point[1] + off[1], this.fx.point[2] + off[2]);
    const speed = sz * k.rise * (0.7 + Math.random() * 0.6), drift = sz * 0.3 * k.spread;
    p.v = [0, 1, 2].map(i => up[i] * speed + (sxx[i] * (Math.random() - 0.5) + sy[i] * (Math.random() - 0.5)) * drift);
    p.age = 0; p.life = k.life * (0.75 + Math.random() * 0.5);
    p.r0 = sz * (k.bubble ? 0.06 + Math.random() * 0.05 : k.sparkle ? 0.12 : 0.35) * (0.7 + Math.random() * 0.6);
    p.spin = (Math.random() - 0.5) * 0.8; p.alive = true; p.s.visible = true;
  }
  step(dt, t) {
    const k = this.k;
    if (this.on) { this.acc += dt * k.rate * this.fx.amount; while (this.acc >= 1) { this.spawn(); this.acc -= 1; } }
    for (const p of this.parts) {
      if (!p.alive) continue;
      p.age += dt; const u = p.age / p.life;
      if (u >= 1) { p.alive = false; p.s.visible = false; continue; }
      // rise slows, a gentle sway from the air
      const sway = Math.sin(t * 1.3 + p.r0 * 50) * this.fx.size * 0.08 * k.spread;
      p.s.position.x += (p.v[0] * (1 - u * 0.5) + sway * this.up[2]) * dt;
      p.s.position.y += p.v[1] * (1 - u * 0.5) * dt;
      p.s.position.z += (p.v[2] * (1 - u * 0.5) - sway * this.up[0]) * dt;
      const r = p.r0 * (1 + u * (k.grow - 1));
      p.s.scale.set(r, r, r);
      p.s.material.rotation += p.spin * dt;
      // fade in fast, out slow (sparkles twinkle)
      const fade = Math.min(1, u * 8) * (1 - u) ** (k.bubble ? 0.4 : 1.6);
      p.s.material.opacity = k.alpha * fade * (k.sparkle ? 0.5 + 0.5 * Math.sin(t * 20 + p.r0 * 99) : 1);
    }
  }
  dispose() { this.group.parent?.remove(this.group); for (const p of this.parts) p.s.material.dispose(); this.tex.dispose(); }
}

/** All the scene's effects, running. parent: the splat mesh. up: the scan's up (its own space). */
export class SceneFx {
  constructor(THREE, parent, list, { up = [0, 1, 0] } = {}) {
    this.T = THREE; this.parent = parent; this.up = up; this.em = new Map();
    this.set(list);
    this._onPart = (e) => { const d = e.detail || {}; for (const m of this.em.values()) if (m.fx.start === 'part:' + d.id) m.setOn(d.to === 'open'); };
    globalThis.addEventListener('fumoca:partMove', this._onPart);
    let last = performance.now();
    const tick = (now) => { if (this.dead) return; const dt = Math.min(0.05, (now - last) / 1000); last = now; for (const m of this.em.values()) m.step(dt, now / 1000); this.raf = requestAnimationFrame(tick); };
    this.raf = requestAnimationFrame(tick);
  }
  set(list) {
    const fx = normalizeEffects(list);
    for (const [id, m] of this.em) { m.dispose(); this.em.delete(id); }
    for (const f of fx) this.em.set(f.id, new Emitter(this.T, this.parent, f, this.up));
  }
  /** Start / stop one effect ('toggle', true, false) — hotspots call this. */
  trigger(id, to = 'toggle') { const m = this.em.get(id); if (!m) return false; m.setOn(to); return true; }
  dispose() { this.dead = true; cancelAnimationFrame(this.raf); globalThis.removeEventListener('fumoca:partMove', this._onPart); for (const m of this.em.values()) m.dispose(); this.em.clear(); }
}
