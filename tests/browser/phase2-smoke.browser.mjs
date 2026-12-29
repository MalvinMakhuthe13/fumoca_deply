/**
 * Headless smoke: Studio and the public viewer load a sample .splat through
 * Spark, draw splats, and report no console errors.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const TYPES = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.html': 'text/html',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.splat': 'application/octet-stream',
  '.ply': 'application/octet-stream',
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
  const path = normalize(join(ROOT, url === '/' ? 'index.html' : url.replace(/^\//, '')));
  if (!path.startsWith(ROOT) || !existsSync(path)) {
    res.writeHead(404); res.end('missing'); return;
  }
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

function attachErrors(page, bucket) {
  page.on('pageerror', (err) => bucket.push('pageerror: ' + err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (!IGNORABLE.test(text)) bucket.push('console: ' + text);
  });
}

async function litPixels(page, canvasSelector) {
  return page.evaluate((selector) => {
    const canvas = document.querySelector(selector);
    if (!canvas) return 0;
    const probe = document.createElement('canvas');
    probe.width = canvas.width; probe.height = canvas.height;
    const ctx = probe.getContext('2d');
    ctx.drawImage(canvas, 0, 0);
    const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
    let lit = 0;
    for (let i = 0; i < data.length; i += 16) {
      if (data[i] + data[i + 1] + data[i + 2] > 40) lit++;
    }
    return lit;
  }, canvasSelector);
}

const failures = [];
try {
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
    await page.goto(`${base}/edit.html?file=${encodeURIComponent(base + '/sample.splat')}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const ready = await page.waitForFunction(() => {
      const n = window.FumocaSparkGaussian?.getMesh?.()?.packedSplats?.numSplats || 0;
      return n > 0 && window.FumocaSparkGaussian?.isEnabled?.();
    }, null, { timeout: 60000 }).then(() => true, () => false);
    await page.waitForFunction(() => (window.scene?.getObjectByName?.('fumoca-spark-renderer')?.activeSplats || 0) > 0, null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const info = await page.evaluate(() => ({
      splats: window.FumocaSparkGaussian?.getMesh?.()?.packedSplats?.numSplats || 0,
      status: document.getElementById('statusText')?.textContent || '',
      sparkSrc: [...document.scripts].map((s) => s.src).join(' '),
    }));
    const lit = await litPixels(page, '#fumocaWebGLCanvas');
    if (!ready || info.splats < 1) failures.push(`studio: zero splats rendered (${info.splats})`);
    if (lit < 20) failures.push(`studio: canvas looks empty (${lit} lit samples)`);
    if (/skeleton/i.test(info.status)) failures.push(`studio: status overwritten after load: ${info.status}`);
    if (errors.length) failures.push('studio errors:\n' + errors.join('\n'));
    const html = await page.content();
    if (!html.includes('/vendor/fumoca-spark/index.js')) failures.push('studio: importmap is not FUMOCA Spark');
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
    const ready = await page.waitForFunction(() => {
      const n = window._fumocaPublishedSparkMesh?.packedSplats?.numSplats || 0;
      const overlay = document.getElementById('loadingOverlay');
      const loading = overlay && !overlay.classList.contains('hidden') && getComputedStyle(overlay).display !== 'none';
      return n > 0 && !loading;
    }, null, { timeout: 60000 }).then(() => true, () => false);
    await page.waitForFunction(() => (window._fumocaPublishedSpark?.activeSplats || 0) > 0, null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(1500);
    const info = await page.evaluate(() => ({
      splats: window._fumocaPublishedSparkMesh?.packedSplats?.numSplats || 0,
      source: window._fumocaPublishedSparkMesh ? 'spark' : (window._fumocaViewerInstance ? 'legacy' : 'none'),
      loading: document.getElementById('loadingText')?.textContent || '',
    }));
    const lit = await litPixels(page, '#stageHost canvas');
    if (!ready || info.splats < 1) failures.push(`viewer: zero splats rendered (${info.splats}, ${info.source}, ${info.loading})`);
    if (info.source !== 'spark') failures.push(`viewer: expected Spark, got ${info.source}`);
    if (lit < 20) failures.push(`viewer: canvas looks empty (${lit} lit samples)`);
    if (errors.length) failures.push('viewer errors:\n' + errors.join('\n'));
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
console.log('phase 2 smoke: Studio and viewer rendered the sample .splat through Spark 2.5.0');
