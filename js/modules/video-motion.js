/**
 * FUMOCA video motion — learn how a real part moves from a video (no AI).
 *
 * Film a car door, a lid, a drawer opening (phone held fairly still). Mark the
 * moving part on the first frame. Points on the part are followed frame to
 * frame (pyramidal Lucas–Kanade); points around it measure the camera's own
 * shake, which is taken away. How far the part has travelled along its way,
 * over time, is its opening: the real timing, push and bounce of that object.
 * The result is the same curve "Act it out" makes, so it can drive any part
 * (learn a car door's swing, use that feel on a lid).
 *
 *   Frame         { w, h, data: Float32Array grey 0…1 }
 *   goodPoints    Shi–Tomasi corners inside a box
 *   trackPoints   pyramidal Lucas–Kanade
 *   learnOpening  frames + box → { samples, curve, quality }
 *   framesFromVideo (browser) a video file → small grey frames
 */
import { toPartCurve } from './motion-recorder.js';

// ── images ────────────────────────────────────────────────────────────────
export function makeFrame(w, h, data) { return { w, h, data: data instanceof Float32Array ? data : Float32Array.from(data) }; }

function down2(f) {                       // half size, 2×2 average
  const w = Math.max(1, f.w >> 1), h = Math.max(1, f.h >> 1), out = new Float32Array(w * h), d = f.data, W = f.w;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (2 * y) * W + 2 * x;
    out[y * w + x] = (d[i] + d[Math.min(i + 1, d.length - 1)] + d[Math.min(i + W, d.length - 1)] + d[Math.min(i + W + 1, d.length - 1)]) / 4;
  }
  return { w, h, data: out };
}
function blur(f) {                         // 1-2-1 both ways: steadier gradients
  const { w, h, data: d } = f, t = new Float32Array(w * h), o = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const l = Math.max(0, x - 1), r = Math.min(w - 1, x + 1); t[y * w + x] = (d[y * w + l] + 2 * d[y * w + x] + d[y * w + r]) / 4; }
  for (let y = 0; y < h; y++) { const u = Math.max(0, y - 1), b = Math.min(h - 1, y + 1); for (let x = 0; x < w; x++) o[y * w + x] = (t[u * w + x] + 2 * t[y * w + x] + t[b * w + x]) / 4; }
  return { w, h, data: o };
}
export function pyramid(f, levels = 3) {
  const p = [blur(f)];
  for (let i = 1; i < levels && p[i - 1].w > 16 && p[i - 1].h > 16; i++) p.push(down2(p[i - 1]));
  return p;
}
function sample(f, x, y) {                 // bilinear, clamped
  const { w, h, data } = f;
  x = Math.max(0, Math.min(w - 1.001, x)); y = Math.max(0, Math.min(h - 1.001, y));
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  return (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + w] * (1 - fx) + data[i + w + 1] * fx) * fy;
}

// ── corners ───────────────────────────────────────────────────────────────
/** Strongest well-spread corners in a box [x0,y0,x1,y1] (pixels). */
export function goodPoints(f, box, { max = 120, spacing = 0, inside = true } = {}) {
  const { w, h, data } = blur(f);
  const [bx0, by0, bx1, by1] = box.map(Math.round);
  const sp = spacing || Math.max(3, Math.round(Math.sqrt(((bx1 - bx0) * (by1 - by0)) / (max * 2.5))));
  const cand = [];
  const r = 2;
  for (let y = r + 1; y < h - r - 1; y += 2) for (let x = r + 1; x < w - r - 1; x += 2) {
    const inBox = x >= bx0 && x <= bx1 && y >= by0 && y <= by1;
    if (inBox !== inside) continue;
    let a = 0, b = 0, c = 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const i = (y + dy) * w + x + dx;
      const gx = (data[i + 1] - data[i - 1]) / 2, gy = (data[i + w] - data[i - w]) / 2;
      a += gx * gx; b += gx * gy; c += gy * gy;
    }
    const tr = (a + c) / 2, lam = tr - Math.sqrt(Math.max(0, tr * tr - (a * c - b * b)));   // smaller eigenvalue
    if (lam > 1e-5) cand.push([lam, x, y]);
  }
  cand.sort((p, q) => q[0] - p[0]);
  const out = [], cell = new Map(), key = (x, y) => ((x / sp) | 0) + ',' + ((y / sp) | 0);
  const floor = cand.length ? cand[0][0] * 0.02 : 0;
  for (const [lam, x, y] of cand) {
    if (lam < floor || out.length >= max) break;
    let ok = true;
    for (let i = -1; i <= 1 && ok; i++) for (let j = -1; j <= 1 && ok; j++) {
      const k = (((x / sp) | 0) + i) + ',' + (((y / sp) | 0) + j), p = cell.get(k);
      if (p && Math.hypot(p[0] - x, p[1] - y) < sp) ok = false;
    }
    if (ok) { out.push([x, y]); cell.set(key(x, y), [x, y]); }
  }
  return out;
}

// ── Lucas–Kanade ──────────────────────────────────────────────────────────
/**
 * Follow points from frame A to frame B. Returns [[x,y]|null] (null = lost:
 * left the picture, no texture, or not the same patch any more).
 */
export function trackPoints(pyrA, pyrB, pts, { win = 5, iters = 14, maxErr = 0.06 } = {}) {
  const L = Math.min(pyrA.length, pyrB.length);
  return pts.map(([px, py]) => {
    let gx0 = 0, gy0 = 0;                    // guess carried down the pyramid
    for (let l = L - 1; l >= 0; l--) {
      const A = pyrA[l], B = pyrB[l], s = 1 / (1 << l), x = px * s, y = py * s;
      // gradient matrix over the window in A
      let a = 0, b = 0, c = 0;
      const IX = [], IY = [], IA = [];
      for (let dy = -win; dy <= win; dy++) for (let dx = -win; dx <= win; dx++) {
        const ix = (sample(A, x + dx + 1, y + dy) - sample(A, x + dx - 1, y + dy)) / 2;
        const iy = (sample(A, x + dx, y + dy + 1) - sample(A, x + dx, y + dy - 1)) / 2;
        IX.push(ix); IY.push(iy); IA.push(sample(A, x + dx, y + dy));
        a += ix * ix; b += ix * iy; c += iy * iy;
      }
      const det = a * c - b * b;
      if (det < 1e-9) { if (l === 0) return null; gx0 *= 2; gy0 *= 2; continue; }
      let vx = gx0, vy = gy0;
      for (let it = 0; it < iters; it++) {
        let ex = 0, ey = 0, k = 0;
        for (let dy = -win; dy <= win; dy++) for (let dx = -win; dx <= win; dx++, k++) {
          const diff = IA[k] - sample(B, x + dx + vx, y + dy + vy);
          ex += diff * IX[k]; ey += diff * IY[k];
        }
        const ux = (c * ex - b * ey) / det, uy = (a * ey - b * ex) / det;
        vx += ux; vy += uy;
        if (ux * ux + uy * uy < 1e-4) break;
      }
      if (l > 0) { gx0 = vx * 2; gy0 = vy * 2; } else { gx0 = vx; gy0 = vy; }
    }
    const nx = px + gx0, ny = py + gy0, A = pyrA[0], B = pyrB[0];
    if (nx < 1 || ny < 1 || nx > B.w - 2 || ny > B.h - 2) return null;
    // still the same patch?
    let err = 0, n = 0;
    for (let dy = -win; dy <= win; dy += 2) for (let dx = -win; dx <= win; dx += 2, n++) err += Math.abs(sample(A, px + dx, py + dy) - sample(B, nx + dx, ny + dy));
    return err / n > maxErr ? null : [nx, ny];
  });
}

/** Rotation (radians) best taking points A onto B, both centred (2D Procrustes). */
function turnBetween(A, B) {
  const n = A.length; if (n < 3) return 0;
  let ax = 0, ay = 0, bx = 0, by = 0;
  for (let i = 0; i < n; i++) { ax += A[i][0]; ay += A[i][1]; bx += B[i][0]; by += B[i][1]; }
  ax /= n; ay /= n; bx /= n; by /= n;
  let sc = 0, ss = 0;
  for (let i = 0; i < n; i++) {
    const x = A[i][0] - ax, y = A[i][1] - ay, u = B[i][0] - bx, v = B[i][1] - by;
    sc += x * u + y * v; ss += x * v - y * u;
  }
  return Math.atan2(ss, sc);
}
/** Rigid 2D motion (turn + shift) of a→b that explains the most pairs. */
function rigidFrom(P) {
  const n = P.length; let ax = 0, ay = 0, bx = 0, by = 0;
  for (const l of P) { ax += l.a[0]; ay += l.a[1]; bx += l.b[0]; by += l.b[1]; }
  ax /= n; ay /= n; bx /= n; by /= n;
  let sc = 0, ss = 0;
  for (const l of P) { const x = l.a[0] - ax, y = l.a[1] - ay, u = l.b[0] - bx, v = l.b[1] - by; sc += x * u + y * v; ss += x * v - y * u; }
  const th = Math.atan2(ss, sc), c = Math.cos(th), s = Math.sin(th);
  return { c, s, tx: bx - (c * ax - s * ay), ty: by - (s * ax + c * ay) };
}
function rigidErr(m, l) { return Math.hypot(m.c * l.a[0] - m.s * l.a[1] + m.tx - l.b[0], m.s * l.a[0] + m.c * l.a[1] + m.ty - l.b[1]); }
function ransacRigid(P, tol, rand, iters = 80) {
  if (P.length < 3) return null;
  let best = null, bestN = 0;
  for (let k = 0; k < iters; k++) {
    const i = (rand() * P.length) | 0, j = (rand() * P.length) | 0;
    if (i === j || Math.hypot(P[i].a[0] - P[j].a[0], P[i].a[1] - P[j].a[1]) < 4) continue;
    const m = rigidFrom([P[i], P[j]]);
    let n = 0; for (const l of P) if (rigidErr(m, l) < tol) n++;
    if (n > bestN) { bestN = n; best = m; }
  }
  if (!best || bestN < 3) return null;
  return rigidFrom(P.filter(l => rigidErr(best, l) < tol));
}
/** Small thumbnail (average pooling), for comparing whole pictures. */
function thumb(F, tw = 24, th = 16) {
  const out = new Float32Array(tw * th), cnt = new Float32Array(tw * th);
  for (let y = 0; y < F.h; y++) { const ty = Math.min(th - 1, (y * th / F.h) | 0); for (let x = 0; x < F.w; x++) { const k = ty * tw + Math.min(tw - 1, (x * tw / F.w) | 0); out[k] += F.data[y * F.w + x]; cnt[k]++; } }
  for (let k = 0; k < out.length; k++) out[k] /= cnt[k] || 1;
  return out;
}
/**
 * A cut between two frames: the two pictures are unrelated (their thumbnails
 * hardly correlate). A pan, a moving part or a change of light keeps them related.
 */
export function isCut(A, B) {
  if (A.w !== B.w || A.h !== B.h) return true;
  const a = thumb(A), b = thumb(B), n = a.length;
  let ma = 0, mb = 0; for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
  let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
  if (saa < 1e-8 || sbb < 1e-8) return Math.abs(ma - mb) > 0.3;   // flat frames: only a big change counts
  return sab / Math.sqrt(saa * sbb) < 0.35;
}
const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * Frames + the moving part's box on the first frame → its opening over time.
 * Returns { samples:[{t,v}], curve, quality:{ points, kept, shake, travel }, path }.
 * `fps` gives the frames' timing.
 */
export function learnOpening(frames, box, { fps = 30, minPoints = 8, moveEps = 0.3, clearPx = 1.0, debug = null, onProgress = null } = {}) {
  if (!frames?.length || frames.length < 3) throw new Error('The video is too short: film the whole opening.');
  let pyrPrev = pyramid(frames[0]);
  let part = goodPoints(frames[0], box, { max: 120 });
  let bg = goodPoints(frames[0], box, { max: 80, inside: false });
  if (part.length < minPoints) throw new Error('Not enough detail on the part to follow: mark a bigger area, or film in better light.');
  const firstPart = part.length;
  let state = part.map(() => ({ part: false })), memPeak = 0;
  let seed = 9; const seedRand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  // where the part is, followed through the video (shake removed)
  let pos = [0, 0], lost = 0, shakeSum = 0, angle = 0;
  const path = [[0, 0]], angles = [0];
  // the box rides along with the part, so new points can be found when old ones are lost
  let cur = box.slice();
  let cutAt = null;
  for (let f = 1; f < frames.length; f++) {
    // an edit (a car review cuts to another shot): the picture changes all at once.
    // Stop there: what comes after isn't this opening.
    if (isCut(frames[f - 1], frames[f])) { cutAt = f; break; }
    const pyr = pyramid(frames[f]);
    const pn = trackPoints(pyrPrev, pyr, part), bn = trackPoints(pyrPrev, pyr, bg);
    const lostAll = (pn.filter(x => !x).length + bn.filter(x => !x).length) / Math.max(1, pn.length + bn.length);
    if (lostAll > 0.85 && f > 2) { cutAt = f; break; }
    const bdx = [], bdy = [];
    bn.forEach((p, i) => { if (p) { bdx.push(p[0] - bg[i][0]); bdy.push(p[1] - bg[i][1]); } });
    const sx = bdx.length >= 4 ? median(bdx) : 0, sy = bdy.length >= 4 ? median(bdy) : 0;   // camera shake
    shakeSum += Math.hypot(sx, sy);
    // only points that really moved this frame belong to the moving part (a loose box also
    // holds background, which stays put once the shake is taken away)
    // Which points are the part: in frames where something clearly moves, one rigid turn +
    // shift is fitted (RANSAC); the points it explains, that did move, join the part for good.
    // Every frame (however slow: the soft end of an opening) is then measured on members only.
    const live = [];
    pn.forEach((p, i) => { if (p) live.push({ i, a: part[i], b: [p[0] - sx, p[1] - sy], r: Math.hypot(p[0] - part[i][0] - sx, p[1] - part[i][1] - sy) }); });
    const rs = live.map(l => l.r).sort((x, y) => x - y), p90 = rs[Math.floor(rs.length * 0.9)] || 0;
    if (p90 > clearPx) {
      const movers = live.filter(l => l.r > moveEps * 2);
      const fit = ransacRigid(movers, 0.7, seedRand);
      if (fit) {
        for (const l of movers) if (rigidErr(fit, l) < 0.7) state[l.i].part = true;
        // a member that clearly does not move with the part (background at its edge) leaves it
        for (const l of live) if (state[l.i].part && rigidErr(fit, l) > Math.max(1.5, p90 * 0.5)) state[l.i].part = false;
      }
    }
    const mem = live.filter(l => state[l.i].part);
    let dx = 0, dy = 0;
    if (live.length < 3) lost++;
    else if (mem.length >= 3) {
      // the biggest group moving together is the part (a stray background point can't pull it)
      const tol = Math.max(0.2, 0.3 * median(mem.map(l => l.r)));
      const fit = ransacRigid(mem, tol, seedRand, 60);
      const use = fit ? mem.filter(l => rigidErr(fit, l) < tol) : mem;
      const set = use.length >= 3 ? use : mem;
      dx = median(set.map(l => l.b[0] - l.a[0])); dy = median(set.map(l => l.b[1] - l.a[1]));
      angle += turnBetween(set.map(l => l.a), set.map(l => l.b));
    }
    const B = mem.map(l => l.b);
    angles.push(angle);
    if (onProgress && (f % 5 === 0)) onProgress(f / (frames.length - 1));
    debug?.push({ f, live: live.length, mem: mem.length, p90: +p90.toFixed(2), deg: +(angle * 180 / Math.PI).toFixed(1) });
    pos = [pos[0] + dx, pos[1] + dy];
    path.push(pos.slice());
    // where the part is now: around the points that moved (it may have turned), else carried along
    if (B.length >= 3) {
      const xs = B.map(p => p[0] + sx), ys = B.map(p => p[1] + sy);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), mx = (x1 - x0) * 0.25 + 4, my = (y1 - y0) * 0.25 + 4;
      cur = [x0 - mx, y0 - my, x1 + mx, y1 + my];
    } else cur = [cur[0] + dx + sx, cur[1] + dy + sy, cur[2] + dx + sx, cur[3] + dy + sy];
    state = state.filter((_, i) => pn[i]); part = pn.filter(Boolean); bg = bn.filter(Boolean);
    // top the points up where they were lost (the part turns away, things cover it)
    const clip = [Math.max(0, cur[0]), Math.max(0, cur[1]), Math.min(frames[f].w - 1, cur[2]), Math.min(frames[f].h - 1, cur[3])];
    // keep the part well covered: its fast-moving end loses points every frame
    const memNow = part.filter((_, i) => state[i].part);
    if ((part.length < firstPart * 0.9 || (memPeak && memNow.length < memPeak * 0.85)) && clip[2] - clip[0] > 6 && clip[3] - clip[1] > 6) {
      const near = Math.max(5, Math.sqrt(((clip[2] - clip[0]) * (clip[3] - clip[1])) / 120) * 1.6);
      for (const p of goodPoints(frames[f], clip, { max: 160 })) {
        if (part.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < 3)) continue;
        // right next to points that are the part → it is the part too
        const joins = memNow.length >= 3 && memNow.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < near);
        part.push(p); state.push({ part: joins });
      }
    }
    memPeak = Math.max(memPeak, part.filter((_, i) => state[i].part).length);
    if (bg.length < 20) bg = goodPoints(frames[f], clip, { max: 80, inside: false });
    pyrPrev = pyr;
  }
  // openness: travel along the way from rest to where it ends up (a swing out
  // and back past the end shows as going above 1 and settling)
  const end = path[path.length - 1];
  // the furthest point from the start marks the direction of travel (robust to a short end)
  let far = end, farD = Math.hypot(end[0], end[1]);
  for (const p of path) { const d = Math.hypot(p[0], p[1]); if (d > farD * 1.6) { far = p; farD = d; } }
  const travel = Math.hypot(end[0], end[1]) > farD * 0.5 ? Math.hypot(end[0], end[1]) : farD;
  if (travel < 2 && !(Math.abs(angles[angles.length - 1]) > 0.14)) throw new Error('The part hardly moves in this video: film the whole opening, closed to open.');
  const ref = Math.hypot(end[0], end[1]) > farD * 0.5 ? end : far;
  const u = [ref[0] / Math.hypot(ref[0], ref[1]), ref[1] / Math.hypot(ref[0], ref[1])];
  let raw = path.map(p => (p[0] * u[0] + p[1] * u[1]) / Math.hypot(ref[0], ref[1]));
  // a part that turns in the picture (a lid filmed from the side): its angle is the truer measure
  const endA = angles[angles.length - 1], peakA = angles.reduce((m, a) => (Math.abs(a) > Math.abs(m) ? a : m), 0);
  const refA = Math.abs(endA) > Math.abs(peakA) * 0.5 ? endA : peakA;
  const turned = Math.abs(refA) * 180 / Math.PI;
  const measure = turned > 8 ? 'turn' : 'travel';
  if (measure === 'turn') raw = angles.map(a => a / refA);
  // smooth a little (tracking jitter), then trim the still start and end
  const sm = raw.map((v, i) => { let s = 0, n = 0; for (let k = -1; k <= 1; k++) { const j = i + k; if (j >= 0 && j < raw.length) { s += raw[j] * (k ? 1 : 2); n += k ? 1 : 2; } } return s / n; });
  const moveTol = 0.03;
  let a = sm.findIndex(v => Math.abs(v) > moveTol); if (a < 0) a = 0; a = Math.max(0, a - 1);
  const last = sm[sm.length - 1];
  let b = sm.length - 1; while (b > a + 1 && Math.abs(sm[b - 1] - last) < moveTol * 0.5) b--;
  const samples = [];
  for (let i = a; i <= b; i++) samples.push({ t: (i - a) / fps, v: Math.round(sm[i] * 200) / 200 });
  const curve = toPartCurve(samples, { tol: 0.012 });
  return {
    samples, curve, path,
    // when the motion happens in the video (seconds): the sound of that moment goes with it
    start: +(a / fps).toFixed(3), end: +(b / fps).toFixed(3),
    quality: { cutAt: cutAt != null ? +(cutAt / fps).toFixed(2) : null, measure, turnedDeg: +turned.toFixed(1), points: firstPart, lostFrames: lost, frames: frames.length, shake: +(shakeSum / frames.length).toFixed(2), travel: +travel.toFixed(1),
      ok: lost < frames.length * 0.2 },
  };
}

// ── the sound of the moment: the video's own audio, cut to the motion ─────
/** Mono 16-bit WAV from float samples. */
export function encodeWav(samples, rate) {
  const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
  return new Uint8Array(buf);
}
/**
 * Cut the video's sound from `start` to `end` seconds (a little before, a
 * little after, faded), as a small WAV data URL. null when the video is silent.
 */
export async function soundFromVideo(file, start, end, { before = 0.15, after = 0.7, rate = 22050, maxBytes = 1_400_000 } = {}) {
  const AC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const ACtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC || !ACtx) return null;
  const ctx = new ACtx();
  let audio;
  try { audio = await ctx.decodeAudioData(await file.arrayBuffer()); } catch (_) { ctx.close?.(); return null; }
  ctx.close?.();
  const t0 = Math.max(0, start - before), t1 = Math.min(audio.duration, Math.max(end, start + 0.2) + after);
  const secs = Math.min(t1 - t0, (maxBytes - 44) / 2 / rate);
  if (!(secs > 0.05)) return null;
  // mix down to mono and resample with an offline render
  const off = new AC(1, Math.ceil(secs * rate), rate), src = off.createBufferSource();
  src.buffer = audio; src.connect(off.destination); src.start(0, t0, secs);
  const out = (await off.startRendering()).getChannelData(0);
  let peak = 0; for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak < 0.01) return null;   // silent
  // short fades so it starts and stops cleanly
  const f = Math.floor(rate * 0.03);
  for (let i = 0; i < f; i++) { out[i] *= i / f; out[out.length - 1 - i] *= i / f; }
  const wav = encodeWav(out, rate);
  let bin = ''; for (let i = 0; i < wav.length; i += 0x8000) bin += String.fromCharCode.apply(null, wav.subarray(i, i + 0x8000));
  return { dataUrl: 'data:audio/wav;base64,' + btoa(bin), seconds: secs, peak };
}

// ── browser: a video file → small grey frames ─────────────────────────────
/** Decode a video at `fps`, scaled so the long side is `size` px. */
export async function framesFromVideo(file, { fps = 30, size = 320, maxSeconds = 10, onProgress } = {}) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  try {
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error('This video could not be opened in the browser (try MP4 or WebM).')); });
    // some recordings (browser WebM) don't say how long they are until you seek to the end
    if (!Number.isFinite(v.duration)) {
      await new Promise((res) => { const done = () => { v.ondurationchange = null; res(); }; v.ondurationchange = () => Number.isFinite(v.duration) && done(); v.currentTime = 1e7; setTimeout(done, 3000); });
    }
    if (!Number.isFinite(v.duration) || v.duration <= 0) throw new Error('Could not read the video length: try exporting it as MP4.');
    const s = size / Math.max(v.videoWidth, v.videoHeight);
    const w = Math.max(16, Math.round(v.videoWidth * s)), h = Math.max(16, Math.round(v.videoHeight * s));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    const dur = Math.min(v.duration || 0, maxSeconds), n = Math.max(2, Math.floor(dur * fps));
    const frames = [];
    let first = null;
    for (let i = 0; i < n; i++) {
      await new Promise((res) => { v.onseeked = res; v.currentTime = Math.min(dur - 1e-3, i / fps); });
      ctx.drawImage(v, 0, 0, w, h);
      if (!first) first = cv.toDataURL('image/jpeg', 0.8);
      const px = ctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
      for (let k = 0; k < w * h; k++) g[k] = (px[k * 4] * 0.299 + px[k * 4 + 1] * 0.587 + px[k * 4 + 2] * 0.114) / 255;
      frames.push({ w, h, data: g });
      onProgress?.((i + 1) / n);
    }
    return { frames, fps, width: w, height: h, firstImage: first, truncated: (v.duration || 0) > maxSeconds };
  } finally { URL.revokeObjectURL(url); }
}

// ── learned feels: a motion learned once, used on any part ────────────────
const LIB_KEY = 'fumoca.learnedFeels.v1';
export function loadFeels() {
  try { const a = JSON.parse(globalThis.localStorage?.getItem(LIB_KEY) || '[]'); return Array.isArray(a) ? a.filter(x => x?.name && x?.curve?.keys?.length >= 2).slice(0, 50) : []; } catch { return []; }
}
export function saveFeel(name, curve) {
  const list = loadFeels().filter(f => f.name !== name);
  list.unshift({ name: String(name).replace(/[<>]/g, '').slice(0, 40) || 'Learned', curve, at: Date.now() });
  try { globalThis.localStorage?.setItem(LIB_KEY, JSON.stringify(list.slice(0, 50))); } catch { /* storage full or blocked */ }
  return list;
}

export default { makeFrame, pyramid, goodPoints, trackPoints, learnOpening, framesFromVideo, loadFeels, saveFeel };
