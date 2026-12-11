// Interactive screens: pages on a device screen that visitors swipe and tap.
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.window = globalThis.window || { location: { href: 'https://fumoca.co.za/edit.html' } };
const { normalizePages, tapTarget, autoRotation } = await import('../js/modules/screen-ui.js');
const { normalizeScreen, normalizeTutorial } = await import('../js/modules/tutorial.js');

test('pages keep safe media only, unique ids, and a valid tap', () => {
  const pages = normalizePages([
    { id: 'a', name: 'Home', media: 'https://cdn.example/home.png' },
    { id: 'b', name: '<b>Cam</b>', media: 'https://cdn.example/cam.mp4', tap: 'a' },
    { id: 'c', media: 'javascript:alert(1)' },
    { id: 'a', media: 'https://cdn.example/dup.png' },
    { id: 'd', media: '', tap: 'next' },
    { id: 'e', media: 'https://cdn.example/e.png', tap: 'bad tap!' },
  ]);
  assert.deepEqual(pages.map(p => p.id), ['a', 'b', 'e']);
  assert.equal(pages[1].name, 'bCam/b');
  assert.equal(pages[1].tap, 'a');
  assert.equal(pages[2].tap, 'next');
});

test('a tap goes to the next page, a named page, or nowhere', () => {
  const pages = normalizePages([{ id: 'a', media: 'https://x/a.png' }, { id: 'b', media: 'https://x/b.png', tap: 'none' }, { id: 'c', media: 'https://x/c.png', tap: 'a' }]);
  assert.equal(tapTarget(pages, 0), 1);
  assert.equal(tapTarget(pages, 1), -1);
  assert.equal(tapTarget(pages, 2), 0);
  assert.equal(tapTarget([pages[0]], 0), -1, 'one page: nowhere to go');
});

test('upright pictures are turned to sit upright on the device', () => {
  assert.equal(autoRotation(1024, 512, 540, 1080), 90, 'portrait shot on a screen fitted long-side-first');
  assert.equal(autoRotation(512, 1024, 540, 1080), 0);
  assert.equal(autoRotation(1024, 512, 1920, 1080), 0);
});

test('screens keep their pages through the guide data', () => {
  const s = normalizeScreen({ id: 'sc', center: [0, 0, 0], u: [0, 0.4, 0], v: [0.2, 0, 0], pages: [{ id: 'a', media: 'https://x/a.png' }], loop: true, rotate: 270 });
  assert.equal(s.pages.length, 1); assert.equal(s.interactive, true); assert.equal(s.loop, true); assert.equal(s.rotate, 270);
  const t = normalizeTutorial({ screens: [s] });
  assert.equal(t.screens[0].pages[0].id, 'a', 'a guide with only an interactive screen is kept');
  assert.equal(normalizeScreen({ id: 'p', center: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] }).pages, undefined, 'plain screens unchanged');
});
