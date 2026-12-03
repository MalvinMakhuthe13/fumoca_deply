import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const camera = await readFile(new URL('../js/modules/camera-paths.js', import.meta.url), 'utf8');
assert.match(camera, /escapeHtml\(b\.name \|\| 'Angle '/, 'persisted camera bookmark names must be escaped');
assert.match(camera, /data-go="\$\{escapeHtml\(b\.id\)\}"/, 'bookmark IDs must be escaped in HTML attributes');
assert.match(camera, /data-del="\$\{escapeHtml\(b\.id\)\}"/, 'delete IDs must be escaped in HTML attributes');

const timeline = await readFile(new URL('../js/modules/studio-timeline.js', import.meta.url), 'utf8');
// Camera Director timeline (3 Dec 2026): persisted view names and ids are
// escaped by esc() before any innerHTML; times are numeric.
const escSource = timeline.match(/const esc = value => String\(value \?\? ''\)\.replace\(\/\[&<>"'\]\/g, ch => \(\{\s*'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'\s*\}\[ch\]\)\);/);
assert.ok(escSource, 'timeline must define esc() covering & < > " \'');
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[ch]));
assert.equal(esc('<img src=x onerror=alert(1)>"\''), '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;');
assert.match(timeline, /const title=esc\(item\.step_label\|\|'Camera view '\+\(index\+1\)\)/, 'persisted camera view names must be escaped');
assert.match(timeline, /const id=esc\(item\.id\|\|index\)/, 'camera view ids must be escaped in attributes');
assert.match(timeline, /value="\$\{esc\(item\.step_label\|\|'Camera view'\)\}"/, 'inspector name field must be escaped');
assert.doesNotMatch(timeline, /\$\{item\.step_label/, 'no raw camera view name may reach HTML');
assert.match(timeline, /timeLabel\(item\.time_offset\)/, 'times are formatted numerically');

const player = await readFile(new URL('../sdk/fumoc-player.js', import.meta.url), 'utf8');
const start = player.indexOf('_setStatus(msg,pct){');
const end = player.indexOf('_hideOverlay(){', start);
assert.ok(start >= 0 && end > start, 'FUMOC status renderer must exist');
const status = player.slice(start, end);
assert.match(status, /message\.textContent=String\(msg \?\? ''\)/, 'SDK status messages must be rendered as text');
assert.match(status, /replaceChildren\(\.\.\.nodes\)/, 'SDK status renderer must use DOM nodes');
assert.doesNotMatch(status, /innerHTML/, 'SDK status renderer must not interpret messages as HTML');
assert.match(status, /Math\.max\(0,Math\.min\(100,numeric\)\)/, 'progress width must be clamped to 0–100%');
console.log('Camera path, timeline and SDK status injection guards passed.');
