/**
 * Studio: 🎮 Controls — set up the scene like a game. Each control is a
 * button placed anywhere on the screen, a key, and/or a tap on the part
 * itself, firing a part, a hotspot (sequences, sounds, screens…), the
 * exploded view or "put everything back". Saved with the scene.
 */
import * as THREE from 'three';
import { normalizeControls, startControls, CONTROL_ICONS } from './game-controls.js';

export function mountControlsPanel(host) {
  if (!host) return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'ctlSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🎮 Controls (like a game)</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body">
      <div class="hint">Put your scene's actions wherever you want: a button anywhere on the screen, a key (E, Space, 1…), or tapping the part itself. Each one opens a part, plays a hotspot (sequences, sounds, effects) or resets the scene. Visitors get the same on the published page.</div>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">What it does</span></div>
      <select id="ctlTarget" style="width:100%"></select>
      <div style="display:flex;gap:6px;margin-top:4px">
        <input id="ctlLabel" placeholder="Button text, e.g. Open the bucket" maxlength="40" style="flex:3;min-width:0">
        <select id="ctlIcon" style="flex:1" title="Icon">${CONTROL_ICONS.map(i => `<option>${i}</option>`).join('')}</select>
      </div>
      <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">How visitors trigger it</span></div>
      <label style="display:flex;gap:6px;align-items:center;font-size:11px"><input type="checkbox" id="ctlBtn" checked> A button on the screen (drag it anywhere)</label>
      <div style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px"><input type="checkbox" id="ctlKeyOn"> A key: <input id="ctlKey" placeholder="press a key" readonly style="width:90px;text-align:center"></div>
      <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px" id="ctlTapRow"><input type="checkbox" id="ctlTap"> Tap the part itself on the scan</label>
      <div style="display:flex;gap:6px;margin-top:4px;font-size:11px;align-items:center">Look <select id="ctlStyle"><option value="pill">Pill (icon + text)</option><option value="round">Round (icon only)</option><option value="ghost">Just the icon</option></select></div>
      <button type="button" class="ac-btn lime full" id="ctlAdd" style="margin-top:8px;width:100%">＋ Add this control</button>
      <div id="ctlList" style="margin-top:8px;display:flex;flex-direction:column;gap:4px"></div>
      <div class="btn-grid col2" style="margin-top:8px">
        <button type="button" class="ac-btn full" id="ctlArrange">✋ Arrange buttons</button>
        <button type="button" class="ac-btn full" id="ctlPlay">▶ Test play</button>
      </div>
      <div class="hint" id="ctlInfo"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s), info = (m) => { q('#ctlInfo').textContent = m; };
  let list = [], rt = null, arranging = false, playing = false;
  const save = () => window.dispatchEvent(new CustomEvent('fumoca:controlsChange'));

  function targets() {
    const out = [];
    for (const p of window.FumocaParts?.list?.() || []) {
      out.push({ v: `part:${p.id}:toggle`, t: `🚪 ${p.name} — open / close` });
      out.push({ v: `part:${p.id}:step`, t: `🚪 ${p.name} — in order (earlier steps first)` });
    }
    for (const h of window.FumocaHotspotPro?.getHotspots?.() || []) out.push({ v: `hotspot:${h.id}`, t: `📍 Hotspot: ${h.title || h.label || h.id}` });
    out.push({ v: 'explode', t: '💥 Exploded view (all parts fly apart / back)' });
    out.push({ v: 'reset', t: '🔁 Put everything back' });
    return out;
  }
  function fillTargets() {
    const sel = q('#ctlTarget'), keep = sel.value, opts = targets();
    sel.innerHTML = opts.map(o => `<option value="${o.v.replace(/"/g, '&quot;')}"></option>`).join('');
    [...sel.options].forEach((o, i) => { o.textContent = opts[i].t; });
    if (opts.some(o => o.v === keep)) sel.value = keep;
    q('#ctlTapRow').style.display = sel.value.startsWith('part:') ? 'flex' : 'none';
  }
  const parseTarget = (v) => {
    const [type, ...rest] = v.split(':');
    if (type === 'part') { const to = rest.pop(); return { type, id: rest.join(':'), to }; }
    if (type === 'hotspot') return { type, id: rest.join(':') };
    return { type };
  };
  const targetName = (t) => targets().find(o => o.v === (t.type === 'part' ? `part:${t.id}:${t.to}` : t.type === 'hotspot' ? `hotspot:${t.id}` : t.type))?.t || '(missing — the part or hotspot was removed)';

  function ensureRuntime() {
    const dom = document.getElementById('fumocaWebGLCanvas') || document.querySelector('#viewport canvas');
    if (!dom) return null;
    if (!rt) rt = startControls(THREE, list, {
      dom, editable: arranging, playing,
      camera: () => window.camera,
      mesh: () => window.FumocaSparkGaussian?.getMesh?.() || null,
      animator: () => window.FumocaParts?.animator || null,
      onMove: (id, x, y) => { const c = list.find(k => k.id === id); if (c) { c.x = x; c.y = y; save(); } },
      onFire: (c) => info(`Fired: ${c.label}`),
    });
    return rt;
  }
  function render() {
    const box = q('#ctlList'); box.innerHTML = '';
    if (!list.length) { box.innerHTML = '<div class="hint">No controls yet.</div>'; }
    for (const c of list) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:6px;align-items:center;font-size:11px;padding:6px 8px;border:1px solid var(--border2);border-radius:8px';
      const how = [c.button && 'button', c.key && `key ${c.key}`, c.tap && 'tap the part'].filter(Boolean).join(' · ');
      row.innerHTML = `<span style="font-size:16px"></span><span style="flex:1;min-width:0"><b></b><br><span style="opacity:.7"></span></span><button type="button" class="ac-btn" data-fire title="Try it">▶</button><button type="button" class="ac-btn" data-del title="Remove">✕</button>`;
      row.children[0].textContent = c.icon; row.querySelector('b').textContent = c.label;
      row.querySelector('span span').textContent = `${targetName(c.target)} — ${how || 'no trigger'}`;
      row.querySelector('[data-fire]').addEventListener('click', () => ensureRuntime()?.fire(c.id));
      row.querySelector('[data-del]').addEventListener('click', () => { list = list.filter(k => k !== c); rt?.set(list); render(); save(); });
      box.appendChild(row);
    }
    rt?.set(list);
  }

  // key capture
  q('#ctlKey').addEventListener('keydown', (e) => {
    e.preventDefault(); e.stopPropagation();
    const k = e.key === ' ' ? 'Space' : e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (['Shift', 'Control', 'Alt', 'Meta', 'Tab', 'Escape'].includes(k)) return;
    q('#ctlKey').value = k; q('#ctlKeyOn').checked = true;
  });
  q('#ctlKey').addEventListener('focus', () => { q('#ctlKey').placeholder = 'now press it'; });
  q('#ctlTarget').addEventListener('focus', fillTargets);
  q('#ctlTarget').addEventListener('change', () => {
    q('#ctlTapRow').style.display = q('#ctlTarget').value.startsWith('part:') ? 'flex' : 'none';
    if (!q('#ctlLabel').value) q('#ctlLabel').placeholder = (q('#ctlTarget').selectedOptions[0]?.textContent || '').replace(/^\S+\s/, '').replace(/ — .*/, '');
  });
  q('#ctlAdd').addEventListener('click', () => {
    fillTargets();
    const v = q('#ctlTarget').value; if (!v) return info('Make a moving part or a hotspot first, then add a control for it.');
    const target = parseTarget(v);
    const key = q('#ctlKeyOn').checked ? q('#ctlKey').value : '';
    if (key && list.some(c => c.key && c.key.toUpperCase() === key.toUpperCase())) return info(`The key ${key} is already used by another control.`);
    const button = q('#ctlBtn').checked, tap = q('#ctlTap').checked && target.type === 'part';
    if (!button && !key && !tap) return info('Choose at least one way to trigger it: a button, a key or tapping the part.');
    const label = q('#ctlLabel').value.trim() || q('#ctlLabel').placeholder.replace(/^Button text, e\.g\. /, '') || 'Open';
    const n = list.length;
    list.push(normalizeControls([{ id: 'ctl' + Date.now().toString(36), label, icon: q('#ctlIcon').value, button, key, tap, style: q('#ctlStyle').value, x: 0.88, y: Math.max(0.12, 0.85 - (n % 6) * 0.12), target }])[0]);
    q('#ctlLabel').value = ''; q('#ctlKey').value = ''; q('#ctlKeyOn').checked = false; q('#ctlTap').checked = false;
    ensureRuntime(); render(); save();
    info(button ? 'Added. Press ✋ Arrange buttons to drag it where you want it.' : 'Added.');
  });
  q('#ctlArrange').addEventListener('click', () => {
    arranging = !arranging; ensureRuntime()?.setEditable(arranging);
    q('#ctlArrange').textContent = arranging ? '✓ Done arranging' : '✋ Arrange buttons';
    q('#ctlArrange').classList.toggle('lime', arranging);
    info(arranging ? 'Drag the buttons anywhere on the view. A click still tries them.' : 'Placed. Saved with the scene.');
  });
  q('#ctlPlay').addEventListener('click', () => {
    playing = !playing; ensureRuntime()?.setPlaying(playing);
    q('#ctlPlay').textContent = playing ? '■ Stop test play' : '▶ Test play';
    q('#ctlPlay').classList.toggle('lime', playing);
    info(playing ? 'Playing: use the buttons, keys, and tap the parts — like a visitor.' : 'Stopped. (Buttons still work in Studio; keys and taps only while playing.)');
  });

  window.addEventListener('fumoca:fileLoaded', () => setTimeout(() => {
    const prev = window._fumocaPrevSceneIdentity, cur = window._fumocaSceneIdentity;
    const fresh = prev && cur && prev !== cur && !window._fumocaSceneFromUrl;
    list = fresh ? [] : normalizeControls(window._fumocaCurrentRecord?.meta?.present?.controls);
    if (list.length) ensureRuntime();
    render();
  }, 700));
  sec.addEventListener('pointerenter', fillTargets);
  fillTargets(); render();
  const api = { get: () => (list.length ? normalizeControls(list) : null), list: () => list.slice(), get runtime() { return rt; } };
  window.FumocaControls = api;
  return api;
}
