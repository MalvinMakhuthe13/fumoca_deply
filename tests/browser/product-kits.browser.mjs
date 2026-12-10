// Product kits in the Parts tab, in Chromium: perfume (cap → spray + mist) and snack bag (tear → take one).
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const stubThree = `
export class Vector3 { constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;} set(x,y,z){this.x=x;this.y=y;this.z=z;return this;} }
export class Quaternion { set(x,y,z,w){this.x=x;this.y=y;this.z=z;this.w=w;return this;} }
export class Color { setRGB(r,g,b){this.r=r;this.g=g;this.b=b;return this;} }
`;
const fixture = `<!doctype html><meta charset=utf-8>
<script type="importmap">{"imports":{"three":"/vendor/three/0.180.0/build/three.module.js"}}</script>
<div id="root"></div>
<script type="module">
// a perfume: bottle, nozzle on top, cap over it; and a snack bag beside it
const rows = [], P = [], idx = {};
const add = (name, n, f) => { idx[name] = [rows.length, rows.length + n]; for (let i = 0; i < n; i++) { const c = f(i); rows.push({ c, s: [0.01,0.01,0.01], q: [0,0,0,1], a: 0.9, col: [0.5,0.5,0.5] }); P.push(...c); } };
add('bottle', 800, i => [((i * 7) % 40) / 40 * 0.4 - 0.2, (i % 23) / 23 * 0.8, ((i * 13) % 40) / 40 * 0.4 - 0.2]);
add('nozzle', 120, i => [((i * 7) % 11) / 11 * 0.06 - 0.03, 0.82 + (i % 7) / 7 * 0.04, ((i * 3) % 11) / 11 * 0.06 - 0.03]);
add('cap', 200, i => [((i * 7) % 14) / 14 * 0.12 - 0.06, 0.9 + (i % 9) / 9 * 0.12, ((i * 3) % 14) / 14 * 0.12 - 0.06]);
add('bag', 900, i => [1.5 + ((i * 7) % 30) / 30 * 0.6, (i % 29) / 29 * 0.8, ((i * 11) % 30) / 30 * 0.1]);
add('bagTop', 200, i => [1.5 + ((i * 7) % 30) / 30 * 0.6, 0.82 + (i % 7) / 7 * 0.08, ((i * 11) % 30) / 30 * 0.1]);
add('chip', 80, i => [1.75 + ((i * 7) % 9) / 9 * 0.08, 0.7 + (i % 5) / 5 * 0.06, 0.03 + ((i * 3) % 9) / 9 * 0.03]);
const n = rows.length;
window.S = { positions: Float32Array.from(P), alive: new Uint8Array(n).fill(1), selected: new Uint8Array(n) };
window.idx = idx; window.rows = rows;
window.select = (name) => { window.S.selected.fill(0); const [a, b] = idx[name]; for (let i = a; i < b; i++) window.S.selected[i] = 1; };
const THREE = await import('three');
const mesh = Object.assign(new THREE.Object3D(), { initialized: Promise.resolve(), packedSplats: { numSplats: n, needsUpdate: false,
  forEachSplat(cb) { rows.forEach((r, i) => cb(i, { x: r.c[0], y: r.c[1], z: r.c[2] }, { x: r.s[0], y: r.s[1], z: r.s[2] }, { x: r.q[0], y: r.q[1], z: r.q[2], w: r.q[3] }, r.a, { r: r.col[0], g: r.col[1], b: r.col[2] })); },
  setSplat(i, c, s, q, a, col) { rows[i] = { c: [c.x, c.y, c.z], s: [s.x, s.y, s.z], q: [q.x, q.y, q.z, q.w], a, col: [col.r, col.g, col.b] }; } } });
mesh.updateMatrixWorld(true);
window.FumocaSparkGaussian = { isEnabled: () => true, getMesh: () => mesh };
window.camera = { position: { x: 0.5, y: 0.5, z: 3 } };
// hotspots made by the kit land here (the real Hotspots panel saves them with the asset)
window.__hs = [];
window.FumocaHotspotPro = { addHotspots(l) { for (const h of l) { const i = window.__hs.findIndex(x => x.id === h.id); if (i >= 0) window.__hs[i] = h; else window.__hs.push(h); } return window.__hs.length; },
  removeHotspots(ids) { window.__hs = window.__hs.filter(h => !ids.includes(h.id)); } };
window.__moves = [];
window.addEventListener('fumoca:partMove', e => window.__moves.push(e.detail.part.name + ':' + e.detail.to));
const { mountPartsPanel } = await import('/js/modules/parts-panel.js');
window.panel = mountPartsPanel(document.getElementById('root'));
window.actions = await import('/js/modules/hotspot-actions.js');
window.ready = true;
</script>`;

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(fixture); return; }
  if (url === '/stub-three.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(stubThree); return; }
  if (/^\/(js\/modules\/[\w.-]+|vendor\/three\/0\.180\.0\/build\/three\.(module|core)(\.min)?)\.js$/.test(url)) {
    try { const body = await readFile(new URL('.' + url, root)); res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(body); return; } catch {}
  }
  res.writeHead(404); res.end();
});
const probe = createServer();
await new Promise(r => probe.listen(0, '127.0.0.1', r));
const port = probe.address().port;
await new Promise(r => probe.close(r));
server.listen(port, '127.0.0.1');
await new Promise(r => server.once('listening', r));

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.ready);
  const capY = () => page.evaluate(() => window.rows[window.idx.cap[0]].c[1]);
  const cap0 = await capY();

  // perfume kit: two steps, each a part + a hotspot
  await page.selectOption('#ptKit', 'perfume');
  await page.click('#ptKitStart');
  assert.match(await page.textContent('#ptKitAsk'), /Step 1 of 2: Select the cap/);
  await page.click('#ptKitMake');
  assert.match(await page.textContent('#ptStatus'), /Nothing is selected/, 'asks for a selection first');
  await page.evaluate(() => window.select('cap'));
  await page.click('#ptKitMake');
  assert.match(await page.textContent('#ptKitAsk'), /Step 2 of 2: Select the spray nozzle/);
  await page.evaluate(() => window.select('nozzle'));
  await page.click('#ptKitMake');
  assert.match(await page.textContent('#ptKitAsk'), /All done/);
  const parts = await page.evaluate(() => window.panel.getParts());
  const cap = parts.find(p => p.name === 'Perfume cap'), noz = parts.find(p => p.name === 'Spray nozzle');
  assert.ok(cap && noz, 'both parts made: ' + parts.map(p => p.name));
  assert.equal(cap.group, 'Perfume'); assert.equal(cap.order, 1); assert.equal(noz.order, 2);
  assert.equal(noz.effect?.type, 'mist', 'nozzle sprays mist'); assert.equal(noz.springBack, true);
  const hs = await page.evaluate(() => window.__hs);
  assert.deepEqual(hs.map(h => h.title), ['Take the cap off', 'Spray']);
  assert.ok(hs[1].wy >= 0.85, 'Spray pin sits on the nozzle');

  // a visitor taps "Spray" on the capped bottle: the cap comes off first, then it sprays
  await page.evaluate(() => { window.__moves.length = 0; });
  await page.evaluate((h) => window.actions.runAction(h.actions[0].action), hs[1]);
  assert.deepEqual(await page.evaluate(() => window.__moves), ['Perfume cap:open', 'Spray nozzle:open', 'Spray nozzle:closed']);
  assert.ok((await capY()) > cap0 + 0.05, 'cap lifted off');
  // the cap hotspot puts it back on
  await page.evaluate((h) => window.actions.runAction(h.actions[0].action), hs[0]);
  assert.ok(Math.abs((await capY()) - cap0) < 1e-6, 'cap back on');
  await page.locator('#ptKitSec').screenshot({ path: process.env.SHOT || '/tmp/kit.png' });

  // snack bag: tear it open, take a chip
  await page.selectOption('#ptKit', 'snack');
  await page.click('#ptKitStart');
  await page.evaluate(() => window.select('bagTop'));
  await page.click('#ptKitMake');
  await page.evaluate(() => window.select('chip'));
  await page.click('#ptKitMake');
  const snack = (await page.evaluate(() => window.panel.getParts())).filter(p => p.group === 'Snack');
  assert.deepEqual(snack.map(p => p.motion.type), ['hinge', 'pick']);
  const chipH = (await page.evaluate(() => window.__hs)).find(h => h.title === 'Take one');
  await page.evaluate(() => { window.__moves.length = 0; });
  await page.evaluate((h) => window.actions.runAction(h.actions[0].action), chipH);
  assert.deepEqual(await page.evaluate(() => window.__moves), ['Bag top:open', 'Chip:open'], 'bag torn first, then the chip comes out');

  // deleting a part removes its hotspot
  await page.evaluate((id) => document.querySelector(`[data-edit="${id}"]`).click(), snack[1].id);
  await page.click('#ptDelete');
  assert.ok(!(await page.evaluate(() => window.__hs)).some(h => h.title === 'Take one'), 'hotspot removed with its part');

  // exploded view: the parts fly apart and come back; a "See inside" hotspot does it on the page
  const capAt = () => page.evaluate(() => window.rows[window.idx.cap[0]].c);
  const moved = async (from) => { const c = await capAt(); return Math.hypot(c[0] - from[0], c[1] - from[1], c[2] - from[2]); };
  const capRest = await capAt();
  await page.click('#ptExPlay'); await page.waitForTimeout(1800);
  assert.ok((await moved(capRest)) > 0.1, 'cap flew out when exploded');
  assert.ok((await page.evaluate(() => window.panel.getParts())).every(p => p.motion.type === 'pick' || p.explode?.dist > 0), 'spread saved on the parts');
  await page.click('#ptExPlay'); await page.waitForTimeout(1800);
  assert.ok((await moved(capRest)) < 1e-6, 'assembled');
  await page.click('#ptExHot');
  const exH = (await page.evaluate(() => window.__hs)).find(h => h.id === 'hs_explode');
  assert.deepEqual(exH.actions[0].action, { type: 'explode', to: 'toggle' });
  await page.evaluate((h) => window.actions.runAction(h.actions[0].action), exH);
  assert.ok((await moved(capRest)) > 0.1, 'hotspot explodes');
  await page.evaluate((h) => window.actions.runAction(h.actions[0].action), exH);
  assert.ok((await moved(capRest)) < 1e-6, 'and assembles');
  assert.equal((await page.evaluate(() => window.actions.validateActions([{ label: 'x', action: { type: 'explode' } }]))).valid, true);

  assert.deepEqual(errors, []);
  console.log('product-kits browser: all checks passed');
} finally {
  await browser?.close();
  server.close();
}
