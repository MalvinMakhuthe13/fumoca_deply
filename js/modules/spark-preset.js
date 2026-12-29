/**
 * How Fumoca draws Gaussian splats — one preset for Studio and every viewer.
 *
 * Scans from Brush / gsplat / Postshot / Polycam are trained with the classic
 * 3DGS 0.3-pixel dilation and a 3σ splat footprint. Drawing them the same way
 * keeps surfaces solid and crisp, as in SuperSplat. Dropping the dilation or
 * cutting splats short makes small splats thinner and see-through, which
 * reads as a speckled, smoky surface.
 *
 *   preBlurAmount 0.3  classic dilation, no opacity reduction (as trained)
 *   blurAmount    0    no extra anti-alias blur on top
 *   maxStdDev     √8   standard footprint (≈2.8σ)
 *
 * Named modes live in vendor/fumoca-spark/quality.js. Classic is the default
 * and keeps the kernel above so published scenes match Studio.
 */
import { FUMOCA_SPLAT_VERTEX, FUMOCA_SPLAT_FRAGMENT } from '../../vendor/fumoca-spark/shaders.js';
import {
  QUALITY_MODES,
  DEFAULT_QUALITY_MODE,
  extraUniformsForMode,
  applyQualityMode,
  qualityModeFromSearch,
} from '../../vendor/fumoca-spark/quality.js';

export { QUALITY_MODES, DEFAULT_QUALITY_MODE, applyQualityMode };

export const SPARK_PRESET = Object.freeze({
  maxStdDev: Math.sqrt(8),
  preBlurAmount: 0.3,
  blurAmount: 0,
  focalAdjustment: 1,
  sortRadial: false,
});

const MODE_KEY = 'fumoca.sparkQuality';

function isMobileViewport() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Mobi|Android|iPhone|iPad/i.test(ua)) return true;
  if (typeof window !== 'undefined' && Math.min(window.innerWidth || 0, window.innerHeight || 0) > 0) {
    return Math.min(window.innerWidth, window.innerHeight) <= 700 && (window.devicePixelRatio || 1) >= 2;
  }
  return false;
}

export function currentQualityMode() {
  if (typeof location !== 'undefined') {
    const fromUrl = qualityModeFromSearch(location.search);
    if (fromUrl) return fromUrl;
  }
  try {
    const stored = localStorage.getItem(MODE_KEY);
    if (stored && QUALITY_MODES[stored]) return stored;
  } catch (_) {}
  return DEFAULT_QUALITY_MODE;
}

export function setQualityMode(modeId) {
  const mode = QUALITY_MODES[modeId] ? modeId : DEFAULT_QUALITY_MODE;
  try { localStorage.setItem(MODE_KEY, mode); } catch (_) {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('fumoca:qualityMode', { detail: { mode } }));
  }
  return mode;
}

export function sparkPixelRatio(modeId = currentQualityMode()) {
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  if (modeId === 'mobile' || isMobileViewport()) return Math.min(dpr, 1.5);
  return Math.min(dpr, 2);
}

export function sparkSortPrecision(modeId = currentQualityMode()) {
  if (modeId === 'mobile' || isMobileViewport()) return 16;
  return 32;
}

export function shouldEnableLod({ splatCount = 0, editing = false, modeId = currentQualityMode() } = {}) {
  if (editing) return false;
  try {
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('lod') === '1') return splatCount > 0;
  } catch (_) {}
  if (modeId === 'mobile' || isMobileViewport()) return splatCount >= 250000;
  return splatCount >= 1200000;
}

export function lodSplatBudget(modeId = currentQualityMode()) {
  if (modeId === 'mobile' || isMobileViewport()) return 750000;
  return 2500000;
}

export function sparkOptions(extra = {}) {
  const { qualityMode, editing, splatCount, ...rest } = extra;
  const modeId = qualityMode || currentQualityMode();
  const mode = QUALITY_MODES[modeId] || QUALITY_MODES.classic;
  const lod = shouldEnableLod({ splatCount, editing: !!editing, modeId });
  return {
    ...SPARK_PRESET,
    maxStdDev: mode.maxStdDev,
    preBlurAmount: mode.preBlurAmount,
    blurAmount: mode.blurAmount,
    focalAdjustment: mode.focalAdjustment,
    falloff: mode.falloff,
    minAlpha: mode.minAlpha,
    maxPixelRadius: mode.maxPixelRadius,
    sortPrecision: sparkSortPrecision(modeId),
    minSortIntervalMs: modeId === 'mobile' || isMobileViewport() ? 8 : 0,
    enableLod: lod,
    lodSplatCount: lod ? lodSplatBudget(modeId) : undefined,
    vertexShader: FUMOCA_SPLAT_VERTEX,
    fragmentShader: FUMOCA_SPLAT_FRAGMENT,
    extraUniforms: extraUniformsForMode(modeId),
    ...rest,
  };
}

export function prepareSplatMeshOptions(options = {}, { editing = false } = {}) {
  const next = { ...options };
  if (next.maxSh == null) next.maxSh = 3;
  if (editing) next.enableLod = false;
  return next;
}

export function enableFullSh(mesh) {
  if (!mesh) return;
  try { mesh.maxSh = 3; mesh.setMaxSh?.(3); mesh.packedSplats?.setMaxSh?.(3); } catch (_) {}
}

export async function applyLodAfterLoad(spark, mesh, { editing = false } = {}) {
  const count = mesh?.packedSplats?.numSplats || mesh?.splats?.getNumSplats?.() || 0;
  const on = shouldEnableLod({ splatCount: count, editing });
  if (spark) {
    spark.enableLod = on;
    if (on) spark.lodSplatCount = lodSplatBudget();
  }
  if (mesh) {
    mesh.enableLod = on;
    if (on && typeof mesh.createLodSplats === 'function' && !mesh.packedSplats?.lodSplats) {
      try { await mesh.createLodSplats(); } catch (error) {
        console.warn('[FUMOCA] LoD tree could not be built; drawing every splat', error);
        mesh.enableLod = false;
        if (spark) spark.enableLod = false;
        return false;
      }
    }
  }
  return on;
}
