// Live viewport effects for Studio's Effects panel: bloom, depth of field,
// film grain, vignette, chromatic aberration, lens distortion, motion blur.
// One full-screen shader pass over the rendered frame, drawn on a canvas laid
// over the WebGL view. It runs only while an effect is turned up, so a plain
// view costs nothing. Render Image uses process() to bake the same look.

const FRAG = `
precision mediump float;
uniform sampler2D src; uniform vec2 res; uniform float time;
uniform float bloomStr, bloomRad, bloomTh, dofAmt, dofFocus, dofQ, grain, vig, ca, lens, mbStr, mbDir;
varying vec2 uv;
vec2 warp(vec2 u){ vec2 c = u - 0.5; vec2 a = c * vec2(res.x / res.y, 1.0); c *= 1.0 + lens * dot(a, a); return c + 0.5; }
vec4 tap(vec2 u){ vec2 d = (u - 0.5) * ca * 0.02; vec4 g = texture2D(src, u); return vec4(texture2D(src, u + d).r, g.g, texture2D(src, u - d).b, g.a); }
void main(){
  vec2 u = warp(uv);
  vec4 col = tap(u);
  if (mbStr > 0.0) {
    vec2 dir = vec2(cos(mbDir), sin(mbDir)) * mbStr * 0.03; vec4 acc = vec4(0.0);
    for (int i = -6; i <= 6; i++) acc += tap(u + dir * float(i) / 6.0);
    col = acc / 13.0;
  }
  if (dofAmt > 0.0) {
    vec2 c = (u - 0.5) * vec2(res.x / res.y, 1.0);
    float b = smoothstep(0.04, 0.45, abs(length(c) - dofFocus * 0.6)) * dofAmt;
    if (b > 0.001) {
      vec4 acc = vec4(0.0); float w = 0.0;
      for (int i = 0; i < 24; i++) {
        if (float(i) >= dofQ) break;
        float a = float(i) * 2.39996, r = sqrt(float(i) + 0.5) / sqrt(dofQ);
        acc += tap(u + vec2(cos(a), sin(a)) * r * b * 0.025 * vec2(res.y / res.x, 1.0)); w += 1.0;
      }
      col = mix(col, acc / w, min(1.0, b * 3.0));
    }
  }
  if (bloomStr > 0.0) {
    vec3 b = vec3(0.0); float w = 0.0;
    for (int i = -3; i <= 3; i++) for (int j = -3; j <= 3; j++) {
      vec2 o = vec2(float(i), float(j)) * (1.0 + bloomRad * 6.0) / res;
      vec3 s = texture2D(src, u + o).rgb; float k = 1.0 / (1.0 + float(i * i + j * j));
      b += max(s - bloomTh, 0.0) * k; w += k;
    }
    vec3 add = b / w * bloomStr * 4.0;
    col.rgb += add; col.a = max(col.a, min(1.0, max(add.r, max(add.g, add.b))));
  }
  vec2 c = uv - 0.5;
  col.rgb *= 1.0 - vig * smoothstep(0.3, 0.85, length(c * vec2(res.x / res.y, 1.0) * 0.9));
  float n = fract(sin(dot(uv * res, vec2(12.9898, 78.233)) + time * 37.0) * 43758.5453) - 0.5;
  col.rgb += n * grain * 0.15 * col.a;
  if (u.x < 0.0 || u.y < 0.0 || u.x > 1.0 || u.y > 1.0) col = vec4(0.0);
  col.rgb = clamp(col.rgb, 0.0, col.a);   // stay premultiplied
  gl_FragColor = col;
}`;
const VERT = 'attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }';

const num = (id, d = 0) => { const v = Number(document.getElementById(id)?.value); return Number.isFinite(v) ? v : d; };

/** Effect settings from the panel, in shader units. Exported for tests. */
export function readSettings(get = num) {
  const f = get('dofApert', 22);
  return {
    bloomStr: get('bloomStr') / 100, bloomRad: get('bloomRad', 50) / 100, bloomTh: get('bloomTh', 80) / 100,
    dofAmt: f >= 22 ? 0 : (22 - f) / 21, dofFocus: get('dofDist', 50) / 100, dofQ: [8, 16, 24][Math.max(0, Math.min(2, get('dofBokeh', 2) - 1))],
    grain: get('grainStr') / 100, vig: get('vigStr') / 100, ca: get('caStr') / 100, lens: get('lensDist') / 100,
    mbStr: get('mbStr') / 100, mbDir: get('mbDir') * Math.PI / 180,
  };
}
export function isActive(s) { return s.bloomStr > 0 || s.dofAmt > 0 || s.grain > 0 || s.vig > 0 || s.ca > 0 || s.lens !== 0 || s.mbStr > 0; }

export function mountViewportFX({ getSource = () => window.renderer?.domElement } = {}) {
  if (window.FumocaViewportFX) return window.FumocaViewportFX;
  const canvas = document.createElement('canvas');
  canvas.id = 'fumocaViewportFX';
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', display: 'none', zIndex: '1' });
  const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: true });
  if (!gl) return null;
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog); gl.useProgram(prog);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const U = {}; for (const k of ['src', 'res', 'time', 'bloomStr', 'bloomRad', 'bloomTh', 'dofAmt', 'dofFocus', 'dofQ', 'grain', 'vig', 'ca', 'lens', 'mbStr', 'mbDir']) U[k] = gl.getUniformLocation(prog, k);

  function draw(src, s) {
    if (canvas.width !== src.width || canvas.height !== src.height) { canvas.width = src.width; canvas.height = src.height; }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.uniform1i(U.src, 0); gl.uniform2f(U.res, canvas.width, canvas.height); gl.uniform1f(U.time, (performance.now() / 1000) % 100);
    for (const k of ['bloomStr', 'bloomRad', 'bloomTh', 'dofAmt', 'dofFocus', 'dofQ', 'grain', 'vig', 'ca', 'lens', 'mbStr', 'mbDir']) gl.uniform1f(U[k], s[k]);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return canvas;
  }

  let running = false, srcEl = null;
  function attach(src) {
    if (srcEl === src && canvas.parentElement === src.parentElement) return;
    srcEl = src; src.parentElement?.insertBefore(canvas, src.nextSibling);
  }
  function setOn(on, src) {
    canvas.style.display = on ? 'block' : 'none';
    if (src) src.style.opacity = on ? '0' : '';
  }
  function frame() {
    const src = getSource(); const s = readSettings();
    if (!src || !isActive(s)) { setOn(false, src); running = false; return; }
    attach(src); setOn(true, src);
    try { draw(src, s); } catch (e) { console.warn('[Viewport FX]', e); setOn(false, src); running = false; return; }
    requestAnimationFrame(frame);
  }
  function kick() { if (!running) { running = true; requestAnimationFrame(frame); } }
  const ids = ['bloomStr', 'bloomRad', 'bloomTh', 'dofDist', 'dofApert', 'dofBokeh', 'grainStr', 'vigStr', 'caStr', 'lensDist', 'mbStr', 'mbDir'];
  for (const id of ids) document.getElementById(id)?.addEventListener('input', kick);
  kick();

  const api = {
    isActive: () => isActive(readSettings()),
    /** Bake the effects onto a rendered frame (any size). Returns a canvas. */
    process: (src) => draw(src, readSettings()),
    canvas,
  };
  window.FumocaViewportFX = api;
  return api;
}
