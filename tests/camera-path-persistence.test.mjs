// Camera paths save to meta.camera_states, merged into the row's latest meta,
// so they can never overwrite Motion States (meta.motion_states), the poster,
// Present settings or a Spark companion saved elsewhere.
import assert from 'node:assert/strict';
import { persistMotionStates } from '../js/modules/motion-state-persistence.js';

function mockSupabase(row) {
  const writes = [];
  return {
    writes,
    from(table) {
      assert.equal(table, 'nif_files');
      const q = { _update: null };
      q.select = () => q; q.eq = () => q;
      q.update = (payload) => { q._update = payload; return q; };
      q.maybeSingle = async () => {
        if (q._update) { writes.push(q._update); row.meta = q._update.meta; return { data: { id: row.id }, error: null }; }
        return { data: { meta: row.meta }, error: null };
      };
      return q;
    },
  };
}

const row = { id: 'n1', meta: { present: { poster: { enabled: true } }, view_ply_r2_key: 'k.ply', motion_states: [{ id: 'm1', splatUrl: 'https://x/a.splat' }] } };
const sb = mockSupabase(row);
// The page holds a stale copy without the poster or companion.
const stale = { id: 'n1', meta: { motion_states: [] } };
const views = [{ id: 'v1', time_offset: 0, camera_state: { position: [1, 2, 3], target: [0, 0, 0], quaternion: [0, 0, 0, 1] } }];
await persistMotionStates(stale, views, sb, { key: 'camera_states' });

const saved = sb.writes.at(-1).meta;
assert.deepEqual(saved.camera_states.map(v => v.id), ['v1']);
assert.deepEqual(saved.motion_states, [{ id: 'm1', splatUrl: 'https://x/a.splat' }], 'Motion States untouched');
assert.equal(saved.view_ply_r2_key, 'k.ply', 'Spark companion pointer kept');
assert.equal(saved.present.poster.enabled, true, 'poster kept');

// Default key stays motion_states for the Motion States feature.
await persistMotionStates(stale, [{ id: 'm2' }], sb);
assert.deepEqual(sb.writes.at(-1).meta.motion_states, [{ id: 'm2' }]);
assert.deepEqual(sb.writes.at(-1).meta.camera_states.map(v => v.id), ['v1'], 'camera path survives a Motion States save');

await assert.rejects(() => persistMotionStates(stale, [], sb, { key: 'meta; drop' }), /invalid meta field/);
console.log('Camera path persistence: own field, merged into latest meta, no cross-feature overwrite.');

// trail look + scan build-up options survive saving
{
  const { normalizeCameraPath } = await import('../js/modules/camera-path.js');
  const poses = [{ p: [0, 0, 0], q: [0, 0, 0, 1] }, { p: [1, 0, 0], q: [0, 0, 0, 1] }];
  const a = normalizeCameraPath({ poses, color: '#FF2D2D', camSize: 3, dots: false, trail: true, build: true });
  if (a.color !== '#ff2d2d' || a.camSize !== 3 || a.dots !== false || a.trail !== true || a.build !== true) throw new Error('camera path look options lost');
  const b = normalizeCameraPath({ poses, color: 'red;}', camSize: 99 });
  if (b.color !== '#c8ff00' || b.camSize !== 8 || b.build !== false) throw new Error('camera path look options not sanitised');
  console.log('camera path look options: ok');
}
