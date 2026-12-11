/**
 * Studio "Video → 3D" tab.
 *  • Video → 3D: a video plays full frame and, at the moment you pick, the
 *    subject becomes the interactive splat (any object: perfume, car, shoe…).
 *    Line the 3D up with the paused frame (see-through guide), save the view.
 *  • Points → solid reveal: the scan assembles from points into the clean
 *    object when the page opens. Also usable from anywhere via window.FumocaReveal.
 * No AI. Saved with the scene (meta.present.handoff / meta.present.reveal).
 */
import { VideoHandoff, normalizeHandoff, captureCurrentView, applyView } from './video-handoff.js';
import { playReveal, normalizeReveal } from './splat-reveal.js';

const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function mountVideoHandoffPanel(container, { onStatus } = {}) {
  if (!container) return null;
  container.insertAdjacentHTML('beforeend', `
    <section class="section" id="handoffSection">
      <div class="sec-head"><span class="sec-label">Video → 3D</span><span class="sec-badge">NO AI</span></div>
      <div class="sec-body">
        <div class="hint">A video plays full screen. At the moment you pick, the subject turns into this 3D scan, seen from the same angle, and visitors can spin it, zoom and use the hotspots. Works for anything: a perfume, a car, a shoe, a room.</div>
        <input type="file" id="hoFile" accept="video/mp4,video/webm,video/quicktime,video/*" hidden>
        <div style="display:flex;gap:6px;margin-top:8px">
          <button type="button" class="ac-btn" id="hoChoose" style="flex:1">Choose a video</button>
          <button type="button" class="ac-btn" id="hoClear" title="Remove the video">✕</button>
        </div>
        <input type="url" id="hoUrl" class="ac-input" placeholder="…or paste a video link (https://…mp4)" style="width:100%;margin-top:6px">
        <video id="hoPreview" controls muted playsinline preload="metadata" style="display:none;width:100%;margin-top:8px;border-radius:8px;background:#000"></video>
        <button type="button" class="ac-btn full" id="hoMoment" disabled style="margin-top:6px">⏱ Becomes 3D at this moment</button>
        <div class="hint" id="hoMomentInfo">Play or scrub the video, pause where the subject is clearest, then press the button.</div>

        <div class="ctrl-row" style="margin-top:10px"><span class="ctrl-label">Line up the 3D</span><span class="ctrl-val" id="hoViewInfo">not set</span></div>
        <div class="hint">Shows the paused frame over the scan. Spin and zoom the scan until it sits on the subject, then save.</div>
        <div style="display:flex;gap:6px;margin-top:6px">
          <button type="button" class="ac-btn" id="hoGuide" disabled style="flex:1">👁 Show guide</button>
          <button type="button" class="ac-btn lime" id="hoSaveView" style="flex:1">Save this view</button>
        </div>
        <div class="ctrl-row"><span class="ctrl-label">Guide see-through</span><span class="ctrl-val" id="hoGuideOpVal">50%</span></div>
        <input type="range" id="hoGuideOp" min="0.1" max="0.9" step="0.05" value="0.5" style="width:100%">

        <div class="ctrl-row" style="margin-top:10px"><span class="ctrl-label">Transition</span></div>
        <select id="hoStyle" class="ac-select" style="width:100%">
          <option value="scatter">Points → solid (scatter in)</option>
          <option value="rise">Points → solid (rise from the floor)</option>
          <option value="centre">Points → solid (grow from the centre)</option>
          <option value="fade">Simple crossfade</option>
        </select>
        <div class="ctrl-row"><span class="ctrl-label">Transition length</span><span class="ctrl-val" id="hoDurVal">2.2 s</span></div>
        <input type="range" id="hoDur" min="0.6" max="6" step="0.1" value="2.2" style="width:100%">
        <div class="ctrl-row"><span class="ctrl-label">When</span></div>
        <select id="hoTrigger" class="ac-select" style="width:100%">
          <option value="both">At the moment, or earlier if they tap</option>
          <option value="auto">Only at the moment</option>
          <option value="tap">Only when they tap the button</option>
        </select>
        <div class="ctrl-row"><span class="ctrl-label">Button text</span></div>
        <input type="text" id="hoLabel" class="ac-input" maxlength="40" value="Explore in 3D" style="width:100%">
        <div class="ctrl-row"><span class="ctrl-label">Video framing</span></div>
        <select id="hoFit" class="ac-select" style="width:100%"><option value="cover">Fill the screen</option><option value="contain">Show the whole video</option></select>
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="hoBack" checked> "Back to video" button</label>
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px"><input type="checkbox" id="hoOn" checked> Use on the published page</label>
        <div style="display:flex;gap:6px;margin-top:8px">
          <button type="button" class="ac-btn lime" id="hoPlay" disabled style="flex:1">▶ Preview</button>
          <button type="button" class="ac-btn" id="hoStop" style="flex:1">■ Stop</button>
        </div>
        <div class="hint" id="hoStatus" role="status" style="margin-top:8px">Choose a video to begin.</div>
      </div>
    </section>
    <section class="section" id="revealSection">
      <div class="sec-head"><span class="sec-label">Points → solid reveal</span><span class="sec-badge">NO AI</span></div>
      <div class="sec-body">
        <div class="hint">The scan assembles from a scatter of points into the clean object — the splat-training look, in a couple of seconds.</div>
        <div class="ctrl-row" style="margin-top:6px"><span class="ctrl-label">Style</span></div>
        <select id="rvStyle" class="ac-select" style="width:100%">
          <option value="scatter">Scatter in</option><option value="rise">Rise from the floor</option><option value="centre">Grow from the centre</option>
        </select>
        <div class="ctrl-row"><span class="ctrl-label">Length</span><span class="ctrl-val" id="rvDurVal">2.6 s</span></div>
        <input type="range" id="rvDur" min="0.6" max="8" step="0.1" value="2.6" style="width:100%">
        <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:6px"><input type="checkbox" id="rvOn"> Play when the published page opens</label>
        <div style="display:flex;gap:6px;margin-top:8px">
          <button type="button" class="ac-btn lime" id="rvPlay" style="flex:1">▶ Preview reveal</button>
          <button type="button" class="ac-btn" id="rvOut" style="flex:1">Dissolve → points</button>
        </div>
      </div>
    </section>`);

  const q = (s) => container.querySelector(s);
  const status = (m) => { q('#hoStatus').textContent = m; onStatus?.(m); };
  const pv = q('#hoPreview');
  let url = '', at = null, view = null, local = null, guide = null, runner = null;

  const handoff = () => normalizeHandoff({
    enabled: q('#hoOn').checked, url, at: at ?? 0, view,
    style: q('#hoStyle').value, duration: +q('#hoDur').value * 1000, trigger: q('#hoTrigger').value,
    back: q('#hoBack').checked, fit: q('#hoFit').value, label: q('#hoLabel').value,
  });
  const reveal = () => normalizeReveal({ enabled: q('#rvOn').checked, style: q('#rvStyle').value, duration: +q('#rvDur').value * 1000 });
  const changed = () => window.dispatchEvent(new CustomEvent('fumoca:handoffChange', { detail: { handoff: handoff(), reveal: reveal() } }));

  function sync() {
    const has = !!url;
    pv.style.display = has ? 'block' : 'none';
    q('#hoMoment').disabled = !has; q('#hoGuide').disabled = !has; q('#hoPlay').disabled = !has;
    q('#hoMomentInfo').textContent = at == null ? 'Play or scrub the video, pause where the subject is clearest, then press the button.' : `Becomes 3D at ${fmt(at)}.`;
    q('#hoViewInfo').textContent = view ? 'saved' : 'not set';
    q('#hoDurVal').textContent = (+q('#hoDur').value).toFixed(1) + ' s';
    q('#rvDurVal').textContent = (+q('#rvDur').value).toFixed(1) + ' s';
    q('#hoGuideOpVal').textContent = Math.round(+q('#hoGuideOp').value * 100) + '%';
  }

  function setVideo(u, { keep = false } = {}) {
    url = u || '';
    if (!keep) { at = null; }
    if (url) { pv.src = url; pv.load(); } else { pv.removeAttribute('src'); try { pv.load(); } catch (_) {} }
    hideGuide(); sync();
  }

  q('#hoChoose').addEventListener('click', () => q('#hoFile').click());
  q('#hoFile').addEventListener('change', async () => {
    const file = q('#hoFile').files?.[0];
    q('#hoFile').value = '';
    if (!file) return;
    if (file.size > 300 * 1024 * 1024) { status('That video is over 300 MB — please export a smaller copy.'); return; }
    if (local) URL.revokeObjectURL(local);
    local = URL.createObjectURL(file);
    setVideo(local);
    status(`${file.name} · uploading so the published page keeps it…`);
    try {
      const { r2 } = await import('../r2Client.js');
      const key = `handoff/${Date.now()}_${file.name.replace(/[^\w.\-]+/g, '_')}`;
      const res = await r2.from('nif-videos').upload(key, file, { contentType: file.type || 'video/mp4' });
      if (res?.error || !res?.publicUrl) throw res?.error || new Error('no public link');
      url = res.publicUrl; q('#hoUrl').value = url;
      status('Video saved with this scene. Now pick the moment.');
      changed();
    } catch (err) {
      console.warn('[video-handoff] upload', err);
      status('Plays here only for now — sign in and choose it again so the published page keeps it.');
    }
  });
  q('#hoUrl').addEventListener('change', () => {
    const v = q('#hoUrl').value.trim();
    if (!v || v === url) return;   // same link again (e.g. the box losing focus): keep the moment
    if (!normalizeHandoff({ url: v })) { status('That link must start with https://'); return; }
    setVideo(v); status('Video linked. Now pick the moment.'); changed();
  });
  q('#hoClear').addEventListener('click', () => { setVideo(''); q('#hoUrl').value = ''; view = null; sync(); status('Video removed.'); changed(); });

  q('#hoMoment').addEventListener('click', () => {
    at = Math.round(pv.currentTime * 10) / 10; pv.pause(); sync(); changed();
    status(`Becomes 3D at ${fmt(at)}. Now line up the 3D with that frame.`);
  });

  // ── see-through guide: the paused frame over the 3D view ──
  function hideGuide() { guide?.remove(); guide = null; q('#hoGuide').textContent = '👁 Show guide'; }
  function showGuide() {
    const host = document.getElementById('viewport'); if (!host || !url) return;
    hideGuide();
    const g = document.createElement('video');
    g.id = 'fumocaHandoffGuide'; g.src = url; g.muted = true; g.playsInline = true; g.preload = 'auto';
    Object.assign(g.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: q('#hoFit').value,
      opacity: q('#hoGuideOp').value, pointerEvents: 'none', zIndex: '7', mixBlendMode: 'normal' });
    g.addEventListener('loadedmetadata', () => { try { g.currentTime = at ?? pv.currentTime ?? 0; } catch (_) {} }, { once: true });
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.appendChild(g); guide = g;
    q('#hoGuide').textContent = '🙈 Hide guide';
    status('Spin and zoom the scan until it sits on the subject in the frame, then press "Save this view".');
  }
  q('#hoGuide').addEventListener('click', () => (guide ? hideGuide() : showGuide()));
  q('#hoGuideOp').addEventListener('input', () => { if (guide) guide.style.opacity = q('#hoGuideOp').value; sync(); });
  q('#hoSaveView').addEventListener('click', () => {
    view = captureCurrentView();
    sync(); changed();
    status(view ? 'View saved — the 3D will appear exactly here.' : 'No 3D view yet — open a scan first.');
  });

  ['hoStyle', 'hoTrigger', 'hoFit', 'hoBack', 'hoOn', 'hoLabel'].forEach((id) => q('#' + id).addEventListener('change', () => { sync(); changed(); }));
  q('#hoDur').addEventListener('input', sync); q('#hoDur').addEventListener('change', changed);
  ['rvStyle', 'rvOn'].forEach((id) => q('#' + id).addEventListener('change', changed));
  q('#rvDur').addEventListener('input', sync); q('#rvDur').addEventListener('change', changed);

  q('#hoPlay').addEventListener('click', async () => {
    const cfg = handoff();
    if (!cfg) { status('Choose a video first.'); return; }
    hideGuide(); runner?.stop();
    runner = new VideoHandoff({ ...cfg, enabled: true }, { host: document.getElementById('viewport'), onState: (m) => {
      if (m === 'splat') status('Now in 3D — spin it, try the hotspots, or press "Back to video".');
    } });
    // start a little before the moment so you see the handoff straight away
    await runner.start({ from: Math.max(0, (cfg.at || 0) - 2.5) });
    status('Previewing…');
  });
  q('#hoStop').addEventListener('click', () => { runner?.stop(); runner = null; status('Preview stopped.'); });

  q('#rvPlay').addEventListener('click', async () => {
    const r = reveal();
    const ok = await playReveal({ duration: r.duration, style: r.style });
    if (!ok) onStatus?.('Turn on Photoreal (Spark) to see the reveal.');
  });
  q('#rvOut').addEventListener('click', async () => {
    const r = reveal();
    await playReveal({ duration: r.duration, style: r.style, reverse: true, keepHidden: true });
    setTimeout(() => playReveal({ duration: r.duration, style: r.style }), 900);
  });

  window.addEventListener('fumoca:fileLoaded', () => {
    runner?.stop(); runner = null; hideGuide();
    const p = window._fumocaCurrentRecord?.meta?.present || {};
    const h = normalizeHandoff(p.handoff), r = normalizeReveal(p.reveal);
    url = h?.url || ''; at = h ? h.at : null; view = h?.view || null;
    q('#hoUrl').value = url;
    if (h) {
      q('#hoStyle').value = h.style; q('#hoDur').value = h.duration / 1000; q('#hoTrigger').value = h.trigger;
      q('#hoFit').value = h.fit; q('#hoBack').checked = h.back; q('#hoOn').checked = h.enabled; q('#hoLabel').value = h.label;
    }
    if (r) { q('#rvStyle').value = r.style; q('#rvDur').value = r.duration / 1000; q('#rvOn').checked = r.enabled; }
    setVideo(url, { keep: true });
  });

  sync();
  const api = {
    getHandoff: () => { const h = handoff(); return h && h.enabled ? h : (h ? { ...h, enabled: false } : null); },
    getReveal: () => reveal(),
    preview: () => q('#hoPlay').click(),
    get runner() { return runner; },
    goToView: () => view && applyView(view),
  };
  window.FumocaHandoffStudio = api;
  return api;
}
