/**
 * Poster reveal — the live 3D splat seen THROUGH something: a crack in a
 * wall, a broken pane of glass, a torn page, a stitched scar, a sewn-on patch
 * or a clean hole.
 *
 * A cover layer sits over the 3D canvas inside the poster. Its mask has a hole
 * cut in the chosen shape, so the splat shows only through the hole. A second
 * SVG layer draws the details on top: crack lines, glass shards and glints,
 * paper fibres, stitches. Shapes are generated from a seed so they are stable
 * between Studio, the published page and every device size.
 *
 * Pure geometry/SVG builders are exported for tests; mountReveal() touches DOM.
 */

const TAU = Math.PI * 2;

/** Small deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const f = (v) => (Math.round(v * 10) / 10).toString();
const pts = (list) => list.map(([x, y]) => `${f(x)},${f(y)}`).join(' ');
const rot = (x, y, cx, cy, a) => {
  const c = Math.cos(a), s = Math.sin(a), dx = x - cx, dy = y - cy;
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
};

/**
 * The hole outline, in poster pixels. Returns { hole: [[x,y]...], cx, cy, r }.
 */
export function holeOutline(reveal, width, height) {
  const R = rng(reveal.seed || 7);
  const cx = reveal.x * width, cy = reveal.y * height;
  const r = Math.max(8, reveal.size * Math.min(width, height) * 0.5);
  const a0 = (reveal.rotation || 0) * Math.PI / 180;
  const out = [];
  const shape = reveal.shape;
  if (shape === 'crack' || shape === 'glass') {
    // jagged burst: many points, deep notches, a few long spikes
    if (shape === 'glass') {
      const n = 14;
      for (let i = 0; i < n; i++) {
        const t = (i / n) * TAU + (R() - 0.5) * (TAU / n) * 0.6;
        const spike = R() < 0.35 ? 1.25 + R() * 0.35 : 0.55 + R() * 0.4;
        out.push(rot(cx + Math.cos(t) * r * spike, cy + Math.sin(t) * r * spike * 0.92, cx, cy, a0));
      }
    } else {
      // broken plaster: an uneven, chunky outline (smooth noise) with a few
      // sharp chips, wider than tall like a real hole knocked in a wall
      const n = 40, phase = R() * TAU, k1 = 2 + Math.floor(R() * 2), k2 = 5 + Math.floor(R() * 3);
      for (let i = 0; i < n; i++) {
        const t = (i / n) * TAU;
        let rr = 0.78 + 0.16 * Math.sin(k1 * t + phase) + 0.08 * Math.sin(k2 * t + phase * 2) + (R() - 0.5) * 0.14;
        if (R() < 0.12) rr += 0.18 + R() * 0.2;            // a chip
        if (R() < 0.1) rr -= 0.15;                           // a notch
        out.push(rot(cx + Math.cos(t) * r * rr * 1.08, cy + Math.sin(t) * r * rr * 0.86, cx, cy, a0));
      }
    }
  } else if (shape === 'tear' || shape === 'scar') {
    // a long lens with ragged fibre edges
    const len = r * (shape === 'scar' ? 1.6 : 1.45), wid = r * (shape === 'scar' ? 0.16 : 0.42);
    const n = 34;
    for (let side = 0; side < 2; side++) {
      for (let i = 0; i <= n; i++) {
        const u = side === 0 ? i / n : 1 - i / n;
        const x = -len + 2 * len * u;
        const bulge = Math.sin(Math.PI * u) ** 0.8;
        const rag = (R() - 0.5) * wid * (shape === 'scar' ? 0.25 : 0.55);
        const y = (side === 0 ? -1 : 1) * (wid * bulge + Math.abs(rag) * bulge) + Math.sin(u * 9 + reveal.seed) * wid * 0.12;
        out.push(rot(cx + x, cy + y, cx, cy, a0));
      }
    }
  } else if (shape === 'patch') {
    // a slightly irregular rounded rectangle
    const w = r * 1.15, h = r * 0.85, rr = Math.min(w, h) * 0.18, n = 9;
    const corners = [[w - rr, -h + rr, -Math.PI / 2], [w - rr, h - rr, 0], [-w + rr, h - rr, Math.PI / 2], [-w + rr, -h + rr, Math.PI]];
    for (const [ox, oy, start] of corners) {
      for (let i = 0; i <= n; i++) {
        const t = start + (i / n) * (Math.PI / 2);
        const wob = 1 + (R() - 0.5) * 0.05;
        out.push(rot(cx + ox + Math.cos(t) * rr * wob, cy + oy + Math.sin(t) * rr * wob, cx, cy, a0));
      }
    }
  } else {
    // hole: a soft, slightly uneven circle
    const n = 48;
    for (let i = 0; i < n; i++) {
      const t = (i / n) * TAU;
      const wob = 1 + (R() - 0.5) * 0.06;
      out.push(rot(cx + Math.cos(t) * r * wob, cy + Math.sin(t) * r * wob, cx, cy, a0));
    }
  }
  return { hole: out, cx, cy, r, angle: a0 };
}

/** Mask SVG: white = cover visible, the hole is cut out (transparent). */
export function maskSvg(reveal, width, height) {
  const { hole } = holeOutline(reveal, width, height);
  const d = `M0,0H${f(width)}V${f(height)}H0Z M${hole.map(([x, y]) => `${f(x)},${f(y)}`).join('L')}Z`;
  const feather = reveal.shape === 'hole' ? 1.2 : reveal.shape === 'tear' ? 0.6 : 0.3;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${f(width)}" height="${f(height)}" viewBox="0 0 ${f(width)} ${f(height)}">` +
    `<defs><filter id="m" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="${feather}"/></filter></defs>` +
    `<path d="${d}" fill="#fff" fill-rule="evenodd" filter="url(#m)"/></svg>`;
}

function branch(R, x, y, angle, length, depth, out) {
  let px = x, py = y;
  const segs = 4 + Math.floor(R() * 4);
  const line = [[px, py]];
  for (let i = 0; i < segs; i++) {
    angle += (R() - 0.5) * 0.7;
    const step = length / segs * (0.7 + R() * 0.6);
    px += Math.cos(angle) * step; py += Math.sin(angle) * step;
    line.push([px, py]);
    if (depth > 0 && R() < 0.28) branch(R, px, py, angle + (R() < 0.5 ? -1 : 1) * (0.5 + R() * 0.6), length * 0.45, depth - 1, out);
  }
  out.push(line);
}

/** Detail SVG drawn over the cover: crack lines, shards, fibres, stitches. */
export function detailSvg(reveal, width, height) {
  if (!reveal || reveal.shape === 'none') return '';
  const R = rng((reveal.seed || 7) * 31 + 3);
  const { hole, cx, cy, r, angle } = holeOutline(reveal, width, height);
  const edge = Math.max(0, Math.min(1, reveal.edge ?? 0.6));
  const depth = Math.max(0, Math.min(1, reveal.depth ?? 0.6));
  const dark = reveal.cover === 'paper' || reveal.cover === 'wall' ? '#1a1612' : '#000000';
  const light = reveal.cover === 'dark' ? '#5b5f69' : '#ffffff';
  const parts = [];
  // inner shadow / thickness on the hole's rim gives it depth
  parts.push(`<polygon points="${pts(hole)}" fill="none" stroke="${dark}" stroke-opacity="${f(0.35 + depth * 0.4)}" stroke-width="${f(2 + depth * 10)}" stroke-linejoin="round" filter="url(#soft)"/>`);
  if (reveal.shape === 'crack') {
    const lines = [];
    const count = Math.round(6 + edge * 10);
    for (let i = 0; i < count; i++) {
      const [sx, sy] = hole[Math.floor(R() * hole.length)];
      const a = Math.atan2(sy - cy, sx - cx) + (R() - 0.5) * 0.5;
      branch(R, sx, sy, a, r * (0.6 + R() * 1.2) * (0.5 + edge), 2, lines);
    }
    for (const line of lines) {
      parts.push(`<polyline points="${pts(line)}" fill="none" stroke="${dark}" stroke-opacity=".75" stroke-width="${f(1 + edge * 1.6)}" stroke-linecap="round" stroke-linejoin="round"/>`);
      parts.push(`<polyline points="${pts(line.map(([x, y]) => [x + 0.8, y + 0.8]))}" fill="none" stroke="${light}" stroke-opacity=".18" stroke-width="1"/>`);
    }
    parts.push(`<polygon points="${pts(hole)}" fill="none" stroke="${light}" stroke-opacity="${f(0.15 + edge * 0.2)}" stroke-width="1.4" transform="translate(-1.2,-1.2)"/>`);
  } else if (reveal.shape === 'glass') {
    // spider-web: radial cracks + concentric rings + loose shards with glints
    const spokes = Math.round(8 + edge * 10);
    const rings = [1.35, 1.9, 2.6];
    const spokeAngles = [];
    for (let i = 0; i < spokes; i++) spokeAngles.push((i / spokes) * TAU + (R() - 0.5) * 0.35);
    for (const a of spokeAngles) {
      const line = [[cx + Math.cos(a) * r * 0.9, cy + Math.sin(a) * r * 0.9]];
      let rr = r * 0.9;
      while (rr < r * (2.4 + edge * 2)) { rr += r * (0.25 + R() * 0.3); const aa = a + (R() - 0.5) * 0.12; line.push([cx + Math.cos(aa) * rr, cy + Math.sin(aa) * rr]); }
      parts.push(`<polyline points="${pts(line)}" fill="none" stroke="${light}" stroke-opacity=".7" stroke-width="${f(0.8 + edge)}" stroke-linecap="round"/>`);
    }
    for (const k of rings.slice(0, 1 + Math.round(edge * 2))) {
      const ring = spokeAngles.map((a) => { const rr = r * k * (0.9 + R() * 0.25); return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]; });
      parts.push(`<polygon points="${pts(ring)}" fill="none" stroke="${light}" stroke-opacity=".45" stroke-width="0.9"/>`);
    }
    // shards hanging on the rim
    for (let i = 0; i < hole.length; i++) {
      if (R() > 0.55) continue;
      const [x1, y1] = hole[i], [x2, y2] = hole[(i + 1) % hole.length];
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const tip = [mx + (cx - mx) * (0.15 + R() * 0.25), my + (cy - my) * (0.15 + R() * 0.25)];
      parts.push(`<polygon points="${pts([[x1, y1], [x2, y2], tip])}" fill="${light}" fill-opacity="${f(0.08 + R() * 0.12)}" stroke="${light}" stroke-opacity=".8" stroke-width="0.9"/>`);
    }
    parts.push(`<polygon points="${pts(hole)}" fill="none" stroke="${light}" stroke-opacity=".95" stroke-width="1.6"/>`);
  } else if (reveal.shape === 'tear' || reveal.shape === 'scar') {
    // curled paper lip: a lighter band just outside the hole, plus fibres
    parts.push(`<polygon points="${pts(hole)}" fill="none" stroke="${reveal.shape === 'tear' ? '#f4efe4' : '#7a2e2e'}" stroke-opacity="${f(0.55 + edge * 0.35)}" stroke-width="${f(3 + edge * 6)}" stroke-linejoin="round"/>`);
    const fibres = Math.round(20 + edge * 40);
    for (let i = 0; i < fibres; i++) {
      const [x, y] = hole[Math.floor(R() * hole.length)];
      const a = Math.atan2(y - cy, x - cx) + (R() - 0.5) * 1.2;
      const l = 3 + R() * (6 + edge * 10);
      parts.push(`<line x1="${f(x)}" y1="${f(y)}" x2="${f(x + Math.cos(a) * l)}" y2="${f(y + Math.sin(a) * l)}" stroke="${reveal.shape === 'tear' ? '#fffaf0' : '#5a1f1f'}" stroke-opacity=".7" stroke-width="0.8"/>`);
    }
    if (reveal.shape === 'scar') {
      // cross-stitches across the slit
      const len = r * 1.6, n = Math.round(5 + edge * 6);
      for (let i = 1; i < n; i++) {
        const u = -len + (2 * len * i) / n;
        const half = r * 0.34 * Math.sin(Math.PI * (i / n)) ** 0.8 + r * 0.06;
        const a = rot(cx + u - 4, cy - half, cx, cy, angle), b = rot(cx + u + 4, cy + half, cx, cy, angle);
        parts.push(`<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke="#1b1b1b" stroke-width="${f(2 + edge * 1.5)}" stroke-linecap="round"/>`);
        parts.push(`<line x1="${f(a[0])}" y1="${f(a[1])}" x2="${f(b[0])}" y2="${f(b[1])}" stroke="#e9e2d0" stroke-opacity=".55" stroke-width="0.8" stroke-linecap="round"/>`);
      }
    }
  } else if (reveal.shape === 'patch') {
    // fabric border + running stitch just outside the opening
    const cloth = /^#[0-9a-f]{6}$/i.test(String(reveal.color || '')) && reveal.color.toLowerCase() !== '#1b1d22' ? reveal.color : '#3b5b8c';
    parts.push(`<polygon points="${pts(hole)}" fill="none" stroke="${cloth}" stroke-opacity=".95" stroke-width="${f(6 + edge * 10)}" stroke-linejoin="round"/>`);
    const outer = hole.map(([x, y]) => { const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1; return [x + dx / l * (9 + edge * 8), y + dy / l * (9 + edge * 8)]; });
    parts.push(`<polygon points="${pts(outer)}" fill="none" stroke="#f5f1e6" stroke-width="${f(1.6 + edge)}" stroke-dasharray="${f(6 + edge * 4)} ${f(5 + edge * 3)}" stroke-linecap="round"/>`);
  } else if (reveal.shape === 'hole') {
    parts.push(`<polygon points="${pts(hole)}" fill="none" stroke="${light}" stroke-opacity="${f(0.1 + edge * 0.25)}" stroke-width="1.2"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${f(width)}" height="${f(height)}" viewBox="0 0 ${f(width)} ${f(height)}" style="position:absolute;inset:0;width:100%;height:100%;overflow:visible">` +
    `<defs><filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${f(1.5 + depth * 4)}"/></filter></defs>${parts.join('')}</svg>`;
}

/** CSS background for the cover, given the poster background. */
export function coverBackground(reveal, posterBackground) {
  const cover = reveal?.cover || 'poster';
  const hex = (v, d) => /^#[0-9a-f]{3,8}$/i.test(String(v || '')) ? v : d;
  if (cover === 'color') return { background: hex(reveal.color, '#1b1d22') };
  if (cover === 'dark') return { background: '#0d0f13' };
  if (cover === 'paper') return { background: 'linear-gradient(135deg,#f4eedf 0%,#ebe3cf 55%,#e2d8bf 100%)' };
  if (cover === 'wall') {
    return { background: 'radial-gradient(circle at 30% 20%,rgba(255,255,255,.08),transparent 40%),radial-gradient(circle at 70% 80%,rgba(0,0,0,.18),transparent 45%),repeating-linear-gradient(0deg,rgba(0,0,0,.04) 0 2px,transparent 2px 5px),linear-gradient(160deg,#8f8b84,#6f6b65)' };
  }
  if (cover === 'glass') {
    return { background: 'linear-gradient(125deg,rgba(220,235,255,.30) 0%,rgba(255,255,255,.10) 35%,rgba(200,220,240,.22) 60%,rgba(255,255,255,.06) 100%)', backdropFilter: 'blur(1.5px) saturate(.85)' };
  }
  const bg = posterBackground || {};
  if (bg.type === 'gradient' && /^(linear|radial)-gradient\([a-zA-Z0-9#\s.,%()\-]+\)$/i.test(String(bg.value || ''))) return { background: bg.value };
  if (bg.type === 'image' && bg.value) return { background: '#10131a', image: bg.value, fit: bg.fit || 'cover', position: bg.position || 'center' };
  return { background: /^#[0-9a-f]{3,8}$/i.test(String(bg.value || '')) ? bg.value : '#10131a' };
}

/**
 * Draw (or remove) the reveal inside a poster container.
 * container: the poster-sized element that sits over the 3D canvas.
 */
export function mountReveal(container, reveal, width, height, posterBackground, zIndex = '2') {
  if (!container) return null;
  let layer = container.querySelector(':scope > [data-fumoca-poster-reveal]');
  if (!reveal || reveal.shape === 'none' || !(width > 2 && height > 2)) {
    layer?.remove();
    return null;
  }
  if (!layer) {
    layer = document.createElement('div');
    layer.dataset.fumocaPosterReveal = '1';
    layer.setAttribute('aria-hidden', 'true');
    const first = container.querySelector(':scope > [data-fumoca-poster-title]');
    container.insertBefore(layer, first || null);
  }
  const cover = coverBackground(reveal, posterBackground);
  Object.assign(layer.style, {
    position: 'absolute', left: '0', top: '0', width: width + 'px', height: height + 'px',
    zIndex, pointerEvents: 'none', overflow: 'hidden',
  });
  layer.replaceChildren();
  const fill = document.createElement('div');
  const mask = `url("data:image/svg+xml;charset=utf-8,${encodeURIComponent(maskSvg(reveal, width, height))}")`;
  Object.assign(fill.style, {
    position: 'absolute', inset: '0', background: cover.background,
    backdropFilter: cover.backdropFilter || '', webkitBackdropFilter: cover.backdropFilter || '',
    maskImage: mask, webkitMaskImage: mask, maskSize: '100% 100%', webkitMaskSize: '100% 100%',
    maskRepeat: 'no-repeat', webkitMaskRepeat: 'no-repeat',
  });
  if (cover.image) {
    const img = document.createElement('img');
    img.alt = ''; img.draggable = false; img.src = cover.image;
    Object.assign(img.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', objectFit: cover.fit, objectPosition: cover.position });
    fill.appendChild(img);
  }
  layer.appendChild(fill);
  const detail = document.createElement('div');
  Object.assign(detail.style, { position: 'absolute', inset: '0' });
  detail.innerHTML = detailSvg(reveal, width, height);   // generated from numbers only (no user text)
  layer.appendChild(detail);
  return layer;
}
