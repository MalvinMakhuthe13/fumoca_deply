/**
 * When the Supabase library can't be loaded (CDN down or blocked), pages get
 * an offline client: they still load, calls resolve to { data, error } with a
 * clear error, and nothing throws. Run: node tests/supabase-offline.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { offlineClient } from '../js/supabase-offline.js';

const s = offlineClient();
assert.equal(s.offline, true);
const q = await s.from('nif_files').select('*').eq('id', 1).maybeSingle();
assert.equal(q.data, null); assert.equal(q.error.code, 'FUMOCA_OFFLINE');
const ins = await s.from('nif_variants').insert({ a: 1 });
assert.equal(ins.error.code, 'FUMOCA_OFFLINE', 'writes report the error instead of throwing');
const { data: { session } } = await s.auth.getSession();
assert.equal(session, null, 'signed out, without throwing on destructuring');
const { data: { subscription } } = s.auth.onAuthStateChange(() => {});
subscription.unsubscribe();
const up = await s.storage.from('bucket').upload('a/b', new Uint8Array(1));
assert.equal(up.error.code, 'FUMOCA_OFFLINE');
let caught = null; await s.from('x').select().then(() => { throw new Error('x'); }).catch(e => { caught = e; });
assert.equal(caught?.message, 'x', 'then/catch chain like a real promise');
assert.equal((await s.rpc('fn', {})).error.code, 'FUMOCA_OFFLINE');
assert.equal((await s.auth.signInWithPassword({})).error.code, 'FUMOCA_OFFLINE');

// supabaseClient.js never imports the library statically (that made one CDN a single point of failure)
const src = readFileSync(new URL('../js/supabaseClient.js', import.meta.url), 'utf8');
assert.ok(!/^import\s+\{[^}]*createClient[^}]*\}\s+from\s+['"]https?:/m.test(src), 'no static CDN import');
assert.ok(/SUPABASE_SOURCES = \[/.test(src) && (src.match(/https:\/\//g) || []).length >= 3, 'more than one CDN to try');
// nor does the viewer import the legacy renderer statically
const viewer = readFileSync(new URL('../js/modules/viewer.js', import.meta.url), 'utf8');
assert.ok(!/^import[^\n]+from\s+['"]https?:/m.test(viewer), 'viewer has no static CDN imports');
console.log('supabase offline: all checks passed');
