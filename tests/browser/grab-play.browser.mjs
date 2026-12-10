// Games in Chromium: pick an object up with the mouse, carry it (it stops at walls), drop it in its goal.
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
<style>body{margin:0;display:flex}#viewport{width:700px;height:500px;position:relative;background:#222}#root{width:380px;height:500px;overflow:auto}</style>
<div id="viewport"></div><div id="root"></div>
<script type="module">
const THREE = await import('three');
// a room (y up): floor, table, bottle on the table, an open bin, a wall
const rows = [], P = [], idx = {};
const grp = (name, f) => { const a = rows.length; f(); idx[name] = [a, rows.length]; };
const add = (x, y, z) => { rows.push({ c: [x, y, z], s: [0.01,0.01,0.01], q: [0,0,0,1], a: 0.9, col: [0.5,0.5,0.5] }); P.push(x, y, z); };
const s = 0.03;
grp('floor', () => { for (let x = -2; x <= 2.5; x += s * 2) for (let z = -1; z <= 1; z += s * 2) add(x, 0, z); });
grp('table', () => { for (let x = -0.5; x <= 0.5; x += s) for (let z = -0.4; z <= 0.4; z += s) add(x, 0.8, z); for (const [lx, lz] of [[-0.45,-0.35],[0.45,-0.35],[-0.45,0.35],[0.45,0.35]]) for (let y = 0; y < 0.8; y += s) add(lx, y, lz); });
grp('bin', () => { for (let y = 0; y <= 0.4; y += s) for (let t = 0; t <= 1; t += 0.05) { add(1.2 + t * 0.4, y, -0.2); add(1.2 + t * 0.4, y, 0.2); add(1.2, y, -0.2 + t * 0.4); add(1.6, y, -0.2 + t * 0.4); } });
grp('wall', () => { for (let y = 0; y <= 1.6; y += s) for (let z = -1; z <= 1; z += s * 2) add(2, y, z); });
grp('bottle', () => { for (let y = 0.81; y <= 1.1; y += 0.012) for (let a = 0; a < 6.283; a += 0.25) { add(Math.cos(a) * 0.06, y, Math.sin(a) * 0.06); add(Math.cos(a) * 0.03, y, Math.sin(a) * 0.03); } });
const n = rows.length;
window.S = { positions: Float32Array.from(P), alive: new Uint8Array(n).fill(1), selected: new Uint8Array(n) };
window.idx = idx; window.rows = rows;
window.select = (name) => { window.S.selected.fill(0); const [a, b] = idx[name]; for (let i = a; i < b; i++) window.S.selected[i] = 1; };
const mesh = Object.assign(new THREE.Object3D(), { initialized: Promise.resolve(), packedSplats: { numSplats: n, needsUpdate: false,
  forEachSplat(cb) { rows.forEach((r, i) => cb(i, { x: r.c[0], y: r.c[1], z: r.c[2] }, { x: r.s[0], y: r.s[1], z: r.s[2] }, { x: r.q[0], y: r.q[1], z: r.q[2], w: r.q[3] }, r.a, { r: r.col[0], g: r.col[1], b: r.col[2] })); },
  setSplat(i, c, s, q, a, col) { rows[i] = { c: [c.x, c.y, c.z], s: [s.x, s.y, s.z], q: [q.x, q.y, q.z, q.w], a, col: [col.r, col.g, col.b] }; } } });
mesh.updateMatrixWorld(true);
window.FumocaSparkGaussian = { isEnabled: () => true, getMesh: () => mesh };
const cam = new THREE.PerspectiveCamera(50, 700 / 500, 0.01, 100); cam.position.set(0.6, 1.6, 4.2); cam.lookAt(0.6, 0.6, 0); cam.updateMatrixWorld(true);
window.camera = cam; window.controls = { enabled: true };
window.__ev = []; for (const t of ['fumoca:grab', 'fumoca:goal']) window.addEventListener(t, e => window.__ev.push(t.split(':')[1] + ':' + (e.detail.action || e.detail.message)));
window.__orbit = 0; document.getElementById('viewport').addEventListener('pointerdown', () => window.__orbit++);   // the orbit controls' own handler
window.screenOf = (p) => { const v = new THREE.Vector3(...p).project(cam); const r = document.getElementById('viewport').getBoundingClientRect(); return [r.left + (v.x * 0.5 + 0.5) * r.width, r.top + (-v.y * 0.5 + 0.5) * r.height]; };
const { mountPartsPanel } = await import('/js/modules/parts-panel.js');
window.panel = mountPartsPanel(document.getElementById('root'));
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
  const bottleMid = () => page.evaluate(() => { const [a, b] = window.idx.bottle; const c = [0, 0, 0]; for (let i = a; i < b; i++) for (let k = 0; k < 3; k++) c[k] += window.rows[i].c[k]; return c.map(v => v / (b - a)); });

  // the bottle can be picked up; the bin is its goal
  await page.evaluate(() => window.select('bottle'));
  await page.selectOption('#ptKind', 'grabbable'); await page.click('#ptMake');
  assert.equal((await page.evaluate(() => window.panel.getParts()))[0].motion.type, 'grab');
  await page.fill('#ptGoalMsg', 'In the bin!');
  await page.evaluate(() => window.select('bin'));
  await page.click('#ptGoalSet');
  const part = (await page.evaluate(() => window.panel.getParts()))[0];
  assert.ok(part.goal && part.goal.message === 'In the bin!', 'goal saved with the part');
  assert.equal(await page.isVisible('#ptGrabPlay'), true);
  await page.click('#ptGrabPlay');
  await page.waitForFunction(() => /Playing/.test(document.getElementById('ptStatus').textContent));

  // grab the bottle on screen, carry it over the bin, let go
  const start = await bottleMid();
  const [sx, sy] = await page.evaluate((p) => window.screenOf(p), start);
  await page.mouse.move(sx, sy); await page.mouse.down();
  await page.waitForTimeout(100);
  assert.ok((await bottleMid())[1] > start[1] + 0.02, 'lifts when picked up');
  assert.equal(await page.evaluate(() => window.__orbit), 0, 'the camera did not orbit while grabbing');
  const [tx, ty] = await page.evaluate(() => window.screenOf([1.4, 1.2, 0]));
  for (let k = 1; k <= 25; k++) { await page.mouse.move(sx + (tx - sx) * k / 25, sy + (ty - sy) * k / 25); await page.waitForTimeout(16); }
  await page.waitForTimeout(250);   // hold still a moment: a drop, not a throw
  const held = await bottleMid();
  assert.ok(held[0] > 1.1, 'carried over the bin: x ' + held[0].toFixed(2));
  await page.mouse.up();
  await page.waitForFunction(() => window.__ev.some(e => e.startsWith('goal:')), null, { timeout: 8000 });
  const end = await bottleMid();
  assert.ok(end[0] > 1.2 && end[0] < 1.6 && end[1] < 0.35, `fell into the bin: ${end.map(v => v.toFixed(2))}`);
  assert.deepEqual(await page.evaluate(() => window.__ev), ['grab:pick', 'grab:drop', 'goal:In the bin!']);
  assert.match(await page.evaluate(() => document.body.innerText), /✓ In the bin!/, 'the visitor sees it');
  await page.screenshot({ path: process.env.SHOT || '/tmp/grab.png' });

  // carry it into the wall: it stops there
  const [bx, by] = await page.evaluate((p) => window.screenOf(p), await bottleMid());
  await page.mouse.move(bx, by); await page.mouse.down();
  const [wx, wy] = await page.evaluate(() => window.screenOf([3.2, 1.2, 0]));
  for (let k = 1; k <= 20; k++) { await page.mouse.move(bx + (wx - bx) * k / 20, by + (wy - by) * k / 20); await page.waitForTimeout(16); }
  const atWall = await bottleMid();
  assert.ok(atWall[0] + 0.06 <= 2.05, 'stopped at the wall: ' + atWall[0].toFixed(2));
  await page.mouse.up(); await page.waitForTimeout(2500);

  // a flick throws it: released while still moving, it carries on past where it was let go
  const from = await bottleMid();
  const [fx, fy] = await page.evaluate((p) => window.screenOf(p), from);
  await page.mouse.move(fx, fy); await page.mouse.down();
  // lift it clear of everything first, hold, then flick left
  const [ux, uy] = await page.evaluate(() => window.screenOf([1.7, 1.6, 0]));
  for (let k = 1; k <= 12; k++) { await page.mouse.move(fx + (ux - fx) * k / 12, fy + (uy - fy) * k / 12); await page.waitForTimeout(16); }
  await page.waitForTimeout(200);
  const [lx, ly] = await page.evaluate(() => window.screenOf([0.6, 1.6, 0]));
  for (let k = 1; k <= 8; k++) { await page.mouse.move(ux + (lx - ux) * k / 8, uy + (ly - uy) * k / 8); await page.waitForTimeout(8); }
  const letGo = await bottleMid();
  await page.mouse.up(); await page.waitForTimeout(3000);
  const landed = await bottleMid();
  assert.ok(landed[0] < letGo[0] - 0.1, `thrown on past the release point: released at x ${letGo[0].toFixed(2)}, landed at ${landed[0].toFixed(2)}`);
  assert.ok(landed[1] >= 0.15 - 0.03, 'and landed on something (not through the floor): y ' + landed[1].toFixed(2));

  // stop playing: everything goes back
  await page.click('#ptGrabPlay');
  const back = await bottleMid();
  assert.ok(Math.hypot(...back.map((v, k) => v - start[k])) < 1e-5, 'back on the table');
  assert.deepEqual(errors, []);
  console.log('grab-play browser: all checks passed');
} finally {
  await browser?.close();
  server.close();
}
