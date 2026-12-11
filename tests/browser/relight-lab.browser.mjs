// Cinematic relighting end-to-end in Chromium, through the real Spark renderer:
// a demo model turned into a splat scan (tests/browser/relight-lab.html), lit
// with a lamp inside its lantern. Checks the lamp makes the fitting glow and
// lights its surroundings, and that the published-page path (a worker) gives
// the same picture as Studio's.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.glb': 'model/gltf-binary', '.wasm': 'application/wasm', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (!/^\/(tests\/browser|js|vendor|demo)\/[\w./-]+$/.test(url) || url.includes('..')) { res.writeHead(404); res.end(); return; }
  try { const body = await readFile(new URL('.' + url, root)); res.writeHead(200, { 'content-type': types[extname(url)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 480, height: 360 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/tests/browser/relight-lab.html?model=lantern&n=60000&w=480&h=360`);
  await page.waitForFunction(() => window.labReady, null, { timeout: 180000 });

  // brightness of the lantern on screen, and of the ground below it
  const measure = () => page.evaluate(async () => {
    const url = await window.lab.snap();
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const avg = (p, r) => { const [sx, sy] = window.lab.project(p); const d = g.getImageData(Math.round(sx - r), Math.round(sy - r), 2 * r, 2 * r).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]; return s / (d.length / 4) / 3; };
    return { lantern: avg([0.2247, 0.655, 0], 6), ground: avg([0.2247, 0, 0.25], 14), url };
  });
  const night = { engine: 'cinematic', enabled: true, azimuth: -60, elevation: 35, intensity: 0.4, color: '#9db8ff', ambient: 0.25, ambientColor: '#41558f', groundColor: '#10131c', bounce: 0.6, gloss: 0.2, rim: 0.3 };
  await page.evaluate(s => window.lab.light(s), night);
  const dark = await measure();
  const lamp = { id: 'lan', position: [0.2247, 0.655, 0], color: '#ffb35c', intensity: 3, radius: 0.5, glow: 0.8 };
  const ms = await page.evaluate(s => window.lab.light(s), { ...night, lamps: [lamp] });
  const lit = await measure();
  assert.ok(lit.lantern > dark.lantern + 40, `the lantern glows when its lamp is on: ${dark.lantern.toFixed(0)} → ${lit.lantern.toFixed(0)}`);
  assert.ok(lit.ground > dark.ground + 6, `the lamp lights the ground under it: ${dark.ground.toFixed(0)} → ${lit.ground.toFixed(0)}`);
  assert.ok(await page.evaluate(() => window.mesh.children.some(c => c.name === 'fumoca-lamp-halo' && c.visible)), 'a halo of light round the lit fitting');
  assert.ok(await page.evaluate(() => window.lab.lighting._cine.hasFloor), 'the scan\'s own floor is found (it gets real shadows)');
  assert.equal(await page.evaluate(() => window.lab.lighting.plane?.visible ?? false), false, 'no flat shadow plane doubling the floor\'s shadows');

  // the published page lights in a worker: same picture
  const viaWorker = await page.evaluate(s => window.lab.lightWorker(s), { ...night, lamps: [lamp] });
  assert.ok(viaWorker > 0, 'worker path used');
  const w = await measure();
  assert.ok(Math.abs(w.lantern - lit.lantern) < 4 && Math.abs(w.ground - lit.ground) < 4, `worker matches: ${w.lantern.toFixed(0)}/${w.ground.toFixed(0)} vs ${lit.lantern.toFixed(0)}/${lit.ground.toFixed(0)}`);
  assert.deepEqual(errors, []);
  console.log(`relight-lab browser: all checks passed (lamp lit in ${Math.round(ms)} ms)`);
} finally {
  await browser?.close();
  server.close();
}
