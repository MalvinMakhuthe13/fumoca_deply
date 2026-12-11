// Content-Aware Fill for pictures, on the CPU, no AI: multi-scale PatchMatch
// (Barnes et al. 2009, the method behind Photoshop's original Content-Aware
// Fill) with Wexler-style voting. Pure functions: runs in a worker or in node.

/** Fill the masked pixels of an RGBA picture from the rest of it.
 *  rgba: Uint8ClampedArray (w*h*4), mask: Uint8Array (w*h, 1 = fill).
 *  Returns a new Uint8ClampedArray. */
export function contentAwareFill(rgba, w, h, mask, { patch = 0, emIters = 8, nnIters = 6, seed = 7, onProgress } = {}) {
  // patch size grows with the picture (11 px on ~300 px; odd, 9–15)
  if (!patch) patch = Math.max(5, Math.min(13, (Math.round(Math.min(w, h) / 12) | 1)));
  // small pictures need small patches; retry smaller rather than give up
  if (patch > 3) { try { return _fill(rgba, w, h, mask, { patch, emIters, nnIters, seed, onProgress }); } catch (e) { if (!/covers almost all/.test(e.message)) throw e; return contentAwareFill(rgba, w, h, mask, { patch: patch - 2, emIters, nnIters, seed, onProgress }); } }
  return _fill(rgba, w, h, mask, { patch, emIters, nnIters, seed, onProgress });
}

function _fill(rgba, w, h, mask, { patch, emIters, nnIters, seed, onProgress }) {
  let s = seed >>> 0; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  // work in float RGB
  const img = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) { img[i * 3] = rgba[i * 4]; img[i * 3 + 1] = rgba[i * 4 + 1]; img[i * 3 + 2] = rgba[i * 4 + 2]; }
  // pyramid: halve until the hole is only a few patches wide
  const levels = [{ w, h, img, mask: Uint8Array.from(mask) }];
  const holeSize = (m, W, H) => { let x0 = W, x1 = 0, y0 = H, y1 = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } return Math.max(0, x1 - x0, y1 - y0); };
  while (levels.length < 8) {
    const L = levels[levels.length - 1];
    if (holeSize(L.mask, L.w, L.h) <= patch * 2 || L.w < patch * 4 || L.h < patch * 4) break;
    const W2 = L.w >> 1, H2 = L.h >> 1, im2 = new Float32Array(W2 * H2 * 3), m2 = new Uint8Array(W2 * H2);
    for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) {
      let r = 0, g = 0, b = 0, n = 0, any = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const i = (y * 2 + dy) * L.w + (x * 2 + dx);
        if (L.mask[i]) { any = 1; continue; }
        r += L.img[i * 3]; g += L.img[i * 3 + 1]; b += L.img[i * 3 + 2]; n++;
      }
      const o = y * W2 + x;
      // a coarse pixel is a hole if any of its fine pixels is
      m2[o] = any; if (n) { im2[o * 3] = r / n; im2[o * 3 + 1] = g / n; im2[o * 3 + 2] = b / n; }
    }
    levels.push({ w: W2, h: H2, img: im2, mask: m2 });
  }
  const R = patch >> 1;
  let nnf = null, prevW = 0, prevH = 0;
  for (let li = levels.length - 1; li >= 0; li--) {
    const { w: W, h: H, img: I, mask: M } = levels[li];
    // valid source centres: the whole patch is outside the hole and inside the picture
    const valid = new Uint8Array(W * H); const vlist = [];
    const near = new Uint8Array(W * H);   // within R of the hole (blocks sources)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (M[y * W + x]) for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < W && yy < H) near[yy * W + xx] = 1; }
    for (let y = R; y < H - R; y++) for (let x = R; x < W - R; x++) if (!near[y * W + x]) { valid[y * W + x] = 1; vlist.push(y * W + x); }
    if (!vlist.length) throw new Error('The hole covers almost all of the picture: select a smaller area or zoom out.');
    // first guess for the coarsest level: diffuse the border inwards
    if (li === levels.length - 1) {
      const known = new Uint8Array(W * H); for (let i = 0; i < W * H; i++) known[i] = M[i] ? 0 : 1;
      let left = M.reduce((a, b) => a + b, 0), guard = 0;
      while (left > 0 && guard++ < W + H) {
        const add = [];
        for (let i = 0; i < W * H; i++) if (!known[i]) {
          const x = i % W, y = (i / W) | 0; let r = 0, g = 0, b = 0, n = 0;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (known[j]) { r += I[j * 3]; g += I[j * 3 + 1]; b += I[j * 3 + 2]; n++; } }
          if (n) add.push([i, r / n, g / n, b / n]);
        }
        for (const [i, r, g, b] of add) { I[i * 3] = r; I[i * 3 + 1] = g; I[i * 3 + 2] = b; known[i] = 1; left--; }
        if (!add.length) break;
      }
    } else {
      // upsample the filled picture of the coarser level into this level's hole
      const C = levels[li + 1];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x; if (!M[i]) continue;
        const cx = Math.min(C.w - 1, x >> 1), cy = Math.min(C.h - 1, y >> 1), j = cy * C.w + cx;
        I[i * 3] = C.img[j * 3]; I[i * 3 + 1] = C.img[j * 3 + 1]; I[i * 3 + 2] = C.img[j * 3 + 2];
      }
    }
    // target centres: every pixel whose patch touches the hole
    const tlist = []; for (let i = 0; i < W * H; i++) if (near[i]) tlist.push(i);
    const NN = new Int32Array(W * H).fill(-1), D = new Float32Array(W * H);
    const dist = (t, sIdx, best) => {
      const tx = t % W, ty = (t / W) | 0, sx = sIdx % W, sy = (sIdx / W) | 0; let d = 0, n = 0;
      for (let dy = -R; dy <= R; dy++) {
        const ty2 = ty + dy; if (ty2 < 0 || ty2 >= H) continue;
        for (let dx = -R; dx <= R; dx++) {
          const tx2 = tx + dx; if (tx2 < 0 || tx2 >= W) continue;
          const a = (ty2 * W + tx2) * 3, b = ((sy + dy) * W + sx + dx) * 3;
          const e0 = I[a] - I[b], e1 = I[a + 1] - I[b + 1], e2 = I[a + 2] - I[b + 2];
          d += e0 * e0 + e1 * e1 + e2 * e2; n++;
          if (d > best * n * 1.0001 && n > 4) return Infinity;   // early out
        }
      }
      return n ? d / n : Infinity;
    };
    // initialise: from the coarser level's matches (doubled), else at random
    for (const t of tlist) {
      let c = -1;
      if (nnf && prevW) { const tx = t % W, ty = (t / W) | 0, ci = Math.min(prevH - 1, ty >> 1) * prevW + Math.min(prevW - 1, tx >> 1), cs = nnf[ci]; if (cs >= 0) { const sx = Math.min(W - 1 - R, Math.max(R, (cs % prevW) * 2 + (tx & 1))), sy = Math.min(H - 1 - R, Math.max(R, ((cs / prevW) | 0) * 2 + (ty & 1))); if (valid[sy * W + sx]) c = sy * W + sx; } }
      if (c < 0) c = vlist[(rnd() * vlist.length) | 0];
      NN[t] = c; D[t] = dist(t, c, Infinity);
    }
    for (let em = 0; em < emIters + (li === 0 ? 1 : 0); em++) {
      // PatchMatch: propagation + random search, alternating scan order
      for (let it = 0; it < nnIters; it++) {
        const fwd = it % 2 === 0, step = fwd ? 1 : -1;
        for (let k = 0; k < tlist.length; k++) {
          const t = tlist[fwd ? k : tlist.length - 1 - k], tx = t % W, ty = (t / W) | 0;
          for (const [dx, dy] of [[-step, 0], [0, -step]]) {
            const nx = tx + dx, ny = ty + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const ns = NN[ny * W + nx]; if (ns < 0) continue;
            const cx = (ns % W) - dx, cy = ((ns / W) | 0) - dy; if (cx < R || cy < R || cx >= W - R || cy >= H - R) continue;
            const c = cy * W + cx; if (!valid[c] || c === NN[t]) continue;
            const d = dist(t, c, D[t]); if (d < D[t]) { D[t] = d; NN[t] = c; }
          }
          let rad = Math.max(W, H);
          const bx = NN[t] % W, by = (NN[t] / W) | 0;
          while (rad >= 1) {
            const cx = Math.round(bx + (rnd() * 2 - 1) * rad), cy = Math.round(by + (rnd() * 2 - 1) * rad);
            if (cx >= R && cy >= R && cx < W - R && cy < H - R) { const c = cy * W + cx; if (valid[c]) { const d = dist(t, c, D[t]); if (d < D[t]) { D[t] = d; NN[t] = c; } } }
            rad >>= 1;
          }
        }
      }
      // vote: each hole pixel = weighted mean of what overlapping patches say
      const acc = new Float32Array(W * H * 4);
      const sig = (() => { const ds = tlist.map(t => D[t]).filter(Number.isFinite).sort((a, b) => a - b); return Math.max(1, ds[Math.floor(ds.length * 0.75)] || 1); })();
      for (const t of tlist) {
        const sIdx = NN[t], wgt = Math.exp(-D[t] / (2 * sig)), tx = t % W, ty = (t / W) | 0, sx = sIdx % W, sy = (sIdx / W) | 0;
        for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
          const px = tx + dx, py = ty + dy; if (px < 0 || py < 0 || px >= W || py >= H) continue;
          const p = py * W + px; if (!M[p]) continue;
          const q = ((sy + dy) * W + sx + dx) * 3;
          acc[p * 4] += I[q] * wgt; acc[p * 4 + 1] += I[q + 1] * wgt; acc[p * 4 + 2] += I[q + 2] * wgt; acc[p * 4 + 3] += wgt;
        }
      }
      for (let p = 0; p < W * H; p++) if (M[p] && acc[p * 4 + 3] > 0) { I[p * 3] = acc[p * 4] / acc[p * 4 + 3]; I[p * 3 + 1] = acc[p * 4 + 1] / acc[p * 4 + 3]; I[p * 3 + 2] = acc[p * 4 + 2] / acc[p * 4 + 3]; }
      for (const t of tlist) D[t] = dist(t, NN[t], Infinity);
      onProgress?.({ level: levels.length - 1 - li, levels: levels.length, em });
    }
    nnf = NN; prevW = W; prevH = H;
  }
  const out = new Uint8ClampedArray(rgba);
  // where each filled pixel was copied from (the best match of its own patch)
  const source = new Int32Array(w * h).fill(-1);
  if (nnf) for (let i = 0; i < w * h; i++) if (mask[i] && nnf[i] >= 0) source[i] = nnf[i];
  out.source = source;
  const I = levels[0].img;
  for (let i = 0; i < w * h; i++) if (mask[i]) { out[i * 4] = I[i * 3]; out[i * 4 + 1] = I[i * 3 + 1]; out[i * 4 + 2] = I[i * 3 + 2]; out[i * 4 + 3] = 255; }
  return out;
}

/** Grow a mask by r pixels (square), and fill any enclosed gaps. */
export function growMask(mask, w, h, r = 2) {
  let m = Uint8Array.from(mask);
  for (let k = 0; k < r; k++) {
    const g = Uint8Array.from(m);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!m[y * w + x] && ((x > 0 && m[y * w + x - 1]) || (x < w - 1 && m[y * w + x + 1]) || (y > 0 && m[(y - 1) * w + x]) || (y < h - 1 && m[(y + 1) * w + x]))) g[y * w + x] = 1;
    m = g;
  }
  // fill what the mask encloses (the inside of a ring of selected edge splats)
  const out = new Uint8Array(w * h), q = [];
  for (let x = 0; x < w; x++) q.push(x, (h - 1) * w + x); for (let y = 0; y < h; y++) q.push(y * w, y * w + w - 1);
  while (q.length) { const k = q.pop(); if (out[k] || m[k]) continue; out[k] = 1; const x = k % w, y = (k / w) | 0; if (x > 0) q.push(k - 1); if (x < w - 1) q.push(k + 1); if (y > 0) q.push(k - w); if (y < h - 1) q.push(k + w); }
  for (let i = 0; i < w * h; i++) out[i] = out[i] ? 0 : 1;
  return out;
}
