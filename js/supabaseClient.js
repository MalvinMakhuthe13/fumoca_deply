import { runtimeConfig } from './runtime-config.js';
import { offlineClient } from './supabase-offline.js';
export { offlineClient };

const SUPABASE_URL     = runtimeConfig.supabaseUrl;
const SUPABASE_ANON_KEY= runtimeConfig.supabaseAnonKey;

const _isPlaceholder = !SUPABASE_URL || !SUPABASE_ANON_KEY
  || SUPABASE_URL.includes('YOUR_PROJECT')
  || SUPABASE_ANON_KEY.includes('YOUR_SUPABASE');

if (_isPlaceholder) {
  console.warn('[FUMOCA] Supabase credentials not configured. Check config.js has supabaseUrl and supabaseAnonKey set.');
}

/**
 * The Supabase library comes from a CDN. One CDN being slow or down used to
 * stop every page that imports this file from loading at all (feed, Studio,
 * the public viewer — even for local demos). Now: try a few CDNs, each with a
 * time limit, and if none answers, hand out an offline client so the page
 * still loads and anything that needs the database gets a clear error.
 */
export const SUPABASE_SOURCES = [
  'https://esm.sh/@supabase/supabase-js@2',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm',
  'https://unpkg.com/@supabase/supabase-js@2/dist/module/index.js?module',
];
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))]);

async function loadCreateClient() {
  const override = globalThis.FUMOCA_SUPABASE_MODULE;          // self-hosted copy, if a deployment has one
  const sources = override ? [override, ...SUPABASE_SOURCES] : SUPABASE_SOURCES;
  for (const url of sources) {
    try {
      const mod = await withTimeout(import(url), 8000);
      if (typeof mod?.createClient === 'function') return mod.createClient;
    } catch (e) {
      console.warn('[FUMOCA] Supabase library not available from', url, '—', e?.message || e);
    }
  }
  return null;
}

const createClient = await loadCreateClient();

export const supabase = createClient
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  })
  : offlineClient();

if (!createClient) console.error('[FUMOCA] Supabase could not be loaded from any CDN: running offline. Pages still load; sign-in and saving will not work until it can be reached.');

window.supabase = supabase;
window.FUMOCA_RUNTIME_CONFIG = runtimeConfig;
