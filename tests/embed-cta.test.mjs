import assert from 'node:assert/strict';
import { normalizeCta, whatsAppUrl, safeCtaHref, eventLimiter, EVENT_KINDS } from '../js/modules/embed-cta.js';
import { qrMatrix, rawCodewords, dataCodewords, qrSvg } from '../js/modules/qr-code.js';

// 1. buttons: WhatsApp and links, only safe ones get through
{
  const wa = normalizeCta({ kind: 'whatsapp', phone: '+27 82 123 4567', message: 'Hi, is the perfume in stock?', price: 'R499' });
  assert.equal(wa.href, 'https://wa.me/27821234567?text=Hi%2C%20is%20the%20perfume%20in%20stock%3F');
  assert.equal(wa.label, 'Order on WhatsApp'); assert.equal(wa.price, 'R499');
  assert.equal(whatsAppUrl('0027 82 123 4567'), 'https://wa.me/27821234567');
  assert.equal(whatsAppUrl('123'), '', 'too short');
  assert.equal(whatsAppUrl('082 123 4567'), '', 'local number without its country code');
  const link = normalizeCta({ kind: 'link', url: 'https://shop.example.co.za/p/1', label: 'Buy now' });
  assert.equal(link.href, 'https://shop.example.co.za/p/1');
  for (const bad of ['javascript:alert(1)', 'data:text/html,<b>', 'http://plain.example', ' vbscript:x', '//evil', '']) assert.equal(normalizeCta({ kind: 'link', url: bad }), null, 'rejected: ' + bad);
  assert.equal(safeCtaHref('mailto:sales@shop.co.za'), 'mailto:sales@shop.co.za');
  assert.equal(normalizeCta({ kind: 'link', url: 'https://a.co', label: '<img src=x onerror=1>Buy' }).label.includes('<'), false, 'no markup in labels');
  assert.equal(normalizeCta({ kind: 'nope', url: 'https://a.co' }), null);
  assert.equal(normalizeCta(null), null);
}

// 2. events: one per kind every few seconds, button taps always, a cap per visit
{
  let t = 0; const sent = [];
  const rec = eventLimiter((k) => sent.push(k), { now: () => t, gapMs: 4000, max: 5 });
  rec('interact'); rec('interact'); t = 5000; rec('interact'); rec('cta'); rec('cta'); rec('bogus'); rec('explode'); rec('engaged');
  assert.deepEqual(sent, ['interact', 'interact', 'cta', 'cta', 'explode'], 'rate limited and capped: ' + sent);
  assert.deepEqual(EVENT_KINDS, ['interact', 'explode', 'cta', 'engaged']);
}

// 3. QR: the capacity table matches the standard's codeword counts, sizes grow with length
{
  const EC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26];
  const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16];
  for (let v = 1; v <= 20; v++) assert.equal(dataCodewords(v) + EC[v] * BLOCKS[v], rawCodewords(v), 'version ' + v);
  const a = qrMatrix('https://fumoca.co.za');
  assert.equal(a.size, 25); assert.equal(a.version, 2);
  // finder patterns in three corners
  for (const [x, y] of [[0, 0], [a.size - 7, 0], [0, a.size - 7]]) { assert.ok(a.modules[y][x] && a.modules[y + 6][x + 6] && !a.modules[y + 1][x + 1] && a.modules[y + 3][x + 3], 'finder at ' + x + ',' + y); }
  assert.equal(qrMatrix('x'.repeat(200)).version, 10);
  assert.throws(() => qrMatrix('x'.repeat(2000)), /too long/);
  assert.match(qrSvg('hi'), /^<svg[^>]+viewBox="0 0 29 29"/);
}
console.log('embed-cta + qr: all tests passed');
