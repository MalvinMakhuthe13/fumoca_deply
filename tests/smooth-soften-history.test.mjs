/**
 * UnifiedEditHistory integration: Preview must not poison Apply undo baseline.
 */
import assert from 'node:assert/strict';
import { UnifiedEditHistory } from '../js/modules/document-model.js';
import { planSmoothSoften, applySmoothSoften } from '../js/modules/smooth-soften.js';

function makeState(n = 512) {
  const positions = new Float32Array(n * 3);
  const scale = new Float32Array(n);
  const scaleXYZ = new Float32Array(n * 3);
  const opacity = new Float32Array(n);
  const rotation = new Float32Array(n * 4);
  const alive = new Uint8Array(n);
  const selected = new Uint8Array(n);
  const side = Math.ceil(Math.cbrt(n));
  for (let i = 0; i < n; i++) {
    const x = i % side, y = Math.floor(i / side) % side, z = Math.floor(i / (side * side));
    positions[i * 3] = x * 0.02;
    positions[i * 3 + 1] = y * 0.02;
    positions[i * 3 + 2] = z * 0.02;
    scaleXYZ[i * 3] = scaleXYZ[i * 3 + 1] = scaleXYZ[i * 3 + 2] = 0.01;
    scale[i] = 0.01;
    opacity[i] = 0.9;
    rotation[i * 4] = 1;
    alive[i] = 1;
  }
  // extreme streaks
  for (const i of [40, 80, 120, 160]) {
    scaleXYZ[i * 3 + 2] = 0.3;
    scale[i] = 0.3;
  }
  // user selection before preview
  selected[1] = 1;
  selected[2] = 1;
  selected[3] = 1;
  return { positions, scale, scaleXYZ, opacity, rotation, alive, selected };
}

function cloneSel(s) { return Uint8Array.from(s); }
function cloneScaleXYZ(s) { return Float32Array.from(s); }

const S = makeState();
const originalSelected = cloneSel(S.selected);
const originalScaleXYZ = cloneScaleXYZ(S.scaleXYZ);

let pending = null;
const history = new UnifiedEditHistory({
  limit: 20,
  maxBytes: 64 * 1024 * 1024,
  capture: () => ({
    scale: Float32Array.from(S.scale),
    scaleXYZ: Float32Array.from(S.scaleXYZ),
    alive: Uint8Array.from(S.alive),
    selected: Uint8Array.from(S.selected),
  }),
  restore: (snap) => {
    S.scale = Float32Array.from(snap.scale);
    S.scaleXYZ = Float32Array.from(snap.scaleXYZ);
    S.alive = Uint8Array.from(snap.alive);
    S.selected = Uint8Array.from(snap.selected);
  },
});

function pushHistory(label) {
  if (pending) {
    history.commit(pending.label);
    pending = null;
  }
  history.syncBaseline();
  pending = { label };
}

function flush() {
  if (pending) {
    history.commit(pending.label);
    pending = null;
  }
}

function undo() {
  if (pending) flush();
  return history.undo();
}

function redo() {
  return history.redo();
}

// --- Preview: only selection highlight ---
let prePreviewSelected = null;
function savePre() {
  if (prePreviewSelected == null) prePreviewSelected = cloneSel(S.selected);
}
function restorePre() {
  S.selected.set(prePreviewSelected);
}

savePre();
S.selected.fill(0);
const plan = planSmoothSoften(S, { strength: 70, removeOutliers: false });
assert.ok(plan.soften.length > 0, 'expected soften candidates');
for (const item of plan.soften) S.selected[item.i] = 1;
// geometry scales unchanged after preview
assert.deepEqual(S.scaleXYZ, originalScaleXYZ, 'preview must not change scaleXYZ');
assert.notDeepEqual(S.selected, originalSelected, 'preview changes highlight');

// --- Apply: restore pre-preview selection, then pushHistory, then mutate ---
restorePre();
assert.deepEqual(S.selected, originalSelected, 'pre-apply selection restored');
pushHistory('smooth soften');
const result = applySmoothSoften(S, plan, { strength: 70, removeOutliers: false });
assert.ok(result.modified > 0, 'apply should modify');
// clear highlights after apply (authored after-state)
S.selected.fill(0);
flush();

const afterSelected = cloneSel(S.selected);
const afterScaleXYZ = cloneScaleXYZ(S.scaleXYZ);
assert.ok(afterSelected.every(v => v === 0), 'after apply: no stale highlights');
assert.notDeepEqual(afterScaleXYZ, originalScaleXYZ, 'scales changed');

// --- Undo: exact pre-preview selection + original scales ---
assert.equal(undo(), true);
assert.deepEqual(S.selected, originalSelected, 'undo restores pre-preview selection');
assert.deepEqual(S.scaleXYZ, originalScaleXYZ, 'undo restores scales');

// --- Redo: applied scales, no preview highlights ---
assert.equal(redo(), true);
assert.deepEqual(S.scaleXYZ, afterScaleXYZ, 'redo restores applied scales');
assert.ok(S.selected.every(v => v === 0), 'redo has no stale preview highlights');

console.log('smooth-soften-history: UnifiedEditHistory preview/apply/undo/redo OK', {
  modified: result.modified,
  soften: plan.soften.length,
});
