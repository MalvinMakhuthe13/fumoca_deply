import assert from 'node:assert/strict';
import {
  DEVICE_PROFILES, resolveScreenSize, resolveDeviceViewport, performanceAdvice,
} from '../js/modules/device-preview-geometry.js';
import { fingersFor, gestureModeFor } from '../js/modules/device-preview-touch.js';
import { DEVICE_PRESETS, resolveDeviceSize } from '../js/modules/device-preview.js';

const byId = Object.fromEntries(DEVICE_PRESETS.map((p) => [p.id, p]));

// All five classes have a profile
for (const id of ['small-phone', 'phone', 'tablet', 'laptop', 'desktop']) {
  assert.ok(byId[id], `preset ${id}`);
  assert.ok(DEVICE_PROFILES[id], `profile ${id}`);
}

// Laptops and desktops are landscape whatever the rotate state (the old bug:
// "portrait" laptop 800 × 1280)
for (const id of ['laptop', 'desktop']) {
  for (const landscape of [false, true]) {
    const s = resolveDeviceSize(byId[id], landscape);
    assert.ok(s.width > s.height, `${id} stays landscape (landscape=${landscape})`);
    assert.equal(resolveDeviceViewport(byId[id], landscape).rotates, false);
  }
}
assert.deepEqual(resolveScreenSize(byId.laptop, false), { width: 1280, height: 800 });
assert.deepEqual(resolveScreenSize(byId.desktop, false), { width: 1440, height: 900 });

// Phones rotate
assert.deepEqual(resolveScreenSize(byId.phone, false), { width: 390, height: 844 });
assert.deepEqual(resolveScreenSize(byId.phone, true), { width: 844, height: 390 });

// The page gets the screen minus status bar / address bar / home indicator
const phoneP = resolveDeviceViewport(byId.phone, false);
assert.deepEqual(phoneP.viewport, { width: 390, height: 844 - 54 - 83 });
assert.equal(phoneP.notch, true);
assert.equal(phoneP.touch, true);
// Landscape: notch to the side, page kept clear of it
const phoneL = resolveDeviceViewport(byId.phone, true);
assert.ok(phoneL.inset.left > 0 && phoneL.inset.right > 0 && phoneL.inset.top === 0);
assert.equal(phoneL.viewport.width, 844 - phoneL.inset.left - phoneL.inset.right);
// Without browser UI the system areas around the notch still apply
const phoneBare = resolveDeviceViewport(byId.phone, false, { browserUi: false });
assert.ok(phoneBare.viewport.height > phoneP.viewport.height && phoneBare.inset.top > 0);
// Laptop: browser window bar above the page, nothing else
const laptop = resolveDeviceViewport(byId.laptop, false);
assert.deepEqual(laptop.viewport, { width: 1280, height: 800 - 76 });
assert.equal(laptop.touch, false);
assert.ok(laptop.outer.height > laptop.screen.height + laptop.bezel * 2, 'laptop deck below the screen');
const laptopBare = resolveDeviceViewport(byId.laptop, false, { browserUi: false });
assert.deepEqual(laptopBare.viewport, { width: 1280, height: 800 });
// Tablet portrait / landscape
const tabP = resolveDeviceViewport(byId.tablet, false), tabL = resolveDeviceViewport(byId.tablet, true);
assert.ok(tabP.viewport.height > tabP.viewport.width && tabL.viewport.width > tabL.viewport.height);
// Small phone has no notch
assert.equal(resolveDeviceViewport(byId['small-phone'], false).notch, false);

// Performance advice
assert.equal(performanceAdvice(500_000, phoneP).level, 'ok');
assert.equal(performanceAdvice(2_000_000, phoneP).level, 'warn');
assert.equal(performanceAdvice(5_000_000, phoneP).level, 'high');
assert.equal(performanceAdvice(5_000_000, resolveDeviceViewport(byId.desktop, true)).level, 'ok');
assert.equal(performanceAdvice(100_000, phoneP, 20).level, 'warn');
assert.ok(performanceAdvice(5_000_000, phoneP).notes[0].includes('5.0M'));

// Touch gestures
assert.equal(gestureModeFor({ shiftKey: true }), 'pinch');
assert.equal(gestureModeFor({ altKey: true }), 'pan');
assert.equal(gestureModeFor({ button: 2 }), 'pan');
assert.equal(gestureModeFor({ button: 0 }), 'one');
const start = { x: 100, y: 100 };
assert.equal(fingersFor('one', start, { x: 120, y: 90 }).length, 1);
const p0 = fingersFor('pinch', start, start), p1 = fingersFor('pinch', start, { x: 160, y: 100 });
const gap = (f) => Math.abs(f[1].x - f[0].x);
assert.ok(gap(p1) > gap(p0), 'dragging right spreads the fingers (zoom in)');
const p2 = fingersFor('pinch', start, { x: 0, y: 100 });
assert.ok(gap(p2) >= 12 && gap(p2) < gap(p0), 'dragging left pinches (zoom out), never crosses');
const pan = fingersFor('pan', start, { x: 140, y: 130 });
assert.equal(pan.length, 2);
assert.equal((pan[0].x + pan[1].x) / 2, 140, 'two fingers move together');

console.log('device-preview geometry/touch tests: all checks passed');
