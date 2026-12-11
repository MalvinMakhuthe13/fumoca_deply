// Video → 3D (js/modules/video-handoff*.js) on real Spark + OrbitControls + a real
// video in Chromium: pick the moment, line up, save the view, preview the
// handoff, back to video, tap to go again; and a published-style auto handoff.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { extname } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html', '.json': 'application/json' };
const fixture = `<!doctype html><meta charset=utf-8><body style="margin:0;background:#000;display:flex">
<script type="importmap">{"imports":{"three":"/vendor/three/0.180.0/build/three.module.js","three/addons/":"/vendor/three/0.180.0/examples/jsm/","@sparkjsdev/spark":"/vendor/sparkjsdev-spark/2.4.0/dist/spark.module.js"}}</script>
<div id="viewport" style="position:relative;width:480px;height:360px"><canvas id="c" width="480" height="360"></canvas></div>
<div id="root" style="width:320px;height:900px;overflow:auto;color:#fff;font:12px sans-serif"></div>
<script type="module">
try {
  const THREE = await import('three');
  window.THREE = THREE;
  const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
  const { SparkRenderer, SplatMesh } = await import('@sparkjsdev/spark');
  const canvas = document.getElementById('c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 480 / 360, 0.01, 100);
  camera.position.set(0, 0, 3);
  const controls = new OrbitControls(camera, canvas);
  scene.add(new SparkRenderer({ renderer }));
  const props = ['x','y','z','nx','ny','nz','f_dc_0','f_dc_1','f_dc_2','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3'];
  const n = 400, head = new TextEncoder().encode('ply\\nformat binary_little_endian 1.0\\nelement vertex ' + n + '\\n' + props.map(p => 'property float ' + p).join('\\n') + '\\nend_header\\n');
  const buf = new Uint8Array(head.length + n * props.length * 4); buf.set(head);
  const dv = new DataView(buf.buffer, head.length);
  for (let i = 0; i < n; i++) {
    const a = i * 2.4, r = Math.sqrt(i / n) * 0.8;
    const v = [r * Math.cos(a), r * Math.sin(a), 0, 0, 0, 1, (0.9 - 0.5) / 0.2821, (0.5 - 0.5) / 0.2821, (0.1 - 0.5) / 0.2821, 4, Math.log(0.04), Math.log(0.04), Math.log(0.04), 1, 0, 0, 0];
    v.forEach((x, k) => dv.setFloat32((i * props.length + k) * 4, x, true));
  }
  const mesh = new SplatMesh({ fileBytes: buf.buffer });
  await mesh.initialized;
  scene.add(mesh);
  window.mesh = mesh; window.scene = scene;
  window._fumocaViewerCamera = camera; window._fumocaViewerControls = controls;
  window.FumocaSparkGaussian = { getMesh: () => mesh };
  (function loop() { requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); })();
  window.lit = () => { renderer.render(scene, camera); const g = renderer.getContext(); const px = new Uint8Array(480 * 360 * 4); g.readPixels(0, 0, 480, 360, g.RGBA, g.UNSIGNED_BYTE, px); let lit = 0; for (let i = 0; i < px.length; i += 4) if (px[i] + px[i+1] + px[i+2] > 60) lit++; return lit; };
  const { mountVideoHandoffPanel } = await import('/js/modules/video-handoff-panel.js');
  window.panel = mountVideoHandoffPanel(document.getElementById('root'), { onStatus: (m) => { window.__status = m; } });
  window.__changes = []; window.addEventListener('fumoca:handoffChange', (e) => window.__changes.push(e.detail));
  window.ready = true;
} catch (e) { window.failed = String(e && e.stack || e); }
</script>`;

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/qa/clip.webm') { const b = await readFile(new URL('tests/fixtures/handoff-clip.webm', root)); res.writeHead(200, { 'content-type': 'video/webm', 'content-length': b.length, 'accept-ranges': 'bytes' }); res.end(b); return; }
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
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.ready || window.failed, null, { timeout: 60000 });
  const failed = await page.evaluate(() => window.failed);
  assert.equal(failed, undefined, 'Spark loaded from vendor/: ' + failed);


  const wait = (ms) => page.waitForTimeout(ms);
  const mode = () => page.evaluate(() => window.panel.runner?.mode || 'none');
  // Spark re-sorts in a worker after a change: poll until the frame settles (slow CI machines)
  const litNow = async (want = null) => {
    let v = 0;
    for (let k = 0; k < 40; k++) { await wait(200); v = await page.evaluate(() => window.lit()); if (want === null ? k >= 2 : want(v)) break; }
    return v;
  };
  const base = await litNow();
  assert.ok(base > 500, 'scan visible: ' + base);

  // 1. link a video
  await page.fill('#hoUrl', `http://127.0.0.1:${port}/qa/clip.webm`);
  await page.dispatchEvent('#hoUrl', 'change');
  await page.waitForFunction(() => document.getElementById('hoPreview').readyState >= 1, null, { timeout: 10000 });
  assert.equal(await page.isDisabled('#hoMoment'), false, 'moment button on once a video is in');

  // 2. pick the moment
  await page.evaluate(() => { document.getElementById('hoPreview').currentTime = 1.0; });
  await wait(300);
  await page.click('#hoMoment');
  assert.match(await page.textContent('#hoMomentInfo'), /0:01\.0/, 'moment shown');

  // 3. line up with the guide, save the view
  await page.click('#hoGuide');
  assert.ok(await page.$('#viewport #fumocaHandoffGuide'), 'guide frame shown over the 3D');
  await page.fill('#hoGuideOp', '0.3'); await page.dispatchEvent('#hoGuideOp', 'input');
  assert.equal(await page.evaluate(() => document.getElementById('fumocaHandoffGuide').style.opacity), '0.3', 'guide see-through slider works');
  await page.evaluate(() => { const c = window._fumocaViewerCamera; c.position.set(0.4, 0.2, 2.6); window._fumocaViewerControls.target.set(0.05, 0, 0); window._fumocaViewerControls.update(); });
  await page.click('#hoSaveView');
  assert.equal(await page.textContent('#hoViewInfo'), 'saved');
  await page.click('#hoGuide');
  assert.equal(await page.$('#fumocaHandoffGuide'), null, 'guide hides');

  // 4. settings
  await page.selectOption('#hoStyle', 'rise');
  await page.selectOption('#hoTrigger', 'both');
  await page.fill('#hoDur', '1'); await page.dispatchEvent('#hoDur', 'input'); await page.dispatchEvent('#hoDur', 'change');
  await page.fill('#hoLabel', 'See it in 3D'); await page.dispatchEvent('#hoLabel', 'change');
  const cfg = await page.evaluate(() => window.panel.getHandoff());
  assert.equal(cfg.at, 1); assert.equal(cfg.style, 'rise'); assert.equal(cfg.trigger, 'both'); assert.equal(cfg.duration, 1000);
  assert.equal(cfg.label, 'See it in 3D'); assert.ok(cfg.view && Math.abs(cfg.view.position[0] - 0.4) < 1e-6, 'view saved in the config');
  assert.ok((await page.evaluate(() => window.__changes.length)) >= 4, 'changes reach the saved scene (present-tab listens)');

  // move the camera away so we can see the handoff put it back
  await page.evaluate(() => { window._fumocaViewerCamera.position.set(-2, 1, 1); window._fumocaViewerControls.update(); });

  // 5. preview: video full frame, splat hidden underneath, hotspots hidden
  await page.click('#hoPlay');
  await page.waitForSelector('#viewport .fumoca-handoff video', { timeout: 5000 });
  assert.equal(await mode(), 'video');
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains('fumoca-handoff-video')), 'hotspots hidden while the video plays');
  assert.match(await page.textContent('.fumoca-handoff .fh-go'), /See it in 3D/, 'button label');
  // 6. at the moment it hands over by itself
  await page.waitForFunction(() => window.panel.runner?.mode === 'splat', null, { timeout: 10000 });
  const cam = await page.evaluate(() => { const c = window._fumocaViewerCamera; return [c.position.x, c.position.y, c.position.z]; });
  assert.ok(Math.hypot(cam[0] - 0.4, cam[1] - 0.2, cam[2] - 2.6) < 0.05, 'camera on the saved view: ' + cam);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fumoca-handoff')).display), 'none', 'video gone');
  assert.ok(!(await page.evaluate(() => document.documentElement.classList.contains('fumoca-handoff-video'))), 'hotspots back');
  const inSplat = await litNow((v) => v > 500);
  assert.ok(inSplat > 500, 'the subject is the splat now: ' + inSplat);
  assert.equal(await page.evaluate(() => window.mesh.objectModifiers), undefined, 'reveal step removed after the handoff');
  assert.ok(await page.$('.fumoca-handoff-back'), 'back to video button');

  // 7. back to video: splat dissolves, video carries on from just after the moment
  await page.click('.fumoca-handoff-back');
  await page.waitForFunction(() => window.panel.runner?.mode === 'video', null, { timeout: 8000 });
  const vt = await page.evaluate(() => document.querySelector('.fumoca-handoff video').currentTime);
  assert.ok(vt >= 1.0 && vt < 3.5, 'video resumes after the moment: ' + vt);
  const hidden = await litNow((v) => v < base * 0.1);
  assert.ok(hidden < base * 0.1, 'splat dissolved under the video: ' + hidden);
  // it must not hand over again just because we passed the moment
  await wait(400);
  assert.equal(await mode(), 'video', 'no instant re-trigger');

  // 8. tap goes to 3D (trigger: both)
  await page.click('.fumoca-handoff .fh-go');
  await page.waitForFunction(() => window.panel.runner?.mode === 'splat', null, { timeout: 8000 });
  assert.ok((await litNow((v) => v > 500)) > 500, 'tap brought the splat back');

  // 9. stop: everything cleaned up, scene visible
  await page.click('#hoStop');
  assert.equal(await page.$('.fumoca-handoff'), null); assert.equal(await page.$('.fumoca-handoff-back'), null);
  assert.ok((await litNow((v) => v > 500)) > 500, 'scene visible after stopping');

  // 10. published-style: auto only, crossfade, the video ends → 3D
  const pub = await page.evaluate(async (u) => {
    const { VideoHandoff } = await import('/js/modules/video-handoff.js');
    const h = new VideoHandoff({ url: u, at: 0.6, trigger: 'auto', style: 'fade', duration: 700, back: false });
    window.pub = h; await h.start();
    return { skip: !!document.querySelector('.fumoca-handoff .fh-skip'), go: !!document.querySelector('.fumoca-handoff .fh-go') };
  }, `http://127.0.0.1:${port}/qa/clip.webm`);
  assert.deepEqual(pub, { skip: true, go: false }, 'auto: a skip link, no tap button');
  await page.waitForFunction(() => window.pub.mode === 'splat', null, { timeout: 8000 });
  assert.equal(await page.$('.fumoca-handoff-back'), null, 'no back button when turned off');
  await page.evaluate(() => window.pub.stop());

  // 11. bad links are refused
  const bad = await page.evaluate(async () => { const m = await import('/js/modules/video-handoff.js'); return [m.normalizeHandoff({ url: 'javascript:alert(1)' }), m.normalizeHandoff({ url: 'data:video/webm;base64,AA' })]; });
  assert.deepEqual(bad, [null, null], 'only http(s) and same-site blob videos');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('video-handoff browser: all checks passed');
} finally {
  await browser?.close();
  server.close();
}
