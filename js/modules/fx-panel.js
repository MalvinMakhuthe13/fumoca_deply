/** Studio: "💨 Smoke, steam, fizz" — living effects placed on the scan. */
import * as THREE from 'three';
import { FX_KINDS, normalizeEffects, SceneFx } from './scene-fx.js';

export function mountFxPanel(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'fxSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">💨 Smoke, steam, fizz</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">Smoke off the barbecue, steam off a pan or coffee, a perfume mist, fizz rising inside a bottle. Visitors can still click and walk through it. Start it always, when a part opens (the cap comes off → fizz), or only when a visitor presses a hotspot.</div>
      <select id="fxKind" style="width:100%;margin-top:6px">${Object.entries(FX_KINDS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
      <button type="button" class="ac-btn lime full" id="fxPlace" style="margin-top:6px">📍 Click on the scan where it comes from</button>
      <div class="hint" id="fxNote"></div>
      <div id="fxList" style="margin-top:6px"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s);
  let list = [], fx = null, placing = false, open = null;
  const note = (m) => { q('#fxNote').textContent = m; };
  const mesh = () => { const sg = window.FumocaSparkGaussian; return (sg?.isEnabled?.() ? sg.getMesh?.() : null) || window.S?.points || window.scene; };
  const sceneSize = () => { const S = window.S; if (!S?.positions?.length) return 1; let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < S.alive.length; i += 53) if (S.alive[i]) for (let k = 0; k < 3; k++) { const v = S.positions[i * 3 + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1; };
  const localUp = (m) => { m.updateMatrixWorld(true); const v = new THREE.Vector3(0, 1, 0).transformDirection(m.matrixWorld.clone().invert()); return [v.x, v.y, v.z]; };

  function run() {
    fx?.dispose(); fx = null;
    const m = mesh(); if (!m || !list.length) { window.FumocaFx.live = null; return; }
    fx = new SceneFx(THREE, m, list.map(f => ({ ...f, start: 'always' })), { up: localUp(m) });   // Studio: all running, to see them
    window.FumocaFx.live = fx;
  }
  const save = () => window.dispatchEvent(new CustomEvent('fumoca:fxChange'));
  function render() {
    const parts = window.FumocaParts?.list?.() || [];
    const starts = [['always', 'Always on'], ['press', 'When a hotspot is pressed'], ...parts.map(p => ['part:' + p.id, `When “${p.name}” opens`])];
    q('#fxList').innerHTML = list.map((f, i) => `
      <div style="border:1px solid #2b313a;border-radius:10px;padding:6px;margin-bottom:6px">
        <div style="display:flex;gap:6px;align-items:center">
          <input data-fx-name="${i}" value="${f.name.replace(/"/g, '&quot;')}" maxlength="40" style="flex:1;min-width:0;padding:4px 6px;background:var(--surface2);border:1px solid var(--border2);border-radius:6px;color:var(--text)">
          <input type="color" data-fx-col="${i}" value="${f.color}" style="width:30px;height:22px;border:none;background:none">
          <button type="button" class="ac-btn" data-fx-del="${i}" style="padding:3px 7px">✕</button>
        </div>
        <select data-fx-start="${i}" style="width:100%;margin-top:4px">${starts.map(([v, l]) => `<option value="${v}" ${v === f.start ? 'selected' : ''}>${l.replace(/</g, '')}</option>`).join('')}</select>
        <div class="ctrl-row"><span class="ctrl-label">Size</span></div><input type="range" data-fx-size="${i}" min="0.2" max="4" step="0.05" value="${(f.size / f._base || 1).toFixed(2)}" style="width:100%">
        <div class="ctrl-row"><span class="ctrl-label">Amount</span></div><input type="range" data-fx-amt="${i}" min="0.1" max="3" step="0.1" value="${f.amount}" style="width:100%">
        ${f.start === 'press' ? '<div class="hint">Make a Press-button hotspot → experience “💨 start / stop: ' + f.name.replace(/</g, '') + '”.</div>' : ''}
      </div>`).join('');
    const on = (sel, ev, fn) => q('#fxList').querySelectorAll(sel).forEach(el => el.addEventListener(ev, () => fn(el)));
    on('[data-fx-name]', 'change', el => { list[+el.dataset.fxName].name = el.value; save(); });
    on('[data-fx-col]', 'change', el => { list[+el.dataset.fxCol].color = el.value; run(); save(); });
    on('[data-fx-del]', 'click', el => { list.splice(+el.dataset.fxDel, 1); run(); render(); save(); });
    on('[data-fx-start]', 'change', el => { list[+el.dataset.fxStart].start = el.value; render(); save(); });
    on('[data-fx-size]', 'change', el => { const f = list[+el.dataset.fxSize]; f.size = (f._base || f.size) * +el.value; run(); save(); });
    on('[data-fx-amt]', 'change', el => { list[+el.dataset.fxAmt].amount = +el.value; run(); save(); });
  }

  q('#fxPlace').addEventListener('click', () => {
    placing = !placing;
    q('#fxPlace').textContent = placing ? '… click on the scan (Esc to cancel)' : '📍 Click on the scan where it comes from';
    if (placing) window.FumocaStudioHooks?.setMode?.('orbit');
  });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && placing) q('#fxPlace').click(); });
  window.addEventListener('pointerdown', (e) => {
    if (!placing || e.button !== 0) return;
    const c = window.renderer?.domElement, r = c?.getBoundingClientRect(); if (!r || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return;
    const hit = window.FumocaPickSplat?.(e.clientX, e.clientY); if (!hit) { note('Click right on the scan.'); return; }
    e.preventDefault(); e.stopPropagation();
    const m = mesh(); m.updateMatrixWorld(true);
    const l = hit.point.clone();   // the editor's points are in the scan's own space
    const kind = q('#fxKind').value, base = sceneSize() * (kind === 'bubbles' ? 0.05 : 0.1);
    list.push(normalizeEffects([{ id: 'fx' + Date.now().toString(36), kind, point: [l.x, l.y, l.z], size: base, amount: 1, start: 'always' }])[0]);
    list[list.length - 1]._base = base;
    placing = false; q('#fxPlace').textContent = '📍 Click on the scan where it comes from';
    run(); render(); save(); note('Placed. Set when it starts below.');
  }, true);

  window.addEventListener('fumoca:fileLoaded', () => setTimeout(() => {
    const prev = window._fumocaPrevSceneIdentity, cur = window._fumocaSceneIdentity;
    const fresh = prev && cur && prev !== cur && !window._fumocaSceneFromUrl;
    list = fresh ? [] : normalizeEffects(window._fumocaCurrentRecord?.meta?.present?.effects);
    list.forEach(f => { f._base = f.size; });
    run(); render();
  }, 600));
  sec.addEventListener('pointerenter', render, { once: false });
  const api = { get: () => (list.length ? normalizeEffects(list) : null), live: null, list: () => list.map(f => ({ id: f.id, name: f.name, start: f.start })) };
  window.FumocaFx = api;
  render();
  return api;
}
