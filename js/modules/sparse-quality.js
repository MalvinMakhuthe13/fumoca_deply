/**
 * Sparse / limited-imagery quality boost
 *
 * When capture has few views, Gaussians look thin and gappy.
 * This pass is browser-side and non-destructive:
 *  1. Statistical floater removal (optional)
 *  2. Local density gap fill (neighbours → insert soft points)
 *  3. Opacity boost on dense clusters (solid surfaces)
 *
 * Designed to feed better meshes and NIF depth, not replace a real multi-view rebuild.
 */

function dist2(ax, ay, az, bx, by, bz) {
  const dx = ax - bx, dy = ay - by, dz = az - bz;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * @param {object} state  Studio state: positions Float32Array, colors, opacities?, alive Bool[], count
 * @param {object} opts
 * @returns {{ added: number, removed: number, message: string }}
 */
export function boostSparseCapture(state, opts = {}) {
  const {
    floaterAggression = 0.5,
    floaterMask = null,
    gapRadius = 0.08,
    maxInserts = 50_000,
    opacityBoost = 0.15,
    onProgress,
  } = opts;

  if (!state?.positions || !state.alive) {
    throw new Error('No splat state loaded');
  }

  const N = state.alive.length;
  const pos = state.positions;
  let removed = 0;
  let added = 0;

  // --- 1. Floater pass: the shared density + connectivity finder ---
  // (A stride-sampled neighbour count here used to mark most of a real scan as
  // "floaters", because faint surfaces have few neighbours in any small sample.)
  onProgress?.('Scanning floaters…');
  const samples = [];
  for (let i = 0; i < N; i++) if (state.alive[i]) samples.push(i);
  if (samples.length < 50) return { added: 0, removed: 0, message: 'Too few points to boost' };
  const step = Math.max(1, Math.floor(samples.length / 2000));
  if (floaterMask) {
    const mask = floaterMask(pos, state.alive, { aggression: floaterAggression, opacity: state.opacity || state.opacities || null });
    for (let i = 0; i < N; i++) if (mask[i] && state.alive[i]) { state.alive[i] = 0; removed++; }
  }

  // --- 2. Opacity boost on survivors ---
  const opac = state.opacity || state.opacities;
  if (opac) {
    onProgress?.('Boosting solid surfaces…');
    for (let i = 0; i < N; i++) {
      if (!state.alive[i]) continue;
      opac[i] = Math.min(1, (opac[i] ?? 0.7) + opacityBoost);
    }
  }

  // --- 3. Gap markers (metadata only unless gap-filler is available) ---
  onProgress?.('Marking sparse regions…');
  const gapHints = [];
  const rGap2 = gapRadius * gapRadius;
  for (let s = 0; s < samples.length && gapHints.length < maxInserts; s += step * 2) {
    const i = samples[s];
    if (!state.alive[i]) continue;
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    let near = 0;
    for (let t = 0; t < samples.length; t += step) {
      const j = samples[t];
      if (j === i || !state.alive[j]) continue;
      if (dist2(x, y, z, pos[j * 3], pos[j * 3 + 1], pos[j * 3 + 2]) < rGap2) near++;
    }
    if (near < 4) {
      gapHints.push([x, y, z]);
    }
  }

  // Hand off to gap filler if present
  if (gapHints.length && typeof window.FUMOCA_GapFiller?.fillFromHints === 'function') {
    onProgress?.(`Filling ${gapHints.length} sparse regions…`);
    const result = window.FUMOCA_GapFiller.fillFromHints(state, gapHints, { maxInserts });
    added = result?.added ?? 0;
  }

  const message = `Sparse boost: removed ${removed} floaters, gap hints ${gapHints.length}, inserted ${added}`;
  onProgress?.(message);
  return { added, removed, gapHints: gapHints.length, message };
}

if (typeof window !== 'undefined') {
  window.FUMOCA_SparseQuality = { boostSparseCapture };
}
