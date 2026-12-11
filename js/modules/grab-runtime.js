/**
 * Pick-it-up play on a page (published viewer, embeds, Studio's Play mode).
 * Press on an object marked "can be picked up": it lifts, follows your finger
 * or mouse (stopping against the scene), and when you let go — or flick it —
 * it falls, bounces and settles. Goals ("put the bottle in the bin") score.
 */
import { GrabWorld } from './grab-play.js';

export function startGrabPlay(THREE, { mesh, animator, camera, controls = null, dom, toastRoot = document.body, knownUp = false } = {}) {
  if (!mesh || !animator || !dom) return null;
  const grabs = () => [...animator.parts.values()].filter(e => e.part.motion.type === 'grab');
  if (!grabs().length) return null;
  const cam = () => (typeof camera === 'function' ? camera() : camera);
  const ctl = () => (typeof controls === 'function' ? controls() : controls);
  let world = null, held = null, raf = 0, score = 0, stopped = false;
  const done = new Set();
  const inv = new THREE.Matrix4(), v3 = new THREE.Vector3(), ray = new THREE.Raycaster(), plane = new THREE.Plane(), ndc = new THREE.Vector2();

  function buildWorld() {
    if (world) return world;
    mesh.updateMatrixWorld?.(true);
    inv.copy(mesh.matrixWorld).invert();
    const up = new THREE.Vector3(0, 1, 0).transformDirection(inv);   // the scene's up, in the splat's own space
    // deleted splats stay in the mesh (hidden) so indices match the editor: they mustn't collide
    const r = animator.rest, S = globalThis.S;
    let opacity = r.opacity;
    if (S?.alive?.length === r.count) { opacity = new Float32Array(r.count); for (let i = 0; i < r.count; i++) opacity[i] = S.alive[i] ? (r.opacity ? r.opacity[i] : 1) : 0; }
    world = new GrabWorld({ positions: r.positions, count: r.count, opacity },
      grabs().map(e => ({ id: e.part.id, members: e.members, goal: e.part.goal })), { up: [up.x, up.y, up.z], knownUp: !!(S?._sitFlat || knownUp) });
    return world;
  }
  const toWorld = (p) => v3.set(p[0], p[1], p[2]).applyMatrix4(mesh.matrixWorld).clone();
  const toLocal = (w) => { inv.copy(mesh.matrixWorld).invert(); const l = w.clone().applyMatrix4(inv); return [l.x, l.y, l.z]; };
  const centreOf = (o) => [o.c[0] + o.o[0], o.c[1] + o.o[1], o.c[2] + o.o[2]];

  function pointer(ev) {
    const r = dom.getBoundingClientRect();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    return { x: ev.clientX - r.left, y: ev.clientY - r.top, w: r.width, h: r.height };
  }
  /** The object under the pointer: its points projected to the screen, nearest within ~28 px. */
  function pick(ev) {
    const w = buildWorld(), pt = pointer(ev), c = cam(); if (!c) return null;
    let best = null, bd = 28;
    for (const o of w.objects.values()) {
      const step = Math.max(3, Math.floor(o.pts.length / 3 / 250) * 3);
      for (let k = 0; k < o.pts.length; k += step) {
        v3.set(o.pts[k] + o.o[0], o.pts[k + 1] + o.o[1], o.pts[k + 2] + o.o[2]).applyMatrix4(mesh.matrixWorld).project(c);
        if (v3.z > 1) continue;
        const d = Math.hypot((v3.x * 0.5 + 0.5) * pt.w - pt.x, (-v3.y * 0.5 + 0.5) * pt.h - pt.y);
        if (d < bd) { bd = d; best = o.id; }
      }
    }
    return best;
  }
  function hitOnPlane(ev) {
    pointer(ev); ray.setFromCamera(ndc, cam());
    const p = new THREE.Vector3();
    return ray.ray.intersectPlane(plane, p) ? p : null;
  }

  function onDown(ev) {
    if (stopped || ev.button > 0 || held) return;
    const id = pick(ev); if (!id) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    cancelAnimationFrame(raf);
    const o = world.objects.get(id), c = cam();
    // drag on the plane through the object, facing the camera
    const cw = toWorld(centreOf(o)), n = new THREE.Vector3(); c.getWorldDirection(n);
    plane.setFromNormalAndCoplanarPoint(n, cw);
    const hit = hitOnPlane(ev) || cw;
    const lift = world.up.map(v => v * o.size * 0.12);
    held = { id, grabAt: toLocal(hit), from: o.o.slice(), lift, trail: [{ t: performance.now(), o: o.o.slice() }] };
    const cc = ctl(); if (cc) { held.ctlWas = cc.enabled; cc.enabled = false; }
    dom.setPointerCapture?.(ev.pointerId);
    dom.style.cursor = 'grabbing';
    world.carry(id, [o.o[0] + lift[0], o.o[1] + lift[1], o.o[2] + lift[2]]);
    animator.setGrabOffset(id, world.pose(id));
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:partMove', { detail: { id, to: 'grab', by: 'visitor', part: animator.parts.get(id)?.part, mesh } }));
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:grab', { detail: { id, action: 'pick' } }));
  }
  function onMove(ev) {
    if (stopped) return;
    if (!held) { hover(ev); return; }
    ev.preventDefault(); ev.stopImmediatePropagation();
    const hit = hitOnPlane(ev); if (!hit) return;
    const p = toLocal(hit), d = [p[0] - held.grabAt[0], p[1] - held.grabAt[1], p[2] - held.grabAt[2]];
    const target = [held.from[0] + d[0] + held.lift[0], held.from[1] + d[1] + held.lift[1], held.from[2] + d[2] + held.lift[2]];
    const at = world.carry(held.id, target);
    animator.setGrabOffset(held.id, at);
    held.trail.push({ t: performance.now(), o: at }); if (held.trail.length > 12) held.trail.shift();
  }
  function onUp(ev) {
    if (!held) return;
    ev.preventDefault?.(); ev.stopImmediatePropagation?.();
    const { id, trail } = held, cc = ctl();
    if (cc && held.ctlWas !== undefined) cc.enabled = held.ctlWas;
    held = null; dom.style.cursor = '';
    // a flick throws it: speed from the last ~100 ms of movement
    // only the last ~120 ms count: held still before letting go means a drop, not a throw
    const now = performance.now(), recent = trail.filter(s => now - s.t < 120), last = trail[trail.length - 1];
    let vel = [0, 0, 0];
    if (recent.length >= 2) {
      const old = recent[0], dt = Math.max(0.016, (now - old.t) / 1000);
      vel = [0, 1, 2].map(k => (last.o[k] - old.o[k]) / dt);
    }
    const sp = Math.hypot(...vel), cap = world.sceneSize * 4;
    if (sp > cap) vel = vel.map(v => v * cap / sp);
    const frames = world.release(id, vel);
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:grab', { detail: { id, action: 'drop' } }));
    play(id, frames);
  }
  function play(id, frames) {
    const t0 = performance.now();
    const step = (now) => {
      const t = (now - t0) / 1000;
      let f = frames.findIndex(x => x.t >= t); if (f < 0) f = frames.length - 1;
      if (frames[f]) animator.setGrabOffset(id, frames[f].o);
      if (f < frames.length - 1) raf = requestAnimationFrame(step);
      else settled(id);
    };
    raf = requestAnimationFrame(step);
  }
  function settled(id) {
    if (!world.inGoal(id)) { done.delete(id); return; }
    if (done.has(id)) return;
    done.add(id); score++;
    const part = animator.parts.get(id)?.part;
    globalThis.dispatchEvent?.(new CustomEvent('fumoca:goal', { detail: { id, score, message: part?.goal?.message || '' } }));
    toast(`✓ ${part?.goal?.message || 'Nice!'}${grabs().filter(e => e.part.goal).length > 1 ? `  ·  ${score}/${grabs().filter(e => e.part.goal).length}` : ''}`);
  }
  let hoverT = 0;
  function hover(ev) {
    const now = performance.now(); if (now - hoverT < 90) return; hoverT = now;
    dom.style.cursor = pick(ev) ? 'grab' : '';
  }
  function toast(text) {
    const el = document.createElement('div');
    el.textContent = text;
    el.style.cssText = 'position:fixed;left:50%;bottom:90px;transform:translateX(-50%);z-index:9999;padding:12px 20px;border-radius:999px;background:#c8ff00;color:#0b0d10;font:800 15px/1 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.45);pointer-events:none;transition:opacity .4s';
    toastRoot.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 450); }, 1800);
  }

  dom.addEventListener('pointerdown', onDown, true);
  dom.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  return {
    get world() { return buildWorld(); },
    get score() { return score; },
    reset() { cancelAnimationFrame(raf); animator.resetGrabs(); world = null; score = 0; done.clear(); },
    stop() {
      stopped = true; cancelAnimationFrame(raf);
      dom.removeEventListener('pointerdown', onDown, true); dom.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true); window.removeEventListener('pointercancel', onUp, true);
      dom.style.cursor = '';
    },
  };
}

export default { startGrabPlay };
