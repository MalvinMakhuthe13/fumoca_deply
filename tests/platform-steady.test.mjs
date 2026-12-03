import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { seatFromSplats, seatFromPoints, normalizePlatformConfig } from '../js/modules/platform-build.js';

// A flat-bottomed object: 2000 splats from y=0 up to y=1, each reaching 0.02 below its centre.
const xs = [], ys = [], zs = [], ext = [];
let seed = 3; const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let i = 0; i < 2000; i++) { xs.push(r() - 0.5); zs.push(r() - 0.5); ys.push(r()); ext.push(0.02); }
const centresOnly = seatFromPoints(xs, ys, zs);
const seated = seatFromSplats(xs, ys, zs, ext);
assert.ok(seated.minY < centresOnly.minY - 0.015, 'the top sits under the splats\' reach, not through them');
const lowest = Math.min(...ys.map((y, i) => y - ext[i]));
assert.ok(seated.minY <= lowest + 0.01, 'no splat body is cut by the platform top (that edge shimmered = blinking)');

// One far floater below must not drop the platform
ys.push(-5); xs.push(0); zs.push(0); ext.push(0.02);
const withFloater = seatFromSplats(xs, ys, zs, ext);
assert.ok(withFloater.minY > -0.1, 'stray floater ignored');

// Without sizes it still leaves a hair of a gap
assert.ok(seatFromSplats(xs.slice(0, 100), ys.slice(0, 100), zs.slice(0, 100)).minY < seatFromPoints(xs.slice(0, 100), ys.slice(0, 100), zs.slice(0, 100)).minY);

// Saved config is untrusted
assert.equal(normalizePlatformConfig({ enabled: true, logoSrc: 'javascript:alert(1)' }).logoSrc, null);
assert.equal(normalizePlatformConfig({ enabled: true, logoSrc: 'data:image/svg+xml;base64,PHN2Zz4=' }).logoSrc, null);
assert.equal(normalizePlatformConfig({ enabled: true, logoSrc: 'https://x.y/a.png" onerror="x' }).logoSrc, null);
assert.equal(normalizePlatformConfig({ enabled: true, logoSrc: 'data:image/png;base64,' + 'A'.repeat(800000) }).logoSrc, null, 'oversized logo refused');
assert.equal(normalizePlatformConfig({ enabled: true, logoSrc: 'https://cdn.fumoca.co.za/logo.png' }).logoSrc, 'https://cdn.fumoca.co.za/logo.png');
assert.equal(normalizePlatformConfig({ turntable: 9999 }).turntable, 120);
assert.equal(normalizePlatformConfig({ enabled: 'yes' }).enabled, false);

// The body and the cap share a plane: the body must be pushed back in depth
const build = await readFile(new URL('../js/modules/platform-build.js', import.meta.url), 'utf8');
assert.match(build, /color: 0x101010[^}]*polygonOffset: true/, 'body material has polygonOffset');
const viewer = await readFile(new URL('../js/modules/platform-viewer.js', import.meta.url), 'utf8');
assert.match(viewer, /multiplyMatrices\(group\.matrix, mesh\.matrix\)/, 'viewer seats in the parent space (flipped scans got the base on top)');
assert.doesNotMatch(viewer, /\.applyMatrix4\(group\.matrix\);/);


assert.match(viewer, /export function upsideDown\(camera\)/, 'Y-down scans: the base goes where the camera says down is');
assert.match(viewer, /if \(flip\) \{ holder\.rotation\.x = Math\.PI; holder\.position\.set\(-pivot\.x, pivot\.y, pivot\.z\); \}/);
console.log('platform steady tests: all checks passed');
const tab = await readFile(new URL('../js/modules/platform-tab.js', import.meta.url), 'utf8');
assert.match(tab, /if \(!\(window\.S\?\.positions && window\.S\?\.alive\) && splats\?\.forEachSplat/, 'Studio seats on the editor positions, not Spark\'s next-frame copy');
assert.match(build, /for \(const child of group\.children\) child\.renderOrder = -10;/, 'base always drawn before the splats (order flips made it flash over the scan)');
