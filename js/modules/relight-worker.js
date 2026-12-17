/**
 * Cinematic relighting off the main thread (published page / embeds).
 * In: { rest, settings, view } — the scan's arrays (transferred), normalised
 * lighting settings, the camera in the mesh's local space.
 * Out: { lit, cine, vis1, vis2 } — lit colours plus the caches the page keeps
 * so the shine can follow the camera without redoing the heavy work.
 */
import { cinePrep, cineShade, selfShadow, lightDirection, normalizeLighting } from './splat-lighting.js?v=20261217-grade1';

self.onmessage = (e) => {
  try {
    const { rest, view } = e.data;
    const s = normalizeLighting(e.data.settings);
    const C = cinePrep(rest, { space: s.space });
    const vis = {};
    if (s.selfShadow) {
      vis.vis1 = selfShadow(rest.positions, rest.count, rest.opacity, lightDirection(s.azimuth, s.elevation), { softness: s.shadowSoftness });
      if (s.light2 && s.intensity2 > 0) vis.vis2 = selfShadow(rest.positions, rest.count, rest.opacity, lightDirection(s.azimuth2, Math.max(-89, s.elevation2)), { softness: s.shadowSoftness });
    }
    const lit = new Float32Array(rest.count * 3);
    cineShade(C, rest, s, { vis, view, out: lit });
    const cine = {
      space: C.space, hasFloor: C.hasFloor, normals: C.normals, occ: C.occ, lin: C.lin, sh: C.sh, ext: C.ext, interior: C.interior,
      albedo: C.albedo, albedoKey: C.albedoKey, lampVis: C.lampVis, lampKeys: C.lampKeys,
      diffuse: C.diffuse, bounce: C.bounce, glow: C.glow, lift: C.lift, prepMs: C.prepMs,
    };
    const buffers = [lit.buffer, C.normals.buffer, C.occ.buffer, C.lin.buffer, C.albedo.buffer, C.diffuse.buffer,
      ...(C.bounce ? [C.bounce.buffer] : []), ...(C.glow ? [C.glow.buffer] : []), ...(C.lift ? [C.lift.buffer] : []),
      ...Object.values(C.lampVis).map(a => a.buffer), ...(vis.vis1 ? [vis.vis1.buffer] : []), ...(vis.vis2 ? [vis.vis2.buffer] : [])];
    self.postMessage({ lit, cine, vis1: vis.vis1 || null, vis2: vis.vis2 || null }, [...new Set(buffers)]);
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
