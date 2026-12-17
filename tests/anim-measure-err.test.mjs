import assert from 'node:assert/strict';
import { normalizeMeasure, lengthError, formatLengthErr } from '../js/modules/measure-3d.js';
const m = normalizeMeasure({ unit: 'm', scale: 2, rel: 0.01, items: [{ a: [0, 0, 0], b: [1, 0, 0], err: 0.005 }] });
assert.equal(m.items[0].err, 0.005); assert.equal(m.rel, 0.01);
// 1 source unit × 2 = 2 m; ends ±0.005×2 = 1 cm, scale 1 % of 2 m = 2 cm → ± 3 cm
assert.ok(Math.abs(lengthError(1, 0.005, m) - 0.03) < 1e-9);
assert.equal(formatLengthErr(1, 0.005, m), '2.00 m ± 3 cm');
assert.equal(formatLengthErr(1, 0, { unit: 'm', scale: 1 }), '1.00 m');
assert.equal(normalizeMeasure({ rel: 3 }).rel, undefined, 'nonsense scale errors are dropped');
console.log('anim-measure-err ok');
