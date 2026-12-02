/**
 * The site as Cloudflare serves it: build dist-site, serve it the same way
 * (a missing file answers 200 with the HTML page, as Pages does), then open
 * the published viewer for a Gaussian .ply, .splat and .nif, and Studio, in
 * a real browser.
 *
 * Fails on: a script served as HTML (the "Expected a JavaScript module…
 * text/html" failure that left published pages on "Loading…"); a module or
 * dynamic import that fails to load; any uncaught exception; a site file
 * that does not exist (anything served by the fallback other than a page);
 * the loading screen still up, or the error box shown, after start-up. The
 * build's import scan is a guard; this browser run is the final word.
 */
import { chromium } from 'playwright';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { encodeNif } from '../../js/modules/nif-format.js';

const ROOT = process.cwd();
const SITE = join(ROOT, 'dist-site');
const build = spawnSync(process.execPath, ['scripts/build-pages.js'], { stdio: 'inherit' });
if (build.status !== 0) throw new Error('site build failed');

// A small real 3DGS PLY: 3,000 Gaussians on a sphere.
function makePly(n = 3000) {
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const header = `ply\nformat binary_little_endian 1.0\nelement vertex ${n}\n${props.map(p => `property float ${p}\n`).join('')}end_header\n`;
  const body = new Float32Array(n * props.length);
  for (let i = 0; i < n; i++) {
    const t = Math.acos(1 - 2 * (i + 0.5) / n), f = Math.PI * (1 + Math.sqrt(5)) * i;
    body.set([Math.sin(t) * Math.cos(f), Math.cos(t), Math.sin(t) * Math.sin(f), 0.8, -0.2, -0.6, 4, -4.5, -4.5, -4.5, 1, 0, 0, 0], i * props.length);
  }
  return Buffer.concat([Buffer.from(header), Buffer.from(body.buffer)]);
}
const PLY = makePly();

// The same kind of scan as a 32-byte-row .splat and as a .nif.
function makeSplat(n = 3000) {
  const out = new Uint8Array(n * 32), v = new DataView(out.buffer);
  for (let i = 0; i < n; i++) {
    const t = Math.acos(1 - 2 * (i + 0.5) / n), f = Math.PI * (1 + Math.sqrt(5)) * i, o = i * 32;
    [Math.sin(t) * Math.cos(f), Math.cos(t), Math.sin(t) * Math.sin(f), 0.012, 0.012, 0.012].forEach((x, k) => v.setFloat32(o + k * 4, x, true));
    out.set([210, 120, 60, 240, 255, 128, 128, 128], o + 24);
  }
  return out;
}
const SPLAT = makeSplat();
const NIF = Buffer.from(encodeNif({ sourceBuffer: SPLAT, aliveIndices: Uint32Array.from({ length: 3000 }, (_, i) => i), rowSize: 32, meta: { title: 'built-site check' } }));
const SCANS = { '/scan.ply': PLY, '/scan.splat': Buffer.from(SPLAT), '/scan.nif': NIF };

// .splat and .nif play through gaussian-splats-3d, which the viewer loads from
// jsDelivr. CI installs that exact version from npm and the test serves it in
// place of the CDN, so the check runs offline and on the real library.
// Locally without it, .splat and .nif are skipped (and say so); with
// REQUIRE_GSPLATS=1 (CI) a missing library is a failure.
const GSPLATS_FILE = join(ROOT, 'node_modules/@mkkellogg/gaussian-splats-3d/build/gaussian-splats-3d.module.js');
const GSPLATS = existsSync(GSPLATS_FILE) ? await readFile(GSPLATS_FILE) : null;
if (!GSPLATS && process.env.REQUIRE_GSPLATS === '1') throw new Error('gaussian-splats-3d is not installed (npm install --no-save @mkkellogg/gaussian-splats-3d@0.4.7)');

// Known missing files, tracked separately (not part of the viewer fix):
// the app icons named in manifest.json and sw.js do not exist in the repo.
const KNOWN_MISSING = new Set(['/icons/icon-192.png', '/icons/icon-512.png']);

const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };
const srv = http.createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  // Content-Length as Cloudflare and R2 send it (progressive loading needs it)
  if (SCANS[url]) { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': SCANS[url].length }); res.end(SCANS[url]); return; }
  const path = normalize(join(SITE, extname(url) ? url : `${url.replace(/\/$/, '') || '/index'}.html`));
  if (!path.startsWith(SITE)) { res.writeHead(403); res.end(); return; }
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream', 'content-length': body.length }); res.end(body);
  } catch {
    // Cloudflare Pages: an unknown path gets the HTML page with 200.
    // A missing file that is not a page (script, style, data, image) is a broken site.
    if (extname(url) && !/\.html?$/.test(url)) missingFiles.push(url);
    const page = await readFile(join(SITE, 'index.html'));
    res.writeHead(200, { 'content-type': 'text/html', 'content-length': page.length }); res.end(page);
  }
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const missingFiles = [];
const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const failures = [];

async function openPage(path, label) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  page.on('response', (r) => {
    const type = r.request().resourceType(), ct = r.headers()['content-type'] || '';
    if (type === 'script' && r.url().startsWith(base) && /text\/html/.test(ct)) failures.push(`${label}: script served as HTML ${r.url().slice(base.length)}`);
  });
  page.on('console', (m) => { if (m.type() === 'error' && /Failed to load module script|Expected a JavaScript|Failed to fetch dynamically imported module|error loading dynamically imported module/i.test(m.text())) failures.push(`${label}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => failures.push(`${label}: uncaught ${e.message.slice(0, 200)}`));
  // outside services are not part of this check
  await page.route((u) => !u.href.startsWith(base), (r) => {
    const u = r.request().url();
    if (/supabase-js/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: `const q = () => { const o = { select: () => o, eq: () => o, order: () => o, limit: () => o, in: () => o, maybeSingle: async () => ({ data: null }), single: async () => ({ data: null }), then: (f) => Promise.resolve({ data: [], error: null }).then(f) }; return o; };
      export function createClient() { return { auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, from: q, storage: { from: () => ({ upload: async () => ({}), getPublicUrl: () => ({ data: {} }) }) }, rpc: async () => ({ data: null }), channel: () => ({ on() { return this; }, subscribe() { return this; } }) }; }` });
    if (/gaussian-splats-3d/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: GSPLATS || 'export class Viewer {}; export class DropInViewer {}; export const SceneFormat = {}; export const LogLevel = {}; export const SceneRevealMode = {}; export const WebXRMode = {}; export const RenderMode = {}; export const SplatRenderMode = {};' });
    return r.abort();
  });
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  return page;
}

// Published viewer, one scan per format: started, loading screen gone, no error box.
async function checkViewer(file) {
  const label = `viewer ${file}`;
  const page = await openPage(`/viewer.html?public=1&file=${encodeURIComponent(base + file)}`, label);
  const ready = await page.waitForFunction(() => {
    const overlay = document.getElementById('loadingOverlay');
    const loading = overlay && !overlay.classList.contains('hidden') && overlay.style.display !== 'none' && getComputedStyle(overlay).display !== 'none';
    return !!window._fumocaViewerCamera && !loading;
  }, null, { timeout: 60000 }).then(() => true, () => false);
  if (!ready) failures.push(`${label}: still loading after 60 s (no camera, or the loading screen never cleared)`);
  const error = await page.evaluate(() => { const b = document.getElementById('errorBox'); return b?.classList.contains('visible') ? (document.getElementById('errorMsg')?.textContent || 'error shown') : null; });
  if (error) failures.push(`${label}: error box shown: ${error.slice(0, 160)}`);
  await page.close();
}

try {
  for (const file of Object.keys(SCANS)) {
    if (file !== '/scan.ply' && !GSPLATS) { console.log(`SKIPPED ${file}: gaussian-splats-3d not installed here`); continue; }
    await checkViewer(file);
  }
  const studio = await openPage('/edit.html', 'studio');
  await studio.waitForTimeout(8000);
} finally {
  await browser.close(); srv.close();
  await rm(SITE, { recursive: true, force: true });
}

for (const f of new Set(missingFiles)) if (!KNOWN_MISSING.has(f)) failures.push(`missing site file: ${f}`);
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log(`built site: viewer starts on ${GSPLATS ? '.ply, .splat and .nif' : '.ply'} and clears its loading screen; Studio opens; no uncaught errors, no missing files, every script served as a script`);
