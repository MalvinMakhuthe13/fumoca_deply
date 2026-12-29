/**
 * Studio entry. Core editor code lives in studio-app.js; optional feature
 * modules load afterwards so a failure in one panel cannot take down Studio.
 */
const statusEl = () => document.getElementById('statusText');

function reportBootError(error) {
  const message = error?.message || String(error);
  console.error('[Studio] boot failed', error);
  const st = statusEl();
  if (st) st.textContent = 'Studio failed to start: ' + message;
  const bar = document.getElementById('statusBar');
  if (bar) bar.className = 'warn';
}

async function loadFeature(label, importer) {
  try {
    await importer();
  } catch (error) {
    console.warn('[Studio] optional module failed:', label, error);
  }
}

try {
  await import('./studio-app.js');
} catch (error) {
  reportBootError(error);
  throw error;
}

// Feature modules that used to share the giant inline script's fate.
// They already ship as separate files; load them with isolation so one
// syntax error cannot prevent the rest of Studio from running.
await Promise.all([
  loadFeature('spark-quality-ui', () => import('../modules/spark-quality-ui.js')),
]);

window.dispatchEvent(new CustomEvent('fumoca:studioReady'));
