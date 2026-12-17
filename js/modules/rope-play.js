/**
 * Pick a lace up and play with it: press on a dropped lace (a part with a
 * recorded drop), drag — it hangs from your finger and swings, the rest of it
 * drags over the table — let go and it falls and settles where it lands.
 * Works in Studio's Play and on the published page. The scan is solid.
 */
import { RopeSim, solidGrid } from './rope-drop.js';

export function startRopePlay(THREE, { mesh, animator, camera, controls = null, dom } = {}) {
  if (!mesh || !animator || !dom) return null;
  const laces = () => [...animator.parts.values()].filter(e => e.part.motion.type === 'bend' && e.part.motion.rope);
  if (!laces().length) return null;
  const cam = () => (typeof camera === 'function' ? camera() : camera);
  const ctl = () => (typeof controls === 'function' ? controls() : controls);
  const worlds = new Map();   // part id → solid cells (everything but that lace)
  let held = null, sim = null, raf = 0, settle = 0, stopped = false, last = 0;
  const v = new THREE.Vector3(), ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane();

  const worldFor = (e) => {
    if (!worlds.has(e.part.id)) { const L = e.part.motion.length || 1; worlds.set(e.part.id, solidGrid(animator.rest.positions, animator.rest.count, e.members, Math.max(L / 45, 1e-5), { opacity: animator.rest.opacity })); }
    return worlds.get(e.part.id);
  };
  const upLocal = () => { mesh.updateMatrixWorld(true); const u = new THREE.Vector3(0, 1, 0).transformDirection(mesh.matrixWorld.clone().invert()); return [u.x, u.y, u.z]; };
  const toScreen = (p) => { v.set(p[0], p[1], p[2]).applyMatrix4(mesh.matrixWorld).project(cam()); const r = dom.getBoundingClientRect(); return { x: (v.x + 1) / 2 * r.width, y: (1 - v.y) / 2 * r.height, z: v.z }; };

  function pick(ev) {
    const r = dom.getBoundingClientRect(), px = ev.clientX - r.left, py = ev.clientY - r.top;
    let best = null;
    for (const e of laces()) {
      const flat = animator.ropePose(e.part.id); if (!flat) continue;
      const n = flat.length / 3;
      for (let k = 1; k < n; k++) {   // not the tied end
        const s = toScreen([flat[k * 3], flat[k * 3 + 1], flat[k * 3 + 2]]); if (s.z > 1 || s.z < -1) continue;
        const d = Math.hypot(s.x - px, s.y - py);
        if (d < 22 && (!best || d < best.d)) best = { e, k, d, flat };
      }
    }
    return best;
  }
  function pointerLocal(ev, through) {
    const r = dom.getBoundingClientRect(), c = cam();
    ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, c);
    // a plane through the held point, facing the camera: the lace moves where your finger points
    const w = new THREE.Vector3(...through).applyMatrix4(mesh.matrixWorld), n = new THREE.Vector3(); c.getWorldDirection(n);
    plane.setFromNormalAndCoplanarPoint(n, w);
    const hit = new THREE.Vector3(); if (!ray.ray.intersectPlane(plane, hit)) return null;
    hit.applyMatrix4(mesh.matrixWorld.clone().invert());
    return [hit.x, hit.y, hit.z];
  }
  function loop(now) {
    raf = 0; if (stopped || !sim) return;
    const dt = Math.min(0.05, (now - (last || now)) / 1000) || 1 / 60; last = now;
    let mv = 0; const sub = 6;
    for (let k = 0; k < sub; k++) mv = Math.max(mv, sim.step(dt / sub));
    animator.setRopePose(held.e.part.id, sim.flat());
    if (!held.down) { settle = mv < sim.seg * 0.002 ? settle + 1 : 0; if (settle > 20) { sim = null; held = null; return; } }
    raf = requestAnimationFrame(loop);
  }
  const onDown = (ev) => {
    if (ev.button !== 0 || stopped) return;
    const h = pick(ev); if (!h) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    const e = h.e, m = e.part.motion, n = h.flat.length / 3, pts = [];
    for (let k = 0; k < n; k++) pts.push([h.flat[k * 3], h.flat[k * 3 + 1], h.flat[k * 3 + 2]]);
    const L = m.length || 1;
    sim = new RopeSim({ points: pts, seg: L / (n - 1), up: upLocal(), world: worldFor(e), pinned: e.part.motion.rope.pinned !== false, stiffness: 0.25, friction: 0.7, g: 9.8 * L / 0.3 });
    held = { e, k: h.k, down: true, at: pts[h.k] };
    sim.hold(h.k, pts[h.k]);
    const c = ctl(); if (c) { held.ctl = c.enabled; c.enabled = false; }
    try { dom.setPointerCapture?.(ev.pointerId); } catch { /* fine */ }
    last = 0; settle = 0; if (!raf) raf = requestAnimationFrame(loop);
  };
  const onMove = (ev) => {
    if (!held?.down || !sim) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    const p = pointerLocal(ev, sim.P[held.k]); if (!p) return;
    // never into the table
    if (!sim.world.solid(p)) sim.hold(held.k, p);
  };
  const onUp = () => {
    if (!held?.down) return;
    held.down = false; sim?.release();
    const c = ctl(); if (c && held.ctl !== undefined) c.enabled = held.ctl;
  };
  dom.addEventListener('pointerdown', onDown, true);
  dom.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  window.addEventListener('blur', onUp);
  return {
    get busy() { return !!sim; },
    stop() { stopped = true; cancelAnimationFrame(raf); onUp(); dom.removeEventListener('pointerdown', onDown, true); dom.removeEventListener('pointermove', onMove, true); window.removeEventListener('pointerup', onUp, true); window.removeEventListener('pointercancel', onUp, true); window.removeEventListener('blur', onUp); },
  };
}
