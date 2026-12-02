// Studio on fumoca.co.za refused every account: nothing set
// FUMOCA_FOUNDER_EMAILS. The gate now asks the R2 worker's /founder/me (the
// same FUMOCA_FOUNDER_IDS check that guards Publish) and only falls back to
// the email list when the worker cannot answer.
import assert from 'node:assert/strict';

const calls = [];
let reply = { status: 200, body: { ok: true, reason: 'founder' } };
globalThis.window = {
  location: { hostname: 'fumoca.co.za' },
  FUMOCA_CONFIG: { r2WorkerUrl: 'https://r2.example.workers.dev/' },
  _fumocaSupabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: 'u1', email: 'Founder@Example.com' } } }),
      getSession: async () => ({ data: { session: { access_token: 'tok' } } }),
    },
  },
};
globalThis.fetch = async (url, init) => {
  calls.push({ url, auth: init?.headers?.Authorization });
  if (reply === 'offline') throw new TypeError('Failed to fetch');
  return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, json: async () => reply.body };
};
const { default: Gate } = await import('../js/modules/founder-gate.js');

// Founder per worker, with no email list configured anywhere.
let r = await Gate.isFounder();
assert.equal(r.ok, true, 'worker-confirmed founder opens Studio without an email list');
assert.equal(calls.at(-1).url, 'https://r2.example.workers.dev/founder/me');
assert.equal(calls.at(-1).auth, 'Bearer tok');

// Worker says no: final, even if the email is on the fallback list.
window.FUMOCA_FOUNDER_EMAILS = ['founder@example.com'];
reply = { status: 403, body: { ok: false, reason: 'not_founder' } };
r = await Gate.isFounder();
assert.equal(r.ok, false);
assert.equal(r.reason, 'not_founder');

// Worker unreachable or without the route: fall back to the email list.
reply = 'offline';
r = await Gate.isFounder();
assert.equal(r.ok, true, 'offline worker falls back to the email allowlist');
reply = { status: 404, body: { error: 'Not found' } };
window.FUMOCA_FOUNDER_EMAILS = [];
r = await Gate.isFounder();
assert.equal(r.ok, false);
assert.equal(r.reason, 'allowlist_empty');

// Signed out: no worker call.
const before = calls.length;
window._fumocaSupabase.auth.getUser = async () => ({ data: { user: null } });
r = await Gate.isFounder();
assert.equal(r.reason, 'unauthenticated');
assert.equal(calls.length, before);

// Preview hosts stay open.
window.location.hostname = 'x.fumoca-deply.pages.dev';
assert.equal((await Gate.isFounder()).ok, true);
console.log('Founder gate: worker /founder/me decides on production; email list only when the worker cannot answer.');
