// Points → solid reveal (js/modules/splat-reveal.js) on real Spark in Chromium:
// hidden at 0, assembling midway, exactly the scan at 1, scene untouched after.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { extname } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json' };
const fixture = `<!doctype html><meta charset=utf-8><body style="margin:0;background:#000">
<script type="importmap">{"imports":{"three":"/vendor/three/0.180.0/build/three.module.js","three/addons/":"/vendor/three/0.180.0/examples/jsm/","@sparkjsdev/spark":"/vendor/sparkjsdev-spark/2.4.0/dist/spark.module.js"}}</script>
<canvas id="c" width="320" height="240"></canvas>
<script type="module">
try {
  const THREE = await import('three');
  window.THREE = THREE;
  const { SparkRenderer, SplatMesh, PackedSplats } = await import('@sparkjsdev/spark');
  const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: false, preserveDrawingBuffer: true });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 320 / 240, 0.01, 100);
  camera.position.set(0, 0, 3); camera.lookAt(0, 0, 0);
  scene.add(new SparkRenderer({ renderer }));
  // a binary 3DGS PLY: 400 orange splats on a disc
  const props = ['x','y','z','nx','ny','nz','f_dc_0','f_dc_1','f_dc_2','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'];
  const n = 400, head = new TextEncoder().encode('ply\\nformat binary_little_endian 1.0\\nelement vertex ' + n + '\\n' + props.map(p => 'property float ' + p).join('\\n') + '\\nend_header\\n');
  const buf = new Uint8Array(head.length + n * props.length * 4); buf.set(head);
  const dv = new DataView(buf.buffer, head.length);
  for (let i = 0; i < n; i++) {
    const a = i * 2.4, r = Math.sqrt(i / n) * 0.8;
    const v = [r * Math.cos(a), r * Math.sin(a), 0, 0, 0, 1, (0.9 - 0.5) / 0.2821, (0.5 - 0.5) / 0.2821, (0.1 - 0.5) / 0.2821, 4, Math.log(0.04), Math.log(0.04), Math.log(0.04), 1, 0, 0, 0];
    v.forEach((x, k) => dv.setFloat32((i * props.length + k) * 4, x, true));
  }
  const q = new URLSearchParams(location.search).get('ply');
  const mesh = q ? new SplatMesh({ fileBytes: await (await fetch(q)).arrayBuffer(), fileName: new URLSearchParams(location.search).get('name') || 'scan.ply' }) : new SplatMesh({ fileBytes: buf.buffer });
  await mesh.initialized;
  scene.add(mesh);
  window.mesh = mesh; window.scene = scene; window.camera = camera; window.renderer = renderer;
  window.renderOnce = () => { renderer.render(scene, camera); const g = renderer.getContext(); const px = new Uint8Array(320 * 240 * 4); g.readPixels(0, 0, 320, 240, g.RGBA, g.UNSIGNED_BYTE, px); let lit = 0, red = 0; for (let i = 0; i < px.length; i += 4) { if (px[i] + px[i+1] + px[i+2] > 60) lit++; red += px[i]; } return { lit, red }; };
  window.ready = true;
} catch (e) { window.failed = String(e && e.stack || e); }
</script>`;

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/scan.ply' && process.env.REVEAL_PLY) { res.writeHead(200); res.end(await readFile(process.env.REVEAL_PLY)); return; }
  if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(fixture); return; }
  if (/^\/(vendor|js\/modules)\//.test(url) && !url.includes('..')) {
    try { const body = await readFile(new URL('.' + url, root)); res.writeHead(200, { 'content-type': TYPES[extname(url)] || 'application/octet-stream' }); res.end(body); return; } catch {}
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
  browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${port}/` + (process.env.REVEAL_PLY && process.env.REVEAL_SHOTS ? `?ply=/scan.ply&name=${encodeURIComponent((process.env.REVEAL_PLY || '').split('/').pop())}&style=${process.env.REVEAL_STYLE || 'scatter'}&az=${process.env.REVEAL_AZ || 0.6}` : ''));
  await page.waitForFunction(() => window.ready || window.failed, null, { timeout: 60000 });
  const failed = await page.evaluate(() => window.failed);
  assert.equal(failed, undefined, 'Spark loaded from vendor/: ' + failed);


  const settle = (cmp) => page.evaluate(async (want) => {
    let last = null;
    for (let k = 0; k < 30; k++) { last = window.renderOnce(); await new Promise(x => setTimeout(x, 80)); }
    return last;
  }, cmp);
  await page.evaluate(async () => { window.R = await import('/js/modules/splat-reveal.js'); });
  if (!process.env.REVEAL_PLY) {
  const base = await settle();
  assert.ok(base.lit > 500, 'scan visible before the reveal: ' + base.lit);

  await page.evaluate(async () => { window.R = await import('/js/modules/splat-reveal.js'); window.ctl = await window.R.attachReveal(window.mesh, { style: 'scatter', start: 0 }); });
  const zero = await settle();
  assert.ok(zero.lit < base.lit * 0.05, 'nothing shown at the start: ' + zero.lit + ' vs ' + base.lit);

  await page.evaluate(() => window.ctl.set(0.5));
  const mid = await settle();
  assert.ok(mid.lit > zero.lit, 'midway the object is assembling: ' + mid.lit);

  await page.evaluate(() => window.ctl.set(1));
  const one = await settle();
  assert.ok(Math.abs(one.lit - base.lit) <= base.lit * 0.03, 'at 1 it is the scan: ' + one.lit + ' vs ' + base.lit);

  await page.evaluate(() => window.ctl.detach());
  const after = await settle();
  assert.equal(await page.evaluate(() => window.mesh.objectModifiers), undefined, 'reveal step removed');
  assert.ok(Math.abs(after.lit - base.lit) <= base.lit * 0.02, 'scene back to normal: ' + after.lit);

  // every style, played; backwards ends hidden when asked
  for (const style of ['scatter', 'rise', 'centre']) {
    const ok = await page.evaluate((s) => window.R.playReveal({ mesh: window.mesh, duration: 400, style: s }), style);
    assert.equal(ok, true, style + ' played');
  }
  await page.evaluate(() => window.R.playReveal({ mesh: window.mesh, duration: 400, reverse: true, keepHidden: true }));
  const gone = await settle();
  assert.ok(gone.lit < base.lit * 0.05, 'backwards dissolves it: ' + gone.lit);
  await page.evaluate(() => window.R.playReveal({ mesh: window.mesh, duration: 400 }));
  const back = await settle();
  assert.ok(Math.abs(back.lit - base.lit) <= base.lit * 0.03, 'and forwards brings it back: ' + back.lit);

  }
  // pictures of a real scan, for review (REVEAL_PLY=… REVEAL_SHOTS=dir)
  if (process.env.REVEAL_SHOTS) {
    await page.evaluate(() => {
      const T = window.THREE, c = document.getElementById('c'); c.width = 720; c.height = 540;
      window.renderer.setSize(720, 540, false); window.camera.aspect = 720 / 540; window.camera.updateProjectionMatrix();
      const b = window.mesh.getBoundingBox(true), ctr = b.getCenter(new T.Vector3()), r = b.getSize(new T.Vector3()).length() / 2;
      const az = +(new URLSearchParams(location.search).get('az') || 0.6);
      window.camera.position.set(ctr.x + Math.sin(az) * r * 1.9, ctr.y + r * 0.35, ctr.z + Math.cos(az) * r * 1.9); window.camera.lookAt(ctr);
      window.camera.near = r / 200; window.camera.far = r * 20; window.camera.updateProjectionMatrix();
      window.renderOnce = () => { window.renderer.render(window.scene, window.camera); return { lit: 1 }; };
    });
    await page.evaluate(async () => { window.ctl = await window.R.attachReveal(window.mesh, { style: new URLSearchParams(location.search).get('style') || 'scatter' }); });
    for (const t of [0.12, 0.3, 0.5, 0.75, 1]) {
      await page.evaluate((v) => window.ctl.set(v), t); await settle();
      await page.locator('#c').screenshot({ path: `${process.env.REVEAL_SHOTS}/reveal_${t}.png` });
    }
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log('splat-reveal browser: all checks passed');
} finally {
  await browser?.close();
  server.close();
}
