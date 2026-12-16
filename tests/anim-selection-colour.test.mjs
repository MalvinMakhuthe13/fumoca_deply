// Colour the selection: the colour maths.
import test from 'node:test';
import assert from 'node:assert/strict';
import { adjustColour } from '../js/modules/selection-colour.js';
const near = (a, b, e = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < e);
test('no change leaves the colour alone', () => { assert.ok(near(adjustColour([0.2, 0.5, 0.8], {}), [0.2, 0.5, 0.8])); });
test('saturation -100% is grey, brightness lifts, warm adds red', () => {
  const g = adjustColour([0.2, 0.5, 0.8], { saturation: -1 }); assert.ok(Math.abs(g[0] - g[2]) < 1e-6);
  const b = adjustColour([0.2, 0.4, 0.3], { brightness: 0.5 }); assert.ok(b[1] > 0.55);
  const w = adjustColour([0.5, 0.5, 0.5], { temperature: 1 }); assert.ok(w[0] > 0.6 && w[2] < 0.4);
});
test('a full tint takes the tint colour but keeps light and dark', () => {
  const lite = adjustColour([0.8, 0.8, 0.8], { tint: '#ff0000', tintAmount: 1 }), dark = adjustColour([0.2, 0.2, 0.2], { tint: '#ff0000', tintAmount: 1 });
  assert.ok(lite[0] > lite[1] && dark[0] > dark[1] && lite[0] > dark[0]);
});
test('black and white points stretch the range', () => {
  const c = adjustColour([0.1, 0.5, 0.9], { black: 0.1, white: 0.1 }); assert.ok(Math.abs(c[0]) < 1e-6 && Math.abs(c[2] - 1) < 1e-6);
});
