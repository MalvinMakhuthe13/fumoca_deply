// Real Studio (edit.html) in Chromium: load a 3DGS PLY, Fast Fill a sticker, Clone Stamp, undo, export.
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

const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'edit.html';
  if (path.includes('..')) { res.writeHead(400); res.end(); return; }
  try { const body = await readFile(new URL(path, root)); res.writeHead(200, { 'content-type': types[extname(path)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r)); const port = probe.address().port; await new Promise(r => probe.close(r));
server.listen(port, '127.0.0.1'); await new Promise(r => server.once('listening', r));

let browser;
try {
  const { buf, sticker, n } = makePly();
  const dir = await mkdtemp(join(tmpdir(), 'fumoca-repair-'));
  const file = join(dir, 'wall.ply'); await writeFile(file, buf);
  browser = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());      // offline: only our own files
  await page.goto(`http://127.0.0.1:${port}/edit.html`);
  await page.waitForFunction(() => window.S && document.getElementById('rpFill'), null, { timeout: 60000 });
  const repairIds = await page.evaluate(() => ['rpPatchTurn','rpPatchTurnVal','rpCopyTurn','rpCopyTurnVal'].map(id => [id, document.querySelectorAll('#'+id).length]));
  assert.ok(repairIds.every(([, count]) => count === 1), 'patch and copy controls have unique IDs: ' + JSON.stringify(repairIds));
  assert.equal(await page.locator('#rpPatchApply').count(), 1, 'patch preview has an apply action');
  assert.equal(await page.locator('#rpPatchCancel').count(), 1, 'patch preview has a cancel action');
  await page.setInputFiles('#fileInput', file);
  await page.waitForFunction((count) => window.S?.alive?.length === count, n, { timeout: 60000 });

  // select the sticker and Fast Fill
  await page.evaluate((from) => { const S = window.S; S.selected.fill(0); for (let i = from; i < S.alive.length; i++) S.selected[i] = 1; }, sticker);
  await page.evaluate(() => document.getElementById('rpFill').click());
  const st = await page.textContent('#rpStatus');
  assert.match(st, /Fast Fill: removed 500, rebuilt with/, st);
  const after = await page.evaluate(() => { const S = window.S; let live = 0, red = 0; for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) { live++; if (S.colors[i * 3 + 1] < 0.3) red++; } return { total: S.alive.length, live, red, sh: Object.keys(S.shCoefficients || {}).map(k => S.shCoefficients[k].length), rot: S.rotation.length, ids: S.documentModel?.gaussianIds?.length ?? null }; });
  assert.equal(after.red, 0, 'sticker gone');
  assert.ok(after.total > n, 'splats added');
  assert.ok(after.sh.every(l => l === after.total), 'every SH channel extended');
  assert.equal(after.rot, after.total * 4);
  if (after.ids != null) assert.equal(after.ids, after.total, 'document ids for every splat');

  // undo puts the sticker back; redo removes it again
  await page.evaluate(() => document.getElementById('undoBtn').click());
  const undone = await page.evaluate(() => { const S = window.S; let red = 0; for (let i = 0; i < S.alive.length; i++) if (S.alive[i] && S.colors[i * 3 + 1] < 0.3) red++; return { total: S.alive.length, red }; });
  assert.equal(undone.total, n, 'undo removes the added splats'); assert.equal(undone.red, 500, 'undo brings the sticker back');
  await page.evaluate(() => document.getElementById('redoBtn').click());
  assert.equal(await page.evaluate(() => window.S.alive.length), after.total, 'redo');

  // export: the PLY holds exactly the live splats (removed ones gone, new ones in)
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.evaluate(() => document.getElementById('exportPlyBtn').click())]);
  const out = await readFile(await dl.path());
  const count = +/element vertex (\d+)/.exec(out.subarray(0, 2000).toString('latin1'))[1];
  assert.equal(count, after.live, 'exported count = live splats');

  // clone stamp through the module API on the same state (the pointer part needs a GPU render)
  const stamp = await page.evaluate(async () => {
    const { cloneStamp } = await import('/js/modules/splat-repair.js');
    return cloneStamp(window.S, [0.6, 0.6, 0], [-0.6, -0.6, 0], 0.1);
  });
  assert.ok(stamp.copied > 30, 'stamped ' + JSON.stringify(stamp));
  assert.equal(await page.evaluate(() => typeof window.FumocaPickSplat), 'function', 'splat picker exposed for the stamp');

  const real = errors.filter(e => !/supabase|fetch|network|Failed to fetch|ERR_|Load failed|import|WebGL|GPU/i.test(e));
  assert.deepEqual(real, [], 'no page errors from the repair tools');
  console.log(`splat-repair studio browser: all checks passed (−500 sticker, ${after.total - n} added, export ${count} splats)`);
} finally {
  await browser?.close();
  server.close();
}
