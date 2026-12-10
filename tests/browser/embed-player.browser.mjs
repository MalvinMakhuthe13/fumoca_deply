// Embed player in Chromium with the database faked: NIF title, the client's button,
// view + event counts (right argument names), and no HTML injection from links or profiles.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { extname } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '');
  if (path.includes('..')) { res.writeHead(400); res.end(); return; }
  // the inner 3D viewer isn't under test here: a blank page stands in for it
  if (path === 'viewer.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>viewer</title><p>3D</p>'); return; }
  try { const body = await readFile(new URL(path, root)); res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r)); const port = probe.address().port; await new Promise(r => probe.close(r));
server.listen(port, '127.0.0.1'); await new Promise(r => server.once('listening', r));

const TOKEN = '11111111-2222-4333-8444-555555555555', NIF = '99999999-8888-4777-8666-555555555555';
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 420, height: 760 } });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const calls = [];
  // every database call is answered here: nothing reaches the real project
  await context.route(/supabase\.co\//, async (route) => {
    const req = route.request(), url = req.url();
    calls.push({ url, body: req.postData() });
    const json = (v) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(v) });
    if (url.includes('/rest/v1/embeds?')) return json([{ splat_id: NIF, label: 'x', embed_config: { cta: { kind: 'whatsapp', phone: '27821234567', message: 'Hi! Is it in stock?', label: 'Order on WhatsApp', price: 'R499' } } }]);
    if (url.includes('/rest/v1/splats?')) return json([]);
    if (url.includes('/rest/v1/nif_files?')) return json([{ id: NIF, title: 'Noir perfume 50ml', description: 'Tap Spray', user_id: 'u1', meta: {} }]);
    if (url.includes('/rest/v1/profiles?')) return json([{ display_name: 'Scent Shop', avatar_url: 'x" onerror="window.__xss=1' }]);
    if (url.includes('/rpc/')) return route.fulfill({ status: 204, body: '' });
    return route.fulfill({ status: 404, body: '' });
  });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)(?!.*supabase\.co)/, r => r.abort());   // popups too (wa.me)
  await page.goto(`http://127.0.0.1:${port}/embed/player.html?token=${TOKEN}&avatar=${encodeURIComponent('"><img src=x onerror=window.__xss=2>')}`);
  await page.waitForFunction(() => document.getElementById('cta')?.classList.contains('show'), null, { timeout: 15000, polling: 100 });

  // the NIF's own title (it lives in nif_files, not splats)
  assert.equal(await page.textContent('#titleLine'), 'Noir perfume 50ml');
  // the client's button
  const cta = await page.evaluate(() => { const a = document.getElementById('cta'); return { href: a.href, label: a.querySelector('.label').textContent, price: a.querySelector('.price').textContent, wa: a.classList.contains('wa'), target: a.target, rel: a.rel }; });
  assert.equal(cta.href, 'https://wa.me/27821234567?text=Hi!%20Is%20it%20in%20stock%3F');
  assert.equal(cta.label, 'Order on WhatsApp'); assert.equal(cta.price, 'R499'); assert.ok(cta.wa);
  assert.equal(cta.target, '_blank'); assert.match(cta.rel, /noopener/);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  // view counted with the right argument
  const view = calls.find(c => c.url.includes('/rpc/increment_embed_view'));
  assert.deepEqual(JSON.parse(view.body), { p_token: TOKEN }, 'p_token, as the database function expects');
  // a tap on the button is counted (and the new tab is just a WhatsApp link)
  const [popup] = await Promise.all([page.waitForEvent('popup').catch(() => null), page.click('#cta')]);
  await popup?.close().catch(() => {});
  await page.waitForTimeout(300);
  const ev = calls.filter(c => c.url.includes('/rpc/record_embed_event')).map(c => JSON.parse(c.body));
  assert.deepEqual(ev, [{ p_token: TOKEN, p_kind: 'cta' }]);
  // a visitor opening a part in the 3D counts as playing with it
  await page.evaluate(() => { const w = document.querySelector('#glHost iframe').contentWindow; w.dispatchEvent(new w.CustomEvent('fumoca:partMove', { detail: { by: 'visitor' } })); w.dispatchEvent(new w.CustomEvent('fumoca:explode', { detail: {} })); });
  await page.waitForTimeout(300);
  const kinds = calls.filter(c => c.url.includes('/rpc/record_embed_event')).map(c => JSON.parse(c.body).p_kind);
  assert.deepEqual(kinds, ['cta', 'interact', 'explode']);
  // nothing injected: neither the profile's avatar nor the link's ?avatar=
  assert.equal(await page.evaluate(() => window.__xss ?? null), null, 'no script from links or profiles');
  assert.equal(await page.evaluate(() => document.querySelectorAll('#avatar img').length), 0, 'unsafe avatar not shown');
  assert.equal(await page.textContent('#avatar'), 'S', 'initial instead');

  assert.deepEqual(errors, []);
  console.log('embed-player browser: all checks passed');
} finally {
  await browser?.close();
  server.close();
}
