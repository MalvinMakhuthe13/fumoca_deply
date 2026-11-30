import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');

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
  const source = await read('js/modules/motion-states.js');
  assert.match(source, /record\?\.meta\?\.motion_states \?\? record\?\.metadata\?\.motion_states/);
  assert.match(source, /from\('nif_files'\)/);
  assert.match(source, /from\('splats'\)/);
  assert.match(source, /resolveMotionStateAssetKind/);
  assert.match(source, /NIF motion-state persistence failed/);
  assert.match(source, /Legacy motion-state persistence failed/);
  assert.match(source, /motionStateSaveFailed/);
  assert.doesNotMatch(source, /checking legacy compatibility/);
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
  assert.match(source, /r2\.from\('nif-videos'\)\.upload/);
  assert.match(source, /from\('reconstruction_jobs'\)\.insert/);
  assert.match(source, /status: 'staged'/);
  assert.match(source, /staged_only: true/);
  assert.match(source, /worker_compatible: false/);
  assert.match(source, /capture_asset_keys: uploadedKeys/);
  assert.doesNotMatch(source, /from\('processing_jobs'\)/);
  assert.doesNotMatch(source, /r2\.upload\(/);
  assert.doesNotMatch(source, /Processing will begin shortly/);
});

test('staged capture status and its explanation are visible in notifications', async () => {
  const source = await read('js/modules/notifications.js');
  assert.match(source, /raw === 'staged'/);
  assert.match(source, /job\.meta\?\.status_message/);
});


test('motion-state persistence writes confirmed NIF records only to nif_files', async () => {
  globalThis.window = globalThis.window || { dispatchEvent() {} };
  const { persistMotionStates } = await import('../js/modules/motion-states.js');
  const calls = [];
  const sb = {
    from(table) {
      const call = { table };
      calls.push(call);
      const query = {
        update(payload) { call.payload = payload; return query; },
        eq(column, value) { call.filter = [column, value]; return query; },
        select(columns) { call.select = columns; return query; },
        maybeSingle() { return Promise.resolve({ data: { id: 'nif-1' }, error: null }); },
      };
      return query;
    },
  };
  const record = { id: 'nif-1', _assetKind: 'nif', meta: { title: 'NIF asset' } };
  await persistMotionStates(record, [{ id: 'moment-1' }], sb);
  assert.deepEqual(calls.map(call => call.table), ['nif_files']);
  assert.equal(calls[0].payload.meta.title, 'NIF asset');
  assert.equal(calls[0].payload.meta.motion_states[0].id, 'moment-1');
});

test('failed NIF writes never fall back to splats', async () => {
  globalThis.window = globalThis.window || { dispatchEvent() {} };
  const { persistMotionStates } = await import('../js/modules/motion-states.js');
  const calls = [];
  const sb = {
    from(table) {
      calls.push(table);
      const query = {
        update() { return query; },
        eq() { return query; },
        select() { return query; },
        maybeSingle() { return Promise.resolve({ data: null, error: { message: 'RLS denied' } }); },
      };
      return query;
    },
  };
  await assert.rejects(
    persistMotionStates({ id: 'nif-2', _assetKind: 'nif', meta: {} }, [], sb),
    /NIF motion-state persistence failed: RLS denied/
  );
  assert.deepEqual(calls, ['nif_files']);
});

test('missing NIF rows never fall back to legacy splats', async () => {
  globalThis.window = globalThis.window || { dispatchEvent() {} };
  const { persistMotionStates } = await import('../js/modules/motion-states.js');
  const calls = [];
  const sb = {
    from(table) {
      calls.push(table);
      const query = {
        update() { return query; },
        eq() { return query; },
        select() { return query; },
        maybeSingle() { return Promise.resolve({ data: null, error: null }); },
      };
      return query;
    },
  };
  await assert.rejects(
    persistMotionStates({ id: 'nif-missing', r2_key: 'asset.nif', meta: {} }, [], sb),
    /no nif_files row was updated/
  );
  assert.deepEqual(calls, ['nif_files']);
});

test('confirmed legacy records continue to write only to splats', async () => {
  globalThis.window = globalThis.window || { dispatchEvent() {} };
  const { persistMotionStates } = await import('../js/modules/motion-states.js');
  const calls = [];
  const sb = {
    from(table) {
      calls.push(table);
      const query = {
        update() { return query; },
        eq() { return query; },
        select() { return query; },
        maybeSingle() { return Promise.resolve({ data: { id: 'legacy-1' }, error: null }); },
      };
      return query;
    },
  };
  const record = { id: 'legacy-1', _assetKind: 'legacy', metadata: { title: 'Legacy asset' }, splat_url: '/legacy.splat' };
  await persistMotionStates(record, [], sb);
  assert.deepEqual(calls, ['splats']);
  assert.ok(Array.isArray(record.metadata.motion_states));
});

test('unknown asset types fail closed without writing either table', async () => {
  globalThis.window = globalThis.window || { dispatchEvent() {} };
  const { persistMotionStates } = await import('../js/modules/motion-states.js');
  const calls = [];
  const sb = { from(table) { calls.push(table); throw new Error('unexpected table access'); } };
  await assert.rejects(
    persistMotionStates({ id: 'ambiguous-1' }, [], sb),
    /asset type is not explicitly identifiable/
  );
  assert.deepEqual(calls, []);
});
