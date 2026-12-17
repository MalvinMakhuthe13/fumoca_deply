import r2 from '../r2Client.js';
/**
 * FUMOCA Splat Edit Engine V57 — Professional Studio
 * Real data editing, Gaussian blob visualization, brush tools, mesh studio.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { MeshEngine } from './mesh-engine.js';
import { selectVisibleScreenPoints } from './screen-space-selection.js';
import { SoundEngine, buildAmbientPanel } from './sound-engine.js';

// ── DISPLAY MODES ─────────────────────────────────────────────────────────────
const DISP = { SPLAT:'splat', BLOB:'blob', DOT:'dot', COLOR:'color', OPACITY:'opacity', SCALE:'scale' };

// ── THREE SETUP ───────────────────────────────────────────────────────────────
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, window.innerWidth/window.innerHeight, 0.001, 2000);
camera.position.set(0,0,2.5);
const renderer = new THREE.WebGLRenderer({ antialias:true, alpha:true, powerPreference:'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
renderer.setSize(window.innerWidth,window.innerHeight);
renderer.setClearColor(0x000000,0);
renderer.shadowMap.enabled = true;
const overlayHost = document.getElementById('overlayCanvasHost');
overlayHost.appendChild(renderer.domElement);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
scene.add(new THREE.AmbientLight(0xffffff,1.2));
const dirLight = new THREE.DirectionalLight(0xffffff,0.6);
dirLight.position.set(2,4,3);
scene.add(dirLight);

// ── STATE ─────────────────────────────────────────────────────────────────────
const state = {
  fileName:'', fileType:'', sourceBuffer:null, splatRowSize:32, splatSourceUrl:'',
  positions:null, colors:null, opacity:null, scale:null, alive:null, selected:null,
  paintColors:null, // per-point custom paint
  points:null, geometry:null,
  mode:'orbit',
  displayMode:DISP.BLOB,
  brushSize:28, brushStrength:1.0,
  brightness:1.0, ptScale:1.0,
  history:[],
  lassoPoints:[], dragging:false, dragStart:null, dragCurrent:null,
  actualSplatViewer:null, actualSplatCamera:null, actualSplatIframe:null,
  splatVisible:false, // actual splat viewer visibility
};

// ── HELPERS ───────────────────────────────────────────────────────────────────
const $  = (id) => document.getElementById(id);
const fmt = (n) => Number(n||0).toLocaleString();
const clamp = (v,a,b) => Math.max(a,Math.min(b,v));
const el = {
  backBtn:$('backBtn'), fileInput:$('fileInput'), openBtn:$('openBtn'), exportBtn:$('exportBtn'),
  meshToggleBtn:$('meshToggleBtn'),
  dropZone:$('dropZone'),
  orbitBtn:$('orbitBtn'), boxBtn:$('boxBtn'), lassoBtn:$('lassoBtn'),
  brushEraseBtn:$('brushEraseBtn'), brushSelectBtn:$('brushSelectBtn'), paintBtn:$('paintBtn'),
  brushSizeRange:$('brushSizeRange'), brushSizeVal:$('brushSizeVal'),
  brushStrRange:$('brushStrRange'), brushStrVal:$('brushStrVal'),
  deleteBtn:$('deleteBtn'), clearSelBtn:$('clearSelBtn'), undoBtn:$('undoBtn'),
  invertSelBtn:$('invertSelBtn'), growSelBtn:$('growSelBtn'), shrinkSelBtn:$('shrinkSelBtn'),
  dispSplatBtn:$('dispSplatBtn'), dispBlobBtn:$('dispBlobBtn'), dispDotBtn:$('dispDotBtn'),
  dispColorBtn:$('dispColorBtn'), dispOpacBtn:$('dispOpacBtn'), dispScaleBtn:$('dispScaleBtn'),
  brightnessRange:$('brightnessRange'), brightnessVal:$('brightnessVal'),
  ptScaleRange:$('ptScaleRange'), ptScaleVal:$('ptScaleVal'),
  autoCleanBtn:$('autoCleanBtn'), selectFloatersBtn:$('selectFloatersBtn'),
  selectOuterBtn:$('selectOuterBtn'), selectLowOpBtn:$('selectLowOpBtn'),
  selectLargeScaleBtn:$('selectLargeScaleBtn'), opacSharpenBtn:$('opacSharpenBtn'),
  densityPruneBtn:$('densityPruneBtn'),
  radiusRange:$('radiusRange'), radiusVal:$('radiusVal'),
  neighbourRange:$('neighbourRange'), neighbourVal:$('neighbourVal'),
  opacityRange:$('opacityRange'), opacityVal:$('opacityVal'),
  scaleRange:$('scaleRange'), scaleVal:$('scaleVal'),
  pruneRange:$('pruneRange'), pruneVal:$('pruneVal'),
  exportCleanedBtn:$('exportCleanedBtn'), saveToSupabaseBtn:$('saveToSupabaseBtn'),
  loadedCount:$('loadedCount'), aliveCount:$('aliveCount'),
  deletedCount:$('deletedCount'), selectedCount:$('selectedCount'),
  statusBar:$('statusBar'), statusText:$('statusBar'),
  modeBadge:$('modeBadge'), selBadge:$('selBadge'), dispBadge:$('dispBadge'),
  lassoSvg:$('lassoSvg'), progressBar:$('progressBar'),
  brushCursor:$('brushCursor'), rightPanel:$('rightPanel'),
  fileName:$('fileName'), fileStats:$('fileStats'),
  actualSplatHost:$('actualSplatHost'),
};

// ── PROGRESS / STATUS ─────────────────────────────────────────────────────────
function setStatus(msg, busy=false) {
  el.statusBar.textContent = msg;
  el.statusBar.className = busy ? 'busy' : '';
}
function setProgress(pct) {
  el.progressBar.style.width = pct + '%';
  if (pct >= 100) setTimeout(()=>{ el.progressBar.style.width='0%'; }, 600);
}

// ── PARSE ─────────────────────────────────────────────────────────────────────
function parseSplat(buffer) {
  const rowSize=32, count=Math.floor(buffer.byteLength/rowSize), dv=new DataView(buffer);
  const positions=new Float32Array(count*3), colors=new Float32Array(count*3);
  const opacity=new Float32Array(count), scale=new Float32Array(count);
  for (let i=0;i<count;i++) {
    const o=i*rowSize;
    positions[i*3]=dv.getFloat32(o,true); positions[i*3+1]=dv.getFloat32(o+4,true); positions[i*3+2]=dv.getFloat32(o+8,true);
    const sx=Math.abs(dv.getFloat32(o+12,true)), sy=Math.abs(dv.getFloat32(o+16,true)), sz=Math.abs(dv.getFloat32(o+20,true));
    scale[i]=(sx+sy+sz)/3||0.01;
    colors[i*3]=dv.getUint8(o+24)/255; colors[i*3+1]=dv.getUint8(o+25)/255; colors[i*3+2]=dv.getUint8(o+26)/255;
    opacity[i]=dv.getUint8(o+27)/255;
  }
  state.splatRowSize=rowSize;
  return {positions,colors,opacity,scale,count};
}

function parsePLY(buffer) {
  const loader=new PLYLoader(), geo=loader.parse(buffer);
  const attr=(name)=>geo.getAttribute(name)?.array||null;
  const pos=geo.getAttribute('position');
  if(!pos) throw new Error('PLY has no vertex positions');
  const count=pos.count;
  const positions=new Float32Array(pos.array);
  const colors=new Float32Array(count*3);
  const col=geo.getAttribute('color');
  const dc0=attr('f_dc_0'), dc1=attr('f_dc_1'), dc2=attr('f_dc_2');
  const hasDc=!!(dc0&&dc1&&dc2);
  // Graphdeco Gaussian PLY stores DC colour as SH coefficients, not RGB.
  // Convert DC coefficients using the same constant used by Gaussian splat viewers.
  if(hasDc) {
    const C0=0.28209479177387814;
    for(let i=0;i<count;i++) {
      colors[i*3]=clamp(0.5+C0*dc0[i],0,1);
      colors[i*3+1]=clamp(0.5+C0*dc1[i],0,1);
      colors[i*3+2]=clamp(0.5+C0*dc2[i],0,1);
    }
  } else if(col) {
    // PLYLoader normally normalizes uchar RGB to [0,1], but preserve float RGB
    // defensively without changing already-normalized values.
    const a=col.array;
    let max=0; for(let i=0;i<Math.min(a.length,3000);i++) if(Number.isFinite(a[i])) max=Math.max(max,a[i]);
    const divisor=max>1.5?255:1;
    for(let i=0;i<count*3;i++) colors[i]=clamp((Number.isFinite(a[i])?a[i]:0.85)/divisor,0,1);
  } else colors.fill(0.85);

  const opacity=new Float32Array(count); opacity.fill(1);
  const rawOpacity=attr('opacity');
  if(rawOpacity) {
    // Graphdeco stores opacity as logits; standard uchar alpha is already [0,1].
    let min=Infinity,max=-Infinity;
    for(let i=0;i<count;i++){const v=rawOpacity[i];if(Number.isFinite(v)){min=Math.min(min,v);max=Math.max(max,v);}}
    const logits=min<0||max>1;
    for(let i=0;i<count;i++) {
      const v=Number.isFinite(rawOpacity[i])?rawOpacity[i]:0;
      opacity[i]=clamp(logits?1/(1+Math.exp(-Math.max(-30,Math.min(30,v)))):v,0,1);
    }
  }

  const scale=new Float32Array(count); scale.fill(0.01);
  const s0=attr('scale_0'), s1=attr('scale_1'), s2=attr('scale_2');
  if(s0&&s1&&s2) {
    // Graphdeco Gaussian PLY stores log-scales. Taking abs(logScale) makes
    // tiny Gaussians enormous; exponentiate each axis, then use geometric mean
    // for this editor's single-size preview. Preserve anisotropic source fields
    // in sourceBuffer for future full Gaussian rendering/export.
    for(let i=0;i<count;i++) {
      const x=Math.max(-20,Math.min(20,Number.isFinite(s0[i])?s0[i]:-4));
      const y=Math.max(-20,Math.min(20,Number.isFinite(s1[i])?s1[i]:-4));
      const z=Math.max(-20,Math.min(20,Number.isFinite(s2[i])?s2[i]:-4));
      scale[i]=Math.max(1e-5,Math.min(10,Math.exp((x+y+z)/3)));
    }
  }
  return {positions,colors,opacity,scale,count};
}

// ── LOAD FILE ─────────────────────────────────────────────────────────────────
async function loadFile(file, sourceUrl='') {
  setStatus('Loading…', true); setProgress(15);
  const buffer=await file.arrayBuffer();
  const name=file.name||'scene', ext=name.toLowerCase().split('.').pop();
  setProgress(40);
  let parsed;
  if (ext==='splat') parsed=parseSplat(buffer);
  else if (ext==='ply') parsed=parsePLY(buffer);
  else { setStatus('Only .splat and .ply supported.'); return; }
  setProgress(70);
  state.fileName=name; state.fileType=ext; state.sourceBuffer=buffer;
  state.splatSourceUrl=sourceUrl||state.splatSourceUrl||'';
  state.positions=parsed.positions; state.colors=parsed.colors;
  state.opacity=parsed.opacity; state.scale=parsed.scale;
  state.alive=new Uint8Array(parsed.count); state.alive.fill(1);
  state.selected=new Uint8Array(parsed.count);
  state.paintColors=null;
  state.history=[];
  el.fileName.textContent=name;
  el.fileStats.textContent=`${fmt(parsed.count)} gaussians · ${ext.toUpperCase()}`;
  rebuildGeometry(true);
  fitCamera();
  setProgress(90);
  // Keep a true Gaussian renderer available for both native .splat and Gaussian .ply.
  // The editable point/blob overlay remains available for selection and cleanup tools.
  const renderUrl=sourceUrl||URL.createObjectURL(file);
  state.splatSourceUrl=renderUrl;
  await mountSplatViewer(renderUrl);
  // Start in the native Gaussian renderer for faithful PLY/SPLAT appearance.
  // The editable BLOB/DOT modes remain available for point selection and cleanup.
  setDisplayMode(DISP.SPLAT, false);
  setProgress(100);
  setStatus(`Loaded ${name} — ${fmt(parsed.count)} gaussians. Native Gaussian view active. Switch to BLOB or DOT for editing and cleanup.`);
  el.dropZone.style.display='none';
}

// ── ACTUAL SPLAT VIEWER ───────────────────────────────────────────────────────
function getViewerCam(v) { return v?.camera||v?.perspectiveCamera||v?.renderer?.camera||v?._camera||null; }

async function destroySplatViewer() {
  const inst = state.actualSplatViewer;
  state.actualSplatViewer = null;
  state.actualSplatCamera = null;
  if (state.actualSplatIframe) {
    try { state.actualSplatIframe.remove(); } catch (_) {}
    state.actualSplatIframe = null;
  }
  if (inst) {
    try { inst.stop?.(); } catch (_) {}
    try { await inst.dispose?.(); } catch (_) {}
  }
  el.actualSplatHost.innerHTML = '';
}

async function mountSplatViewer(url) {
  await destroySplatViewer();
  if (!url || !['splat', 'ply'].includes(state.fileType)) return;

  let splatRenderer, splatScene, splatCamera, spark, splatMesh;
  try {
    // Load Spark lazily so a CDN/module failure does not prevent the editor itself from booting.
    const { SparkRenderer, SplatMesh, SplatFileType } = await import('@sparkjsdev/spark');
    // Spark performs true anisotropic Gaussian projection/sorting/blending.
    // Keep it in a dedicated canvas so the Studio's editable overlay remains independent.
    const host = el.actualSplatHost;
    const width = Math.max(1, host.clientWidth || window.innerWidth);
    const height = Math.max(1, host.clientHeight || window.innerHeight);
    splatRenderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    splatRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    splatRenderer.setSize(width, height);
    splatRenderer.setClearColor(0x000000, 0);
    Object.assign(splatRenderer.domElement.style, {
      position: 'absolute', inset: '0', width: '100%', height: '100%',
      display: 'block', pointerEvents: 'none',
    });
    host.innerHTML = '';
    host.appendChild(splatRenderer.domElement);

    splatScene = new THREE.Scene();
    splatCamera = new THREE.PerspectiveCamera(camera.fov, width / height, camera.near, camera.far);
    splatCamera.position.copy(camera.position);
    splatCamera.quaternion.copy(camera.quaternion);
    splatCamera.updateProjectionMatrix();

    spark = new SparkRenderer(((await import('./spark-preset.js').catch(() => null))?.sparkOptions || ((o = {}) => ({ maxStdDev: Math.sqrt(8), preBlurAmount: 0.3, blurAmount: 0, focalAdjustment: 1, sortRadial: false, ...o })))({ renderer: splatRenderer }));
    splatScene.add(spark);

    const sourceOptions = { url };
    if (state.fileType === 'splat') sourceOptions.fileType = SplatFileType.SPLAT;
    splatMesh = new SplatMesh(sourceOptions);
    splatScene.add(splatMesh);
    // Wait until fetch, PLY decoding, and GPU data initialization have completed.
    await splatMesh.initialized;

    let stopped = false;
    const syncCamera = () => {
      if (stopped) return;
      splatCamera.position.copy(camera.position);
      splatCamera.quaternion.copy(camera.quaternion);
      splatCamera.fov = camera.fov;
      splatCamera.near = camera.near;
      splatCamera.far = camera.far;
      splatCamera.aspect = camera.aspect;
      splatCamera.updateProjectionMatrix();
    };
    const renderFrame = () => {
      if (stopped) return;
      syncCamera();
      splatRenderer.render(splatScene, splatCamera);
    };
    splatRenderer.setAnimationLoop(renderFrame);

    state.actualSplatCamera = splatCamera;
    state.actualSplatViewer = {
      renderer: splatRenderer,
      spark,
      scene: splatScene,
      mesh: splatMesh,
      stop() {
        stopped = true;
        splatRenderer?.setAnimationLoop(null);
      },
      async dispose() {
        try { splatScene?.remove(splatMesh); } catch (_) {}
        try { splatMesh?.dispose?.(); } catch (_) {}
        try { spark?.dispose?.(); } catch (_) {}
        try { splatRenderer?.dispose?.(); } catch (_) {}
        try { splatRenderer?.forceContextLoss?.(); } catch (_) {}
        try { splatRenderer?.domElement?.remove?.(); } catch (_) {}
      },
    };
    state.splatVisible = true;
    console.info('[FUMOCA] Spark Gaussian renderer loaded', {
      format: state.fileType,
      splats: splatMesh.numSplats,
      maxSH: splatMesh.maxSh,
    });
  } catch (err) {
    console.error('[FUMOCA] Spark Gaussian renderer failed', err);
    try { splatRenderer?.setAnimationLoop(null); } catch (_) {}
    try { splatMesh?.dispose?.(); } catch (_) {}
    try { spark?.dispose?.(); } catch (_) {}
    try { splatRenderer?.dispose?.(); } catch (_) {}
    try { splatRenderer?.domElement?.remove?.(); } catch (_) {}
    el.actualSplatHost.innerHTML = '';
    setStatus('Spark native renderer failed; editable preview remains available. ' + (err?.message || err));
  }
}

function syncSplatCamera() {
  const c = state.actualSplatCamera;
  if (!c) return;
  c.position.copy(camera.position);
  c.quaternion.copy(camera.quaternion);
  c.fov = camera.fov;
  c.near = camera.near;
  c.far = camera.far;
  c.aspect = camera.aspect;
  c.updateProjectionMatrix();
}

// ── DISPLAY MODES ─────────────────────────────────────────────────────────────
let _editedRenderUrl = '';
async function refreshNativeViewerForEdits() {
  try {
    const editedBuffer = buildEditedSourceBuffer();
    const nextUrl = URL.createObjectURL(new Blob([editedBuffer], {type:'application/octet-stream'}));
    await mountSplatViewer(nextUrl);
    const oldUrl = _editedRenderUrl; _editedRenderUrl = nextUrl;
    if (oldUrl) URL.revokeObjectURL(oldUrl);
    setStatus('Native Gaussian view refreshed from current edits.');
  } catch(err) {
    console.error('[FUMOCA] Could not refresh native renderer from edits', err);
    setStatus('Native view refresh failed safely: ' + err.message);
  }
}

function setDisplayMode(mode, refreshNative=true) {
  state.displayMode=mode;
  el.actualSplatHost.style.display = mode===DISP.SPLAT ? 'block' : 'none';
  el.actualSplatHost.style.opacity = mode===DISP.SPLAT ? '1' : '0';
  [el.dispSplatBtn,el.dispBlobBtn,el.dispDotBtn,el.dispColorBtn,el.dispOpacBtn,el.dispScaleBtn].forEach(b=>b.classList.remove('active'));
  const map={[DISP.SPLAT]:el.dispSplatBtn,[DISP.BLOB]:el.dispBlobBtn,[DISP.DOT]:el.dispDotBtn,[DISP.COLOR]:el.dispColorBtn,[DISP.OPACITY]:el.dispOpacBtn,[DISP.SCALE]:el.dispScaleBtn};
  map[mode]?.classList.add('active');
  el.dispBadge.textContent=mode.toUpperCase();
  rebuildGeometry(false);
  if (refreshNative && mode===DISP.SPLAT && state.sourceBuffer && state.alive) refreshNativeViewerForEdits();
}

// ── REBUILD GEOMETRY (the render heart) ───────────────────────────────────────
// This renders blobs that actually look like Gaussian splats — large, soft, overlapping
function rebuildGeometry(resetCamera=false) {
  if (!state.positions) return;
  const count=state.positions.length/3;
  const aliveIdx=[];
  for (let i=0;i<count;i++) if (state.alive[i]) aliveIdx.push(i);
  const N=aliveIdx.length;
  const pos=new Float32Array(N*3), col=new Float32Array(N*3), siz=new Float32Array(N), alp=new Float32Array(N);
  const bright=state.brightness, ptSc=state.ptScale;
  const mode=state.displayMode;
  for (let j=0;j<N;j++) {
    const i=aliveIdx[j], isSel=!!state.selected[i];
    pos[j*3]=state.positions[i*3]; pos[j*3+1]=state.positions[i*3+1]; pos[j*3+2]=state.positions[i*3+2];
    const op=state.opacity?.[i]??1, sc=state.scale?.[i]??0.01;
    // Color determination
    let r,g,b;
    if (isSel) { r=0.3;g=0.8;b=1.0; }
    else if (state.paintColors && state.paintColors[i*3] !== undefined && state.paintColors[i*3] >= 0) {
      r=state.paintColors[i*3]; g=state.paintColors[i*3+1]; b=state.paintColors[i*3+2];
    } else {
      const cr=clamp(state.colors[i*3],0,1)*bright, cg=clamp(state.colors[i*3+1],0,1)*bright, cb=clamp(state.colors[i*3+2],0,1)*bright;
      if (mode===DISP.OPACITY) { const v=clamp(op,0,1); r=v*0.4; g=v*1.0; b=v*0.5; }
      else if (mode===DISP.SCALE) { const v=clamp(sc/0.3,0,1); r=v; g=0.3*(1-v); b=1-v; }
      else { r=Math.min(cr,1); g=Math.min(cg,1); b=Math.min(cb,1); }
    }
    col[j*3]=r; col[j*3+1]=g; col[j*3+2]=b;
    // Size and alpha — BLOB mode makes big soft Gaussians
    if (isSel) {
      siz[j]=Math.max(12,Math.min(36,sc*200+8))*ptSc;
      alp[j]=0.95;
    } else if (mode===DISP.BLOB||mode===DISP.COLOR) {
      // Big soft blobs — the key visual difference from other editors
      const baseSz = Math.max(2.5, Math.min(60, sc*900+op*2.5));
      siz[j]=baseSz*ptSc;
      alp[j]=Math.max(0.18, Math.min(0.72, op*0.85));
    } else if (mode===DISP.SPLAT) {
      siz[j]=0; alp[j]=0; // hide overlay points when showing real splat
    } else if (mode===DISP.OPACITY) {
      siz[j]=Math.max(2,sc*400+2)*ptSc;
      alp[j]=Math.max(0.3,op);
    } else if (mode===DISP.SCALE) {
      siz[j]=Math.max(2,sc*600)*ptSc;
      alp[j]=0.7;
    } else { // DOT
      siz[j]=Math.max(1.5, Math.min(6, sc*60+op))*ptSc;
      alp[j]=Math.max(0.3, op*0.6);
    }
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
  geo.setAttribute('color',new THREE.BufferAttribute(col,3));
  geo.setAttribute('size',new THREE.BufferAttribute(siz,1));
  geo.setAttribute('alpha',new THREE.BufferAttribute(alp,1));

  // Gaussian blob shader — soft radial falloff with additive-like blending
  const mat=new THREE.ShaderMaterial({
    transparent:true, depthWrite:false, vertexColors:true,
    blending: (mode===DISP.BLOB) ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms:{uPR:{value:Math.min(window.devicePixelRatio||1,2)}},
    vertexShader:`
      attribute float size; attribute float alpha;
      varying vec3 vColor; varying float vAlpha; varying float vSize;
      uniform float uPR;
      void main(){
        vColor=color; vAlpha=alpha; vSize=size;
        vec4 mv=modelViewMatrix*vec4(position,1.0);
        gl_PointSize=size*uPR*(200.0/max(1.0,-mv.z));
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader:`
      varying vec3 vColor; varying float vAlpha; varying float vSize;
      void main(){
        vec2 c=gl_PointCoord-0.5;
        float d=dot(c,c)*4.0;
        if(d>1.0) discard;
        // Gaussian falloff — this is what makes it look like real splats
        float g=exp(-d*3.5);
        float a=g*vAlpha;
        if(a<0.01) discard;
        gl_FragColor=vec4(vColor,a);
      }`
  });
  if (state.points) { scene.remove(state.points); state.points.geometry.dispose(); state.points.material.dispose(); }
  state.geometry=geo; state.points=new THREE.Points(geo,mat);
  scene.add(state.points);
  updateCounts();
}

function fitCamera() {
  if (!state.points) return;
  state.geometry.computeBoundingBox();
  const box=state.geometry.boundingBox;
  const center=new THREE.Vector3(); box.getCenter(center);
  const size=new THREE.Vector3(); box.getSize(size);
  const r=Math.max(size.x,size.y,size.z,0.01);
  controls.target.copy(center);
  camera.near=Math.max(0.001,r/500); camera.far=Math.max(1000,r*100);
  camera.position.copy(center.clone().add(new THREE.Vector3(r*1.4,r*0.8,r*1.6)));
  camera.updateProjectionMatrix(); controls.update();
}

function updateCounts() {
  if (!state.alive) { [el.loadedCount,el.aliveCount,el.deletedCount,el.selectedCount].forEach(e=>{if(e)e.textContent='—'}); return; }
  const total=state.alive.length; let alive=0, selected=0;
  for (let i=0;i<total;i++) { if(state.alive[i])alive++; if(state.selected[i])selected++; }
  if(el.loadedCount)el.loadedCount.textContent=fmt(total);
  if(el.aliveCount)el.aliveCount.textContent=fmt(alive);
  if(el.deletedCount)el.deletedCount.textContent=fmt(total-alive);
  if(el.selectedCount)el.selectedCount.textContent=fmt(selected);
  if(el.selBadge)el.selBadge.textContent=fmt(selected);
}

// ── HISTORY ───────────────────────────────────────────────────────────────────
function pushHistory(label) {
  if (!state.alive) return;
  state.history.push({label, alive:state.alive.slice(), selected:state.selected.slice(), opacity:state.opacity?.slice()});
  if (state.history.length>30) state.history.shift();
}
function undo() {
  const e=state.history.pop(); if(!e) return;
  state.alive=e.alive; state.selected=e.selected; if(e.opacity)state.opacity=e.opacity;
  rebuildGeometry(); setStatus(`Undid: ${e.label}`);
}

// ── SELECTION ─────────────────────────────────────────────────────────────────
function clearSelection() { if(state.selected){state.selected.fill(0);rebuildGeometry(false);} }
function setMode(mode) {
  state.mode=mode; controls.enabled=(mode==='orbit');
  renderer.domElement.style.cursor=mode==='orbit'?'grab':mode.includes('brush')||mode==='paint'?'none':'crosshair';
  [el.orbitBtn,el.boxBtn,el.lassoBtn,el.brushEraseBtn,el.brushSelectBtn,el.paintBtn].forEach(b=>b.classList.remove('active','active-red','active-purple'));
  const map={orbit:el.orbitBtn,box:el.boxBtn,lasso:el.lassoBtn,'brush-erase':el.brushEraseBtn,'brush-select':el.brushSelectBtn,paint:el.paintBtn};
  const cls={orbit:'active',box:'active','lasso':'active','brush-erase':'active-red','brush-select':'active','paint':'active-purple'};
  if(map[mode]) map[mode].classList.add(cls[mode]||'active');
  el.modeBadge.textContent=mode.toUpperCase().replace('-',' ');
  el.brushCursor.style.display=(mode.includes('brush')||mode==='paint')?'block':'none';
}

function projectPoint(i) {
  const world = new THREE.Vector3(state.positions[i*3],state.positions[i*3+1],state.positions[i*3+2]);
  const view = camera.worldToLocal(world.clone());
  const depth = -view.z;
  const p = world.project(camera);
  return {
    x:(p.x*.5+.5)*window.innerWidth,
    y:(-p.y*.5+.5)*window.innerHeight,
    z:p.z,
    depth,
    visible:p.z>=-1 && p.z<=1,
  };
}
function pointInPoly(x,y,pts) {
  let inside=false;
  for (let i=0,j=pts.length-1;i<pts.length;j=i++) {
    const xi=pts[i].x,yi=pts[i].y,xj=pts[j].x,yj=pts[j].y;
    const c=((yi>y)!==(yj>y))&&(x<(xj-xi)*(y-yi)/((yj-yi)||1e-8)+xi);
    if(c) inside=!inside;
  }
  return inside;
}
function selectByScreen(points, isBox=false) {
  if(!state.alive) return;
  let minX,minY,maxX,maxY;
  if(isBox) {
    minX=Math.min(points[0].x,points[1].x); minY=Math.min(points[0].y,points[1].y);
    maxX=Math.max(points[0].x,points[1].x); maxY=Math.max(points[0].y,points[1].y);
  }
  const contains = isBox
    ? (x,y)=>x>=minX&&x<=maxX&&y>=minY&&y<=maxY
    : (x,y)=>pointInPoly(x,y,points);
  const visibleIndices = selectVisibleScreenPoints({
    count: state.alive.length,
    isAlive: i => !!state.alive[i],
    project: projectPoint,
    contains,
    cellSize: 4,
    depthTolerance: 0.006,
  });
  for (const i of visibleIndices) state.selected[i]=1;
  const totalSelected = state.selected.reduce((sum,value)=>sum+(value?1:0),0);
  rebuildGeometry(false);
  setStatus(`Added ${fmt(visibleIndices.length)} visible surface Gaussians; ${fmt(totalSelected)} selected total. Rotate and select again to capture other sides.`);
}

function deleteSelected() {
  if (needScan()) return;
  if(!state.selected) return;
  pushHistory('delete selected');
  let del=0;
  for (let i=0;i<state.selected.length;i++) if(state.alive[i]&&state.selected[i]) { state.alive[i]=0; state.selected[i]=0; del++; }
  rebuildGeometry(); setStatus(`Deleted ${fmt(del)} gaussians.`);
}

function invertSelection() {
  if (needScan()) return;
  if(!state.alive) return;
  for (let i=0;i<state.alive.length;i++) if(state.alive[i]) state.selected[i]=state.selected[i]?0:1;
  rebuildGeometry(); setStatus('Selection inverted.');
}

function growSelection() {
  if (needScan()) return;
  if(!state.alive) return;
  const radius=Number(el.radiusRange.value);
  const newSel=new Uint8Array(state.selected);
  for (let i=0;i<state.alive.length;i++) {
    if(!state.alive[i]||state.selected[i]) continue;
    const ix=state.positions[i*3],iy=state.positions[i*3+1],iz=state.positions[i*3+2];
    let near=false;
    for (let j=0;j<state.alive.length;j++) {
      if(!state.selected[j]) continue;
      const dx=ix-state.positions[j*3],dy=iy-state.positions[j*3+1],dz=iz-state.positions[j*3+2];
      if(dx*dx+dy*dy+dz*dz<=radius*radius) { near=true; break; }
    }
    if(near) newSel[i]=1;
  }
  state.selected=newSel; rebuildGeometry(); setStatus('Selection grown.');
}

function shrinkSelection() {
  if (needScan()) return;
  if(!state.alive) return;
  const radius=Number(el.radiusRange.value);
  const newSel=new Uint8Array(state.selected);
  for (let i=0;i<state.alive.length;i++) {
    if(!state.selected[i]) continue;
    const ix=state.positions[i*3],iy=state.positions[i*3+1],iz=state.positions[i*3+2];
    let hasUnsel=false;
    for (let j=0;j<state.alive.length;j++) {
      if(!state.alive[j]||state.selected[j]) continue;
      const dx=ix-state.positions[j*3],dy=iy-state.positions[j*3+1],dz=iz-state.positions[j*3+2];
      if(dx*dx+dy*dy+dz*dz<=radius*radius) { hasUnsel=true; break; }
    }
    if(hasUnsel) newSel[i]=0;
  }
  state.selected=newSel; rebuildGeometry(); setStatus('Selection shrunk.');
}

// ── BRUSH OPERATIONS ─────────────────────────────────────────────────────────
function applyBrush(screenX, screenY) {
  if(!state.alive) return;
  const radius=state.brushSize, r2=radius*radius;
  let affected=0;
  const mode=state.mode;
  for (let i=0;i<state.alive.length;i++) {
    if(!state.alive[i]) continue;
    const p=projectPoint(i);
    if(p.z<-1||p.z>1) continue;
    const dx=p.x-screenX, dy=p.y-screenY;
    const dist2=dx*dx+dy*dy;
    if(dist2>r2) continue;
    // Soft falloff within brush — stronger at center
    const falloff=1-(Math.sqrt(dist2)/radius);
    const eff=falloff*state.brushStrength;
    if(mode==='brush-erase') {
      if(eff>0.3||Math.random()<eff) { state.alive[i]=0; state.selected[i]=0; affected++; }
    } else if(mode==='brush-select') {
      if(eff>0.2) { state.selected[i]=1; affected++; }
    } else if(mode==='paint') {
      if(!state.paintColors) {
        state.paintColors=new Float32Array(state.alive.length*3).fill(-1);
      }
      const hue=(_paintHue||0)/360;
      const [pr,pg,pb]=hslToRgb(hue,0.9,0.55);
      const blend=eff*0.7;
      if(state.paintColors[i*3]<0) {
        state.paintColors[i*3]=state.colors[i*3]; state.paintColors[i*3+1]=state.colors[i*3+1]; state.paintColors[i*3+2]=state.colors[i*3+2];
      }
      state.paintColors[i*3]=state.paintColors[i*3]*(1-blend)+pr*blend;
      state.paintColors[i*3+1]=state.paintColors[i*3+1]*(1-blend)+pg*blend;
      state.paintColors[i*3+2]=state.paintColors[i*3+2]*(1-blend)+pb*blend;
      affected++;
    }
  }
  if(affected>0) rebuildGeometry(false);
}
let _paintHue=0;
function hslToRgb(h,s,l){
  let r,g,b;
  if(s===0){r=g=b=l;}else{
    const q=l<.5?l*(1+s):l+s-l*s,p=2*l-q;
    r=hue2rgb(p,q,h+1/3);g=hue2rgb(p,q,h);b=hue2rgb(p,q,h-1/3);
  }
  return[r,g,b];
}
function hue2rgb(p,q,t){if(t<0)t++;if(t>1)t--;if(t<1/6)return p+(q-p)*6*t;if(t<1/2)return q;if(t<2/3)return p+(q-p)*(2/3-t)*6;return p;}

// ── SPATIAL GRID ──────────────────────────────────────────────────────────────
function buildGrid(radius) {
  const grid=new Map(), inv=1/radius;
  const key=(x,y,z)=>`${Math.floor(x*inv)},${Math.floor(y*inv)},${Math.floor(z*inv)}`;
  for (let i=0;i<state.alive.length;i++) {
    if(!state.alive[i]) continue;
    const k=key(state.positions[i*3],state.positions[i*3+1],state.positions[i*3+2]);
    if(!grid.has(k))grid.set(k,[]);
    grid.get(k).push(i);
  }
  return {grid,key};
}
function neighbourCount(i,radius,gp) {
  const {grid,key}=gp, r2=radius*radius;
  const x=state.positions[i*3],y=state.positions[i*3+1],z=state.positions[i*3+2];
  const inv=1/radius, cx=Math.floor(x*inv),cy=Math.floor(y*inv),cz=Math.floor(z*inv);
  let cnt=0;
  for(let dx=-1;dx<=1;dx++) for(let dy=-1;dy<=1;dy++) for(let dz=-1;dz<=1;dz++) {
    const arr=grid.get(`${cx+dx},${cy+dy},${cz+dz}`); if(!arr)continue;
    for(const j of arr) {
      if(j===i||!state.alive[j])continue;
      const qx=state.positions[j*3]-x,qy=state.positions[j*3+1]-y,qz=state.positions[j*3+2]-z;
      if(qx*qx+qy*qy+qz*qz<=r2) cnt++;
    }
  }
  return cnt;
}

function needScan() { if (state.alive && state.alive.length) return false; setStatus('Load a scan first, then use this tool.'); return true; }
// ── CLEANUP TOOLS ─────────────────────────────────────────────────────────────
function selectLowOpacity() {
  if (needScan()) return;
  if(!state.opacity)return; clearSelection();
  const t=Number(el.opacityRange.value); let hits=0;
  for(let i=0;i<state.opacity.length;i++) if(state.alive[i]&&state.opacity[i]<=t){state.selected[i]=1;hits++;}
  rebuildGeometry(); setStatus(`Selected ${fmt(hits)} low-opacity gaussians.`);
}
function selectLargeScale() {
  if (needScan()) return;
  if(!state.scale)return; clearSelection();
  const t=Number(el.scaleRange.value); let hits=0;
  for(let i=0;i<state.scale.length;i++) if(state.alive[i]&&state.scale[i]>=t){state.selected[i]=1;hits++;}
  rebuildGeometry(); setStatus(`Selected ${fmt(hits)} large-scale halos.`);
}
function opacitySharpen() {
  if (needScan()) return;
  if(!state.opacity)return; pushHistory('opacity sharpen');
  const t=Number(el.opacityRange.value);
  const radius=Number(el.radiusRange.value)||0.08;
  const gp=buildGrid(radius);
  let killed=0, boosted=0;

  // Bilateral opacity sharpening:
  // 1. Ghost detection: low opacity AND isolated = floater → kill
  // 2. Core boost: high density neighbours AND decent opacity → amplify
  // 3. Smooth falloff: mid-range gaussians get gentle neighbourhood-weighted boost
  for(let i=0;i<state.opacity.length;i++) {
    if(!state.alive[i]) continue;
    const op=state.opacity[i];
    const n=neighbourCount(i,radius,gp);
    const sc=state.scale?.[i]??0.015;

    // Kill: transparent AND sparse (floater ghost)
    if(op<t && n<=2) { state.alive[i]=0; state.selected[i]=0; killed++; continue; }

    // Boost: well-supported, decent opacity splats — push to full solidity
    if(op>=t && n>=4) {
      const densityBoost = Math.min(1, n/12.0) * 0.25;
      const scaleBoost   = Math.max(0, 1.0 - sc/0.06) * 0.12;
      state.opacity[i]   = clamp(op + densityBoost + scaleBoost, 0, 1);
      boosted++;
    }

    // Mild suppression: orphaned mid-opacity splats
    if(op>=t && n<=1 && op<0.7) {
      state.opacity[i] = op * 0.55;
    }
  }
  rebuildGeometry(); setStatus(`Bilateral sharpen: killed ${fmt(killed)} ghosts, boosted ${fmt(boosted)} core splats.`);
}
function selectFloaters() {
  if (needScan()) return;
  clearSelection();
  const radius=Number(el.radiusRange.value), minN=Number(el.neighbourRange.value);
  const gp=buildGrid(radius); let hits=0;

  // Enhanced floater detection: sparse + large-scale + low-opacity = floater
  // More precise than pure neighbour count — avoids cutting edge detail
  for(let i=0;i<state.alive.length;i++) {
    if(!state.alive[i]) continue;
    const n  = neighbourCount(i,radius,gp);
    const op = state.opacity?.[i] ?? 1.0;
    const sc = state.scale?.[i]   ?? 0.015;

    const isSparse   = n <= minN;
    const isLargeHalo= sc > 0.07;
    const isGhost    = op < 0.18;

    // A floater needs to fail at least 2 of 3 criteria
    const failScore = (isSparse?1:0) + (isLargeHalo?1:0) + (isGhost?1:0);
    if(failScore >= 2) { state.selected[i]=1; hits++; }
  }
  rebuildGeometry(); setStatus(`Selected ${fmt(hits)} floaters (sparse+halo+ghost scored).`);
}
function densityPrune() {
  if (needScan()) return;
  const radius=Number(el.radiusRange.value), pct=Number(el.pruneRange.value);
  const gp=buildGrid(radius); const scored=[];

  // Multi-factor quality score: density + opacity + scale penalty
  // Mirrors PostShot's confidence-weighted pruning
  for(let i=0;i<state.alive.length;i++) {
    if(!state.alive[i]) continue;
    const n  = neighbourCount(i,radius,gp);
    const op = state.opacity?.[i] ?? 1.0;
    const sc = state.scale?.[i]   ?? 0.015;
    // Higher score = more valuable, keep it
    const qualityScore = n * 1.6 + op * 3.2 - Math.min(sc / 0.05, 2.0) * 1.4;
    scored.push([i, qualityScore]);
  }
  scored.sort((a,b)=>a[1]-b[1]); // lowest quality first
  const take=Math.max(1,Math.floor(scored.length*(pct/100)));
  if (!window.confirm('Density Prune will remove ' + fmt(take) + ' of ' + fmt(scored.length) + ' Gaussians from this edit session. It may erase fine edges or details. Continue?')) {
    setStatus('Density prune cancelled; no points were removed.');
    return;
  }
  pushHistory('density prune');
  for(let k=0;k<take;k++){state.alive[scored[k][0]]=0;state.selected[scored[k][0]]=0;}
  rebuildGeometry(); setStatus(`Smart prune removed ${fmt(take)} low-quality gaussians (density+opacity+scale scored).`);
}

function estimateCore() {
  if(!state.alive)return null;
  const radius=Math.max(0.03,Number(el.radiusRange.value));
  const gp=buildGrid(radius); const cands=[];
  for(let i=0;i<state.alive.length;i++) {
    if(!state.alive[i])continue;
    const n=neighbourCount(i,radius,gp), op=state.opacity?.[i]??1, sc=state.scale?.[i]??0.01;
    cands.push([i, n*1.8+op*2.5-sc*0.35]);
  }
  if(!cands.length)return null;
  cands.sort((a,b)=>b[1]-a[1]);
  const take=Math.max(24,Math.min(cands.length,Math.floor(cands.length*0.12)));
  let sw=0,cx=0,cy=0,cz=0;
  for(let k=0;k<take;k++){const[i,s]=cands[k];const w=Math.max(0.25,s);sw+=w;cx+=state.positions[i*3]*w;cy+=state.positions[i*3+1]*w;cz+=state.positions[i*3+2]*w;}
  cx/=sw;cy/=sw;cz/=sw;
  let sx=0,sy=0,sz=0;
  for(let k=0;k<take;k++){const[i,s]=cands[k];const w=Math.max(0.25,s);const dx=state.positions[i*3]-cx,dy=state.positions[i*3+1]-cy,dz=state.positions[i*3+2]-cz;sx+=dx*dx*w;sy+=dy*dy*w;sz+=dz*dz*w;}
  sx=Math.sqrt(sx/sw);sy=Math.sqrt(sy/sw);sz=Math.sqrt(sz/sw);
  const m=Math.max(radius*2.2,0.03);
  return {center:[cx,cy,cz],spread:[Math.max(sx*3.2,m),Math.max(sy*3.2,m),Math.max(sz*3.2,m)],gp};
}
function selectOuterNoise() {
  if (needScan()) return;
  const core=estimateCore(); if(!core)return; clearSelection();
  const[cx,cy,cz]=core.center,[sx,sy,sz]=core.spread;
  const radius=Math.max(0.03,Number(el.radiusRange.value)); let hits=0;
  for(let i=0;i<state.alive.length;i++) {
    if(!state.alive[i])continue;
    const x=state.positions[i*3],y=state.positions[i*3+1],z=state.positions[i*3+2];
    const nx=Math.abs((x-cx)/sx),ny=Math.abs((y-cy)/sy),nz=Math.abs((z-cz)/sz);
    const n=neighbourCount(i,radius,core.gp), op=state.opacity?.[i]??1, sc=state.scale?.[i]??0.01;
    const far=nx>1.15||ny>1.15||nz>1.15||(nx+ny+nz)>2.35;
    const weak=n<=Number(el.neighbourRange.value)||op<Number(el.opacityRange.value)||sc>Number(el.scaleRange.value);
    if(far&&weak){state.selected[i]=1;hits++;}
  }
  rebuildGeometry(); setStatus(`Selected ${fmt(hits)} outer noise gaussians.`);
}
function autoCleanSubject() {
  if (needScan()) return;
  const core=estimateCore(); if(!core)return; pushHistory('auto clean');
  const[cx,cy,cz]=core.center,[sx,sy,sz]=core.spread;
  const radius=Math.max(0.03,Number(el.radiusRange.value)); let removed=0;
  for(let i=0;i<state.alive.length;i++) {
    if(!state.alive[i])continue;
    const x=state.positions[i*3],y=state.positions[i*3+1],z=state.positions[i*3+2];
    const nx=Math.abs((x-cx)/sx),ny=Math.abs((y-cy)/sy),nz=Math.abs((z-cz)/sz);
    const n=neighbourCount(i,radius,core.gp), op=state.opacity?.[i]??1, sc=state.scale?.[i]??0.01;
    const far=nx>1.1||ny>1.1||nz>1.1||(nx+ny+nz)>2.2;
    const veryFar=nx>1.5||ny>1.5||nz>1.5||(nx+ny+nz)>3.0;
    const weak=n<=Number(el.neighbourRange.value)||op<Number(el.opacityRange.value)||sc>Number(el.scaleRange.value);
    if(veryFar||(far&&weak)){state.alive[i]=0;state.selected[i]=0;removed++;}
  }
  rebuildGeometry(); setStatus(`Auto clean removed ${fmt(removed)} noise gaussians around subject.`);
}

// ── EXPORT ────────────────────────────────────────────────────────────────────

// Filter source records without re-serializing Gaussian attributes. This keeps
// rotations, anisotropic scales, opacity logits and every SH coefficient intact.
function filterPLYBuffer(buffer, keepIndices) {
  const bytes = new Uint8Array(buffer);
  const marker = new TextEncoder().encode('end_header');
  let markerAt = -1;
  outer: for (let i = 0; i <= Math.min(bytes.length - marker.length, 1024 * 1024); i++) {
    for (let j = 0; j < marker.length; j++) if (bytes[i+j] !== marker[j]) continue outer;
    markerAt = i; break;
  }
  if (markerAt < 0) throw new Error('PLY header terminator not found');
  let bodyAt = markerAt + marker.length;
  if (bytes[bodyAt] === 13) bodyAt++;
  if (bytes[bodyAt] !== 10) throw new Error('Unsupported PLY header line ending');
  bodyAt++;
  const header = new TextDecoder().decode(bytes.subarray(0, bodyAt));
  const fmt = header.match(/^format\s+(\S+)/m)?.[1];
  const countMatch = header.match(/^element[ \t]+vertex[ \t]+(\d+)[ \t]*$/m);
  if (!countMatch) throw new Error('PLY header has no vertex element');
  const sourceCount = Number(countMatch[1]);
  if (keepIndices.some(i => !Number.isInteger(i) || i < 0 || i >= sourceCount)) throw new Error('PLY edit index is outside the source vertex range');
  const updatedHeader = header.replace(/^element[ \t]+vertex[ \t]+\d+[ \t]*$/m, 'element vertex ' + keepIndices.length);

  if (fmt === 'binary_little_endian' || fmt === 'binary_big_endian') {
    const types = { char:1, int8:1, uchar:1, uint8:1, short:2, int16:2, ushort:2, uint16:2, int:4, int32:4, uint:4, uint32:4, float:4, float32:4, double:8, float64:8 };
    const lines = header.split(/\r?\n/);
    let inVertex = false, seenVertex = false, stride = 0;
    for (const line of lines) {
      const el = line.match(/^element\s+(\S+)\s+(\d+)/);
      if (el) { inVertex = el[1] === 'vertex'; if (inVertex) seenVertex = true; else if (!seenVertex) throw new Error('PLY has elements before vertex; refusing unsafe record filtering'); continue; }
      if (!inVertex || !line.startsWith('property ')) continue;
      const p = line.match(/^property\s+(\S+)\s+(\S+)/);
      if (!p || p[1] === 'list' || !types[p[1]]) throw new Error('Unsupported non-scalar PLY vertex property: ' + line);
      stride += types[p[1]];
    }
    if (!stride || bodyAt + sourceCount * stride > bytes.length) throw new Error('PLY vertex data does not match its header');
    const h = new TextEncoder().encode(updatedHeader);
    const output = new Uint8Array(h.length + keepIndices.length * stride + (bytes.length - bodyAt - sourceCount * stride));
    output.set(h, 0);
    let dst = h.length;
    for (const i of keepIndices) { output.set(bytes.subarray(bodyAt + i*stride, bodyAt + (i+1)*stride), dst); dst += stride; }
    output.set(bytes.subarray(bodyAt + sourceCount*stride), dst);
    return output.buffer;
  }
  if (fmt === 'ascii') {
    const lines = new TextDecoder().decode(bytes.subarray(bodyAt)).split(/\r?\n/);
    const vertexLines = lines.slice(0, sourceCount);
    if (vertexLines.length !== sourceCount) throw new Error('ASCII PLY has fewer vertex records than declared');
    const remainder = lines.slice(sourceCount).join('\n');
    const newBody = keepIndices.map(i => vertexLines[i]).join('\n') + '\n' + remainder;
    const h = new TextEncoder().encode(updatedHeader), b = new TextEncoder().encode(newBody);
    const out = new Uint8Array(h.length + b.length); out.set(h); out.set(b, h.length);
    return out.buffer;
  }
  throw new Error('Unsupported PLY format "' + fmt + '"; source was not modified.');
}

function buildEditedSourceBuffer() {
  if (!state.sourceBuffer || !state.alive) throw new Error('No source file is loaded');
  const keep = [];
  for (let i=0; i<state.alive.length; i++) if (state.alive[i]) keep.push(i);
  if (state.fileType === 'ply') {
    const headerText = new TextDecoder().decode(new Uint8Array(state.sourceBuffer).subarray(0, Math.min(state.sourceBuffer.byteLength, 1024 * 1024)));
        const declared = Number(headerText.match(/^element[ \t]+vertex[ \t]+(\d+)[ \t]*$/m)?.[1]);
    if (!Number.isInteger(declared) || declared !== state.alive.length) throw new Error('Source PLY vertex count does not match the editable point count; refusing to export.');
    return filterPLYBuffer(state.sourceBuffer, keep);
  }
  if (state.fileType === 'splat') {
    const src = new Uint8Array(state.sourceBuffer), rowSize = state.splatRowSize || 32;
    const out = new Uint8Array(keep.length * rowSize);
    keep.forEach((i,row) => out.set(src.subarray(i*rowSize,(i+1)*rowSize),row*rowSize));
    return out.buffer;
  }
  throw new Error('Unsupported source format');
}

function exportCleaned() {
  if (needScan()) return;
  if(!state.alive) return;
  try {
    const buffer = buildEditedSourceBuffer();
    const ext = state.fileType === 'ply' ? 'ply' : 'splat';
    const name = state.fileName.replace(/\.(ply|splat)$/i,'') + '.cleaned.' + ext;
    const blob = new Blob([buffer], {type:'application/octet-stream'});
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    const count = state.alive.reduce((n,v)=>n+(v?1:0),0);
    setStatus('Exported ' + name + ' — preserved original Gaussian attributes for ' + fmt(count) + ' records.');
  } catch(err) {
    console.error('[FUMOCA] source-preserving export failed', err);
    setStatus('Export stopped to protect the source PLY: ' + err.message);
  }
}

async function saveToSupabase() {
  const params=new URLSearchParams(location.search), splatId=params.get('splatId');
  if(!splatId){setStatus('No splatId in URL — open from feed to save.'); return;}
  if(!state.alive){setStatus('No file loaded.'); return;}
  setStatus('Saving cleaned derivative…', true);
  try {
    const {supabase}=await import('../supabaseClient.js');
    const buffer=buildEditedSourceBuffer(), ext=state.fileType==='ply'?'ply':'splat';
    const blob=new Blob([buffer],{type:'application/octet-stream'});
    const path='splats/' + splatId + '/cleaned_' + Date.now() + '.' + ext;
    const { publicUrl, fileKey, error } = await r2.from('nif-files').upload(path, blob, {contentType:'application/octet-stream'});
    if(error)throw error;
    if(!fileKey)throw new Error('Storage upload returned no file key; refusing to save an unresolvable edit.');
    const { data: record, error: readError } = await supabase.from('nif_files').select('meta').eq('id',splatId).single();
    if(readError)throw new Error('Could not load NIF metadata: ' + readError.message);
    if(!record)throw new Error('NIF record was not found; the uploaded derivative was not registered.');
    const meta = {
      ...(record.meta && typeof record.meta === 'object' ? record.meta : {}),
      [ext === 'splat' ? 'cleaned_splat' : 'cleaned_ply']: {
        r2_key: fileKey, public_url: publicUrl || null,
        gaussian_count: state.alive.reduce((n,v)=>n+(v?1:0),0),
        created_at: new Date().toISOString(), source_format: ext,
        preserves_source_attributes: true,
      },
    };
    const { error: updateError } = await supabase.from('nif_files').update({meta}).eq('id',splatId);
    if(updateError)throw new Error('Could not register cleaned derivative: ' + updateError.message);
    setStatus('Saved cleaned ' + ext.toUpperCase() + ' derivative. Original NIF remains unchanged.');
  } catch(err) { setStatus('Save failed: ' + err.message); }
}

// ── LASSO OVERLAY ─────────────────────────────────────────────────────────────
function renderLasso() {
  el.lassoSvg.innerHTML='';
  if(state.mode==='box'&&state.dragStart&&state.dragCurrent) {
    const x=Math.min(state.dragStart.x,state.dragCurrent.x),y=Math.min(state.dragStart.y,state.dragCurrent.y);
    const w=Math.abs(state.dragCurrent.x-state.dragStart.x),h=Math.abs(state.dragCurrent.y-state.dragStart.y);
    const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
    rect.setAttribute('x',x);rect.setAttribute('y',y);rect.setAttribute('width',w);rect.setAttribute('height',h);
    rect.setAttribute('class','lasso-poly');el.lassoSvg.appendChild(rect);
  } else if(state.lassoPoints.length>=2) {
    const poly=document.createElementNS('http://www.w3.org/2000/svg','polyline');
    poly.setAttribute('points',state.lassoPoints.map(p=>`${p.x},${p.y}`).join(' '));
    poly.setAttribute('class','lasso-ghost');el.lassoSvg.appendChild(poly);
  }
}

// ── POINTER EVENTS ────────────────────────────────────────────────────────────
let _brushActive=false, _brushTimer=null;
renderer.domElement.addEventListener('pointerdown',e=>{
  if(state.mode==='orbit')return;
  _brushActive=true;
  state.dragging=true; state.dragStart={x:e.clientX,y:e.clientY}; state.dragCurrent={x:e.clientX,y:e.clientY};
  if(state.mode==='lasso') state.lassoPoints=[{x:e.clientX,y:e.clientY}];
  if(state.mode==='brush-erase'||state.mode==='brush-select'||state.mode==='paint') {
    pushHistory(state.mode);
    applyBrush(e.clientX,e.clientY);
  }
  renderLasso();
});
window.addEventListener('pointermove',e=>{
  // Update brush cursor
  if(state.mode.includes('brush')||state.mode==='paint') {
    const d=state.brushSize*2;
    el.brushCursor.style.left=e.clientX+'px';el.brushCursor.style.top=e.clientY+'px';
    el.brushCursor.style.width=d+'px';el.brushCursor.style.height=d+'px';
    el.brushCursor.style.display='block';
  } else { el.brushCursor.style.display='none'; }
  if(!state.dragging||state.mode==='orbit') return;
  state.dragCurrent={x:e.clientX,y:e.clientY};
  if(state.mode==='lasso') {
    const last=state.lassoPoints[state.lassoPoints.length-1];
    if(!last||Math.hypot(last.x-e.clientX,last.y-e.clientY)>4) state.lassoPoints.push({x:e.clientX,y:e.clientY});
  }
  if((state.mode==='brush-erase'||state.mode==='brush-select'||state.mode==='paint')&&_brushActive) {
    // Throttle brush to every 16ms for performance
    clearTimeout(_brushTimer);
    _brushTimer=setTimeout(()=>applyBrush(e.clientX,e.clientY),8);
  }
  renderLasso();
});
window.addEventListener('pointerup',e=>{
  _brushActive=false;
  if(!state.dragging||state.mode==='orbit'){state.dragging=false;return;}
  if(state.mode==='box'&&state.dragStart&&state.dragCurrent) selectByScreen([state.dragStart,state.dragCurrent],true);
  if(state.mode==='lasso'&&state.lassoPoints.length>=3) selectByScreen(state.lassoPoints,false);
  state.dragging=false;state.dragStart=null;state.dragCurrent=null;state.lassoPoints=[];
  renderLasso();
});
window.addEventListener('mouseleave',()=>{ el.brushCursor.style.display='none'; });

// ── MESH ENGINE INTEGRATION ───────────────────────────────────────────────────
let _meshEngine=null, _meshVisible=false, _soundEngine=null, _splatSettings={};

function getMeshEngine() {
  if(!_meshEngine) {
    _meshEngine=new MeshEngine(scene,camera,renderer,
      (pct,msg)=>{
        setProgress(pct); setStatus(msg,pct<100);
        const el2=document.getElementById('meshStatus');
        if(el2)el2.textContent=`${msg} (${pct}%)`;
      },
      (report)=>{
        const scoreEl=document.getElementById('meshPrintScore');
        const gradeEl=document.getElementById('meshPrintGrade');
        const warnEl=document.getElementById('meshPrintWarnings');
        const sc=report.printabilityScore;
        const scColor=sc>=80?'#C8FF00':sc>=55?'#ffcc00':'#ff6464';
        if(scoreEl){scoreEl.textContent=sc;scoreEl.style.color=scColor;}
        if(gradeEl){gradeEl.textContent=report.grade;gradeEl.style.color=scColor;}
        if(warnEl){
          const sizeInfo=(report.sizeX&&Number(report.sizeX)>0)?`<div style="color:#aaa;font-size:11px;">📐 ${report.sizeX}×${report.sizeY}×${report.sizeZ} mm ${report.calibrated?'<span style=\"color:#C8FF00;\">✓ calibrated</span>':'<span style=\"color:#ff9d9d;\">⚠ estimate — not calibrated</span>'}</div>`:'';
          warnEl.innerHTML=[
            `<div style="color:#aaa;font-size:11px;">▸ ${(report.triCount||0).toLocaleString()} tris · ${(report.vertCount||0).toLocaleString()} verts</div>`,
            sizeInfo,
            `<div style="color:${report.isWatertight?'#C8FF00':'#ff9d9d'};font-size:11px;">${report.isWatertight?'✓ Watertight':'⚠ Not watertight'}</div>`,
            ...(report.warnings||[]).map(w=>`<div style="color:#ffcc00;font-size:11px;">⚠ ${w}</div>`),
            ...(report.suggestions||[]).map(s=>`<div style="color:#aaa;font-size:11px;">💡 ${s}</div>`),
          ].filter(Boolean).join('');
        }
      }
    );
  }
  return _meshEngine;
}

function initMeshPanel() {
  if(document.getElementById('meshEnginePanel')) return;
  const rp=el.rightPanel;
  rp.style.cssText='position:fixed;right:14px;top:78px;bottom:14px;width:320px;z-index:20;background:rgba(6,8,16,.96);border:1px solid rgba(255,255,255,.1);backdrop-filter:blur(24px);border-radius:20px;overflow:hidden;display:flex;flex-direction:column;transform:translateX(calc(100% + 14px));transition:transform .3s cubic-bezier(.4,0,.2,1)';
  const R=(id,mn,mx,st,v,c='#C8FF00')=>`<input id="${id}" type="range" min="${mn}" max="${mx}" step="${st}" value="${v}" style="width:100%;accent-color:${c};height:4px;cursor:pointer">`;
  const N=(id,v,mn,mx,st,ph='')=>`<input id="${id}" type="number" value="${v}" min="${mn}" max="${mx}" step="${st}" placeholder="${ph}" style="width:100%;padding:6px 10px;border-radius:8px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);color:#f5f5f5;font:inherit;font-size:12px;box-sizing:border-box">`;
  const C=(id,ch,label,c='#C8FF00')=>`<label style="display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer;user-select:none"><input id="${id}" type="checkbox" ${ch?'checked':''} style="accent-color:${c}">${label}</label>`;
  const B=(id,text,bg,bd,col)=>`<button id="${id}" style="padding:9px;border-radius:10px;background:${bg};border:1px solid ${bd};color:${col};font:700 12px/1 inherit;cursor:pointer;width:100%;margin-bottom:5px">${text}</button>`;
  const SEC=(title,body,c='#C8FF00')=>`<div style="padding:12px;border-radius:12px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);margin-bottom:8px"><div style="font-size:10px;font-weight:800;color:${c};letter-spacing:.08em;margin-bottom:9px">${title}</div>${body}</div>`;
  rp.innerHTML=`
    <div id="meshEnginePanel" style="display:flex;flex-direction:column;height:100%">
      <div style="padding:14px 16px 10px;border-bottom:1px solid rgba(255,255,255,.09);display:flex;justify-content:space-between;align-items:center;flex-shrink:0">
        <div style="font-size:14px;font-weight:800;color:#C8FF00;font-family:Syne,sans-serif">🧱 3D Print Studio</div>
        <button id="meshPanelCloseBtn" style="background:none;border:none;color:#aaa;font-size:18px;cursor:pointer;line-height:1">✕</button>
      </div>
      <div style="flex:1;overflow-y:auto;padding:12px">
        ${SEC('RECONSTRUCTION',`
          <div style="display:flex;justify-content:space-between;font-size:11px;color:#aaa"><span>Voxel Size</span><span id="meshVoxelLabel" style="color:#C8FF00">0.012</span></div>
          ${R('meshVoxelRange','0.003','0.08','0.001','0.012')}
          <div style="display:flex;justify-content:space-between;font-size:11px;color:#aaa;margin-top:8px"><span>Smooth Passes</span><span id="meshSmoothLabel" style="color:#C8FF00">2</span></div>
          ${R('meshSmoothRange','0','14','1','2')}
          <div style="display:flex;justify-content:space-between;font-size:11px;color:#aaa;margin-top:8px"><span>Keep Triangles</span><span id="meshDecimLabel" style="color:#C8FF00">100%</span></div>
          ${R('meshDecimRange','5','100','5','100')}
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px">
            ${C('meshFillHolesCheck',true,'Fill holes')} ${C('meshRepairCheck',true,'Repair manifold')}
            ${C('meshWireframeCheck',false,'Wireframe','#7b2fff')} ${C('meshOverhangCheck',false,'Overhangs','#ff4444')}
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px">
            <div><div style="font-size:10px;color:#aaa;margin-bottom:3px">Shading</div>
            <select id="meshShadingSelect" style="width:100%;padding:5px 8px;border-radius:8px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);color:#f5f5f5;font:inherit;font-size:11px"><option value="smooth">Smooth</option><option value="flat">Flat</option></select></div>
            <div><div style="font-size:10px;color:#aaa;margin-bottom:3px">Overhang °</div>${N('meshOverhangAngle','45','10','89','1')}</div>
          </div>`)}
        ${SEC('PRINT SIZING',`
          <div style="font-size:11px;color:#aaa;margin-bottom:5px">Scale longest axis to mm (0 = no scale)</div>
          ${N('meshScaleMM','0','0','9999','1','e.g. 100 = 10cm')}
          <div style="margin-top:8px">${C('meshHollowCheck',false,'Hollow shell')}</div>
          <div id="meshHollowWrap" style="display:none;margin-top:6px"><div style="font-size:10px;color:#aaa;margin-bottom:3px">Shell thickness (mm)</div>${N('meshShellThickMM','2','0.5','10','0.5')}</div>`,'#ffcc00')}
        <button id="meshBuildBtn" style="width:100%;padding:12px;border-radius:12px;background:rgba(200,255,0,.12);border:1px solid rgba(200,255,0,.3);color:#C8FF00;font:800 13px/1 inherit;cursor:pointer;margin-bottom:8px">⚙️ Build Mesh</button>
        ${SEC('SCULPT',`
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
            <button id="meshSmoothBtn" style="padding:9px;border-radius:9px;background:rgba(123,47,255,.1);border:1px solid rgba(123,47,255,.2);color:#b48fff;font:700 11px/1 inherit;cursor:pointer">💆 Smooth</button>
            <button id="meshSharpenBtn" style="padding:9px;border-radius:9px;background:rgba(255,170,0,.08);border:1px solid rgba(255,170,0,.2);color:#ffcc44;font:700 11px/1 inherit;cursor:pointer">✦ Sharpen</button>
            <button id="meshFillNowBtn" style="padding:9px;border-radius:9px;background:rgba(0,200,100,.08);border:1px solid rgba(0,200,100,.2);color:#44ffaa;font:700 11px/1 inherit;cursor:pointer">🕳 Fill Holes</button>
            <button id="meshRepairNowBtn" style="padding:9px;border-radius:9px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);color:#f5f5f5;font:700 11px/1 inherit;cursor:pointer">🔧 Fix Manifold</button>
            <button id="meshUndoBtn" style="padding:9px;border-radius:9px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);color:#aaa;font:700 11px/1 inherit;cursor:pointer">↩ Undo</button>
            <button id="meshToggleVisBtn" style="padding:9px;border-radius:9px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);color:#aaa;font:700 11px/1 inherit;cursor:pointer">👁 Toggle</button>
          </div>`,'#b48fff')}
        <button id="meshAutoRepairBtn" style="width:100%;padding:10px;border-radius:10px;background:rgba(0,200,100,.1);border:1px solid rgba(0,200,100,.25);color:#44ffaa;font:800 12px/1 inherit;cursor:pointer;margin-bottom:8px">🩺 Auto Repair for Print</button>
        ${SEC('PRINTABILITY',`
          <div style="display:flex;align-items:baseline;gap:8px;margin-bottom:6px">
            <span id="meshPrintScore" style="font-size:36px;font-weight:900;color:#555;line-height:1">—</span>
            <span id="meshPrintGrade" style="font-size:22px;font-weight:900;color:#555"></span>
            <span style="font-size:10px;color:#444">/ 100</span>
          </div>
          <div id="meshPrintWarnings" style="display:flex;flex-direction:column;gap:4px"></div>
          <div style="margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,.08)">
            <div style="font-size:10px;color:#aaa;margin-bottom:5px">
              Recalibrate a specific axis (works after sculpting/repair too — video reconstruction has no absolute scale, so this is the only way to know these numbers are real mm, not a guess)
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px">
              <select id="meshCalAxis" style="padding:6px;border-radius:8px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);color:#f5f5f5;font:inherit;font-size:11px">
                <option value="x">X axis</option><option value="y">Y axis</option><option value="z">Z axis</option>
              </select>
              ${N('meshCalMM','','0.1','99999','0.1','known mm')}
              <button id="meshCalibrateBtn" style="padding:6px;border-radius:8px;background:rgba(255,157,157,.12);border:1px solid rgba(255,157,157,.3);color:#ff9d9d;font:700 11px/1 inherit;cursor:pointer">Apply</button>
            </div>
          </div>`,'#ff9d9d')}
        <div id="meshStatus" style="font-size:11px;color:#aaa;padding:8px;border-radius:8px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.06);margin-bottom:8px">Load a splat or PLY, then click Build.</div>
        ${SEC('EXPORT',`
          ${B('meshExportStlBtn','📦 STL — Universal (Cura, Bambu, PrusaSlicer)','rgba(200,255,0,.08)','rgba(200,255,0,.2)','#C8FF00')}
          ${B('meshExport3mfBtn','📦 3MF — Bambu Studio native','rgba(123,47,255,.1)','rgba(123,47,255,.2)','#b48fff')}
          ${B('meshExportObjBtn','📦 OBJ + colours (Blender, Fusion 360)','rgba(255,255,255,.04)','rgba(255,255,255,.09)','#f5f5f5')}
          ${B('meshExportPlyBtn','📦 PLY mesh (MeshLab, CloudCompare)','rgba(255,255,255,.04)','rgba(255,255,255,.09)','#f5f5f5')}`)}
      </div>
    </div>`;

  const g=(id)=>document.getElementById(id);
  const vR=g('meshVoxelRange'),smR=g('meshSmoothRange'),dcR=g('meshDecimRange');
  const fillC=g('meshFillHolesCheck'),repC=g('meshRepairCheck'),wireC=g('meshWireframeCheck'),ovhC=g('meshOverhangCheck');
  const shadS=g('meshShadingSelect'),ovhA=g('meshOverhangAngle'),scMM=g('meshScaleMM'),holC=g('meshHollowCheck'),shlMM=g('meshShellThickMM');
  vR.addEventListener('input',e=>g('meshVoxelLabel').textContent=Number(e.target.value).toFixed(3));
  smR.addEventListener('input',e=>g('meshSmoothLabel').textContent=e.target.value);
  dcR.addEventListener('input',e=>g('meshDecimLabel').textContent=e.target.value+'%');
  wireC.addEventListener('change',e=>_meshEngine?.setShowWireframe(e.target.checked));
  ovhC.addEventListener('change',e=>_meshEngine?.setShowOverhangs(e.target.checked));
  shadS.addEventListener('change',e=>_meshEngine?.setShadingMode(e.target.value));
  holC.addEventListener('change',e=>{g('meshHollowWrap').style.display=e.target.checked?'block':'none';});
  function applyMeshParams(me){
    me.setVoxelSize(Number(vR.value));me.setSmoothIterations(Number(smR.value));me.setDecimationTarget(Number(dcR.value)/100);
    me.setFillHoles(fillC.checked);me.setRepairManifold(repC.checked);me.setShowWireframe(wireC.checked);me.setShowOverhangs(ovhC.checked);
    me.setShadingMode(shadS.value);me.setOverhangAngle(Number(ovhA.value)||45);
    const mm=Number(scMM.value)||0;me.setScaleToMM(mm>0?mm:null);
    me.setHollowShell(holC.checked,Number(shlMM.value)||2);
  }
  g('meshBuildBtn').addEventListener('click',async()=>{
    if(!state.positions){document.getElementById('meshStatus').textContent='Load a file first.';return;}
    const me=getMeshEngine();applyMeshParams(me);me.setPoints(state.positions,state.colors,state.alive);
    _meshVisible=true;me.show();await me.rebuildLive();
  });
  g('meshAutoRepairBtn').addEventListener('click',async()=>await getMeshEngine().autoRepairForPrint());
  g('meshSmoothBtn').addEventListener('click',async()=>await getMeshEngine().smoothSelected(Number(smR.value)||2));
  g('meshSharpenBtn').addEventListener('click',async()=>await getMeshEngine().sharpen(1));
  g('meshFillNowBtn').addEventListener('click',async()=>{
    const me=getMeshEngine();if(!me._vArr){document.getElementById('meshStatus').textContent='Build first.';return;}
    me._pushHistory();const r=me._fillHolesAdvanced(me._vArr,me._nArr,me._cArr,me._iArr);
    me._vArr=r.vArr;me._nArr=r.nArr;me._cArr=r.cArr;me._iArr=r.iArr;
    me._nArr=me._recomputeNormals(me._vArr,me._iArr);me._commitGeometry(me._vArr,me._nArr,me._cArr,me._iArr);
    const rp=me._checkPrintability(me._vArr,me._nArr,me._iArr);me._onPrintReport(rp);me._report(100,'Holes filled.');
  });
  g('meshRepairNowBtn').addEventListener('click',async()=>{
    const me=getMeshEngine();if(!me._vArr){return;}
    me._pushHistory();const r=me._repairNonManifold(me._vArr,me._nArr,me._cArr,me._iArr);
    me._vArr=r.vArr;me._nArr=r.nArr;me._cArr=r.cArr;me._iArr=r.iArr;
    me._commitGeometry(me._vArr,me._nArr,me._cArr,me._iArr);me._report(100,'Non-manifold removed.');
  });
  g('meshUndoBtn').addEventListener('click',()=>getMeshEngine().undo());
  g('meshToggleVisBtn').addEventListener('click',()=>{if(_meshEngine){_meshVisible=!_meshVisible;_meshVisible?_meshEngine.show():_meshEngine.hide();}});
  g('meshCalibrateBtn').addEventListener('click',()=>{
    const axis=g('meshCalAxis').value;const mm=Number(g('meshCalMM').value);
    if(!(mm>0)){document.getElementById('meshStatus').textContent='Enter a positive real-world measurement in mm first.';return;}
    getMeshEngine().calibrateScale(axis,mm);
  });
  const bname=()=>(state.fileName||'fumoca').replace(/\.[^.]+$/,'');
  g('meshExportStlBtn').addEventListener('click',()=>getMeshEngine().exportSTL(bname()+'.stl'));
  g('meshExport3mfBtn').addEventListener('click',()=>getMeshEngine().export3MF(bname()+'.3mf'));
  g('meshExportObjBtn').addEventListener('click',()=>getMeshEngine().exportOBJ(bname()+'.obj'));
  g('meshExportPlyBtn').addEventListener('click',()=>getMeshEngine().exportPLY(bname()+'_mesh.ply'));
  g('meshPanelCloseBtn').addEventListener('click',()=>{rp.style.transform='translateX(calc(100% + 14px))';rp.classList.remove('open');});
}

// ── ANIMATE LOOP ──────────────────────────────────────────────────────────────
function animate() {
  requestAnimationFrame(animate);
  controls.update();
  syncSplatCamera();
  renderer.render(scene,camera);
}
animate();
window.addEventListener('resize',()=>{
  camera.aspect=window.innerWidth/window.innerHeight;camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth,window.innerHeight);
  const nativeRenderer=state.actualSplatViewer?.renderer;
  if(nativeRenderer){
    const host=el.actualSplatHost;
    nativeRenderer.setSize(Math.max(1,host.clientWidth||window.innerWidth),Math.max(1,host.clientHeight||window.innerHeight));
  }
  if(state.actualSplatCamera){state.actualSplatCamera.aspect=camera.aspect;state.actualSplatCamera.updateProjectionMatrix();}
  renderLasso();
});

// ── RANGE LABEL BINDINGS ──────────────────────────────────────────────────────
el.brushSizeRange.addEventListener('input',e=>{state.brushSize=Number(e.target.value);el.brushSizeVal.textContent=e.target.value;const d=state.brushSize*2;el.brushCursor.style.width=d+'px';el.brushCursor.style.height=d+'px';});
el.brushStrRange.addEventListener('input',e=>{state.brushStrength=Number(e.target.value)/100;el.brushStrVal.textContent=e.target.value+'%';});
el.brightnessRange.addEventListener('input',e=>{state.brightness=Number(e.target.value)/100;el.brightnessVal.textContent=(state.brightness).toFixed(1)+'×';rebuildGeometry();});
el.ptScaleRange.addEventListener('input',e=>{state.ptScale=Number(e.target.value)/100;el.ptScaleVal.textContent=(state.ptScale).toFixed(1)+'×';rebuildGeometry();});
el.radiusRange.addEventListener('input',e=>el.radiusVal.textContent=Number(e.target.value).toFixed(2));
el.neighbourRange.addEventListener('input',e=>el.neighbourVal.textContent=e.target.value);
el.opacityRange.addEventListener('input',e=>el.opacityVal.textContent=Number(e.target.value).toFixed(2));
el.scaleRange.addEventListener('input',e=>el.scaleVal.textContent=Number(e.target.value).toFixed(2));
el.pruneRange.addEventListener('input',e=>el.pruneVal.textContent=e.target.value+'%');

// ── BUTTON BINDINGS ───────────────────────────────────────────────────────────
el.orbitBtn.addEventListener('click',()=>setMode('orbit'));
el.boxBtn.addEventListener('click',()=>setMode('box'));
el.lassoBtn.addEventListener('click',()=>setMode('lasso'));
el.brushEraseBtn.addEventListener('click',()=>setMode('brush-erase'));
el.brushSelectBtn.addEventListener('click',()=>setMode('brush-select'));
el.paintBtn.addEventListener('click',()=>setMode('paint'));
el.deleteBtn.addEventListener('click',deleteSelected);
el.clearSelBtn.addEventListener('click',clearSelection);
el.undoBtn.addEventListener('click',undo);
el.invertSelBtn.addEventListener('click',invertSelection);
el.growSelBtn.addEventListener('click',growSelection);
el.shrinkSelBtn.addEventListener('click',shrinkSelection);
el.dispSplatBtn.addEventListener('click',()=>setDisplayMode(DISP.SPLAT));
el.dispBlobBtn.addEventListener('click',()=>setDisplayMode(DISP.BLOB));
el.dispDotBtn.addEventListener('click',()=>setDisplayMode(DISP.DOT));
el.dispColorBtn.addEventListener('click',()=>setDisplayMode(DISP.COLOR));
el.dispOpacBtn.addEventListener('click',()=>setDisplayMode(DISP.OPACITY));
el.dispScaleBtn.addEventListener('click',()=>setDisplayMode(DISP.SCALE));
el.autoCleanBtn.addEventListener('click',autoCleanSubject);
el.selectFloatersBtn.addEventListener('click',selectFloaters);
el.selectOuterBtn.addEventListener('click',selectOuterNoise);
el.selectLowOpBtn.addEventListener('click',selectLowOpacity);
el.selectLargeScaleBtn.addEventListener('click',selectLargeScale);
el.opacSharpenBtn.addEventListener('click',opacitySharpen);
el.densityPruneBtn.addEventListener('click',densityPrune);
el.exportCleanedBtn.addEventListener('click',exportCleaned);
el.exportBtn.addEventListener('click',exportCleaned);
el.saveToSupabaseBtn.addEventListener('click',saveToSupabase);
el.openBtn.addEventListener('click',()=>el.fileInput.click());
el.fileInput.addEventListener('change',async e=>{ const f=e.target.files?.[0]; if(f)await loadFile(f).catch(err=>setStatus(err.message)); });
el.backBtn.addEventListener('click',()=>{ if(document.referrer)history.back();else location.href='viewer.html'; });
el.meshToggleBtn.addEventListener('click',()=>{
  initMeshPanel();
  const rp=el.rightPanel;
  const isOpen=rp.style.transform==='translateX(0px)'||rp.style.transform.includes('translateX(0)');
  rp.style.transform=isOpen?'translateX(calc(100% + 14px))':'translateX(0)';
});

// ── KEYBOARD ─────────────────────────────────────────────────────────────────
window.addEventListener('keydown',e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();undo();return;}
  if(e.key==='Delete'||e.key==='Backspace'){if(document.activeElement.tagName!=='INPUT'){e.preventDefault();deleteSelected();return;}}
  if(e.key==='Escape'){e.preventDefault();clearSelection();state.lassoPoints=[];renderLasso();return;}
  if(e.key.toLowerCase()==='b')setMode('orbit');
  if(e.key.toLowerCase()==='x')setMode('box');
  if(e.key.toLowerCase()==='e')setMode('brush-erase');
  if(e.key.toLowerCase()==='g')setDisplayMode(state.displayMode===DISP.BLOB?DISP.DOT:DISP.BLOB);
});

// ── DRAG & DROP ───────────────────────────────────────────────────────────────
['dragenter','dragover'].forEach(t=>window.addEventListener(t,e=>{e.preventDefault();el.dropZone.classList.add('drag-over');}));
['dragleave','drop'].forEach(t=>window.addEventListener(t,e=>{e.preventDefault();el.dropZone.classList.remove('drag-over');}));
window.addEventListener('drop',async e=>{ const f=e.dataTransfer?.files?.[0];if(f)await loadFile(f).catch(err=>setStatus(err.message)); });
el.dropZone.addEventListener('click',()=>el.fileInput.click());

// ── SECTION TOGGLES ───────────────────────────────────────────────────────────
document.querySelectorAll('.section-head').forEach(h=>{
  h.addEventListener('click',()=>h.closest('.section').classList.toggle('collapsed'));
});

// ── BOOTSTRAP FROM URL ────────────────────────────────────────────────────────
(async function bootstrap(){
  const params=new URLSearchParams(location.search);
  const fileUrl=params.get('file'), back=params.get('back');
  if(back) el.backBtn.onclick=()=>{location.href=back;};
  if(!fileUrl) return;
  try {
    setStatus('Loading from viewer…',true);setProgress(20);
    const res=await fetch(fileUrl);
    if(!res.ok) throw new Error(`Fetch failed: ${res.status}`);
    const blob=await res.blob();
    const name=decodeURIComponent((fileUrl.split('/').pop()||'scene').split('?')[0]);
    const file=new File([blob],name,{type:blob.type||'application/octet-stream'});
    await loadFile(file,fileUrl);
  } catch(err) { setStatus(`Handoff failed: ${err.message}`); }
})();
