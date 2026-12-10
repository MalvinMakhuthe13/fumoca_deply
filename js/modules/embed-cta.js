/**
 * Embeds that sell: the button on a client's embed (Buy now, Book a test drive,
 * Order on WhatsApp…) and the interaction counts that prove the 3D works.
 * Shared by the embed player and Studio's embed settings. No AI.
 */

export const CTA_PRESETS = ['Buy now', 'Order on WhatsApp', 'Book a test drive', 'Enquire', 'Get a quote', 'Book a viewing', 'Shop this'];
export const EVENT_KINDS = ['interact', 'explode', 'cta', 'engaged'];

const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);

/** A WhatsApp chat link: digits only (with country code, no +), 8–15 long. */
export function whatsAppUrl(phone, message = '') {
  const digits = String(phone || '').replace(/\D/g, '').replace(/^00/, '');
  // international format only: a number starting with 0 is a local number (082…) without its country code
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return '';
  return `https://wa.me/${digits}${message ? '?text=' + encodeURIComponent(clean(message, 300)) : ''}`;
}

/** Only https links (and mailto) are allowed on a client's page. */
export function safeCtaHref(href) {
  try {
    const u = new URL(String(href || '').trim());
    if (u.protocol === 'https:') return u.href;
    if (u.protocol === 'mailto:' && /^[^@\s]+@[^@\s]+$/.test(decodeURIComponent(u.pathname))) return u.href;
  } catch (_) { /* not a URL */ }
  return '';
}

/**
 * The saved call to action → what the embed shows, or null.
 *   { kind: 'link' | 'whatsapp', label, url?, phone?, message?, price? }
 */
export function normalizeCta(cta) {
  if (!cta || typeof cta !== 'object') return null;
  const kind = cta.kind === 'whatsapp' ? 'whatsapp' : cta.kind === 'link' ? 'link' : null;
  if (!kind) return null;
  const href = kind === 'whatsapp' ? whatsAppUrl(cta.phone, cta.message) : safeCtaHref(cta.url);
  if (!href) return null;
  const label = clean(cta.label, 32) || (kind === 'whatsapp' ? 'Order on WhatsApp' : 'Buy now');
  const out = { kind, label, href, price: clean(cta.price, 24) };
  if (kind === 'whatsapp') { out.phone = String(cta.phone).replace(/\D/g, ''); out.message = clean(cta.message, 300); }
  else out.url = href;
  return out;
}

/**
 * Sends embed events (a visitor opened a part, exploded the product, tapped
 * the button, stayed 30 s) without flooding: one per kind every few seconds,
 * at most `max` per visit. `send(kind)` does the network call.
 */
export function eventLimiter(send, { gapMs = 4000, max = 40, now = () => Date.now() } = {}) {
  const last = new Map(); let sent = 0;
  return (kind) => {
    if (!EVENT_KINDS.includes(kind) || sent >= max) return false;
    const t = now();
    if (kind !== 'cta' && t - (last.get(kind) ?? -Infinity) < gapMs) return false;   // every button tap counts
    last.set(kind, t); sent++;
    try { send(kind); } catch (_) { /* never break the page for stats */ }
    return true;
  };
}

export default { CTA_PRESETS, EVENT_KINDS, whatsAppUrl, safeCtaHref, normalizeCta, eventLimiter };
