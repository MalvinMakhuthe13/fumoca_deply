// Colour a scanned part the way a car configurator does, without AI.
//
// A recolour of the scanned pixels carries every blotch, stain and shadow patch
// of the original paint, so the new colour never looks like it belongs. Here
// the part is repainted from its *shape* instead:
//   1. each splat's surface direction (normal) from its neighbours;
//   2. the scan's lighting fitted to those directions: a smooth light field
//      (second-order spherical harmonics, a robust fit) — sun on top, shade low;
//   3. new paint = colour × that light, with the scan's real glare and
//      reflections laid on top; dirt and blotches are not explained by the
//      shape, so they drop out;
//   4. whatever does not behave like the paint (glass, tyres, lights, trims in
//      another colour) is found from the same fit and left as scanned, with
//      soft edges so there is no seam.
// The analysis does not depend on the colour, so it is done once per part and
// a visitor switching colours is instant.

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const srgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const lum = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const smooth = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

/** Smallest-eigenvalue eigenvector of a symmetric 3×3 (Jacobi). */
function normalOf(C) {
  const a = C.map(r => r.slice()), V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 12; sweep++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
    if (Math.abs(a[p][q]) < 1e-18) continue;
    const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
    for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
    for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
    for (let k = 0; k < 3; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
  }
  let m = 0; if (a[1][1] < a[m][m]) m = 1; if (a[2][2] < a[m][m]) m = 2;
  return [V[0][m], V[1][m], V[2][m]];
}

/** Second-order spherical-harmonic basis of a unit normal (9 values). */
function sh9(n, o) {
  const [x, y, z] = n;
  o[0] = 1; o[1] = y; o[2] = z; o[3] = x;
  o[4] = x * y; o[5] = y * z; o[6] = 3 * z * z - 1; o[7] = x * z; o[8] = x * x - y * y;
  return o;
}

/** Solve A x = b (9×9, small ridge), Gaussian elimination with pivoting. */
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) M[i][i] += 1e-6;
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) { if (r === c) continue; const f = M[r][c] / d; if (!f) continue; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / (r[i] || 1e-12));
}

/** Neighbours on a hash grid: cells of `cell`, rings of ±r cells. */
function makeGrid(positions, members, cell) {
  // exact cell key (a hashed key lets far-apart cells collide and pollute neighbourhoods)
  const OFF = 65536, D = 131072, map = new Map(), key = (x, y, z) => ((x + OFF) * D + (y + OFF)) * D + (z + OFF);
  const cx = new Int32Array(members.length * 3), o = [Infinity, Infinity, Infinity];
  for (const i of members) for (let c = 0; c < 3; c++) o[c] = Math.min(o[c], positions[i * 3 + c]);
  // cells counted from the part's own corner, so a scan far from the origin still fits the key
  members.forEach((i, k) => {
    const x = Math.floor((positions[i * 3] - o[0]) / cell), y = Math.floor((positions[i * 3 + 1] - o[1]) / cell), z = Math.floor((positions[i * 3 + 2] - o[2]) / cell);
    cx[k * 3] = x; cx[k * 3 + 1] = y; cx[k * 3 + 2] = z;
    const h = key(x, y, z); let l = map.get(h); if (!l) map.set(h, l = []); l.push(k);
  });
  return {
    each(k, r, fn) {
      const x = cx[k * 3], y = cx[k * 3 + 1], z = cx[k * 3 + 2];
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) {
        const l = map.get(key(x + dx, y + dy, z + dz)); if (l) for (const j of l) fn(j);
      }
    },
  };
}

/**
 * The colour-free part of the repaint: per member splat
 *   shade  how much light the paint receives there (1 = the panel's typical light)
 *   glare  extra light on top: reflections and sun glints (linear, added as white)
 *   detail crevices, panel gaps: a small darkening kept from the scan
 *   mask   0..1, how much this splat is paint (glass, rubber, lights → 0)
 * Plus `paintLum`: the scanned paint's typical brightness, and `stats` for checks.
 */
export function analysePaintSurface(base, members, positions) {
  const n = members.length;
  const shade = new Float32Array(n), glare = new Float32Array(n), detail = new Float32Array(n).fill(1), mask = new Float32Array(n);
  if (n < 30 || !positions) return { shade: shade.fill(1), glare, detail, mask: mask.fill(1), paintLum: 0.5, stats: { fallback: true } };
  // spacing → neighbourhood size
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], cen = [0, 0, 0];
  for (const i of members) for (let c = 0; c < 3; c++) { const v = positions[i * 3 + c]; cen[c] += v / n; if (v < lo[c]) lo[c] = v; if (v > hi[c]) hi[c] = v; }
  const ext = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  const cell = Math.max(ext / 90, 2.2 * ext / Math.sqrt(n));
  const grid = makeGrid(positions, members, cell);
  // 1. normals: plane through the neighbourhood, facing out from the part's middle
  const N = new Float32Array(n * 3), flat = new Float32Array(n);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let k = 0; k < n; k++) {
    const i = members[k]; let m = 0, sx = 0, sy = 0, sz = 0;
    // enough neighbours to span a patch of surface (a line of splats says nothing about the facing)
    let nb = []; grid.each(k, 1, (j) => nb.push(members[j]));
    if (nb.length < 14) { nb = []; grid.each(k, 2, (j) => nb.push(members[j])); }
    if (nb.length < 6) { N[k * 3 + 1] = 1; continue; }
    for (const j of nb) { sx += positions[j * 3]; sy += positions[j * 3 + 1]; sz += positions[j * 3 + 2]; m++; }
    sx /= m; sy /= m; sz /= m;
    for (const r of C) r.fill(0);
    for (const j of nb) {
      const dx = positions[j * 3] - sx, dy = positions[j * 3 + 1] - sy, dz = positions[j * 3 + 2] - sz;
      C[0][0] += dx * dx; C[0][1] += dx * dy; C[0][2] += dx * dz; C[1][1] += dy * dy; C[1][2] += dy * dz; C[2][2] += dz * dz;
    }
    C[1][0] = C[0][1]; C[2][0] = C[0][2]; C[2][1] = C[1][2];
    let nv = normalOf(C);
    const out = [positions[i * 3] - cen[0], positions[i * 3 + 1] - cen[1], positions[i * 3 + 2] - cen[2]];
    if (nv[0] * out[0] + nv[1] * out[1] + nv[2] * out[2] < 0) nv = nv.map(v => -v);
    N[k * 3] = nv[0]; N[k * 3 + 1] = nv[1]; N[k * 3 + 2] = nv[2]; flat[k] = 1;
  }
  // smooth normals a little (noisy splat clouds), keep them unit
  const Ns = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) {
    let x = 0, y = 0, z = 0;
    grid.each(k, 1, (j) => { const s = Math.sign(N[j * 3] * N[k * 3] + N[j * 3 + 1] * N[k * 3 + 1] + N[j * 3 + 2] * N[k * 3 + 2]) || 1; x += N[j * 3] * s; y += N[j * 3 + 1] * s; z += N[j * 3 + 2] * s; });
    const l = Math.hypot(x, y, z) || 1; Ns[k * 3] = x / l; Ns[k * 3 + 1] = y / l; Ns[k * 3 + 2] = z / l;
  }
  // linear luminance and colour of the scan
  const Y = new Float32Array(n), chroma = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const i = members[k], r = lin(base[i * 3]), g = lin(base[i * 3 + 1]), b = lin(base[i * 3 + 2]);
    Y[k] = lum(r, g, b); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); chroma[k] = mx > 1e-4 ? (mx - mn) / mx : 0;
  }
  const sortedY = Float32Array.from(Y).sort(), med = sortedY[Math.floor(n * 0.5)] || 0.05;
  // 2. the light field: robust fit of luminance against the normal (IRLS, Huber)
  const basis = new Float64Array(n * 9), o = new Float64Array(9);
  for (let k = 0; k < n; k++) { sh9([Ns[k * 3], Ns[k * 3 + 1], Ns[k * 3 + 2]], o); basis.set(o, k * 9); }
  let w = new Float32Array(n);
  for (let k = 0; k < n; k++) w[k] = Y[k] > med * 0.15 && Y[k] < med * 4 ? 1 : 0;   // not rubber, not glare
  let coef = new Array(9).fill(0); coef[0] = med;
  const pred = new Float32Array(n);
  for (let it = 0; it < 6; it++) {
    const A = Array.from({ length: 9 }, () => new Array(9).fill(0)), bv = new Array(9).fill(0);
    for (let k = 0; k < n; k++) {
      if (!w[k]) continue; const off = k * 9;
      for (let a = 0; a < 9; a++) { const ba = basis[off + a] * w[k]; bv[a] += ba * Y[k]; for (let c = a; c < 9; c++) A[a][c] += ba * basis[off + c]; }
    }
    for (let a = 0; a < 9; a++) for (let c = 0; c < a; c++) A[a][c] = A[c][a];
    coef = solve(A, bv);
    // Huber weights on the relative residual: blotches and glass lose their say
    for (let k = 0; k < n; k++) {
      let p = 0; const off = k * 9; for (let a = 0; a < 9; a++) p += coef[a] * basis[off + a];
      pred[k] = Math.max(med * 0.05, p);
      if (!(Y[k] > med * 0.15 && Y[k] < med * 4)) { w[k] = 0; continue; }
      const r = Math.abs(Y[k] - pred[k]) / pred[k];
      w[k] = r < 0.15 ? 1 : 0.15 / r;
    }
  }
  // 3. paint or not: behaves like the panel (light ratio and colourfulness), judged over a neighbourhood
  const ratio = new Float32Array(n), raw = new Float32Array(n);
  const sortedC = Array.from(chroma).filter((_, k) => w[k] > 0.5).sort((a, b) => a - b), panelChroma = sortedC.length ? sortedC[Math.floor(sortedC.length / 2)] : 0;
  const medPred = Float32Array.from(pred).sort()[Math.floor(n / 2)] || med;
  for (let k = 0; k < n; k++) {
    ratio[k] = Y[k] / pred[k];
    // the smooth light can't draw a hard shadow edge, so it overestimates light in deep shade:
    // be lenient there, or shaded paint is taken for glass (a grey band under the car)
    const lenient = Math.min(1, 0.4 + 0.6 * (pred[k] / medPred));
    const r = ratio[k] / lenient;
    // glass, rubber: far darker than the light says; trims and lights in another colour: much more colourful
    raw[k] = smooth(0.22, 0.42, r) * (1 - smooth(panelChroma + 0.12, panelChroma + 0.3, chroma[k]));
  }
  // strongly coloured patches (tail lights, indicators) inside a neutral selection; measured in
  // sRGB so dark greys don't count as colourful
  const vivid = new Float32Array(n), colourShare = new Float32Array(n);
  for (let k = 0; k < n; k++) { const i = members[k], r = base[i * 3], g = base[i * 3 + 1], b = base[i * 3 + 2]; vivid[k] = Math.max(r, g, b) - Math.min(r, g, b) > 0.28 ? 1 : 0; }
  const vividAll = vivid.reduce((s, v) => s + v, 0) / n;
  for (let k = 0; k < n; k++) { let s = 0, c = 0; grid.each(k, 1, (j) => { s += vivid[j]; c++; }); colourShare[k] = vividAll > 0.3 ? 0 : (c ? s / c : 0); }   // a colourful part: paint it all
  // large bright areas (headlights, chrome) are not paint; small glints on paint are
  const bright = new Float32Array(n);
  for (let k = 0; k < n; k++) bright[k] = ratio[k] > 1.9 ? 1 : 0;
  for (let k = 0; k < n; k++) {
    let s = 0, b = 0, c = 0;
    grid.each(k, 2, (j) => { s += raw[j]; b += bright[j]; c++; });
    const avg = c ? s / c : raw[k], brightShare = c ? b / c : 0;
    // Measured on a real silver car: its panels mirror dark trees and bright sky, so a
    // panel's brightness swings from 2% to 270% of the light its shape receives, and
    // its colour is mostly reflection. Glass can't be told from paint that way, so what
    // is paint comes from the selection (as in a configurator, the body is its own
    // material) and the whole selection gets one even coat. Only clearly coloured
    // trims and lights inside it (a red tail light on a white car) are left alone.
    mask[k] = 1 - smooth(0.25, 0.5, colourShare[k]);
  }
  // light received, and what sits on top
  const pm = []; for (let k = 0; k < n; k++) if (mask[k] > 0.5) pm.push(pred[k]);
  pm.sort((a, b) => a - b);
  const typical = pm.length ? pm[Math.floor(pm.length / 2)] : med;
  // the light on the paint, smoothed over neighbouring splats: real scans' surface
  // directions wobble, and paint should read as one even coat
  const pS = new Float32Array(n);
  for (let k = 0; k < n; k++) { let s = 0, c = 0; grid.each(k, 2, (j) => { if (mask[j] > 0.3) { s += pred[j]; c++; } }); pS[k] = c ? s / c : pred[k]; }
  for (let k = 0; k < n; k++) {
    shade[k] = pS[k] / typical;
    // glare: only real glints — near white, and far above the light the shape receives.
    // (Most of a silver car's brightness is reflected sky; treating all of it as glare
    // turned panels into white patches.)
    const i = members[k], white = smooth(0.62, 0.88, Math.min(base[i * 3], base[i * 3 + 1], base[i * 3 + 2]));
    glare[k] = 0.7 * white * Math.max(0, Y[k] - pS[k] * 1.8);
    // crevices and panel gaps (much darker than the light, but small): keep a little of them
    detail[k] = 1;   // the scan's darker spots are mostly reflections, not dents: an even coat
  }
  // the clear coat's reflections: broad ones (sky, trees, ground) as scanned; small dark
  // spots (grime, stains) filled up to their surroundings so they don't come back
  const refl = new Float32Array(n);
  for (let k = 0; k < n; k++) { let s = 0, c = 0; grid.each(k, 2, (j) => { s += Y[j]; c++; }); const m = c ? s / c : Y[k]; refl[k] = Math.max(Y[k], m); }
  return { shade, glare, detail, mask, refl, light: pS, paintLum: typical, normals: Ns, ratio, chroma, raw, stats: { typical, panelChroma, paint: pm.length / n, coef } };
}

/**
 * Paint `members` with `paint` ({ hex, amount }) using an analysis from
 * analysePaintSurface. Writes sRGB into `out`.
 */
const GLOSS = 0.45;   // how strongly the clear coat shows bright reflections
export function relightPaint(out, base, members, paint, an) {
  const n = members.length, a = paint.amount;
  const h = parseInt(paint.hex.slice(1), 16);
  const t = [lin((h >> 16 & 255) / 255), lin((h >> 8 & 255) / 255), lin((h & 255) / 255)];
  for (let k = 0; k < n; k++) {
    const i = members[k], m = an.mask[k] * a;
    if (m <= 1e-4) continue;
    const L = an.shade[k] * an.detail[k];
    // clear coat: the scan's own reflections of that spot (sky, trees, ground) laid over the
    // colour in white. A dark reflection only adds nothing, so it can't stain the paint;
    // bright sky and sun lift it like gloss does.
    // (only what is brighter than the panel's own light shows in a clear coat: sky, sun)
    const coat = an.refl ? GLOSS * Math.max(0, an.refl[k] - an.light[k] * 0.8) + an.glare[k] : an.glare[k];
    // base colour, exactly the chosen colour where the panel gets its typical light
    let r = t[0] * L + coat, gg = t[1] * L + coat, b = t[2] * L + coat;
    // highlights roll off to white instead of clipping into a flat patch
    const mx = Math.max(r, gg, b);
    if (mx > 1) { const k2 = 1 / mx, wht = Math.min(1, (mx - 1) * 0.5); r = r * k2 * (1 - wht) + wht; gg = gg * k2 * (1 - wht) + wht; b = b * k2 * (1 - wht) + wht; }
    const nr = srgb(Math.max(0, r)), ng = srgb(Math.max(0, gg)), nb = srgb(Math.max(0, b));
    out[i * 3] = base[i * 3] + (nr - base[i * 3]) * m;
    out[i * 3 + 1] = base[i * 3 + 1] + (ng - base[i * 3 + 1]) * m;
    out[i * 3 + 2] = base[i * 3 + 2] + (nb - base[i * 3 + 2]) * m;
  }
  return out;
}
