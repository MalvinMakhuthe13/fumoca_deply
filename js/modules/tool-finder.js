// Find a tool: one search box for everything Studio can do (Ctrl/Cmd+K).
// Typing "repair", "video", "explode", "pick up"... opens the right tab,
// scrolls to the section, unfolds it and flashes it. Every section heading in
// Studio is indexed automatically, and the main features have plain-language
// entries with the words people actually use.

const CURATED = [
  { icon: '📍', name: 'Hotspots', words: 'hotspot pin marker tap click info card button anchor', what: 'Place tappable points on the scan: info cards, images, audio, links, actions.', run: () => window.FumocaHotspotPro?.openPanel(true) },
  { icon: '➕', name: 'Add a hotspot', words: 'new hotspot place pin', what: 'Click the object to drop a hotspot, then fill in what it does.', run: () => { window.FumocaHotspotPro?.openPanel(true); window._fumocaEnterPlaceMode?.(); } },
  { icon: '◯', name: 'Sphere brush (3D selection)', words: 'sphere brush select depth 3d ball selection supersplat part object', what: 'A 3D ball on the surface under the cursor: selects only what is inside it, never the far side. Alt removes, [ ] size.', run: () => window.FumocaStudioHooks?.setMode?.('sphere') },
  { icon: '🎨', name: 'Colour the selection', words: 'colour color tint temperature saturation brightness black white point transparency selection adjust supersplat', what: 'Tint, temperature, saturation, brightness, black/white point and transparency on just the selected splats.', tab: ['leftTabs', 'select'], target: '#selColourSec' },
  { icon: '📏', name: 'Measure sizes', words: 'measure measurement size length width height dimension ruler wheel calibrate scale', what: 'Click two points, or measure the whole object (L × W × H). Shows on the published page and in recordings.', tab: ['leftTabs', 'transform'], target: '#measureBoxBtn' },
  { icon: '🎬', name: 'Video in the scene (matched)', words: 'video match youtube clip projection depth scene play on scan camera match', what: 'Line a clip of the same place up with the scan; it plays on the scan with depth and visitors walk around it.', tab: ['leftTabs', 'handoff'], target: '#vmSec' },
  { icon: '📺', name: 'TV / screen buttons', words: 'tv television screen power on off channel next button press remote phone display', what: 'Guide → a screen with pages (channels). Then a Press-button hotspot → 📺 power or ▶ next.', tab: ['leftTabs', 'guide'], target: '#tgScreens' },
  { icon: '◌', name: 'Hide the hotspot points', words: 'hide hotspot points dots markers invisible press spot hidden clean', what: 'Visitors see no dots; pressing or hovering the spot still works. Per hotspot or all at once.', run: () => window.FumocaHotspotPro?.openPanel(true) },
  { icon: '🧱', name: 'Make it solid (collision)', words: 'collision solid walls voxel physics camera stop wall floor ground shell', what: 'Builds an invisible solid shell from the scan: the camera stops at walls, balls bounce off it. V shows it.', tab: ['leftTabs', 'solid'], target: '#clBuild' },
  { icon: '🚶', name: 'Walk around inside', words: 'walk walkthrough first person ring click to walk room house inside fps', what: 'Visitors walk the scan at eye height: a ring follows the floor, click to go, drag to look.', tab: ['leftTabs', 'solid'], target: '#clWalk' },
  { icon: '⚽', name: 'Throw bouncing balls', words: 'ball balls bounce physics throw game play press button', what: 'Balls bounce off the scan, roll, knock each other and press “press button” hotspots.', tab: ['leftTabs', 'solid'], target: '#clThrow' },
  { icon: '🎥', name: 'Learn a motion from a video', words: 'video learn copy motion real door lid bin flip phone timing feel record film', what: 'Film the real thing opening; Fumoca copies its timing. Save it as a feel for any part.', tab: ['leftTabs', 'parts'], target: '#ptVidSec' },
  { icon: '🎬', name: 'Act it out (hand mocap)', words: 'mocap act out record hand motion drag timing', what: 'Drag a part or bone at your own pace; your timing becomes the animation.', tab: ['leftTabs', 'parts'], target: '#ptAct', note: 'Make or pick a part first; it is in the part editor.' },
  { icon: '🧩', name: 'Make a moving part', words: 'part door lid cap drawer hinge slide twist open close animate', what: 'Select a piece of the scan and make it open, slide, twist or lift.', tab: ['leftTabs', 'parts'], target: '#ptMake' },
  { icon: '🎨', name: 'Colour this part', words: 'colour color recolor recolour paint part red blue tint swatch variant', what: 'Change the colour of one part (a car body, a cap) and offer colour choices to visitors.', tab: ['leftTabs', 'parts'], target: '#ptColorSec' },
  { icon: '🛍️', name: 'Product kits (emulators)', words: 'product kit emulator perfume spray mist snack can bottle lipstick pump suitcase pizza laptop car kitchen', what: 'Pick a product type, select each piece, and every step gets motion, sound, effect and a hotspot.', tab: ['leftTabs', 'parts'], target: '#ptKitSec' },
  { icon: '💥', name: 'Exploded view', words: 'explode exploded apart assemble see inside', what: 'Parts fly apart one after another and come back exactly into place.', tab: ['leftTabs', 'parts'], target: '#ptExSec' },
  { icon: '🎮', name: 'Games: pick things up', words: 'game gamify pick up grab throw carry collision physics goal score bin', what: 'Make objects visitors can pick up, carry, throw and drop into a goal.', tab: ['leftTabs', 'parts'], target: '#ptGrabPlay', note: 'Choose “Can be picked up (games)” in It is a…, then Make part.' },
  { icon: '🩹', name: 'Repair (Photoshop for splats)', words: 'repair fix fast fill clone stamp heal remove sticker reflection hole patch photoshop', what: 'Fast Fill rebuilds a surface from its neighbours; Clone Stamp copies a patch.', tab: ['leftTabs', 'tools'], target: '#sec-repair' },
  { icon: '🧱', name: 'Solid mesh', words: 'mesh solid glb kiri openmvs surface texture print', what: 'Turn the splat into a solid textured mesh. Remove it any time.', tab: ['leftTabs', 'mesh'], target: '#solidMeshSection' },
  { icon: '🦴', name: 'Skeleton / rig', words: 'rig skeleton bone pose person human body animate', what: 'Add a skeleton to a person and pose or animate it.', tab: ['leftTabs', 'rig'], target: '#rigSection' },
  { icon: '🚪', name: 'Closed + open scans (states)', words: 'states closed open half scans line up blend inside door lid compare match', what: 'Line up scans of the same object closed and open, find what moved, and blend between them.', tab: ['leftTabs', 'link'] },
  { icon: '📱', name: 'Interactive screens', words: 'screen phone display slide swipe ui demo feature tablet laptop pages flip book tutorial', what: 'Select the device screen, add pictures or videos as pages; visitors swipe them on the device and tap to go on.', tab: ['leftTabs', 'guide'], target: '#tgScreens' },
  { icon: '🔁', name: 'Every state (closed → half → open)', words: 'states scans half open closed bin lid flip phone real motion poses keyframe', what: 'Scan a part in several states; it moves through every real pose you scanned.', tab: ['leftTabs', 'link'], target: '#lnStatesSec' },
  { icon: '🏠', name: 'House tour', words: 'tour house building walk rooms stops', what: 'Tour stops through a house or building.', tab: ['leftTabs', 'tour'] },
  { icon: '✂️', name: 'Crop / delete', words: 'crop delete remove cut select box lasso', what: 'Select splats with box or lasso, then delete what you don’t want.', tab: ['leftTabs', 'select'] },
  { icon: '🧹', name: 'Clean up floaters', words: 'clean floaters spikes noise flatten tidy', what: 'Remove floaters and spikes, flatten surfaces.', tab: ['leftTabs', 'clean'] },
  { icon: '⬇️', name: 'Sit flat on the grid', words: 'level floor flat upright orient rotate sit', what: 'Find what it stands on and set it flat.', run: () => { window.FumocaViewportHud?.open(); document.getElementById('levelSubjectBtn')?.scrollIntoView({ block: 'nearest' }); flash(document.getElementById('levelSubjectBtn')); } },
  { icon: '🎯', name: 'Fit view', words: 'fit frame zoom focus camera', what: 'Frame what is left, or the selection (key F).', run: () => document.getElementById('hudFitView')?.click() },
  { icon: '🛠️', name: 'Viewport tools', words: 'move rotate scale measure gizmo orbit pan', what: 'Move, rotate, scale, measure and set views.', run: () => { window.FumocaViewportHud?.open(); flash(document.getElementById('viewportTransformHud')); } },
  { icon: '🚀', name: 'Publish', words: 'publish share live post upload', what: 'Publish this scene to Fumoca.', tab: ['rightTabs', 'publish'] },
  { icon: '⎘', name: 'Embed on a website', words: 'embed website iframe client share buy whatsapp qr', what: 'Embed code, Buy/WhatsApp button, visitor stats and QR codes.', tab: ['rightTabs', 'embed'] },
  { icon: '💾', name: 'Export', words: 'export download ply splat video image render', what: 'Download the splat, an image or a video.', tab: ['rightTabs', 'export'] },
  { icon: '✨', name: 'Visual FX', words: 'fx effects glow halo hologram edge', what: 'Glow, halo and other looks.', tab: ['rightTabs', 'vfx'] },
  { icon: '💡', name: 'Lighting & look', words: 'light lighting shadow mood golden night neon look', what: 'Lighting, shadows and light animation.', tab: ['leftTabs', 'look'] },
];

const css = `
#ftBtn{display:inline-flex;align-items:center;gap:6px}
#ftBtn kbd{font:600 9px var(--font-mono,monospace);opacity:.6;border:1px solid rgba(255,255,255,.2);border-radius:4px;padding:1px 4px}
#ftOverlay{position:fixed;inset:0;z-index:200;background:rgba(0,0,0,.45);backdrop-filter:blur(4px);display:none;align-items:flex-start;justify-content:center;padding-top:10vh}
#ftOverlay.open{display:flex}
#ftCard{width:min(620px,94vw);background:rgba(12,14,19,.97);border:1px solid rgba(255,255,255,.12);border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.5);overflow:hidden}
#ftInput{width:100%;box-sizing:border-box;padding:16px 18px;border:0;border-bottom:1px solid rgba(255,255,255,.08);background:transparent;color:#fff;font:500 15px var(--font-body,system-ui);outline:none}
#ftList{max-height:56vh;overflow:auto;padding:6px}
.ft-row{display:flex;gap:12px;align-items:flex-start;padding:9px 12px;border-radius:10px;cursor:pointer}
.ft-row.sel,.ft-row:hover{background:rgba(212,255,0,.09)}
.ft-ico{font-size:18px;line-height:1.2;width:22px;text-align:center}
.ft-name{color:#fff;font:600 13px var(--font-body,system-ui)}
.ft-where{color:var(--lime,#c8ff00);font:600 9px var(--font-mono,monospace);letter-spacing:.06em;text-transform:uppercase;margin-left:8px}
.ft-what{color:rgba(255,255,255,.55);font:400 11.5px/1.4 var(--font-body,system-ui);margin-top:2px}
.ft-empty{padding:18px;color:rgba(255,255,255,.5);font:400 12px var(--font-body,system-ui)}
@keyframes fumocaFlash{0%,100%{box-shadow:0 0 0 0 rgba(212,255,0,0)}20%,60%{box-shadow:0 0 0 3px rgba(212,255,0,.75)}}
.fumoca-flash{animation:fumocaFlash 1.6s ease 2;border-radius:10px}
`;

function flash(el) { if (!el) return; el.classList.remove('fumoca-flash'); void el.offsetWidth; el.classList.add('fumoca-flash'); setTimeout(() => el.classList.remove('fumoca-flash'), 3400); }

function toast(title, msg) {
  if (typeof window.showToast === 'function') { window.showToast(title, msg); return; }
  let t = document.getElementById('ftToast');
  if (!t) { t = document.createElement('div'); t.id = 'ftToast'; t.style.cssText = 'position:fixed;right:18px;bottom:90px;z-index:210;max-width:320px;padding:12px 14px;border-radius:12px;background:rgba(12,14,19,.96);border:1px solid rgba(212,255,0,.35);color:#fff;font:400 12px/1.45 var(--font-body,system-ui);box-shadow:0 12px 30px rgba(0,0,0,.4)'; document.body.appendChild(t); }
  t.innerHTML = `<b style="color:var(--lime,#c8ff00)">${esc(title)}</b><br>${esc(msg)}`; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(() => { t.style.display = 'none'; }, 5000);
}

function tabLabel(side, id) {
  const t = document.querySelector(`#${side} .ptab[data-tab="${id}"]`);
  return (t?.textContent || id).trim();
}

function openTab(side, id) {
  const t = document.querySelector(`#${side} .ptab[data-tab="${id}"]`);
  if (!t) return false;
  // some right tabs sit in an overflow menu: make sure the tab strip shows it
  t.click();
  t.scrollIntoView?.({ block: 'nearest', inline: 'center' });
  return true;
}

function reveal(el) {
  if (!el) return;
  // unfold a collapsed section
  const sec = el.closest('.section') || el;
  const body = sec.querySelector(':scope > .sec-body');
  if (sec.classList.contains('collapsed')) sec.querySelector(':scope > .sec-head')?.click();
  else if (body && getComputedStyle(body).display === 'none') sec.querySelector(':scope > .sec-head')?.click();
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  flash(sec.classList.contains('section') && el === sec ? sec : el);
}

// every section heading in Studio, found automatically
function autoIndex() {
  const out = [], seen = new Set();
  for (const side of ['leftTabs', 'rightTabs']) {
    for (const t of document.querySelectorAll(`#${side} .ptab`)) {
      const id = t.dataset.tab;
      const pane = document.getElementById((side === 'leftTabs' ? 'tab-' : 'rtab-') + id);
      if (!pane) continue;
      for (const lab of pane.querySelectorAll('.sec-label')) {
        const name = lab.textContent.trim().replace(/\s+/g, ' ');
        const key = side + id + name.toLowerCase();
        if (!name || seen.has(key)) continue; seen.add(key);
        out.push({ icon: '•', name, words: name.toLowerCase(), what: '', tab: [side, id], el: lab.closest('.section') || lab, auto: true });
      }
    }
  }
  return out;
}

function score(entry, q) {
  if (!q) return entry.auto ? 0 : 1;
  const hay = (entry.name + ' ' + (entry.words || '') + ' ' + (entry.what || '')).toLowerCase();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  let s = 0;
  for (const term of terms) {
    if (entry.name.toLowerCase().startsWith(term)) s += 6;
    else if (entry.name.toLowerCase().includes(term)) s += 4;
    else if ((entry.words || '').includes(term)) s += 3;
    else if (hay.includes(term)) s += 1;
    else return 0;
  }
  return s + (entry.auto ? 0 : 2);
}

export function go(entry) {
  if (entry.run) { entry.run(); return; }
  if (entry.tab) openTab(entry.tab[0], entry.tab[1]);
  setTimeout(() => {
    const el = entry.el || (entry.target ? document.querySelector(entry.target) : null);
    if (el && el.offsetParent === null && entry.note) {
      // inside something that is not open yet (e.g. the part editor)
      toast('Find a tool', entry.note);
      reveal(el.closest('.section')?.previousElementSibling || document.querySelector(`#${entry.tab[0] === 'leftTabs' ? 'tab-' : 'rtab-'}${entry.tab[1]}`));
      return;
    }
    if (el) reveal(el);
    else if (entry.tab) flash(document.querySelector(`#${entry.tab[0]} .ptab[data-tab="${entry.tab[1]}"]`));
    if (entry.note && el?.offsetParent) toast(entry.name, entry.note);
  }, 120);
}

function mount() {
  if (document.getElementById('ftOverlay')) return;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  const anchor = document.getElementById('hotspotBtn');
  if (anchor) {
    const b = document.createElement('button');
    b.className = 'tb-btn'; b.id = 'ftBtn'; b.title = 'Find any tool (Ctrl+K)';
    b.innerHTML = '🔎 Find a tool <kbd>Ctrl K</kbd>';
    anchor.parentNode.insertBefore(b, anchor);
    b.addEventListener('click', () => open(true));
  }
  const ov = document.createElement('div'); ov.id = 'ftOverlay';
  ov.innerHTML = `<div id="ftCard" role="dialog" aria-label="Find a tool"><input id="ftInput" placeholder="What do you want to do? (e.g. repair, learn from video, explode, colour, pick up)" autocomplete="off"><div id="ftList"></div></div>`;
  document.body.appendChild(ov);
  const input = ov.querySelector('#ftInput'), list = ov.querySelector('#ftList');
  let results = [], selIdx = 0;
  const render = () => {
    const q = input.value.trim();
    const all = [...CURATED, ...autoIndex()];
    results = all.map(e => ({ e, s: score(e, q) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 14).map(x => x.e);
    selIdx = Math.min(selIdx, Math.max(0, results.length - 1));
    list.innerHTML = results.length ? results.map((e, i) => `<div class="ft-row${i === selIdx ? ' sel' : ''}" data-i="${i}"><div class="ft-ico">${e.icon}</div><div><div class="ft-name">${esc(e.name)}${e.tab ? `<span class="ft-where">${esc(tabLabel(e.tab[0], e.tab[1]))}</span>` : ''}</div>${e.what ? `<div class="ft-what">${esc(e.what)}</div>` : ''}</div></div>`).join('') : '<div class="ft-empty">Nothing matches. Try another word, like “door”, “spray”, “clean” or “publish”.</div>';
  };
  const pick = (i) => { const e = results[i]; if (!e) return; open(false); go(e); };
  input.addEventListener('input', () => { selIdx = 0; render(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') { selIdx = Math.min(results.length - 1, selIdx + 1); render(); ev.preventDefault(); }
    else if (ev.key === 'ArrowUp') { selIdx = Math.max(0, selIdx - 1); render(); ev.preventDefault(); }
    else if (ev.key === 'Enter') { pick(selIdx); ev.preventDefault(); }
    else if (ev.key === 'Escape') { open(false); ev.preventDefault(); }
    ev.stopPropagation();
  });
  list.addEventListener('click', (ev) => { const r = ev.target.closest('.ft-row'); if (r) pick(+r.dataset.i); });
  ov.addEventListener('click', (ev) => { if (ev.target === ov) open(false); });
  function open(o) { ov.classList.toggle('open', o); if (o) { input.value = ''; selIdx = 0; render(); input.focus(); } }
  window.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'k' || ev.key === 'K')) { ev.preventDefault(); open(!ov.classList.contains('open')); }
  }, true);
  window.FumocaToolFinder = { open: () => open(true), close: () => open(false), search: (q) => { input.value = q; render(); return results.map(e => e.name); }, go: (name) => { const e = [...CURATED, ...autoIndex()].find(x => x.name === name); if (e) go(e); return !!e; } };
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
