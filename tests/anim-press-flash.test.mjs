/**
 * Press-button hotspot flash: settings clean-up, keyframes, strobe guard,
 * and the hotspot action wiring.
 * Run: node tests/anim-press-flash.test.mjs
 */
import { readFileSync } from 'fs';

const {
  normalizeFlash, flashPlan, canFlash, hexToRgba, playFlash,
  FLASH_DEFAULTS, FLASH_COOLDOWN_MS,
} = await import('../js/modules/press-flash.js');

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (!cond) { console.error('FAIL:', msg); failed++; }
  else { console.log('PASS:', msg); passed++; }
}

// Settings stored on hotspots are author data, so they are cleaned up.
const d = normalizeFlash();
assert(d.color === FLASH_DEFAULTS.color && d.strength === FLASH_DEFAULTS.strength, 'Defaults when nothing is set');
assert(normalizeFlash({ color: 'red' }).color === '#ffffff', 'Non-hex colour falls back to white');
assert(normalizeFlash({ color: 'url(javascript:alert(1))' }).color === '#ffffff', 'Injected CSS in colour is refused');
assert(normalizeFlash({ color: '#FFCC00' }).color === '#ffcc00', 'Hex colour kept, lower-cased');
assert(normalizeFlash({ strength: 9 }).strength === 1, 'Strength capped at 1');
assert(normalizeFlash({ strength: -1 }).strength === 0.05, 'Strength floored');
assert(normalizeFlash({ durationMs: 5 }).durationMs === 120, 'Duration floored at 120 ms');
assert(normalizeFlash({ durationMs: 1e9 }).durationMs === 2000, 'Duration capped at 2 s');
assert(normalizeFlash(null).color === '#ffffff', 'Null settings are safe');

assert(hexToRgba('#ff8000', 0.5) === 'rgba(255,128,0,0.5)', 'Hex to rgba');
assert(hexToRgba('nope', 2) === 'rgba(255,255,255,1)', 'Bad hex and alpha are clamped');

// Keyframes: a quick spike, then a fade to nothing.
const plan = flashPlan({ strength: 1 });
const peakAt = plan.glow.reduce((best, k) => (k.opacity > best.opacity ? k : best));
assert(peakAt.offset <= 0.1, 'Flash peaks early like a real flash');
assert(plan.glow[0].opacity === 0 && plan.glow.at(-1).opacity === 0, 'Glow starts and ends invisible');
assert(plan.wash && plan.wash.at(-1).opacity === 0, 'Full-view wash fades out');
assert(plan.brightness > 1.5, 'Scan brightens noticeably');
assert(plan.glow.every((k, i, a) => i === 0 || k.offset > a[i - 1].offset), 'Keyframe offsets increase');

// Reduced motion: much softer, no full-view wash.
const soft = flashPlan({ strength: 1 }, { reducedMotion: true });
assert(soft.wash === null, 'Reduced motion has no full-view wash');
assert(Math.max(...soft.glow.map(k => k.opacity)) <= 0.36, 'Reduced motion glow is soft');
assert(soft.brightness < plan.brightness, 'Reduced motion brightens less');

// Strobe guard.
assert(canFlash(1000, -Infinity), 'First flash allowed');
assert(!canFlash(1100, 1000), 'Second flash within the cooldown is refused');
assert(canFlash(1000 + FLASH_COOLDOWN_MS, 1000), 'Flash allowed again after the cooldown');

// Without a DOM it does nothing and does not throw.
assert((await playFlash({})) === false, 'No DOM: flash is skipped quietly');

// Wiring: the action exists, validates, and press hotspots use it.
const actions = readFileSync(new URL('../js/modules/hotspot-actions.js', import.meta.url), 'utf8');
assert(/case 'flash':/.test(actions), 'hotspot-actions runs a flash action');
assert(/'paint', 'flash'\]/.test(actions), 'flash is a known action type');
const pro = readFileSync(new URL('../js/modules/hotspot-pro.js', import.meta.url), 'utf8');
assert(/press:\s*\{ fly: false, card: false/.test(pro), 'Press reaction neither flies nor opens a card');
assert(/if \(h\.pressFlash\) playFlash\(/.test(pro), 'Activating a hotspot with flash fires it');
assert(/\(h\.autoRunActions \|\| rx\.press\)/.test(pro), 'Press runs the part motion straight away');
assert(!/hotspotLayer\.innerHTML = ''/.test(pro), 'Markers are no longer rebuilt every frame');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
