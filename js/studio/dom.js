/** Studio DOM helpers shared by the editor modules. */
export const $ = (id) => document.getElementById(id);
export const fmt = (n) => Number(n || 0).toLocaleString();
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const hexToRgb = (h) => {
  const r = parseInt(h.slice(1, 3), 16) / 255;
  const g = parseInt(h.slice(3, 5), 16) / 255;
  const b = parseInt(h.slice(5, 7), 16) / 255;
  return [r, g, b];
};

export function setStatus(msg, type = '') {
  const st = $('statusText'); if (st) st.textContent = msg;
  const sb = $('statusBar'); if (sb) sb.className = type ? type : '';
}

export function setProgress(pct) {
  const pb = $('progressBar'); if (!pb) return;
  pb.style.width = pct + '%';
  if (pct >= 100) setTimeout(() => { const b = $('progressBar'); if (b) b.style.width = '0%'; }, 600);
}

export function showToast(title, msg, type = 'lime') {
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  if (!$('toastTitle') || !$('toastMsg')) t.innerHTML = '<div class="toast-title" id="toastTitle"></div><div class="toast-msg" id="toastMsg"></div>';
  $('toastTitle').textContent = title; $('toastMsg').textContent = msg;
  t.className = `show ${type}`; clearTimeout(t._timer);
  t._timer = setTimeout(() => { t.className = ''; }, 3200);
}
