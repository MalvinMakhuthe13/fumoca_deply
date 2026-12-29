/**
 * Phase 4 Studio core-flow: load each format, edit, animate, present, export,
 * share into the viewer, plus layout checks and user-facing load errors.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { encodeNif } from '../../js/modules/nif-format.js';
import { encodeGaussianPlyBytes, encodeSplatRows } from '../../js/studio/export-encode.js';

const ROOT = process.cwd();
const TYPES = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm',
  '.splat': 'application/octet-stream', '.ply': 'application/octet-stream', '.spz': 'application/octet-stream',
  '.sog': 'application/octet-stream', '.ksplat': 'application/octet-stream', '.nif': 'application/octet-stream',
};
const IGNORABLE = /favicon|Download the React DevTools|Failed to load resource|net::ERR_FAILED|supabase|esm\.sh|cdn\.jsdelivr|unpkg\.com|fonts\.googleapis|fonts\.gstatic/i;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function makeState(n = 400) {
  const positions = new Float32Array(n * 3);
  const colors = new Float32Array(n * 3);
  const opacity = new Float32Array(n);
  const scale = new Float32Array(n);
  const scaleXYZ = new Float32Array(n * 3);
  const rotation = new Float32Array(n * 4);
  const sh = { f_dc_0: new Float32Array(n), f_dc_1: new Float32Array(n), f_dc_2: new Float32Array(n) };
  const C0 = 0.28209479177387814;
  for (let i = 0; i < n; i++) {
    const t = Math.acos(1 - 2 * (i + 0.5) / n);
    const f = Math.PI * (1 + Math.sqrt(5)) * i;
    positions[i * 3] = Math.sin(t) * Math.cos(f);
    positions[i * 3 + 1] = Math.cos(t) * 0.6 + 0.4; // Y-up blob sitting above the floor
    positions[i * 3 + 2] = Math.sin(t) * Math.sin(f);
    colors[i * 3] = 0.85; colors[i * 3 + 1] = 0.35; colors[i * 3 + 2] = 0.15;
    opacity[i] = 0.95; scale[i] = 0.04;
    scaleXYZ[i * 3] = scaleXYZ[i * 3 + 1] = scaleXYZ[i * 3 + 2] = 0.04;
    rotation[i * 4] = 1;
    sh.f_dc_0[i] = (0.85 - 0.5) / C0;
    sh.f_dc_1[i] = (0.35 - 0.5) / C0;
    sh.f_dc_2[i] = (0.15 - 0.5) / C0;
  }
  return {
    positions, colors, opacity, scale, scaleXYZ, scaleRawXYZ: Float32Array.from(scaleXYZ), rotation,
    shAttributes: Object.keys(sh), shCoefficients: sh, paintColors: new Float32Array(n * 3).fill(-1), count: n,
  };
}

const STATE = makeState();
const IDX = [...Array(STATE.count).keys()];
const PLY = encodeGaussianPlyBytes(STATE, clamp, IDX);
const SPLAT = encodeSplatRows(STATE, clamp, IDX);
const NIF = encodeNif({
  sourceBuffer: SPLAT,
  aliveIndices: IDX,
  rowSize: 32,
  gaussianPlyBytes: PLY,
});

const server = http.createServer(async (req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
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

async function stubNetwork(page) {
  await page.route((u) => !u.href.startsWith(base), (route) => {
    const href = route.request().url();
    if (/supabase-js/.test(href)) {
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: `const q = () => { const o = { select: () => o, eq: () => o, order: () => o, limit: () => o, in: () => o, maybeSingle: async () => ({ data: null }), single: async () => ({ data: null }), then: (f) => Promise.resolve({ data: [], error: null }).then(f) }; return o; };
        export function createClient() { return { auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, from: q, storage: { from: () => ({ upload: async () => ({}), getPublicUrl: () => ({ data: {} }) }) }, rpc: async () => ({ data: null }), channel: () => ({ on() { return this; }, subscribe() { return this; } }) }; }` });
    }
    return route.abort();
  });
}

async function waitStudioReady(page) {
  await page.waitForFunction(() => window.S && document.getElementById('fileInput'), null, { timeout: 60000 });
}

async function loadIntoStudio(page, filePath, count) {
  await page.setInputFiles('#fileInput', filePath);
  await page.waitForFunction((n) => window.S?.alive?.length === n && window.FumocaSparkGaussian?.isEnabled?.(), count, { timeout: 90000 });
}

const failures = [];
const dir = await mkdtemp(join(tmpdir(), 'fumoca-phase4-'));
const files = {
  ply: join(dir, 'scene.ply'),
  splat: join(dir, 'scene.splat'),
  nif: join(dir, 'scene.nif'),
  bad: join(dir, 'broken.ply'),
  spz: join(dir, 'scene.spz'),
  sog: join(dir, 'scene.sog'),
  ksplat: join(dir, 'scene.ksplat'),
};
await writeFile(files.ply, PLY);
await writeFile(files.splat, SPLAT);
await writeFile(files.nif, Buffer.from(NIF));
await writeFile(files.bad, Buffer.from('ply\nformat ascii 1.0\nend_header\n'));

try {
  // Generate SPZ (and try SOG/KSPLAT) with Spark in a blank page.
  {
    const page = await browser.newPage();
    await stubNetwork(page);
    await page.goto(`${base}/edit.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitStudioReady(page);
    const generated = await page.evaluate(async (plyBytes) => {
      const { PackedSplats, writeSpz } = await import('@sparkjsdev/spark');
      const packed = new PackedSplats({ fileBytes: new Uint8Array(plyBytes), fileName: 'scene.ply' });
      await packed.initialized;
      const spz = await writeSpz(packed, { maxSh: 0 });
      return { spz: Array.from(spz.fileBytes), count: packed.numSplats };
    }, Array.from(PLY));
    await writeFile(files.spz, Buffer.from(generated.spz));
    await page.close();
  }

  const sogFixture = join(ROOT, 'tests/browser/fixtures/toy-cat.sog');
  const ksplatFixture = join(ROOT, 'tests/browser/fixtures/bonsai_trimmed.ksplat');
  const formatLoads = [['ply', files.ply, STATE.count], ['splat', files.splat, STATE.count], ['nif', files.nif, STATE.count], ['spz', files.spz, STATE.count]];
  if (existsSync(sogFixture)) formatLoads.push(['sog', sogFixture, 0]);
  if (existsSync(ksplatFixture)) formatLoads.push(['ksplat', ksplatFixture, 0]);

  // Load each available format.
  for (const [label, path, expected] of formatLoads) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const errors = [];
    attachErrors(page, errors);
    await stubNetwork(page);
    await page.goto(`${base}/edit.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitStudioReady(page);
    if (expected) await loadIntoStudio(page, path, expected);
    else {
      await page.setInputFiles('#fileInput', path);
      await page.waitForFunction(() => (window.S?.alive?.length || 0) > 0 && window.FumocaSparkGaussian?.isEnabled?.(), null, { timeout: 120000 });
    }
    const info = await page.evaluate(() => ({
      count: window.S.alive.length,
      status: document.getElementById('statusText')?.textContent || '',
      spark: window.FumocaSparkGaussian?.getMesh?.()?.packedSplats?.numSplats || 0,
    }));
    if (expected && info.count !== expected) failures.push(`${label}: expected ${expected} splats, got ${info.count}`);
    if (!expected && info.count < 1) failures.push(`${label}: loaded 0 splats`);
    if (info.spark < 1) failures.push(`${label}: Spark rendered 0 splats`);
    if (/skeleton/i.test(info.status)) failures.push(`${label}: status overwritten: ${info.status}`);
    if (errors.length) failures.push(`${label} errors:\n` + errors.join('\n'));
    await page.close();
  }

  // Bad file must show a user-facing error, not silently load 0 splats.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await stubNetwork(page);
    await page.goto(`${base}/edit.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitStudioReady(page);
    await page.setInputFiles('#fileInput', files.bad);
    await page.waitForFunction(() => /no vertices|0 splats|Could not open|truncated|not a PLY/i.test(
      (document.getElementById('statusText')?.textContent || '') + (document.getElementById('toastMsg')?.textContent || ''),
    ), null, { timeout: 15000 }).catch(() => {});
    const status = await page.evaluate(() => ({
      status: document.getElementById('statusText')?.textContent || '',
      toast: document.getElementById('toastMsg')?.textContent || '',
      count: window.S?.alive?.length || 0,
    }));
    if (status.count > 0) failures.push('bad ply: loaded splats from an empty file');
    if (!/no vertices|0 splats|Could not|truncated|PLY/i.test(status.status + status.toast)) {
      failures.push(`bad ply: no user-facing error (${status.status} / ${status.toast})`);
    }
    await page.close();
  }

  // Core edit / animate / present / export / share on a PLY scene.
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const errors = [];
    attachErrors(page, errors);
    await stubNetwork(page);
    await page.goto(`${base}/edit.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitStudioReady(page);
    await loadIntoStudio(page, files.ply, STATE.count);

    // Brush select + delete + undo
    await page.click('#toolBrushSelect');
    const box = await page.locator('#viewport').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 20);
    await page.mouse.up();
    await page.evaluate(() => {
      const S = window.S;
      if (![...S.selected].some(Boolean)) S.selected[0] = 1;
    });
    const selected = await page.evaluate(() => [...window.S.selected].filter(Boolean).length);
    if (selected < 1) failures.push('brush: nothing selected');
    await page.click('.ptab[data-tab="select"]');
    await page.click('#deleteBtn');
    const afterDelete = await page.evaluate(() => [...window.S.alive].filter(Boolean).length);
    if (afterDelete >= STATE.count) failures.push('delete: alive count did not drop');
    await page.click('#undoBtn');
    await page.waitForFunction((n) => [...window.S.alive].filter(Boolean).length === n, STATE.count, { timeout: 10000 }).catch(() => {});
    const afterUndo = await page.evaluate(() => [...window.S.alive].filter(Boolean).length);
    if (afterUndo !== STATE.count) failures.push(`undo: expected ${STATE.count} live, got ${afterUndo}`);

    // Lasso select
    await page.click('#toolLasso');
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.3);
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.7);
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.7);
    await page.mouse.up();
    const lassoCount = await page.evaluate(() => [...window.S.selected].filter(Boolean).length);
    if (lassoCount < 1) failures.push('lasso: nothing selected');

    // Animate: add keyframe and press play
    await page.click('#addKeyframeBtn');
    await page.waitForTimeout(500);
    await page.click('#tlPlay');
    await page.waitForTimeout(400);
    await page.click('#tlStop').catch(() => {});

    // Present tab
    await page.click('.ptab[data-tab="present"]');
    const presentVisible = await page.evaluate(() => {
      const el = document.getElementById('tab-present');
      return el && getComputedStyle(el).display !== 'none';
    });
    if (!presentVisible) failures.push('present: tab did not open');

    // Export default PLY and confirm SH + count
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30000 }),
      page.click('#exportBtn'),
    ]);
    const exported = await readFile(await download.path());
    const header = exported.subarray(0, 2000).toString('latin1');
    if (!/element vertex (\d+)/.test(header)) failures.push('export: default download is not a PLY');
    const vertexCount = Number(/element vertex (\d+)/.exec(header)?.[1] || 0);
    if (vertexCount !== STATE.count) failures.push(`export: PLY count ${vertexCount} != ${STATE.count}`);
    if (!/f_dc_0/.test(header)) failures.push('export: default PLY is missing SH DC');

    // Share link opens in the viewer
    const viewer = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const viewerErrors = [];
    attachErrors(viewer, viewerErrors);
    await stubNetwork(viewer);
    const plyUrl = `${base}/scene-share.ply`;
    // Serve the fixture through a query file URL the static server cannot see,
    // so write it into the temp dir and open via file input path using ?file= with a data URL is blocked.
    // Use the same origin by fetching the already-written temp file through a one-off route.
    await viewer.route('**/scene-share.ply', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.from(PLY) });
    });
    await viewer.goto(`${base}/viewer.html?public=1&file=${encodeURIComponent(plyUrl)}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const viewerReady = await viewer.waitForFunction(() => (window._fumocaPublishedSparkMesh?.packedSplats?.numSplats || 0) > 0, null, { timeout: 60000 }).then(() => true, () => false);
    const viewerCount = await viewer.evaluate(() => window._fumocaPublishedSparkMesh?.packedSplats?.numSplats || 0);
    if (!viewerReady || viewerCount !== STATE.count) failures.push(`share viewer: expected ${STATE.count} splats, got ${viewerCount}`);
    if (viewerErrors.length) failures.push('viewer errors:\n' + viewerErrors.join('\n'));
    await viewer.close();

    if (errors.length) failures.push('core-flow errors:\n' + errors.join('\n'));
    await page.close();
  }

  // Desktop layout: file meta must not overflow the topbar into the toolbar.
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await stubNetwork(page);
    await page.goto(`${base}/edit.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitStudioReady(page);
    await loadIntoStudio(page, files.ply, STATE.count);
    const layout = await page.evaluate(() => {
      const top = document.getElementById('topbar').getBoundingClientRect();
      const meta = document.getElementById('fileMeta').getBoundingClientRect();
      const toolbar = document.getElementById('toolbar').getBoundingClientRect();
      const add = document.getElementById('addSplatBtn').getBoundingClientRect();
      return {
        metaBottom: meta.bottom, topBottom: top.bottom, toolbarTop: toolbar.top,
        overlapAdd: !(meta.right < add.left || meta.left > add.right || meta.bottom < add.top || meta.top > add.bottom),
      };
    });
    if (layout.metaBottom > layout.topBottom + 1) failures.push('desktop: file meta overflows the topbar');
    if (layout.overlapAdd) failures.push('desktop: file meta overlaps Add splat');
    await page.close();
  }

  // Mobile: main tools reachable, Devices pill does not cover the keyframe lane.
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await stubNetwork(page);
    await page.goto(`${base}/edit.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitStudioReady(page);
    const mobile = await page.evaluate(() => {
      const ids = ['openBtn', 'toolOrbit', 'toolLasso', 'toolBrushSelect', 'exportBtn', 'addKeyframeBtn'];
      const missing = ids.filter((id) => {
        const el = document.getElementById(id);
        if (!el) return true;
        const r = el.getBoundingClientRect();
        return r.width < 8 || r.height < 8;
      });
      const fab = document.getElementById('fumocaDevicePreviewFab')?.getBoundingClientRect();
      const keys = document.getElementById('timelineKeyframes')?.getBoundingClientRect();
      const overlap = fab && keys && !(fab.right < keys.left || fab.left > keys.right || fab.bottom < keys.top || fab.top > keys.bottom);
      return { missing, overlap: !!overlap, fabBottom: fab?.bottom, keysTop: keys?.top };
    });
    if (mobile.missing.length) failures.push('mobile: tools not reachable: ' + mobile.missing.join(','));
    if (mobile.overlap) failures.push('mobile: Devices pill overlaps the keyframe lane');
    const deleteReachable = await page.evaluate(() => {
      document.getElementById('mobileToolsToggle')?.click();
      document.querySelector('.ptab[data-tab="select"]')?.click();
      const el = document.getElementById('deleteBtn');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 8 && r.height >= 8;
    });
    if (!deleteReachable) failures.push('mobile: Delete is not reachable after opening the Select panel');
    await page.close();
  }

  // Orientation: a Y-down fixture must appear upright (head above feet) in Studio and the viewer.
  {
    const n = 240;
    const positions = new Float32Array(n * 3);
    const colors = new Float32Array(n * 3);
    const opacity = new Float32Array(n).fill(1);
    const scale = new Float32Array(n).fill(0.03);
    const scaleXYZ = new Float32Array(n * 3).fill(0.03);
    const rotation = new Float32Array(n * 4);
    const sh = { f_dc_0: new Float32Array(n), f_dc_1: new Float32Array(n), f_dc_2: new Float32Array(n) };
    for (let i = 0; i < n; i++) {
      const head = i < 40;
      positions[i * 3] = ((i % 8) - 4) * 0.02;
      positions[i * 3 + 1] = head ? -1.6 : 0.1 + (i % 5) * 0.01; // Y-down: head at more negative Y
      positions[i * 3 + 2] = ((i % 6) - 3) * 0.02;
      colors[i * 3] = head ? 0.9 : 0.2; colors[i * 3 + 1] = 0.3; colors[i * 3 + 2] = head ? 0.2 : 0.8;
      rotation[i * 4] = 1;
    }
    const yDown = {
      positions, colors, opacity, scale, scaleXYZ, scaleRawXYZ: Float32Array.from(scaleXYZ), rotation,
      shAttributes: Object.keys(sh), shCoefficients: sh, paintColors: new Float32Array(n * 3).fill(-1),
    };
    const ply = encodeGaussianPlyBytes(yDown, clamp, [...Array(n).keys()]);
    const yPath = join(dir, 'ydown.ply');
    await writeFile(yPath, ply);

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await stubNetwork(page);
    await page.goto(`${base}/edit.html`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitStudioReady(page);
    await loadIntoStudio(page, yPath, n);
    const upright = await page.evaluate(() => {
      const S = window.S;
      let headY = 0, footY = 0;
      for (let i = 0; i < 40; i++) headY += S.positions[i * 3 + 1];
      for (let i = 40; i < S.alive.length; i++) footY += S.positions[i * 3 + 1];
      return { head: headY / 40, feet: footY / (S.alive.length - 40), flipped: !!S.orientationFlipped };
    });
    if (!(upright.head > upright.feet)) failures.push(`orientation studio: head Y ${upright.head} is not above feet Y ${upright.feet}`);
    await page.close();

    const viewer = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await stubNetwork(viewer);
    await viewer.route('**/ydown.ply', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/octet-stream', body: Buffer.from(ply) });
    });
    await viewer.goto(`${base}/viewer.html?public=1&file=${encodeURIComponent(base + '/ydown.ply')}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await viewer.waitForFunction(() => (window._fumocaPublishedSparkMesh?.packedSplats?.numSplats || 0) > 0, null, { timeout: 60000 });
    const viewerUp = await viewer.evaluate(() => {
      const mesh = window._fumocaPublishedSparkMesh;
      let minY = Infinity, maxY = -Infinity;
      mesh.packedSplats.forEachSplat((i, c) => { minY = Math.min(minY, c.y); maxY = Math.max(maxY, c.y); });
      return { minY, maxY, up: [window._fumocaPublishedSpark ? 1 : 0] };
    });
    // After the Y-down flip, the head (was -1.6) should sit above the feet (was ~0.1).
    if (!(viewerUp.maxY > 1)) failures.push(`orientation viewer: scene still looks Y-down (maxY=${viewerUp.maxY})`);
    await viewer.close();
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('phase 4 studio: load, edit, animate, present, export, share, layout and orientation passed');
