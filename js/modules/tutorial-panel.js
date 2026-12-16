/**
 * Studio "Guide" tab: build a step-by-step product tutorial on the scan —
 * "how to switch it on", "where to find battery health", "how to recline".
 * Steps fly the camera, ring a button, put a screenshot or screen recording
 * on the device's screen, open parts / switch lights, and play a voice-over.
 */
import * as THREE from 'three';
import { fitScreenQuad, normalizeTutorial, TutorialPlayer, makeProjector } from './tutorial.js';
import { runAction } from './hotspot-actions.js';
import { InteractiveScreens } from './screen-ui.js';
import { safeMediaUrl } from './safe-url.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inputCss = 'width:100%;padding:6px 8px;border-radius:6px;border:1px solid rgba(255,255,255,.12);background:rgba(0,0,0,.3);color:inherit;font-size:12px';

export function mountTutorialPanel(container, { onStatus } = {}) {
  if (!container) return null;
  container.innerHTML = `
    <div class="section">
      <div class="sec-head"><span class="sec-label">Product guide</span><span class="sec-badge">NEW</span></div>
      <div class="sec-body" style="padding:10px">
        <div class="hint">Show people how to use the product: each step moves the camera, rings a button, shows a screenshot or screen recording on the device, and can open parts, switch lights or play a voice-over.</div>
        <input id="tgTitle" placeholder="Guide title, e.g. Getting started" style="${inputCss};margin-top:6px" maxlength="80" value="How it works">
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="tgAuto"> Start automatically when the page opens</label>
      </div>
    </div>
    <div class="section">
      <div class="sec-head"><span class="sec-label">Screens</span></div>
      <div class="sec-body" style="padding:10px">
        <div class="hint">Select the device's screen (phone, laptop, car display, TV) and make it a screen. Steps can show your screenshots or recordings on it, and with <b>📱 pages</b> visitors swipe through them right on the device and tap to go on, like trying the real thing.</div>
        <button type="button" class="ac-btn full" id="tgScreen" style="margin-top:6px">＋ Screen from selection</button>
        <div id="tgScreens" style="margin-top:6px"></div>
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="tgTry" checked> Try the screens here (swipe them in the viewport)</label>
        <input type="file" id="tgPageFile" accept="image/*,video/mp4,video/webm,video/quicktime" multiple hidden>
      </div>
    </div>
    <div class="section">
      <div class="sec-head"><span class="sec-label">Steps</span></div>
      <div class="sec-body" style="padding:10px">
        <button type="button" class="ac-btn lime full" id="tgAdd">＋ Add step from this view</button>
        <div id="tgSteps" style="margin-top:8px"></div>
        <button type="button" class="ac-btn full" id="tgPreview" style="margin-top:8px">▶ Preview guide</button>
      </div>
    </div>
    <div class="hint" id="tgStatus" role="status" style="margin:8px 10px"></div>`;

  const q = (s) => container.querySelector(s);
  const status = (m) => { q('#tgStatus').textContent = m; onStatus?.(m); };
  let screens = [], steps = [], open = null, player = null;

  const selectedIdx = () => {
    const S = window.S, out = [];
    if (!S?.selected) return out;
    for (let i = 0; i < S.selected.length; i++) if (S.selected[i] && (!S.alive || S.alive[i])) out.push(i);
    return out;
  };
  const viewNow = () => {
    const c = window.camera, t = window.controls?.target;
    return c && t ? { position: [c.position.x, c.position.y, c.position.z], target: [t.x, t.y, t.z] } : null;
  };
  const changed = () => window.dispatchEvent(new CustomEvent('fumoca:tutorialChange'));
  const state = () => normalizeTutorial({ title: q('#tgTitle').value, autoplay: q('#tgAuto').checked, screens, steps });

  function actionOptions(step) {
    const cur = step.action ? (step.action.type === 'part' ? 'part:' + step.action.partId : step.action.lampId ? 'lamp:' + step.action.lampId : step.action.mood ? 'mood:' + step.action.mood : '') : '';
    const opts = [['', 'No action']];
    for (const p of window.FumocaParts?.list?.() || []) opts.push(['part:' + p.id, 'Open / close: ' + p.name]);
    for (const l of window.FumocaLook?.lamps?.() || []) opts.push(['lamp:' + l.id, 'Light switch: ' + l.name]);
    for (const [k, l] of [['natural', 'Natural'], ['studio', 'Studio'], ['golden', 'Golden hour'], ['night', 'Night'], ['neon', 'Neon'], ['product', 'Clean product']]) opts.push(['mood:' + k, 'Mood: ' + l]);
    return opts.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('');
  }

  function renderScreens() {
    q('#tgScreens').innerHTML = screens.map((s, i) => `
      <div style="border:1px solid #2b313a;border-radius:10px;padding:6px;margin-bottom:6px">
        <div style="display:flex;gap:6px;align-items:center">
          <input data-sc-name="${i}" value="${esc(s.name)}" style="${inputCss};flex:1" maxlength="40">
          <button type="button" class="ac-btn" data-sc-flip="${i}" title="Show on the other side" style="padding:4px 8px">⇄</button>
          <button type="button" class="ac-btn" data-sc-rot="${i}" title="Turn the pictures 90°" style="padding:4px 8px">⟳</button>
          <button type="button" class="ac-btn" data-sc-del="${i}" style="padding:4px 8px">✕</button>
        </div>
        <div style="font-size:11px;opacity:.75;margin:6px 0 4px">📱 Pages visitors swipe through${(s.pages || []).length ? ` (${s.pages.length})` : ''}</div>
        ${(s.pages || []).map((p, k) => `
          <div style="display:flex;gap:4px;align-items:center;margin-bottom:4px">
            <span style="font-size:11px;width:16px;opacity:.6">${k + 1}</span>
            <input data-pg-name="${i}:${k}" value="${esc(p.name)}" style="${inputCss};flex:1;padding:4px 6px" maxlength="40">
            <select data-pg-tap="${i}:${k}" title="What a tap on this page does" style="${inputCss};width:auto;padding:4px">${[['next', 'Tap: next'], ['none', 'Tap: nothing'], ...(s.pages || []).filter(x => x.id !== p.id).map(x => [x.id, 'Tap: → ' + x.name])].map(([v, l]) => `<option value="${esc(v)}" ${v === p.tap ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
            <button type="button" class="ac-btn" data-pg-up="${i}:${k}" title="Move up" style="padding:3px 6px" ${k ? '' : 'disabled'}>↑</button>
            <button type="button" class="ac-btn" data-pg-del="${i}:${k}" style="padding:3px 6px">✕</button>
          </div>`).join('')}
        <div style="display:flex;gap:6px">
          <button type="button" class="ac-btn" data-pg-add="${i}" style="flex:1">＋ Pictures / videos</button>
          <button type="button" class="ac-btn" data-pg-url="${i}" title="Add a page from a link" style="padding:4px 8px">🔗</button>
        </div>
        ${(s.pages || []).length > 1 ? `<label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px"><input type="checkbox" data-sc-loop="${i}" ${s.loop ? 'checked' : ''}> Swipe round in a loop</label>` : ''}
        ${(s.pages || []).length ? `<label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px" title="Make a hotspot with Press button → 📺 power, to switch it on"><input type="checkbox" data-sc-off="${i}" ${s.startsOff ? 'checked' : ''}> Starts switched off (a button turns it on)</label>` : ''}
        ${(s.pages || []).length > 1 ? `<label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px" title="A home screen with a tile for each page (use the page names): tap a tile to open it, ⌂ to come back — a car or TV infotainment"><input type="checkbox" data-sc-menu="${i}" ${s.menu ? 'checked' : ''}> Home menu (tiles, like a car / TV system)</label>` : ''}
      </div>`).join('') || '<div class="hint">No screens yet.</div>';
    const on = (sel, ev, fn) => q('#tgScreens').querySelectorAll(sel).forEach(el => el.addEventListener(ev, () => fn(el)));
    const ik = (v) => v.split(':').map(Number);
    on('[data-sc-name]', 'change', el => { screens[+el.dataset.scName].name = el.value.slice(0, 40); changed(); renderSteps(); });
    on('[data-sc-flip]', 'click', el => { const s = screens[+el.dataset.scFlip]; s.flip = !s.flip; changed(); tryScreens(); status('Screen flipped to the other side.'); });
    on('[data-sc-rot]', 'click', el => { const s = screens[+el.dataset.scRot]; s.rotate = (((Number.isFinite(s.rotate) ? s.rotate : 0) + 90) % 360); changed(); tryScreens(); status(`Pictures turned to ${s.rotate}°.`); });
    on('[data-sc-del]', 'click', el => { const id = screens[+el.dataset.scDel].id; screens.splice(+el.dataset.scDel, 1); steps.forEach(s => { if (s.screenId === id) s.screenId = ''; }); renderScreens(); renderSteps(); changed(); tryScreens(); });
    on('[data-sc-loop]', 'change', el => { screens[+el.dataset.scLoop].loop = el.checked; changed(); tryScreens(); });
    on('[data-sc-menu]', 'change', el => { screens[+el.dataset.scMenu].menu = el.checked; changed(); if (window.FumocaScreensStudio) { window.FumocaScreensStudio.dispose(); window.FumocaScreensStudio = null; live = null; } tryScreens(); });
    on('[data-sc-off]', 'change', el => { screens[+el.dataset.scOff].startsOff = el.checked; changed(); if (window.FumocaScreensStudio) { window.FumocaScreensStudio.dispose(); window.FumocaScreensStudio = null; live = null; } tryScreens(); });
    on('[data-pg-name]', 'change', el => { const [i, k] = ik(el.dataset.pgName); screens[i].pages[k].name = el.value.slice(0, 40); changed(); renderScreens(); tryScreens(); });
    on('[data-pg-tap]', 'change', el => { const [i, k] = ik(el.dataset.pgTap); screens[i].pages[k].tap = el.value; changed(); tryScreens(); });
    on('[data-pg-up]', 'click', el => { const [i, k] = ik(el.dataset.pgUp); const P = screens[i].pages; [P[k - 1], P[k]] = [P[k], P[k - 1]]; changed(); renderScreens(); tryScreens(); });
    on('[data-pg-del]', 'click', el => { const [i, k] = ik(el.dataset.pgDel); const P = screens[i].pages, gone = P[k].id; P.splice(k, 1); for (const p of P) if (p.tap === gone) p.tap = 'next'; changed(); renderScreens(); tryScreens(); });
    on('[data-pg-add]', 'click', el => { pageTarget = +el.dataset.pgAdd; q('#tgPageFile').value = ''; q('#tgPageFile').click(); });
    on('[data-pg-url]', 'click', el => {
      const url = prompt('Link to a picture or video (https://…)'); if (!url) return;
      if (!safeMediaUrl(url)) { status('That link is not a web address (it must start with https://).'); return; }
      addPage(+el.dataset.pgUrl, url, url.split('/').pop().split('?')[0].slice(0, 40));
    });
  }

  // ── pages: upload from this computer (kept in your Fumoca storage when signed in) ──
  let pageTarget = 0;
  function addPage(i, media, name) {
    const s = screens[i]; if (!s) return;
    s.pages = s.pages || [];
    if (s.pages.length >= 24) { status('Up to 24 pages per screen.'); return; }
    s.pages.push({ id: 'pg' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: name || `Page ${s.pages.length + 1}`, media, tap: 'next' });
    changed(); renderScreens(); tryScreens();
  }
  async function uploadMedia(file) {
    try {
      const { default: r2 } = await import('../r2Client.js');
      const path = `screens/${Date.now()}_${file.name.replace(/[^\w.-]+/g, '_')}`;
      const res = await r2.upload(path, file);
      if (res?.publicUrl) return { url: res.publicUrl, kept: true };
    } catch (_) {}
    return { url: URL.createObjectURL(file), kept: false };
  }
  q('#tgPageFile').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])]; if (!files.length) return;
    let local = 0;
    for (const f of files) {
      status(`Adding ${f.name}…`);
      const { url, kept } = await uploadMedia(f);
      if (!kept) local++;
      addPage(pageTarget, url, f.name.replace(/\.[^.]+$/, '').slice(0, 40));
    }
    status(local ? `Added ${files.length} page${files.length > 1 ? 's' : ''}. ${local} could not be uploaded (not signed in?): they work here, but sign in and add them again before you publish.` : `Added ${files.length} page${files.length > 1 ? 's' : ''}. Swipe the screen in the viewport to try it.`);
  });

  // ── try it in Studio: swipe the screens right in the viewport ──
  let live = null;
  function tryScreens() {
    const want = q('#tgTry').checked && screens.some(s => s.pages?.length);
    if (!want) { live?.dispose(); live = null; return; }
    const dom = window.renderer?.domElement; if (!dom) return;
    const parent = window.FumocaSparkGaussian?.getMesh?.() || window.scene;
    if (live && live.parent !== parent) { live.dispose(); live = null; }
    if (!live) live = new InteractiveScreens({ THREE, parent, camera: () => window.camera, dom, controls: () => window.controls });
    live.setScreens(state()?.screens || []);
    window.FumocaScreensStudio = live;
  }
  q('#tgTry').addEventListener('change', tryScreens);

  function renderSteps() {
    q('#tgSteps').innerHTML = steps.map((s, i) => {
      const isOpen = open === s.id;
      return `<div style="border:1px solid rgba(255,255,255,${isOpen ? '.25' : '.08'});border-radius:10px;padding:8px;margin-bottom:6px">
        <div style="display:flex;align-items:center;gap:6px;cursor:pointer" data-toggle="${esc(s.id)}">
          <span style="font-size:11px;color:#c8ff00;font-weight:800">${i + 1}</span>
          <span style="flex:1;font-size:12px;font-weight:700">${esc(s.title)}</span>
          <span style="font-size:10px;opacity:.5">${[s.highlight && '◎', s.media && '🖥', s.action && '⚡', s.narration && '🎙'].filter(Boolean).join(' ')}</span>
        </div>
        ${isOpen ? `<div style="display:grid;gap:6px;margin-top:8px">
          <input data-f="title" value="${esc(s.title)}" maxlength="80" style="${inputCss}" placeholder="Step title">
          <textarea data-f="text" rows="3" maxlength="600" style="${inputCss};resize:vertical" placeholder="What to do / what they see">${esc(s.text)}</textarea>
          <div style="display:flex;gap:6px">
            <button type="button" class="ac-btn" data-do="view" style="flex:1">📷 Use this view</button>
            <button type="button" class="ac-btn" data-do="ring" style="flex:1">◎ Ring the selection</button>
          </div>
          ${s.highlight ? '<button type="button" class="ac-btn" data-do="unring">Remove ring</button>' : ''}
          <select data-f="screenId" style="${inputCss}"><option value="">No screen media</option>${screens.map(sc => `<option value="${esc(sc.id)}" ${sc.id === s.screenId ? 'selected' : ''}>On ${esc(sc.name)}</option>`).join('')}</select>
          ${s.screenId ? `<input data-f="media" value="${esc(s.media)}" style="${inputCss}" placeholder="Screenshot / GIF / video URL (e.g. Settings → Battery)">` : ''}
          <select data-f="action" style="${inputCss}">${actionOptions(s)}</select>
          <input data-f="narration" value="${esc(s.narration)}" style="${inputCss}" placeholder="Voice-over URL (optional, the guide waits for it)">
          <div class="ctrl-row"><span class="ctrl-label">Show for</span><span class="ctrl-val">${s.seconds}s</span></div>
          <input type="range" data-f="seconds" min="2" max="30" step="1" value="${s.seconds}" style="width:100%">
          <div style="display:flex;gap:6px">
            <button type="button" class="ac-btn" data-do="up" style="flex:1">↑</button>
            <button type="button" class="ac-btn" data-do="down" style="flex:1">↓</button>
            <button type="button" class="ac-btn" data-do="try" style="flex:2">▶ Try step</button>
            <button type="button" class="ac-btn" data-do="del" style="flex:1">✕</button>
          </div></div>` : ''}
      </div>`;
    }).join('') || '<div class="hint">No steps yet — frame the first thing to show and press “Add step”.</div>';
    q('#tgSteps').querySelectorAll('[data-toggle]').forEach(el => el.addEventListener('click', () => { open = open === el.dataset.toggle ? null : el.dataset.toggle; renderSteps(); }));
    const s = steps.find(x => x.id === open);
    if (!s) return;
    const box = q(`[data-toggle="${CSS.escape(s.id)}"]`).parentElement;
    box.querySelectorAll('[data-f]').forEach(el => el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
      const f = el.dataset.f;
      if (f === 'action') {
        const [k, ...r] = el.value.split(':'); const ref = r.join(':');
        s.action = !el.value ? null : k === 'part' ? { type: 'part', partId: ref, to: 'toggle' } : k === 'lamp' ? { type: 'lighting', lampId: ref, to: 'toggle' } : { type: 'lighting', mood: ref };
      } else if (f === 'seconds') s.seconds = +el.value;
      else s[f] = el.value;
      changed();
      if (f === 'screenId' || f === 'seconds' || f === 'title') renderSteps();
    }));
    box.querySelectorAll('[data-do]').forEach(el => el.addEventListener('click', () => {
      const i = steps.indexOf(s);
      switch (el.dataset.do) {
        case 'view': s.view = viewNow(); status('Step view updated.'); break;
        case 'ring': {
          const idx = selectedIdx();
          if (!idx.length) { status('Select the button or spot to ring first.'); return; }
          const P = window.S.positions, c = [0, 0, 0];
          for (const k of idx) for (let d = 0; d < 3; d++) c[d] += P[k * 3 + d];
          s.highlight = c.map(v => v / idx.length); status('This step rings the selected spot.'); break;
        }
        case 'unring': s.highlight = null; break;
        case 'up': if (i > 0) [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; break;
        case 'down': if (i < steps.length - 1) [steps[i + 1], steps[i]] = [steps[i], steps[i + 1]]; break;
        case 'del': steps.splice(i, 1); open = null; break;
        case 'try': preview(i); return;
      }
      changed(); renderSteps();
    }));
  }

  function preview(from = 0) {
    const t = state();
    if (!t?.steps.length) { status('Add a step first.'); return; }
    player?.dispose();
    const host = window.renderer?.domElement?.parentElement || document.getElementById('viewport');
    const mesh = window.FumocaSparkGaussian?.getMesh?.();
    try {
      player = new TutorialPlayer(t, { THREE, camera: window.camera, controls: window.controls, host, parent: mesh || window.scene, runAction, project: makeProjector(THREE, window.camera, host) });
      player.start(true);
      if (from) player.go(from);
      status('Previewing — this is what visitors see.');
    } catch (e) { status(e.message); }
  }

  q('#tgScreen').addEventListener('click', () => {
    const idx = selectedIdx();
    try {
      const fit = fitScreenQuad(window.S.positions, idx);
      // face the camera you made it from (you are looking at the screen), so pictures aren't mirrored
      const n = [fit.u[1] * fit.v[2] - fit.u[2] * fit.v[1], fit.u[2] * fit.v[0] - fit.u[0] * fit.v[2], fit.u[0] * fit.v[1] - fit.u[1] * fit.v[0]];
      const cam = window.camera?.position, toCam = cam ? [cam.x - fit.center[0], cam.y - fit.center[1], cam.z - fit.center[2]] : [0, 0, 1];
      const flip = n[0] * toCam[0] + n[1] * toCam[1] + n[2] * toCam[2] < 0;
      screens.push({ id: 'screen' + Date.now().toString(36), name: 'Screen ' + (screens.length + 1), center: fit.center, u: fit.u, v: fit.v, flip });
      renderScreens(); renderSteps(); changed();
      status(`Screen fitted to ${idx.length.toLocaleString()} splats. If media appears on the back, press ⇄.`);
    } catch (e) { status(e.message); }
  });
  q('#tgAdd').addEventListener('click', () => {
    const v = viewNow(); if (!v) return;
    const s = { id: 'step' + Date.now().toString(36), title: `Step ${steps.length + 1}`, text: '', view: v, highlight: null, screenId: '', media: '', action: null, narration: '', seconds: 6 };
    steps.push(s); open = s.id; renderSteps(); changed();
    status('Step added from this view. Give it a title and what to do.');
  });
  q('#tgPreview').addEventListener('click', () => preview(0));
  q('#tgTitle').addEventListener('change', changed);
  q('#tgAuto').addEventListener('change', changed);

  window.addEventListener('fumoca:fileLoaded', () => {
    player?.dispose(); player = null; open = null;
    const t = normalizeTutorial(window._fumocaCurrentRecord?.meta?.present?.tutorial);
    screens = t?.screens || []; steps = t?.steps || [];
    q('#tgTitle').value = t?.title || 'How it works'; q('#tgAuto').checked = !!t?.autoplay;
    renderScreens(); renderSteps(); tryScreens();
  });

  renderScreens(); renderSteps();
  const api = { getTutorial: () => state(), preview, get player() { return player; } };
  window.FumocaTutorial = api;
  return api;
}
