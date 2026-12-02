/**
 * The site as Cloudflare serves it: build dist-site, serve it the same way
 * (a missing file answers 200 with the HTML page, as Pages does), then open
 * the published viewer and Studio in a real browser.
 *
 * Fails if any script the browser asks for comes back as HTML (the
 * "Expected a JavaScript module… text/html" failure that left published
 * pages on "Loading…"), if a module fails to load, or if the viewer never
 * creates its camera for a real Gaussian PLY. The build's import scan is a
 * guard; this browser run is the final word.
 */
import { chromium } from 'playwright';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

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

const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };
const srv = http.createServer(async (req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/scan.ply') { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(PLY); return; }
  const path = normalize(join(SITE, extname(url) ? url : `${url.replace(/\/$/, '') || '/index'}.html`));
  if (!path.startsWith(SITE)) { res.writeHead(403); res.end(); return; }
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }); res.end(body);
  } catch {
    // Cloudflare Pages: an unknown path gets the HTML page with 200
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(await readFile(join(SITE, 'index.html')));
  }
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;

const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const failures = [];

async function openPage(path, label) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  page.on('response', (r) => {
    const type = r.request().resourceType(), ct = r.headers()['content-type'] || '';
    if (type === 'script' && r.url().startsWith(base) && /text\/html/.test(ct)) failures.push(`${label}: script served as HTML ${r.url().slice(base.length)}`);
  });
  page.on('console', (m) => { if (m.type() === 'error' && /Failed to load module script|Expected a JavaScript/i.test(m.text())) failures.push(`${label}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => { if (/import|module/i.test(e.message)) failures.push(`${label}: ${e.message.slice(0, 200)}`); });
  // outside services are not part of this check
  await page.route((u) => !u.href.startsWith(base), (r) => {
    const u = r.request().url();
    if (/supabase-js/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: `const q = () => { const o = { select: () => o, eq: () => o, order: () => o, limit: () => o, in: () => o, maybeSingle: async () => ({ data: null }), single: async () => ({ data: null }), then: (f) => Promise.resolve({ data: [], error: null }).then(f) }; return o; };
      export function createClient() { return { auth: { getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, from: q, storage: { from: () => ({ upload: async () => ({}), getPublicUrl: () => ({ data: {} }) }) }, rpc: async () => ({ data: null }), channel: () => ({ on() { return this; }, subscribe() { return this; } }) }; }` });
    if (/gaussian-splats-3d/.test(u)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: 'export class Viewer {}; export class DropInViewer {}; export const SceneFormat = {}; export const LogLevel = {}; export const SceneRevealMode = {}; export const WebXRMode = {}; export const RenderMode = {}; export const SplatRenderMode = {};' });
    return r.abort();
  });
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  return page;
}

try {
  const viewer = await openPage(`/viewer.html?public=1&file=${encodeURIComponent(base + '/scan.ply')}`, 'viewer');
  const started = await viewer.waitForFunction(() => !!window._fumocaViewerCamera, null, { timeout: 60000 }).then(() => true, () => false);
  if (!started) failures.push('viewer: never created its camera for a real PLY (stuck on "Loading…")');
  const studio = await openPage('/edit.html', 'studio');
  await studio.waitForTimeout(8000);
} finally {
  await browser.close(); srv.close();
  await rm(SITE, { recursive: true, force: true });
}

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('built site: viewer starts on a real PLY, every script is served as a script (viewer + Studio)');
