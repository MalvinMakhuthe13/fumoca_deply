/**
 * Smooth Soften â€” pure logic (Studio Clean optional pass).
 * Default: zero deletion. Strength 0 is a true no-op.
 * Orientation scores surface-aligned vs protruding streaks; never deletes by orientation.
 */

export function axisMetrics(scaleXYZ, scale, i) {
  if (scaleXYZ && i * 3 + 2 < scaleXYZ.length) {
    const a = Math.max(1e-8, scaleXYZ[i * 3] || 0);
    const b = Math.max(1e-8, scaleXYZ[i * 3 + 1] || 0);
    const c = Math.max(1e-8, scaleXYZ[i * 3 + 2] || 0);
    const max = Math.max(a, b, c);
    const min = Math.min(a, b, c);
    const dominant = a >= b && a >= c ? 0 : b >= c ? 1 : 2;
    return { a, b, c, max, min, dominant, ratio: max / min };
  }
  const s = Math.max(1e-8, scale?.[i] || 0.01);
  return { a: s, b: s, c: s, max: s, min: s, dominant: 0, ratio: 1 };
}

/** Isotropic summary = max axis (Studio selection / fallback convention). */
export function syncIsotropicScale(scale, scaleXYZ, i) {
  if (!scale || !scaleXYZ) return;
  scale[i] = Math.max(
    scaleXYZ[i * 3] || 0,
    scaleXYZ[i * 3 + 1] || 0,
    scaleXYZ[i * 3 + 2] || 0,
  );
}

/** Normalize quaternion [w,x,y,z]; invalid/zero â†’ identity. */
export function safeQuat(rotation, i) {
  if (!rotation || i * 4 + 3 >= rotation.length) return [1, 0, 0, 0];
  let w = rotation[i * 4], x = rotation[i * 4 + 1], y = rotation[i * 4 + 2], z = rotation[i * 4 + 3];
  const len = Math.hypot(w, x, y, z);
  if (!(len > 1e-10) || !Number.isFinite(len)) return [1, 0, 0, 0];
  return [w / len, x / len, y / len, z / len];
}

/**
 * Dominant local axis in world space. Studio rot layout: [w,x,y,z].
 */
export function dominantAxisWorld(rotation, i, dominant) {
  const [w, x, y, z] = safeQuat(rotation, i);
  if (dominant === 0) {
    return [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
  }
  if (dominant === 1) {
    return [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)];
  }
  return [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
}

/**
 * Surface normal from neighbour covariance (smallest eigenvector via analytic 3x3).
 * Falls back safely on degenerate / sparse neighbourhoods.
 */
export function localSurfaceNormal(positions, centreIdx, neighbourIdxs) {
  if (!neighbourIdxs || neighbourIdxs.length < 3) return [0, 1, 0];
  const cx = positions[centreIdx * 3], cy = positions[centreIdx * 3 + 1], cz = positions[centreIdx * 3 + 2];
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (let k = 0; k < neighbourIdxs.length; k++) {
    const j = neighbourIdxs[k];
    const dx = positions[j * 3] - cx, dy = positions[j * 3 + 1] - cy, dz = positions[j * 3 + 2] - cz;
    xx += dx * dx; xy += dx * dy; xz += dx * dz;
    yy += dy * dy; yz += dy * dz; zz += dz * dz;
  }
  const inv = 1 / neighbourIdxs.length;
  xx *= inv; xy *= inv; xz *= inv; yy *= inv; yz *= inv; zz *= inv;

  // Inverse-power-style: normal is direction of least variance.
  // Use cross-product of the two larger principal directions via cofactor of C.
  let nx = yy * zz - yz * yz;
  let ny = xz * yz - xy * zz;
  let nz = xy * yz - xz * yy;
  let len = Math.hypot(nx, ny, nz);
  if (len < 1e-14) {
    nx = yz * xy - xz * yy;
    ny = xz * xy - yz * xx;
    nz = xx * yy - xy * xy;
    len = Math.hypot(nx, ny, nz);
  }
  if (len < 1e-14) return [0, 1, 0];
  nx /= len; ny /= len; nz /= len;
  return [nx, ny, nz];
}

export function buildGrid(positions, alive, cell) {
  const map = new Map();
  for (let i = 0; i < alive.length; i++) {
    if (!alive[i]) continue;
    const kx = Math.floor(positions[i * 3] / cell);
    const ky = Math.floor(positions[i * 3 + 1] / cell);
    const kz = Math.floor(positions[i * 3 + 2] / cell);
    const key = `${kx},${ky},${kz}`;
    let b = map.get(key);
    if (!b) { b = []; map.set(key, b); }
    b.push(i);
  }
  return map;
}

export function neighboursOf(i, positions, grid, cell, radius, scratch) {
  const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
  const r2 = radius * radius;
  const cr = Math.max(1, Math.ceil(radius / cell));
  const kx0 = Math.floor(x / cell), ky0 = Math.floor(y / cell), kz0 = Math.floor(z / cell);
  const out = scratch || [];
  out.length = 0;
  for (let dx = -cr; dx <= cr; dx++) {
    for (let dy = -cr; dy <= cr; dy++) {
      for (let dz = -cr; dz <= cr; dz++) {
        const bucket = grid.get(`${kx0 + dx},${ky0 + dy},${kz0 + dz}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const j = bucket[k];
          if (j === i) continue;
          const ddx = positions[j * 3] - x;
          const ddy = positions[j * 3 + 1] - y;
          const ddz = positions[j * 3 + 2] - z;
          if (ddx * ddx + ddy * ddy + ddz * ddz <= r2) out.push(j);
        }
      }
    }
  }
  return out;
}

/**
 * Deterministic spatially-strided sample of neighbour max-axes.
 * Picks up to `maxSamples` indices evenly across the neighbour list
 * (grid traversal order is stable for a fixed scene).
 */
export function localScaleEstimate(neighbourIdxs, maxAxis, maxSamples = 24) {
  const n = neighbourIdxs.length;
  if (n === 0) return null;
  if (n <= maxSamples) {
    let sum = 0;
    for (let k = 0; k < n; k++) sum += maxAxis[neighbourIdxs[k]];
    return sum / n;
  }
  let sum = 0;
  for (let s = 0; s < maxSamples; s++) {
    const k = Math.floor((s * n) / maxSamples);
    sum += maxAxis[neighbourIdxs[k]];
  }
  return sum / maxSamples;
}

/**
 * Soften blend factor in [0,1]. Strength 0 â†’ 0 (true no-op on apply).
 */
export function softenBlend(strength01) {
  const s = Math.max(0, Math.min(1, strength01));
  return s * 0.8; // 0 at 0%, 0.8 at 100%
}

/**
 * @returns plan { ok, soften, remove, stats, ms }
 */
export function planSmoothSoften(state, opts = {}) {
  const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  const strengthPct = Math.max(0, Math.min(100, Number(opts.strength) || 0));
  const strength = strengthPct / 100;
  const allowRemove = opts.removeOutliers === true;
  const { positions, alive, scale, scaleXYZ, opacity, rotation } = state;

  if (!positions || !alive) {
    return { ok: false, error: 'missing state', soften: [], remove: [], stats: null, ms: 0 };
  }

  // Strength 0: true no-op plan (no candidates).
  if (strengthPct <= 0 && !allowRemove) {
    const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    return {
      ok: true,
      soften: [],
      remove: [],
      stats: { strength: 0, softenCount: 0, removeCount: 0, median: 0, radius: 0, nAlive: 0 },
      ms: +(t1 - t0).toFixed(2),
    };
  }

  const n = alive.length;
  const maxAxis = new Float64Array(n);
  const dominant = new Int8Array(n);
  const ratio = new Float64Array(n);
  const sample = [];

  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    const ax = axisMetrics(scaleXYZ, scale, i);
    maxAxis[i] = ax.max;
    dominant[i] = ax.dominant;
    ratio[i] = ax.ratio;
    if ((opacity?.[i] ?? 1) >= 0.12) sample.push(ax.max);
  }
  sample.sort((a, b) => a - b);
  const globalMedian = sample.length ? sample[sample.length >> 1] : 0.012;
  const cell = Math.max(globalMedian * 2.5, 0.02);
  const radius = Math.max(globalMedian * 5.5, cell * 1.6);
  const grid = buildGrid(positions, alive, cell);

  const ratioGate = 10 - strength * 5;
  const localMult = 3.8 - strength * 1.6;
  const scratch = [];
  const soften = [];
  const remove = [];

  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    const op = opacity?.[i] ?? 1;
    const maybeStreak = strengthPct > 0 && scaleXYZ && ratio[i] >= ratioGate && maxAxis[i] > globalMedian * (localMult * 0.75);
    const maybeOut = allowRemove && op < 0.14 && maxAxis[i] > globalMedian * 2.5;
    if (!maybeStreak && !maybeOut) continue;

    const neigh = neighboursOf(i, positions, grid, cell, radius, scratch);
    const est = localScaleEstimate(neigh, maxAxis, 24);
    const localMed = est != null && neigh.length >= 3 ? est : globalMedian;

    if (maybeStreak) {
      const excessiveVsLocal = maxAxis[i] > localMed * localMult;
      const supported = neigh.length >= 4;
      if (excessiveVsLocal && supported) {
        let orientBoost = 0;
        let surfaceAligned = false;
        if (rotation && neigh.length >= 5) {
          const normal = localSurfaceNormal(positions, i, neigh);
          const axis = dominantAxisWorld(rotation, i, dominant[i]);
          const al = Math.hypot(axis[0], axis[1], axis[2]) || 1;
          const align = Math.abs(axis[0] * normal[0] + axis[1] * normal[1] + axis[2] * normal[2]) / al;
          surfaceAligned = align < 0.35;
          orientBoost = align;
        }
        // Surface-aligned (fur/fabric along surface) needs stricter gates
        const ok =
          !surfaceAligned ||
          (ratio[i] >= ratioGate + 2 && maxAxis[i] > localMed * (localMult + 0.8));
        if (ok) {
          soften.push({
            i,
            dominant: dominant[i],
            max: maxAxis[i],
            localMed,
            ratio: ratio[i],
            orient: orientBoost,
            surfaceAligned,
          });
        }
      }
    }

    if (allowRemove) {
      const sparse = neigh.length <= 2;
      const faint = op < 0.14;
      const large = maxAxis[i] > localMed * (4.5 - strength * 1.2);
      if (sparse && faint && large) remove.push(i);
    }
  }

  const t1 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  return {
    ok: true,
    soften,
    remove,
    stats: {
      strength: strengthPct,
      softenCount: soften.length,
      removeCount: remove.length,
      median: +globalMedian.toFixed(5),
      radius: +radius.toFixed(5),
      nAlive: sample.length,
    },
    ms: +(t1 - t0).toFixed(2),
  };
}

/**
 * Apply plan. Strength 0 â†’ modified 0, no writes.
 * Only mutates scaleXYZ/scale (and alive if removeOutliers).
 */
export function applySmoothSoften(state, plan, opts = {}) {
  if (!plan?.ok) return { modified: 0, removed: 0 };
  const strengthPct = Math.max(0, Math.min(100, Number(opts.strength) ?? plan.stats?.strength ?? 40));
  const strength = strengthPct / 100;
  const blend = softenBlend(strength);
  const { scaleXYZ, scale, alive, selected } = state;
  let modified = 0;
  let removed = 0;

  if (blend > 0 && plan.soften?.length && scaleXYZ) {
    for (const item of plan.soften) {
      const i = item.i;
      if (!alive[i]) continue;
      const ax = axisMetrics(scaleXYZ, scale, i);
      const cap = Math.max(item.localMed * (2.2 - strength * 0.7), item.localMed * 1.4);
      if (ax.max <= cap) continue;
      const newMax = ax.max * (1 - blend) + cap * blend;
      const factor = newMax / ax.max;
      if (!(factor < 1 - 1e-12)) continue;
      const d = item.dominant;
      scaleXYZ[i * 3 + d] = Math.max(1e-6, (scaleXYZ[i * 3 + d] || ax.max) * factor);
      syncIsotropicScale(scale, scaleXYZ, i);
      modified++;
    }
  }

  if (opts.removeOutliers === true && plan.remove?.length) {
    for (const i of plan.remove) {
      if (!alive[i]) continue;
      alive[i] = 0;
      if (selected) selected[i] = 0;
      removed++;
    }
  }

  return { modified, removed };
}
