/**
 * Named FUMOCA quality modes applied on top of Spark 2.5.0.
 * Classic keeps the Phase 2 kernel so default images stay stable.
 */

export const DEFAULT_QUALITY_MODE = 'classic';

export const QUALITY_MODES = Object.freeze({
  classic: Object.freeze({
    id: 'classic',
    label: 'Classic',
    maxStdDev: Math.sqrt(8),
    preBlurAmount: 0.3,
    blurAmount: 0,
    focalAdjustment: 1,
    falloff: 1,
    minAlpha: 0.5 * (1 / 255),
    maxPixelRadius: 512,
    dither: 1.25 / 255,
    needleRatio: 0,
    floaterPx: 0,
    floaterAlpha: 0.08,
  }),
  antialiased: Object.freeze({
    id: 'antialiased',
    label: 'Antialiased',
    maxStdDev: Math.sqrt(8),
    preBlurAmount: 0,
    blurAmount: 0.3,
    focalAdjustment: 1,
    falloff: 1,
    minAlpha: 0.5 * (1 / 255),
    maxPixelRadius: 512,
    dither: 1.5 / 255,
    needleRatio: 28,
    floaterPx: 220,
    floaterAlpha: 0.06,
  }),
  crisp: Object.freeze({
    id: 'crisp',
    label: 'Crisp product',
    maxStdDev: Math.sqrt(5),
    preBlurAmount: 0.15,
    blurAmount: 0,
    focalAdjustment: 1.15,
    falloff: 1,
    minAlpha: 1.5 / 255,
    maxPixelRadius: 280,
    dither: 1.0 / 255,
    needleRatio: 16,
    floaterPx: 140,
    floaterAlpha: 0.1,
  }),
  mobile: Object.freeze({
    id: 'mobile',
    label: 'Mobile',
    maxStdDev: Math.sqrt(8),
    preBlurAmount: 0.3,
    blurAmount: 0,
    focalAdjustment: 1,
    falloff: 1,
    minAlpha: 1 / 255,
    maxPixelRadius: 220,
    dither: 1.25 / 255,
    needleRatio: 22,
    floaterPx: 160,
    floaterAlpha: 0.08,
  }),
});

export function extraUniformsForMode(modeId = DEFAULT_QUALITY_MODE) {
  const mode = QUALITY_MODES[modeId] || QUALITY_MODES.classic;
  return {
    fumocaDither: { value: mode.dither },
    fumocaNeedleRatio: { value: mode.needleRatio },
    fumocaFloaterPx: { value: mode.floaterPx },
    fumocaFloaterAlpha: { value: mode.floaterAlpha },
  };
}

export function applyQualityMode(spark, modeId = DEFAULT_QUALITY_MODE) {
  if (!spark) return QUALITY_MODES.classic;
  const mode = QUALITY_MODES[modeId] || QUALITY_MODES.classic;
  spark.maxStdDev = mode.maxStdDev;
  spark.preBlurAmount = mode.preBlurAmount;
  spark.blurAmount = mode.blurAmount;
  spark.focalAdjustment = mode.focalAdjustment;
  spark.falloff = mode.falloff;
  spark.minAlpha = mode.minAlpha;
  spark.maxPixelRadius = mode.maxPixelRadius;
  const uniforms = spark.material?.uniforms;
  if (uniforms) {
    if (uniforms.fumocaDither) uniforms.fumocaDither.value = mode.dither;
    if (uniforms.fumocaNeedleRatio) uniforms.fumocaNeedleRatio.value = mode.needleRatio;
    if (uniforms.fumocaFloaterPx) uniforms.fumocaFloaterPx.value = mode.floaterPx;
    if (uniforms.fumocaFloaterAlpha) uniforms.fumocaFloaterAlpha.value = mode.floaterAlpha;
  }
  spark.userData = spark.userData || {};
  spark.userData.fumocaQualityMode = mode.id;
  spark.setDirty?.();
  return mode;
}

export function qualityModeFromSearch(search = '') {
  try {
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    const raw = (params.get('quality') || '').toLowerCase();
    if (QUALITY_MODES[raw]) return raw;
  } catch (_) {}
  return null;
}
