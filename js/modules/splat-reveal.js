// Points → solid object reveal, for any Spark splat. GPU, no AI.
//
// The look of a splat training timelapse, played in a couple of seconds:
// a scatter of bright points flies in, swells into big soft blobs with stray
// floaters, then everything tightens into the sharp, clean object. Played
// backwards it dissolves the object into points (handy for "back to video").
//
// It is one small shader step (a Spark objectModifier) driven by a progress
// value 0..1, so it costs nothing per splat on the CPU and works on any scan:
// cars, people, shoes, bottles, rooms. Removed when done, so the scene renders
// exactly as before.
//
//   const r = await attachReveal(mesh, { style: 'rise' });
//   r.set(0.4);  …  r.detach();
//   await playReveal({ mesh, duration: 2600, style: 'scatter', reverse: false });

export const REVEAL_STYLES = ['scatter', 'rise', 'centre'];
const STYLE_ID = { scatter: 0, rise: 1, centre: 2 };

let _spark = null;
async function spark() {
  if (!_spark) _spark = await import('@sparkjsdev/spark');
  return _spark;
}

const _bounds = new WeakMap();
const _active = new WeakMap();

/** Every Spark splat currently on screen (Studio Photoreal, published viewer, embeds). */
export function findSplatMeshes() {
  const out = new Set();
  const add = (m) => { if (m && typeof m.updateGenerator === 'function' && m.visible !== false) out.add(m); };
  try { add(window.FumocaSparkGaussian?.getMesh?.()); } catch (_) {}
  try { add(window.FumocaSparkViewer?.getMesh?.()); } catch (_) {}
  add(window._fumocaPublishedSparkMesh);
  return [...out];
}

function boundsOf(mesh) {
  const key = mesh.packedSplats || mesh.splats || mesh;
  const hit = _bounds.get(key);
  if (hit && hit.n === mesh.numSplats) return hit;
  let b;
  try { b = mesh.getBoundingBox(true); } catch (_) { b = null; }
  const ok = b && Number.isFinite(b.min.x) && Number.isFinite(b.max.x);
  const min = ok ? b.min : { x: -1, y: -1, z: -1 }, max = ok ? b.max : { x: 1, y: 1, z: 1 };
  const c = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 };
  const radius = Math.max(1e-3, Math.hypot(max.x - min.x, max.y - min.y, max.z - min.z) / 2);
  const out = { c, radius, minY: min.y, height: Math.max(1e-3, max.y - min.y), n: mesh.numSplats };
  _bounds.set(key, out);
  return out;
}

/**
 * Add the reveal step to a mesh. Progress starts at `start` (0 = nothing shown,
 * 1 = the object exactly as scanned).
 */
export async function attachReveal(mesh, { style = 'scatter', start = 0 } = {}) {
  if (!mesh || typeof mesh.updateGenerator !== 'function') return null;
  if (mesh.initialized) { try { await mesh.initialized; } catch (_) {} }
  _active.get(mesh)?.detach();
  const { dyno } = await spark();
  const b = boundsOf(mesh);
  const u = {
    t: dyno.dynoFloat(start), style: dyno.dynoFloat(STYLE_ID[style] ?? 0),
    cx: dyno.dynoFloat(b.c.x), cy: dyno.dynoFloat(b.c.y), cz: dyno.dynoFloat(b.c.z),
    radius: dyno.dynoFloat(b.radius), minY: dyno.dynoFloat(b.minY), height: dyno.dynoFloat(b.height),
  };
  const inTypes = { gsplat: dyno.Gsplat, t: 'float', style: 'float', cx: 'float', cy: 'float', cz: 'float', radius: 'float', minY: 'float', height: 'float' };
  const step = new dyno.Dyno({
    inTypes, outTypes: { gsplat: dyno.Gsplat },
    globals: () => [`
float fumocaRevealHash(int i) {
  uint x = uint(i) * 747796405u + 2891336453u;
  x = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  x = (x >> 22u) ^ x;
  return float(x) / 4294967295.0;
}`],
    statements: ({ inputs: I, outputs: O }) => {
      const g = O.gsplat;
      return [
        `${g} = ${I.gsplat};`,
        `if (isGsplatActive(${g}.flags)) {`,
        `  float h = fumocaRevealHash(${g}.index);`,
        `  vec3 j = vec3(fract(h * 91.7), fract(h * 317.3), fract(h * 739.1)) * 2.0 - 1.0;`,
        `  vec3 c = vec3(${I.cx}, ${I.cy}, ${I.cz});`,
        `  float R = ${I.radius};`,
        // when this splat starts: random, from the floor up, or from the centre out
        `  float d = h * 0.55;`,
        `  if (${I.style} > 0.5 && ${I.style} < 1.5) d = clamp((${g}.center.y - ${I.minY}) / ${I.height}, 0.0, 1.0) * 0.45 + h * 0.1;`,
        `  if (${I.style} > 1.5) d = clamp(length(${g}.center - c) / R, 0.0, 1.0) * 0.45 + h * 0.1;`,
        `  float e = clamp((${I.t} - d) / 0.45, 0.0, 1.0);`,
        `  e = e * e * (3.0 - 2.0 * e);`,
        `  float k = 1.0 - e;`,
        `  float a = ${g}.rgba.a;`,
        `  vec3 s = ${g}.scales;`,
        `  float avgS = (s.x + s.y + s.z) / 3.0;`,
        // floaters: start scattered around the object and settle in
        `  ${g}.center += j * R * 0.35 * k * k;`,
        `  if (e < 0.3) {`,
        `    float q = e / 0.3;`,
        `    ${g}.scales = vec3(R * 0.006 * (0.7 + 0.3 * q));`,
        `    ${g}.rgba.rgb = mix(vec3(1.0), ${g}.rgba.rgb, 0.45);`,
        `    ${g}.rgba.a = (a > 0.02 ? 0.9 * q : 0.0);`,
        `  } else {`,
        `    float q = (e - 0.3) / 0.7;`,
        `    vec3 blob = vec3(max(avgS * 2.5, R * 0.025));`,
        `    ${g}.scales = mix(blob, s, q * q);`,
        `    ${g}.rgba.a = mix(0.35 * a, a, q);`,
        `  }`,
        `  if (${I.t} <= 0.0) ${g}.rgba.a = 0.0;`,
        `}`,
      ];
    },
  });
  const modifier = dyno.dynoBlock({ gsplat: dyno.Gsplat }, { gsplat: dyno.Gsplat }, ({ gsplat }) => {
    gsplat = step.apply({ gsplat, ...u }).gsplat;
    return { gsplat };
  });
  mesh.objectModifiers = [...(mesh.objectModifiers || []), modifier];
  mesh.updateGenerator();
  mesh.updateVersion?.();
  const ctrl = {
    mesh, style,
    get t() { return u.t.value; },
    set(t) { u.t.value = Math.max(0, Math.min(1, +t || 0)); mesh.updateVersion?.(); },
    detach() {
      if (_active.get(mesh) !== ctrl) return;
      _active.delete(mesh);
      mesh.objectModifiers = (mesh.objectModifiers || []).filter((m) => m !== modifier);
      if (!mesh.objectModifiers.length) mesh.objectModifiers = undefined;
      try { mesh.updateGenerator(); mesh.updateVersion?.(); } catch (_) {}
    },
  };
  _active.set(mesh, ctrl);
  return ctrl;
}

const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

/**
 * Play the reveal on one mesh (or every splat on screen). Resolves when done.
 * reverse: object → points (ends hidden; call showAgain() or play forward to bring it back).
 */
export async function playReveal({ mesh = null, duration = 2600, style = 'scatter', reverse = false, keepHidden = false } = {}) {
  const meshes = mesh ? [mesh] : findSplatMeshes();
  if (!meshes.length) return false;
  const ctrls = (await Promise.all(meshes.map((m) => attachReveal(m, { style, start: reverse ? 1 : 0 })))).filter(Boolean);
  if (!ctrls.length) return false;
  window.dispatchEvent(new CustomEvent('fumoca:revealStart', { detail: { style, reverse } }));
  const dur = Math.max(300, Math.min(15000, +duration || 2600));
  await new Promise((resolve) => {
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      const v = ease(p);
      for (const c of ctrls) c.set(reverse ? 1 - v : v);
      if (p < 1) requestAnimationFrame(step); else resolve();
    };
    requestAnimationFrame(step);
  });
  // forwards: hand the scene back untouched. backwards: stay dissolved if asked.
  if (!(reverse && keepHidden)) for (const c of ctrls) c.detach();
  window.dispatchEvent(new CustomEvent('fumoca:revealDone', { detail: { style, reverse } }));
  return true;
}

/** Hide every splat (progress 0) until a reveal plays — so the first frame isn't the full object. */
export async function holdHidden({ mesh = null, style = 'scatter' } = {}) {
  const meshes = mesh ? [mesh] : findSplatMeshes();
  return (await Promise.all(meshes.map((m) => attachReveal(m, { style, start: 0 })))).filter(Boolean);
}

export function normalizeReveal(r) {
  if (!r || typeof r !== 'object') return null;
  return {
    enabled: !!r.enabled,
    style: REVEAL_STYLES.includes(r.style) ? r.style : 'scatter',
    duration: Math.max(600, Math.min(10000, +r.duration || 2600)),
  };
}

if (typeof window !== 'undefined') {
  window.FumocaReveal = { play: playReveal, attach: attachReveal, holdHidden, findSplatMeshes, styles: REVEAL_STYLES };
}
