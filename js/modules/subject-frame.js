/**
 * Where the subject is, ignoring stray far-away splats.
 *
 * A scan often keeps a few Gaussians far from the object (sky, walls,
 * reconstruction noise). Framing on the full box then puts the camera so far
 * back that the object is a speck. This takes the 2nd–98th percentile on
 * each axis, the same idea Studio's AutoFix uses, and only overrides the full
 * box when the stray splats inflate it more than threefold.
 *
 * positions: flat [x, y, z, …] array. Returns { center: [x,y,z], radius, robust }.
 */
export function subjectFrame(positions, { sample = 20000, low = 0.02, high = 0.98 } = {}) {
  const n = Math.floor((positions?.length || 0) / 3);
  if (!n) return null;
  const step = Math.max(1, Math.floor(n / sample));
  const axes = [[], [], []];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i += step) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i * 3 + k];
      if (!Number.isFinite(v)) continue;
      axes[k].push(v);
      if (v < lo[k]) lo[k] = v;
      if (v > hi[k]) hi[k] = v;
    }
  }
  if (axes[0].length < 3) return null;
  const fullCenter = lo.map((v, k) => (v + hi[k]) / 2);
  const fullRadius = Math.max(0.01, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2);
  if (axes[0].length < 100) return { center: fullCenter, radius: fullRadius, robust: false };
  const q = (arr, f) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor((arr.length - 1) * f)))];
  const a = [], b = [];
  for (let k = 0; k < 3; k++) { axes[k].sort((x, y) => x - y); a.push(q(axes[k], low)); b.push(q(axes[k], high)); }
  const center = a.map((v, k) => (v + b[k]) / 2);
  const radius = Math.max(0.01, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 2);
  if (fullRadius < radius * 3) return { center: fullCenter, radius: fullRadius, robust: false };
  return { center, radius, robust: true };
}
