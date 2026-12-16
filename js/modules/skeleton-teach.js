/**
 * Teach a part its motion from a video, point by point (a skeleton).
 *
 * The part gets numbered skeleton points on the scan — a lace's joints from
 * its tied end to its tip, a door's hinge and its far edge. You click the
 * same points on the first frame of a video of the real thing; each point is
 * tracked through the video, and the tracks become the part's motion:
 *   • a lace / cable / strap (bend): every joint bends as it did in the video,
 *     so a falling lace falls the way the real one fell (a chain, frame by frame)
 *   • a door / lid (hinge): the opening angle over time, foreshortening included
 *   • anything else: how far it travelled over time
 * Pure maths here (tested); the Studio panel is at the bottom.
 */

// ── tracking: small-patch matching from frame to frame ──
/**
 * Follow points through grey frames ({w,h,data:Float32Array}). pts: [[x,y]] in frame pixels.
 * Returns tracks[k] = [[x,y] per frame]. A point that gets lost stays put.
 */
export function trackPoints(frames, pts, { half = 5, search = 9 } = {}) {
  const tracks = pts.map(p => [[p[0], p[1]]]);
  if (!frames?.length) return tracks;
  const { w, h } = frames[0];
  const tpl = (f, x, y) => { const out = new Float32Array((2 * half + 1) ** 2); let k = 0, m = 0; for (let dy = -half; dy <= half; dy++) for (let dx = -half; dx <= half; dx++) { const X = Math.min(w - 1, Math.max(0, Math.round(x + dx))), Y = Math.min(h - 1, Math.max(0, Math.round(y + dy))); out[k] = f.data[Y * w + X]; m += out[k++]; } m /= out.length; for (let i = 0; i < out.length; i++) out[i] -= m; return out; };
  const ncc = (a, b) => { let ab = 0, aa = 0, bb = 0; for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; } return ab / Math.sqrt(aa * bb + 1e-9); };
  const T = pts.map(p => tpl(frames[0], p[0], p[1]));
  for (let fi = 1; fi < frames.length; fi++) {
    const f = frames[fi];
    pts.forEach((_, k) => {
      const [px, py] = tracks[k][fi - 1];
      let best = -2, bx = px, by = py;
      for (let dy = -search; dy <= search; dy++) for (let dx = -search; dx <= search; dx++) {
        const s = ncc(T[k], tpl(f, px + dx, py + dy)); if (s > best) { best = s; bx = px + dx; by = py + dy; }
      }
      // sub-pixel and a little smoothing; lost (no match) → stay
      if (best < 0.35) { bx = px; by = py; }
      tracks[k].push([bx, by]);
      // the template drifts slowly with the look of the point (light, turning)
      if (best > 0.6) { const nt = tpl(f, bx, by); for (let i = 0; i < T[k].length; i++) T[k][i] = T[k][i] * 0.85 + nt[i] * 0.15; }
    });
  }
  return tracks;
}

const ang = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const wrap = (x) => { while (x > Math.PI) x -= 2 * Math.PI; while (x < -Math.PI) x += 2 * Math.PI; return x; };

/**
 * A chain (lace): tracks of joints root → tip. Per frame, each segment's bend
 * relative to its parent, minus how it sat in the first frame. Returns frames[f] = [rel per segment].
 */
export function chainFromTracks(tracks) {
  const K = tracks.length, F = tracks[0]?.length || 0, out = [];
  if (K < 2) return out;
  const absAt = (f) => { const a = []; for (let j = 0; j < K - 1; j++) a.push(ang(tracks[j][f], tracks[j + 1][f])); return a; };
  const a0 = absAt(0);
  for (let f = 0; f < F; f++) {
    const a = absAt(f), rel = [];
    for (let j = 0; j < K - 1; j++) {
      const d = wrap(a[j] - a0[j]), dp = j ? wrap(a[j - 1] - a0[j - 1]) : 0;
      rel.push(+wrap(d - dp).toFixed(4));
    }
    out.push(rel);
  }
  return out;
}

/**
 * A hinge (door, lid): the hinge point and the far edge. The opening angle per
 * frame: the turn seen on screen, or — when the edge swings toward / away from
 * the camera — how much shorter it looks (foreshortening). Degrees, signed.
 */
export function hingeFromTracks(hinge, tip) {
  const F = hinge.length, out = [];
  const L0 = Math.hypot(tip[0][0] - hinge[0][0], tip[0][1] - hinge[0][1]) || 1, a0 = ang(hinge[0], tip[0]);
  for (let f = 0; f < F; f++) {
    const turn = wrap(ang(hinge[f], tip[f]) - a0), L = Math.hypot(tip[f][0] - hinge[f][0], tip[f][1] - hinge[f][1]);
    const fore = Math.acos(Math.min(1, L / L0));
    out.push(+((Math.abs(turn) >= fore ? turn : Math.sign(turn || 1) * fore) * 180 / Math.PI).toFixed(2));
  }
  return out;
}

/** A turning part (hub, blade tip): turns per minute, from the unwrapped angle over the video. */
export function spinFromTracks(hub, tip, fps) {
  let total = 0;
  for (let f = 1; f < hub.length; f++) total += wrap(ang(hub[f], tip[f]) - ang(hub[f - 1], tip[f - 1]));
  const secs = (hub.length - 1) / (fps || 30);
  return secs > 0 ? Math.abs(total) / (2 * Math.PI) / secs * 60 : 0;
}

/** Any part: how far the points travelled (in frame widths), per frame. */
export function travelFromTracks(tracks, width) {
  const F = tracks[0]?.length || 0, out = [];
  for (let f = 0; f < F; f++) { let s = 0; for (const t of tracks) s += Math.hypot(t[f][0] - t[0][0], t[f][1] - t[0][1]); out.push(s / tracks.length / (width || 1)); }
  return out;
}

/** A 0..1 progress curve (keys) from a per-frame amount, for the part's own timing. */
export function curveFromSeries(series, fps) {
  const max = series.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0) || 1;
  const N = Math.max(1, series.length - 1), step = Math.max(1, Math.ceil(series.length / 120));
  const keys = series.map((v, f) => ({ t: +(f / N).toFixed(4), v: +Math.min(1, Math.max(0, v / max)).toFixed(4) })).filter((_, f) => f % step === 0 || f === N);
  const duration = Math.min(20, Math.max(0.2, (series.length - 1) / fps));
  return { curve: { keys, duration: +duration.toFixed(3) }, peak: max };
}

/** Where the part's skeleton points are on the scan (its own space). */
export function skeletonPoints(part, n = 5) {
  const m = part.motion, b = part.box, c = b.min.map((v, i) => (v + b.max[i]) / 2);
  if (m.type === 'bend') {
    const L = m.length || Math.max(...b.max.map((v, i) => v - b.min[i]));
    return Array.from({ length: n }, (_, k) => m.pivot.map((v, i) => v + m.axis[i] * L * k / (n - 1)));
  }
  if (m.type === 'hinge') {
    // on the hinge line nearest the middle, and the far edge from it
    const a = m.axis, d = c.map((v, i) => v - m.pivot[i]), t = d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
    const onAxis = m.pivot.map((v, i) => v + a[i] * t), out = c.map((v, i) => v - onAxis[i]), L = Math.hypot(...out) || 1;
    const half = b.max.map((v, i) => (v - b.min[i]) / 2), reach = Math.hypot(...half);
    return [onAxis, onAxis.map((v, i) => v + out[i] / L * reach * 0.9)];
  }
  if (m.type === 'twist') {
    const half = b.max.map((v, i) => (v - b.min[i]) / 2), a = m.axis || [0, 1, 0];
    let side = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]; const d = side[0] * a[0] + side[1] * a[1] + side[2] * a[2];
    side = side.map((v, i) => v - a[i] * d); const l = Math.hypot(...side) || 1;
    const reach = Math.max(...half);
    return [c, c.map((v, i) => v + side[i] / l * reach * 0.9)];
  }
  return [c];
}

// ── Studio panel ──
export function mountSkeletonTeach(host, { getPart, setMotion, setPart, getVideo, status, THREE } = {}) {
  const sec = document.createElement('div');
  sec.className = 'section'; sec.id = 'skSec';
  sec.innerHTML = `
    <div class="sec-head"><span class="sec-label">🎯 Teach it from a video, point by point</span><span class="sec-badge">NEW</span></div>
    <div class="sec-body" style="padding:10px">
      <div class="hint">Anchor the video to the scan: the part's numbered points show on the scan; click the same points on the video. Fumoca follows them through the video and the part moves the same way — a falling lace falls like the real one, a door opens at the real speed and angle.</div>
      <div style="display:flex;gap:6px;margin-top:6px">
        <button type="button" class="ac-btn" id="skPoints" style="flex:1" title="Show the part's numbered points on the scan">① Show points on the scan</button>
        <select id="skN" title="How many points along a lace / cable"><option value="3">3 points</option><option value="5" selected>5 points</option><option value="8">8 points</option></select>
      </div>
      <div class="hint" id="skHow" style="margin-top:6px">Choose the video above (🎥 Learn a motion from a video), then click ① on the video, then ②, …</div>
      <div style="position:relative;margin-top:6px"><canvas id="skCanvas" width="320" height="180" style="width:100%;border-radius:8px;background:#000;cursor:crosshair;display:block"></canvas></div>
      <div class="ctrl-row"><span class="ctrl-label">Video frame</span><span class="ctrl-val" id="skFVal">0</span></div>
      <input type="range" id="skF" min="0" max="0" value="0" style="width:100%">
      <label style="display:flex;gap:6px;align-items:center;font-size:11px;margin-top:4px"><input type="checkbox" id="skMirror"> The video sees it from the other side (mirror)</label>
      <div class="btn-grid col2" style="margin-top:6px">
        <button type="button" class="ac-btn lime full" id="skGo" disabled>🎯 Follow the points &amp; teach</button>
        <button type="button" class="ac-btn full" id="skPlay" disabled>▶ Play video + scan</button>
        <button type="button" class="ac-btn full" id="skClear">Clear points</button>
      </div>
    </div>`;
  host.appendChild(sec);
  const q = (s) => sec.querySelector(s);
  let marks = [], tracks = null, imgs = [], markers = null;
  const need = () => { const p = getPart(); if (!p) return 0; return p.motion.type === 'bend' ? +q('#skN').value : p.motion.type === 'hinge' || p.motion.type === 'twist' ? 2 : 1; };
  const vid = () => getVideo?.();
  function draw() {
    const v = vid(), cv = q('#skCanvas'), g = cv.getContext('2d');
    if (!v?.frames?.length) { g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#888'; g.font = '12px system-ui'; g.fillText('Choose a video above first', 12, 24); return; }
    const f = +q('#skF').value, fr = v.frames[Math.min(f, v.frames.length - 1)];
    if (cv.width !== fr.w || cv.height !== fr.h) { cv.width = fr.w; cv.height = fr.h; }
    if (!imgs[f]) { const im = g.createImageData(fr.w, fr.h); for (let k = 0; k < fr.w * fr.h; k++) { const c = fr.data[k] * 255; im.data[k * 4] = im.data[k * 4 + 1] = im.data[k * 4 + 2] = c; im.data[k * 4 + 3] = 255; } imgs[f] = im; }
    g.putImageData(imgs[f], 0, 0);
    const pts = tracks ? tracks.map(t => t[Math.min(f, t.length - 1)]) : marks;
    g.lineWidth = 2; g.strokeStyle = '#c8ff00'; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]))); g.stroke();
    pts.forEach((p, i) => { g.fillStyle = '#c8ff00'; g.beginPath(); g.arc(p[0], p[1], 6, 0, 7); g.fill(); g.fillStyle = '#111'; g.font = 'bold 9px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(i + 1), p[0], p[1] + 0.5); });
    q('#skFVal').textContent = `${f} / ${v.frames.length - 1}`;
    const n = need();
    q('#skHow').textContent = !getPart() ? 'Pick a part first (Edit).' : marks.length < n ? `Click point ${marks.length + 1} of ${n} on the video (where it is on the scan).` : tracks ? 'Taught. Press ▶ to compare, or move the frame slider to check the tracking.' : 'All points placed: press 🎯 Follow the points & teach.';
    q('#skGo').disabled = !(marks.length >= n && n > 0);
  }
  q('#skCanvas').addEventListener('click', (e) => {
    const v = vid(); if (!v?.frames?.length || tracks) return;
    if (+q('#skF').value !== 0) { q('#skF').value = 0; }
    const r = e.target.getBoundingClientRect(), cv = q('#skCanvas');
    if (marks.length >= need()) return;
    marks.push([(e.clientX - r.left) / r.width * cv.width, (e.clientY - r.top) / r.height * cv.height]);
    draw();
  });
  q('#skF').addEventListener('input', draw);
  q('#skN').addEventListener('change', () => { marks = []; tracks = null; showScanPoints(); draw(); });
  q('#skClear').addEventListener('click', () => { marks = []; tracks = null; q('#skPlay').disabled = true; draw(); });
  function showScanPoints() {
    const p = getPart(); if (!p || !THREE || !window.scene) return;
    markers?.parent?.remove(markers);
    markers = new THREE.Group(); markers.name = 'fumoca-skeleton-points'; markers.renderOrder = 80;
    const pts = skeletonPoints(p, need());
    pts.forEach((pt, i) => {
      const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
      g.fillStyle = '#c8ff00'; g.beginPath(); g.arc(32, 32, 28, 0, 7); g.fill(); g.fillStyle = '#111'; g.font = 'bold 34px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(i + 1), 32, 34);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, sizeAttenuation: false }));
      sp.scale.set(0.035, 0.035, 1); sp.position.set(...pt); sp.renderOrder = 80; markers.add(sp);
    });
    if (pts.length > 1) markers.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts.map(v => new THREE.Vector3(...v))), new THREE.LineBasicMaterial({ color: 0xc8ff00, depthTest: false })));
    (window.S?.points || window.scene).add(markers);
    status?.(`The part's ${pts.length} point${pts.length > 1 ? 's are' : ' is'} on the scan (numbered). Click the same places on the video, in order.`);
  }
  q('#skPoints').addEventListener('click', () => { showScanPoints(); draw(); });
  q('#skGo').addEventListener('click', async () => {
    const v = vid(), p = getPart(); if (!v?.frames?.length || !p) return;
    q('#skGo').disabled = true; status?.('Following the points through the video…');
    await new Promise(r => setTimeout(r, 30));
    tracks = trackPoints(v.frames, marks);
    const fps = v.fps || 30, mirror = q('#skMirror').checked ? -1 : 1;
    if (p.motion.type === 'bend' && tracks.length >= 2) {
      const frames = chainFromTracks(tracks).map(r => r.map(a => +(a * mirror).toFixed(4)));
      // keep it light: at most 150 frames
      const step = Math.max(1, Math.ceil(frames.length / 150)), kept = frames.filter((_, i) => i % step === 0);
      setMotion({ chain: { n: tracks.length, frames: kept }, curve: { keys: [{ t: 0, v: 0 }, { t: 1, v: 1 }], duration: +Math.min(20, Math.max(0.2, (frames.length - 1) / fps)).toFixed(3) } });
      status?.(`Taught: ${tracks.length} points over ${(frames.length / fps).toFixed(1)} s. The lace moves the way it moved in the video (▶ to compare).`);
    } else if (p.motion.type === 'twist' && tracks.length >= 2) {
      // a propeller / wheel / fan: point ① the middle, ② a blade tip — how fast it turns
      const rpm = spinFromTracks(tracks[0], tracks[1], fps);
      if (rpm > 0) { setPart?.({ spin: Math.min(3000, Math.round(rpm)) }); status?.(`Taught: it turns at about ${Math.round(rpm)} turns a minute, as in the video. (Very fast blades blur on camera: if it looks too slow, raise “keeps going” by hand.)`); }
      else status?.('It did not turn in the video: point ② must be on a blade tip.');
    } else if (p.motion.type === 'hinge' && tracks.length >= 2) {
      const deg = hingeFromTracks(tracks[0], tracks[1]).map(d => d * mirror), { curve, peak } = curveFromSeries(deg, fps);
      setMotion({ angle: Math.max(-179, Math.min(179, Math.round(peak))), curve });
      status?.(`Taught: it opens ${Math.abs(Math.round(peak))}° over ${curve.duration.toFixed(1)} s, at the speed in the video.`);
    } else {
      const { curve } = curveFromSeries(travelFromTracks(tracks, v.width), fps);
      setMotion({ curve });
      status?.(`Taught the timing: ${curve.duration.toFixed(1)} s, as in the video.`);
    }
    q('#skPlay').disabled = false; draw();
  });
  // video and scan side by side, in step
  q('#skPlay').addEventListener('click', () => {
    const v = vid(), p = getPart(); if (!v?.frames?.length || !p) return;
    const fps = v.fps || 30, n = v.frames.length, t0 = performance.now(), a = window.FumocaParts;
    const step = (now) => {
      const f = Math.min(n - 1, Math.floor((now - t0) / 1000 * fps));
      q('#skF').value = f; draw();
      a?.setProgress?.(p.id, f / Math.max(1, n - 1)); window.rebuildGeometry && 0;
      if (f < n - 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  draw();
  return { refresh: () => { marks = []; tracks = null; imgs = []; draw(); }, showScanPoints };
}
