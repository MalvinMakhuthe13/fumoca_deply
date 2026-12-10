// Studio embed panel in Chromium (fake database): local QR, the button editor, stats.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
const fixture = `<!doctype html><meta charset=utf-8><body style="background:#0d0f12;color:#fff;font:13px system-ui;width:360px">
<div id="ui"></div>
<script type="module">
const updates = [];
const embed = { id: 'e1', token: 'tok-1234-5678', view_count: 240, embed_config: { theme: 'dark' } };
const q = { select() { return q; }, eq() { return q; }, maybeSingle: async () => ({ data: embed }), insert() { return q; }, single: async () => ({ data: embed }) };
window._fumocaSupabase = {
  from: (t) => ({ ...q, update: (v) => ({ eq: async () => { updates.push([t, v]); return { error: null }; } }) }),
  rpc: async (name) => name === 'embed_stats' ? (window.__stats ? { data: [window.__stats], error: null } : { data: null, error: { message: 'missing' } }) : { data: null, error: null },
};
window.__updates = updates;
const { default: M } = await import('/js/modules/embed-manager.js');
window.M = M;
await M.buildEmbedUI('ui', { id: 'n1', title: 'Noir "perfume" <50ml>' });
window.ready = true;
</script>`;
const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(fixture); return; }
  if (/^\/js\/modules\/[\w.-]+\.js$/.test(url)) { try { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(await readFile(new URL('.' + url, root))); return; } catch {} }
  res.writeHead(404); res.end();
});
const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r)); const port = probe.address().port; await new Promise(r => probe.close(r));
server.listen(port, '127.0.0.1'); await new Promise(r => server.once('listening', r));
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 380, height: 1100 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const outside = []; page.on('request', r => { if (!r.url().startsWith(`http://127.0.0.1:${port}`) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) outside.push(r.url()); });
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.waitForFunction(() => window.ready);
  // QR made here, nothing fetched from outside
  assert.match(await page.getAttribute('#emQr', 'src'), /^data:image\/png;base64,/);
  assert.deepEqual(outside, [], 'no outside requests (QR is local)');
  // the snippet's title can't break out of its attribute
  const snip = await page.inputValue('#embedSnippet');
  assert.ok(snip.includes('title="Noir &quot;perfume&quot; &lt;50ml&gt;"'), snip);
  // without the stats update: views + a note
  assert.match(await page.textContent('#emStats'), /Views: 240/);
  // set a WhatsApp button
  await page.selectOption('#emCtaKind', 'whatsapp');
  await page.fill('#emCtaPhone', '082 123 4567');
  await page.click('#emCtaSave');
  assert.match(await page.textContent('#emCtaMsgOut'), /country code/, 'local number without code is refused');
  await page.fill('#emCtaPhone', '+27 82 123 4567');
  await page.fill('#emCtaMsg', 'Hi! Is it in stock?');
  await page.fill('#emCtaPrice', 'R499');
  assert.match(await page.textContent('#emCtaPreview'), /Order on WhatsApp\s+·\s+R499/);
  await page.click('#emCtaSave');
  const up = await page.evaluate(() => window.__updates);
  assert.equal(up.length, 1); assert.equal(up[0][0], 'embeds');
  assert.equal(up[0][1].embed_config.theme, 'dark', 'other settings kept');
  assert.equal(up[0][1].embed_config.cta.href, 'https://wa.me/27821234567?text=Hi!%20Is%20it%20in%20stock%3F');
  await page.screenshot({ path: process.env.SHOT || '/tmp/embed-panel.png', fullPage: true });
  // with the stats update applied
  await page.evaluate(async () => { window.__stats = { views: 240, interactions: 131, explodes: 40, cta_clicks: 18, engaged: 97 }; document.getElementById('ui').innerHTML = ''; await window.M.buildEmbedUI('ui', { id: 'n1', title: 'x' }); });
  const st = await page.textContent('#emStats');
  assert.match(st, /Played with the product: 131/); assert.match(st, /Tapped the button: 18/); assert.match(st, /7.5% of viewers tapped the button/);
  assert.deepEqual(errors, []);
  console.log('embed-manager browser: all checks passed');
} finally { await browser?.close(); server.close(); }
