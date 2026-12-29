/**
 * FUMOCA Spark — wrapping layer over vendored Spark 2.5.0.
 * Import maps point `@sparkjsdev/spark` here so every page loads one entry.
 */
export * from '../sparkjsdev-spark/2.5.0/dist/spark.module.js';
export { FUMOCA_SPLAT_VERTEX, FUMOCA_SPLAT_FRAGMENT } from './shaders.js';
export {
  QUALITY_MODES,
  DEFAULT_QUALITY_MODE,
  extraUniformsForMode,
  applyQualityMode,
  qualityModeFromSearch,
} from './quality.js';
