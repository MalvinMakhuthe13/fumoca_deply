/**
 * Founder-only gate for Studio and admin.
 *
 * PR preview deployments on the FUMOCA Pages project are intentionally open
 * for anonymous feature testing. This is a client-side preview convenience,
 * not an authorization boundary for private data or cloud publishing.
 *
 * Production and all non-preview hosts require a signed-in founder. The R2
 * worker is the source of truth: GET /founder/me validates the Supabase token
 * and checks the user id against its FUMOCA_FOUNDER_IDS secret (the same check
 * that guards Publish). FUMOCA_FOUNDER_EMAILS is only a fallback for when the
 * worker cannot be reached. Before this, nothing set that email list, so
 * Studio on fumoca.co.za refused every account.
 */
const FumocaFounderGate = (() => {
  function isPreviewTestingHost() {
    const hostname = window.location?.hostname?.toLowerCase() || '';
    // Keep local development and PR preview deployments open during testing.
    // Re-enable founder restrictions only after the manual workflow is accepted.
    return hostname === 'localhost'
      || hostname === '127.0.0.1'
      || hostname === '[::1]'
      || hostname.endsWith('.fumoca-deply.pages.dev');
  }

  function allowlist() {
    const fromWindow = window.FUMOCA_FOUNDER_EMAILS;
    if (Array.isArray(fromWindow) && fromWindow.length) {
      return fromWindow.map(e => String(e).toLowerCase());
    }
    return [];
  }

  async function currentUser() {
    const sb = window._fumocaSupabase || window.supabase;
    if (!sb?.auth?.getUser) return null;
    const { data } = await sb.auth.getUser();
    return data?.user || null;
  }

  function workerUrl() {
    const config = window.FUMOCA_RUNTIME_CONFIG || window.FUMOCA_CONFIG || {};
    return String(config.r2WorkerUrl || '').replace(/\/$/, '');
  }

  /** @returns {Promise<{ok:boolean, reason:string}|null>} null = worker unavailable */
  async function serverFounderCheck() {
    const worker = workerUrl();
    const sb = window._fumocaSupabase || window.supabase;
    if (!worker || !sb?.auth?.getSession || typeof fetch !== 'function') return null;
    let token = '';
    try { token = (await sb.auth.getSession())?.data?.session?.access_token || ''; } catch (_) {}
    if (!token) return null;
    try {
      const res = await fetch(worker + '/founder/me', { headers: { Authorization: 'Bearer ' + token } });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.ok === true) return { ok: true, reason: 'founder' };
      // A definite answer from the worker is final; anything else falls back.
      if (res.status === 401 || res.status === 403) return { ok: false, reason: body.reason || 'not_founder' };
      return null;
    } catch (_) {
      return null;
    }
  }

  async function isFounder() {
    // Preview-only bypass must happen before Supabase user lookup so anonymous
    // testers can use Studio. This does not change worker-side publish checks.
    if (isPreviewTestingHost()) {
      return { ok: true, reason: 'preview_testing', email: null };
    }

    const user = await currentUser();
    if (!user) return { ok: false, reason: 'unauthenticated' };
    const email = (user.email || '').toLowerCase();

    const server = await serverFounderCheck();
    if (server) return { ...server, email };

    const list = allowlist();
    if (!list.length) return { ok: false, reason: 'allowlist_empty' };
    const ok = list.includes(email);
    return { ok, reason: ok ? 'founder' : 'not_founder', email };
  }

  async function requireFounder(redirectTo = 'login.html') {
    const result = await isFounder();
    if (!result.ok && typeof document !== 'undefined') {
      const wall = document.createElement('div');
      wall.id = 'founderWall';
      wall.style.cssText = 'position:fixed;inset:0;background:#0b0d12;color:#f4f6f8;z-index:9999;display:flex;align-items:center;justify-content:center;font:16px system-ui;text-align:center;padding:24px;';
      wall.innerHTML = `<div><h1>Founder access only</h1><p>${result.reason === 'unauthenticated' ? 'Sign in with the founder account.' : 'This account cannot open Studio.'}</p><p><a href="${redirectTo}" style="color:#c8ff00;">Sign in</a></p></div>`;
      document.body.appendChild(wall);
    }
    return result;
  }

  return { isFounder, requireFounder, allowlist, serverFounderCheck };
})();

if (typeof window !== 'undefined') window.FumocaFounderGate = FumocaFounderGate;
export default FumocaFounderGate;
