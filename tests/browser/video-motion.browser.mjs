// Parts tab: learn a part's opening from a real video file, in Chromium (no AI).
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const stubThree = `
export class Vector3 { constructor(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;} set(x,y,z){this.x=x;this.y=y;this.z=z;return this;} }
export class Quaternion { set(x,y,z,w){this.x=x;this.y=y;this.z=z;this.w=w;return this;} }
export class Color { setRGB(r,g,b){this.r=r;this.g=g;this.b=b;return this;} }
`;
const fixture = `<!doctype html><meta charset=utf-8>
<script type="importmap">{"imports":{"three":"/stub-three.js"}}</script>
<div id="root"></div>
<script type="module">
const rows = [], P = [];
for (let i = 0; i < 1500; i++) { const c = [Math.random() * 2 - 1, Math.random(), Math.random() * 0.9]; rows.push({ c, s: [0.02,0.02,0.02], q: [0,0,0,1], a: 0.9, col: [0.4,0.4,0.4] }); P.push(...c); }
const doorStart = rows.length;
for (let i = 0; i < 400; i++) { const c = [(i % 20) / 20, Math.floor(i / 20) / 20, 1.0]; rows.push({ c, s: [0.02,0.02,0.002], q: [0,0,0,1], a: 0.9, col: [0.8,0.1,0.1] }); P.push(...c); }
const n = rows.length;
window.S = { positions: Float32Array.from(P), alive: new Uint8Array(n).fill(1), selected: new Uint8Array(n) };
const mesh = { initialized: Promise.resolve(), packedSplats: { numSplats: n, needsUpdate: false,
  forEachSplat(cb) { rows.forEach((r, i) => cb(i, { x: r.c[0], y: r.c[1], z: r.c[2] }, { x: r.s[0], y: r.s[1], z: r.s[2] }, { x: r.q[0], y: r.q[1], z: r.q[2], w: r.q[3] }, r.a, { r: r.col[0], g: r.col[1], b: r.col[2] })); },
  setSplat(i, c, s, q, a, col) { rows[i] = { c: [c.x, c.y, c.z], s: [s.x, s.y, s.z], q: [q.x, q.y, q.z, q.w], a, col: [col.r, col.g, col.b] }; } } };
window.rows = rows; window.doorStart = doorStart;
window.FumocaSparkGaussian = { isEnabled: () => true, getMesh: () => mesh };
window.__changes = [];
window.addEventListener('fumoca:partsChange', e => window.__changes.push(e.detail));
const { mountPartsPanel } = await import('/js/modules/parts-panel.js');
window.panel = mountPartsPanel(document.getElementById('root'));
window.actions = await import('/js/modules/hotspot-actions.js');
window.ready = true;
</script>`;

const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(fixture); return; }
  if (url === '/stub-three.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(stubThree); return; }
  if (/^\/js\/modules\/[\w.-]+\.js$/.test(url)) {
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
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.ready);

  // 1. record a real WebM in the page: a lid on a textured bench swings 70° with a push and a bounce
  const b64 = await page.evaluate(async () => {
    const W = 288, H = 216, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    let s = 5; const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32);
    const bg = document.createElement('canvas'); bg.width = W + 20; bg.height = H + 20;
    const b = bg.getContext('2d'); b.fillStyle = '#556'; b.fillRect(0, 0, bg.width, bg.height);
    for (let i = 0; i < 500; i++) { b.fillStyle = `hsl(${r() * 360},40%,${30 + r() * 40}%)`; b.fillRect(r() * bg.width, r() * bg.height, 3 + r() * 14, 3 + r() * 14); }
    const lid = document.createElement('canvas'); lid.width = 130; lid.height = 44;
    const l = lid.getContext('2d'); l.fillStyle = '#c33'; l.fillRect(0, 0, 130, 44);
    for (let i = 0; i < 160; i++) { l.fillStyle = r() > 0.5 ? '#fff' : '#111'; l.fillRect(r() * 130, r() * 44, 2 + r() * 7, 2 + r() * 7); }
    const truth = (t) => { if (t < 0.4) return 0; const k = Math.min(1, (t - 0.4) / 1.2); return k < 1 ? 1.08 * (1 - Math.pow(1 - k, 3)) * (k < 0.85 ? 1 : 1 - 0.074 * (k - 0.85) / 0.15) : 1; };
    const draw = (t, i) => {
      const sx = Math.sin(i * 0.7) * 1.5, sy = Math.cos(i * 0.45) * 1.2;           // hand shake
      ctx.drawImage(bg, -10 + sx, -10 + sy);
      ctx.save(); ctx.translate(70 + sx, 120 + sy); ctx.rotate(-truth(t) * 70 * Math.PI / 180);
      ctx.drawImage(lid, 0, -22); ctx.restore();
    };
    const stream = cv.captureStream(30), rec = new MediaRecorder(stream, { mimeType: 'video/webm' }), chunks = [];
    rec.ondataavailable = e => chunks.push(e.data);
    const done = new Promise(res => rec.onstop = res);
    draw(0, 0); rec.start();
    const t0 = performance.now(); let i = 0;
    await new Promise(res => { const step = () => { const t = (performance.now() - t0) / 1000; draw(t, i++); if (t < 2.6) requestAnimationFrame(step); else res(); }; requestAnimationFrame(step); });
    rec.stop(); await done;
    const blob = new Blob(chunks, { type: 'video/webm' });
    return await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
  });
  const dir = await mkdtemp(join(tmpdir(), 'fumoca-vid-'));
  const file = join(dir, 'lid.webm');
  await writeFile(file, Buffer.from(b64, 'base64'));

  // 2. a part to give the motion to
  await page.evaluate(() => { for (let i = window.doorStart; i < window.rows.length; i++) window.S.selected[i] = 1; });
  await page.selectOption('#ptKind', 'boxLid');
  await page.click('#ptMake');

  // 3. choose the video, mark the lid, learn
  await page.setInputFiles('#ptVidFile', file);
  await page.waitForFunction(() => document.getElementById('ptVidStage').style.display === '' && /drag a box/i.test(document.getElementById('ptStatus').textContent), null, { timeout: 30000 });
  await page.locator('#ptVidCanvas').scrollIntoViewIfNeeded();
  const cv = await page.locator('#ptVidCanvas').boundingBox();
  const k = cv.width / 288;   // canvas shown scaled
  await page.mouse.move(cv.x + 64 * k, cv.y + 95 * k); await page.mouse.down();
  await page.mouse.move(cv.x + 150 * k, cv.y + 120 * k); await page.mouse.move(cv.x + 206 * k, cv.y + 146 * k); await page.mouse.up();
  assert.equal(await page.isDisabled('#ptVidLearn'), false, 'box drawn: ' + await page.textContent('#ptVidHint') + ' ' + JSON.stringify(cv));
  await page.click('#ptVidLearn');
  await page.waitForFunction(() => document.getElementById('ptVidResult').style.display === '' || /could not|hardly|Not enough|No clear/i.test(document.getElementById('ptStatus').textContent), null, { timeout: 90000 });
  const info = await page.textContent('#ptVidInfo'), st = await page.textContent('#ptStatus');
  assert.ok(/Learned/.test(st), 'learned: ' + st);
  const turned = +(/turns (\d+)°/.exec(info)?.[1] || 0);
  assert.ok(turned > 55 && turned < 85, 'measured the lid turning ~70°: ' + info);
  await page.locator('#ptVid').screenshot({ path: process.env.SHOT || join(dir, 'shot.png') });

  // 4. use it on the part; the opening keeps the video's timing
  await page.click('#ptVidUse');
  const part = (await page.evaluate(() => window.panel.getParts()))[0];
  const c = part.motion.curve;
  assert.ok(c && c.keys.length >= 3, 'curve on the part');
  assert.ok(Math.abs(c.duration - 1.2) < 0.4, 'about the real 1.2 s: ' + c.duration);
  assert.ok(Math.max(...c.keys.map(x => x.v)) > 1.02, 'bounce kept');

  // 5. save as a feel and give it to another part
  await page.fill('#ptVidName', 'Chest lid');
  await page.click('#ptVidSave');
  assert.equal(await page.isVisible('#ptFeelRow'), true, 'feel listed');
  assert.match(await page.textContent('#ptFeelSel'), /Chest lid/);
  await page.click('#ptActClear');
  assert.equal((await page.evaluate(() => window.panel.getParts()))[0].motion.curve, undefined);
  await page.click('#ptFeelUse');
  assert.ok((await page.evaluate(() => window.panel.getParts()))[0].motion.curve, 'feel applied');

  assert.deepEqual(errors, []);
  console.log(`video-motion browser: all checks passed (${info})`);
} finally {
  await browser?.close();
  server.close();
}
