import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');

/** Extract executable JavaScript from an HTML document and strip comments. */
function executableJsFromHtml(html) {
  const scripts = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[0].slice(0, m[0].indexOf('>'));
    if (/\bsrc\s*=/.test(attrs)) continue;
    scripts.push(m[1]);
  }
  return scripts.join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function mockSb(resolver) {
  const calls = [];
  const sb = {
    from(table) {
      const call = { table };
      calls.push(call);
      const query = {
        update(payload) { call.payload = payload; return query; },
        eq(column, value) { call.filter = [column, value]; return query; },
        select(columns) { call.select = columns; return query; },
        maybeSingle() { return Promise.resolve(resolver(call)); },
      };
      return query;
    },
  };
  return { sb, calls };
}

test('notifications reads canonical NIF jobs and optionally includes legacy queue', async () => {
  const source = await read('js/modules/notifications.js');
  assert.match(source, /from\('reconstruction_jobs'\)/);
  assert.match(source, /raw_r2_key|capture_mode|NIF job query failed/);
  assert.match(source, /from\('processing_jobs'\)/);
  assert.match(source, /Legacy pipeline/);
  assert.match(source, /Promise\.all/);
});

test('notification content is built with textContent, not untrusted HTML interpolation', async () => {
  const source = await read('js/modules/notifications.js');
  assert.match(source, /node\.textContent =/);
  assert.match(source, /wrap\.replaceChildren\(\)/);
  assert.doesNotMatch(source, /wrap\.innerHTML\s*=\s*jobs\.map/);
});

test('motion states read both metadata shapes and separate NIF from legacy persistence', async () => {
  const uiSource = await read('js/modules/motion-states.js');
  const persistSource = await read('js/modules/motion-state-persistence.js');
  assert.match(uiSource, /record\?\.meta\?\.motion_states \?\? record\?\.metadata\?\.motion_states/);
  assert.match(uiSource, /resolveMotionStateAssetKind/);
  assert.match(uiSource, /motionStateSaveFailed/);
  assert.match(uiSource, /from '\.\/motion-state-persistence\.js'/);
  assert.match(persistSource, /from\('nif_files'\)/);
  assert.match(persistSource, /from\('splats'\)/);
  assert.match(persistSource, /NIF motion-state persistence failed/);
  assert.match(persistSource, /Legacy motion-state persistence failed/);
  assert.doesNotMatch(persistSource, /checking legacy compatibility/);
  assert.doesNotMatch(persistSource, /from ['"]\.\.\/r2Client/);
  assert.doesNotMatch(persistSource, /https:\/\//);
});

test('NIF and legacy asset URL shapes are preserved when loading motion states', async () => {
  const source = await read('js/modules/motion-states.js');
  assert.match(source, /r2\.publicUrl\('nif-files', record\.r2_key\)/);
  assert.match(source, /record\?\.splat_url/);
});

test('feed social actions target NIF likes and report failed writes', async () => {
  const source = await read('js/modules/feed.js');
  assert.match(source, /from\('nif_likes'\)/);
  assert.match(source, /Could not save your like/);
  assert.match(source, /if \(result\.error\) throw result\.error/);
  assert.doesNotMatch(source, /from\('likes'\)/);
  assert.doesNotMatch(source, /eq\('nif_file_id'/);
});

test('feed deletion uses known R2 keys and the real reconstruction job key', async () => {
  const source = await read('js/modules/feed.js');
  assert.match(source, /post\.r2_key/);
  assert.match(source, /post\.meta\?\.source_capture\?\.r2_key/);
  assert.match(source, /post\.meta\?\.thumbnail_r2_key/);
  assert.match(source, /select\('id,raw_r2_key'\)/);
  assert.match(source, /bucket: 'nif-videos'/);
});

test('preflight resolves canonical NIF rows and legacy rows explicitly', async () => {
  const source = await read('preflight.html');
  assert.match(source, /from\('nif_files'\)/);
  assert.match(source, /r2\.publicUrl\('nif-files', data\.r2_key\)/);
  assert.match(source, /from\('reconstruction_jobs'\)/);
  assert.match(source, /from\('splats'\)/);
  assert.match(source, /_assetKind: 'nif'/);
  assert.match(source, /_assetKind: 'legacy'/);
  assert.match(source, /_representation/);
  assert.match(source, /isGaussianRepresentation/);
});

test('preflight passes the resolved asset URL to reachability, viewer and cache checks', async () => {
  const source = await read('preflight.html');
  assert.match(source, /const splatUrl = row\._displayUrl/);
  assert.match(source, /probeViewer\(id, splatUrl\)/);
  assert.match(source, /probeParams\.set\('file', artifactUrl\)/);
  assert.match(source, /const urls = \[splatUrl, thumbnailUrl\]/);
});

test('profile opens NIF assets through the shared R2 resolver', async () => {
  const source = await read('js/modules/profile.js');
  assert.match(source, /row\?\.r2_key \? r2\.publicUrl\('nif-files', row\.r2_key\)/);
  assert.match(source, /r2_key: row\.r2_key/);
  assert.match(source, /meta: row\.meta/);
  assert.match(source, /from\('nif_files'\)/);
});

test('profile deletion removes canonical output/source/thumbnail keys from correct buckets', async () => {
  const source = await read('js/modules/profile.js');
  assert.match(source, /item\.r2_key\)[\s\S]*?bucket: 'nif-files'/);
  assert.match(source, /item\.meta\?\.source_capture\?\.r2_key/);
  assert.match(source, /rawVideoKey/);
  assert.match(source, /bucket: 'nif-videos', path: rawVideoKey/);
});

test('Ad Studio queries NIF and legacy assets without falsely baking unsupported formats', async () => {
  const source = await read('ad-studio.html');
  assert.match(source, /from\('nif_files'\)/);
  assert.match(source, /from\('splats'\)/);
  assert.match(source, /_rawSplatUrl/);
  assert.match(source, /current encoder accepts raw/);
  assert.match(source, /e\.source !== iframe\.contentWindow/);
  assert.match(source, /e\.origin !== location\.origin/);
  assert.doesNotMatch(source, /postMessage\([^;]*,\s*['"]\*['"]\s*\)/);
});

test('viewer provides a same-origin Ad Studio bridge for load, camera and bake commands', async () => {
  const source = await read('viewer.html');
  assert.match(source, /Ad Studio bridge: explicit same-origin protocol/);
  assert.match(source, /bootParams\.get\('embed'\) !== 'ad-studio'/);
  assert.match(source, /event\.source !== window\.parent/);
  assert.match(source, /event\.origin !== trustedOrigin/);
  assert.match(source, /fumoca:recordLoaded/);
  assert.match(source, /type === 'loadSplat'/);
  assert.match(source, /type === 'adBakeFrame'/);
  assert.match(source, /cameraState/);
});

test('vehicle multi-camera captures use the NIF video bucket and are not queued to unsupported processing', async () => {
  const source = await read('capture-vehicle.html');
  const executable = executableJsFromHtml(source);
  assert.match(source, /r2\.from\('nif-videos'\)\.upload/);
  assert.match(source, /from\('reconstruction_jobs'\)\.insert/);
  assert.match(source, /status: 'staged'/);
  assert.match(source, /staged_only: true/);
  assert.match(source, /worker_compatible: false/);
  assert.match(source, /capture_asset_keys: uploadedKeys/);
  assert.doesNotMatch(executable, /from\('processing_jobs'\)/);
  // Obsolete r2.upload() must be absent from executable code (comment mentions are allowed).
  assert.doesNotMatch(executable, /r2\.upload\(/);
  assert.doesNotMatch(executable, /Processing will begin shortly/);
});

test('staged capture status and its explanation are visible in notifications', async () => {
  const source = await read('js/modules/notifications.js');
  assert.match(source, /raw === 'staged'/);
  assert.match(source, /job\.meta\?\.status_message/);
});

test('motion-state persistence writes confirmed NIF records only to nif_files', async () => {
  const { persistMotionStates } = await import('../js/modules/motion-state-persistence.js');
  const { sb, calls } = mockSb(() => ({ data: { id: 'nif-1' }, error: null }));
  const record = { id: 'nif-1', _assetKind: 'nif', meta: { title: 'NIF asset', keep: true } };
  const result = await persistMotionStates(record, [{ id: 'moment-1' }], sb);
  assert.equal(result.assetKind, 'nif');
  assert.deepEqual(calls.map(c => c.table), ['nif_files']);
  assert.equal(calls[0].payload.meta.title, 'NIF asset');
  assert.equal(calls[0].payload.meta.keep, true);
  assert.equal(calls[0].payload.meta.motion_states[0].id, 'moment-1');
  assert.equal(record.meta.motion_states[0].id, 'moment-1');
});

test('failed NIF writes never fall back to splats', async () => {
  const { persistMotionStates } = await import('../js/modules/motion-state-persistence.js');
  const { sb, calls } = mockSb(() => ({ data: null, error: { message: 'RLS denied' } }));
  const record = { id: 'nif-2', _assetKind: 'nif', meta: { original: 1 } };
  await assert.rejects(
    persistMotionStates(record, [{ id: 'm' }], sb),
    /NIF motion-state persistence failed: RLS denied/
  );
  assert.deepEqual(calls.map(c => c.table), ['nif_files']);
  assert.equal(record.meta.original, 1);
  assert.equal(record.meta.motion_states, undefined);
});

test('missing NIF rows never fall back to legacy splats', async () => {
  const { persistMotionStates } = await import('../js/modules/motion-state-persistence.js');
  const { sb, calls } = mockSb(() => ({ data: null, error: null }));
  await assert.rejects(
    persistMotionStates({ id: 'nif-missing', r2_key: 'asset.nif', meta: {} }, [], sb),
    /no nif_files row was updated/
  );
  assert.deepEqual(calls.map(c => c.table), ['nif_files']);
});

test('confirmed legacy records continue to write only to splats', async () => {
  const { persistMotionStates } = await import('../js/modules/motion-state-persistence.js');
  const { sb, calls } = mockSb(() => ({ data: { id: 'legacy-1' }, error: null }));
  const record = {
    id: 'legacy-1',
    _assetKind: 'legacy',
    metadata: { title: 'Legacy asset' },
    splat_url: '/legacy.splat',
  };
  await persistMotionStates(record, [{ id: 'leg-1' }], sb);
  assert.deepEqual(calls.map(c => c.table), ['splats']);
  assert.ok(Array.isArray(record.metadata.motion_states));
  assert.equal(record.metadata.title, 'Legacy asset');
});

test('failed legacy writes throw and do not touch nif_files', async () => {
  const { persistMotionStates } = await import('../js/modules/motion-state-persistence.js');
  const { sb, calls } = mockSb(() => ({ data: null, error: { message: 'permission denied' } }));
  await assert.rejects(
    persistMotionStates(
      { id: 'legacy-2', _assetKind: 'legacy', metadata: {}, splat_url: '/x.splat' },
      [],
      sb,
    ),
    /Legacy motion-state persistence failed: permission denied/
  );
  assert.deepEqual(calls.map(c => c.table), ['splats']);
});

test('missing legacy rows throw without writing nif_files', async () => {
  const { persistMotionStates } = await import('../js/modules/motion-state-persistence.js');
  const { sb, calls } = mockSb(() => ({ data: null, error: null }));
  await assert.rejects(
    persistMotionStates(
      { id: 'legacy-missing', asset_kind: 'legacy', metadata: {}, splat_url: '/x.splat' },
      [],
      sb,
    ),
    /no splats row was updated/
  );
  assert.deepEqual(calls.map(c => c.table), ['splats']);
});

test('unknown asset types fail closed without writing either table', async () => {
  const { persistMotionStates } = await import('../js/modules/motion-state-persistence.js');
  const calls = [];
  const sb = { from(table) { calls.push(table); throw new Error('unexpected table access'); } };
  await assert.rejects(
    persistMotionStates({ id: 'ambiguous-1' }, [], sb),
    /asset type is not explicitly identifiable/
  );
  assert.deepEqual(calls, []);
});

test('metadata is preserved when merging motion states on NIF success', async () => {
  const { persistMotionStates } = await import('../js/modules/motion-state-persistence.js');
  const { sb, calls } = mockSb(() => ({ data: { id: 'nif-meta' }, error: null }));
  const record = {
    id: 'nif-meta',
    _assetKind: 'nif',
    meta: { title: 'Keep me', nested: { a: 1 }, prior: 'yes' },
  };
  await persistMotionStates(record, [{ id: 's1' }, { id: 's2' }], sb);
  const meta = calls[0].payload.meta;
  assert.equal(meta.title, 'Keep me');
  assert.deepEqual(meta.nested, { a: 1 });
  assert.equal(meta.prior, 'yes');
  assert.equal(meta.motion_states.length, 2);
});

test('motion-states UI dispatches fumoca:motionStateSaveFailed on persistence failure', async () => {
  const uiSource = await read('js/modules/motion-states.js');
  assert.match(uiSource, /fumoca:motionStateSaveFailed/);
  assert.match(uiSource, /assetId:\s*_record\.id/);
  assert.match(uiSource, /assetKind/);
  assert.match(uiSource, /message/);
  assert.match(uiSource, /await persistMotionStates\(_record, states, sb\)/);
});
