import FumocMeshExtractor from './fumoc-mesh-extractor.js';
import { computeGaussianSourceSignature, compareGaussianSourceSignature } from './dual-surface-contract.js';
import { exportSelectionAsFigurine, reconstructSceneWithOrientedSurfels, pollPrintJob } from './print-export.js';
import { decodeNif } from './nif-format.js';
import { createDocumentModel } from './document-model.js';
import { buildSupportPlaneTransform } from './support-plane-transform.js';
import { normalizeMeshComponents } from './mesh-component-contract.js';
import { combineMeshComponents } from './mesh-component-contract.js';
import { assignGaussianMemberships } from './gaussian-component-membership.js';
import { findGaussianRowsBelowSupportPlane } from './support-plane-trim.js';
import { capPlanarBoundaryLoops } from './planar-mesh-cap.js';
import r2 from '../r2Client.js';
import { supabase } from '../supabaseClient.js';

/**
 * Studio Mesh & Print panel
 *
 * Wires existing fumoc-mesh-* / print-export / gap-filler into a calm UI:
 *  Extract mesh → fill holes → quality preset → export STL / queue print job
 */

export function mountMeshPrintPanel(container, { onStatus } = {}) {
  if (!container) return;

  container.innerHTML = `
    <div class="section">
      <div class="sec-head"><span class="sec-label">Mesh from points</span><span class="sec-badge">LOCAL</span></div>
      <div class="sec-body">
        <div class="hint">Build a surface from the current live NIF, PLY, or LiDAR points. PLY and OBJ keep transferred vertex color; STL is for printing.</div>
        <div class="hint" style="margin-top:5px">The colored mesh is stored in NIF beside the original splats. Use the layer switches to inspect either representation or overlay them.</div>
        <div class="ctrl-row">
          <span class="ctrl-label">Surface detail</span>
        <span class="ctrl-val" id="meshResVal">32³</span>
        </div>
        <input type="range" id="meshRes" min="64" max="160" step="32" value="128">
        <label style="display:block;font-size:11px;margin-top:8px">Surface continuity <span id="meshContinuityVal" style="float:right;color:var(--neon)">1.50x</span>
          <input id="meshContinuity" type="range" min="0.75" max="2.5" step="0.05" value="1.5" style="display:block;width:100%">
        </label>
        <div class="hint">Lower keeps sharper gaps and panel edges. Higher blends sparse areas and may soften detail. It cannot recover surfaces the capture never saw.</div>
        <label style="display:block;font-size:11px;margin-top:8px">Surface threshold (0 = automatic)
          <input id="meshThreshold" type="number" min="0" max="10" step="0.01" value="0" style="display:block;width:100%;padding:7px;border-radius:7px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff;margin-top:4px">
        </label>
        <label style="display:block;font-size:11px;margin-top:8px">Density bridging passes <span id="meshDensitySmoothingVal" style="float:right;color:var(--neon)">1</span>
          <input id="meshDensitySmoothing" type="range" min="0" max="3" step="1" value="1" style="width:100%">
        </label>
        <div class="hint">Bridges only small density cavities with support from multiple opposing directions. A single gap between two separate nearby sheets is not enough to trigger a bridge. This does not invent unseen geometry.</div>
        <label style="display:block;font-size:11px">Mesh smoothing passes
          <input id="meshSmooth" type="range" min="0" max="4" step="1" value="1" style="width:100%">
        </label>
        <div class="hint">This smooths the extracted triangles after reconstruction. It is separate from density bridging and cannot close large holes. Closed results still depend on capture coverage.</div>
        <label style="display:block;font-size:11px;margin:8px 0 6px">Mesh format
          <select id="meshFormat" style="display:block;width:100%;padding:8px;border-radius:8px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff;margin-top:4px">
            <option value="ply">Colored PLY - keep scene scale</option>
            <option value="obj">Colored OBJ - keep scene scale</option>
            <option value="stl">STL - scale to print height</option>
          </select>
        </label>
        <label style="display:flex;align-items:center;gap:7px;font-size:11px;margin:6px 0"><input id="meshPreviewToggle" type="checkbox" disabled> Show solid mesh</label>
        <label style="display:flex;align-items:center;gap:7px;font-size:11px;margin:6px 0"><input id="meshSplatLayerToggle" type="checkbox" checked> Show original Gaussian splat</label>
        <label style="display:flex;align-items:center;gap:7px;font-size:11px;margin:8px 0 4px"><input id="meshSelectedOnly" type="checkbox"> Extract selected splats only</label>
        <div class="hint" id="meshSelectionStatus" style="margin:4px 0">0 live points selected</div>
        <div id="meshDiagnostics" class="hint" style="margin:8px 0;padding:8px;border:1px solid rgba(255,255,255,.12);border-radius:7px">No mesh diagnostics yet. Extract a mesh to inspect its topology.</div>
        <div id="meshComponentsPanel" style="display:none;margin:8px 0;padding:8px;border:1px solid rgba(255,255,255,.12);border-radius:7px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:7px">
            <strong style="font-size:11px">Independent scene components</strong>
            <span id="meshComponentsCount" class="hint">0</span>
          </div>
          <div style="display:flex;gap:5px;margin-bottom:7px">
            <button type="button" id="meshComponentsShowAll" class="mini-btn">Show all</button>
            <button type="button" id="meshComponentsHideAll" class="mini-btn">Hide all</button>
            <button type="button" id="meshComponentDelete" class="mini-btn" disabled>Delete selected</button>
            <button type="button" id="meshComponentUnlinkSelection" class="mini-btn" disabled>Unlink selected splats</button>
          </div>
          <p class="hint">All mesh and component changes are undone in chronological order with the main Studio Undo/Redo controls.</p>
          <div id="meshComponentsList" style="display:grid;gap:5px"></div>
          <div style="margin-top:9px;padding-top:8px;border-top:1px solid rgba(255,255,255,.1)">
            <strong style="font-size:11px">Transform selected component</strong>
            <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px;margin-top:6px">
              <label class="hint">Move X<input id="meshComponentMoveX" type="number" step="0.01" value="0" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff"></label>
              <label class="hint">Move Y<input id="meshComponentMoveY" type="number" step="0.01" value="0" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff"></label>
              <label class="hint">Move Z<input id="meshComponentMoveZ" type="number" step="0.01" value="0" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff"></label>
              <label class="hint">Rotate Y°<input id="meshComponentRotateY" type="number" step="1" value="0" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff"></label>
              <label class="hint">Uniform scale<input id="meshComponentScale" type="number" min="0.01" step="0.01" value="1" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff"></label>
            </div>
            <div style="display:flex;gap:5px;margin-top:7px">
              <button type="button" id="meshComponentApplyTransform" class="mini-btn" disabled>Apply transform</button>
            </div>
            <div style="display:flex;align-items:end;gap:6px;margin-top:8px">
              <label class="hint" style="width:76px">Axis
                <select id="meshComponentSplitAxis" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff">
                  <option value="y" selected>Y</option>
                  <option value="x">X</option>
                  <option value="z">Z</option>
                  <option value="support">Detected support plane</option>
                </select>
              </label>
              <label class="hint" style="flex:1">Split plane offset (scene units)
                <input id="meshComponentSplitY" type="number" step="0.001" value="0" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff">
              </label>
              <button type="button" id="meshComponentSplitPlane" class="mini-btn" disabled>Split selected</button>
            </div>
            <div class="hint">Splitting clips existing triangles along X/Y/Z or the detected oriented support plane. New cut boundaries remain open; no cap is invented.</div>
            <div style="display:flex;gap:5px;margin-top:9px">
              <button type="button" id="meshLevelSupportPlane" class="mini-btn" disabled>Level to support plane</button>
            </div>
            <div style="display:flex;gap:5px;margin-top:7px;flex-wrap:wrap">
              <label class="hint" style="flex:1;min-width:105px">Trim tolerance (scene units)
                <input id="meshSupportTrimTolerance" type="number" min="0" step="0.001" value="0.002" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff">
              </label>
              <label class="hint" style="flex:1;min-width:105px">Gaussian extent (σ)
                <input id="meshSupportTrimSigma" type="number" min="0" max="6" step="0.25" value="2" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff">
              </label>
              <button type="button" id="meshPreviewSupportTrim" class="mini-btn" disabled>Preview trim</button>
              <button type="button" id="meshApplySupportTrim" class="mini-btn" disabled>Trim below plane</button>
            </div>
            <div style="display:flex;gap:5px;margin-top:7px;flex-wrap:wrap">
              <label class="hint" style="flex:1;min-width:105px">Cap tolerance (scene units)
                <input id="meshSupportCapTolerance" type="number" min="0" step="0.0001" value="0.001" style="width:100%;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff">
              </label>
              <button type="button" id="meshCapSupportBase" class="mini-btn" disabled>Cap flat base</button>
            </div>
            <div class="hint">Capping only closes boundary loops that lie on the detected support plane. Concave outlines are triangulated in-plane; unrelated holes are left open.</div>
            <div class="hint">Trim is scoped to the selected component's linked Gaussian splats and mesh. Preview selects affected splats first. Other components, including a separately reconstructed platform, are left untouched. The cut stays open until you explicitly cap it.</div>
            <div class="hint">Level applies the detected plane to the complete Gaussian + mesh scene and preserves the source geometry relationship. It does not trim or delete points; that remains a separate reviewed operation.</div>
          </div>
          <div class="hint" style="margin-top:6px">Each connected surface has independent visibility, selection, isolation, transform and deletion. Gaussian splats can be linked manually; support-plane trimming affects only the selected component’s linked splats.</div>
        </div>
        <div class="hint">Depth-aware lasso/box selection adds only the visible surface layer. Rotate and select again from other sides to build the complete object selection. Hold Shift to add and Alt to subtract; check the live point count before enabling selected-only extraction. The source splat is never deleted or changed.</div>
        <label style="display:block;font-size:11px;margin-top:8px">Hybrid mesh opacity <span id="meshPreviewOpacityVal" style="float:right;color:var(--neon)">38%</span>
          <input id="meshPreviewOpacity" type="range" min="0.05" max="1" step="0.01" value="0.38" style="width:100%">
        </label>
        <div class="hint">Keep both layers enabled to compare the reconstructed surface against the untouched splat. Lower opacity reveals the original Gaussian detail through the solid surface.</div>
        <label style="display:block;font-size:11px">Preview light <input id="meshPreviewLight" type="range" min="0" max="2" step="0.05" value="0.25" style="width:100%"></label>
        <label style="display:block;font-size:11px">Surface roughness <input id="meshPreviewRoughness" type="range" min="0.05" max="1" step="0.05" value="0.72" style="width:100%"></label>
        <label style="display:block;font-size:11px">Metalness <input id="meshPreviewMetalness" type="range" min="0" max="1" step="0.05" value="0.05" style="width:100%"></label>
        <label style="display:block;font-size:11px;margin:8px 0">Cap boundary loops up to <input id="meshHoleSize" type="number" min="3" max="128" step="1" value="48" style="width:64px;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff"> edges</label>
        <label style="display:block;font-size:11px;margin:8px 0">Remove noise islands smaller than <input id="meshFloaterSize" type="number" min="0" max="10000" step="1" value="0" style="width:72px;padding:4px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff"> faces</label>
        <div class="hint">Set to 0 to preserve every disconnected component during full-scene extraction. Remove tiny islands later only after inspecting the scene; small components may be real objects or details.</div>
        <div class="hint" style="margin:8px 0">The oriented-surfel TSDF path runs on CPU against the existing Gaussian scene. It preserves scene coordinates, returns separate mesh components, and leaves the original Gaussian layer untouched. No GPU training is involved.</div>
        <button type="button" class="ac-btn cyan full" id="meshOrientedReconstructBtn">Reconstruct full scene · oriented surfels</button>
        <div class="btn-grid col2" style="margin-top:8px">
          <button type="button" class="ac-btn lime full" id="meshExtractBtn">Extract mesh</button>
          <button type="button" class="ac-btn full" id="meshFillHolesBtn" disabled>Fill small mesh holes</button>
          <button type="button" class="ac-btn full" id="meshRemoveFloatersBtn" disabled>Remove small islands</button>
        </div>
        <button type="button" class="ac-btn rose full" id="meshRemoveAllBtn" style="margin-top:6px" title="Delete the extracted mesh and go back to just the splat">✕ Remove mesh</button>
      </div>
    </div>

    <div class="section">
      <div class="sec-head"><span class="sec-label">Clean up the mesh</span><span class="sec-badge">NEW</span></div>
      <div class="sec-body">
        <div class="hint">For lumpy surfaces, frayed edges, stretched spikes and speckled colours. Each step can be undone with Undo in the top bar.</div>
        <button type="button" class="ac-btn lime full" id="meshAutoClean" style="margin-top:6px">✨ Auto clean (spikes, edge, smooth, colours)</button>
        <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">Smoothing</span><span class="ctrl-val" id="meshSmoothVal">40%</span></div>
        <input type="range" id="meshCleanSmooth" min="0.05" max="1" step="0.05" value="0.4" style="width:100%">
        <div class="btn-grid col2" style="margin-top:6px">
          <button type="button" class="ac-btn full" id="meshEvenBtn" title="Flat parts become truly flat, curves stay smooth, real edges and corners stay sharp">Even surface (keeps edges)</button>
          <button type="button" class="ac-btn full" id="meshSmoothBtn">Smooth surface</button>
          <button type="button" class="ac-btn full" id="meshSpikesBtn">Remove spikes</button>
          <button type="button" class="ac-btn full" id="meshTrimBtn">Trim frayed edge</button>
          <button type="button" class="ac-btn full" id="meshColoursBtn">Even out colours</button>
        </div>
        <div class="ctrl-row" style="margin-top:8px"><span class="ctrl-label">Keep faces</span><span class="ctrl-val" id="meshSimplifyVal">50%</span></div>
        <input type="range" id="meshSimplify" min="0.1" max="0.9" step="0.05" value="0.5" style="width:100%">
        <button type="button" class="ac-btn full" id="meshSimplifyBtn" style="margin-top:6px">Simplify (lighter file)</button>
      </div>
    </div>

    <div class="section">
      <div class="sec-head"><span class="sec-label">Print prep</span></div>
      <div class="sec-body">
        <div class="ctrl-row">
          <span class="ctrl-label">Preset</span>
        </div>
        <select id="printPreset" style="width:100%;padding:8px;border-radius:8px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);color:#fff;margin-bottom:8px">
          <option value="product">Product / vehicle detail</option>
          <option value="figurine">Figurine / miniature</option>
          <option value="bust">Bust / portrait</option>
          <option value="large">Large display (lower res)</option>
        </select>
        <div class="ctrl-row">
          <span class="ctrl-label">Target height (mm)</span>
          <span class="ctrl-val" id="printHVal">120</span>
        </div>
        <input type="range" id="printH" min="30" max="400" value="120">
        <div class="hint">STL is enabled only for one connected, watertight shell. The CPU worker reports mesh repairs and limitations; no GPU training is used.</div>
        <div class="btn-grid col2">
          <button type="button" class="ac-btn cyan full" id="printStlBtn" disabled>Download STL</button>
          <button type="button" class="ac-btn full" id="printQueueBtn">Queue CPU print mesh</button>
        </div>
        <button type="button" class="ac-btn lime full" id="saveMeshBtn" disabled style="margin-top:7px">Save colored PLY to Library</button>
        <div class="hint" id="meshPrintStatus" style="margin-top:8px">Load a splat or PLY to begin.</div>
      </div>
    </div>
  `;

  // Central status reporter used by extraction, repair, support-plane and print actions.
  // Keep it in the mount scope so every event handler and async operation can report progress.
  const meshStatus = (message) => {
    const text = String(message ?? '');
    const el = container.querySelector('#meshPrintStatus');
    if (el) el.textContent = text;
    onStatus?.(text);
  };

  // Keep the component records authoritative and rebuild the legacy combined
  // mesh whenever a component changes. This is required by NIF persistence,
  // export, preview and the unified history replay paths.
  const makeMeshBlob = () => {
    if (!lastMeshData) return null;
    if (lastMeshFormat === 'obj') return FumocMeshExtractor.exportOBJ(lastMeshData, 'fumoca-mesh');
    if (lastMeshFormat === 'stl') return FumocMeshExtractor.exportSTL(lastMeshData, 'fumoca-mesh');
    return FumocMeshExtractor.exportPLY(lastMeshData, 'fumoca-mesh');
  };

  const renderMeshDiagnostics = (stats = {}) => {
    const el = container.querySelector('#meshDiagnostics');
    if (!el) return;
    const vertices = Number(stats.vertices ?? lastMeshData?.vertices?.length / 3 ?? 0);
    const triangles = Number(stats.triangles ?? lastMeshData?.triangles?.length / 3 ?? 0);
    const components = Number(stats.components ?? window.S?.nifMeshComponents?.length ?? 0);
    const openEdges = Number(stats.openEdges ?? 0);
    const nonManifoldEdges = Number(stats.nonManifoldEdges ?? 0);
    const watertight = stats.watertight === true;
    el.textContent = [
      `Vertices: ${vertices.toLocaleString()}`,
      `Triangles: ${triangles.toLocaleString()}`,
      `Components: ${components.toLocaleString()}`,
      watertight ? 'Topology: watertight' : `Topology: open surface (${openEdges.toLocaleString()} open edges)`,
      `Non-manifold edges: ${nonManifoldEdges.toLocaleString()}`,
    ].join(' · ');
  };

  const updateMeshPreview = () => {
    const visible = !!container.querySelector('#meshPreviewToggle')?.checked;
    const opacity = Number(container.querySelector('#meshPreviewOpacity')?.value ?? 0.38);
    const components = window.S?.nifMeshComponents || [];
    if (components.length) {
      window.previewSolidMesh?.(lastMeshData, { visible: false });
      window.previewSolidMeshComponents?.(components, {
        visible: true,
        opacity,
        light: Number(container.querySelector('#meshPreviewLight')?.value ?? 0.25),
        roughness: Number(container.querySelector('#meshPreviewRoughness')?.value ?? 0.72),
        metalness: Number(container.querySelector('#meshPreviewMetalness')?.value ?? 0.05),
      });
    } else if (lastMeshData) {
      window.previewSolidMesh?.(lastMeshData, {
        visible, opacity,
        light: Number(container.querySelector('#meshPreviewLight')?.value ?? 0.25),
        roughness: Number(container.querySelector('#meshPreviewRoughness')?.value ?? 0.72),
        metalness: Number(container.querySelector('#meshPreviewMetalness')?.value ?? 0.05),
      });
    }
    return !!lastMeshData;
  };

  const refreshCombinedMeshFromComponents = () => {
    const state = window.S;
    if (!state) return null;
    const components = Array.isArray(state.nifMeshComponents) ? state.nifMeshComponents : [];
    const combined = components.length ? combineMeshComponents(components) : null;
    state.nifMesh = combined;
    lastMeshData = combined;
    lastMeshStats = combined ? {
      ...FumocMeshExtractor.validateWatertight(combined),
      vertices: combined.vertices.length / 3,
      triangles: combined.triangles.length / 3,
      components: components.length,
    } : null;
    if (combined) {
      lastMesh = makeMeshBlob();
      renderMeshDiagnostics(lastMeshStats);
    } else {
      lastMesh = null;
      const diagnostics = container.querySelector('#meshDiagnostics');
      if (diagnostics) diagnostics.textContent = 'No mesh diagnostics yet. Extract a mesh to inspect its topology.';
    }
    const previewToggle = container.querySelector('#meshPreviewToggle');
    if (previewToggle) {
      previewToggle.disabled = !combined;
      if (!combined) previewToggle.checked = false;
    }
    const saveButton = container.querySelector('#saveMeshBtn');
    if (saveButton) saveButton.disabled = !combined?.colours;
    const printButton = container.querySelector('#printStlBtn');
    if (printButton) printButton.disabled = !combined || !lastMeshStats?.printable;
    return combined;
  };

  container.querySelector('#meshPreviewToggle')?.addEventListener('change', updateMeshPreview);
  container.querySelector('#meshPreviewOpacity')?.addEventListener('input', updateMeshPreview);
  ['#meshPreviewLight', '#meshPreviewRoughness', '#meshPreviewMetalness'].forEach(selector =>
    container.querySelector(selector)?.addEventListener('input', updateMeshPreview));
  container.querySelector('#meshSplatLayerToggle')?.addEventListener('change', event => {
    if (window.S?.points) window.S.points.visible = event.target.checked;
  });

  container.querySelector('#meshRes')?.addEventListener('input', (e) => {
    const el = container.querySelector('#meshResVal');
    if (el) el.textContent = `${e.target.value}³`;
  });
  const initialResolutionLabel = container.querySelector('#meshResVal');
  if (initialResolutionLabel) initialResolutionLabel.textContent = `${container.querySelector('#meshRes')?.value || 48}${String.fromCharCode(179)}`;
  const selectionStatus = container.querySelector('#meshSelectionStatus');
  const updateSelectionStatus = (event) => {
    const count = Number(event?.detail?.count ?? window.S?.selected?.reduce?.((sum, value, index) => sum + (value && window.S?.alive?.[index] ? 1 : 0), 0) ?? 0);
    if (selectionStatus) selectionStatus.textContent = `${count.toLocaleString()} live points selected`;
  };
  window.addEventListener('fumoca:selectionChanged', updateSelectionStatus);
  updateSelectionStatus();
  container.querySelector('#meshDensitySmoothing')?.addEventListener('input', (e) => {
    const label = container.querySelector('#meshDensitySmoothingVal');
    if (label) label.textContent = String(Number(e.target.value));
  });
  container.querySelector('#meshContinuity')?.addEventListener('input', (e) => {
    const label = container.querySelector('#meshContinuityVal');
    if (label) label.textContent = `${Number(e.target.value).toFixed(2)}x`;
  });
  const presetHeights = { product: 120, figurine: 120, bust: 150, large: 200 };
  const height = container.querySelector('#printH');
  const heightLabel = container.querySelector('#printHVal');
  container.querySelector('#printPreset')?.addEventListener('change', (e) => {
    height.value = presetHeights[e.target.value] || 120;
    if (heightLabel) heightLabel.textContent = height.value;
  });
  height?.addEventListener('input', (e) => {
    const el = container.querySelector('#printHVal');
    if (el) el.textContent = e.target.value;
  });

  let lastMesh = null;
  let lastMeshFormat = 'ply';
  let lastMeshData = null;
  let lastMeshStats = null;
  let lastMeshSourceSignature = null;
  const checkSourceFreshness = () => {
    if (!window.S?.nifMesh && !window.S?.nifMeshComponents?.length) return { ok: true, message: '' };
    // A mesh-only NIF has no Gaussian source to compare against.
    if (!window.S?.positions?.length || !window.S?.alive?.length) return { ok: true, message: '' };
    return compareGaussianSourceSignature(window.S, lastMeshSourceSignature);
  };
  const getSupportPlaneCandidate = () =>
    window.S?.nifMeta?.mesh_diagnostics?.support_plane_candidate
    || window.S?.nifMeta?.support_plane_candidate
    || null;

  const splitComponentBaseId = (parentId, axis, offset) => {
    const key = `${parentId}|plane-split|${axis}|${Number(offset).toPrecision(12)}`;
    let a = 0x811c9dc5, b = 0x9e3779b9;
    for (let i = 0; i < key.length; i++) {
      const word = key.charCodeAt(i);
      a = Math.imul(a ^ word, 0x01000193) >>> 0;
      b = Math.imul(b ^ ((word + 0x7ed55d16) >>> 0), 0x85ebca6b) >>> 0;
    }
    return `split-${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
  };

  const meshStateSignature = (mesh, components = []) => {
    let hashA = 0x811c9dc5, hashB = 0x9e3779b9;
    const view = new DataView(new ArrayBuffer(4));
    const feed = value => {
      const word = Number(value) >>> 0;
      hashA = Math.imul(hashA ^ word, 0x01000193) >>> 0;
      hashB = Math.imul(hashB ^ ((word + 0x7ed55d16) >>> 0), 0x85ebca6b) >>> 0;
    };
    const feedText = value => { for (const char of String(value ?? '')) feed(char.charCodeAt(0)); };
    const feedArray = (array, floating) => {
      if (!array) { feed(0); return; }
      feed(array.length);
      for (const value of array) {
        if (floating) { view.setFloat32(0, Number(value), true); feed(view.getUint32(0, true)); }
        else feed(value);
      }
    };
    feedText(mesh ? 'mesh' : 'no-mesh');
    feedArray(mesh?.vertices, true);
    feedArray(mesh?.triangles, false);
    feedArray(mesh?.colours, false);
    for (const component of components || []) {
      feedText(component.id);
      feed(component.visible === false ? 0 : 1);
      feed(component.supportSurfaceCandidate ? 1 : 0);
      feed(component.watertight ? 1 : 0);
      feedArray(component.vertices, true);
      feedArray(component.triangles, false);
      feedArray(component.colours, false);
      feedArray(component.gaussianIds, false);
      for (const parentId of component.parentIds || []) feedText(parentId);
    }
    return hashA.toString(16).padStart(8, '0') + hashB.toString(16).padStart(8, '0');
  };

  const updateSupportPlaneControls = () => {
    const state = window.S;
    if (state?.supportPlaneTrimPreview
        && (computeGaussianSourceSignature(state) !== state.supportPlaneTrimPreview.sourceSignature
          || meshStateSignature(state.nifMesh, state.nifMeshComponents) !== state.supportPlaneTrimPreview.meshSignature)) {
      clearSupportTrimPreview(true);
    }
    const candidate = getSupportPlaneCandidate();
    const hasPlane = !!(candidate?.detected && (
      (Array.isArray(candidate.normal) && candidate.normal.length === 3
        && candidate.normal.every(value => Number.isFinite(Number(value)))
        && candidate.offset !== null && candidate.offset !== undefined
        && Number.isFinite(Number(candidate.offset)))
      || (candidate.y !== null && candidate.y !== undefined && Number.isFinite(Number(candidate.y)))
    ));
    const levelButton = container.querySelector('#meshLevelSupportPlane');
    if (levelButton) levelButton.disabled = !hasPlane || !!candidate?.leveled || !window.S?.positions?.length;
    const selected = (window.S?.nifMeshComponents || []).find(item => item.id === window.S?.activeMeshComponentId);
    const hasMembership = !!selected?.gaussianIds?.length && !!window.S?.documentModel?.gaussianIds?.length;
    const previewButton = container.querySelector('#meshPreviewSupportTrim');
    const applyButton = container.querySelector('#meshApplySupportTrim');
    if (previewButton) previewButton.disabled = !hasPlane || !hasMembership;
    if (applyButton) applyButton.disabled = !window.S?.supportPlaneTrimPreview?.rows?.length;
    const capButton = container.querySelector('#meshCapSupportBase');
    if (capButton) capButton.disabled = !hasPlane || !selected?.vertices?.length || !selected?.triangles?.length;
  };

  const makeSupportTrimPlan = (component) => {
    const state = window.S;
    if (!state?.positions || !state?.alive || !state.documentModel?.gaussianIds?.length || !component?.gaussianIds?.length) {
      throw new Error('Select a reconstructed component with linked Gaussian splats before trimming.');
    }
    if (component.supportSurfaceCandidate === true) {
      throw new Error('The selected component is marked as a support surface. Select the object component instead; the platform is protected from trimming.');
    }
    const { normal, offset } = getNormalizedSupportPlane();
    const tolerance = Number(container.querySelector('#meshSupportTrimTolerance')?.value ?? 0.002);
    if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('Trim tolerance must be a non-negative finite value.');
    const sigmaMultiplier = Number(container.querySelector('#meshSupportTrimSigma')?.value ?? 2);
    if (!Number.isFinite(sigmaMultiplier) || sigmaMultiplier < 0 || sigmaMultiplier > 6) {
      throw new Error('Gaussian extent must be between 0 and 6 standard deviations.');
    }
    const plan = findGaussianRowsBelowSupportPlane({
      positions: state.positions,
      gaussianIds: state.documentModel.gaussianIds,
      componentGaussianIds: component.gaussianIds,
      alive: state.alive,
      scalesXYZ: state.scaleXYZ,
      rotationsWXYZ: state.rotation,
      sigmaMultiplier,
      normal, offset, tolerance,
    });
    return { ...plan, componentId: component.id, tolerance, sigmaMultiplier };
  };

  const clearSupportTrimPreview = (restoreSelection = true) => {
    const state = window.S, preview = state?.supportPlaneTrimPreview;
    if (!state || !preview) return;
    if (restoreSelection && preview.previousSelection && state.selected?.length === preview.previousSelection.length) {
      state.selected.set(preview.previousSelection);
    }
    state.supportPlaneTrimPreview = null;
    window.rebuildGeometry?.();
    let selectedCount = 0;
    for (let row = 0; row < (state.selected?.length || 0); row++) {
      if (state.selected[row] && state.alive?.[row]) selectedCount++;
    }
    window.dispatchEvent(new CustomEvent('fumoca:selectionChanged', {
      detail: { count: selectedCount, changed: 0 },
    }));
    updateSupportPlaneControls();
  };

  window.addEventListener('fumoca:selectionChanged', (event) => {
    if (window.S?.supportPlaneTrimPreview && !event.detail?.supportTrimPreview) {
      // Preserve the user's new selection rather than restoring the selection
      // that existed before the temporary trim preview.
      clearSupportTrimPreview(false);
    }
    updateComponentTransformButtons();
  });

  const previewSupportPlaneTrim = () => {
    const state = window.S, component = selectedMeshComponent();
    if (state?.supportPlaneTrimPreview && state.supportPlaneTrimPreview.componentId === component?.id) {
      clearSupportTrimPreview(true);
      meshStatus('Support-plane trim preview cleared. No geometry or Gaussian points were changed.');
      return false;
    }
    try {
      const plan = makeSupportTrimPlan(component);
      if (!plan.rows.length) {
        meshStatus('No live Gaussian splats from this component fall below the support plane at the selected tolerance.');
        return false;
      }
      const previousSelection = state.supportPlaneTrimPreview?.previousSelection?.slice?.()
        || state.selected?.slice?.() || new Uint8Array(state.alive.length);
      if (!state.selected || state.selected.length !== state.alive.length) state.selected = new Uint8Array(state.alive.length);
      state.selected.fill(0);
      for (const row of plan.rows) state.selected[row] = 1;
      state.supportPlaneTrimPreview = {
        ...plan,
        previousSelection,
        sourceSignature: computeGaussianSourceSignature(state),
        meshSignature: meshStateSignature(state.nifMesh, state.nifMeshComponents),
      };
      window.rebuildGeometry?.();
      window.dispatchEvent(new CustomEvent('fumoca:selectionChanged', {
        detail: { count: plan.rows.length, changed: plan.rows.length, componentId: component.id, supportTrimPreview: true },
      }));
      updateSupportPlaneControls();
      meshStatus(`Preview: ${plan.rows.length.toLocaleString()} linked splats below the support plane are selected for trimming. Review the highlighted points before applying.`);
      return true;
    } catch (error) {
      meshStatus(error.message || String(error));
      return false;
    }
  };

  const applySupportPlaneTrim = async () => {
    const state = window.S, component = selectedMeshComponent();
    const preview = state?.supportPlaneTrimPreview;
    if (!state || !component || !preview || preview.componentId !== component.id) {
      meshStatus('Preview the trim on the currently selected component before applying it.');
      return false;
    }
    let plan;
    try { plan = makeSupportTrimPlan(component); }
    catch (error) { meshStatus(error.message || String(error)); return false; }
    const sameRows = plan.rows.length === preview.rows.length
      && plan.rows.every((row, index) => row === preview.rows[index]);
    const samePlane = plan.offset === preview.offset && plan.tolerance === preview.tolerance
      && plan.sigmaMultiplier === preview.sigmaMultiplier
      && plan.normal.every((value, index) => value === preview.normal[index]);
    if (computeGaussianSourceSignature(state) !== preview.sourceSignature
        || meshStateSignature(state.nifMesh, state.nifMeshComponents) !== preview.meshSignature
        || !sameRows || !samePlane) {
      clearSupportTrimPreview(true);
      meshStatus('The Gaussian source, component geometry or support plane changed after preview. Review a fresh preview before trimming.');
      return false;
    }
    if (!plan.rows.length) {
      clearSupportTrimPreview();
      meshStatus('The trim preview is no longer valid; no Gaussian points were removed.');
      return false;
    }

    const removedRows = new Set(plan.rows);
    const gaussianRowById = new Map();
    state.documentModel.gaussianIds.forEach((id, row) => gaussianRowById.set(id, row));
    let nextComponent = {
      ...component,
      gaussianIds: Uint32Array.from(Array.from(component.gaussianIds || []).filter(id => {
        const row = gaussianRowById.get(id);
        return row !== undefined && !removedRows.has(row);
      })),
    };
    let clippedMesh = false;
    try {
      const split = FumocMeshExtractor.splitMeshByPlane(component, {
        normal: plan.normal, offset: plan.offset,
      });
      if (!split?.positive && split?.negative) {
        throw new Error('The entire selected mesh component lies below the support plane. No edits were applied; verify the detected plane and component selection.');
      }
      if (split?.split && split.positive?.vertices?.length && split.negative?.vertices?.length) {
        const diagnostics = FumocMeshExtractor.validateWatertight(split.positive);
        nextComponent = {
          ...nextComponent,
          vertices: split.positive.vertices.slice(),
          triangles: split.positive.triangles.slice(),
          colours: split.positive.colours?.slice?.() || split.positive.colours,
          watertight: diagnostics.watertight,
          diagnostics: {
            ...diagnostics,
            n_boundary_edges: diagnostics.openEdges,
            n_nonmanifold_edges: diagnostics.nonManifoldEdges,
            support_plane_trimmed: true,
          },
          provenance: {
            ...(component.provenance || {}),
            operation: 'support-plane-trim',
            supportPlaneTrimmed: true,
            normal: plan.normal,
            offset: plan.offset,
            tolerance: plan.tolerance,
          },
        };
        clippedMesh = true;
      }
    } catch (error) {
      meshStatus('Mesh clipping failed; no Gaussian points were trimmed. ' + (error.message || String(error)));
      return false;
    }

    const trimRows = Uint32Array.from(plan.rows);
    const cloneTrimValue = value => {
      if (value == null || typeof value !== 'object') return value;
      if (value instanceof DataView) {
        const bytes = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
        return new DataView(bytes);
      }
      if (ArrayBuffer.isView(value)) return new value.constructor(value);
      if (value instanceof ArrayBuffer) return value.slice(0);
      if (Array.isArray(value)) return value.map(cloneTrimValue);
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError('Trim history patches may contain only plain component data.');
      }
      const copy = Object.create(prototype);
      for (const [key, item] of Object.entries(value)) copy[key] = cloneTrimValue(item);
      return copy;
    };
    const cloneTrimComponent = source => cloneTrimValue(source);
    const cloneTrimMeta = value => cloneTrimValue(value || {});
    const beforePatch = {
      componentId: component.id,
      component: cloneTrimComponent(component),
      rows: trimRows.slice(),
      aliveValues: Uint8Array.from(trimRows, row => state.alive[row]),
      selectedValues: Uint8Array.from(trimRows, row => preview.previousSelection?.[row] || 0),
      meta: cloneTrimMeta(state.nifMeta),
    };

    for (const row of plan.rows) {
      state.alive[row] = 0;
      if (state.selected) state.selected[row] = 0;
    }
    state.nifMeshComponents = (state.nifMeshComponents || []).map(item =>
      item.id === component.id ? nextComponent : item);
    state.nifMesh = null;
    lastMeshData = null; lastMesh = null; lastMeshStats = null;
    state.nifMeta = {
      ...(state.nifMeta || {}),
      mesh_components_edited: true,
      support_plane_trim: {
        component_id: component.id,
        normal: plan.normal,
        offset: plan.offset,
        tolerance: plan.tolerance,
        removed_gaussians: plan.rows.length,
        mesh_clipped: clippedMesh,
        applied_at: new Date().toISOString(),
      },
    };
    state.nifMeta.dual_surface_source_signature = computeGaussianSourceSignature(state);
    lastMeshSourceSignature = state.nifMeta.dual_surface_source_signature;
    refreshCombinedMeshFromComponents();
    syncComponentDiagnosticsToMeta();

    // Restore the user's pre-preview selection, then clear only rows actually
    // removed by this trim. The patch stores those row bits, not the full scene.
    if (preview.previousSelection && state.selected?.length === preview.previousSelection.length) {
      state.selected.set(preview.previousSelection);
    }
    for (const row of plan.rows) if (state.selected) state.selected[row] = 0;
    state.supportPlaneTrimPreview = null;

    const captureTrimPatch = () => {
      const live = window.S;
      const current = (live?.nifMeshComponents || []).find(item => item.id === component.id);
      if (!live || !current) throw new Error('The trimmed component no longer exists.');
      return {
        componentId: component.id,
        component: cloneTrimComponent(current),
        rows: trimRows.slice(),
        aliveValues: Uint8Array.from(trimRows, row => live.alive[row]),
        selectedValues: Uint8Array.from(trimRows, row => live.selected?.[row] || 0),
        meta: cloneTrimMeta(live.nifMeta),
      };
    };
    const applyTrimPatch = patch => {
      const live = window.S;
      if (!live?.alive || !live?.selected) throw new Error('Studio Gaussian row state is unavailable.');
      if (patch.rows.length !== patch.aliveValues.length || patch.rows.length !== patch.selectedValues.length) {
        throw new Error('The support-plane trim history patch is incomplete.');
      }
      for (let index = 0; index < patch.rows.length; index++) {
        const row = patch.rows[index];
        if (row >= live.alive.length || row >= live.selected.length) {
          throw new Error('The Gaussian row layout changed; refusing to apply a stale trim patch.');
        }
        live.alive[row] = patch.aliveValues[index];
        live.selected[row] = patch.selectedValues[index];
      }
      const found = (live.nifMeshComponents || []).some(item => item.id === patch.componentId);
      if (!found) throw new Error('Mesh component no longer exists: ' + patch.componentId);
      live.nifMeshComponents = live.nifMeshComponents.map(item =>
        item.id === patch.componentId ? cloneTrimComponent(patch.component) : item);
      live.nifMesh = null;
      live.nifMeta = cloneTrimMeta(patch.meta);
      lastMeshData = null; lastMesh = null; lastMeshStats = null;
      syncComponentDiagnosticsToMeta();
      refreshCombinedMeshFromComponents();
      live.nifMeta = {
        ...(live.nifMeta || {}),
        dual_surface_source_signature: computeGaussianSourceSignature(live),
      };
      lastMeshSourceSignature = live.nifMeta.dual_surface_source_signature;
      window.previewSolidMeshComponents?.(live.nifMeshComponents || [], { visible: true, opacity: 0.95 });
      window.highlightSolidMeshComponent?.(patch.componentId);
      renderMeshComponents(live.nifMeshComponents || []);
      window.rebuildGeometry?.();
      updateComponentTransformButtons();
      updateSupportPlaneControls();
      try {
        const refresh = window.refreshGaussianSourceBytes?.();
        refresh?.catch?.(error => console.warn('[Studio mesh] Could not refresh Gaussian source bytes after trim history restore:', error));
      } catch (error) {
        console.warn('[Studio mesh] Could not refresh Gaussian source bytes after trim history restore:', error);
      }
    };
    const afterPatch = captureTrimPatch();
    try {
      const committed = window.commitStudioPatch?.('Support-plane trim', {
        before: beforePatch,
        after: afterPatch,
        capturePatch: captureTrimPatch,
        applyPatch: applyTrimPatch,
      });
      if (committed === false || typeof window.commitStudioPatch !== 'function') {
        throw new Error('The support-plane trim could not be retained in unified Undo history.');
      }
    } catch (error) {
      try { applyTrimPatch(beforePatch); }
      catch (rollbackError) { error.rollbackError = rollbackError; }
      meshStatus('Trim was rolled back because unified history could not retain it: ' + (error.message || String(error)));
      return false;
    }
    lastMeshSourceSignature = computeGaussianSourceSignature(state);
    try {
      await window.refreshGaussianSourceBytes?.();
      window.rebuildGeometry?.();
      window.previewSolidMeshComponents?.(state.nifMeshComponents || [], { visible: true, opacity: 0.95 });
      renderMeshComponents(state.nifMeshComponents || []);
      let restoredSelectionCount = 0;
      for (let row = 0; row < (state.selected?.length || 0); row++) {
        if (state.selected[row] && state.alive?.[row]) restoredSelectionCount++;
      }
      window.dispatchEvent(new CustomEvent('fumoca:selectionChanged', {
        detail: { count: restoredSelectionCount, changed: plan.rows.length },
      }));
    } catch (error) {
      console.warn('[Studio mesh] Trim committed; viewport refresh failed:', error);
    }
    updateSupportPlaneControls();
    updateComponentTransformButtons();
    meshStatus(`Trimmed ${plan.rows.length.toLocaleString()} linked Gaussian splats below the support plane${clippedMesh ? ' and clipped the selected mesh component' : ''}. Other components were preserved. Undo is available while this source and mesh remain unchanged.`);
    return true;
  };

  const getNormalizedSupportPlane = () => {
    const candidate = getSupportPlaneCandidate();
    if (!candidate?.detected) throw new Error('No detected support plane is available.');
    const hasOrientedPlane = Array.isArray(candidate.normal) && candidate.normal.length === 3
      && candidate.normal.every(value => Number.isFinite(Number(value)))
      && candidate.offset !== null && candidate.offset !== undefined
      && Number.isFinite(Number(candidate.offset));
    const normal = hasOrientedPlane ? candidate.normal.map(Number) : [0, 1, 0];
    const offset = hasOrientedPlane ? Number(candidate.offset) : Number(candidate.y);
    if (!Number.isFinite(offset)) throw new Error('The detected support-plane offset is invalid.');
    const normalized = buildSupportPlaneTransform(normal, offset);
    return { normal: normalized.normal, offset: normalized.offset, candidate };
  };

  const capSupportPlaneBase = () => {
    const state = window.S, component = selectedMeshComponent();
    if (!state || !component) { meshStatus('Select a mesh component before capping its support base.'); return false; }
    let plane, tolerance;
    try {
      plane = getNormalizedSupportPlane();
      tolerance = Number(container.querySelector('#meshSupportCapTolerance')?.value ?? 0.001);
      if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('Cap tolerance must be a non-negative finite value.');
    } catch (error) {
      meshStatus(error.message || String(error));
      return false;
    }
    let result;
    try {
      result = capPlanarBoundaryLoops(component, {
        normal: plane.normal, offset: plane.offset, tolerance,
      });
    } catch (error) {
      meshStatus(error.message || String(error));
      return false;
    }
    if (result.unchanged) {
      meshStatus(`No safe support-plane cap was made. Planar loops found: ${result.skippedMultipleLoops || 0}; skipped open: ${result.skippedOpen}; non-planar: ${result.skippedNonPlanar}; invalid outline: ${result.skippedTriangulation}; too large: ${result.skippedTooLarge || 0}. Multiple loops are refused to protect holes; oversized loops are refused to keep Studio responsive.`);
      return false;
    }
    const diagnostics = FumocMeshExtractor.validateWatertight(result.mesh);
    const cloneCapComponent = source => ({
      ...source,
      vertices: source.vertices?.slice?.() || source.vertices,
      triangles: source.triangles?.slice?.() || source.triangles,
      colours: source.colours?.slice?.() || source.colours,
      gaussianIds: source.gaussianIds ? Uint32Array.from(source.gaussianIds) : source.gaussianIds,
      diagnostics: { ...(source.diagnostics || {}) },
      provenance: { ...(source.provenance || {}) },
    });
    const beforePatch = {
      componentId: component.id,
      component: cloneCapComponent(component),
      meta: state.nifMeta ? { ...state.nifMeta } : {},
    };
    const afterMeta = {
      ...(state.nifMeta || {}),
      mesh_components_edited: true,
      support_plane_cap: {
        component_id: component.id,
        normal: plane.normal,
        offset: plane.offset,
        tolerance,
        capped_loops: result.cappedLoops,
        capped_triangles: result.cappedTriangles,
        watertight: diagnostics.watertight,
        applied_at: new Date().toISOString(),
      },
    };
    const afterPatch = { componentId: component.id, component: cloneCapComponent(cappedComponent), meta: afterMeta };
    const applyCapPatch = patch => {
      const live = window.S;
      if (!live) throw new Error('Studio state is unavailable');
      live.nifMeshComponents = (live.nifMeshComponents || []).map(item =>
        item.id === patch.componentId ? cloneCapComponent(patch.component) : item);
      live.nifMesh = null;
      live.nifMeta = { ...(patch.meta || {}) };
      syncComponentDiagnosticsToMeta();
      refreshCombinedMeshFromComponents();
      window.previewSolidMeshComponents?.(live.nifMeshComponents, { visible: true, opacity: 0.95 });
      window.highlightSolidMeshComponent?.(patch.componentId);
      renderMeshComponents(live.nifMeshComponents);
      updateComponentTransformButtons();
      updateSupportPlaneControls();
    };
    state.nifMeshComponents = (state.nifMeshComponents || []).map(item =>
      item.id === component.id ? cappedComponent : item);
    state.nifMesh = null;
    state.nifMeta = afterMeta;
    refreshCombinedMeshFromComponents();
    const committed = window.commitStudioPatch?.('Cap support boundary', {
      before: beforePatch,
      after: afterPatch,
      capturePatch: () => {
        const live = window.S;
        const current = (live?.nifMeshComponents || []).find(item => item.id === component.id);
        return {
          componentId: component.id,
          component: current ? cloneCapComponent(current) : beforePatch.component,
          meta: { ...(live?.nifMeta || {}) },
        };
      },
      applyPatch: applyCapPatch,
    });
    if (committed === false || typeof window.commitStudioPatch !== 'function') {
      applyCapPatch(beforePatch);
      meshStatus('Cap was rolled back because Studio history could not retain the edit.');
      return false;
    }
    window.previewSolidMeshComponents?.(state.nifMeshComponents, { visible: true, opacity: 0.95 });
    window.highlightSolidMeshComponent?.(component.id);
    renderMeshComponents(state.nifMeshComponents);
    updateComponentTransformButtons();
    updateSupportPlaneControls();
    meshStatus(`Capped ${result.cappedLoops} planar support boundary loop(s) with ${result.cappedTriangles} triangles. Overall watertight: ${diagnostics.watertight ? 'yes' : 'not yet — other open boundaries remain'}.`);
    return true;
  };

  const levelToSupportPlane = async () => {
    const state = window.S;
    const candidate = getSupportPlaneCandidate();
    if (!state?.positions?.length || !candidate?.detected) {
      meshStatus('No valid support plane is available. Run oriented-surfel reconstruction first.');
      return false;
    }
    let normalValues = Array.isArray(candidate.normal) ? candidate.normal.map(Number) : [0, 1, 0];
    let offset = candidate.offset === null || candidate.offset === undefined ? NaN : Number(candidate.offset);
    if (!normalValues.every(Number.isFinite) || normalValues.length !== 3) {
      if (candidate.y === null || candidate.y === undefined || !Number.isFinite(Number(candidate.y))) {
        meshStatus('The detected support plane has no usable normal and offset.');
        return false;
      }
      normalValues = [0, 1, 0];
      offset = Number(candidate.y);
    }
    if (!Number.isFinite(offset)) {
      meshStatus('The detected support plane offset is invalid.');
      return false;
    }
    let planeTransform;
    try {
      planeTransform = buildSupportPlaneTransform(normalValues, offset);
    } catch (error) {
      meshStatus(error.message || String(error));
      return false;
    }
    const transformPositions = source => source ? planeTransform.transformPositionArray(source) : source;
    const transformMesh = (mesh) => mesh ? {
      ...mesh,
      vertices: transformPositions(mesh.vertices),
      triangles: mesh.triangles?.slice?.() || mesh.triangles,
      colours: mesh.colours?.slice?.() || mesh.colours,
    } : null;

    try {
      // Stage transformed copies before changing any live state.
      const nextPositions = transformPositions(state.positions);
      const nextRotation = state.rotation
        ? planeTransform.transformGaussianRotationsWxyz(state.rotation)
        : state.rotation;
      const nextComponents = (state.nifMeshComponents || []).map(component => ({
        ...component,
        vertices: transformPositions(component.vertices),
        triangles: component.triangles?.slice?.() || component.triangles,
        colours: component.colours?.slice?.() || component.colours,
      }));
      const nextMesh = state.nifMesh
        ? transformMesh(state.nifMesh)
        : combineMeshComponents(nextComponents, { visibleOnly: false });
      const nextVisibleMesh = combineMeshComponents(nextComponents, { visibleOnly: true });
      const nextVisibleMeshData = nextVisibleMesh.triangles.length ? nextVisibleMesh : null;
      const nextTopology = nextVisibleMeshData ? FumocMeshExtractor.validateWatertight(nextVisibleMeshData) : null;
      const nextMeshStats = nextTopology ? {
        ...nextTopology,
        printable: nextTopology.watertight === true && Number(nextTopology.nonManifoldEdges || 0) === 0,
        vertices: nextVisibleMeshData.vertices.length / 3,
        triangles: nextVisibleMeshData.triangles.length / 3,
        components: nextVisibleMeshData.componentCount,
        componentIds: nextVisibleMeshData.componentIds,
        extractionMode: 'component-edited',
      } : null;
      const priorMeshData = lastMeshData, priorFormat = lastMeshFormat, priorStats = lastMeshStats;
      let nextLastMesh;
      try {
        lastMeshData = nextVisibleMeshData;
        lastMeshFormat = container.querySelector('#meshFormat')?.value || 'ply';
        lastMeshStats = nextMeshStats;
        nextLastMesh = makeMeshBlob();
      } finally {
        lastMeshData = priorMeshData;
        lastMeshFormat = priorFormat;
        lastMeshStats = priorStats;
      }
      window.beginStudioHistory?.('Level support plane');
      // Commit both representations together. The plane is moved to y=0 and
      // its normal becomes +Y; no Gaussian or mesh point is trimmed or deleted.
      state.positions = nextPositions;
      state.rotation = nextRotation;
      state.nifMesh = nextMesh;
      state.nifMeshComponents = nextComponents;
      lastMeshData = nextVisibleMeshData;
      lastMeshStats = nextMeshStats;
      lastMeshFormat = container.querySelector('#meshFormat')?.value || 'ply';
      const leveledCandidate = {
        ...candidate,
        normal: [0, 1, 0],
        offset: 0,
        y: 0,
        leveled: true,
        leveled_at: new Date().toISOString(),
      };
      state.nifMeta = {
        ...(state.nifMeta || {}),
        mesh_diagnostics: {
          ...(state.nifMeta?.mesh_diagnostics || {}),
          support_plane_candidate: leveledCandidate,
        },
      };
      state.nifMeta.dual_surface_source_signature = computeGaussianSourceSignature(state);
      if (state.documentModel) {
        state.documentModel = createDocumentModel({
          ...state.documentModel,
          revision: state.documentModel.revision + 1,
          source: { ...(state.documentModel.source || {}), geometrySignature: state.nifMeta.dual_surface_source_signature },
        });
      }
      lastMeshSourceSignature = state.nifMeta.dual_surface_source_signature;
      lastMesh = nextLastMesh;
      previous.leveledSourceSignature = computeGaussianSourceSignature(state);
      container.querySelector('#saveMeshBtn').disabled = !lastMeshData?.colours;
      container.querySelector('#printStlBtn').disabled = !lastMesh || (lastMeshFormat === 'stl' && !lastMeshStats?.printable);
      previous.leveledMeshSignature = meshStateSignature(state.nifMesh, state.nifMeshComponents);
      window.commitStudioHistory?.();
      try { await window.refreshGaussianSourceBytes?.(); }
      catch (sourceError) { console.warn('[Studio mesh] Levelled geometry but could not refresh Gaussian PLY bytes:', sourceError); }

      try {
        window.rebuildGeometry?.();
        if (lastMeshData) {
          window.previewSolidMesh?.(lastMeshData, { visible: true,
            opacity: Number(container.querySelector('#meshPreviewOpacity')?.value || 0.38) });
          window.previewSolidMeshComponents?.(nextComponents, { visible: true, opacity: 0.95 });
          renderMeshComponents(nextComponents);
          window.dispatchEvent(new CustomEvent('fumoca:solidMeshReady', { detail: { mesh: lastMeshData, stats: lastMeshStats } }));
        }
      } catch (previewError) {
        console.warn('[Studio mesh] Support plane was levelled but preview refresh failed:', previewError);
      }
      updateSupportPlaneControls();
      meshStatus('Support plane levelled to horizontal at y=0. Original Gaussian and mesh geometry are preserved; nothing below the plane has been removed.');
      return true;
    } catch (error) {
      meshStatus(error.message || String(error));
      return false;
    }
  };

  const syncNifMesh = (mesh, { preserveRecoveryState = false } = {}) => {
    if (!preserveRecoveryState && mesh !== lastMeshData) {
        if (window.S) {
      }
    }
    lastMeshData = mesh || null;
    const supportSuggestion = window.S?.nifMeta?.mesh_diagnostics?.support_plane_candidate;
    if (supportSuggestion?.detected && supportSuggestion.y !== null && supportSuggestion.y !== undefined && Number.isFinite(Number(supportSuggestion.y))) {
      const splitY = container.querySelector('#meshComponentSplitY');
      if (splitY) splitY.value = String(Number(supportSuggestion.y).toFixed(5));
    } else if (supportSuggestion?.detected && Array.isArray(supportSuggestion.normal)) {
      meshStatus('Tilted support plane detected. Review the confidence, then use Level to support plane; no points have been trimmed.');
    }
    if (mesh) {
      const currentSignature = computeGaussianSourceSignature(window.S);
      const persistedSignature = window.S?.nifMeta?.dual_surface_source_signature;
      lastMeshSourceSignature = persistedSignature || currentSignature;
      // Older NIF files predate the signature contract. Adopt their co-stored
      // Gaussian/mesh pair as the baseline and persist the baseline on next save.
      if (!persistedSignature && currentSignature && window.S) {
        window.S.nifMeta = { ...(window.S.nifMeta || {}), dual_surface_source_signature: currentSignature };
      }
    } else {
      lastMeshSourceSignature = null;
    }
    updateSupportPlaneControls();
    const previewToggle = container.querySelector('#meshPreviewToggle');
    if (previewToggle) {
      previewToggle.disabled = !lastMeshData;
      previewToggle.checked = !!lastMeshData;
    }
    if (lastMeshData) {
      if (window.S?.nifMeshComponents?.length) {
        window.previewSolidMesh?.(lastMeshData, { visible: false });
        window.previewSolidMeshComponents?.(window.S.nifMeshComponents, {
          visible: true, opacity: Number(container.querySelector('#meshPreviewOpacity')?.value || 0.95),
        });
        renderMeshComponents(window.S.nifMeshComponents);
      } else {
        window.previewSolidMesh?.(lastMeshData, {
          visible: true,
          opacity: Number(container.querySelector('#meshPreviewOpacity')?.value || 0.38),
        });
      }
      lastMeshStats = {
        ...(window.S?.nifMeta?.mesh_diagnostics || {}),
        ...FumocMeshExtractor.validateWatertight(lastMeshData),
      };
      renderMeshDiagnostics(lastMeshStats);
      lastMesh = makeMeshBlob();
      // Keep the source Gaussian layer visible. The default is a true hybrid
      // view: original splat + reconstructed mesh, independently toggleable.
      const splatToggle = container.querySelector('#meshSplatLayerToggle');
      if (splatToggle) splatToggle.checked = true;
      if (window.S?.points) window.S.points.visible = true;
      container.querySelector('#meshFillHolesBtn').disabled = false;
      container.querySelector('#meshRemoveFloatersBtn').disabled = false;
      container.querySelector('#saveMeshBtn').disabled = !lastMeshData.colours;
      container.querySelector('#printStlBtn').disabled = lastMeshFormat === 'stl' && !lastMeshStats.printable;
      meshStatus('Loaded NIF mesh component. Toggle its preview here; it remains separate from the splats.');
    }
  };
  window.addEventListener('fumoca:nifMeshLoaded', (event) => syncNifMesh(event.detail?.mesh));
  const renderMeshComponents = (components = []) => {
    const panel = container.querySelector('#meshComponentsPanel');
    const list = container.querySelector('#meshComponentsList');
    const count = container.querySelector('#meshComponentsCount');
    const removeButton = container.querySelector('#meshComponentDelete');
    if (!panel || !list) return;
    const items = Array.isArray(components) ? components : [];
    panel.style.display = items.length ? '' : 'none';
    if (count) count.textContent = String(items.length);
    if (removeButton) removeButton.disabled = !items.some(item => item.id === window.S?.activeMeshComponentId);
    list.innerHTML = '';
    for (const component of items) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px;border-radius:6px;background:rgba(255,255,255,.035)';
      const visible = document.createElement('input');
      visible.type = 'checkbox'; visible.checked = component.visible !== false;
      visible.title = 'Show or hide this component';
      visible.addEventListener('change', () => {
        const before = [{ id: component.id, visible: component.visible !== false }];
        const nextVisible = visible.checked;
        component.visible = nextVisible;
        window.setSolidMeshComponentVisibility?.(component.id, nextVisible);
        refreshCombinedMeshFromComponents();
        try {
          const committed = window.commitStudioPatch?.('Change component visibility', {
            before,
            after: [{ id: component.id, visible: nextVisible }],
            capturePatch: () => {
              const current = (window.S?.nifMeshComponents || items).find(item => item.id === component.id);
              return [{ id: component.id, visible: current?.visible !== false }];
            },
            applyPatch: patch => {
              for (const saved of patch) {
                const target = (window.S?.nifMeshComponents || items).find(item => item.id === saved.id);
                if (!target) throw new Error('Mesh component no longer exists: ' + saved.id);
                target.visible = saved.visible;
                window.setSolidMeshComponentVisibility?.(saved.id, saved.visible);
              }
              refreshCombinedMeshFromComponents();
              renderMeshComponents(window.S?.nifMeshComponents || items);
            },
          });
          if (committed === false) throw new Error('The visibility edit could not be retained in Undo history');
        } catch (error) {
          component.visible = before[0].visible;
          visible.checked = before[0].visible;
          window.setSolidMeshComponentVisibility?.(component.id, before[0].visible);
          window.syncStudioDocumentModelFromMesh?.();
          refreshCombinedMeshFromComponents();
          console.error('[Studio mesh] Could not record component visibility:', error);
          meshStatus('Component visibility change was rolled back: ' + (error.message || String(error)));
        }
      });
      const select = document.createElement('button');
      select.type = 'button'; select.className = 'mini-btn';
      select.textContent = component.id === window.S?.activeMeshComponentId ? 'Selected' : 'Select';
      select.style.flex = '1'; select.style.textAlign = 'left';
      select.addEventListener('click', () => {
        if (window.S?.supportPlaneTrimPreview?.componentId !== component.id) clearSupportTrimPreview(true);
        for (const item of items) item.selected = item.id === component.id;
        if (window.S) window.S.activeMeshComponentId = component.id;
        window.highlightSolidMeshComponent?.(component.id);
        renderMeshComponents(items);
        updateComponentTransformButtons();
        updateSupportPlaneControls();
        meshStatus('Selected component ' + component.id + '. Its visibility and geometry are independent of the other scene components.');
      });
      const memberCount = component.gaussianIds?.length || 0;
      const selectSplats = document.createElement('button');
      selectSplats.type = 'button';
      selectSplats.className = 'mini-btn';
      selectSplats.textContent = `Select splats (${memberCount.toLocaleString()})`;
      selectSplats.disabled = memberCount === 0;
      selectSplats.title = 'Select Gaussian splats conservatively linked to this mesh component';
      selectSplats.addEventListener('click', () => {
        const state = window.S;
        if (!state?.selected || !state.documentModel?.gaussianIds?.length) return;
        const rowById = new Map();
        state.documentModel.gaussianIds.forEach((id, index) => rowById.set(id, index));
        state.selected.fill(0);
        let selectedCount = 0;
        for (const gaussianId of component.gaussianIds || []) {
          const rowIndex = rowById.get(gaussianId);
          if (rowIndex === undefined || !state.alive?.[rowIndex] || state.layerHidden?.[rowIndex]) continue;
          state.selected[rowIndex] = 1;
          selectedCount++;
        }
        window.rebuildGeometry?.();
        window.dispatchEvent(new CustomEvent('fumoca:selectionChanged', {
          detail: { count: selectedCount, changed: selectedCount, componentId: component.id },
        }));
        meshStatus(`Selected ${selectedCount.toLocaleString()} Gaussian splats linked to ${component.id}. Ambiguous spatial matches were left unassigned.`);
      });
      const linkSelection = document.createElement('button');
      linkSelection.type = 'button';
      linkSelection.className = 'mini-btn';
      linkSelection.textContent = 'Link selected splats';
      linkSelection.disabled = !(window.S?.selected && window.S?.documentModel?.gaussianIds?.length);
      linkSelection.title = 'Assign currently selected live Gaussian splats to this mesh component';
      linkSelection.addEventListener('click', () => linkSelectedGaussiansToComponent(component));
      const isolate = document.createElement('button');
      isolate.type = 'button'; isolate.className = 'mini-btn'; isolate.textContent = 'Isolate';
      isolate.addEventListener('click', () => {
        for (const item of items) item.visible = item.id === component.id;
        window.previewSolidMeshComponents?.(items, { visible: true, opacity: 1 });
        renderMeshComponents(items);
        refreshCombinedMeshFromComponents();
      });
      const role = document.createElement('span');
      role.className = 'hint';
      const diagnostics = component.diagnostics || component.stats || {};
      const supportConfidence = Number(diagnostics.support_plane_confidence);
      role.textContent = component.supportSurfaceCandidate
        ? 'Support candidate' + (Number.isFinite(supportConfidence) ? ` ${Math.round(supportConfidence * 100)}%` : '') : '';
      role.style.color = component.supportSurfaceCandidate ? 'var(--neon)' : 'var(--muted)';
      const boundaryEdges = Number(diagnostics.n_boundary_edges ?? diagnostics.openEdges ?? 0);
      const nonManifoldEdges = Number(diagnostics.n_nonmanifold_edges ?? diagnostics.nonManifoldEdges ?? 0);
      const topology = document.createElement('span');
      topology.className = 'hint';
      topology.textContent = diagnostics.is_watertight || diagnostics.watertight
        ? 'Watertight' : `Open ${boundaryEdges} · NM ${nonManifoldEdges}`;
      const faces = document.createElement('span');
      faces.className = 'hint'; faces.textContent = Number(component.triangles?.length || component.faces?.length || 0) / 3 + ' tris';
      row.append(visible, select, selectSplats, linkSelection, isolate, role, topology, faces);
      list.append(row);
    }
  };
  const syncComponentDiagnosticsToMeta = () => {
    const state = window.S;
    if (!state) return;
    const components = Array.isArray(state.nifMeshComponents) ? state.nifMeshComponents : [];
    const summaries = components.map(component => {
      const diagnostics = component.diagnostics || {};
      const summary = {
        id: component.id,
        vertices: (component.vertices || component.positions || []).length / 3,
        faces: (component.triangles || component.faces || []).length / 3,
        support_surface_candidate: component.supportSurfaceCandidate === true,
        gaussian_membership_count: component.gaussianIds?.length || 0,
        ...(component.provenance?.gaussianMembership ? { gaussian_membership_method: component.provenance.gaussianMembership } : {}),
      };
      const watertight = component.watertight ?? diagnostics.watertight;
      if (typeof watertight === 'boolean') summary.watertight = watertight;
      const boundary = diagnostics.n_boundary_edges ?? diagnostics.openEdges;
      const nonManifold = diagnostics.n_nonmanifold_edges ?? diagnostics.nonManifoldEdges;
      if (Number.isFinite(Number(boundary))) summary.n_boundary_edges = Number(boundary);
      if (Number.isFinite(Number(nonManifold))) summary.n_nonmanifold_edges = Number(nonManifold);
      if (Number.isFinite(Number(diagnostics.support_plane_confidence))) {
        summary.support_plane_confidence = Number(diagnostics.support_plane_confidence);
      }
      return summary;
    });
    const current = state.nifMeta?.mesh_diagnostics || {};
    state.nifMeta = {
      ...(state.nifMeta || {}),
      mesh_component_count: components.length,
      mesh_diagnostics: {
        ...current,
        n_connected_components: components.length,
        mesh_components: summaries,
      },
    };
  };

  window.addEventListener('fumoca:nifMeshComponentsLoaded', (event) => {
    const components = event.detail?.components || [];
    renderMeshComponents(components);
    if (components.length) {
      if (window.S) {
      }
      window.previewSolidMeshComponents?.(components, { visible: true, opacity: 0.95 });
      window.highlightSolidMeshComponent?.(window.S?.activeMeshComponentId || components[0].id);
    }
    updateComponentTransformButtons();
    if (components.length) refreshCombinedMeshFromComponents();
    updateSupportPlaneControls();
  });
  const applyComponentVisibilityPreferences = () => {
    const components = window.S?.nifMeshComponents || [];
    // Rebuild the preview from per-component preferences. The group is made
    // visible here; each child mesh still honours its own visible flag.
    window.previewSolidMeshComponents?.(components, { visible: true, opacity: 1 });
    renderMeshComponents(components);
    refreshCombinedMeshFromComponents();
    updateComponentTransformButtons();
    updateSupportPlaneControls();
  };
  container.querySelector('#meshComponentsShowAll')?.addEventListener('click', () => {
    window.beginStudioHistory?.('Show all mesh components');
    for (const component of window.S?.nifMeshComponents || []) component.visible = true;
    applyComponentVisibilityPreferences();
    window.commitStudioHistory?.();
  });
  container.querySelector('#meshComponentsHideAll')?.addEventListener('click', () => {
    window.beginStudioHistory?.('Hide all mesh components');
    for (const component of window.S?.nifMeshComponents || []) component.visible = false;
    applyComponentVisibilityPreferences();
    window.commitStudioHistory?.();
  });
  const selectedMeshComponent = () => (window.S?.nifMeshComponents || []).find(component => component.id === window.S?.activeMeshComponentId);
  const captureGaussianMembershipPatch = (state) => ({
    activeId: state.activeMeshComponentId || null,
    components: (state.nifMeshComponents || []).map(component => ({
      id: component.id,
      gaussianIds: Uint32Array.from(component.gaussianIds || []),
      diagnostics: { ...(component.diagnostics || {}) },
      provenance: { ...(component.provenance || {}) },
    })),
  });
  const applyGaussianMembershipPatch = (patch) => {
    const state = window.S;
    if (!state) throw new Error('Studio state is unavailable');
    const byId = new Map((patch.components || []).map(item => [item.id, item]));
    const live = state.nifMeshComponents || [];
    for (const component of live) {
      const saved = byId.get(component.id);
      if (!saved) continue;
      component.gaussianIds = Uint32Array.from(saved.gaussianIds || []);
      component.diagnostics = { ...(saved.diagnostics || {}) };
      component.provenance = { ...(saved.provenance || {}) };
    }
    state.activeMeshComponentId = patch.activeId;
    syncComponentDiagnosticsToMeta();
    renderMeshComponents(live);
    updateComponentTransformButtons();
    updateSupportPlaneControls();
  };
  const commitGaussianMembershipPatch = (label, before, after) => {
    const committed = window.commitStudioPatch?.(label, {
      before,
      after,
      capturePatch: () => captureGaussianMembershipPatch(window.S),
      applyPatch: applyGaussianMembershipPatch,
    });
    if (committed === false || typeof window.commitStudioPatch !== 'function') {
      applyGaussianMembershipPatch(before);
      throw new Error('The membership edit could not be retained in Studio Undo history');
    }
    return true;
  };
  const linkSelectedGaussiansToComponent = (targetComponent) => {
    const state = window.S;
    if (!state?.selected || !state?.alive || !state.documentModel?.gaussianIds?.length || !targetComponent) return false;
    if (targetComponent.supportSurfaceCandidate === true) {
      meshStatus('Support-platform components are protected from Gaussian ownership. Link selected splats to the object component instead.');
      return false;
    }
    if (state.supportPlaneTrimPreview) clearSupportTrimPreview(true);
    const selectedIds = [];
    for (let row = 0; row < state.selected.length; row++) {
      if (state.selected[row] && state.alive[row]) selectedIds.push(state.documentModel.gaussianIds[row]);
    }
    if (!selectedIds.length) {
      meshStatus('Select live Gaussian splats first, then link that selection to the active mesh component.');
      return false;
    }
    const before = captureGaussianMembershipPatch(state);
    const selectedSet = new Set(selectedIds);
    state.nifMeshComponents = (state.nifMeshComponents || []).map(component => {
      const existing = Array.from(component.gaussianIds || []);
      const retained = component.id === targetComponent.id
        ? existing : existing.filter(id => !selectedSet.has(id));
      const combined = component.id === targetComponent.id
        ? new Set([...retained, ...selectedIds]) : retained;
      const ids = component.id === targetComponent.id ? Uint32Array.from(combined) : Uint32Array.from(retained);
      const method = component.id === targetComponent.id ? 'user-selected' : 'user-selected-adjusted';
      return {
        ...component,
        gaussianIds: ids,
        diagnostics: { ...(component.diagnostics || {}), gaussian_membership_count: ids.length, gaussian_membership_method: method },
        provenance: { ...(component.provenance || {}), gaussianMembership: method },
      };
    });
    state.activeMeshComponentId = targetComponent.id;
    const after = captureGaussianMembershipPatch(state);
    try {
      commitGaussianMembershipPatch('Link selected Gaussian splats', before, after);
    } catch (error) {
      meshStatus('Link was rolled back: ' + (error.message || String(error)));
      return false;
    }
    meshStatus(`Linked ${selectedIds.length.toLocaleString()} selected Gaussian splats exclusively to ${targetComponent.id}. Other component memberships were updated to avoid overlap.`);
    return true;
  };

  const unlinkSelectedGaussiansFromComponents = () => {
    const state = window.S;
    if (!state?.selected || !state?.alive || !state.documentModel?.gaussianIds?.length) return false;
    if (state.supportPlaneTrimPreview) clearSupportTrimPreview(true);
    const selectedIds = new Set();
    for (let row = 0; row < state.selected.length; row++) {
      if (state.selected[row] && state.alive[row]) selectedIds.add(state.documentModel.gaussianIds[row]);
    }
    if (!selectedIds.size) {
      meshStatus('Select live Gaussian splats first, then unlink them from mesh components.');
      return false;
    }
    const before = captureGaussianMembershipPatch(state);
    let removedCount = 0;
    state.nifMeshComponents = (state.nifMeshComponents || []).map(component => {
      const existing = Array.from(component.gaussianIds || []);
      const retained = existing.filter(id => !selectedIds.has(id));
      const removed = existing.length - retained.length;
      if (!removed) return component;
      removedCount += removed;
      return {
        ...component,
        gaussianIds: Uint32Array.from(retained),
        diagnostics: { ...(component.diagnostics || {}), gaussian_membership_count: retained.length, gaussian_membership_method: 'user-unlinked' },
        provenance: { ...(component.provenance || {}), gaussianMembership: 'user-unlinked' },
      };
    });
    if (!removedCount) {
      meshStatus('None of the selected splats were linked to a mesh component.');
      return false;
    }
    const after = captureGaussianMembershipPatch(state);
    try {
      commitGaussianMembershipPatch('Unlink selected Gaussian splats', before, after);
    } catch (error) {
      meshStatus('Unlink was rolled back: ' + (error.message || String(error)));
      return false;
    }
    meshStatus(`Unlinked ${removedCount.toLocaleString()} Gaussian splat membership assignment(s). The splats remain in the original Gaussian layer; mesh geometry was not deleted.`);
    return true;
  };

  const updateComponentTransformButtons = () => {
    const state = window.S;
    const component = selectedMeshComponent();
    const apply = container.querySelector('#meshComponentApplyTransform');
    if (apply) apply.disabled = !component;
    const remove = container.querySelector('#meshComponentDelete');
    if (remove) remove.disabled = !component;
    const unlinkSelection = container.querySelector('#meshComponentUnlinkSelection');
    let hasSelectedLive = false;
    for (let row = 0; row < (state?.selected?.length || 0); row++) {
      if (state.selected[row] && state.alive?.[row]) { hasSelectedLive = true; break; }
    }
    if (unlinkSelection) unlinkSelection.disabled = !hasSelectedLive;
    const split = container.querySelector('#meshComponentSplitPlane');
    if (split) split.disabled = !component;
  };
  container.querySelector('#meshComponentApplyTransform')?.addEventListener('click', () => {
    const state = window.S, component = selectedMeshComponent();
    if (!state || !component) return;
    const move = [
      Number(container.querySelector('#meshComponentMoveX')?.value || 0),
      Number(container.querySelector('#meshComponentMoveY')?.value || 0),
      Number(container.querySelector('#meshComponentMoveZ')?.value || 0),
    ];
    const angle = Number(container.querySelector('#meshComponentRotateY')?.value || 0) * Math.PI / 180;
    const scale = Number(container.querySelector('#meshComponentScale')?.value || 1);
    if (!move.every(Number.isFinite) || !Number.isFinite(angle) || !Number.isFinite(scale) || scale <= 0) {
      meshStatus('Component transform values must be finite and scale must be greater than zero.');
      return;
    }
    const vertices = component.vertices || component.positions;
    if (!vertices?.length) return;
    const beforePatch = {
      id: component.id,
      vertices: vertices.slice(),
      transformUndoVertices: component.transformUndoVertices?.slice?.() || null,
      meshComponentsEdited: state.nifMeta?.mesh_components_edited === true,
    };
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < vertices.length; i += 3) {
      cx += vertices[i]; cy += vertices[i + 1]; cz += vertices[i + 2];
    }
    const count = vertices.length / 3;
    cx /= count; cy /= count; cz /= count;
    const cosine = Math.cos(angle), sine = Math.sin(angle);
    for (let i = 0; i < vertices.length; i += 3) {
      const x = (vertices[i] - cx) * scale;
      const y = (vertices[i + 1] - cy) * scale;
      const z = (vertices[i + 2] - cz) * scale;
      vertices[i] = cx + x * cosine + z * sine + move[0];
      vertices[i + 1] = cy + y + move[1];
      vertices[i + 2] = cz - x * sine + z * cosine + move[2];
    }
    component.transformUndoVertices = null; // Undo/Redo is owned by the unified history journal.
    const afterPatch = {
      id: component.id,
      vertices: vertices.slice(),
      transformUndoVertices: null,
      meshComponentsEdited: true,
    };
    state.nifMesh = null;
    state.nifMeta = { ...(state.nifMeta || {}), mesh_components_edited: true };
    refreshCombinedMeshFromComponents();
    window.previewSolidMeshComponents?.(state.nifMeshComponents, { visible: true, opacity: 1 });
    window.highlightSolidMeshComponent?.(component.id);
    renderMeshComponents(state.nifMeshComponents);
    try {
      const committed = window.commitStudioPatch?.('Transform mesh component', {
        before: beforePatch,
        after: afterPatch,
        capturePatch: () => {
          const current = (window.S?.nifMeshComponents || []).find(item => item.id === beforePatch.id);
          if (!current) throw new Error('Mesh component no longer exists: ' + beforePatch.id);
          return {
            id: current.id,
            vertices: (current.vertices || current.positions).slice(),
            transformUndoVertices: current.transformUndoVertices?.slice?.() || null,
            meshComponentsEdited: window.S.nifMeta?.mesh_components_edited === true,
          };
        },
        applyPatch: patch => {
          const target = (window.S?.nifMeshComponents || []).find(item => item.id === patch.id);
          if (!target) throw new Error('Mesh component no longer exists: ' + patch.id);
          const currentVertices = target.vertices || target.positions;
          if (currentVertices?.length === patch.vertices.length && typeof currentVertices.set === 'function') {
            currentVertices.set(patch.vertices);
          } else if (target.vertices) target.vertices = patch.vertices.slice();
          else target.positions = patch.vertices.slice();
          target.transformUndoVertices = patch.transformUndoVertices?.slice?.() || null;
          window.S.nifMesh = null;
          window.S.nifMeta = { ...(window.S.nifMeta || {}), mesh_components_edited: patch.meshComponentsEdited === true };
          refreshCombinedMeshFromComponents();
          window.previewSolidMeshComponents?.(window.S.nifMeshComponents, { visible: true, opacity: 1 });
          window.highlightSolidMeshComponent?.(target.id);
          renderMeshComponents(window.S.nifMeshComponents);
          updateComponentTransformButtons();
        },
      });
      if (committed === false) throw new Error('The transform could not be retained in Undo history');
    } catch (error) {
      const currentVertices = component.vertices || component.positions;
      if (currentVertices?.length === beforePatch.vertices.length && typeof currentVertices.set === 'function') currentVertices.set(beforePatch.vertices);
      else if (component.vertices) component.vertices = beforePatch.vertices.slice();
      else component.positions = beforePatch.vertices.slice();
      component.transformUndoVertices = beforePatch.transformUndoVertices?.slice?.() || null;
      state.nifMesh = null;
      state.nifMeta = { ...(state.nifMeta || {}), mesh_components_edited: beforePatch.meshComponentsEdited };
      refreshCombinedMeshFromComponents();
      window.previewSolidMeshComponents?.(state.nifMeshComponents, { visible: true, opacity: 1 });
      renderMeshComponents(state.nifMeshComponents);
      console.error('[Studio mesh] Could not record component transform:', error);
      meshStatus('Component transform was rolled back: ' + (error.message || String(error)));
      return;
    }
    updateComponentTransformButtons();
    meshStatus('Applied transform to ' + component.id + '. Export the NIF to preserve this component edit; the Gaussian source is unchanged.');
  });
  const splitAxisSelect = container.querySelector('#meshComponentSplitAxis');
  const splitOffsetInput = container.querySelector('#meshComponentSplitY');
  const syncSplitInput = () => {
    const useSupportPlane = splitAxisSelect?.value === 'support';
    if (splitOffsetInput) {
      splitOffsetInput.disabled = useSupportPlane;
      splitOffsetInput.placeholder = useSupportPlane ? 'Using detected plane' : 'Scene coordinate';
    }
  };
  splitAxisSelect?.addEventListener('change', syncSplitInput);
  syncSplitInput();

  container.querySelector('#meshComponentSplitPlane')?.addEventListener('click', () => {
    const state = window.S, component = selectedMeshComponent();
    if (!state || !component) return;
    const axis = splitAxisSelect?.value || 'y';
    const supportSuggestion = state.nifMeta?.mesh_diagnostics?.support_plane_candidate;
    let normal, splitOffset;
    if (axis === 'support') {
      if (!supportSuggestion?.detected || !Array.isArray(supportSuggestion.normal)
          || supportSuggestion.normal.length !== 3
          || supportSuggestion.offset === null || supportSuggestion.offset === undefined
          || !supportSuggestion.normal.every(value => Number.isFinite(Number(value)))
          || !Number.isFinite(Number(supportSuggestion.offset))) {
        meshStatus('No valid oriented support plane is available. Run oriented-surfel reconstruction first.');
        return;
      }
      normal = supportSuggestion.normal.map(Number);
      splitOffset = Number(supportSuggestion.offset);
    } else {
      const axisIndex = ({ x: 0, y: 1, z: 2 })[axis];
      if (axisIndex === undefined) { meshStatus('Choose X, Y, Z or detected support plane.'); return; }
      splitOffset = Number(splitOffsetInput?.value);
      if (!Number.isFinite(splitOffset)) { meshStatus('Enter a finite coordinate for the selected split axis.'); return; }
      normal = [0, 0, 0]; normal[axisIndex] = 1;
    }
    const normalLength = Math.hypot(...normal);
    if (normalLength < 1e-8) { meshStatus('The split plane normal is degenerate.'); return; }
    normal = normal.map(value => value / normalLength);
    splitOffset /= normalLength;
    const result = FumocMeshExtractor.splitMeshByPlane(component, { normal, offset: splitOffset });
    if (!result.split || !result.positive || !result.negative) {
      meshStatus('The plane did not divide this component into two surfaces. No geometry was changed.');
      return;
    }
    const meanPlaneDistance = part => {
      let sum = 0;
      for (let i = 0; i + 2 < part.vertices.length; i += 3) {
        sum += part.vertices[i] * normal[0] + part.vertices[i + 1] * normal[1]
          + part.vertices[i + 2] * normal[2] - splitOffset;
      }
      return sum / Math.max(1, part.vertices.length / 3);
    };
    const positiveDiagnostics = FumocMeshExtractor.validateWatertight(result.positive);
    const negativeDiagnostics = FumocMeshExtractor.validateWatertight(result.negative);
    const isSuggestedSupportSplit = axis === 'support' || (
      axis === 'y' && supportSuggestion?.detected
      && supportSuggestion.y !== null && supportSuggestion.y !== undefined
      && Number.isFinite(Number(supportSuggestion.y))
      && Math.abs(splitOffset - Number(supportSuggestion.y)) <= Math.max(Number(supportSuggestion.tolerance || 0), 1e-4)
    );
    const splitBaseId = splitComponentBaseId(component.id, axis, splitOffset);
    const parentIds = [...new Set([...(component.parentIds || []), component.id])];
    const splitMembership = { positive: [], negative: [] };
    const memberIds = component.gaussianIds || [];
    if (memberIds.length && state.documentModel?.gaussianIds?.length) {
      const rowById = new Map();
      state.documentModel.gaussianIds.forEach((id, index) => rowById.set(id, index));
      for (const gaussianId of memberIds) {
        const row = rowById.get(gaussianId);
        if (row === undefined || (state.alive && !state.alive[row])) continue;
        const side = state.positions[row * 3] * normal[0]
          + state.positions[row * 3 + 1] * normal[1]
          + state.positions[row * 3 + 2] * normal[2] - splitOffset >= 0 ? 'positive' : 'negative';
        splitMembership[side].push(gaussianId);
      }
    }
    const positive = {
      ...result.positive, id: `${splitBaseId}-positive`,
      parentIds, gaussianIds: Uint32Array.from(splitMembership.positive),
      geometrySource: component.geometrySource || 'gaussian-derived',
      provenance: { ...(component.provenance || {}), operation: 'plane-split', sourceComponentId: component.id, normal, offset: splitOffset },
      watertight: positiveDiagnostics.watertight,
      visible: component.visible !== false,
      supportSurfaceCandidate: false,
      diagnostics: {
        ...positiveDiagnostics,
        n_boundary_edges: positiveDiagnostics.openEdges,
        n_nonmanifold_edges: positiveDiagnostics.nonManifoldEdges,
      },
    };
    const negative = {
      ...result.negative, id: `${splitBaseId}-negative`,
      parentIds, gaussianIds: Uint32Array.from(splitMembership.negative),
      geometrySource: component.geometrySource || 'gaussian-derived',
      provenance: { ...(component.provenance || {}), operation: 'plane-split', sourceComponentId: component.id, normal, offset: splitOffset },
      watertight: negativeDiagnostics.watertight,
      visible: component.visible !== false,
      supportSurfaceCandidate: !!isSuggestedSupportSplit,
      diagnostics: {
        ...negativeDiagnostics,
        n_boundary_edges: negativeDiagnostics.openEdges,
        n_nonmanifold_edges: negativeDiagnostics.nonManifoldEdges,
        ...(isSuggestedSupportSplit ? {
          support_plane_confidence: Number(supportSuggestion?.confidence || 0),
        } : {}),
      },
    };
    const replacement = [positive, negative].sort((a, b) => meanPlaneDistance(a) - meanPlaneDistance(b));
    const sourceIndex = (state.nifMeshComponents || []).findIndex(item => item.id === component.id);
    const cloneForSplitHistory = source => ({
      ...source,
      vertices: (source.vertices || source.positions || []).slice(),
      ...(source.positions ? { positions: source.positions.slice() } : {}),
      triangles: (source.triangles || source.faces || []).slice(),
      ...(source.faces ? { faces: source.faces.slice() } : {}),
      ...(source.colours ? { colours: source.colours.slice() } : {}),
      ...(source.colors ? { colors: source.colors.slice() } : {}),
      ...(source.gaussianIds ? { gaussianIds: Uint32Array.from(source.gaussianIds) } : {}),
      ...(source.parentIds ? { parentIds: [...source.parentIds] } : {}),
      ...(source.diagnostics ? { diagnostics: { ...source.diagnostics } } : {}),
      ...(source.provenance ? { provenance: { ...source.provenance } } : {}),
    });
    const beforePatch = {
      sourceId: component.id,
      partIds: [positive.id, negative.id],
      index: sourceIndex,
      components: [cloneForSplitHistory(component)],
      activeId: state.activeMeshComponentId,
      meshComponentsEdited: state.nifMeta?.mesh_components_edited === true,
      splitRecords: (state.nifMeta?.mesh_component_splits || []).map(item => ({ ...item })),
    };
    state.nifMeshComponents = (state.nifMeshComponents || []).filter(item => item.id !== component.id);
    state.nifMeshComponents.splice(Math.min(sourceIndex, state.nifMeshComponents.length), 0, ...replacement);
    state.activeMeshComponentId = positive.id;
    state.nifMesh = null;
    state.nifMeta = {
      ...(state.nifMeta || {}),
      mesh_components_edited: true,
      mesh_component_splits: [
        ...(state.nifMeta?.mesh_component_splits || []),
        { source: component.id, axis: axis.toUpperCase(), offset: splitOffset, normal, cut_is_open: true },
      ],
    };
    const idsForSplit = new Set([component.id, positive.id, negative.id]);
    const afterPatch = {
      ...beforePatch,
      components: replacement.map(cloneForSplitHistory),
      activeId: positive.id,
      meshComponentsEdited: true,
      splitRecords: state.nifMeta.mesh_component_splits.map(item => ({ ...item })),
    };
    const applySplitPatch = patch => {
      const live = window.S;
      if (!live) throw new Error('Studio state is unavailable');
      const ids = new Set([patch.sourceId, ...patch.partIds]);
      live.nifMeshComponents = (live.nifMeshComponents || []).filter(item => !ids.has(item.id));
      live.nifMeshComponents.splice(Math.min(patch.index, live.nifMeshComponents.length), 0,
        ...patch.components.map(cloneForSplitHistory));
      live.activeMeshComponentId = patch.activeId;
      live.nifMesh = null;
      live.nifMeta = {
        ...(live.nifMeta || {}),
        mesh_components_edited: patch.meshComponentsEdited,
        mesh_component_splits: patch.splitRecords.map(item => ({ ...item })),
      };
      syncComponentDiagnosticsToMeta();
      refreshCombinedMeshFromComponents();
      window.previewSolidMeshComponents?.(live.nifMeshComponents, { visible: true, opacity: 1 });
      window.highlightSolidMeshComponent?.(live.activeMeshComponentId);
      renderMeshComponents(live.nifMeshComponents);
      updateComponentTransformButtons();
      updateSupportPlaneControls();
    };
    refreshCombinedMeshFromComponents();
    window.previewSolidMeshComponents?.(state.nifMeshComponents, { visible: true, opacity: 1 });
    window.highlightSolidMeshComponent?.(state.activeMeshComponentId);
    renderMeshComponents(state.nifMeshComponents);
    try {
      const committed = window.commitStudioPatch?.('Split mesh component', {
        before: beforePatch,
        after: afterPatch,
        capturePatch: () => {
          const live = window.S;
          const indices = [];
          live.nifMeshComponents.forEach((item, index) => {
            if (beforePatch.partIds.includes(item.id) || item.id === beforePatch.sourceId) indices.push(index);
          });
          const current = live.nifMeshComponents.filter(item => idsForSplit.has(item.id));
          return {
            ...afterPatch,
            index: indices.length ? Math.min(...indices) : afterPatch.index,
            components: current.map(cloneForSplitHistory),
            activeId: live.activeMeshComponentId,
            meshComponentsEdited: live.nifMeta?.mesh_components_edited === true,
            splitRecords: (live.nifMeta?.mesh_component_splits || []).map(item => ({ ...item })),
          };
        },
        applyPatch: applySplitPatch,
      });
      if (committed === false) throw new Error('The split could not be retained in Studio Undo history');
    } catch (error) {
      applySplitPatch(beforePatch);
      meshStatus('Split was rolled back: ' + (error.message || String(error)));
      return;
    }
    updateComponentTransformButtons();
    meshStatus(axis === 'support'
      ? `Split ${component.id} using the detected oriented support plane. The two surfaces are independent; the new boundary remains open and no cap was invented.`
      : `Split ${component.id} into two independent surfaces at ${axis.toUpperCase()}=${splitOffset}. The new boundary remains open and no cap was invented.`);
  });
  container.querySelector('#meshComponentDelete')?.addEventListener('click', () => {
    const state = window.S;
    if (!state?.activeMeshComponentId) return;
    const id = state.activeMeshComponentId;
    const componentIndex = (state.nifMeshComponents || []).findIndex(component => component.id === id);
    const deletedComponent = (state.nifMeshComponents || [])[componentIndex];
    // Validate the target before opening a history transaction. A stale active
    // component ID must never leave an empty pending transaction in Studio.
    if (!deletedComponent) {
      meshStatus('The active mesh component no longer exists. Select a component and try again.');
      return;
    }
    const cloneComponentForHistory = source => ({
      ...source,
      vertices: (source.vertices || source.positions || []).slice(),
      ...(source.positions ? { positions: source.positions.slice() } : {}),
      triangles: (source.triangles || source.faces || []).slice(),
      ...(source.faces ? { faces: source.faces.slice() } : {}),
      ...(source.colours ? { colours: source.colours.slice() } : {}),
      ...(source.colors ? { colors: source.colors.slice() } : {}),
      ...(source.gaussianIds ? { gaussianIds: source.gaussianIds.slice?.() || source.gaussianIds } : {}),
      ...(source.parentIds ? { parentIds: [...source.parentIds] } : {}),
      ...(source.diagnostics ? { diagnostics: { ...source.diagnostics } } : {}),
      ...(source.provenance ? { provenance: { ...source.provenance } } : {}),
    });
    const beforePatch = {
      id,
      index: componentIndex,
      component: cloneComponentForHistory(deletedComponent),
      activeId: state.activeMeshComponentId,
      meshComponentsEdited: state.nifMeta?.mesh_components_edited === true,
    };
    state.nifMeshComponents = (state.nifMeshComponents || []).filter(component => component.id !== id);
    state.activeMeshComponentId = state.nifMeshComponents[0]?.id || null;
    syncComponentDiagnosticsToMeta();
    state.nifMeta = { ...(state.nifMeta || {}), mesh_components_edited: true };
    state.nifMesh = null;
    refreshCombinedMeshFromComponents();
    container.querySelector('#meshPreviewToggle').checked = true;
    window.previewSolidMeshComponents?.(state.nifMeshComponents, { visible: true, opacity: 1 });
    window.highlightSolidMeshComponent?.(state.activeMeshComponentId);
    window.setSolidMeshComponentsVisibility?.(true);
    renderMeshComponents(state.nifMeshComponents);
    try {
      const committed = window.commitStudioPatch?.('Delete mesh component', {
        before: beforePatch,
        after: {
          id,
          index: componentIndex,
          component: null,
          activeId: state.activeMeshComponentId,
          meshComponentsEdited: true,
        },
        capturePatch: () => {
          const currentState = window.S;
          const index = (currentState?.nifMeshComponents || []).findIndex(item => item.id === id);
          return {
            id,
            index,
            component: index >= 0 ? cloneComponentForHistory(currentState.nifMeshComponents[index]) : null,
            activeId: currentState?.activeMeshComponentId || null,
            meshComponentsEdited: currentState?.nifMeta?.mesh_components_edited === true,
          };
        },
        applyPatch: patch => {
          const currentState = window.S;
          if (!currentState) throw new Error('Studio document is unavailable');
          const currentIndex = (currentState.nifMeshComponents || []).findIndex(item => item.id === patch.id);
          const components = (currentState.nifMeshComponents || []).filter(item => item.id !== patch.id);
          if (patch.component) {
            if (currentIndex >= 0) components.splice(currentIndex, 0, cloneComponentForHistory(patch.component));
            else components.splice(Math.max(0, Math.min(patch.index, components.length)), 0, cloneComponentForHistory(patch.component));
          }
          currentState.nifMeshComponents = components;
          currentState.activeMeshComponentId = patch.activeId && components.some(item => item.id === patch.activeId)
            ? patch.activeId : (components[0]?.id || null);
          currentState.nifMesh = null;
          syncComponentDiagnosticsToMeta();
          currentState.nifMeta = { ...(currentState.nifMeta || {}), mesh_components_edited: patch.meshComponentsEdited === true };
          refreshCombinedMeshFromComponents();
          window.previewSolidMeshComponents?.(components, { visible: true, opacity: 1 });
          window.highlightSolidMeshComponent?.(currentState.activeMeshComponentId);
          renderMeshComponents(components);
          updateComponentTransformButtons();
          updateSupportPlaneControls();
        },
      });
      if (committed === false) throw new Error('The deletion could not be retained in Undo history');
    } catch (error) {
      const components = state.nifMeshComponents || [];
      components.splice(Math.min(componentIndex, components.length), 0, cloneComponentForHistory(beforePatch.component));
      state.nifMeshComponents = components;
      state.activeMeshComponentId = beforePatch.activeId;
      state.nifMeta = { ...(state.nifMeta || {}), mesh_components_edited: beforePatch.meshComponentsEdited };
      syncComponentDiagnosticsToMeta();
      refreshCombinedMeshFromComponents();
      renderMeshComponents(components);
      console.error('[Studio mesh] Could not record component deletion:', error);
      meshStatus('Component deletion was rolled back: ' + (error.message || String(error)));
      return;
    }
    updateComponentTransformButtons();
    updateSupportPlaneControls();
    meshStatus('Deleted component ' + id + '. Its geometry and Gaussian membership are retained in one-step undo and document lineage.');
  });
  const repairMeshComponents = (operation, threshold) => {
    const state = window.S;
    const components = state?.nifMeshComponents || [];
    if (!state || !components.length) return null;
    let repairedComponents = 0, changedFaces = 0, changedLoops = 0, skippedSupportBases = 0, skippedEmpty = 0;
    const nextComponents = components.map(component => {
      if (operation === 'fill-holes' && component.provenance?.supportPlaneTrimmed === true && component.provenance?.supportPlaneCapped !== true) {
        // The support-plane boundary must be capped explicitly with the planar
        // cap tool; generic hole filling could distort or close the wrong loop.
        skippedSupportBases++;
        return component;
      }
      const result = operation === 'fill-holes'
        ? FumocMeshExtractor.fillSmallHoles(component, threshold)
        : FumocMeshExtractor.removeSmallComponents(component, threshold);
      const changed = operation === 'fill-holes' ? result.filledLoops > 0 : result.removedTriangles > 0;
      if (!changed || !result.mesh?.triangles?.length) {
        if (changed && !result.mesh?.triangles?.length) skippedEmpty++;
        return component;
      }
      repairedComponents++;
      changedFaces += operation === 'fill-holes' ? result.filledTriangles : result.removedTriangles;
      changedLoops += operation === 'fill-holes' ? result.filledLoops : result.removedComponents;
      const topology = FumocMeshExtractor.validateWatertight(result.mesh);
      return {
        ...component,
        vertices: result.mesh.vertices.slice(),
        triangles: result.mesh.triangles.slice(),
        colours: result.mesh.colours?.slice?.() || result.mesh.colours,
        watertight: topology.watertight,
        diagnostics: {
          ...(component.diagnostics || {}),
          ...topology,
          n_boundary_edges: topology.openEdges,
          n_nonmanifold_edges: topology.nonManifoldEdges,
        },
        provenance: {
          ...(component.provenance || {}),
          operation: operation === 'fill-holes' ? 'fill-small-holes' : 'remove-small-islands',
          previousOperation: component.provenance?.operation || null,
          threshold,
        },
        transformUndoVertices: null,
      };
    });
    if (!repairedComponents) {
      const suffix = skippedSupportBases
        ? ' The trimmed support boundary was deliberately left for the explicit Cap flat base tool.'
        : '';
      meshStatus(operation === 'fill-holes'
        ? 'No eligible small holes were repaired in the selected components.' + suffix
        : 'No small disconnected islands were removed from the selected components.');
      return { changed: false };
    }
    state.nifMeshComponents = normalizeMeshComponents(nextComponents);
    state.nifMesh = null;
    state.nifMeta = { ...(state.nifMeta || {}), mesh_components_edited: true };
    refreshCombinedMeshFromComponents();
    window.previewSolidMeshComponents?.(state.nifMeshComponents, { visible: true, opacity: 0.95 });
    renderMeshComponents(state.nifMeshComponents);
    updateComponentTransformButtons();
    updateSupportPlaneControls();
    const message = operation === 'fill-holes'
      ? `Filled ${changedLoops} small boundary loop(s) across ${repairedComponents} component(s) (${changedFaces} cap faces).`
      : `Removed ${changedLoops} small disconnected island(s) across ${repairedComponents} component(s) (${changedFaces} faces).`;
    meshStatus(message + (skippedSupportBases ? ` ${skippedSupportBases} trimmed support base(s) were reserved for explicit planar capping.` : '')
      + (skippedEmpty ? ` ${skippedEmpty} component(s) were preserved because repair would have removed all their faces.` : ''));
    return { changed: true, repairedComponents, changedFaces, changedLoops, skippedSupportBases, skippedEmpty };
  };

  const refreshMeshAfterRepair = (message) => {
    if (!lastMeshData) return;
    window.S.nifMesh = lastMeshData;
    lastMeshStats = { ...lastMeshStats, ...FumocMeshExtractor.validateWatertight(lastMeshData),
      vertices: lastMeshData.vertices.length / 3, triangles: lastMeshData.triangles.length / 3 };
    lastMesh = makeMeshBlob();
    window.previewSolidMesh?.(lastMeshData, { visible: true,
      light: Number(container.querySelector('#meshPreviewLight')?.value || 0.25),
      roughness: Number(container.querySelector('#meshPreviewRoughness')?.value || 0.72),
      metalness: Number(container.querySelector('#meshPreviewMetalness')?.value || 0.05),
      opacity: Number(container.querySelector('#meshPreviewOpacity')?.value || 0.38) });
    window.dispatchEvent(new CustomEvent('fumoca:solidMeshReady', { detail: { mesh: lastMeshData, stats: lastMeshStats } }));
    if (adoptedSolid) window.dispatchEvent(new CustomEvent('fumoca:solidMeshEdited'));
    meshStatus(`${message} Mesh now has ${lastMeshStats.triangles.toLocaleString()} faces; ${lastMeshStats.watertight ? 'watertight' : `${lastMeshStats.openEdges} open edges remain`}.`);
  };
  if (window.S?.nifMesh) syncNifMesh(window.S.nifMesh);
  // "Build solid mesh" (solid-mesh-panel.js) makes a textured mesh in its own
  // module. Hand it to the clean-up and print tools here so they work on it too.
  let adoptedSolid = false;
  const adoptSolidMesh = (m) => {
    if (!m?.positions?.length || !m?.indices?.length) return;
    const nv = m.positions.length / 3, colours = new Uint8Array(nv * 3);
    const A = m.atlas, uv = m.uvs;
    for (let v = 0; v < nv; v++) {
      if (A?.rgba && uv) {
        const x = Math.min(A.width - 1, Math.max(0, Math.round(uv[v * 2] * (A.width - 1))));
        const y = Math.min(A.height - 1, Math.max(0, Math.round(uv[v * 2 + 1] * (A.height - 1))));
        const o = (y * A.width + x) * 4; colours[v * 3] = A.rgba[o]; colours[v * 3 + 1] = A.rgba[o + 1]; colours[v * 3 + 2] = A.rgba[o + 2];
      } else { colours[v * 3] = colours[v * 3 + 1] = colours[v * 3 + 2] = 200; }
    }
    lastMeshData = { vertices: Float32Array.from(m.positions), triangles: Uint32Array.from(m.indices), colours };
    lastMeshStats = { ...FumocMeshExtractor.validateWatertight(lastMeshData), vertices: nv, triangles: m.indices.length / 3 };
    lastMesh = makeMeshBlob();
    adoptedSolid = true;
    for (const id of ['meshFillHolesBtn', 'meshRemoveFloatersBtn', 'printStlBtn', 'saveMeshBtn']) { const b = container.querySelector('#' + id); if (b) b.disabled = false; }
    meshStatus(`Solid mesh ready for clean-up and printing: ${lastMeshStats.triangles.toLocaleString()} faces${lastMeshStats.watertight ? ', watertight' : ''}.`);
  };
  window.addEventListener('fumoca:solidMeshBuilt', (e) => { try { adoptSolidMesh(e.detail?.mesh); } catch (err) { console.warn('[Mesh print] could not adopt the solid mesh', err); } });
  window.addEventListener('fumoca:solidMeshRemoved', () => { if (adoptedSolid) { adoptedSolid = false; lastMeshData = null; lastMesh = null; lastMeshStats = null; window.hideSolidMeshPreview?.(); } });

  const extractMesh = async () => {
    const state = window.S;
    if (!state?.positions || !state?.alive) { meshStatus('Load a splat or PLY before extracting a mesh.'); return false; }
    // A trim preview is a temporary selection overlay. Restore the user's real
    // selection before an optional selected-only extraction begins.
    if (state.supportPlaneTrimPreview) clearSupportTrimPreview(true);
    const extractionSourceSignature = computeGaussianSourceSignature(state);
    if (!extractionSourceSignature) { meshStatus('The current Gaussian source is empty or invalid.'); return false; }
    // Stage extraction without touching the currently committed mesh. A failed
    // extraction, cancellation, or stale-source result must leave the last good
    // components, preview, downloads and active selection intact.
    meshStatus('Preparing current live points…');
    try {
      const maxPoints = 250_000;
      const ids = [];
      const selectedOnly = !!container.querySelector("#meshSelectedOnly")?.checked;
      if (selectedOnly && !state.selected) throw new Error("No Studio selection is available. Select the object with the Select tools, then retry.");
      let eligibleCount = 0;
      let skippedSeen=0,randomState=((state.alive.length^0x6d2b79f5)>>>0)||1;
      for(let i=0;i<state.alive.length;i++)if(state.alive[i] && (!selectedOnly || state.selected[i])){
        eligibleCount++;
        if(ids.length<maxPoints){ids.push(i);continue;}
        skippedSeen++;
        randomState^=randomState<<13;randomState^=randomState>>>17;randomState^=randomState<<5;
        const pick=(randomState>>>0)%(ids.length+skippedSeen);
        if(pick<ids.length)ids[pick]=i;
      }
      ids.sort((a,b)=>a-b);
      if (ids.length < 50) throw new Error(selectedOnly ? "Only " + eligibleCount + " selected live points are available. Select at least 50 points on the object; do not include the support surface." : "At least 50 live points are needed for mesh extraction.");
      meshStatus("Extracting " + ids.length.toLocaleString() + (selectedOnly ? " selected object points" : " live scene points") + (eligibleCount > maxPoints ? " (sampled from " + eligibleCount.toLocaleString() + ")" : "") + "…");
      const g = { N: ids.length };
      for (const key of ['posX','posY','posZ','sclX','sclY','sclZ','rotW','rotX','rotY','rotZ','colR','colG','colB','colA']) g[key] = new Float32Array(ids.length);
      ids.forEach((i, row) => {
        const sx = Math.max(0.0001, Number(state.scaleXYZ?.[i * 3]) || Number(state.scale?.[i]) || 0.01);
        const sy = Math.max(0.0001, Number(state.scaleXYZ?.[i * 3 + 1]) || Number(state.scale?.[i]) || 0.01);
        const sz = Math.max(0.0001, Number(state.scaleXYZ?.[i * 3 + 2]) || Number(state.scale?.[i]) || 0.01);
        g.posX[row] = state.positions[i * 3]; g.posY[row] = state.positions[i * 3 + 1]; g.posZ[row] = state.positions[i * 3 + 2];
        g.sclX[row] = Math.log(sx); g.sclY[row] = Math.log(sy); g.sclZ[row] = Math.log(sz);
        const q = state.rotation;
        g.rotW[row] = q?.[i * 4] ?? 1; g.rotX[row] = q?.[i * 4 + 1] ?? 0;
        g.rotY[row] = q?.[i * 4 + 2] ?? 0; g.rotZ[row] = q?.[i * 4 + 3] ?? 0;
        // LiDAR attribute palettes are only a viewport visualization. Keep
        // mesh vertex color tied to the source RGB, unless the user painted it.
        const meshColors = state.colors;
        const paint = state.paintColors;
        g.colR[row] = (paint?.[i * 3] >= 0 ? paint[i * 3] : (meshColors?.[i * 3] ?? 0.7)) * 255;
        g.colG[row] = (paint?.[i * 3 + 1] >= 0 ? paint[i * 3 + 1] : (meshColors?.[i * 3 + 1] ?? 0.7)) * 255;
        g.colB[row] = (paint?.[i * 3 + 2] >= 0 ? paint[i * 3 + 2] : (meshColors?.[i * 3 + 2] ?? 0.7)) * 255;
        g.colA[row] = (state.opacity?.[i] ?? 1) * 255;
      });
      const resolution = Number(container.querySelector('#meshRes')?.value || 32);
      const format = container.querySelector('#meshFormat')?.value || 'ply';
      const thresholdValue = Number(container.querySelector('#meshThreshold')?.value || 0);
      const sigmaScale = Number(container.querySelector('#meshContinuity')?.value || 1.5);
      const densitySmoothing = Number(container.querySelector('#meshDensitySmoothing')?.value ?? 1);
      const smooth = Number(container.querySelector('#meshSmooth')?.value || 0);
      const result = await FumocMeshExtractor.extractMesh(g, {
        resolution, threshold: thresholdValue > 0 ? thresholdValue : null, sigmaScale,
        minComponentTriangles: Number(container.querySelector('#meshFloaterSize')?.value || 32),
        densityBridgingPasses: densitySmoothing,
        format, previewColours: true, name: 'fumoca-mesh', smooth,
        onProgress: (_pct, label) => meshStatus(label),
      });
      // Extraction is asynchronous. If the user edits the splat while the
      // worker is building the surface, discard the result rather than pairing
      // geometry from an old snapshot with the newly edited Gaussian state.
      const currentSourceSignature = computeGaussianSourceSignature(window.S);
      if (currentSourceSignature !== extractionSourceSignature) {
        throw new Error('The Gaussian source changed while the mesh was extracting. The result was discarded; run Extract mesh again.');
      }
      // Build every output locally first. No live editor state, preview, active
      // component, or previous download is changed until all staging succeeds.
      const stagedMeshData = {
        ...result.mesh,
        vertices: result.mesh.vertices.slice(),
        triangles: result.mesh.triangles.slice(),
        colours: result.mesh.colours?.slice(),
      };
      const normalizedExtractedComponents = normalizeMeshComponents((result.components || []).map(component => ({
        ...component,
        vertices: component.vertices.slice(),
        triangles: component.triangles.slice(),
        colours: component.colours?.slice(),
        visible: true,
        diagnostics: component.stats || null,
      })));
      const membershipResult = state.documentModel?.gaussianIds
        ? assignGaussianMemberships(normalizedExtractedComponents, {
            positions: state.positions, gaussianIds: state.documentModel.gaussianIds,
            alive: state.alive, selected: state.selected, selectedOnly,
          })
        : { components: normalizedExtractedComponents, assignedCount: 0, ambiguousCount: 0 };
      const extractedComponents = membershipResult.components;
      let stagedLastMesh;
      if (format === 'stl') {
        // Print scaling belongs only to the STL download, not the scene mesh
        // retained for NIF export or preview.
        const exportMesh = { ...stagedMeshData, vertices: stagedMeshData.vertices.slice() };
        let minY = Infinity, maxY = -Infinity;
        for (let i = 1; i < exportMesh.vertices.length; i += 3) {
          minY = Math.min(minY, exportMesh.vertices[i]);
          maxY = Math.max(maxY, exportMesh.vertices[i]);
        }
        const factor = Number(height?.value || 120) / Math.max(maxY - minY, 1e-6);
        for (let i = 0; i < exportMesh.vertices.length; i += 3) {
          exportMesh.vertices[i] *= factor;
          exportMesh.vertices[i + 1] = (exportMesh.vertices[i + 1] - minY) * factor;
          exportMesh.vertices[i + 2] *= factor;
        }
        stagedLastMesh = FumocMeshExtractor.exportSTL(exportMesh, 'fumoca-mesh');
      } else if (format === 'obj') {
        stagedLastMesh = FumocMeshExtractor.exportOBJ(stagedMeshData, 'fumoca-mesh');
      } else {
        stagedLastMesh = FumocMeshExtractor.exportPLY(stagedMeshData, 'fumoca-mesh');
      }
      const stagedStats = {
        ...result.stats,
        extractionMode: selectedOnly ? 'selected-only' : 'all-live',
        sourcePointCount: eligibleCount,
        extractedPointCount: ids.length,
      };
      const shellStatus = result.stats.watertight
        ? (result.stats.components === 1 ? 'one connected watertight shell' : `${result.stats.components} disconnected watertight shells`)
        : `open surface — ${result.stats.openEdges} open edges${result.stats.components > 1 ? ` across ${result.stats.components} shells` : ''}`;
      const colorNote = format === 'stl' ? ', color kept in preview (STL stores geometry only)' : ', vertex color transferred';

      // Atomic commit: from here on, the new mesh is the current good result.
      lastMeshData = stagedMeshData;
      lastMesh = stagedLastMesh;
      lastMeshFormat = format;
      lastMeshStats = stagedStats;
      lastMeshSourceSignature = extractionSourceSignature;
      updateSupportPlaneControls();
      if (window.S) {
        window.S.supportPlaneTrimPreview = null;
        window.S.nifMesh = stagedMeshData;
        window.S.nifMeshComponents = extractedComponents;
        window.S.activeMeshComponentId = extractedComponents[0]?.id || null;
        window.S.nifMeta = {
          ...(window.S.nifMeta || {}),
          dual_surface_source_signature: extractionSourceSignature,
          mesh_extraction_mode: selectedOnly ? 'selected-only' : 'all-live',
          mesh_source_point_count: eligibleCount,
          mesh_extracted_point_count: ids.length,
          mesh_extracted_at: new Date().toISOString(),
        };
      }
      try {
        window.previewSolidMesh?.(stagedMeshData, { visible: false });
        window.previewSolidMeshComponents?.(extractedComponents, { visible: true, opacity: 0.95 });
        renderMeshComponents(extractedComponents);
        window.dispatchEvent(new CustomEvent('fumoca:nifMeshComponentsLoaded', { detail: { components: extractedComponents } }));
      } catch (previewError) {
        console.warn('[Studio mesh] New mesh committed but preview refresh failed:', previewError);
      }
      try { renderMeshDiagnostics(stagedStats); }
      catch (diagnosticError) { console.warn('[Studio mesh] Mesh committed but diagnostics refresh failed:', diagnosticError); }
      const bridgeCount = Number(result.stats.densityBridging?.bridgedVoxels || 0);
      const membershipNote = membershipResult.assignedCount
        ? `, ${membershipResult.assignedCount.toLocaleString()} Gaussian splats linked to components (${membershipResult.ambiguousCount.toLocaleString()} ambiguous left unassigned)`
        : ', no Gaussian membership could be assigned unambiguously';
      meshStatus(`Mesh ready from ${eligibleCount.toLocaleString()} ${selectedOnly ? 'selected' : 'live'} source points (${ids.length.toLocaleString()} sampled): ${result.stats.triangles.toLocaleString()} triangles, ${(stagedLastMesh.size / 1048576).toFixed(2)} MB, ${shellStatus}, ${bridgeCount.toLocaleString()} density voxels bridged${membershipNote}${colorNote}.`);
      const downloadButton = container.querySelector('#printStlBtn');
      downloadButton.disabled = format === 'stl' && !result.stats.printable;
      downloadButton.textContent = downloadButton.disabled ? 'STL needs one closed shell' : `Download ${format.toUpperCase()}`;
      const previewToggle = container.querySelector('#meshPreviewToggle');
      previewToggle.disabled = false;
      previewToggle.checked = true;
      container.querySelector('#meshFillHolesBtn').disabled = false;
      container.querySelector('#meshRemoveFloatersBtn').disabled = false;
      // Keep the source Gaussian renderer active after extraction. Users can
      // inspect both representations together or hide either layer manually.
      const splatToggle = container.querySelector('#meshSplatLayerToggle');
      if (splatToggle) splatToggle.checked = true;
      if (state.points) state.points.visible = true;
      try {
        updateMeshPreview();
        window.dispatchEvent(new CustomEvent('fumoca:solidMeshReady', { detail: { mesh: lastMeshData, stats: lastMeshStats } }));
      } catch (previewError) {
        console.warn('[Studio mesh] Mesh committed but final preview event failed:', previewError);
      }
      container.querySelector('#saveMeshBtn').disabled = !result.mesh.colours;
      return lastMeshData;
    } catch (err) {
      meshStatus(err.message || String(err));
      return false;
    }
  };
  window.FUMOCA_StudioMeshPrint = {
    mountMeshPrintPanel,
    extractMesh,
    checkSourceFreshness,
    get lastStats() { return lastMeshStats; },
    getSourceSignature: () => computeGaussianSourceSignature(window.S),
    levelToSupportPlane,
    previewSupportPlaneTrim,
    linkSelectedGaussiansToComponent,
    unlinkSelectedGaussiansFromComponents,
    applySupportPlaneTrim,
    capSupportPlaneBase,
  };
  container.querySelector('#meshOrientedReconstructBtn')?.addEventListener('click', async () => {
    const button = container.querySelector('#meshOrientedReconstructBtn');
    const state = window.S;
    if (!state?.alive || !state?.sourceBuffer && state.fileType !== 'ply') {
      meshStatus('Load a full scene before starting oriented-surfel reconstruction.');
      return;
    }
    const sourceSignature = computeGaussianSourceSignature(state);
    if (!sourceSignature) { meshStatus('The current Gaussian source is empty or invalid.'); return; }
    button.disabled = true;
    try {
      const jobId = await reconstructSceneWithOrientedSurfels({ onStatus: meshStatus });
      meshStatus(`Oriented-surfel job ${jobId.slice(0, 8)} queued for the full live scene. The Gaussian layer remains unchanged.`);
      let applied = false;
      pollPrintJob(jobId, async (job) => {
        if (job.status === 'failed' || job.status === 'needs_retry') {
          meshStatus(`Oriented-surfel reconstruction ${job.status}: ${job.error_message || 'The worker could not produce a supported surface.'}`);
          button.disabled = false;
          return;
        }
        meshStatus(`Oriented-surfel reconstruction ${String(job.status || 'queued')}: ${Number(job.progress || 0)}%`);
        if (job.status !== 'complete' || applied) return;
        applied = true;
        try {
          const currentSignature = computeGaussianSourceSignature(window.S);
          if (currentSignature !== sourceSignature) {
            throw new Error('The Gaussian scene changed while the worker was reconstructing it. The old result was not applied; run reconstruction again.');
          }
          const key = job.meta?.mesh_nif_r2_key;
          if (!key) throw new Error('The worker completed but did not return the reconstructed NIF scene key.');
          meshStatus('Downloading oriented mesh components…');
          const { data, error } = await r2.from('nif-files').download(key);
          if (error || !data) throw new Error(error?.message || 'Could not download the oriented reconstruction NIF.');
          const decoded = await decodeNif(await data.arrayBuffer());
          if (!decoded.mesh) throw new Error('The oriented reconstruction NIF contains no combined compatibility mesh.');
          const normalizedComponents = normalizeMeshComponents((decoded.meshComponents || []).map(component => ({
            ...component,
            vertices: component.positions,
            colours: component.colors,
            triangles: component.faces,
            visible: component.visible !== false,
            supportSurfaceCandidate: component.supportSurfaceCandidate === true,
            diagnostics: decoded.meta?.mesh_diagnostics?.mesh_components?.find(item => item.id === component.id) || null,
          })));
          const membershipResult = state.documentModel?.gaussianIds
            ? assignGaussianMemberships(normalizedComponents, {
                positions: state.positions, gaussianIds: state.documentModel.gaussianIds,
                alive: state.alive,
              })
            : { components: normalizedComponents, assignedCount: 0, ambiguousCount: 0 };
          const components = membershipResult.components;
          state.nifMesh = {
            vertices: decoded.mesh.positions,
            colours: decoded.mesh.colors,
            triangles: decoded.mesh.faces,
          };
          state.nifMeshComponents = components;
          state.activeMeshComponentId = components[0]?.id || null;
                      state.nifMeta = {
            ...(state.nifMeta || {}),
            ...(decoded.meta || {}),
            dual_surface_source_signature: sourceSignature,
            surface_reconstruction: 'oriented-gaussian-surfel-tsdf',
          };
          const supportSuggestion = decoded.meta?.mesh_diagnostics?.support_plane_candidate;
          if (supportSuggestion?.detected) {
            if (supportSuggestion.y !== null && supportSuggestion.y !== undefined && Number.isFinite(Number(supportSuggestion.y))) {
              const splitY = container.querySelector('#meshComponentSplitY');
              if (splitY) splitY.value = String(Number(supportSuggestion.y).toFixed(5));
              meshStatus('A lower horizontal support plane was detected with ' +
                Math.round(Number(supportSuggestion.confidence || 0) * 100) +
                '% confidence. You can level the scene or review the suggested Y plane; nothing was removed.');
            } else if (Array.isArray(supportSuggestion.normal) && Number.isFinite(Number(supportSuggestion.offset))) {
              meshStatus('A tilted support plane was detected with ' +
                Math.round(Number(supportSuggestion.confidence || 0) * 100) +
                '% confidence. Use Level to support plane to make it horizontal; nothing was removed.');
            }
          }
          lastMeshFormat = 'ply';
          syncNifMesh(state.nifMesh);
          renderMeshDiagnostics({
            ...(decoded.meta?.mesh_diagnostics || {}),
            ...FumocMeshExtractor.validateWatertight(lastMeshData),
          });
          window.previewSolidMesh?.(lastMeshData, { visible: false });
          window.previewSolidMeshComponents?.(components, { visible: true, opacity: 0.95 });
          renderMeshComponents(components);
          window.highlightSolidMeshComponent?.(state.activeMeshComponentId);
          window.dispatchEvent(new CustomEvent('fumoca:nifMeshComponentsLoaded', { detail: { components } }));
          const previewToggle = container.querySelector('#meshPreviewToggle');
          if (previewToggle) { previewToggle.disabled = false; previewToggle.checked = true; }
          meshStatus(`Oriented-surfel reconstruction loaded: ${components.length} independent components, ${membershipResult.assignedCount.toLocaleString()} Gaussian splats linked (${membershipResult.ambiguousCount.toLocaleString()} ambiguous left unassigned). Source splats remain intact; inspect component visibility and support-surface candidates before editing.`);
        } catch (error) {
          meshStatus(error.message || String(error));
        } finally {
          button.disabled = false;
        }
      });
    } catch (error) {
      meshStatus(error.message || String(error));
      button.disabled = false;
    }
  });
  // ✕ Remove mesh: the extracted mesh and its pieces go; the splat stays as it is.
  container.querySelector('#meshRemoveAllBtn')?.addEventListener('click', () => {
    const live = window.S;
    if (live) { live.nifMeshComponents = []; live.nifMesh = null; }
    lastMeshData = null; lastMesh = null; lastMeshStats = null;
    window.previewSolidMesh?.(null);
    window.previewSolidMeshComponents?.([]);
    try { renderMeshComponents([]); } catch (_) {}
    for (const id of ['meshFillHolesBtn', 'meshRemoveFloatersBtn', 'printStlBtn', 'saveMeshBtn', 'meshComponentDelete', 'meshComponentUnlinkSelection', 'meshComponentApplyTransform', 'meshComponentSplitPlane', 'meshLevelSupportPlane', 'meshPreviewSupportTrim', 'meshApplySupportTrim', 'meshCapSupportBase']) {
      const b = container.querySelector('#' + id) || document.getElementById(id); if (b) b.disabled = true;
    }
    window.rebuildGeometry?.();
    window.showToast?.('Mesh removed', 'The extracted mesh is gone; your splat is unchanged.');
    window.dispatchEvent(new CustomEvent('fumoca:solidMeshRemoved'));
  });

  container.querySelector('#meshExtractBtn')?.addEventListener('click', extractMesh);
  container.querySelector('#meshLevelSupportPlane')?.addEventListener('click', levelToSupportPlane);
  container.querySelector('#meshPreviewSupportTrim')?.addEventListener('click', previewSupportPlaneTrim);
  container.querySelector('#meshApplySupportTrim')?.addEventListener('click', applySupportPlaneTrim);
  container.querySelector('#meshCapSupportBase')?.addEventListener('click', capSupportPlaneBase);

  container.querySelector('#meshFillHolesBtn')?.addEventListener('click', () => {
    const threshold = Number(container.querySelector('#meshHoleSize')?.value || 48);
    if (window.S?.nifMeshComponents?.length) {
      repairMeshComponents('fill-holes', threshold);
      return;
    }
    if (!lastMeshData) return meshStatus('Extract a mesh before repairing mesh holes.');
    const result = FumocMeshExtractor.fillSmallHoles(lastMeshData, threshold);
    if (!result.filledLoops) return meshStatus('No small, unbranched boundary loops were found. Larger or complex gaps need a reconstruction pass.');
    lastMeshData = result.mesh;
    refreshMeshAfterRepair(`Capped ${result.filledLoops} small boundary loop${result.filledLoops === 1 ? '' : 's'} (${result.filledTriangles} faces).`);
  });

  container.querySelector('#meshRemoveFloatersBtn')?.addEventListener('click', () => {
    const threshold = Number(container.querySelector('#meshFloaterSize')?.value || 32);
    if (window.S?.nifMeshComponents?.length) {
      repairMeshComponents('remove-islands', threshold);
      return;
    }
    if (!lastMeshData) return meshStatus('Extract a mesh before removing mesh islands.');
    const result = FumocMeshExtractor.removeSmallComponents(lastMeshData, threshold);
    if (!result.removedTriangles) return meshStatus('No disconnected mesh islands are below that face threshold.');
    lastMeshData = result.mesh;
    refreshMeshAfterRepair(`Removed ${result.removedComponents} small island${result.removedComponents === 1 ? '' : 's'} (${result.removedTriangles} faces).`);
  });

  // ── Clean up the mesh ──
  const cleanupHistory = [];
  const applyCleanup = async (label, run) => {
    const { compact } = await import('./mesh-cleanup.js?v=20261203-even01');
    const components = window.S?.nifMeshComponents || [];
    if (!components.length && !lastMeshData) return meshStatus('Extract or reconstruct a mesh first (buttons above).');
    meshStatus(label + '…');
    await new Promise(r => setTimeout(r, 30));
    try {
      if (components.length) {
        cleanupHistory.push({ components: window.S.nifMeshComponents });
        const notes = [];
        const next = components.map(c => {
          const res = run(c);
          if (!res?.mesh?.triangles?.length) return c;
          if (res.note) notes.push(res.note);
          const m = compact(res.mesh), topology = FumocMeshExtractor.validateWatertight(m);
          return { ...c, vertices: m.vertices, triangles: m.triangles, colours: m.colours, watertight: topology.watertight,
            diagnostics: { ...(c.diagnostics || {}), ...topology, n_boundary_edges: topology.openEdges, n_nonmanifold_edges: topology.nonManifoldEdges },
            provenance: { ...(c.provenance || {}), operation: label, previousOperation: c.provenance?.operation || null }, transformUndoVertices: null };
        });
        window.S.nifMeshComponents = normalizeMeshComponents(next);
        window.S.nifMesh = null;
        window.S.nifMeta = { ...(window.S.nifMeta || {}), mesh_components_edited: true };
        refreshCombinedMeshFromComponents();
        window.previewSolidMeshComponents?.(window.S.nifMeshComponents, { visible: true, opacity: 0.95 });
        renderMeshComponents(window.S.nifMeshComponents);
        meshStatus(`${label}: done on ${next.length} component(s). ${notes.slice(0, 3).join(' · ')}`);
      } else {
        cleanupHistory.push({ mesh: lastMeshData });
        const res = run(lastMeshData);
        if (!res?.mesh?.triangles?.length) return meshStatus(label + ': nothing to change.');
        lastMeshData = compact(res.mesh);
        refreshMeshAfterRepair(`${label}${res.note ? ' — ' + res.note : ''}.`);
      }
      if (cleanupHistory.length > 8) cleanupHistory.shift();
    } catch (e) { meshStatus(label + ' failed: ' + (e.message || e)); }
  };
  const sliderVal = (id) => Number(container.querySelector(id)?.value || 0);
  container.querySelector('#meshCleanSmooth')?.addEventListener('input', (e) => { container.querySelector('#meshSmoothVal').textContent = Math.round(e.target.value * 100) + '%'; });
  container.querySelector('#meshSimplify')?.addEventListener('input', (e) => { container.querySelector('#meshSimplifyVal').textContent = Math.round(e.target.value * 100) + '%'; });
  container.querySelector('#meshAutoClean')?.addEventListener('click', async () => {
    const { autoClean } = await import('./mesh-cleanup.js?v=20261203-even01');
    applyCleanup('Auto clean', (m) => { const r = autoClean(m, { smooth: sliderVal('#meshCleanSmooth') }); return { mesh: r.mesh, note: r.log.join(', ') }; });
  });
  container.querySelector('#meshEvenBtn')?.addEventListener('click', async () => {
    const { evenSurface } = await import('./mesh-cleanup.js?v=20261203-even01');
    applyCleanup('Even surface', (m) => { const r = evenSurface(m, { strength: sliderVal('#meshCleanSmooth') + 0.3 }); return { mesh: r.mesh, note: `edges kept, max move ${r.maxMove.toPrecision(2)}` }; });
  });
  container.querySelector('#meshSmoothBtn')?.addEventListener('click', async () => {
    const { smoothSurface } = await import('./mesh-cleanup.js?v=20261203-even01');
    applyCleanup('Smooth surface', (m) => { const r = smoothSurface(m, { strength: sliderVal('#meshCleanSmooth') }); return { mesh: r.mesh, note: `${r.iterations} passes` }; });
  });
  container.querySelector('#meshSpikesBtn')?.addEventListener('click', async () => {
    const { removeSpikes } = await import('./mesh-cleanup.js?v=20261203-even01');
    applyCleanup('Remove spikes', (m) => { const r = removeSpikes(m, { factor: 4 }); return { mesh: r.mesh, note: `${r.removedTriangles} stretched faces removed` }; });
  });
  container.querySelector('#meshTrimBtn')?.addEventListener('click', async () => {
    const { trimRaggedEdges } = await import('./mesh-cleanup.js?v=20261203-even01');
    applyCleanup('Trim frayed edge', (m) => { const r = trimRaggedEdges(m, { rings: 1 }); return { mesh: r.mesh, note: `${r.removedTriangles} edge faces trimmed` }; });
  });
  container.querySelector('#meshColoursBtn')?.addEventListener('click', async () => {
    const { evenColours } = await import('./mesh-cleanup.js?v=20261203-even01');
    applyCleanup('Even out colours', (m) => { const r = evenColours(m); return { mesh: r.mesh, note: `${r.changed.toLocaleString()} colour values evened` }; });
  });
  container.querySelector('#meshSimplifyBtn')?.addEventListener('click', async () => {
    const { simplify } = await import('./mesh-cleanup.js?v=20261203-even01');
    applyCleanup('Simplify', (m) => { const r = simplify(m, { ratio: sliderVal('#meshSimplify') }); return { mesh: r.mesh, note: `${r.before.toLocaleString()} → ${r.after.toLocaleString()} faces` }; });
  });
  window.FumocaMeshCleanup = { undo() {
    const last = cleanupHistory.pop(); if (!last) return false;
    if (last.components) { window.S.nifMeshComponents = last.components; refreshCombinedMeshFromComponents(); window.previewSolidMeshComponents?.(last.components, { visible: true, opacity: 0.95 }); renderMeshComponents(last.components); }
    else { lastMeshData = last.mesh; refreshMeshAfterRepair('Mesh clean-up undone.'); }
    return true;
  } };

  container.querySelector('#saveMeshBtn')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    if (!lastMeshData?.colours) return meshStatus('Extract a colored mesh first.');
    button.disabled = true;
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error('Sign in before saving a mesh to your library.');
      const parent = window._fumocaCurrentRecord || {};
      const blob = FumocMeshExtractor.exportPLY(lastMeshData, 'fumoca-mesh');
      const filePath = `${user.id}/${Date.now()}_solid_mesh.ply`;
      meshStatus('Uploading colored mesh to your library...');
      const { publicUrl, fileKey, error: uploadError } = await r2.from('nif-files').upload(filePath, blob, { contentType: 'model/x-ply' });
      if (uploadError || !fileKey || !publicUrl) throw new Error(uploadError?.message || 'Mesh upload did not return a file URL.');
      const { data: record, error: dbError } = await supabase.from('nif_files').insert([{
        user_id: user.id,
        title: `${parent.title || 'Scene'} - Solid mesh`,
        description: 'Colored solid mesh extracted in FUMOCA Studio.',
        vertical: parent.vertical || 'other',
        r2_key: fileKey,
        file_size: blob.size,
        thumbnail_url: parent.thumbnail_url || null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        meta: {
          source_type: 'direct_mesh',
          source_scene_id: parent.id || null,
          source_capture: parent.meta?.source_capture || null,
          nif_url: publicUrl,
          output_url: publicUrl,
          status: 'done',
          processing_stage: 'published',
          processing_progress: 100,
          mesh_stats: {
            vertices: lastMeshData.vertices.length / 3,
            triangles: lastMeshData.triangles.length / 3,
            watertight: lastMeshStats?.watertight ?? null,
            components: lastMeshStats?.components ?? null,
            resolution: lastMeshStats?.resolution ?? null,
            threshold: lastMeshStats?.threshold ?? null,
            sigma_scale: lastMeshStats?.sigmaScale ?? null,
            density_bridging: lastMeshStats?.densityBridging ?? null,
            smoothing: lastMeshStats?.smoothing ?? null,
          },
        },
      }]).select().single();
      if (dbError) throw dbError;
      meshStatus('Colored mesh saved to your library.');
      const status = container.querySelector('#meshPrintStatus');
      const link = document.createElement('a');
      link.href = `viewer.html?nifId=${encodeURIComponent(record.id)}`;
      link.textContent = ' Open saved mesh in viewer';
      link.style.cssText = 'display:inline-block;margin-left:6px;color:#58e8ff;text-decoration:underline';
      status?.append(link);
    } catch (err) {
      meshStatus(err.message || String(err));
      button.disabled = false;
    }
  });

  // The button saves the format picked in "Format", and says which.
  const syncDownloadLabel = () => { const b = container.querySelector('#printStlBtn'); const f = container.querySelector('#meshFormat')?.value || 'ply'; if (b) b.textContent = `Download ${f.toUpperCase()}`; };
  container.querySelector('#meshFormat')?.addEventListener('change', syncDownloadLabel); syncDownloadLabel();
  container.querySelector('#printStlBtn')?.addEventListener('click', () => {
    if (!lastMeshData && !lastMesh) return meshStatus('Build or extract a mesh first.');
    const want = container.querySelector('#meshFormat')?.value || lastMeshFormat;
    if (lastMeshData && (want !== lastMeshFormat || !lastMesh)) { lastMeshFormat = want; lastMesh = makeMeshBlob(); }
    const url = URL.createObjectURL(lastMesh);
    const a = document.createElement('a');
    a.href = url; a.download = `fumoca-mesh.${lastMeshFormat}`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    meshStatus(`${lastMeshFormat.toUpperCase()} download started.`);
  });

  container.querySelector('#printQueueBtn')?.addEventListener('click', async () => {
    const btn = container.querySelector('#printQueueBtn');
    btn.disabled = true;
    try {
      const jobId = await exportSelectionAsFigurine({
        title: window._fumocaCurrentRecord?.title || 'FUMOCA print export',
        preset: container.querySelector('#printPreset')?.value || 'product',
        heightMm: Number(height?.value || 120),
        onStatus: meshStatus,
      });
      meshStatus(`Print job ${jobId.slice(0, 8)} queued. Watching worker progress…`);
      pollPrintJob(jobId, (job) => {
        const terminal = ['complete','failed','needs_retry'].includes(job.status);
        meshStatus(`Print job ${String(job.status || 'queued')}: ${Number(job.progress || 0)}%${job.error_message ? ` — ${job.error_message}` : ''}`);
        if (terminal) {
          btn.disabled = false;
          if (job.status === 'complete' && job.meta?.stl_url) {
            const status = container.querySelector('#meshPrintStatus');
            const link = document.createElement('a');
            link.href = job.meta.stl_url;
            link.download = 'fumoca-print.stl';
            link.textContent = ' Download STL';
            link.style.cssText = 'display:inline-block;margin-left:6px;color:#58e8ff;text-decoration:underline';
            status?.append(link);
            if (job.meta.print_warning) status?.append(document.createTextNode(` ${job.meta.print_warning}`));
          }
        }
      });
    } catch (err) {
      meshStatus(err.message || String(err));
      btn.disabled = false;
    }
  });

}

if (typeof window !== 'undefined') {
  window.FUMOCA_StudioMeshPrint = { mountMeshPrintPanel };
}
