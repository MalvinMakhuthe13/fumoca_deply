/**
 * 📚 Object library: keep the objects you cut out of scans (a cap, a can, a
 * shoe, a chair) and drop them into any scene: click where it goes and it
 * stands on that spot, ready to be picked up and moved.
 *
 * Kept in this browser (IndexedDB) on this computer; ⬇ saves one as a .ply
 * file you can open anywhere (＋ Add splat brings it into another scene).
 */
const DB = 'fumoca-library', STORE = 'objects';
const TYPED = (v) => ArrayBuffer.isView(v) && !(v instanceof DataView);

function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(STORE, mode), st = t.objectStore(STORE), out = fn(st); t.oncomplete = () => res(out?.result ?? out); t.onerror = () => rej(t.error); }); }
export const listObjects = () => tx('readonly', st => st.getAll());
export const putObject = (o) => tx('readwrite', st => st.put(o));
export const deleteObject = (id) => tx('readwrite', st => st.delete(id));
export async function getObject(id) { const d = await db(); return new Promise((res, rej) => { const r = d.transaction(STORE).objectStore(STORE).get(id); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }

/** Everything about these splats, kept so they can be put back into any scene. */
export function packObject(S, idx, { name = 'Object', up = [0, 1, 0] } = {}) {
  const n0 = S.alive.length, keys = {};
  for (const [key, v] of Object.entries(S)) {
    if (!TYPED(v) || !v.length || v.length % n0 !== 0 || ['selected', 'alive', 'attrEdited'].includes(key)) continue;
    const stride = v.length / n0; if (stride > 64) continue;
    const out = new v.constructor(idx.length * stride);
    for (let k = 0; k < idx.length; k++) for (let j = 0; j < stride; j++) out[k * stride + j] = v[idx[k] * stride + j];
    keys[key] = { stride, type: v.constructor.name, data: out };
  }
  // where it stands: the middle of its base
  const P = keys.positions.data, ul = Math.hypot(...up) || 1, U = up.map(x => x / ul);
  let c = [0, 0, 0], low = Infinity;
  for (let k = 0; k < idx.length; k++) { c[0] += P[k * 3]; c[1] += P[k * 3 + 1]; c[2] += P[k * 3 + 2]; low = Math.min(low, P[k * 3] * U[0] + P[k * 3 + 1] * U[1] + P[k * 3 + 2] * U[2]); }
  c = c.map(x => x / idx.length);
  const along = c[0] * U[0] + c[1] * U[1] + c[2] * U[2], base = c.map((x, i) => x - U[i] * (along - low));
  let col = [0, 0, 0]; if (keys.colors) { const C = keys.colors.data; for (let k = 0; k < idx.length; k++) for (let j = 0; j < 3; j++) col[j] += C[k * 3 + j] / idx.length; }
  return { id: 'obj' + Date.now().toString(36), name: String(name).slice(0, 60), n: idx.length, keys, base, up: U, colour: col, created: Date.now() };
}

/** Put a kept object into the scene with its base on `at`. Returns the new rows' indices. */
export function placeObject(S, obj, at) {
  const n0 = S.alive.length, add = obj.n, off = at.map((v, i) => v - obj.base[i]);
  for (const [key, v] of Object.entries(S)) {
    if (!TYPED(v) || !v.length || v.length % n0 !== 0) continue;
    const stride = v.length / n0; if (stride > 64) continue;
    const out = new v.constructor((n0 + add) * stride); out.set(v);
    const src = obj.keys[key];
    if (src && src.stride === stride) out.set(src.data.subarray(0, add * stride), n0 * stride);
    else out.fill(key === 'alive' || key === 'attrEdited' ? 1 : key === 'selected' ? 1 : key === 'paintColors' ? -1 : 0, n0 * stride);
    S[key] = out;
  }
  for (let k = 0; k < add; k++) for (let j = 0; j < 3; j++) S.positions[(n0 + k) * 3 + j] += off[j];
  S.attrVersion = (S.attrVersion || 0) + 1;
  return Array.from({ length: add }, (_, k) => n0 + k);
}

export function mountSceneLibrary(host) {
  if (!host || typeof indexedDB === 'undefined') return null;
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'libSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">📚 Object library</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body">
      <div class="hint">Keep what you cut out of scans (a cap, a can, a shoe) and drop it into any scene: click where it goes and it stands there, ready to pick up and move. Kept in this browser; ⬇ saves a .ply you can open anywhere.</div>
      <div style="display:flex;gap:6px;margin-top:6px"><input id="libName" placeholder="Name it, e.g. Black cap" maxlength="60" style="flex:2;min-width:0"><button type="button" class="ac-btn lime" id="libSave" style="flex:1">＋ Keep selection</button></div>
      <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="libMovable" checked> When dropped in: make it movable, with a soft shadow</label>
      <div id="libList" style="margin-top:8px;display:flex;flex-direction:column;gap:4px"></div>
      <div class="hint" id="libInfo"></div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s), info = (m) => { q('#libInfo').textContent = m; };
  let placing = null;
  const up = () => { const pts = window.S?.points, THREE_V = window.camera?.up?.constructor; if (!pts || !THREE_V) return [0, 1, 0]; pts.updateMatrixWorld(true); const v = new THREE_V(0, 1, 0).transformDirection(pts.matrixWorld.clone().invert()); return [v.x, v.y, v.z]; };

  async function render() {
    let items = []; try { items = await listObjects(); } catch (e) { info('This browser does not allow keeping objects: ' + (e.message || e)); }
    const box = q('#libList'); box.innerHTML = items.length ? '' : '<div class="hint">Nothing kept yet. Select an object (✂️ Separate helps), name it, press ＋ Keep.</div>';
    for (const o of items.sort((a, b) => b.created - a.created)) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:6px;align-items:center;font-size:11px;padding:6px 8px;border:1px solid var(--border2);border-radius:8px';
      const c = o.colour.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255));
      row.innerHTML = `<span style="width:16px;height:16px;border-radius:50%;flex:none;background:rgb(${c.join(',')})"></span><span style="flex:1;min-width:0"><b></b><br><span style="opacity:.7">${o.n.toLocaleString()} splats</span></span><button type="button" class="ac-btn lime" data-drop>📍 Drop in</button><button type="button" class="ac-btn" data-dl title="Save as a .ply file">⬇</button><button type="button" class="ac-btn" data-del title="Remove from the library">✕</button>`;
      row.querySelector('b').textContent = o.name;
      row.querySelector('[data-drop]').addEventListener('click', async () => { placing = await getObject(o.id); info(`Click on the scan where “${o.name}” should stand. Esc cancels.`); const vp = document.getElementById('viewport'); if (vp) vp.style.cursor = 'copy'; });
      row.querySelector('[data-dl]').addEventListener('click', async () => {
        const full = await getObject(o.id), S = window.S, hooks = window.FumocaStudioHooks;
        if (!hooks?.plyOf) return;
        // write it out through the scene's own PLY writer: put it in, save it, take it out again
        window.beginStudioHistory?.('Export library object');
        const idx = placeObject(S, full, full.base);
        const blob = hooks.plyOf(idx);
        window.cancelStudioHistory?.() ?? null;
        for (const i of idx) S.alive[i] = 0;
        window.rebuildGeometry?.();
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (o.name.replace(/[^\w -]+/g, '').trim() || 'object') + '.ply'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      });
      row.querySelector('[data-del]').addEventListener('click', async () => { await deleteObject(o.id); render(); });
      box.appendChild(row);
    }
  }
  q('#libSave').addEventListener('click', async () => {
    const S = window.S; if (!S?.selected) return;
    const idx = []; for (let i = 0; i < S.selected.length; i++) if (S.selected[i] && S.alive[i]) idx.push(i);
    if (idx.length < 20) return info('Select the object first (sphere brush, 🧲 Grow, ✂️ Separate).');
    try {
      const o = packObject(S, idx, { name: q('#libName').value.trim() || `Object ${new Date().toLocaleDateString()}`, up: up() });
      await putObject(o); q('#libName').value = '';
      info(`Kept “${o.name}” (${o.n.toLocaleString()} splats). Open any scene and press 📍 Drop in.`); render();
    } catch (e) { info('Could not keep it: ' + (e.message || e) + ' (the browser may be out of space).'); }
  });
  const vp = document.getElementById('viewport');
  vp?.addEventListener('pointerdown', async (ev) => {
    if (!placing || ev.button !== 0) return;
    ev.preventDefault(); ev.stopImmediatePropagation();
    const hit = window.FumocaPickSurface?.(ev.clientX, ev.clientY);
    if (!hit) return info('Click right on the scan (a table, the floor).');
    const obj = placing; placing = null; vp.style.cursor = '';
    const S = window.S;
    window.beginStudioHistory?.('Drop in a library object');
    const idx = placeObject(S, obj, [hit.point.x, hit.point.y, hit.point.z]);
    if (S.fileType !== 'ply') S.fileType = 'ply';
    S.sourceBuffer = null;
    S.selected.fill(0); for (const i of idx) S.selected[i] = 1;
    window.commitStudioHistory?.(); window.rebuildGeometry?.();
    info(`“${obj.name}” is in. ${q('#libMovable').checked ? 'Making it movable…' : ''}`);
    await Promise.resolve(window.FumocaStudioHooks?.commit?.()).catch(() => {});
    window.dispatchEvent(new CustomEvent('fumoca:splatsAdded'));
    if (q('#libMovable').checked) {
      document.querySelector('#leftTabs .ptab[data-tab="parts"]')?.click();
      await new Promise(r => setTimeout(r, 400));
      const k = document.getElementById('ptKind'); if (k) { k.value = 'grabbable'; k.dispatchEvent(new Event('change')); }
      document.getElementById('ptMake')?.click();
      await new Promise(r => setTimeout(r, 300));
      const p = window.FumocaParts?.list?.().slice(-1)[0]; if (p) window.FumocaParts.updatePart?.(p.id, { name: obj.name, shadow: true });
      info(`“${obj.name}” is in, and can be picked up (🎮 Play). Move it with the move tool too.`);
    }
  }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && placing) { placing = null; if (vp) vp.style.cursor = ''; info('Cancelled.'); } });
  render();
  window.FumocaLibrary = { list: listObjects, render };
  return sec;
}
