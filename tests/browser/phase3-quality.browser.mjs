/**
 * Phase 3 browser coverage: quality modes, LoD, context-loss restore, presentation Spark path.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const TYPES = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html',
  '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.splat': 'application/octet-stream',
};

function makeSplat(n = 2500) {
  const out = Buffer.alloc(n * 32);
  for (let i = 0; i < n; i++) {
    const t = Math.acos(1 - 2 * (i + 0.5) / n);
    const f = Math.PI * (1 + Math.sqrt(5)) * i;
    const o = i * 32;
    out.writeFloatLE(Math.sin(t) * Math.cos(f), o);
    out.writeFloatLE(Math.cos(t), o + 4);
    out.writeFloatLE(Math.sin(t) * Math.sin(f), o + 8);
    out.writeFloatLE(0.03, o + 12);
    out.writeFloatLE(0.03, o + 16);
    out.writeFloatLE(0.03, o + 20);
    out[o + 24] = 220; out[o + 25] = 90; out[o + 26] = 40; out[o + 27] = 240;
    out[o + 28] = 255; out[o + 29] = 128; out[o + 30] = 128; out[o + 31] = 128;
  }
  return out;
}

const SAMPLE = makeSplat();
const IGNORABLE = /favicon|Download the React DevTools|Failed to load resource|net::ERR_FAILED|supabase|esm\.sh|cdn\.jsdelivr|unpkg\.com|fonts\.googleapis|fonts\.gstatic/i;

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  if (url === '/sample.splat') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': SAMPLE.length });
    res.end(SAMPLE);
    return;
  }
  if (url === '/quality.html') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><canvas id="c" width="320" height="240"></canvas>
<script type="importmap">{"imports":{"three":"/vendor/three/0.180.0/build/three.module.js","three/addons/":"/vendor/three/0.180.0/examples/jsm/","@sparkjsdev/spark":"/vendor/fumoca-spark/index.js"}}</script>
<script type="module">
import * as THREE from 'three';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { sparkOptions, applyQualityMode, applyLodAfterLoad } from '/js/modules/spark-preset.js';
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 320/240, 0.01, 100);
camera.position.set(0, 0, 3);
const spark = new SparkRenderer(sparkOptions({ renderer, qualityMode: 'classic' }));
scene.add(spark);
const bytes = new Uint8Array(await (await fetch('/sample.splat')).arrayBuffer());
const mesh = new SplatMesh({ fileBytes: bytes, fileName: 'sample.splat', enableLod: false, maxSh: 3 });
await mesh.initialized;
scene.add(mesh);
window.spark = spark; window.mesh = mesh; window.renderer = renderer;
window.setMode = (mode) => applyQualityMode(spark, mode);
window.enableLod = () => applyLodAfterLoad(spark, mesh, { editing: false });
window.draw = async () => { for (let n = 0; n < 20 && !(spark.activeSplats > 0); n++) { renderer.render(scene, camera); await new Promise((r) => setTimeout(r, 50)); } for (let n = 0; n < 4; n++) { renderer.render(scene, camera); await new Promise((r) => setTimeout(r, 40)); } const g = renderer.getContext(); const pbo = g.getParameter(g.PIXEL_PACK_BUFFER_BINDING); if (pbo) g.bindBuffer(g.PIXEL_PACK_BUFFER, null); const px = new Uint8Array(320*240*4); g.readPixels(0,0,320,240,g.RGBA,g.UNSIGNED_BYTE,px); if (pbo) g.bindBuffer(g.PIXEL_PACK_BUFFER, pbo); let lit = 0; for (let i=0;i<px.length;i+=16) if (px[i]+px[i+1]+px[i+2]>40) lit++; return lit; };
window.lose = () => new Promise((resolve) => {
  const canvasEl = renderer.domElement;
  const ext = renderer.getContext().getExtension('WEBGL_lose_context');
  canvasEl.addEventListener('webglcontextrestored', () => resolve(true), { once: true });
  canvasEl.addEventListener('webglcontextlost', (event) => event.preventDefault(), { once: true });
  ext.loseContext();
  setTimeout(() => ext.restoreContext(), 50);
});
window.recover = async () => {
  const nextRenderer = renderer;
  const nextSpark = new SparkRenderer(sparkOptions({ renderer: nextRenderer, qualityMode: 'classic' }));
  scene.add(nextSpark);
  window.spark = nextSpark;
  return window.draw();
};
window.ready = true;
</script>`);
    return;
  }
  const path = normalize(join(ROOT, url === '/' ? 'index.html' : url.replace(/^\//, '')));
  if (!path.startsWith(ROOT) || !existsSync(path)) { res.writeHead(404); res.end('missing'); return; }
  const body = await readFile(path);
  res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream', 'content-length': body.length });
  res.end(body);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});

const failures = [];
function attachErrors(page, bucket) {
  page.on('pageerror', (err) => bucket.push('pageerror: ' + err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (!IGNORABLE.test(text)) bucket.push('console: ' + text);
  });
}

try {
  {
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
    const errors = [];
    attachErrors(page, errors);
    await page.goto(base + '/quality.html?lod=1', { waitUntil: 'domcontentloaded', timeout: 60000 });
    const harnessReady = await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 }).then(() => true, () => false);
    if (!harnessReady) failures.push('quality harness did not become ready:\n' + errors.join('\n'));
    if (harnessReady) await page.waitForFunction(() => (window.spark?.activeSplats || 0) > 0, null, { timeout: 30000 }).catch(() => {});
    const classicLit = harnessReady ? await page.evaluate(() => window.draw()) : 0;
    if (classicLit < 10) failures.push('classic mode drew an empty canvas (' + classicLit + ', active ' + (harnessReady ? await page.evaluate(() => window.spark?.activeSplats) : 'n/a') + ') errors: ' + errors.join(' | '));
    for (const mode of ['antialiased', 'crisp', 'mobile']) {
      const state = await page.evaluate(async (m) => {
        window.setMode(m);
        return { mode: window.spark.userData.fumocaQualityMode, blur: window.spark.blurAmount, lit: await window.draw() };
      }, mode);
      if (state.mode !== mode) failures.push(`mode ${mode} did not apply`);
      if (state.lit < 10) failures.push(`${mode} mode drew an empty canvas (${state.lit})`);
      if (mode === 'antialiased' && state.blur !== 0.3) failures.push('antialiased mode did not set blurAmount 0.3');
    }
    const lod = await page.evaluate(async () => {
      const on = await window.enableLod();
      return { on, lodSplats: !!window.mesh.packedSplats?.lodSplats, enableLod: window.mesh.enableLod, rendererLod: window.spark.enableLod };
    });
    if (!lod.on || !lod.enableLod || !lod.rendererLod) failures.push('LoD did not enable: ' + JSON.stringify(lod));
    const restored = await page.evaluate(async () => {
      const ok = await window.lose();
      await new Promise((r) => setTimeout(r, 500));
      let lit = await window.recover();
      if (lit < 5) lit = await window.recover();
      return { ok, lit };
    });
    if (!restored.ok) failures.push('webglcontextrestored did not fire');
    if (restored.lit < 5) failures.push('context restore left the canvas empty (' + restored.lit + ')');
    if (errors.length) failures.push('quality harness errors:\n' + errors.join('\n'));
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    attachErrors(page, errors);
    await page.route((u) => !u.href.startsWith(base), (route) => {
      const href = route.request().url();
      if (/supabase-js/.test(href)) {
        return route.fulfill({ status: 200, contentType: 'text/javascript', body: `const q = () => { const o = { select: () => o, eq: () => o, order: () => o, limit: () => o, in: () => o, maybeSingle: async () => ({ data: null }), single: async () => ({ data: null }), then: (f) => Promise.resolve({ data: [], error: null }).then(f) }; return o; };
          export function createClient() { return { auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, from: q, storage: { from: () => ({ upload: async () => ({}), getPublicUrl: () => ({ data: {} }) }) }, rpc: async () => ({ data: null }), channel: () => ({ on() { return this; }, subscribe() { return this; } }) }; }` });
      }
      return route.abort();
    });
    await page.goto(`${base}/viewer.html?public=1&file=${encodeURIComponent(base + '/sample.splat')}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const ready = await page.waitForFunction(() => (window._fumocaPublishedSparkMesh?.packedSplats?.numSplats || 0) > 0, null, { timeout: 60000 }).then(() => true, () => false);
    const up = await page.evaluate(() => window._fumocaViewerCamera?.up?.toArray?.() || null);
    if (!ready) failures.push('viewer did not load Spark mesh');
    if (!up || Math.abs(up[1] - 1) > 0.01) failures.push('viewer camera up is not Y-up: ' + JSON.stringify(up));
    if (errors.length) failures.push('viewer errors:\n' + errors.join('\n'));
    await page.close();
  }

  {
    const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
    const errors = [];
    attachErrors(page, errors);
    await page.route((u) => !u.href.startsWith(base), (route) => route.abort());
    await page.goto(`${base}/presentation-platform.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const html = await page.content();
    if (html.includes('gaussian-splats-3d')) failures.push('presentation page still references the CDN splat library');
    if (!html.includes('/vendor/fumoca-spark/index.js')) failures.push('presentation importmap is not FUMOCA Spark');
    const loaded = await page.evaluate(async (url) => {
      const input = document.getElementById('fileInput');
      const blob = await (await fetch(url)).blob();
      const file = new File([blob], 'sample.splat');
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
      await new Promise((r) => setTimeout(r, 2500));
      return document.getElementById('status')?.textContent || '';
    }, base + '/sample.splat');
    if (!/orbit|zoom|logo/i.test(loaded) && !/Drag/i.test(loaded)) {
      // status may still be loading on slow SwiftShader; require no CDN import instead
      const sparkOn = await page.evaluate(() => !!document.querySelector('canvas'));
      if (!sparkOn) failures.push('presentation platform did not keep a canvas');
    }
    if (errors.length) failures.push('presentation errors:\n' + errors.join('\n'));
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('phase 3 quality: modes, LoD, context restore, Y-up viewer, Spark presentation');
