// Real Studio (edit.html) in Chromium: hotspots clicked and hovered the way a person does it.
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url);
// a wall (z = 0) of grey splats with a red sticker on it, as a 3DGS PLY with one SH band
function makePly() {
  const pts = [];
  let s = 7; const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32);
  for (let i = 0; i < 80; i++) for (let j = 0; j < 80; j++) { const x = i / 40 - 1, y = j / 40 - 1; if (Math.hypot(x, y) < 0.2) continue; pts.push([x + r() * 0.005, y + r() * 0.005, 0, 0.75, 0.75, 0.72]); }
  const sticker = pts.length;
  for (let k = 0; k < 500; k++) { const a = r() * 6.283, d = Math.sqrt(r()) * 0.19; pts.push([Math.cos(a) * d, Math.sin(a) * d, 0.008, 0.9, 0.05, 0.05]); }
  const props = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'f_rest_0', 'f_rest_1', 'f_rest_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const head = `ply\nformat binary_little_endian 1.0\nelement vertex ${pts.length}\n${props.map(p => `property float ${p}`).join('\n')}\nend_header\n`;
  const body = Buffer.alloc(pts.length * props.length * 4);
  const C0 = 0.28209479177387814;
  pts.forEach((p, i) => {
    const v = [p[0], p[1], p[2], (p[3] - 0.5) / C0, (p[4] - 0.5) / C0, (p[5] - 0.5) / C0, 0.05, 0.05, 0.05, 3, -4.6, -4.6, -7, 1, 0, 0, 0];
    v.forEach((x, k) => body.writeFloatLE(x, (i * props.length + k) * 4));
  });
  return { buf: Buffer.concat([Buffer.from(head), body]), sticker, n: pts.length };
}

// a 2×2 PNG and a short silent WAV, served by this test (same origin, like uploaded media)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwnwEIGBgYAA3pAv7ESFuSAAAAAElFTkSuQmCC', 'base64');
const WAV = (() => { const n = 4000, b = Buffer.alloc(44 + n); b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); b.fill(128, 44); return b; })();
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'edit.html';
  if (path === 'qa/pic.png') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return; }
  if (path === 'qa/sound.wav') { res.writeHead(200, { 'content-type': 'audio/wav' }); res.end(WAV); return; }
  if (path.includes('..')) { res.writeHead(400); res.end(); return; }
  try { const body = await readFile(new URL(path, root)); res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r)); const port = probe.address().port; await new Promise(r => probe.close(r));
server.listen(port, '127.0.0.1'); await new Promise(r => server.once('listening', r));

let browser;
try {
  const { buf, n } = makePly();
  const dir = await mkdtemp(join(tmpdir(), 'fumoca-hotspots-'));
  const file = join(dir, 'wall.ply'); await writeFile(file, buf);
  browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
  await page.goto(`http://127.0.0.1:${port}/edit.html`);
  await page.waitForFunction(() => window.S && window.FumocaHotspotPro, null, { timeout: 60000 }).catch(async (e) => { console.log('DEBUG', await page.evaluate(() => ({ S: !!window.S, hp: !!window.FumocaHotspotPro })), errors); throw e; });
  await page.setInputFiles('#fileInput', file);
  await page.waitForFunction((count) => window.S?.alive?.length === count, n, { timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    window.__opened = []; window.__hover = []; window.__links = [];
    window.addEventListener('fumoca:hotspotOpened', e => window.__opened.push(e.detail));
    window.addEventListener('fumoca:hotspotHover', e => window.__hover.push(e.detail));
    window.__flash = 0; new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('fumoca-press-flash')) window.__flash++; }).observe(document.body, { childList: true, subtree: true });
    window.open = (u) => { window.__links.push(String(u)); return null; };
  });

  // hotspots on the wall: one per reaction, plus a hover one and a hover + click one
  const reactions = ['fly', 'detail', 'image_detail', 'pulse_isolate', 'evidence', 'story_beat', 'audio', 'link', 'overlay', 'custom', 'press'];
  const spots = reactions.map((r, k) => ({ id: `hs_${r}`, title: `R ${r}`, reaction: r, description: `About ${r}`,
    wx: -0.75 + (k % 5) * 0.37, wy: 0.45 - Math.floor(k / 5) * 0.4, wz: 0.01,
    mediaImage: '/qa/pic.png', audioUrl: r === 'audio' ? '/qa/sound.wav' : '', link: r === 'link' ? 'https://example.com/buy' : '',
    overlayUrl: r === 'overlay' ? 'https://example.com/other.ply' : '', storyDelay: 900,
    ...(r === 'custom' ? { flyOnActivate: false, showCard: true } : {}), ...(r === 'press' ? { pressFlash: true, flashColor: '#ffeeaa' } : {}) }));
  spots.push({ id: 'hs_hover', title: 'Hover me', trigger: 'hover', description: 'Only on hover', mediaImage: '/qa/pic.png', ctaLink: 'https://example.com/shop', ctaLabel: 'Shop', productPrice: 'R 1 299', wx: -0.2, wy: -0.25, wz: 0.01 });
  spots.push({ id: 'hs_both', title: 'Hover then click', trigger: 'both', description: 'Peek, then go in', wx: 0.2, wy: -0.25, wz: 0.01 });
  await page.evaluate((l) => window.FumocaHotspotPro.addHotspots(l), spots);
  await page.waitForTimeout(800);
  if (process.env.QA_DEBUG) console.log('DEBUG', await page.evaluate(() => { const l = document.getElementById('hotspotLayer') || document.querySelector('.hotspot-layer'); const ms = [...document.querySelectorAll('.hotspot-marker')]; return { layer: l ? [l.id, l.className, getComputedStyle(l).display, JSON.stringify(l.getBoundingClientRect())] : null, n: ms.length, first: ms.slice(0, 3).map(m => [m.style.left, m.style.top, getComputedStyle(m).display, JSON.stringify(m.getBoundingClientRect())]), visibleFlag: window.FumocaHotspotPro.getHotspots().length }; }));
  const box = async (id) => { const b = await page.locator(`.hotspot-marker[data-id="${id}"]`).boundingBox(); assert.ok(b, `marker ${id} on screen`); return [b.x + b.width / 2, b.y + b.height / 2]; };

  // 1. markers stay the same element frame after frame (they used to be rebuilt 60×/s)
  const before = await page.evaluate(() => { const el = document.querySelector('.hotspot-marker[data-id="hs_detail"]'); el.__qaMark = 1; return true; });
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.querySelector('.hotspot-marker[data-id="hs_detail"]').__qaMark), 1, 'marker kept across frames');

  // 2. a click the way a person does it: press, ~150 ms, release
  const humanClick = async (id) => { const [x, y] = await box(id); await page.mouse.move(x, y); await page.waitForTimeout(80); await page.mouse.down(); await page.waitForTimeout(150); await page.mouse.up(); await page.waitForTimeout(500); };
  const closeAll = async () => { await page.evaluate(() => { document.getElementById('hsCloseInfo')?.click(); document.getElementById('nestedSplatClose')?.click?.(); document.getElementById('nestedSplatOverlay')?.classList.remove('visible'); }); await page.mouse.move(5, 5); await page.waitForTimeout(400); };
  const results = {};
  for (const r of reactions) {
    await page.evaluate(() => { window.__opened.length = 0; window.__links.length = 0; });
    const camBefore = await page.evaluate(() => window.camera.position.toArray().join(','));
    await humanClick(`hs_${r}`);
    await page.waitForTimeout(r === 'fly' ? 1200 : 300);
    const st = await page.evaluate(() => ({
      card: document.getElementById('hotspotInfoCard').classList.contains('visible'),
      cardText: document.getElementById('hotspotInfoCard').textContent.slice(0, 200),
      layout: document.getElementById('hotspotInfoCard').dataset.layout || '',
      pulse: +(getComputedStyle(document.getElementById('hsScenePulse') || document.body).opacity) > 0.5 && !!document.getElementById('hsScenePulse'),
      overlay: document.getElementById('nestedSplatOverlay').classList.contains('visible'),
      links: window.__links.slice(), opened: window.__opened.map(o => o.id),
      cam: window.camera.position.toArray().join(','),
      flash: window.__flash,
    }));
    st.moved = st.cam !== camBefore;
    results[r] = st;
    if (r === 'story_beat') { await page.waitForTimeout(1200); results[r].advanced = await page.evaluate(() => window.__opened.map(o => o.id)); }
    await closeAll();
  }
  if (process.env.QA_DEBUG) for (const [k, v] of Object.entries(results)) console.log('R', k, JSON.stringify({ ...v, cardText: v.cardText.replace(/\s+/g, ' ').slice(0, 90) }));
  const ok = (cond, msg) => assert.ok(cond, msg + ' ' + JSON.stringify(results).slice(0, 400));
  ok(results.fly.moved && !results.fly.card, 'Fly only: camera flies, no card');
  ok(results.press.flash > 0 && !results.press.card && !results.press.moved, 'Press button: the flash fires from the spot, no card, no camera move');
  ok(await page.evaluate(() => document.querySelector('.hotspot-marker[data-id="hs_press"]')?.dataset.reaction === 'press'), 'press marker looks like a button');
  ok(results.detail.card && results.detail.cardText.includes('About detail'), 'Detail card opens on a real click');
  ok(results.image_detail.card && results.image_detail.layout === 'side', 'Image + detail: side card');
  ok(results.pulse_isolate.card && results.pulse_isolate.pulse, 'Scene Pulse: spotlight + card');
  ok(results.evidence.card && /Spatial evidence/i.test(results.evidence.cardText), 'Spatial Evidence card');
  ok(results.story_beat.card && results.story_beat.advanced.includes('hs_audio'), 'Story Beat opens, then moves on to the next hotspot');
  ok(results.audio.card, 'Audio focus: card');
  ok(results.link.links.some(u => u.includes('example.com/buy')), 'Open link opens the link');
  ok(results.overlay.overlay, 'Nested splat opens the 3D overlay');
  ok(results.custom.card && !results.custom.moved, 'Custom mix: card without flying (as set)');
  const audioPlayed = await page.evaluate(() => true);

  // 3. hover hotspot: its content shows while the pointer rests on it, stays while you move into the card
  const [hx, hy] = await box('hs_hover');
  await page.mouse.move(hx, hy); await page.waitForTimeout(400);
  const live = await page.evaluate(() => { const c = document.querySelector('.fumoca-hover-live'); return c && { op: +c.style.opacity, text: c.textContent, img: !!c.querySelector('img'), link: c.querySelector('a')?.href || '', rect: c.getBoundingClientRect().toJSON() }; });
  assert.ok(live && live.op === 1 && live.text.includes('Only on hover') && live.text.includes('R 1 299') && live.img, 'hover shows title, text, price and picture: ' + JSON.stringify(live));
  if (process.env.QA_SHOT) await page.screenshot({ path: process.env.QA_SHOT });
  assert.ok(live.link.includes('example.com/shop'), 'hover card carries the shop link');
  assert.ok(!(await page.evaluate(() => document.getElementById('hotspotInfoCard').classList.contains('visible'))), 'hover does not fly or open the big card');
  // move into the card: it stays (so its link can be clicked)
  await page.mouse.move(live.rect.x + 30, live.rect.y + live.rect.height - 20, { steps: 6 }); await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => +document.querySelector('.fumoca-hover-live').style.opacity), 1, 'card stays while the pointer is on it');
  await page.mouse.move(5, 5); await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => +document.querySelector('.fumoca-hover-live').style.opacity), 0, 'card goes when the pointer leaves');
  // a tap on a hover hotspot pins the same preview (phones)
  await humanClick('hs_hover');
  assert.equal(await page.evaluate(() => +document.querySelector('.fumoca-hover-live').style.opacity), 1, 'tap pins the preview');
  await page.mouse.click(5, 5); await page.waitForTimeout(400);

  // 4. hover + click: hover peeks, click goes all in
  const [bx, by] = await box('hs_both');
  await page.mouse.move(bx, by); await page.waitForTimeout(400);
  const bothText = await page.evaluate(() => { const c = document.querySelector('.fumoca-hover-live'); return c ? c.textContent.slice(0, 160) + ' op=' + c.style.opacity : 'no card'; });
  const topEl = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? (e.dataset?.id || e.id || String(e.className)) : null; }, [bx, by]);
  assert.ok(bothText.includes('Peek, then go in'), 'hover shows the preview: ' + bothText + ' | top=' + topEl);
  await page.evaluate(() => { window.__opened.length = 0; });
  await page.mouse.down(); await page.waitForTimeout(150); await page.mouse.up(); await page.waitForTimeout(600);
  assert.ok(await page.evaluate(() => window.__opened.some(o => o.id === 'hs_both')), 'click opens the full hotspot');
  assert.ok((await page.evaluate(() => window.__hover.map(h => h.id))).includes('hs_both'), 'hover is reported (visitor stats)');
  // the Video → 3D tab mounts in the real Studio
  await page.evaluate(() => document.querySelector('#leftTabs .ptab[data-tab="handoff"]').click());
  await page.waitForSelector('#tab-handoff #handoffSection', { timeout: 10000 });
  assert.ok(await page.isVisible('#tab-handoff #revealSection'), 'Video → 3D tab with the reveal section');
  assert.equal(await page.evaluate(() => typeof window.FumocaHandoffStudio?.getHandoff), 'function');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('hotspots-alive browser: all checks passed');
} finally {
  await browser?.close();
  server.close();
}
