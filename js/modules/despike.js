/**
 * Clean spikes — removes the sharp needles, streaks and blown-up halos that
 * make a Gaussian scan look scratchy, without blurring the real surface.
 *
 * What makes a "spike": one axis much longer than the other two (a needle)
 * or a splat far bigger than its neighbours (a streak or halo). Flat discs
 * (two long axes, one thin) are how real surfaces are drawn and are kept.
 *
 *   1. Needles: the long axis is cut back to `ratio` × the middle axis.
 *   2. Oversized: anything larger than `local` × its neighbourhood's typical
 *      size is scaled down to that size (shape kept).
 *   3. Optional delete: loose needles with almost no neighbours, and faint
 *      oversized haze. Nothing is deleted unless asked.
 *
 * Pure: it plans on plain arrays and applies to them. Strength 0 is a no-op.
 */
import { buildGrid, neighboursOf, localScaleEstimate } from './smooth-soften.js?v=20261203-devices02';

const lerp = (a, b, t) => a + (b - a) * t;

/** Thresholds for a strength 0..100. Higher = cleaner. */
export function despikeSettings(strengthPct) {
  const s = Math.max(0, Math.min(100, Number(strengthPct) || 0)) / 100;
  return {
    s,
    ratio: lerp(16, 3.2, s),          // needle: long ÷ middle axis allowed
    local: lerp(9, 2.6, s),           // oversized vs neighbours
    global: lerp(30, 7, s),           // only splats this many × the scene median are checked against neighbours
    looseNeighbours: s > 0.66 ? 2 : 1,
  };
}

function sortedAxes(sx, sy, sz) {
  // returns [longIdx, midIdx, shortIdx]
  if (sx >= sy) {
    if (sy >= sz) return [0, 1, 2];
    return sx >= sz ? [0, 2, 1] : [2, 0, 1];
  }
  if (sx >= sz) return [1, 0, 2];
  return sy >= sz ? [1, 2, 0] : [2, 1, 0];
}

/**
 * Plan the clean. state: { positions, alive, scaleXYZ, opacity }.
 * Returns { ok, edits: Map<i,[sx,sy,sz]>, remove: number[], stats }.
 */
export function planDespike(state, opts = {}) {
  const t0 = Date.now();
  const { positions, alive, scaleXYZ, opacity } = state || {};
  if (!positions || !alive || !scaleXYZ) return { ok: false, error: 'This needs a Gaussian splat with per-axis sizes (.ply / .splat / .nif).', edits: new Map(), remove: [], stats: null };
  const set = despikeSettings(opts.strength ?? 60);
  const removeLoose = opts.removeLoose === true;
  const n = alive.length;
  const edits = new Map();
  const remove = [];
  if (set.s <= 0 && !removeLoose) return { ok: true, edits, remove, stats: { needles: 0, oversized: 0, removed: 0, checked: 0, ms: 0 } };

  const maxAxis = new Float32Array(n);
  const sample = [];
  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    const a = scaleXYZ[i * 3], b = scaleXYZ[i * 3 + 1], c = scaleXYZ[i * 3 + 2];
    const m = Math.max(a, b, c);
    maxAxis[i] = m;
    if ((opacity?.[i] ?? 1) >= 0.1 && (i % 3 === 0)) sample.push(m);
  }
  sample.sort((x, y) => x - y);
  const median = sample.length ? sample[sample.length >> 1] : 0.01;
  const cell = Math.max(median * 3, 1e-5);
  const radius = cell * 1.8;
  let grid = null;
  const scratch = [];
  const getGrid = () => (grid ||= buildGrid(positions, alive, cell));

  let needles = 0, oversized = 0, checked = 0;
  for (let i = 0; i < n; i++) {
    if (!alive[i]) continue;
    const sx = scaleXYZ[i * 3], sy = scaleXYZ[i * 3 + 1], sz = scaleXYZ[i * 3 + 2];
    if (!(sx > 0) || !(sy > 0) || !(sz > 0)) continue;
    const order = sortedAxes(sx, sy, sz);
    const v = [sx, sy, sz];
    let L = v[order[0]];
    const M = v[order[1]];
    let changed = false;
    let isNeedle = false;

    // 1. needle
    if (set.s > 0 && L > M * set.ratio) {
      v[order[0]] = M * set.ratio; L = v[order[0]];
      changed = true; isNeedle = true; needles++;
    }

    // 2. oversized vs the neighbourhood (only the suspicious ones are looked up)
    let neighbours = null;
    if (L > median * set.global || (removeLoose && (isNeedle || (opacity?.[i] ?? 1) < 0.12))) {
      checked++;
      neighbours = neighboursOf(i, positions, getGrid(), cell, radius, scratch);
      if (set.s > 0 && L > median * set.global) {
        const localMed = neighbours.length >= 3 ? (localScaleEstimate(neighbours, maxAxis, 24) || median) : median;
        const cap = Math.max(localMed, median) * set.local;
        if (L > cap) {
          const k = cap / L;
          v[0] *= k; v[1] *= k; v[2] *= k;
          changed = true; oversized++;
        }
      }
      // 3. loose spikes and haze
      if (removeLoose) {
        const op = opacity?.[i] ?? 1;
        const loose = neighbours.length <= set.looseNeighbours;
        const wasSpike = isNeedle || maxAxis[i] > median * set.global;
        if ((loose && (wasSpike || op < 0.12)) || (op < 0.06 && maxAxis[i] > median * 4)) {
          remove.push(i);
          edits.delete(i);
          continue;
        }
      }
    }
    if (changed) edits.set(i, [Math.max(1e-7, v[0]), Math.max(1e-7, v[1]), Math.max(1e-7, v[2])]);
  }
  return {
    ok: true, edits, remove,
    stats: { needles, oversized, removed: remove.length, checked, median: +median.toPrecision(4), strength: Math.round(set.s * 100), ms: Date.now() - t0 },
  };
}

/** Apply a plan. Returns { edited: Uint8Array, changed, removed }. */
export function applyDespike(state, plan) {
  const { alive, scaleXYZ, scale, selected } = state;
  const edited = new Uint8Array(alive.length);
  let changed = 0, removed = 0;
  if (!plan?.ok) return { edited, changed, removed };
  for (const [i, v] of plan.edits) {
    if (!alive[i]) continue;
    scaleXYZ[i * 3] = v[0]; scaleXYZ[i * 3 + 1] = v[1]; scaleXYZ[i * 3 + 2] = v[2];
    if (scale) scale[i] = Math.max(v[0], v[1], v[2]);
    edited[i] = 1; changed++;
  }
  for (const i of plan.remove) {
    if (!alive[i]) continue;
    alive[i] = 0;
    if (selected) selected[i] = 0;
    removed++;
  }
  return { edited, changed, removed };
}
