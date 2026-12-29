/**
 * The Spark look lives in js/modules/spark-preset.js. Call sites must import
 * that module instead of pasting the same fallback object.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SPARK_PRESET, sparkOptions } from '../js/modules/spark-preset.js';

assert.equal(SPARK_PRESET.preBlurAmount, 0.3);
assert.equal(SPARK_PRESET.blurAmount, 0);
assert.equal(SPARK_PRESET.focalAdjustment, 1);
assert.equal(SPARK_PRESET.sortRadial, false);
assert.ok(Math.abs(SPARK_PRESET.maxStdDev - Math.sqrt(8)) < 1e-12);
assert.equal(sparkOptions({ renderer: 'r' }).renderer, 'r');
assert.equal(sparkOptions({ maxStdDev: 1 }).maxStdDev, 1);

const root = new URL('..', import.meta.url).pathname;
const files = [
  ...readdirSync(join(root, 'js/modules')).filter((f) => f.endsWith('.js')).map((f) => join('js/modules', f)),
  ...readdirSync(root).filter((f) => f.endsWith('.html')),
];
const pasted = [];
for (const file of files) {
  if (file.endsWith('spark-preset.js')) continue;
  const text = readFileSync(join(root, file), 'utf8');
  if (/maxStdDev:\s*Math\.sqrt\(8\)/.test(text) && /preBlurAmount:\s*0\.3/.test(text)) pasted.push(file);
}
assert.deepEqual(pasted, [], 'inline Spark preset copies remain in:\n' + pasted.join('\n'));

const consumers = [
  'js/modules/spark-gaussian-view.js',
  'js/modules/spark-viewer-bridge.js',
  'js/modules/viewer.js',
  'js/modules/splat-edit-engine.js',
  'js/modules/device-preview-local.js',
  'js/modules/photo-to-3d-page.js',
];
for (const file of consumers) {
  const text = readFileSync(join(root, file), 'utf8');
  assert.match(text, /spark-preset\.js/, `${file} must import spark-preset.js`);
}
console.log('spark preset: one source of truth, imported by every Spark renderer');
