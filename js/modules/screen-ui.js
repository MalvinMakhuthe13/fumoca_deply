// Interactive screens: a phone / laptop / car display in the scan shows pages
// (screenshots, recordings) that visitors swipe through right on the device,
// and tap to go on. Built on the Product guide's screens (tutorial.js).
import { safeMediaUrl } from './safe-url.js';

const str = (v, n) => (typeof v === 'string' ? v.replace(/[<>]/g, '').trim().slice(0, n) : '');

export function normalizePage(p, i = 0) {
  if (!p || typeof p !== 'object' || !safeMediaUrl(p.media)) return null;
  const tap = typeof p.tap === 'string' && /^(next|none|[\w-]{1,32})$/.test(p.tap) ? p.tap : 'next';
  return { id: String(p.id || 'page' + i).replace(/[^\w-]/g, '').slice(0, 32) || 'page' + i, name: str(p.name, 40) || `Page ${i + 1}`, media: p.media, tap };
}
export function normalizePages(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.slice(0, 24).map(normalizePage).filter(p => p && !seen.has(p.id) && seen.add(p.id));
}
/** Which page a tap leads to (index), or -1 to stay. */
export function tapTarget(pages, index) {
  const p = pages[index]; if (!p) return -1;
  if (p.tap === 'none') return -1;
  if (p.tap === 'next') return pages.length > 1 ? (index + 1) % pages.length : -1;
  const j = pages.findIndex(x => x.id === p.tap);
  return j >= 0 ? j : -1;
}
/** Content rotation (0/90/180/270) so upright pictures sit upright on the device. */
export function autoRotation(planeW, planeH, imgW, imgH, flip = false) {
  const planeTall = planeH > planeW, imgTall = imgH > imgW;
  return planeTall === imgTall ? (flip ? 180 : 0) : (flip ? 270 : 90);
}

export class InteractiveScreens {
  /** opts: { THREE, parent (Object3D the screens are in), camera: () => Camera, dom (canvas), controls: () => controls } */
  constructor({ THREE, parent, camera, dom, controls }) {
    this.T = THREE; this.parent = parent; this.cam = typeof camera === 'function' ? camera : () => camera;
    this.ctl = typeof controls === 'function' ? controls : () => controls;
    this.dom = dom; this.items = new Map(); this.raf = 0; this.drag = null;
    this._down = (e) => this.onDown(e); this._move = (e) => this.onMove(e); this._up = (e) => this.onUp(e);
    dom.addEventListener('pointerdown', this._down, true);
    dom.addEventListener('pointermove', this._move, true);
    window.addEventListener('pointerup', this._up, true);
    window.addEventListener('pointercancel', this._up, true);
    this._ray = new THREE.Raycaster(); this._ndc = new THREE.Vector2();
  }

  /** screens: normalised screens; only those with pages are interactive. */
  setScreens(screens) {
    const live = (screens || []).filter(s => s.interactive !== false && s.pages?.length);
    for (const id of [...this.items.keys()]) if (!live.some(s => s.id === id)) this._remove(id);
    for (const s of live) {
      let it = this.items.get(s.id);
      if (!it) {
        const T = this.T, canvas = document.createElement('canvas');
        const tex = new T.CanvasTexture(canvas); tex.colorSpace = T.SRGBColorSpace ?? tex.colorSpace;
        // the picture is on the front only; from behind you see the dark back of the device
        const mesh = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ map: tex, transparent: true, side: T.FrontSide, toneMapped: false, depthWrite: false }));
        mesh.name = 'fumoca-interactive-screen'; mesh.renderOrder = 31;
        const back = new T.Mesh(mesh.geometry, new T.MeshBasicMaterial({ color: 0x0b0c0e, side: T.BackSide, transparent: true, opacity: 0.92, depthWrite: false }));
        back.renderOrder = 31; mesh.add(back);
        this.parent.add(mesh);
        it = { mesh, canvas, tex, index: 0, offset: 0, anim: null, media: new Map(), on: !s.startsOff, power: s.startsOff ? 0 : 1, home: !!s.menu };
        this.items.set(s.id, it);
      }
      it.s = s; it.index = Math.min(it.index, s.pages.length - 1);
      this._place(it);
      this._load(it).then(() => this._draw(it));
    }
    this._kick();
  }

  _place(it) {
    const T = this.T, s = it.s;
    const u = new T.Vector3(...s.u), v = new T.Vector3(...s.v);
    const nrm = new T.Vector3().crossVectors(u, v).normalize(); if (s.flip) nrm.negate();
    const x = u.clone().normalize(), y = s.flip ? v.clone().normalize().negate() : v.clone().normalize();
    const z = new T.Vector3().crossVectors(x, y).normalize();
    it.mesh.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z));
    it.mesh.scale.set(u.length() * 2, v.length() * 2, 1);
    it.mesh.position.set(...s.center).addScaledVector(nrm, (s.offset ?? 0.002) * 1.5);
    // canvas: 1024 on the long side, the screen's own shape
    const W = u.length(), H = v.length(), k = 1024 / Math.max(W, H);
    it.canvas.width = Math.max(64, Math.round(W * 2 * k / 2)); it.canvas.height = Math.max(64, Math.round(H * 2 * k / 2));
  }

  async _load(it) {
    for (const p of it.s.pages) {
      if (it.media.has(p.media)) continue;
      const url = safeMediaUrl(p.media); if (!url) continue;
      if (/\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url)) {
        const vid = document.createElement('video');
        Object.assign(vid, { src: url, crossOrigin: 'anonymous', muted: true, loop: true, playsInline: true });
        if (it.on !== false) vid.play().catch(() => {});
        it.media.set(p.media, { el: vid, w: () => vid.videoWidth || 9, h: () => vid.videoHeight || 16, video: true });
      } else {
        const img = new Image(); img.crossOrigin = 'anonymous';
        const ok = await new Promise(r => { img.onload = () => r(true); img.onerror = () => r(false); img.src = url; });
        if (ok) it.media.set(p.media, { el: img, w: () => img.naturalWidth, h: () => img.naturalHeight });
      }
    }
  }

  _rot(it) {
    if (Number.isFinite(it.s.rotate) && it.s.rotate % 90 === 0) return ((it.s.rotate % 360) + 360) % 360;
    const first = it.media.get(it.s.pages[0]?.media);
    return first ? autoRotation(it.canvas.width, it.canvas.height, first.w(), first.h(), false) : 0;
  }

  /** Draw: the current page slid by `offset` (content widths), its neighbour beside it, and dots. */
  _draw(it) {
    const c = it.canvas, g = c.getContext('2d'), rot = this._rot(it), side = rot % 180 !== 0;
    // switched off: a black glass screen (with the old-TV "line" while switching off / on)
    if (it.power < 1) {
      g.save(); g.fillStyle = '#050607'; g.fillRect(0, 0, c.width, c.height);
      const p = it.power;
      if (p > 0) {
        const h = c.height * Math.max(0.006, p * p), w = c.width * Math.min(1, 0.15 + p * 1.6);
        g.globalAlpha = Math.min(1, p * 3); g.fillStyle = '#e8f4ff';
        g.fillRect((c.width - w) / 2, (c.height - h) / 2, w, h);
      }
      // a soft reflection so it still reads as glass
      const gr = g.createLinearGradient(0, 0, c.width, c.height); gr.addColorStop(0, 'rgba(255,255,255,.07)'); gr.addColorStop(0.5, 'rgba(255,255,255,0)');
      g.globalAlpha = 1; g.fillStyle = gr; g.fillRect(0, 0, c.width, c.height);
      g.restore(); it.tex.needsUpdate = true;
      if (p > 0.85) { /* the picture comes up under the line */ } else return;
    }
    const cw = side ? c.height : c.width, ch = side ? c.width : c.height;
    if (it.s.menu && it.home) { this._drawMenu(it, g, c, cw, ch, rot); return; }
    g.save(); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2); g.rotate(rot * Math.PI / 180); g.translate(-cw / 2, -ch / 2);
    const n = it.s.pages.length, cover = (m, x) => {
      if (!m) return; const iw = m.w(), ih = m.h(); if (!iw || !ih) return;
      const s = Math.max(cw / iw, ch / ih), w = iw * s, h = ih * s;
      g.drawImage(m.el, x + (cw - w) / 2, (ch - h) / 2, w, h);
    };
    const pageAt = (k) => it.media.get(it.s.pages[((k % n) + n) % n]?.media);
    const off = it.offset * cw;
    cover(pageAt(it.index), -off);
    if (it.offset > 0.001 && (it.index < n - 1 || it.s.loop)) cover(pageAt(it.index + 1), cw - off);
    if (it.offset < -0.001 && (it.index > 0 || it.s.loop)) cover(pageAt(it.index - 1), -cw - off);
    if (it.s.menu) {   // ⌂ back to the menu
      const r = Math.min(cw, ch) * 0.06, x = r * 1.6, y = r * 1.6;
      g.fillStyle = 'rgba(10,12,14,.65)'; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = `700 ${Math.round(r * 1.1)}px system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('⌂', x, y + r * 0.05);
    }
    if (n > 1 && !it.s.menu) {   // page dots
      const r = Math.max(3, cw * 0.012), gap = r * 3.2, x0 = cw / 2 - (n - 1) * gap / 2, y = ch - r * 4;
      for (let k = 0; k < n; k++) { g.beginPath(); g.arc(x0 + k * gap, y, k === it.index ? r * 1.25 : r, 0, Math.PI * 2); g.fillStyle = k === it.index ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.45)'; g.fill(); }
    }
    g.restore();
    it.tex.needsUpdate = true;
  }

  /** The home menu: a tile for every page (its picture and name), a clock — a car / TV infotainment home. */
  _drawMenu(it, g, c, cw, ch, rot) {
    g.save();
    g.translate(c.width / 2, c.height / 2); g.rotate(rot * Math.PI / 180); g.translate(-cw / 2, -ch / 2);
    const bg = g.createLinearGradient(0, 0, cw, ch); bg.addColorStop(0, '#11151b'); bg.addColorStop(1, '#05070a');
    g.fillStyle = bg; g.fillRect(0, 0, cw, ch);
    const pages = it.s.pages, n = pages.length, wide = cw >= ch;
    const cols = n <= 2 ? n : n <= 4 ? 2 : n <= 6 ? 3 : 4, rows = Math.ceil(n / cols);
    const top = ch * 0.14, pad = Math.min(cw, ch) * 0.035;
    const tw = (cw - pad * (cols + 1)) / cols, th = Math.min((ch - top - pad * (rows + 1)) / rows, tw * (wide ? 0.75 : 1.1));
    const fs = Math.max(10, Math.round(Math.min(cw, ch) * 0.045));
    g.fillStyle = 'rgba(255,255,255,.92)'; g.font = `700 ${fs}px system-ui, sans-serif`; g.textBaseline = 'middle';
    g.textAlign = 'left'; g.fillText(it.s.name || 'Menu', pad * 1.2, top / 2);
    const now = new Date(); g.textAlign = 'right'; g.fillText(`${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`, cw - pad * 1.2, top / 2);
    it.tiles = [];
    pages.forEach((p, k) => {
      const col = k % cols, row = Math.floor(k / cols), x = pad + col * (tw + pad), y = top + pad + row * (th + pad);
      const r = Math.min(tw, th) * 0.08;
      g.save(); g.beginPath(); g.roundRect ? g.roundRect(x, y, tw, th, r) : g.rect(x, y, tw, th); g.clip();
      g.fillStyle = '#1b2129'; g.fillRect(x, y, tw, th);
      const m = it.media.get(p.media);
      if (m && m.w() && m.h()) { const sc = Math.max(tw / m.w(), th / m.h()); g.globalAlpha = 0.85; g.drawImage(m.el, x + (tw - m.w() * sc) / 2, y + (th - m.h() * sc) / 2, m.w() * sc, m.h() * sc); g.globalAlpha = 1; }
      const sh = g.createLinearGradient(0, y + th * 0.5, 0, y + th); sh.addColorStop(0, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,.75)');
      g.fillStyle = sh; g.fillRect(x, y, tw, th);
      g.fillStyle = '#fff'; g.font = `600 ${Math.round(fs * 0.8)}px system-ui, sans-serif`; g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      g.fillText(p.name, x + pad * 0.6, y + th - pad * 0.6, tw - pad * 1.2);
      g.restore();
      it.tiles.push({ k, x: x / cw, y: y / ch, w: tw / cw, h: th / ch });
    });
    g.restore();
    it.tex.needsUpdate = true;
  }
  /** Plane uv → where on the (rotated) content, 0..1 both ways. */
  _contentUV(it, uv) {
    const rot = this._rot(it), X = uv.x - 0.5, Y = (1 - uv.y) - 0.5, a = -rot * Math.PI / 180;
    return { u: X * Math.cos(a) - Y * Math.sin(a) + 0.5, v: X * Math.sin(a) + Y * Math.cos(a) + 0.5 };
  }
  /** Back to the home menu. */
  home(screenId) {
    const list = screenId === '*' || !screenId ? [...this.items.values()] : [this.items.get(screenId)].filter(Boolean);
    for (const it of list) if (it.s.menu) { it.home = true; it.offset = 0; it.anim = null; this._draw(it); }
    return list.length > 0;
  }

  _kick() {
    if (this.raf) return;
    const step = () => {
      this.raf = 0; let more = false;
      for (const it of this.items.values()) {
        if (it.powerAnim) {
          const a = it.powerAnim, f = Math.min(1, (performance.now() - a.t0) / a.ms);
          it.power = a.from + (a.to - a.from) * f;
          if (f >= 1) { it.power = a.to; it.powerAnim = null; }
          this._draw(it); more = true;
        }
        if (it.anim) {
          const a = it.anim, f = Math.min(1, (performance.now() - a.t0) / a.ms), e = 1 - (1 - f) ** 3;
          it.offset = a.from + (a.to - a.from) * e;
          if (f >= 1) { it.offset = 0; if (a.then != null) it.index = a.then; it.anim = null; this._emit(it); }
          more = true; this._draw(it);
        } else if (it.on && [...it.media.values()].some(m => m.video && !m.el.paused)) { this._draw(it); more = true; }
      }
      if (more) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }

  _emit(it) { window.dispatchEvent(new CustomEvent('fumoca:screenPage', { detail: { screenId: it.s.id, index: it.index, page: it.s.pages[it.index]?.id } })); }

  /** Go to a page (animated slide). */
  go(screenId, index) {
    const it = this.items.get(screenId); if (!it) return false;
    const n = it.s.pages.length, to = ((index % n) + n) % n; if (to === it.index) return true;
    const dir = to > it.index ? 1 : -1;
    // slide the neighbour in, then jump the index (for far jumps, swap instantly at the end)
    if (Math.abs(to - it.index) !== 1 && !(it.s.loop && Math.abs(to - it.index) === n - 1)) { it.index = to - dir; }
    it.anim = { from: it.offset, to: dir, t0: performance.now(), ms: 320, then: to };
    this._kick(); return true;
  }

  /** Switch a screen on / off ('toggle' flips it). sound: unmute its videos (needs a press). */
  setPower(screenId, to = 'toggle', { sound = false } = {}) {
    const list = screenId === '*' || !screenId ? [...this.items.values()] : [this.items.get(screenId)].filter(Boolean);
    for (const it of list) {
      const on = to === 'toggle' ? !it.on : (to === 'on' || to === true);
      it.on = on;
      it.powerAnim = { from: it.power, to: on ? 1 : 0, t0: performance.now(), ms: on ? 420 : 260 };
      for (const m of it.media.values()) if (m.video) { if (on) { if (sound) m.el.muted = false; m.el.play().catch(() => {}); } else m.el.pause(); }
      window.dispatchEvent(new CustomEvent('fumoca:screenPower', { detail: { screenId: it.s.id, on } }));
    }
    this._kick();
    return list.length > 0;
  }
  /** Next / previous page (switches the screen on if it was off). */
  step(screenId, dir = 1) {
    const list = screenId === '*' || !screenId ? [...this.items.values()] : [this.items.get(screenId)].filter(Boolean);
    for (const it of list) {
      if (!it.on) this.setPower(it.s.id, 'on');
      const n = it.s.pages.length; this.go(it.s.id, ((it.index + dir) % n + n) % n);
    }
    return list.length > 0;
  }
  ids() { return [...this.items.values()].map(it => ({ id: it.s.id, name: it.s.name, on: it.on })); }

  // ── pointer: swipe and tap on the device ──
  _hit(e) {
    const r = this.dom.getBoundingClientRect();
    this._ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this._ray.setFromCamera(this._ndc, this.cam());
    const meshes = [...this.items.values()].map(it => it.mesh).filter(m => m.visible);
    const h = this._ray.intersectObjects(meshes, false)[0];
    if (!h) return null;
    const it = [...this.items.values()].find(x => x.mesh === h.object);
    return { it, uv: h.uv };
  }
  _contentX(it, uv) {
    // plane uv → content x (0..1) through the content rotation
    const rot = this._rot(it); const X = uv.x - 0.5, Y = (1 - uv.y) - 0.5;
    const a = -rot * Math.PI / 180, cx = X * Math.cos(a) - Y * Math.sin(a);
    return cx;   // relative, in plane-units; the slide only needs differences
  }
  onDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const h = this._hit(e); if (!h || !h.it.on) return;
    e.stopPropagation(); e.preventDefault();
    const c = this.ctl(); this.drag = { it: h.it, x0: this._contentX(h.it, h.uv), uv: h.uv, t0: performance.now(), moved: 0, ctlWas: c ? c.enabled : null, id: e.pointerId };
    if (c) c.enabled = false;
    h.it.anim = null;
  }
  onMove(e) {
    const d = this.drag; if (!d || e.pointerId !== d.id) return;
    e.stopPropagation();
    if (d.it.s.menu && d.it.home) return;   // the menu doesn't slide
    // keep following even off the screen: intersect the screen's plane
    const it = d.it, T = this.T, r = this.dom.getBoundingClientRect();
    this._ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this._ray.setFromCamera(this._ndc, this.cam());
    const plane = new T.Plane().setFromNormalAndCoplanarPoint(new T.Vector3(0, 0, 1).applyQuaternion(it.mesh.getWorldQuaternion(new T.Quaternion())), it.mesh.getWorldPosition(new T.Vector3()));
    const p = this._ray.ray.intersectPlane(plane, new T.Vector3()); if (!p) return;
    const local = it.mesh.worldToLocal(p.clone());
    const x = this._contentX(it, { x: local.x + 0.5, y: local.y + 0.5 });
    const n = it.s.pages.length;
    let off = d.x0 - x;   // drag left → next page
    if (!it.s.loop && ((it.index === 0 && off < 0) || (it.index === n - 1 && off > 0))) off *= 0.3;   // rubber band at the ends
    it.offset = Math.max(-1, Math.min(1, off)); d.moved = Math.max(d.moved, Math.abs(off));
    this._draw(it);
  }
  onUp(e) {
    const d = this.drag; if (!d || (e.pointerId != null && e.pointerId !== d.id)) return;
    this.drag = null;
    const c = this.ctl(); if (c && d.ctlWas != null) c.enabled = d.ctlWas;
    const it = d.it, n = it.s.pages.length, quick = performance.now() - d.t0 < 450;
    if (d.moved < 0.02 && quick && it.s.menu) {   // the menu: a tile opens its page; ⌂ goes home
      const { u, v } = this._contentUV(it, d.uv);
      if (it.home) {
        const t = (it.tiles || []).find(t => u >= t.x && u <= t.x + t.w && v >= t.y && v <= t.y + t.h);
        if (t) { it.home = false; it.index = t.k; it.offset = 0; this._draw(it); this._emit(it); }
      } else {
        const rot = this._rot(it), side = rot % 180 !== 0, cw = side ? it.canvas.height : it.canvas.width, ch = side ? it.canvas.width : it.canvas.height;
        const r = Math.min(cw, ch) * 0.06;
        if (u * cw < r * 3.2 && v * ch < r * 3.2) { it.home = true; this._draw(it); }
        else { it.offset = 0; const to = tapTarget(it.s.pages, it.index); if (to >= 0) this.go(it.s.id, to); else this._draw(it); }
      }
      window.dispatchEvent(new CustomEvent('fumoca:screenTap', { detail: { screenId: it.s.id, index: it.home ? -1 : it.index } }));
      return;
    }
    if (d.moved < 0.02 && quick) {   // a tap
      it.offset = 0; const to = tapTarget(it.s.pages, it.index);
      if (to >= 0) this.go(it.s.id, to); else this._draw(it);
      window.dispatchEvent(new CustomEvent('fumoca:screenTap', { detail: { screenId: it.s.id, index: it.index } }));
      return;
    }
    const canNext = it.index < n - 1 || it.s.loop, canPrev = it.index > 0 || it.s.loop;
    if (it.offset > 0.18 && canNext) it.anim = { from: it.offset, to: 1, t0: performance.now(), ms: 220, then: (it.index + 1) % n };
    else if (it.offset < -0.18 && canPrev) it.anim = { from: it.offset, to: -1, t0: performance.now(), ms: 220, then: (it.index - 1 + n) % n };
    else it.anim = { from: it.offset, to: 0, t0: performance.now(), ms: 180, then: null };
    this._kick();
  }

  _remove(id) { const it = this.items.get(id); if (!it) return; it.mesh.parent?.remove(it.mesh); it.mesh.geometry.dispose(); it.tex.dispose(); it.mesh.material.dispose(); it.mesh.children.forEach(c => c.material?.dispose?.()); for (const m of it.media.values()) if (m.video) m.el.pause(); this.items.delete(id); }
  dispose() {
    for (const id of [...this.items.keys()]) this._remove(id);
    this.dom.removeEventListener('pointerdown', this._down, true); this.dom.removeEventListener('pointermove', this._move, true);
    window.removeEventListener('pointerup', this._up, true); window.removeEventListener('pointercancel', this._up, true);
    cancelAnimationFrame(this.raf);
  }
}
