/**
 * Tiny quality-mode picker for Studio and the public viewer.
 * Modes live in spark-preset.js / vendor/fumoca-spark.
 */
import {
  QUALITY_MODES,
  currentQualityMode,
  setQualityMode,
  applyQualityMode,
  sparkPixelRatio,
} from './spark-preset.js';

function sparkRenderer() {
  return window.scene?.getObjectByName?.('fumoca-spark-renderer')
    || window._fumocaPublishedSpark
    || window._fumocaSpark
    || null;
}

function applyEverywhere(mode) {
  const spark = sparkRenderer();
  if (spark) applyQualityMode(spark, mode);
  const renderer = window._fumocaGlRenderer || window.renderer || window._fumocaPlyRenderer;
  if (renderer?.setPixelRatio) {
    const canvas = renderer.domElement;
    const w = canvas?.clientWidth || canvas?.width;
    const h = canvas?.clientHeight || canvas?.height;
    renderer.setPixelRatio(sparkPixelRatio(mode));
    if (w && h) renderer.setSize(w, h, false);
  }
}

export function mountQualityPicker(host) {
  if (!host || host.querySelector?.('#fumocaQualityMode')) return host?.querySelector?.('#fumocaQualityMode');
  const wrap = document.createElement('label');
  wrap.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11px;color:rgba(255,255,255,.7)';
  wrap.innerHTML = 'Quality <select id="fumocaQualityMode" style="background:#11141c;color:#fff;border:1px solid rgba(255,255,255,.15);border-radius:6px;padding:3px 6px"></select>';
  const select = wrap.querySelector('select');
  for (const mode of Object.values(QUALITY_MODES)) {
    const opt = document.createElement('option');
    opt.value = mode.id;
    opt.textContent = mode.label;
    select.appendChild(opt);
  }
  select.value = currentQualityMode();
  select.addEventListener('change', () => {
    const mode = setQualityMode(select.value);
    applyEverywhere(mode);
  });
  window.addEventListener('fumoca:qualityMode', (event) => {
    if (event.detail?.mode) select.value = event.detail.mode;
  });
  host.appendChild(wrap);
  return select;
}

function autoMount() {
  const studio = document.getElementById('cleanViewRow');
  if (studio) mountQualityPicker(studio);
  const viewer = document.getElementById('topbar');
  if (viewer) mountQualityPicker(viewer);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount);
else autoMount();
