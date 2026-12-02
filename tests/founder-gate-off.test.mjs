// Owner decision (3 Dec 2026): no founder restrictions until the owner says so.
// Studio, the founder page and Publish must be open to everyone, and the gate
// must not depend on an email list or the worker's /founder/me.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

let fetched = 0;
globalThis.fetch = async () => { fetched++; throw new Error('gate must not call the network while disabled'); };
globalThis.window = {
  location: { hostname: 'fumoca.co.za' },
  FUMOCA_FOUNDER_EMAILS: [],
  FUMOCA_CONFIG: { r2WorkerUrl: 'https://r2.example.workers.dev' },
  _fumocaSupabase: { auth: { getUser: async () => ({ data: { user: null } }) } },
};
const { default: Gate, FOUNDER_GATE_ENABLED } = await import('../js/modules/founder-gate.js');

assert.equal(FOUNDER_GATE_ENABLED, false, 'founder restrictions stay off until the owner turns them on');
const signedOut = await Gate.isFounder();
assert.equal(signedOut.ok, true, 'production Studio opens even when signed out and the email list is empty');
assert.equal(fetched, 0);

const publish = await readFile(new URL('../js/modules/publish-to-fumoca.js', import.meta.url), 'utf8');
assert.match(publish, /if \(!FOUNDER_GATE_ENABLED\) return \{ via: 'gate_disabled'/, 'Publish skips the founder check while it is off');
console.log('Founder restrictions are off: Studio and Publish are open, with no worker or email-list check.');
