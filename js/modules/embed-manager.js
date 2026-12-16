/**
 * FUMOCA Embed Manager v61
 * ═══════════════════════════════════════════════════════════════════
 * Lets dealerships, restaurants, and brands embed any published
 * Fumoca experience directly into their own website with one
 * copy-paste iframe snippet.
 *
 * Features:
 *   - Unique embed token per splat (stored in embeds table)
 *   - Configurable: theme, autoplay, hotspot visibility, tour auto-start
 *   - CORS origin whitelist per embed
 *   - View count tracking per embed token
 *   - Copy-paste iframe snippet generator
 *   - QR code deep link generator for physical placements
 * ═══════════════════════════════════════════════════════════════════
 */

import { qrDataUrl, qrSvg } from './qr-code.js';
import { normalizeCta, CTA_PRESETS } from './embed-cta.js';

const escAttr = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const FumocaEmbedManager = (() => {

  // ── Create or fetch embed token for a splat ───────────────────────
  async function getOrCreateEmbed(splatRecord, config = {}) {
    const sb = window._fumocaSupabase;
    if (!sb || !splatRecord?.id) return null;

    // Check if one already exists
    const { data: existing } = await sb.from('embeds')
      .select('*')
      .eq('splat_id', splatRecord.id)
      .maybeSingle();

    if (existing) return existing;

    // Create new
    const { data: created, error } = await sb.from('embeds').insert({
      splat_id:       splatRecord.id,
      label:          config.label || `${splatRecord.title || 'Splat'} embed`,
      allowed_origins: config.allowedOrigins || [],
      embed_config:   {
        theme:          config.theme      || 'dark',
        autoplay:       config.autoplay   ?? true,
        show_hotspots:  config.hotspots   ?? true,
        show_tour_btn:  config.tourBtn    ?? true,
        show_branding:  config.branding   ?? true,
        bg_color:       config.bgColor    || '#05070b',
      },
    }).select().single();

    if (error) { console.error('[Embed] Create failed:', error); return null; }

    // Save token back to splat record for quick access
    await sb.from('nif_files').update({ embed_token: created.token }).eq('id', splatRecord.id);

    return created;
  }

  // ── Generate iframe snippet ───────────────────────────────────────
  /** The embed link: by token when there is an embed row, else straight from the scene's id. */
  function embedUrl(embed, splatRecord, base = location.origin) {
    if (embed?.token) return `${base}/embed/player.html?token=${embed.token}`;
    if (splatRecord?.id) return `${base}/embed/player.html?splatId=${encodeURIComponent(splatRecord.id)}`;
    return '';
  }
  function generateIframeSnippet(embed, splatRecord, options = {}) {
    const base  = options.baseUrl || location.origin;
    const url   = embedUrl(embed, splatRecord, base);
    if (!url) return '';
    const w     = options.width  || '100%';
    const h     = options.height || '520px';
    const title = escAttr(splatRecord?.title || 'Fumoca 3D Experience').replace(/--/g, '—');

    return `<!-- Fumoca 3D Experience: ${title} -->
<iframe
  src="${url}"
  width="${w}"
  height="${h}"
  style="border:none;border-radius:16px;overflow:hidden;"
  title="${title}"
  allow="autoplay;fullscreen;xr-spatial-tracking"
  loading="lazy"
></iframe>
<!-- Powered by FUMOCA — fumoca.co.za -->`;
  }

  // ── Generate QR code data URL for the embed URL ───────────────────
  async function generateQRDataUrl(embed, baseUrl, splatRecord = null) {
    const url = embedUrl(embed, splatRecord, baseUrl || location.origin);
    // made here: no outside QR service (Google's chart QR is switched off) and the link isn't sent anywhere
    return { qrUrl: qrDataUrl(url, { px: 6 }), qrSvg: qrSvg(url), targetUrl: url };
  }

  // ── Track embed view (called from embed/viewer.html) ──────────────
  async function trackEmbedView(token) {
    const sb = window._fumocaSupabase;
    if (!sb || !token) return;
    await sb.rpc('increment_embed_view', { p_token: token }).then((r) => { if (r?.error) throw r.error; }).catch(() => {
      // Fallback if RPC not available
      sb.from('embeds').select('view_count').eq('token', token).single()
        .then(({ data }) => {
          if (data) sb.from('embeds').update({ view_count: (data.view_count||0)+1 }).eq('token', token);
        });
    });
  }

  // ── Build embed management UI ─────────────────────────────────────
  async function buildEmbedUI(containerId, splatRecord) {
    const container = document.getElementById(containerId);
    if (!container || !splatRecord?.id) return;

    const sb     = window._fumocaSupabase;
    // Studio scenes live in `splats`; the embeds table only takes the older NIF files, so making a
    // token can fail. The embed then works straight from the scene's id (same player, same viewer).
    const embed  = await getOrCreateEmbed(splatRecord).catch(() => null);
    const snippet = generateIframeSnippet(embed, splatRecord);
    const { qrUrl, qrSvg: svg, targetUrl } = await generateQRDataUrl(embed, null, splatRecord);
    const metaCta = splatRecord?.meta?.present?.embedCta || splatRecord?.metadata?.present?.embedCta || window._fumocaEmbedCta;
    const cta = normalizeCta(embed?.embed_config?.cta || metaCta) || null;
    const visibility = splatRecord?.visibility || splatRecord?.meta?.visibility;
    const isPrivate = visibility && visibility !== 'public';

    container.innerHTML = `
      <div class="embed-section">
        <div class="sec-label">Embed code (paste into the client's website)</div>
        <textarea id="embedSnippet" readonly
          style="width:100%;height:100px;background:rgba(0,0,0,.4);border:1px solid rgba(255,255,255,.1);
                 border-radius:10px;padding:10px;color:#c8ff00;font:12px monospace;resize:vertical;"></textarea>
        <button type="button" id="emCopy" class="ac-btn lime full" style="margin-top:6px;">📋 Copy embed code</button>
        <div style="font-size:11px;margin-top:6px;color:${isPrivate ? '#ffb347' : 'rgba(255,255,255,.55)'}">${isPrivate ? '⚠ This scene is private: publish it as public so it shows on other websites.' : 'Works on any website (WordPress, Wix, Shopify, Squarespace: paste it into an HTML / embed block).'}</div>
      </div>
      <div class="embed-section" style="margin-top:12px;">
        <div class="sec-label">🛒 Button on the embed (what visitors do next)</div>
        <div style="font-size:11px;color:rgba(255,255,255,.55);margin:4px 0 6px">After playing with the product, visitors get one clear button: buy, book or chat. Taps are counted below.</div>
        <select id="emCtaKind" class="ac-select" style="width:100%">
          <option value="">No button</option><option value="link">Open a link (shop, booking page)</option><option value="whatsapp">Chat on WhatsApp</option>
        </select>
        <div id="emCtaRows" style="margin-top:6px;display:grid;gap:6px">
          <div style="display:flex;gap:6px"><input id="emCtaLabel" class="ac-input" list="emCtaPresets" placeholder="Button text" maxlength="32" style="flex:2;padding:6px 8px"><input id="emCtaPrice" class="ac-input" placeholder="Price (optional)" maxlength="24" style="flex:1;padding:6px 8px"></div>
          <datalist id="emCtaPresets">${CTA_PRESETS.map(p => `<option value="${escAttr(p)}">`).join('')}</datalist>
          <input id="emCtaUrl" class="ac-input" placeholder="https://client-shop.co.za/product" style="padding:6px 8px">
          <input id="emCtaPhone" class="ac-input" placeholder="WhatsApp number with country code, e.g. 27821234567" style="padding:6px 8px">
          <input id="emCtaMsg" class="ac-input" placeholder="First message, e.g. Hi, I saw the 3D … is it in stock?" maxlength="300" style="padding:6px 8px">
          <div id="emCtaPreview" style="display:flex;justify-content:flex-end"></div>
          <button type="button" id="emCtaSave" class="ac-btn lime full">Save button</button>
          <div id="emCtaMsgOut" style="font-size:11px;color:rgba(255,255,255,.6)"></div>
        </div>
      </div>
      <div class="embed-section" style="margin-top:12px;">
        <div class="sec-label">QR code (shop window, flyer, packaging)</div>
        <img id="emQr" alt="QR code for this experience" style="width:150px;height:150px;border-radius:10px;display:block;margin:8px 0;background:#fff;image-rendering:pixelated">
        <div id="emLink" style="font-size:11px;color:rgba(255,255,255,.4);word-break:break-all;"></div>
        <div style="display:flex;gap:6px;margin-top:6px">
          <button type="button" id="emCopyLink" class="ac-btn" style="flex:1">⎘ Copy link</button>
          <button type="button" id="emQrSvg" class="ac-btn" style="flex:1">⬇ QR for print (SVG)</button>
        </div>
      </div>
      <div class="embed-section" style="margin-top:12px;">
        <div class="sec-label">📈 What visitors did</div>
        <div id="emStats" style="font-size:13px;color:rgba(255,255,255,.75);line-height:1.7"></div>
      </div>`;
    const $ = (id) => container.querySelector('#' + id);
    $('embedSnippet').value = snippet;
    $('emQr').src = qrUrl;
    $('emLink').textContent = targetUrl;
    $('emCopy').addEventListener('click', copySnippet);
    $('emCopyLink').addEventListener('click', () => copyLink(targetUrl));
    $('emQrSvg').addEventListener('click', () => {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      a.download = `${(splatRecord.title || 'fumoca').replace(/[^\w-]+/g, '-')}-qr.svg`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });

    // call to action
    const fill = (c) => {
      $('emCtaKind').value = c?.kind || '';
      $('emCtaLabel').value = c?.label || ''; $('emCtaPrice').value = c?.price || '';
      $('emCtaUrl').value = c?.url || ''; $('emCtaPhone').value = c?.phone || ''; $('emCtaMsg').value = c?.message || '';
    };
    const read = () => ({ kind: $('emCtaKind').value, label: $('emCtaLabel').value, price: $('emCtaPrice').value, url: $('emCtaUrl').value, phone: $('emCtaPhone').value, message: $('emCtaMsg').value });
    const sync = () => {
      const k = $('emCtaKind').value;
      $('emCtaRows').style.display = k ? 'grid' : 'none';
      $('emCtaUrl').style.display = k === 'link' ? '' : 'none';
      $('emCtaPhone').style.display = $('emCtaMsg').style.display = k === 'whatsapp' ? '' : 'none';
      const c = normalizeCta(read()), pv = $('emCtaPreview'); pv.replaceChildren();
      if (c) {
        const b = document.createElement('span');
        b.style.cssText = `display:inline-flex;gap:8px;padding:9px 14px;border-radius:999px;font:800 13px system-ui;background:${c.kind === 'whatsapp' ? '#25d366' : '#c8ff00'};color:${c.kind === 'whatsapp' ? '#fff' : '#0b0d10'}`;
        b.textContent = c.label + (c.price ? '  ·  ' + c.price : '');
        pv.appendChild(b);
      }
      $('emCtaMsgOut').textContent = k && !c ? (k === 'whatsapp' ? 'Enter the WhatsApp number with its country code (e.g. 27…).' : 'Enter the full link, starting with https://') : '';
    };
    fill(cta); sync();
    ['emCtaKind', 'emCtaLabel', 'emCtaPrice', 'emCtaUrl', 'emCtaPhone', 'emCtaMsg'].forEach(id => $(id).addEventListener('input', sync));
    $('emCtaKind').addEventListener('change', sync);
    $('emCtaSave').addEventListener('click', async () => {
      const raw = read(), c = raw.kind ? normalizeCta(raw) : null;
      if (raw.kind && !c) { sync(); return; }
      if (embed?.id) {
        const next = { ...(embed.embed_config || {}), cta: c };
        if (!c) delete next.cta;
        const { error } = await sb.from('embeds').update({ embed_config: next, updated_at: new Date().toISOString() }).eq('id', embed.id);
        if (error) { $('emCtaMsgOut').textContent = 'Could not save: ' + (error.message || error); return; }
        embed.embed_config = next;
      }
      // also kept with the scene itself (the embed reads it from there when it has no token)
      window._fumocaEmbedCta = c;
      window.dispatchEvent(new CustomEvent('fumoca:embedCtaChange'));
      $('emCtaMsgOut').textContent = c ? '✓ Saved. The button shows on the embed now.' : '✓ Button removed.';
      _toast(c ? '🛒 Button saved' : 'Button removed');
    });

    // what visitors did (needs supabase_migration_embed_events.sql for the interaction counts)
    const stats = $('emStats');
    const row = (k, v) => { const d = document.createElement('div'); d.textContent = `${k}: `; const b = document.createElement('strong'); b.textContent = Number(v || 0).toLocaleString(); d.appendChild(b); return d; };
    try {
      if (!embed?.token) throw new Error('no token');
      const { data, error } = await sb.rpc('embed_stats', { p_token: embed.token });
      if (error || !data?.[0]) throw error || new Error('no stats');
      const s0 = data[0];
      stats.replaceChildren(row('Views', s0.views), row('Played with the product', s0.interactions), row('Exploded view', s0.explodes),
        row('Stayed 30 s+', s0.engaged), row('Tapped the button', s0.cta_clicks));
      if (s0.views) { const r = document.createElement('div'); r.style.color = '#c8ff00'; r.textContent = `${Math.round((s0.cta_clicks / s0.views) * 1000) / 10}% of viewers tapped the button`; stats.appendChild(r); }
    } catch (_) {
      stats.replaceChildren(row('Views', embed?.view_count));
      const n = document.createElement('div'); n.style.cssText = 'font-size:11px;color:rgba(255,255,255,.45)'; n.textContent = embed?.token ? 'Interaction and button counts appear once the embed-events database update is applied.' : 'Visitor counts for embeds need the embeds-table update (it only accepts older files today).'; stats.appendChild(n);
    }
  }

  function copySnippet() {
    const el = document.getElementById('embedSnippet');
    if (el) { el.select(); navigator.clipboard?.writeText(el.value) || document.execCommand('copy'); }
    _toast('📋 Iframe code copied!');
  }

  function copyLink(url) {
    navigator.clipboard?.writeText(url).catch(() => {});
    _toast('⎘ Link copied!');
  }

  function _toast(msg) {
    const t = document.createElement('div');
    t.textContent = msg;
    t.style.cssText = 'position:fixed;bottom:80px;left:50%;transform:translateX(-50%);background:rgba(200,255,0,.18);border:1px solid rgba(200,255,0,.35);color:#c8ff00;padding:8px 18px;border-radius:999px;font-size:12px;font-weight:700;z-index:9999;pointer-events:none;';
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2200);
  }

  // ── Public API ────────────────────────────────────────────────────
  return {
    getOrCreateEmbed,
    generateIframeSnippet,
    embedUrl,
    generateQRDataUrl,
    trackEmbedView,
    buildEmbedUI,
    copySnippet,
    copyLink,
  };

})();

window.FumocaEmbedManager = FumocaEmbedManager;
export default FumocaEmbedManager;
