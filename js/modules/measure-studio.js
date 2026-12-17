/**
 * Studio side of measurements: draws them in 3D, measures the whole object
 * (L × W × H), and saves them for the published page (present.measure).
 */
import * as THREE from 'three';
import { Measure3D, normalizeMeasure } from './measure-3d.js';

const $ = (id) => document.getElementById(id);
let view = null, box = null;

function points() { return window.S?.points || null; }
function ensureView() {
  if (view || !window.scene) return view;
  view = new Measure3D(THREE, window.scene);
  view.group.matrixAutoUpdate = false;
  // follow the scan's own transform (Studio moves the point object, not the data)
  const sync = () => {
    const p = points();
    if (p) { p.updateMatrixWorld(true); view.group.matrix.copy(p.matrixWorld); } else view.group.matrix.identity();
    view.group.matrixWorldNeedsUpdate = true;
    requestAnimationFrame(sync);
  };
  requestAnimationFrame(sync);
  return view;
}
const posOf = (endpoint) => { const v = window._fumocaMeasurePos?.(endpoint); return v ? [v.x, v.y, v.z] : null; };

/** The current measurements as saved data. */
export function current({ forPublish = false } = {}) {
  const S = window.S;
  const items = (S?.measurements || []).map(m => ({ a: posOf(m.a), b: posOf(m.b), label: m.label || '', err: Math.hypot(m.a?.sigma || 0, m.b?.sigma || 0) })).filter(m => m.a && m.b);
  return normalizeMeasure({
    show: forPublish ? !!$('measurePublish')?.checked : true,
    unit: $('measureUnit')?.value || 'units',
    scale: +$('measureMultiplier')?.value || 1,
    rel: S?._measureCalRel || 0,
    items, box,
  });
}
function redraw() { const v = ensureView(); if (v) v.set(current()); }

/** Box around the whole object, trimmed of stray floaters (0.5 % each side). */
function measureWholeObject() {
  const S = window.S;
  if (!S?.alive?.length) return window.showToast?.('Open a scan first', '', 'warn');
  const n = S.alive.length, step = Math.max(1, Math.floor(n / 200000)), axes = [[], [], []];
  const useSel = S.selected && S.selected.some?.(v => v);
  for (let i = 0; i < n; i += step) {
    if (!S.alive[i] || (useSel && !S.selected[i])) continue;
    for (let a = 0; a < 3; a++) axes[a].push(S.positions[i * 3 + a]);
  }
  if (axes[0].length < 20) return;
  const min = [], max = [];
  for (let a = 0; a < 3; a++) { const v = axes[a].sort((x, y) => x - y); min.push(v[Math.floor(v.length * 0.005)]); max.push(v[Math.floor(v.length * 0.995)]); }
  box = { min, max };
  redraw(); save();
  const m = current(), f = (d) => `${(d * m.scale).toPrecision(3)} ${m.unit}`;
  window.setStatus?.(`${useSel ? 'Selection' : 'Object'}: ${f(max[0] - min[0])} × ${f(max[2] - min[2])} × ${f(max[1] - min[1])} (high)`, 'ok');
}
function save() { window.dispatchEvent(new CustomEvent('fumoca:measureChange')); }

function load() {
  const S = window.S, rec = window._fumocaCurrentRecord?.meta?.present?.measure || window.__FUMOCA_PRESENT__?.measure;
  const m = normalizeMeasure(rec);
  box = m?.box || null;
  if (m && S) {
    S.measurements = m.items.map(it => { const sg = (it.err || 0) / Math.SQRT2; return { a: { point: new THREE.Vector3(...it.a), index: null, sigma: sg }, b: { point: new THREE.Vector3(...it.b), index: null, sigma: sg }, label: it.label }; });
    S._measureCalRel = m.rel || 0;
    if ($('measureUnit')) $('measureUnit').value = m.unit;
    if ($('measureMultiplier')) $('measureMultiplier').value = String(m.scale);
    if ($('measurePublish')) $('measurePublish').checked = m.show;
    window.renderMeasurementList?.();
  }
  redraw();
}

window.addEventListener('fumoca:measurementsChanged', () => { redraw(); save(); });
['measureMultiplier', 'measureUnit'].forEach(id => $(id)?.addEventListener('input', () => { redraw(); save(); }));
$('measureUnit')?.addEventListener('change', () => { redraw(); save(); });
$('measurePublish')?.addEventListener('change', save);
$('measureBoxBtn')?.addEventListener('click', measureWholeObject);
$('measureToolBtn')?.addEventListener('click', () => { window.FumocaStudioHooks?.setMode?.('measure'); window.setStatus?.('Measure: click two points on the scan'); });
const clear = $('clearMeasurementsBtn');
clear?.addEventListener('click', () => { box = null; redraw(); save(); });
window.addEventListener('fumoca:fileLoaded', () => {
  box = null;
  // a different scan dropped in: don't bring the last scene's sizes along
  const prev = window._fumocaPrevSceneIdentity, cur = window._fumocaSceneIdentity;
  if (prev && cur && prev !== cur && !window._fumocaSceneFromUrl) { redraw(); return; }
  setTimeout(load, 300);
});

window.FumocaMeasureStudio = { get: () => { const m = current({ forPublish: true }); return m && (m.items.length || m.box) ? m : null; }, redraw, measureWholeObject, get view() { return view; } };
setTimeout(load, 0);
