/**
 * FUMOCA Present Tab — all Present tools live in the Present sidebar section
 * Magazine text · Nav · Review video · Save / share (keeps text for viewer)
 */
import {
  initMagazineText, addText, updateText, removeText, applyPreset, clearText, clearLookText,
  exportAll as exportMagazine, importAll as importMagazine, setEditable as setMagEditable, selectText, getSelectedTextId, moveTextLayer,
} from './present-magazine-text.js?v=20261203-effects01';
import { fontOptions, addFontFile, getCustomFonts, restoreFonts, ensureFontsFor } from './present-fonts.js';
import { FILTERS, normalizeFilter, filterLayer } from './present-filters.js';
import inspect from './present-inspect.js';
import {
  initPresentNav, setNavStops, addNavStop, removeNavStop, clearNavStops, flyToStop,
  stopsFromHotspots, exportStops, importStops,
} from './present-nav.js';
import './poster-composer.js?v=20261203-effects01';
import { mountPosterViewport } from './poster-viewport.js?v=20261203-effects01';
import './poster-assets.js?v=20261108-edgeanchor02';
import { mountPosterEditorOverlay as createPosterEditorOverlay } from './poster-editor-overlay.js?v=20261108-splatpick01';
import { mountPosterSceneManager } from './poster-scene-manager.js?v=20261108-multisubject02';
import r2 from '../r2Client.js';
import { savePosterSnapshot } from './poster-cloud-persistence.js';

// Optional 3D editing bridges are loaded only after the original Composer UI
// is mounted. A bridge import/runtime failure must never block the controls.
let posterMultiSubjectReady = false;
let posterStudioTransformReady = false;
let posterBridgeLoadPromise = null;
function loadPosterEditingBridges() {
  if (posterBridgeLoadPromise) return posterBridgeLoadPromise;
  posterBridgeLoadPromise = (async () => {
    const results = await Promise.allSettled([
      import('./poster-multi-subject-studio.js?v=20261108-splatpick01'),
      import('./poster-studio-transform.js?v=20261108-livecanvas01'),
    ]);
    posterMultiSubjectReady = results[0].status === 'fulfilled';
    posterStudioTransformReady = results[1].status === 'fulfilled';
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        console.warn(index === 0 ? '[Poster Composer] Multi-splat bridge unavailable:' : '[Poster Composer] Studio transform bridge unavailable:', result.reason);
      }
    });
    return { multiSubject: posterMultiSubjectReady, studioTransform: posterStudioTransformReady };
  })();
  return posterBridgeLoadPromise;
}

const STORAGE_KEY = 'fumoca_present_v1';
let posterCloudSaveInFlight = false;

async function compressEditorialImage(file, maxEdge = 1600, preserveAlpha = false) {
  if (!file || !/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) throw new Error('Choose a PNG, JPG, WEBP or GIF image.');
  const bitmap = await createImageBitmap(file);
  let scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  let quality = 0.82;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  let dataUrl = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    dataUrl = preserveAlpha ? canvas.toDataURL('image/webp', quality) : canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= 7 * 1024 * 1024) break;
    scale *= 0.88;
    quality = Math.max(0.48, quality - 0.04);
  }
  bitmap.close?.();
  if (!dataUrl || dataUrl.length > 8 * 1024 * 1024) throw new Error('This image is too large to prepare. Try a smaller image or a lower-resolution copy.');
  return dataUrl;
}

function idKey() {
  const q = new URLSearchParams(location.search);
  return (
    q.get('nifId') || q.get('splatId') || q.get('id') ||
    window._fumocaCurrentSplatId ||
    window._fumocaCurrentRecord?.id ||
    'default'
  );
}

function loadLocal() {
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return all[idKey()] || all.default || null;
  } catch { return null; }
}

function saveLocal(data) {
  try {
    const all = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const id = idKey();
    all[id] = data;
    all.default = data;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch (_) {}
}

function payload() {
  return {
    magazine: exportMagazine(),
    nav: exportStops(),
    reviewLayout: window.FumocaReviewVideo?.getLayout?.() || null,
    reviewUrl: (window.FumocaReviewVideo?.getSrc?.() && !String(window.FumocaReviewVideo.getSrc()).startsWith('blob:'))
      ? window.FumocaReviewVideo.getSrc()
      : null,
    poster: window.FumocaPoster?.getState?.() || null,
    platform: window.FumocaPresentation?.getConfig?.() || null,
    rig: window.FumocaRig?.getState?.() || null,
    living: window.FumocaLivingPhoto?.getState?.() || null,
    lighting: window.FumocaLook?.getLighting?.() || null,
    view: window.FumocaLook?.getView?.() || null,
    parts: window.FumocaParts?.getParts?.() || [],
    freeMoves: window.FumocaMotionExtrasStudio?.getFreeMoves?.() || [],
    laces: window.FumocaMotionExtrasStudio?.getLaces?.() || [],
    tutorial: window.FumocaTutorial?.getTutorial?.() || null,
    links: window.FumocaLinks?.getLinks?.() || [],
    tour: window.FumocaTour?.getTour?.() || null,
    collision: window.FumocaCollision?.get?.() || null,
    cameraSolid: window.FumocaCameraSolid ? window.FumocaCameraSolid.get() : true,
    measure: window.FumocaMeasureStudio?.get?.() || null,
    videoMatch: window.FumocaVideoMatch?.get?.() || null,
    cameraPath: window.FumocaCameraPath?.get?.() || null,
    compare: window.FumocaCompare?.get?.() || null,
    effects: window.FumocaFx?.get?.() || null,
    controls: window.FumocaControls?.get?.() || null,
    embedCta: window._fumocaEmbedCta !== undefined ? window._fumocaEmbedCta : (window._fumocaCurrentRecord?.meta?.present?.embedCta || null),
    handoff: window.FumocaHandoffStudio?.getHandoff?.() || null,
    reveal: window.FumocaHandoffStudio?.getReveal?.() || null,
    fonts: getCustomFonts(),
    filter: filterLayer().get(),
    updatedAt: Date.now(),
  };
}

// Keep the saved Present payload in step with the Platform tab.
window.addEventListener('fumoca:platformChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:rigChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:livingChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:lookChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:partsChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:motionExtrasChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:tutorialChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:linksChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:tourChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:collisionChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:measureChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:videoMatchChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:cameraPathChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:compareChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:fxChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:controlsChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:embedCtaChange', () => { try { persist(); } catch (_) {} });
window.addEventListener('fumoca:handoffChange', () => { try { persist(); } catch (_) {} });
// Splat order can change with edits; save the latest right before publishing.
window.addEventListener('fumoca:beforePublish', () => { try { persist(); } catch (_) {} });

function persist() {
  const data = payload();
  saveLocal(data);
  window.__FUMOCA_PRESENT__ = data;
  try {
    const rec = window._fumocaCurrentRecord;
    if (rec) {
      rec.meta = rec.meta || {};
      rec.metadata = rec.metadata || {};
      rec.meta.present = data;
      rec.metadata.present = data;
      if (data.reviewUrl) {
        rec.meta.reviewVideo = { url: data.reviewUrl };
        rec.metadata.reviewVideo = { url: data.reviewUrl };
      }
    }
  } catch (_) {}
  return data;
}

async function savePosterToCloud() {
  if (posterCloudSaveInFlight) return false;
  const button = document.querySelector('[data-act="poster-cloud-save"]');
  const status = document.getElementById('ptpPosterCloudStatus');
  const setStatus = (message, failed = false) => {
    if (!status) return;
    status.textContent = message;
    status.dataset.state = failed ? 'error' : 'ok';
  };
  const record = window._fumocaCurrentRecord;
  const supabase = window._fumocaSupabase || window.supabase;
  if (!record?.id) {
    setStatus('Open a saved NIF asset before saving a poster to the cloud.', true);
    return false;
  }
  posterCloudSaveInFlight = true;
  if (button) { button.disabled = true; button.textContent = 'Saving…'; }
  setStatus('Saving poster to this asset…');
  try {
    const result = await savePosterSnapshot({ record, supabase, r2Client: r2, createSnapshot: payload });
    const { savedData, metadata } = result;
    if (savedData.poster?.composition) {
      try {
        window.FumocaPoster?.updateComposition?.({
          background: savedData.poster.composition.background,
          assets: savedData.poster.composition.assets,
        });
      } catch (syncError) {
        console.warn('[Poster Composer] Cloud save succeeded but live preview could not refresh:', syncError);
      }
    }
    record.meta = metadata;
    record.metadata = { ...metadata };
    window._fumocaCurrentRecord = record;
    // Keep the exact committed snapshot as the local source of truth. Do not
    // rebuild it from live editor state after upload: that could reintroduce
    // browser-local data URLs or drop fields from the cloud-committed payload.
    saveLocal(savedData);
    window.__FUMOCA_PRESENT__ = savedData;
    setStatus('Images uploaded to Cloudflare R2 and poster saved to this NIF asset.');
    return true;
  } catch (error) {
    console.warn('[Poster Composer] Cloud save failed', error);
    setStatus(error?.message || 'Cloud save failed. Your local composition is still saved.', true);
    return false;
  } finally {
    posterCloudSaveInFlight = false;
    if (button) { button.disabled = false; button.textContent = 'Save poster to asset'; }
  }
}

async function copyViewerLink() {
  const data = persist();
  const media = data.poster?.composition;
  const hasLocalMedia = /^data:image\//i.test(media?.background?.value || '') ||
    (media?.assets?.images || []).some(item => /^data:image\//i.test(item.src || ''));
  if (hasLocalMedia) {
    const saved = await savePosterToCloud();
    if (!saved) {
      alert('This composition contains uploaded images. Save it to a saved NIF asset first; then copy a clean viewer link.');
      return;
    }
  }
  let json;
  try {
    json = hasLocalMedia ? '' : btoa(unescape(encodeURIComponent(JSON.stringify({
      magazine: data.magazine,
      nav: data.nav,
      reviewUrl: data.reviewUrl,
      reviewLayout: data.reviewLayout || 'stack',
      poster: data.poster || null,
    }))));
  } catch { json = ''; }
  const id = idKey();
  let base = window._fumocaShareUrl || `${location.origin}/viewer?nifId=${encodeURIComponent(id === 'default' ? '' : id)}`;
  const url = new URL(base, location.origin);
  if (hasLocalMedia) url.searchParams.delete('present');
  if (json) url.searchParams.set('present', json);
  if (data.reviewUrl) url.searchParams.set('review', data.reviewUrl);
  if (data.reviewLayout) url.searchParams.set('rvLayout', data.reviewLayout);
  const str = url.toString();
  navigator.clipboard?.writeText(str).then(
    () => alert('Viewer link copied.\nIncludes magazine text' + (data.reviewUrl ? ' + review video URL' : ' (local video stays on this device only)') + '.'),
    () => prompt('Copy link:', str)
  );
}

function findPresentHost() {
  // Always live inside the Present tab body. Never float on the canvas.
  const tab = document.getElementById('tab-present');
  if (tab) return tab;
  return document.getElementById('panelLeft') || document.body;
}

function syncPresentActive() {
  const tab = document.getElementById('tab-present');
  const open = tab && tab.style.display !== 'none';
  document.body.classList.toggle('present-active', !!open);
}

function renderNavManager() {
  const root = document.getElementById('ptpNavManager');
  if (!root) return;
  const stops = exportStops();
  root.replaceChildren();
  const heading = document.createElement('div');
  heading.className = 'ptp-hint';
  heading.textContent = stops.length ? ('Navigation stops: ' + stops.length + ' · remove any stop below') : 'No navigation stops yet.';
  root.appendChild(heading);
  stops.forEach((stop, index) => {
    const row = document.createElement('div'); row.className = 'ptp-nav-item';
    const label = document.createElement('span'); label.textContent = (index + 1) + '. ' + (stop.label || 'View'); label.title = stop.id;
    const remove = document.createElement('button'); remove.type = 'button'; remove.dataset.removeNav = stop.id; remove.textContent = 'Remove';
    row.append(label, remove); root.appendChild(row);
  });
}

function renderTextManager() {
  const root = document.getElementById('ptpTextManager');
  if (!root) return;
  const items = exportMagazine();
  root.replaceChildren();
  if (!items.length) {
    const hint = document.createElement('div');
    hint.className = 'ptp-hint';
    hint.textContent = 'Add a preset or + Custom text to edit its wording, font, size and color here.';
    root.appendChild(hint);
    return;
  }
  const styles = [
    ['cover', 'Cover'], ['masthead', 'Masthead'], ['deck', 'Clean sans'],
    ['kicker', 'Mono / Kicker'], ['badge', 'Badge'], ['caption', 'Caption'],
    ['body', 'Body text (columns)'], ['dateline', 'Dateline'], ['rule', 'Rule line'],
  ];
  ensureFontsFor(items);
  const fonts = [
    ['"Bebas Neue", Impact, sans-serif', 'Bebas Neue'],
    ['"Cormorant Garamond", Georgia, serif', 'Cormorant Garamond'],
    ['"Playfair Display", Georgia, serif', 'Playfair Display'],
    ['"DM Sans", system-ui, sans-serif', 'DM Sans'],
    ['"Space Grotesk", system-ui, sans-serif', 'Space Grotesk'],
    ['Inter, system-ui, sans-serif', 'Inter'],
    ['Arial, Helvetica, sans-serif', 'Arial'],
    ['Georgia, serif', 'Georgia'],
    ['"Times New Roman", serif', 'Times New Roman'],
    ['"IBM Plex Mono", monospace', 'IBM Plex Mono'],
    ['"Trebuchet MS", sans-serif', 'Trebuchet MS'],
  ];
  items.forEach((item, index) => {
    const card = document.createElement('div');
    card.className = 'ptp-text-item';
    const heading = document.createElement('div');
    heading.className = 'ptp-text-heading';
    heading.textContent = (index + 1) + '. ' + (item.text || 'Text');
    const selected = getSelectedTextId() === item.id;
    card.classList.toggle('is-selected', selected);
    const fields = document.createElement('div');
    fields.className = 'ptp-text-fields';
    fields.innerHTML = `
      <label>Text<input data-text-id="${item.id}" data-text-field="text" value="${escapeAttr(item.text || '')}" /></label>
      <label>Style<select data-text-id="${item.id}" data-text-field="style">${styles.map(([v, label]) => `<option value="${v}" ${(item.style || 'cover') === v ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Font<select data-text-id="${item.id}" data-text-field="fontFamily"><option value="" ${item.fontFamily ? '' : 'selected'}>Style default</option>${fontOptions(item.fontFamily || '')}</select></label>
      <label>Size (px)<input type="number" min="8" max="240" step="1" data-text-id="${item.id}" data-text-field="fontSize" value="${Number(item.fontSize || (item.style === 'cover' ? 64 : item.style === 'masthead' ? 36 : 14))}" /></label>
      <label>Color<input type="color" data-text-id="${item.id}" data-text-field="color" value="${/^#[0-9a-f]{6}$/i.test(item.color || '') ? item.color : '#F2EFE6'}" /></label>
      <label>Box behind<input type="color" data-text-id="${item.id}" data-text-field="bg" value="${/^#[0-9a-f]{6}$/i.test(item.bg || '') ? item.bg : '#000000'}" /></label>
      <label class="ptp-text-check"><input type="checkbox" data-text-id="${item.id}" data-text-field="bgOn" ${item.bg ? 'checked' : ''}> Show box</label>
      <label>Columns<input type="number" min="1" max="4" step="1" data-text-id="${item.id}" data-text-field="columns" value="${Number(item.columns) || 1}" /></label>
      <label class="ptp-text-check"><input type="checkbox" data-text-id="${item.id}" data-text-field="shadowOn" ${item.shadow === false ? '' : 'checked'}> Text shadow</label>
      <label>Align<select data-text-id="${item.id}" data-text-field="align"><option value="left" ${(item.align || 'left') === 'left' ? 'selected' : ''}>Left</option><option value="center" ${item.align === 'center' ? 'selected' : ''}>Center</option><option value="right" ${item.align === 'right' ? 'selected' : ''}>Right</option></select></label>
      <label>Position X<input type="number" min="0" max="100" step="1" data-text-id="${item.id}" data-text-field="sx" value="${Math.round(item.sx ?? 50)}" /></label>
      <label>Position Y<input type="number" min="0" max="100" step="1" data-text-id="${item.id}" data-text-field="sy" value="${Math.round(item.sy ?? 30)}" /></label>
      <label>Weight<select data-text-id="${item.id}" data-text-field="weight">${[300,400,500,600,700,800,900].map(v => `<option value="${v}" ${Number(item.weight || (item.style === 'cover' ? 800 : 600)) === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Tracking (em)<input type="number" min="-0.08" max="0.4" step="0.01" data-text-id="${item.id}" data-text-field="tracking" value="${Number(item.tracking ?? 0.02)}" /></label>
      <label>Opacity %<input type="number" min="0" max="100" step="5" data-text-id="${item.id}" data-text-field="opacity" value="${Math.round((item.opacity ?? 1) * 100)}" /></label>
      <label>Rotation °<input type="number" min="-180" max="180" step="1" data-text-id="${item.id}" data-text-field="rotation" value="${Number(item.rotation) || 0}" /></label>
      <label>Max width %<input type="number" min="10" max="100" step="1" data-text-id="${item.id}" data-text-field="maxWidth" value="${parseFloat(item.maxWidth) || (item.style === 'deck' ? 38 : 42)}" /></label>
      <label class="ptp-text-check"><input type="checkbox" data-text-id="${item.id}" data-text-field="wrap" ${item.wrap ? 'checked' : ''}> Wrap lines</label>
      <label class="ptp-text-check"><input type="checkbox" data-text-id="${item.id}" data-text-field="uppercase" ${item.uppercase !== false ? 'checked' : ''}> Uppercase</label>
      <div class="ptp-text-layer-actions"><button type="button" data-select-text="${item.id}">${selected ? 'Selected' : 'Select layer'}</button><button type="button" data-text-layer="front" data-id="${item.id}" ${item.locked ? 'disabled' : ''}>Bring forward</button><button type="button" data-text-layer="back" data-id="${item.id}" ${item.locked ? 'disabled' : ''}>Send backward</button><button type="button" data-text-layer="lock" data-id="${item.id}">${item.locked ? 'Unlock' : 'Lock'}</button></div>
      <button type="button" data-remove-text="${item.id}" class="ptp-danger">Delete text</button>
    `;
    card.append(heading, fields);
    root.appendChild(card);
  });
}
function escapeAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const initializedPresentPanels = new WeakSet();

function mountPanel() {
  let panel = document.getElementById('fumocaPresentTabPanel');
  if (panel && initializedPresentPanels.has(panel)) {
    const host = findPresentHost();
    if (panel.parentElement !== host || panel !== host.firstElementChild) {
      host.insertBefore(panel, host.firstElementChild);
    }
    host.scrollTop = 0;
    mountPosterSceneManager();
    return panel;
  }
  // A panel can survive a partial Studio initialization without its listeners.
  // Rebuild only that incomplete shell; the composition itself lives in
  // FumocaPoster/local persistence and is not discarded here.
  if (panel) panel.remove();

  panel = document.createElement('div');
  panel.id = 'fumocaPresentTabPanel';
  panel.innerHTML = `
    <header class="ptp-workspace-intro">
      <div class="ptp-workspace-eyebrow">FUMOCA · CREATIVE STUDIO</div>
      <div class="ptp-workspace-heading">Build your scene</div>
      <p>Compose a product experience with 3D subjects, art direction and editorial layers.</p>
      <div class="ptp-workspace-steps"><span>01 · Scene</span><span>02 · Style</span><span>03 · Publish</span></div>
    </header>
    <div class="ptp-section" id="ptpPosterComposer">
      <div class="ptp-title">Poster Composer · fixed canvas</div>
      <div class="ptp-hint">The poster keeps its chosen aspect ratio while the 3D subject can be repositioned, scaled and rotated. Live transforms work in published Spark PLY, legacy PLY and decoded NIF cloud viewers.</div>
      <label class="ptp-poster-field">Preset<select data-poster-field="preset"><option value="product">Product · 4:5</option><option value="story">Story · 9:16</option><option value="editorial">Editorial · 3:4</option><option value="landscape">Landscape · 16:9</option><option value="newspaper">Newspaper</option><option value="tabloid">Tabloid</option><option value="billboard">Billboard · wide</option><option value="polaroid">Instant photo</option><option value="vintage">Vintage poster</option><option value="street">Street poster</option></select></label>
      <label class="ptp-poster-toggle"><input type="checkbox" data-poster-field="enabled"> Enable poster composition</label>
      <label class="ptp-poster-field">Poster zoom <input type="range" min="50" max="250" step="1" value="100" data-poster-field="zoom"><output data-poster-value="zoom">100%</output></label>\n      <label class="ptp-poster-field">3D motion<select data-poster-field="motion"><option value="still">Still · no automatic rotation</option><option value="gentle">Gentle · slow rotation</option><option value="normal">Normal · steady rotation</option><option value="dynamic">Dynamic · faster rotation</option></select></label>
      <div class="ptp-poster-hint">Set the exact subject framing here. Poster mode locks free camera pan and wheel zoom so the composition cannot drift outside the frame.</div>
      <label class="ptp-poster-field">Headline<input type="text" maxlength="160" data-poster-field="title" placeholder="Product title"></label>
      <label class="ptp-poster-toggle"><input type="checkbox" data-poster-field="titleVisible" checked> Show headline · drag it anywhere on the poster</label>
      <div class="ptp-poster-grid">
        <label class="ptp-poster-field">Headline X %<input type="number" min="0" max="100" step="1" value="50" data-poster-field="titleX"></label>
        <label class="ptp-poster-field">Headline Y %<input type="number" min="0" max="100" step="1" value="12" data-poster-field="titleY"></label>
        <label class="ptp-poster-field">Headline rotation °<input type="number" min="-180" max="180" step="1" value="0" data-poster-field="titleRotation"></label>
      </div>
      <div class="ptp-poster-grid">
        <label class="ptp-poster-field">Headline alignment<select data-poster-field="titleAlign"><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select></label>
        <label class="ptp-poster-field">Headline font<select data-poster-field="titleFont"><option value="system-ui, sans-serif">Modern Sans</option><option value="Arial, sans-serif">Arial</option><option value="Georgia, serif">Editorial Serif</option><option value="Impact, sans-serif">Impact</option><option value="monospace">Mono</option></select></label>
        <label class="ptp-poster-field">Headline size<input type="range" min="12" max="120" value="42" data-poster-field="titleSize"><output data-poster-value="titleSize">42 px</output></label>
        <label class="ptp-poster-field">Headline colour<input type="color" value="#ffffff" data-poster-field="titleColor"></label>
      </div>
      <div class="ptp-poster-subtitle">BACKGROUND & ART DIRECTION</div>
      <label class="ptp-poster-field">Background colour<input type="color" data-poster-field="background" value="#10131a"></label>
      <label class="ptp-poster-field">Background style<select data-poster-field="backgroundGradient"><option value="solid">Solid colour</option><option value="sunset">Warm sunset</option><option value="midnight">Midnight editorial</option><option value="ocean">Ocean depth</option><option value="emerald">Emerald luxury</option><option value="paper">Soft paper</option></select></label>
      <div class="ptp-upload-card"><div><strong>Background image</strong><small>Upload background from your device · Use a photo or texture from your computer</small></div><button type="button" data-act="choose-background" class="ptp-upload-button">＋ Choose image</button><input type="file" accept="image/png,image/jpeg,image/webp" data-poster-field="backgroundFile" hidden><span data-upload-name="background">No image selected</span></div>
      <div class="ptp-poster-grid">
        <label class="ptp-poster-field">Image fit<select data-poster-field="backgroundFit"><option value="cover">Fill canvas</option><option value="contain">Contain</option><option value="fill">Stretch</option></select></label>
        <label class="ptp-poster-field">Image position<select data-poster-field="backgroundPosition"><option value="center">Center</option><option value="top">Top</option><option value="bottom">Bottom</option><option value="left">Left</option><option value="right">Right</option></select></label>
        <label class="ptp-poster-field">Background opacity<input type="range" min="0" max="100" value="100" data-poster-field="backgroundOpacity"></label>
        <label class="ptp-poster-field">Background blur<input type="range" min="0" max="30" value="0" data-poster-field="backgroundBlur"></label>
        <label class="ptp-poster-field">Brightness<input type="range" min="20" max="200" value="100" data-poster-field="backgroundBrightness"></label>
      </div>
    <div class="ptp-section">
      <div class="ptp-title">Looks · the scan lives inside the page</div>
      <div class="ptp-row" data-look-row>
        <button type="button" data-poster-look="none" title="Remove the look: back to the plain 3D view">✕ No look</button>
        <button type="button" data-poster-look="newspaper">📰 Newspaper</button>
        <button type="button" data-poster-look="tabloid">Tabloid</button>
        <button type="button" data-poster-look="billboard">Billboard</button>
        <button type="button" data-poster-look="polaroid">Instant photo</button>
        <button type="button" data-poster-look="vintage">Vintage poster</button>
        <button type="button" data-poster-look="street">Street / graffiti</button>
      </div>
      <div class="ptp-status" data-look-status>One look at a time. Each frames the scan its own way; picking another replaces it, and ✕ removes it. Your own text stays.</div>
    </div>
    <div class="ptp-section" data-reveal-section>
      <div class="ptp-title">Reveal · see the scan through…</div>
      <div class="ptp-row" data-reveal-row>
        <button type="button" data-reveal-shape="none">✕ None</button>
        <button type="button" data-reveal-shape="crack">Crack in a wall</button>
        <button type="button" data-reveal-shape="glass">Broken glass</button>
        <button type="button" data-reveal-shape="tear">Torn page</button>
        <button type="button" data-reveal-shape="scar">Stitched scar</button>
        <button type="button" data-reveal-shape="patch">Sewn patch</button>
        <button type="button" data-reveal-shape="hole">Clean hole</button>
      </div>
      <div class="ptp-poster-grid" data-reveal-controls>
        <label class="ptp-poster-field">Surface<select data-reveal-field="cover"><option value="poster">Same as the page</option><option value="wall">Concrete wall</option><option value="paper">Paper</option><option value="dark">Dark</option><option value="glass">Glass pane</option><option value="color">Colour…</option></select></label>
        <label class="ptp-poster-field">Colour<input type="color" value="#1b1d22" data-reveal-field="color"></label>
        <label class="ptp-poster-field">Size<input type="range" min="10" max="140" value="55" data-reveal-field="size"></label>
        <label class="ptp-poster-field">Across<input type="range" min="0" max="100" value="50" data-reveal-field="x"></label>
        <label class="ptp-poster-field">Up / down<input type="range" min="0" max="100" value="50" data-reveal-field="y"></label>
        <label class="ptp-poster-field">Turn<input type="range" min="-180" max="180" value="0" data-reveal-field="rotation"></label>
        <label class="ptp-poster-field">Detail<input type="range" min="0" max="100" value="60" data-reveal-field="edge"></label>
        <label class="ptp-poster-field">Depth<input type="range" min="0" max="100" value="60" data-reveal-field="depth"></label>
      </div>
      <div class="ptp-row" style="margin-top:6px"><button type="button" data-reveal-act="reshape">🎲 New shape</button></div>
      <div class="ptp-status" data-reveal-status>The scan shows only through the opening. Works with or without a look, and on the published page.</div>
      <div class="ptp-hint">Sets the page, its type and a matching filter. Everything stays editable below — wording, fonts, colours, positions, filter and background.</div>
      <div class="ptp-row" style="margin-top:6px"><button type="button" data-act="inspect" class="primary">⛶ Inspect full screen</button></div>
      <div class="ptp-hint">Viewers get the same button: the object leaves the page and fills the screen to turn and zoom, then “Back to the layout” returns.</div>
    </div>
    <div class="ptp-section">
      <div class="ptp-title">Camera filter</div>
      <label class="ptp-poster-field">Filter<select data-filter-field="id">${Object.entries(FILTERS).map(([k, f]) => `<option value="${k}">${f.label}</option>`).join('')}</select></label>
      <label class="ptp-poster-field">Strength<input type="range" min="0" max="100" value="100" data-filter-field="strength"></label>
      <label class="ptp-poster-field">Real colour<select data-filter-field="reveal"><option value="none">Always filtered</option><option value="tap">Shows where the viewer taps</option></select></label>
      <label class="ptp-poster-field">Filter returns after (s, 0 = stays)<input type="number" min="0" max="60" step="1" value="0" data-filter-field="revealBack"></label>
      <div class="ptp-row"><button type="button" data-act="filter-try">Try the tap reveal here</button></div>
      <div class="ptp-hint">Filters change the 3D picture only — your text and layout stay crisp. With “Shows where the viewer taps”, the scan starts in the filter and its true colour spreads out from wherever they tap.</div>
    </div>
    <div class="ptp-section">
      <div class="ptp-title">Additional text & copy layers</div>
      <div class="ptp-row">
        <button type="button" data-act="weekly">WEEKLY</button>
        <button type="button" data-act="48hours">48 HOURS</button>
        <button type="button" data-act="product">Product</button>
        <button type="button" data-act="hero">Hero title</button>
        <button type="button" data-act="luxury">Luxury</button>
        <button type="button" data-act="fashion">Fashion</button>
        <button type="button" data-act="launch">Product launch</button>
        <button type="button" data-act="architecture">Architecture</button>
        <button type="button" data-act="clear-text">Clear text</button>
        <button type="button" data-act="add-custom-text" class="primary">+ Custom text</button>
      </div>
      <div class="ptp-hint">Add subtitles, descriptions, prices, labels and promotional copy. Select a layer, then drag it anywhere on the poster or set exact X/Y, size, rotation and styling.</div>
    </div>
    <div class="ptp-section">
      <div class="ptp-title">Text styling · edit each item</div>
      <div class="ptp-upload-card"><div><strong>Your own fonts</strong><small>Upload any .ttf / .otf / .woff / .woff2 — street, graffiti, your brand font. Saved with the asset so viewers see it too.</small></div><button type="button" data-act="choose-font" class="ptp-upload-button">＋ Add a font</button><input type="file" accept=".ttf,.otf,.woff,.woff2" data-act-file="font" hidden><span data-upload-name="font">Up to 6 fonts · 2.5 MB each</span></div>
      <div id="ptpTextManager" class="ptp-text-manager"></div>
    </div>
      <div class="ptp-poster-subtitle">SUPPORTING IMAGES</div>
      <div class="ptp-upload-card"><div><strong>Supporting images</strong><small>Upload images, logos or textures from your device · Add logos, cut-outs, textures or product photos</small></div><button type="button" data-act="choose-overlays" class="ptp-upload-button">＋ Add images</button><input type="file" accept="image/png,image/jpeg,image/webp" data-poster-field="overlayFile" multiple hidden><span data-upload-name="overlays">Up to 12 images · PNG, JPG or WEBP</span></div>
      <div class="ptp-poster-actions"><button type="button" data-act="clear-overlays">Remove all supporting images</button></div>
      <div id="ptpPosterAssetList" class="ptp-poster-status">No supporting images added yet.</div>
      <div class="ptp-poster-hint">Select, drag and resize image layers on the poster. Set proportional, fixed-pixel or responsive min/max sizing, lock layers, hide them and change their stacking order. These are presentation layers and do not alter the source splat.</div>
      <div class="ptp-poster-grid">
        <label class="ptp-poster-field">Subject X <input type="range" min="0" max="100" value="50" data-poster-field="x"><output data-poster-value="x">50%</output></label>
        <label class="ptp-poster-field">Subject Y <input type="range" min="0" max="100" value="53" data-poster-field="y"><output data-poster-value="y">53%</output></label>
        <label class="ptp-poster-field">Subject scale <input type="range" min="10" max="400" value="100" data-poster-field="scale"><output data-poster-value="scale">1.00×</output></label>
        <label class="ptp-poster-field">Subject rotation <input type="range" min="-180" max="180" value="0" data-poster-field="rotation"><output data-poster-value="rotation">0°</output></label>
      </div>
      <div class="ptp-poster-status" id="ptpPosterStatus">Studio now provides a drag handle over the real 3D viewport. Drag the ring or focus it and use arrow keys; the poster frame shows the selected composition bounds.</div>
      <div class="ptp-poster-actions"><button type="button" data-act="poster-cloud-save" class="primary">Save poster to asset</button><button type="button" data-act="copy" class="ptp-poster-copy">Copy viewer link</button><button type="button" data-act="devices" class="ptp-poster-copy" title="See the published page on a phone, tablet, laptop and desktop">📱 Preview on devices</button></div>
      <div class="ptp-poster-status" id="ptpPosterCloudStatus">Local composition is saved automatically. Cloud save is a separate action.</div>
    </div>
    <div class="ptp-section">
      <div class="ptp-title">Nav · Matterport style</div>
      <div class="ptp-row">
        <button type="button" data-act="add-nav">+ Nav stop</button>
        <button type="button" data-act="from-hs">From hotspots</button>
        <button type="button" data-act="clear-nav">Clear all stops</button>
        <button type="button" data-act="save" class="primary">Save</button>
        <button type="button" data-act="copy" class="primary">Copy viewer link</button>
        <button type="button" data-act="devices">📱 Preview on devices</button>
      </div>
    </div>
    <div class="ptp-section">
      <div id="ptpNavManager" class="ptp-nav-manager"></div>
    </div>
    <div class="ptp-section">
      <div class="ptp-title">Review video</div>
      <div class="ptp-row">
        <button type="button" data-act="pick" class="primary">Upload from device</button>
        <button type="button" data-act="url">Paste URL</button>
        <button type="button" data-act="clear-vid">Clear</button>
      </div>
      <div class="ptp-row" style="margin-top:8px">
        <button type="button" data-video-layout="pip">PIP</button>
        <button type="button" data-video-layout="stack">Stack 50/50</button>
        <button type="button" data-video-layout="split">Split 50/50</button>
        <button type="button" data-video-layout="full">Full video</button>
        <button type="button" data-video-layout="cinema">Cinema</button>
        <button type="button" data-video-layout="bg">BG</button>
        <button type="button" data-video-layout="hidden">Off</button>
      </div>
      <div class="ptp-status" id="ptpVidStatus">Split and Stack share the workspace. Play sits on the video.</div>
    </div>
  `;

  if (!document.getElementById('fumocaPosterComposerStyles')) {
    const style = document.createElement('style');
    style.id = 'fumocaPosterComposerStyles';
    style.textContent = `
      #ptpPosterComposer .ptp-poster-field{display:flex;flex-direction:column;gap:5px;margin:9px 0;color:rgba(255,255,255,.72);font-size:11px}
      #ptpPosterComposer .ptp-upload-card{display:grid;gap:8px;margin:10px 0;padding:12px;border:1px solid rgba(200,255,0,.2);border-radius:11px;background:linear-gradient(145deg,rgba(200,255,0,.07),rgba(255,255,255,.025))}
      #ptpPosterComposer .ptp-upload-card strong{display:block;color:#f3f5eb;font-size:11px;font-weight:700}
      #ptpPosterComposer .ptp-upload-card small,#ptpPosterComposer .ptp-upload-card span{display:block;color:rgba(255,255,255,.48);font-size:10px;line-height:1.4}
      #ptpPosterComposer .ptp-upload-card .ptp-upload-button{justify-self:start;min-width:132px;padding:9px 13px;border:1px solid rgba(200,255,0,.42);border-radius:8px;background:#c8ff00;color:#10131a;font:700 11px Inter,system-ui,sans-serif;cursor:pointer}
      #ptpPosterComposer .ptp-upload-card .ptp-upload-button:hover{background:#d9ff4d;color:#10131a;box-shadow:0 0 18px rgba(200,255,0,.15)}
      #ptpPosterComposer .ptp-poster-field input:not([type=range]),#ptpPosterComposer .ptp-poster-field select{width:100%;min-width:0;padding:8px 9px;border:1px solid rgba(255,255,255,.12);border-radius:8px;background:rgba(255,255,255,.05);color:#fff;font:inherit}
      #ptpPosterComposer .ptp-poster-field input[type=color]{height:34px;padding:3px}
      #ptpPosterComposer .ptp-poster-toggle{display:flex;align-items:center;gap:8px;margin:10px 0;color:rgba(255,255,255,.8);font-size:11px}
      #ptpPosterComposer .ptp-poster-toggle input{accent-color:#c8ff00}
      #ptpPosterComposer .ptp-poster-grid{display:grid;grid-template-columns:1fr 1fr;gap:4px 12px}
      #ptpPosterComposer .ptp-poster-field output{color:#c8ff00;font:10px monospace}
      #ptpPosterComposer .ptp-poster-status{padding:8px 10px;border:1px solid rgba(200,255,0,.16);border-radius:8px;background:rgba(200,255,0,.045);color:rgba(255,255,255,.55);font-size:10px;line-height:1.45}
      #ptpPosterComposer .ptp-poster-subtitle{margin:14px 0 7px;color:#c8ff00;font:700 10px/1.3 monospace;letter-spacing:.1em}
      #ptpPosterComposer .ptp-poster-hint{font-size:10px;line-height:1.45;color:rgba(255,255,255,.55);margin-top:7px}
      #ptpPosterComposer input[type=file]{font-size:10px;padding:7px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);border-radius:8px;color:#ddd;width:100%}
      #ptpPosterAssetList button{margin:5px 5px 0 0;padding:5px 7px;border-radius:6px;border:1px solid rgba(255,255,255,.16);background:#20242b;color:#fff;font-size:10px;cursor:pointer}
      #ptpPosterComposer .ptp-poster-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
      #ptpPosterComposer .ptp-poster-actions button{border:1px solid rgba(200,255,0,.28);border-radius:8px;padding:8px 10px;background:rgba(200,255,0,.09);color:#eaffb0;font:inherit;font-size:10px;cursor:pointer}
      #ptpPosterComposer .ptp-poster-actions button.primary{background:#c8ff00;color:#10131a;font-weight:700}
      #ptpPosterComposer #ptpPosterCloudStatus[data-state="error"]{border-color:rgba(255,90,90,.35);color:#ffb1b1}
      #ptpPosterComposer .ptp-title{color:#c8ff00}
      #fumocaPresentTabPanel .ptp-text-fields .ptp-text-check{display:flex;flex-direction:row;align-items:center;gap:6px;min-height:30px}
      #fumocaPresentTabPanel .ptp-text-fields .ptp-text-check input{accent-color:#c8ff00}
      #fumocaPresentTabPanel .ptp-text-fields .ptp-danger{grid-column:1/-1}
      @media(max-width:520px){#ptpPosterComposer .ptp-poster-grid{grid-template-columns:1fr}}
    `;
    document.head.appendChild(style);
  }

  const host = findPresentHost();
  // #tab-present already contains legacy Media Studio, audio and interaction
  // sections. Append placed the restored Poster Composer after all of them,
  // below the currently visible controls. Put the original composer first so
  // its existing preset/text/image/layer controls are immediately visible.
  if (panel.parentElement !== host || panel !== host.firstElementChild) {
    host.insertBefore(panel, host.firstElementChild);
  }
  host.scrollTop = 0;
  // The original Composer is now in the DOM before optional 3D bridges load.
  console.info('[Poster Composer] Original controls mounted:', {
    host: host.id || host.className || host.tagName,
    panel: !!document.getElementById('fumocaPresentTabPanel'),
    composer: !!panel.querySelector('#ptpPosterComposer'),
    firstChild: host.firstElementChild === panel,
  });
  mountPosterSceneManager();
  syncPresentActive();
  // Poster editor overlay is mounted by tryMount() after #viewport exists.

  const posterRoot = panel.querySelector('#ptpPosterComposer');
  const syncPosterControls = () => {
    const state = window.FumocaPoster?.getState?.();
    if (!state || !posterRoot) return;
    const c = state.composition;
    const syncField = (selector, value, property = 'value') => {
      const input = posterRoot.querySelector(selector);
      if (input && document.activeElement !== input) input[property] = value;
    };
    syncField('[data-poster-field="preset"]', state.preset);
    syncField('[data-poster-field="enabled"]', state.enabled, 'checked');
    syncField('[data-poster-field="zoom"]', String(Math.round((c.framing?.zoom || 1) * 100)));
    const zoomOutput = posterRoot.querySelector('[data-poster-value="zoom"]');
    if (zoomOutput) zoomOutput.textContent = Math.round((c.framing?.zoom || 1) * 100) + '%';
    syncField('[data-poster-field="title"]', c.title?.text || '');
    syncField('[data-poster-field="titleX"]', String(Math.round((c.title?.x ?? .5) * 100)));
    syncField('[data-poster-field="titleY"]', String(Math.round((c.title?.y ?? .12) * 100)));
    syncField('[data-poster-field="titleRotation"]', String(Math.round(c.title?.rotation || 0)));
    syncField('[data-poster-field="titleVisible"]', c.title?.visible !== false, 'checked');
    syncField('[data-poster-field="titleAlign"]', c.title?.align || 'center');
    syncField('[data-poster-field="titleFont"]', c.title?.fontFamily || 'system-ui, sans-serif');
    syncField('[data-poster-field="titleSize"]', String(c.title?.fontSize || 42));
    syncField('[data-poster-field="titleColor"]', /^#[0-9a-f]{6}$/i.test(c.title?.color || '') ? c.title.color : '#ffffff');
    const titleSizeOutput = posterRoot.querySelector('[data-poster-value="titleSize"]');
    if (titleSizeOutput) titleSizeOutput.textContent = (c.title?.fontSize || 42) + ' px';
    syncField('[data-poster-field="background"]', /^#[0-9a-f]{6}$/i.test(c.background?.value || '') ? c.background.value : '#10131a');
    const gradientSelect = posterRoot.querySelector('[data-poster-field="backgroundGradient"]');
    if (gradientSelect) {
      const gradients = {
        sunset: 'linear-gradient(145deg,#2a1427 0%,#8f3b42 48%,#f1a66a 100%)',
        midnight: 'radial-gradient(circle at 50% 35%,#27364b 0%,#111722 58%,#07090e 100%)',
        ocean: 'linear-gradient(145deg,#061a2b 0%,#07516a 55%,#0a9b9a 100%)',
        emerald: 'radial-gradient(circle at 70% 20%,#315b49 0%,#102a25 48%,#071310 100%)',
        paper: 'linear-gradient(145deg,#f0e8d8 0%,#d7cbb5 100%)',
      };
      gradientSelect.value = c.background?.type === 'gradient'
        ? (Object.entries(gradients).find(([, value]) => value === c.background.value)?.[0] || 'solid')
        : 'solid';
    }
    for (const [key, value] of Object.entries({
      backgroundFit: c.background?.fit || 'cover',
      backgroundPosition: c.background?.position || 'center',
      backgroundOpacity: Math.round((c.background?.opacity ?? 1) * 100),
      backgroundBlur: c.background?.blur || 0,
      backgroundBrightness: Math.round((c.background?.brightness ?? 1) * 100),
    })) {
      const input = posterRoot.querySelector(`[data-poster-field="${key}"]`);
      // Preserve the live pointer/keyboard interaction while posterChange fires.
      if (input && document.activeElement !== input) input.value = String(value);
    }
    renderPosterAssetList();
    const selectedSubject = (c.subjects || []).find(item => item.id === state.selectedSubjectId) || c.object;
    for (const key of ['x','y','scale','rotation']) {
      const value = selectedSubject?.[key] ?? 0;
      const input = posterRoot.querySelector(`[data-poster-field="${key}"]`);
      const output = posterRoot.querySelector(`[data-poster-value="${key}"]`);
      if (input && document.activeElement !== input) input.value = String(key === 'x' || key === 'y' ? Math.round(value * 100) : key === 'scale' ? Math.round(value * 100) : Math.round(value));
      if (output) output.textContent = key === 'scale' ? `${Number(value).toFixed(2)}×` : key === 'rotation' ? `${Math.round(value)}°` : `${Math.round(value * 100)}%`;
    }
  };
  let selectedPosterAssetId = null;
  const renderPosterAssetList = () => {
    const root = posterRoot.querySelector('#ptpPosterAssetList');
    if (!root) return;
    const images = window.FumocaPoster?.getState?.()?.composition?.assets?.images || [];
    root.replaceChildren();
    if (!images.length) { root.textContent = 'No supporting images added yet.'; return; }
    images.slice().sort((a,b) => (b.z || 0) - (a.z || 0)).forEach((item) => {
      const row = document.createElement('div');
      row.className = 'ptp-poster-layer-row';
      row.style.cssText = 'display:flex;align-items:center;gap:6px;margin:5px 0;padding:6px;border:1px solid rgba(255,255,255,.1);border-radius:7px';
      const select = document.createElement('button');
      select.type = 'button'; select.textContent = item.name || 'Image layer';
      select.dataset.posterAssetAction = 'select'; select.dataset.posterAssetId = item.id;
      select.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:left';
      const visible = document.createElement('button');
      visible.type = 'button'; visible.textContent = item.visible === false ? 'Show' : 'Hide';
      visible.dataset.posterAssetAction = 'visibility'; visible.dataset.posterAssetId = item.id;
      const lock = document.createElement('button');
      lock.type = 'button'; lock.textContent = item.locked ? 'Unlock' : 'Lock';
      lock.dataset.posterAssetAction = 'lock'; lock.dataset.posterAssetId = item.id;
      const up = document.createElement('button');
      up.type = 'button'; up.textContent = '↑'; up.title = 'Bring forward';
      up.dataset.posterAssetAction = 'up'; up.dataset.posterAssetId = item.id;
      const down = document.createElement('button');
      down.type = 'button'; down.textContent = '↓'; down.title = 'Send backward';
      down.dataset.posterAssetAction = 'down'; down.dataset.posterAssetId = item.id;
      const remove = document.createElement('button');
      remove.type = 'button'; remove.textContent = '×'; remove.title = 'Remove image';
      remove.dataset.posterAssetAction = 'remove'; remove.dataset.posterAssetId = item.id;
      row.append(select, visible, lock, up, down, remove);
      root.appendChild(row);
    });
    const selected = images.find(item => item.id === selectedPosterAssetId);
    if (!selected) return;
    const editor = document.createElement('div');
    editor.className = 'ptp-poster-layer-editor';
    editor.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-top:8px;padding:9px;border:1px solid rgba(200,255,0,.25);border-radius:8px';
    const field = (label, key, value, type = 'number', attrs = '') => {
      const wrap = document.createElement('label');
      wrap.className = 'ptp-poster-field';
      wrap.textContent = label;
      const input = document.createElement('input');
      input.type = type; input.dataset.posterAssetField = key; input.dataset.posterAssetId = selected.id;
      input.value = String(value ?? '');
      if (attrs) input.setAttribute('aria-label', label);
      if (type === 'number') { input.min = key === 'opacity' ? '0' : '1'; input.max = key === 'opacity' ? '100' : key === 'rotation' ? '180' : '4000'; input.step = '1'; }
      wrap.appendChild(input); editor.appendChild(wrap);
    };
    const selectField = (label, key, value, options) => {
      const wrap = document.createElement('label'); wrap.className = 'ptp-poster-field'; wrap.textContent = label;
      const input = document.createElement('select'); input.dataset.posterAssetField = key; input.dataset.posterAssetId = selected.id;
      options.forEach(([v,t]) => { const option = document.createElement('option'); option.value = v; option.textContent = t; input.appendChild(option); });
      input.value = value; wrap.appendChild(input); editor.appendChild(wrap);
    };
    field('Position X %','x',Math.round((selected.x ?? .5)*100));
    field('Position Y %','y',Math.round((selected.y ?? .5)*100));
    selectField('Size behaviour','sizeMode',selected.sizeMode || 'proportional',[
      ['proportional','Proportional'],['fixed','Fixed pixels'],['responsive','Responsive min/max'],
    ]);
    field('Width %','width',Math.round((selected.width || .22)*100));
    field('Fixed width px','fixedWidthPx',selected.fixedWidthPx || 240);
    field('Minimum px','minWidthPx',selected.minWidthPx || 72);
    field('Maximum px','maxWidthPx',selected.maxWidthPx || 720);
    field('Rotation °','rotation',selected.rotation || 0);
    field('Opacity %','opacity',Math.round((selected.opacity ?? 1)*100));
    selectField('Anchor','anchor',selected.anchor || 'free',[
      ['free','Free'],['top-left','Top left'],['top','Top'],['top-right','Top right'],
      ['left','Left'],['center','Center'],['right','Right'],
      ['bottom-left','Bottom left'],['bottom','Bottom'],['bottom-right','Bottom right'],
    ]);
    root.appendChild(editor);
  };
  const applyPosterField = async (e) => {
    const field = e.target.closest?.('[data-poster-field]');
    if (!field || !posterRoot?.contains(field) || !window.FumocaPoster) return;
    const key = field.dataset.posterField;
    if (e.type === 'input' && ['backgroundUrl','backgroundFile','overlayFile'].includes(key)) return;
    if (e.type === 'change' && key === 'backgroundFile' && field.files?.[0]) {
      const label = posterRoot.querySelector('[data-upload-name="background"]');
      if (label) label.textContent = field.files[0].name;
    }
    if (e.type === 'change' && key === 'overlayFile' && field.files?.length) {
      const label = posterRoot.querySelector('[data-upload-name="overlays"]');
      if (label) label.textContent = field.files.length + ' image' + (field.files.length === 1 ? '' : 's') + ' selected';
    }
    if (key === 'preset') window.FumocaPoster.setPreset(field.value);
    else if (key === 'enabled') window.FumocaPoster.setEnabled(field.checked);
    else if (key === 'zoom') window.FumocaPoster.updateComposition({ framing: { zoom: Number(field.value) / 100 } });
    else if (key === 'title') window.FumocaPoster.updateComposition({ title: { text: field.value } });
    else if (key === 'titleVisible') window.FumocaPoster.updateComposition({ title: { visible: field.checked } });
    else if (key === 'titleAlign') window.FumocaPoster.updateComposition({ title: { align: field.value } });
    else if (key === 'titleFont') window.FumocaPoster.updateComposition({ title: { fontFamily: field.value } });
    else if (key === 'titleSize') window.FumocaPoster.updateComposition({ title: { fontSize: Number(field.value) } });
    else if (key === 'titleColor') window.FumocaPoster.updateComposition({ title: { color: field.value } });
    else if (key === 'titleX') window.FumocaPoster.updateComposition({ title: { x: Math.max(0, Math.min(100, Number(field.value))) / 100 } });
    else if (key === 'titleY') window.FumocaPoster.updateComposition({ title: { y: Math.max(0, Math.min(100, Number(field.value))) / 100 } });
    else if (key === 'titleRotation') window.FumocaPoster.updateComposition({ title: { rotation: Math.max(-180, Math.min(180, Number(field.value) || 0)) } });
    else if (key === 'background') window.FumocaPoster.updateComposition({ background: { ...window.FumocaPoster.getState().composition.background, type: 'solid', value: field.value } });
    else if (key === 'backgroundGradient') {
      const gradients = {
        sunset: 'linear-gradient(145deg,#2a1427 0%,#8f3b42 48%,#f1a66a 100%)',
        midnight: 'radial-gradient(circle at 50% 35%,#27364b 0%,#111722 58%,#07090e 100%)',
        ocean: 'linear-gradient(145deg,#061a2b 0%,#07516a 55%,#0a9b9a 100%)',
        emerald: 'radial-gradient(circle at 70% 20%,#315b49 0%,#102a25 48%,#071310 100%)',
        paper: 'linear-gradient(145deg,#f0e8d8 0%,#d7cbb5 100%)',
      };
      if (gradients[field.value]) window.FumocaPoster.updateComposition({ background: { type: 'gradient', value: gradients[field.value] } });
      else window.FumocaPoster.updateComposition({ background: { type: 'solid', value: posterRoot.querySelector('[data-poster-field="background"]').value } });
    }
    else if (key === 'backgroundFit') window.FumocaPoster.updateComposition({ background: { fit: field.value } });
    else if (key === 'backgroundPosition') window.FumocaPoster.updateComposition({ background: { position: field.value } });
    else if (key === 'backgroundOpacity') window.FumocaPoster.updateComposition({ background: { opacity: Number(field.value) / 100 } });
    else if (key === 'backgroundBlur') window.FumocaPoster.updateComposition({ background: { blur: Number(field.value) } });
    else if (key === 'backgroundBrightness') window.FumocaPoster.updateComposition({ background: { brightness: Number(field.value) / 100 } });
    else if (key === 'backgroundUrl') {
      if (!/^https?:\/\//i.test(field.value)) { alert('Enter a valid HTTP or HTTPS image URL.'); return; }
      window.FumocaPoster.updateComposition({ background: { type: 'image', value: field.value } });
      field.value = '';
    }
    else if (key === 'backgroundFile' && field.files?.[0]) {
      try {
        const src = await compressEditorialImage(field.files[0], 2200);
        window.FumocaPoster.updateComposition({ background: { type: 'image', value: src, fit: 'cover' } });
      } catch (error) { alert(error.message || 'Could not load that background image.'); }
      field.value = '';
    }
    else if (key === 'overlayFile' && field.files?.length) {
      try {
        const existing = window.FumocaPoster.getState().composition.assets?.images || [];
        const incoming = await Promise.all(Array.from(field.files).slice(0, 12 - existing.length).map(async (file) => ({
          id: 'img_' + Math.random().toString(36).slice(2, 10),
          name: file.name || 'Supporting image',
          src: await compressEditorialImage(file, 1400, true),
          x: 0.5, y: 0.5, width: 0.22, sizeMode: 'proportional',
          fixedWidthPx: 240, minWidthPx: 72, maxWidthPx: 720, anchor: 'free', locked: false,
          rotation: 0, opacity: 1, z: existing.length + 1,
          fit: 'contain', visible: true,
        })));
        window.FumocaPoster.updateComposition({ assets: { images: [...existing, ...incoming] } });
      } catch (error) { alert(error.message || 'Could not load supporting image.'); }
      field.value = '';
    }
    else if (['x','y','scale','rotation'].includes(key)) {
      const raw = Number(field.value);
      const value = key === 'x' || key === 'y' || key === 'scale' ? raw / 100 : raw;
      const selectedId = window.FumocaPoster.getState().selectedSubjectId;
      if (selectedId) window.FumocaPoster.updateSubject(selectedId, { [key]: value });
      else window.FumocaPoster.updateComposition({ object: { [key]: value } });
    } else return;
    syncPosterControls();
    persist();
  };
  // Capture poster field events at the composer boundary. Some Studio controls
  // sit inside nested panels that stop bubbling; capture keeps every control
  // connected to the same composition API.
  const handlePosterFieldEvent = (event) => {
    const field = event.target.closest?.('[data-poster-field]');
    if (!field || !posterRoot.contains(field)) return;
    Promise.resolve(applyPosterField(event)).then(() => {
      const status = posterRoot.querySelector('#ptpPosterStatus');
      if (status && event.type === 'change') {
        status.textContent = 'Poster updated. Changes are saved locally; use Save poster to asset to publish uploaded media.';
        status.dataset.state = 'ok';
      }
    }).catch((error) => {
      console.error('[FUMOCA Poster] Control update failed:', error);
      const status = posterRoot.querySelector('#ptpPosterStatus');
      if (status) {
        status.textContent = error?.message || 'This poster control could not be applied. Check the browser console for details.';
        status.dataset.state = 'error';
      }
    });
  };
  posterRoot.addEventListener('input', handlePosterFieldEvent, true);
  posterRoot.addEventListener('change', handlePosterFieldEvent, true);
  initializedPresentPanels.add(panel);
  posterRoot.addEventListener('change', (event) => {
    const field = event.target.closest('[data-poster-asset-field]');
    if (!field) return;
    const id = field.dataset.posterAssetId, key = field.dataset.posterAssetField;
    const images = window.FumocaPoster.getState().composition.assets?.images || [];
    const item = images.find(entry => entry.id === id);
    if (!item) return;
    let value = field.value;
    if (key === 'sizeMode') item.sizeMode = value;
    else if (key === 'x' || key === 'y') item[key] = Math.max(0, Math.min(100, Number(value))) / 100;
    else if (key === 'anchor') {
      // Changing an anchor must not teleport the image. Preserve its visible
      // centre, then solve the new anchor point from the unrotated layer size.
      const layer = [...document.querySelectorAll('[data-poster-asset-id]')].find(node => node.dataset.posterAssetId === id);
      const root = layer?.closest('[data-fumoca-poster-assets]');
      const rootRect = root?.getBoundingClientRect();
      if (layer && rootRect?.width && rootRect?.height) {
        const bounds = layer.getBoundingClientRect();
        const width = layer.offsetWidth || bounds.width, height = layer.offsetHeight || bounds.height;
        const angle = (Number(item.rotation) || 0) * Math.PI / 180;
        const anchors = {
          free:[.5,.5], 'top-left':[0,0], top:[.5,0], 'top-right':[1,0],
          left:[0,.5], center:[.5,.5], right:[1,.5],
          'bottom-left':[0,1], bottom:[.5,1], 'bottom-right':[1,1],
        };
        const [ax, ay] = anchors[value] || anchors.free;
        const dx = (.5 - ax) * width, dy = (.5 - ay) * height;
        const centerX = bounds.left + bounds.width / 2, centerY = bounds.top + bounds.height / 2;
        const anchorX = centerX + Math.cos(angle) * dx - Math.sin(angle) * dy;
        const anchorY = centerY + Math.sin(angle) * dx + Math.cos(angle) * dy;
        item.x = Math.max(0, Math.min(1, (anchorX - rootRect.left) / rootRect.width));
        item.y = Math.max(0, Math.min(1, (anchorY - rootRect.top) / rootRect.height));
      }
      item.anchor = value;
    }
    else if (key === 'opacity') item.opacity = Math.max(0, Math.min(1, Number(value) / 100));
    else if (key === 'width') item.width = Math.max(.05, Math.min(1, Number(value) / 100));
    else if (['fixedWidthPx','minWidthPx','maxWidthPx','rotation'].includes(key)) item[key] = Number(value);
    window.FumocaPoster.updateComposition({ assets: { images } });
    persist();
  });
  posterRoot.addEventListener('click', (event) => {
    const action = event.target.closest('[data-poster-asset-action]');
    if (!action) return;
    const id = action.dataset.posterAssetId;
    const images = window.FumocaPoster.getState().composition.assets?.images || [];
    const index = images.findIndex(item => item.id === id);
    if (index < 0) return;
    if (action.dataset.posterAssetAction === 'select') {
      selectedPosterAssetId = id;
      window.FumocaPosterAssets?.select?.(id);
      renderPosterAssetList(); return;
    }
    if (action.dataset.posterAssetAction === 'remove') {
      images.splice(index, 1);
      if (selectedPosterAssetId === id) selectedPosterAssetId = null;
    } else if (action.dataset.posterAssetAction === 'visibility') images[index].visible = images[index].visible === false;
    else if (action.dataset.posterAssetAction === 'lock') images[index].locked = !images[index].locked;
    else if (action.dataset.posterAssetAction === 'up' && index < images.length - 1) [images[index], images[index + 1]] = [images[index + 1], images[index]];
    else if (action.dataset.posterAssetAction === 'down' && index > 0) [images[index], images[index - 1]] = [images[index - 1], images[index]];
    images.forEach((item, i) => { item.z = i + 1; });
    window.FumocaPoster.updateComposition({ assets: { images } });
    persist(); renderPosterAssetList();
  });
  window.addEventListener('fumoca:posterAssetSelected', (event) => {
    selectedPosterAssetId = event.detail?.id || null;
    renderPosterAssetList();
  });
  window.addEventListener('fumoca:posterChange', syncPosterControls);
  syncPosterControls();

  const applyTextField = (e) => {
    const field = e.target.closest?.('[data-text-id][data-text-field]');
    if (!field || !panel.contains(field)) return;
    const key = field.dataset.textField;
    const patch = {};
    if (key === 'fontSize') patch.fontSize = Math.max(8, Math.min(240, Number(field.value) || 14));
    else if (key === 'text') patch.text = field.value;
    else if (key === 'style') patch.style = field.value;
    else if (key === 'fontFamily') patch.fontFamily = field.value;
    else if (key === 'color') patch.color = field.value;
    else if (key === 'align') patch.align = field.value;
    else if (key === 'sx' || key === 'sy') patch[key] = Math.max(0, Math.min(100, Number(field.value) || 0));
    else if (key === 'weight') patch.weight = Math.max(100, Math.min(900, Number(field.value) || 600));
    else if (key === 'tracking') patch.tracking = Math.max(-0.08, Math.min(0.4, Number(field.value) || 0));
    else if (key === 'opacity') patch.opacity = Math.max(0, Math.min(1, Number(field.value) / 100));
    else if (key === 'rotation') patch.rotation = Math.max(-180, Math.min(180, Number(field.value) || 0));
    else if (key === 'maxWidth') patch.maxWidth = Math.max(10, Math.min(100, Number(field.value) || 42)) + '%';
    else if (key === 'wrap' || key === 'uppercase') patch[key] = field.checked;
    else if (key === 'bg') { const on = field.closest('.ptp-text-fields')?.querySelector('[data-text-field="bgOn"]'); if (on) on.checked = true; patch.bg = field.value; }
    else if (key === 'bgOn') { const c = field.closest('.ptp-text-fields')?.querySelector('[data-text-field="bg"]'); patch.bg = field.checked ? (c?.value || '#000000') : ''; }
    else if (key === 'columns') patch.columns = Math.max(1, Math.min(4, Number(field.value) || 1));
    else if (key === 'shadowOn') patch.shadow = field.checked ? undefined : false;
    else return;
    updateText(field.dataset.textId, patch);
    const heading = field.closest('.ptp-text-item')?.querySelector('.ptp-text-heading');
    if (heading && key === 'text') heading.textContent = field.value || 'Text';
    persist();
  };
  // Browsers fire input inconsistently for select/color controls; support both.
  panel.addEventListener('input', applyTextField);
  panel.addEventListener('change', applyTextField);

  // ── looks (newspaper, tabloid, billboard, instant photo, vintage, street) ──
  // One look at a time. A look owns its page shape, framing, text and filter;
  // picking another replaces all of that, and ✕ removes it completely.
  const LAYOUT_FILTER = { newspaper: { id: 'newsprint', reveal: 'tap' }, polaroid: { id: 'polaroid' }, vintage: { id: 'vintage' }, street: { id: 'vivid' }, tabloid: { id: 'none' }, billboard: { id: 'cinematic', strength: 0.6 } };
  const currentLook = () => {
    const st = window.FumocaPoster?.getState?.();
    return st?.enabled ? (st.composition?.look || null) : null;
  };
  function syncLookUI() {
    const look = currentLook();
    panel.querySelectorAll('[data-poster-look]').forEach((b) => {
      const on = b.dataset.posterLook === (look || 'none');
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  function removeLook() {
    clearLookText();
    filterLayer().set({ id: 'none', strength: 1, revealBack: 0, reveal: 'none' });
    try {
      window.FumocaPoster?.updateComposition?.({ look: null });
      // a reveal keeps the page on (it lives on the page); otherwise the
      // plain 3D view comes back
      const reveal = window.FumocaPoster?.getState?.()?.composition?.reveal;
      if (!reveal || reveal.shape === 'none') window.FumocaPoster?.setEnabled?.(false);
    } catch (err) { console.warn('[Present] remove look', err); }
  }
  function applyLook(name) {
    clearLookText();
    try {
      window.FumocaPoster?.setPreset?.(name, { reframe: true });
      window.FumocaPoster?.setEnabled?.(true);
    } catch (err) { console.warn('[Present] look', err); }
    applyPreset(name);
    filterLayer().set({ strength: 1, revealBack: 0, reveal: 'none', id: 'none', ...(LAYOUT_FILTER[name] || {}) });
  }
  panel.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-poster-look]'); if (!b || !panel.contains(b)) return;
    e.stopPropagation();
    const name = b.dataset.posterLook;
    if (name === 'none' || currentLook() === name) removeLook();
    else applyLook(name);
    syncLookUI(); syncFilterUI(); renderTextManager(); persist();
  });
  window.addEventListener('fumoca:posterChange', syncLookUI);

  // ── reveal (crack, broken glass, torn page, scar, patch, hole) ──
  const revealNow = () => window.FumocaPoster?.getState?.()?.composition?.reveal || { shape: 'none' };
  function syncRevealUI() {
    const r = revealNow();
    panel.querySelectorAll('[data-reveal-shape]').forEach((b) => {
      const on = b.dataset.revealShape === (r.shape || 'none');
      b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
    });
    const controls = panel.querySelector('[data-reveal-controls]');
    if (controls) controls.style.display = r.shape && r.shape !== 'none' ? '' : 'none';
    const set = (k, v) => { const el = panel.querySelector(`[data-reveal-field="${k}"]`); if (el && document.activeElement !== el) el.value = v; };
    set('cover', r.cover || 'poster'); set('color', r.color || '#1b1d22');
    set('size', Math.round((r.size ?? 0.55) * 100)); set('x', Math.round((r.x ?? 0.5) * 100)); set('y', Math.round((r.y ?? 0.5) * 100));
    set('rotation', Math.round(r.rotation || 0)); set('edge', Math.round((r.edge ?? 0.6) * 100)); set('depth', Math.round((r.depth ?? 0.6) * 100));
  }
  panel.addEventListener('click', (e) => {
    const shapeBtn = e.target.closest?.('[data-reveal-shape]');
    const reshape = e.target.closest?.('[data-reveal-act="reshape"]');
    if ((!shapeBtn && !reshape) || !panel.contains(e.target)) return;
    e.stopPropagation();
    if (!window.FumocaPoster) return;
    if (reshape) {
      window.FumocaPoster.updateComposition({ reveal: { seed: 1 + Math.floor(Math.random() * 9998) } });
    } else {
      const shape = shapeBtn.dataset.revealShape;
      const cur = revealNow();
      const next = shape === cur.shape ? 'none' : shape;
      // glass reads best as a pane over the scan; walls crack; pages tear
      const cover = next === 'glass' ? 'glass' : next === 'crack' ? (cur.cover === 'poster' ? 'wall' : cur.cover) : next === 'tear' ? (cur.cover === 'glass' ? 'paper' : cur.cover) : cur.cover === 'glass' ? 'poster' : cur.cover;
      window.FumocaPoster.updateComposition({ reveal: { shape: next, cover } });
      if (next !== 'none') window.FumocaPoster.setEnabled(true);
      else if (!window.FumocaPoster.getState().composition.look) window.FumocaPoster.setEnabled(false);
    }
    syncRevealUI(); syncLookUI(); persist();
  });
  const onRevealField = (e) => {
    const el = e.target.closest?.('[data-reveal-field]'); if (!el || !panel.contains(el) || !window.FumocaPoster) return;
    e.stopPropagation();
    const k = el.dataset.revealField;
    const v = k === 'cover' || k === 'color' ? el.value : k === 'rotation' ? Number(el.value) : Number(el.value) / 100;
    const patch = { [k]: v };
    if (k === 'color') patch.cover = revealNow().shape === 'patch' ? revealNow().cover : 'color';
    window.FumocaPoster.updateComposition({ reveal: patch });
    if (k === 'color') { const sel = panel.querySelector('[data-reveal-field="cover"]'); if (sel && patch.cover === 'color') sel.value = 'color'; }
    persist();
  };
  panel.addEventListener('input', onRevealField);
  panel.addEventListener('change', onRevealField);
  window.addEventListener('fumoca:posterChange', syncRevealUI);
  setTimeout(() => { syncLookUI(); syncRevealUI(); }, 0);

  // ── camera filter ──
  function syncFilterUI() {
    const st = filterLayer().get();
    const set = (k, v) => { const el = panel.querySelector(`[data-filter-field="${k}"]`); if (el) el.value = v; };
    set('id', st.id); set('strength', Math.round(st.strength * 100)); set('reveal', st.reveal); set('revealBack', st.revealBack);
  }
  const onFilter = (e) => {
    const el = e.target.closest?.('[data-filter-field]'); if (!el || !panel.contains(el)) return;
    const st = filterLayer().get(), k = el.dataset.filterField;
    st[k] = k === 'strength' ? Number(el.value) / 100 : k === 'revealBack' ? Number(el.value) : el.value;
    filterLayer().set(normalizeFilter(st)); persist();
  };
  panel.addEventListener('input', onFilter);
  panel.addEventListener('change', onFilter);
  // ── your own fonts ──
  panel.addEventListener('change', async (e) => {
    const input = e.target.closest?.('[data-act-file="font"]'); if (!input) return;
    const name = panel.querySelector('[data-upload-name="font"]');
    for (const f of input.files || []) {
      try { await addFontFile(f); if (name) name.textContent = `Added “${f.name}” — pick it in any text's Font list`; }
      catch (err) { if (name) name.textContent = err.message; }
    }
    input.value = ''; renderTextManager(); persist();
  });
  syncFilterUI();

  panel.addEventListener('click', (e) => {
    const uploadAction = e.target.closest?.('[data-act="choose-background"],[data-act="choose-overlays"]');
    if (uploadAction) {
      const key = uploadAction.dataset.act === 'choose-background' ? 'backgroundFile' : 'overlayFile';
      posterRoot.querySelector('[data-poster-field="' + key + '"]')?.click();
      return;
    }
    const selectTextBtn = e.target.closest('button[data-select-text]');
    if (selectTextBtn) { selectText(selectTextBtn.dataset.selectText); renderTextManager(); return; }
    const layerAction = e.target.closest('button[data-text-layer]');
    if (layerAction) {
      const id = layerAction.dataset.id;
      const item = exportMagazine().find(entry => entry.id === id);
      if (!item) return;
      if (layerAction.dataset.textLayer === 'lock') updateText(id, { locked: !item.locked });
      else moveTextLayer(id, layerAction.dataset.textLayer);
      renderTextManager(); persist(); return;
    }
    const removeTextBtn = e.target.closest('button[data-remove-text]');
    if (removeTextBtn) { removeText(removeTextBtn.dataset.removeText); renderTextManager(); persist(); return; }
    const removeNavBtn = e.target.closest('button[data-remove-nav]');
    if (removeNavBtn) { removeNavStop(removeNavBtn.dataset.removeNav); renderNavManager(); persist(); return; }
    const layoutBtn = e.target.closest('[data-video-layout]');
    if (layoutBtn) {
      if (!window.FumocaReviewVideo?.setLayout) {
        alert('Review video is not ready. Hard-refresh the editor, then try again.');
        return;
      }
      const status = panel.querySelector('#ptpVidStatus');
      if (!window.FumocaReviewVideo.getSrc?.() && layoutBtn.dataset.videoLayout !== 'hidden') {
        if (status) status.textContent = 'Upload a video first — then Stack, Split, PIP and the rest place it beside the scan.';
        return;
      }
      window.FumocaReviewVideo.setLayout(layoutBtn.dataset.videoLayout);
      panel.querySelectorAll('[data-video-layout]').forEach((b) =>
        b.classList.toggle('active', b === layoutBtn)
      );
      persist();
      return;
    }
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'add-overlay-url') {
      const url = prompt('Direct image URL (HTTPS recommended)', 'https://');
      if (url && /^https?:\/\//i.test(url)) {
        const images = window.FumocaPoster.getState().composition.assets?.images || [];
        if (images.length >= 12) { alert('A poster can contain up to 12 supporting images.'); return; }
        images.push({ id: 'img_' + Math.random().toString(36).slice(2, 10), name: 'Linked image', src: url, x: 0.5, y: 0.5, width: 0.22, sizeMode: 'proportional', fixedWidthPx: 240, minWidthPx: 72, maxWidthPx: 720, anchor: 'free', locked: false, rotation: 0, opacity: 1, z: images.length + 1, fit: 'contain', visible: true });
        window.FumocaPoster.updateComposition({ assets: { images } }); persist(); renderPosterAssetList();
      }
      return;
    }
    if (act === 'clear-overlays') {
      window.FumocaPoster.updateComposition({ assets: { images: [] } }); persist(); renderPosterAssetList(); return;
    }
    if (act === 'inspect') { inspect.enter(); return; }
    if (act === 'choose-font') { panel.querySelector('[data-act-file="font"]')?.click(); return; }
    if (act === 'filter-try') {
      const L = filterLayer(); const st = L.get();
      if (st.id === 'none') { alert('Pick a filter first.'); return; }
      L.set({ ...st, reveal: 'tap' }); const r = L.el?.getBoundingClientRect();
      if (r) L.revealAt(r.left + r.width / 2, r.top + r.height / 2);
      setTimeout(() => L.set(st), 2600);
      return;
    }
    if (act === 'weekly') applyPreset('weekly');
    if (act === '48hours') applyPreset('48hours');
    if (act === 'product') applyPreset('product');
    if (act === 'hero') applyPreset('hero');
    if (act === 'luxury') applyPreset('luxury');
    if (act === 'fashion') applyPreset('fashion');
    if (act === 'launch') applyPreset('launch');
    if (act === 'architecture') applyPreset('architecture');
    if (['weekly','48hours','product','hero','luxury','fashion','launch','architecture'].includes(act)) renderTextManager();
    if (act === 'poster-cloud-save') { savePosterToCloud(); return; }
    if (act === 'clear-text') { clearText(); renderTextManager(); }
    if (act === 'add-custom-text') {
      const value = prompt('Additional poster text', 'Your text');
      if (value && value.trim()) {
        const item = addText({ text: value.trim(), style: 'deck', mode: 'locked', sx: 50, sy: 30, fontSize: 24, align: 'center', wrap: true });
        selectText(item.id);
        renderTextManager();
      }
    }
    if (act === 'clear-nav') {
      if (confirm('Remove all navigation stops for this asset?')) clearNavStops();
      renderNavManager();
    }
    if (act === 'add-nav') {
      const hs = window._fumocaHotspots?.slice?.(-1)?.[0];
      if (hs && Number.isFinite(hs.wx)) {
        addNavStop({ label: hs.title || 'View', wx: hs.wx, wy: hs.wy, wz: hs.wz, zoom: 1.4 });
      } else addNavStop({ label: 'View', sx: 50, sy: 50, zoom: 1.25 });
    }
    if (act === 'from-hs') setNavStops(stopsFromHotspots(window._fumocaHotspots || []));
    renderNavManager();
    if (act === 'save') {
      persist();
      alert('Present saved for this asset (text + nav). Use Copy viewer link to keep text on the public page.');
    }
    if (act === 'copy') copyViewerLink();
    if (act === 'devices') { persist(); import('./device-preview.js?v=20261218-devices04').then(m => m.openDevicePreview({ presetId: 'phone', landscape: false, mode: 'visitor', refresh: true })).catch(e => alert('Device preview failed: ' + e.message)); }
    if (act === 'pick') {
      if (!window.FumocaReviewVideo?.pickFromDevice) {
        alert('Review video is not ready. Hard-refresh the editor, then try again.');
        return;
      }
      window.FumocaReviewVideo.pickFromDevice({ layout: 'stack' });
    }
    if (act === 'url') {
      const u = prompt('Direct MP4 URL', 'https://');
      if (u?.startsWith('http')) window.FumocaReviewVideo?.set?.(u, { layout: 'stack' });
    }
    if (act === 'clear-vid') {
      window.FumocaReviewVideo?.set?.(null);
      const st = document.getElementById('ptpVidStatus');
      if (st) st.textContent = 'Video cleared';
    }
    persist();
  });

  window.addEventListener('fumoca:reviewVideoLocal', (ev) => {
    const st = document.getElementById('ptpVidStatus');
    if (st && ev.detail?.name) {
      st.textContent = ev.detail.name + ' · session preview. Paste CDN URL + Copy viewer link to share.';
    }
  });

  return panel;
}

export function initPresentTab() {
  // CSS
  if (!document.querySelector('link[href*="present-unified.css"]')) {
    const l = document.createElement('link');
    l.rel = 'stylesheet';
    l.href = 'css/present-unified.css';
    document.head.appendChild(l);
  }

  initMagazineText({ editable: true, onChange: () => persist() });
  initPresentNav({
    onArrive: (s) => window.dispatchEvent(new CustomEvent('fumoca:navArrive', { detail: s })),
    onChange: () => { renderNavManager(); persist(); },
  });
  setMagEditable(true);

  const saved = loadLocal();
  if (saved?.poster && window.FumocaPoster) {
    try {
      if (saved.poster.preset) window.FumocaPoster.setPreset(saved.poster.preset);
      if (saved.poster.composition) window.FumocaPoster.updateComposition(saved.poster.composition);
      window.FumocaPoster.setEnabled(!!saved.poster.enabled);
    } catch (error) { console.warn('[Poster Composer] Could not restore saved composition', error); }
  }
  if (saved?.fonts?.length) restoreFonts(saved.fonts).then(() => renderTextManager());
  if (saved?.filter) setTimeout(() => filterLayer().set(saved.filter), 600);
  if (saved?.magazine?.length) importMagazine(saved.magazine);
  if (saved?.nav?.length) importStops(saved.nav);

  let posterEditorOverlay = null;
  const tryMount = () => {
    // The viewport module can evaluate before the editor's #viewport exists.
    // Re-run its idempotent mount once the Present workspace and viewer are ready.
    mountPanel();
    // Load optional 3D bridges after the Composer UI is visible.
    loadPosterEditingBridges().then(() => {
      try { mountPosterSceneManager(); } catch (error) {
        console.warn('[Poster Composer] Scene manager could not mount:', error);
      }
      try { mountPosterViewport(); } catch (error) {
        console.warn('[Poster Composer] Viewport mount failed:', error);
      }
    }).catch(error => console.warn('[Poster Composer] Optional bridge loading failed:', error));
    mountPosterViewport();
    mountPosterSceneManager();
    renderNavManager();
    renderTextManager();
    const viewport = document.getElementById('viewport');
    if (viewport && window.FumocaPoster) {
      if (!posterEditorOverlay || !viewport.contains(posterEditorOverlay.root)) {
        posterEditorOverlay?.destroy?.();
        posterEditorOverlay = createPosterEditorOverlay({ host: viewport, onCommit: () => persist() });
      } else posterEditorOverlay.refresh?.();
    }
  };
  tryMount();
  [500, 1200, 2500].forEach((t) => setTimeout(tryMount, t));

  // When user clicks Present tab, remount into that panel
  document.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-tab], button, a, .tab');
    if (!t) return;
    const label = (t.textContent || '').toLowerCase();
    if (label.includes('present') || t.getAttribute('data-tab') === 'present') {
      setTimeout(tryMount, 100);
      setTimeout(syncPresentActive, 120);
    }
  });

  window.addEventListener('fumoca:hotspotActivate', (ev) => {
    const h = ev.detail;
    if (!h || !Number.isFinite(h.wx)) return;
    flyToStop({ id: h.id, label: h.title, wx: h.wx, wy: h.wy, wz: h.wz, zoom: h.zoom || 1.35 });
  });

  window.FumocaPresent = {
    save: persist,
    copyViewerLink,
    applyPreset,
    clearText,
    exportMagazine,
    exportStops,
    addText,
    removeNavStop,
    clearNavStops,
  };
}

if (typeof window !== 'undefined') {
  const boot = () => {
    if (window.__fumocaPresentTabBooted) return;
    // Only on editor-like pages
    if (!/\/edit/i.test(location.pathname) && !document.body?.classList?.contains('editor')) {
      // still allow if present tools wanted
    }
    window.__fumocaPresentTabBooted = true;
    try { initPresentTab(); } catch (e) { console.warn('[present-tab]', e); }
  };
  if (document.readyState === 'complete') setTimeout(boot, 400);
  else window.addEventListener('load', () => setTimeout(boot, 400));
}
