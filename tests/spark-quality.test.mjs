/**
 * FUMOCA Spark quality modes stay named, classic matches Phase 2, and the
 * import-map entry re-exports upstream Spark.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SPARK_PRESET, sparkOptions, QUALITY_MODES, DEFAULT_QUALITY_MODE, shouldEnableLod } from '../js/modules/spark-preset.js';
import { FUMOCA_SPLAT_VERTEX, FUMOCA_SPLAT_FRAGMENT } from '../vendor/fumoca-spark/shaders.js';

assert.equal(DEFAULT_QUALITY_MODE, 'classic');
assert.deepEqual(Object.keys(QUALITY_MODES), ['classic', 'antialiased', 'crisp', 'mobile']);
assert.equal(SPARK_PRESET.preBlurAmount, 0.3);
assert.equal(QUALITY_MODES.classic.blurAmount, 0);
assert.equal(QUALITY_MODES.antialiased.blurAmount, 0.3);
assert.equal(QUALITY_MODES.antialiased.preBlurAmount, 0);
assert.ok(QUALITY_MODES.crisp.maxStdDev < QUALITY_MODES.classic.maxStdDev);

const opts = sparkOptions({ renderer: 'r', qualityMode: 'classic' });
assert.equal(opts.renderer, 'r');
assert.equal(opts.preBlurAmount, 0.3);
assert.equal(opts.vertexShader, FUMOCA_SPLAT_VERTEX);
assert.equal(opts.fragmentShader, FUMOCA_SPLAT_FRAGMENT);
assert.ok(opts.extraUniforms.fumocaDither);
assert.match(FUMOCA_SPLAT_FRAGMENT, /fumocaDither/);
assert.match(FUMOCA_SPLAT_VERTEX, /fumocaNeedleRatio/);

assert.equal(shouldEnableLod({ splatCount: 1000, editing: true }), false);
assert.equal(shouldEnableLod({ splatCount: 2_000_000, editing: false }), true);

const entry = readFileSync(new URL('../vendor/fumoca-spark/index.js', import.meta.url), 'utf8');
assert.match(entry, /sparkjsdev-spark\/2\.5\.0\/dist\/spark\.module\.js/);
const readme = readFileSync(new URL('../vendor/fumoca-spark/README.md', import.meta.url), 'utf8');
assert.match(readme, /Divergences from upstream Spark 2\.5\.0/);

console.log('spark quality: classic default, named modes, FUMOCA shaders, documented fork');
