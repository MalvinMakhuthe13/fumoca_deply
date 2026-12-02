import r2 from '../r2Client.js';
import { encodeNif } from './nif-format.js';
import { FOUNDER_GATE_ENABLED } from './founder-gate.js?v=20261203-off01';
import { inspectGaussianPly } from './gaussian-ply.js';
import { NIFReader, CHUNK, decodeGaussianAnimationChunk, encodeGaussianAnimationChunk } from '../../engine-next/format/NIFSpec.js';
import { remapGaussianAnimation } from './gaussian-animation-remap.js';
/**
 * FUMOCA Publish Engine v1
 * ══════════════════════════════════════════════════════
 * Handles the full publish flow:
 *   1. Export edited splat as a genuine .nif file (NIFSpec KEYFRAME_GEO chunk —
 *      no .fumoc wrapping, no bare .splat/.ply)
 *   2. Upload to Cloudflare R2
 *   3. Update splat record (edit_completed, visibility, etc.)
 *   4. Redirect to feed card or share sheet
 * ══════════════════════════════════════════════════════
 */

const FumocaPublish = (() => {

  // ── Fetch + decode the file currently open in the editor, so we can carry
  // its vertical and non-geometry chunks (CAMERAS/DEPTH/ALPHA/LAYER/MESH/
  // PRINT/etc.) forward into the re-encoded file. Previously _buildNifBlob
  // rebuilt the .nif from only positions/colors/opacities, which meant every
  // edit+publish silently threw away cameras, depth maps, meshes, the
  // print-ready STL, and reset vertical to 'generic' — regardless of what
  // the capture actually was (automotive/property/fashion/etc). Falls back
  // to {vertical:'generic', passthroughChunks:[]} if there's no original
  // .nif to read from (e.g. brand-new upload, not an edit of an existing one).
  async function _loadOriginalForPassthrough() {
    const url = window._fumocaNifUrl || new URLSearchParams(location.search).get('file');
    let vertical = 'generic';
    let passthroughChunks = [];

    if (url && /\.nif(\?|$)/i.test(url)) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        const reader = new NIFReader(buf);
        const animationChunk = reader.getChunk(CHUNK.GAUSSIAN_ANIMATION);
        passthroughChunks = reader.chunks.filter(c =>
          c.type !== CHUNK.KEYFRAME_GEO && c.type !== CHUNK.META &&
          c.type !== CHUNK.THUMBNAIL && c.type !== CHUNK.GAUSSIAN_ANIMATION);
        vertical = reader.header?.vertical || 'generic';

        // KEYFRAME_GEO is compacted to live splats below. Keep the native
        // animation chunk aligned with that exact order by filtering stable
        // IDs and their tracks; never leave a chunk pointing at deleted rows.
        if (animationChunk) {
          try {
            const animation = await decodeGaussianAnimationChunk(animationChunk);
            const aliveIndices = [];
            for (let i = 0; i < (window.S?.alive?.length || 0); i++) {
              if (window.S.alive[i]) aliveIndices.push(i);
            }
            const remapped = remapGaussianAnimation(animation, aliveIndices, window.S.alive.length);
            passthroughChunks.push(encodeGaussianAnimationChunk(remapped));
            console.info('[Publish] Gaussian animation remapped to live splats:', {
              before: animation.gaussianIds.length,
              after: remapped.gaussianIds.length,
              tracks: remapped.tracks.length,
            });
          } catch (animationError) {
            console.error('[Publish] Could not safely remap native Gaussian animation:', animationError);
            const stop = new Error('Publish stopped: the native Gaussian animation could not be safely matched to the edited splats. No asset was uploaded. Reopen the original NIF and review the animation before publishing.');
            stop.code = 'FUMOCA_ANIMATION_REMAP_FAILED';
            throw stop;
          }
        }
      } catch (e) {
        if (e?.code === 'FUMOCA_ANIMATION_REMAP_FAILED') throw e;
        console.warn('[Publish] Could not read original .nif for passthrough — proceeding without it:', e.message);
      }
    }

    // A hinge/slide authored this session via NIFHingeAuthorPanel lives only
    // in memory until now — the fetch above reads whatever PHYSICS chunk is
    // still on disk, which doesn't have it yet. Splice the in-session one in
    // so it actually gets persisted on this publish, instead of silently
    // vanishing the moment the tab closes.
    if (window._fumocaAuthoredPhysicsChunk) {
      passthroughChunks = passthroughChunks.filter(c => c.type !== CHUNK.PHYSICS);
      passthroughChunks.push(window._fumocaAuthoredPhysicsChunk);
    }

    // Same fix for MeshEngine.calibrateScale() — see mesh-engine.js. Without
    // this, a manual in-editor scale correction never reaches the exported
    // file, so the passed-through CALIBRATION chunk stays stale relative to
    // the mesh geometry it now describes.
    if (window._fumocaEditorCalibrationChunk) {
      passthroughChunks = passthroughChunks.filter(c => c.type !== CHUNK.CALIBRATION);
      passthroughChunks.push(window._fumocaEditorCalibrationChunk);
    }

    return { vertical, passthroughChunks };
  }

  // ── Collect current edit state, encode as a real .nif ─────────────────────
  async function _buildNifBlob({ title, description, reviewVideo, skipLiveReview } = {}) {
    const S = window.S;
    if (!S?.alive) throw new Error('No splat loaded');

    const meta = { title: title || S.fileName || 'Untitled', description: description || '' };
    if (reviewVideo?.url) meta.reviewVideo = reviewVideo;
    const { vertical, passthroughChunks } = await _loadOriginalForPassthrough();

    // PLY source. A gaussian PLY already has per-point size and rotation in
    // the editor. Keep those. Only a plain point cloud gets one shared size.
    if (S.fileType === 'ply') {
      const alive = [];
      for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) alive.push(i);
      const positions   = new Float32Array(alive.length * 3);
      const colors01    = new Float32Array(alive.length * 3);
      const opacities01 = new Float32Array(alive.length);
      const scalesLinear = S.scaleXYZ ? new Float32Array(alive.length * 3) : null;
      const quats = S.rotation ? new Float32Array(alive.length * 4) : null;
      alive.forEach((i, row) => {
        const pc = S.paintColors;
        const r = pc && pc[i*3]   >= 0 ? pc[i*3]   : S.colors[i*3];
        const g = pc && pc[i*3+1] >= 0 ? pc[i*3+1] : S.colors[i*3+1];
        const b = pc && pc[i*3+2] >= 0 ? pc[i*3+2] : S.colors[i*3+2];
        positions[row*3]   = S.positions[i*3];
        positions[row*3+1] = S.positions[i*3+1];
        positions[row*3+2] = S.positions[i*3+2];
        colors01[row*3]   = r; colors01[row*3+1] = g; colors01[row*3+2] = b;
        opacities01[row]  = S.opacity[i];
        const fallback = S.scale?.[i] || 0.01;
        if (scalesLinear) {
          scalesLinear[row*3]   = S.scaleXYZ[i*3]   || fallback;
          scalesLinear[row*3+1] = S.scaleXYZ[i*3+1] || fallback;
          scalesLinear[row*3+2] = S.scaleXYZ[i*3+2] || fallback;
        }
        if (quats) {
          quats[row*4]   = S.rotation[i*4]   ?? 1;
          quats[row*4+1] = S.rotation[i*4+1] ?? 0;
          quats[row*4+2] = S.rotation[i*4+2] ?? 0;
          quats[row*4+3] = S.rotation[i*4+3] ?? 0;
        }
      });
      const buf = encodeNif({ positions, colors01, opacities01, scalesLinear, quats, meta, vertical, passthroughChunks, skipLiveReview: !!skipLiveReview });
      return new Blob([buf], { type: 'application/octet-stream' });
    }

    // Legacy .splat source. Encode the live editor arrays, not the original
    // packed sourceBuffer: transforms, painting, opacity/scale/rotation edits
    // are held in S and are not reflected in sourceBuffer. Repacking the raw
    // rows here silently discarded those edits on every publish.
    if (!S.positions?.length || !S.colors?.length) throw new Error('No editable Gaussian arrays are available');
    const alive = [];
    for (let i = 0; i < S.alive.length; i++) if (S.alive[i]) alive.push(i);
    const positions = new Float32Array(alive.length * 3);
    const colors01 = new Float32Array(alive.length * 3);
    const opacities01 = new Float32Array(alive.length);
    const scalesLinear = S.scaleXYZ ? new Float32Array(alive.length * 3) : null;
    const quats = S.rotation ? new Float32Array(alive.length * 4) : null;
    alive.forEach((i, row) => {
      const pc = S.paintColors;
      const r = pc && pc[i * 3] >= 0 ? pc[i * 3] : S.colors[i * 3];
      const g = pc && pc[i * 3 + 1] >= 0 ? pc[i * 3 + 1] : S.colors[i * 3 + 1];
      const b = pc && pc[i * 3 + 2] >= 0 ? pc[i * 3 + 2] : S.colors[i * 3 + 2];
      positions[row * 3] = S.positions[i * 3];
      positions[row * 3 + 1] = S.positions[i * 3 + 1];
      positions[row * 3 + 2] = S.positions[i * 3 + 2];
      colors01[row * 3] = r; colors01[row * 3 + 1] = g; colors01[row * 3 + 2] = b;
      opacities01[row] = S.opacity?.[i] ?? 1;
      const fallback = S.scale?.[i] || 0.01;
      if (scalesLinear) {
        scalesLinear[row * 3] = S.scaleXYZ[i * 3] || fallback;
        scalesLinear[row * 3 + 1] = S.scaleXYZ[i * 3 + 1] || fallback;
        scalesLinear[row * 3 + 2] = S.scaleXYZ[i * 3 + 2] || fallback;
      }
      if (quats) {
        quats[row * 4] = S.rotation[i * 4] ?? 1;
        quats[row * 4 + 1] = S.rotation[i * 4 + 1] ?? 0;
        quats[row * 4 + 2] = S.rotation[i * 4 + 2] ?? 0;
        quats[row * 4 + 3] = S.rotation[i * 4 + 3] ?? 0;
      }
    });
    const buf = encodeNif({ positions, colors01, opacities01, scalesLinear, quats, meta, vertical, passthroughChunks, skipLiveReview: !!skipLiveReview });
    return new Blob([buf], { type: 'application/octet-stream' });
  }

  // ── Main publish function ─────────────────────────────
  async function publish({ title, description, visibility = 'public', includeReview = false, onProgress } = {}) {
    // Try every possible location for the Supabase client
    let sb = window._fumocaSupabase || window.supabase;
    if (!sb) {
      try {
        const mod = await import('../supabaseClient.js');
        sb = mod.supabase;
        window._fumocaSupabase = sb;
      } catch(e) { /* config missing — will throw below with a helpful message */ }
    }
    const S = window.S;
    let rec = window._fumocaCurrentRecord || null;
    const liveRecord = rec;

    if (!sb) throw new Error(
      'Supabase not connected — make sure config.js is loaded before edit.html modules. ' +
      'Check that window.FUMOCA_CONFIG is set with your supabaseUrl and supabaseAnonKey.'
    );
    if (!S?.alive) throw new Error('No splat loaded in editor');

    // Publishing always creates or updates a real NIF asset. Local .splat/.ply
    // sessions are supported: they receive a new nif_files row after conversion.
    const { data: authData, error: authError } = await sb.auth.getUser();
    const user = authData?.user;
    if (authError || !user?.id) throw new Error('Sign in before publishing this asset.');
    await assertFounderPublish(sb, user);
    // Never trust an editor URL parameter or an in-memory record as proof
    // of ownership. Resolve the candidate against nif_files before preparing
    // or uploading any bytes. If it is not an asset owned by this user, treat
    // this as a new publish rather than attempting an update that will fail
    // only after storage has already been written.
    const candidateId = rec?.id || new URLSearchParams(location.search).get('splatId') || null;
    let splatId = null;
    if (candidateId) {
      const { data: ownedRecord, error: ownershipLookupError } = await sb
        .from('nif_files')
        .select('id,user_id,meta,title')
        .eq('id', candidateId)
        .eq('user_id', user.id)
        .maybeSingle();
      if (ownershipLookupError) {
        throw new Error('Could not verify ownership of the saved NIF asset: ' + ownershipLookupError.message);
      }
      if (ownedRecord?.id) {
        splatId = ownedRecord.id;
        rec = ownedRecord;
      } else {
        console.warn('[Publish] Editor asset ID is not owned by the signed-in user; publishing as a new NIF asset instead.');
        rec = null;
      }
    }
    const aliveCount = Array.from(S.alive).filter(Boolean).length;

    onProgress?.(includeReview ? 'Uploading review video…' : 'Publishing without video…', 8);
    let review = null;
    if (includeReview) {
      const hasLocalReview = !!(window._fumocaReviewFile || (window.FumocaReviewVideo?.getSrc?.() || '').startsWith('blob:'));
      try {
        review = await window.FumocaReviewVideo?.ensurePublic?.();
      } catch (err) {
        console.warn('[Publish] review video upload failed', err);
        if (hasLocalReview) throw new Error('Review video did not upload. Keep this tab open and publish again.');
      }
      if (!review) review = window.FumocaReviewVideo?.meta?.() || null;
      if (!review?.url) throw new Error('Choose With video only after uploading a review, or publish Without video.');
      review = { ...review, include: true };
      console.info('[Publish] review video attached', review.url);
    }
    try { window.dispatchEvent(new CustomEvent('fumoca:beforePublish')); } catch (_) {}
    onProgress?.('Preparing splat…', 12);
    const blob = await _buildNifBlob({ title, description, reviewVideo: includeReview ? review : null, skipLiveReview: !includeReview });
    onProgress?.('Uploading…', 20);

    // 2. Upload to storage
    const timestamp = Date.now();
    // Path: {splatId}/edited_{ts}.nif — under the real R2 'nif-files' bucket
    // (comment previously said "splat-files", a pre-R2-migration bucket name
    // that doesn't exist — the actual .from('nif-files') call below was
    // already correct, just the comment was stale).
    // All new browser-created objects live under the authenticated user's
    // namespace so the R2 Worker can enforce per-user deletion safely.
    const assetPath = `${user.id}/${splatId || 'new'}`;
    const path = `${assetPath}/edited_${timestamp}.nif`;

    // Upload only after every required companion has been prepared successfully.
    // A Gaussian PLY must publish its edited full-fidelity companion. Do not
    // silently publish a degraded NIF-only result and tell the user it succeeded.
    let viewPlyKey = null;
    let sourcePlyBytes = window.S?.gaussianSourceBytes || window._fumocaLastGaussianBytes || null;
    const sourceName = String(window.S?.fileName || '').toLowerCase();
    const isGaussianPly = !!window.S?.isGaussianPly;
    const isLegacySplat = window.S?.fileType === 'splat' || sourceName.endsWith('.splat');

    if (isGaussianPly) {
      if (!window.FumocaSparkGaussian?.isEnabled?.()) {
        throw new Error('High-fidelity publish stopped: Spark is not active for this Gaussian PLY. Reopen the Gaussian in Studio, enable the Spark renderer, then publish again. No new NIF record was registered.');
      }
      try {
        sourcePlyBytes = window.FumocaSparkGaussian.exportEditedBytes(window.S);
        if (!(sourcePlyBytes instanceof Uint8Array) || !sourcePlyBytes.byteLength) {
          throw new Error('Spark returned an empty Gaussian export.');
        }
        console.info('[Publish] Edited full-fidelity Gaussian PLY ready for Spark viewer:', sourcePlyBytes.byteLength, 'bytes');
      } catch (err) {
        console.error('[Publish] Edited Gaussian export failed; refusing a degraded publish:', err);
        throw new Error('High-fidelity publish stopped because the edited Gaussian PLY could not be exported. Nothing was registered; reload the editor and try again.');
      }
    } else if (isLegacySplat) {
      // Legacy .splat files are editable/renderable in Spark but cannot be
      // round-tripped by Spark's binary-PLY editor bridge. Encode the live
      // Studio arrays (including deletions and edits) as a Gaussian PLY.
      try {
        sourcePlyBytes = await window.exportGaussianPlyForPublish?.();
        if (!(sourcePlyBytes instanceof Uint8Array) || !sourcePlyBytes.byteLength) {
          throw new Error('Studio did not return a valid Gaussian PLY companion.');
        }
        console.info('[Publish] Converted edited .splat state to Spark Gaussian PLY:', sourcePlyBytes.byteLength, 'bytes');
      } catch (err) {
        console.error('[Publish] .splat companion conversion failed; refusing a degraded publish:', err);
        throw new Error('High-fidelity publish stopped because the edited .splat could not be converted to a Spark companion. Nothing was registered; reload the editor and try again.');
      }
    }

    // Only genuine Gaussian PLY companions belong at view_ply_r2_key. A
    // generic point/mesh PLY is not a Gaussian PLY and must use the NIF path.
    if (sourcePlyBytes && (isGaussianPly || isLegacySplat)) {
      // Never store anything but a real Gaussian PLY at view_*.ply. Older
      // builds uploaded raw .splat rows here, which Spark cannot open.
      const companionCheck = inspectGaussianPly(sourcePlyBytes);
      if (!companionCheck.ok) {
        console.error('[Publish] Spark companion failed validation; refusing a degraded publish:', companionCheck.reason);
        throw new Error('High-fidelity publish stopped: the Spark companion is not a valid Gaussian PLY (' + companionCheck.reason + ') Nothing was uploaded or registered.');
      }
      const viewPath = `${assetPath}/view_${timestamp}.ply`;
      const viewBlob = new Blob([sourcePlyBytes], { type: 'application/octet-stream' });
      const { fileKey: companionKey, error: companionError } = await r2
        .from('nif-files')
        .upload(viewPath, viewBlob, { contentType: 'application/octet-stream' });
      if (companionError || !companionKey) {
        console.error('[Publish] Companion PLY upload failed; refusing a degraded publish:', companionError?.message || 'no key returned');
        throw new Error('High-fidelity publish stopped: the Spark companion PLY could not be uploaded. No NIF was uploaded and no new asset record was registered. Please retry.');
      }
      viewPlyKey = companionKey;
      console.info('[Publish] Spark companion PLY uploaded:', viewPlyKey);
    } else {
      console.info('[Publish] No Gaussian PLY companion required; publishing compatible NIF.');
    }


    // Upload the converted NIF after its optional high-fidelity companion.
    // This avoids leaving an orphan NIF behind when Gaussian export/upload fails.
    const { publicUrl, fileKey, error: uploadError } = await r2
      .from('nif-files')
      .upload(path, blob, { contentType: 'application/octet-stream' });
    if (uploadError || !fileKey) {
      // If the Gaussian companion was uploaded first, remove it when the
      // primary NIF upload fails. A companion without a registered NIF cannot
      // be opened by the viewer and would otherwise become orphaned storage.
      if (viewPlyKey) {
        try {
          const cleanup = await r2.from('nif-files').remove([viewPlyKey]);
          if (cleanup.error) console.warn('[Publish] Could not clean up companion after NIF upload failure:', cleanup.error);
        } catch (cleanupError) {
          console.warn('[Publish] Could not clean up companion after NIF upload failure:', cleanupError);
        }
      }
      throw new Error('NIF upload failed: ' + (uploadError?.message || 'storage returned no file key') +
        (viewPlyKey ? ' The companion upload was also rolled back where possible.' : ''));
    }

    onProgress?.('Registering…', 70);

    // 4. Update or create the DB record — against nif_files, the real, live
    // table (confirmed against production; `splats` does not exist there).
    // r2_key stores the storage key, not a public URL — the same convention
    // reconstruction_jobs/pipeline.py already uses.
    const payload = {
      r2_key: fileKey,
      is_public: visibility === 'public',
      gaussian_count: aliveCount,
      updated_at: new Date().toISOString(),
    };
    if (title) payload.title = title;
    if (description) payload.description = description;
    if (includeReview && review?.url) {
      payload.meta = { ...(rec?.meta || rec?.metadata || {}), includeReview: true, reviewVideo: { ...review, include: true } };
    } else {
      const cleaned = { ...(rec?.meta || rec?.metadata || {}) };
      delete cleaned.reviewVideo;
      cleaned.includeReview = false;
      payload.meta = cleaned;
    }
    if (viewPlyKey) {
      payload.meta = {
        ...(payload.meta || rec?.meta || rec?.metadata || {}),
        view_ply_r2_key: viewPlyKey,
        viewer_engine: 'spark',
        published_from: 'studio_gaussian',
      };
    } else {
      // If an existing Gaussian asset is republished as a non-Gaussian
      // source, do not leave its previous companion pointer behind. The
      // viewer would otherwise keep rendering stale geometry from the old
      // upload while the NIF record points at the newly published content.
      payload.meta = { ...(payload.meta || rec?.meta || rec?.metadata || {}) };
      delete payload.meta.view_ply_r2_key;
      delete payload.meta.viewer_engine;
      delete payload.meta.published_from;
    }
    // Studio's Present settings (lighting, view, moving parts, guides, linked
    // insides, poster, platform…) live on the open record / in memory. `rec`
    // above is the stored row, so without this they were never published and
    // only showed in the browser that made them.
    const livePresent = window.__FUMOCA_PRESENT__ || liveRecord?.meta?.present || null;
    if (livePresent && typeof livePresent === 'object') {
      payload.meta = { ...(payload.meta || {}), present: livePresent };
    }
    const timeline = window.FumocaMaster?.serialize?.();
    if (timeline?.objects?.length) {
      payload.meta = { ...(payload.meta || {}), anim_timeline: timeline, has_4d: true };
    }

    let finalId = splatId;
    let previousViewPlyKey = null;
    try {
      if (payload.meta?.reviewVideo) payload.meta.reviewVideo.boundId = splatId || null;
      if (splatId) {
      // Keep meta saved elsewhere since Studio opened (another tab, the
      // viewer's variants/processing queue): start from the latest meta and
      // overlay what this publish sets.
      const { data: latestRow } = await sb.from('nif_files').select('meta').eq('id', splatId).eq('user_id', user.id).maybeSingle();
      previousViewPlyKey = latestRow?.meta?.view_ply_r2_key || rec?.meta?.view_ply_r2_key || null;
      if (latestRow?.meta && typeof latestRow.meta === 'object' && payload.meta) {
        payload.meta = { ...latestRow.meta, ...payload.meta };
      }
      // The latest-row merge above deliberately preserves unrelated metadata,
      // but must not resurrect a Spark companion from the previous version.
      if (!viewPlyKey && payload.meta) {
        delete payload.meta.view_ply_r2_key;
        delete payload.meta.viewer_engine;
        delete payload.meta.published_from;
      }
      const { data: updated, error } = await sb.from('nif_files')
        .update(payload).eq('id', splatId).eq('user_id', user.id).select('id').maybeSingle();
      if (error) throw new Error('The NIF was uploaded, but its asset record could not be updated: ' + error.message);
      if (!updated?.id) throw new Error('The NIF was uploaded, but no owned asset record was updated. Open the asset from your account and retry.');
      finalId = updated.id;
      if (previousViewPlyKey && previousViewPlyKey !== viewPlyKey) {
        try {
          const cleanup = await r2.from('nif-files').remove([previousViewPlyKey]);
          if (cleanup.error) console.warn('[Publish] Previous Spark companion is no longer referenced but could not be removed:', cleanup.error);
        } catch (cleanupError) {
          console.warn('[Publish] Previous Spark companion is no longer referenced but could not be removed:', cleanupError);
        }
      }
    } else {
      const { data: newRec, error } = await sb.from('nif_files').insert({
        ...payload,
        user_id: user.id,
        title: title || S.fileName || 'Untitled Splat',
        created_at: new Date().toISOString(),
      }).select('id').single();
      if (error || !newRec?.id) throw new Error('The NIF was uploaded, but FUMOCA could not register the new asset: ' + (error?.message || 'no asset ID returned'));
      finalId = newRec.id;
      if (payload.meta?.reviewVideo) {
        payload.meta.reviewVideo.boundId = newRec.id;
        const { error: metaError } = await sb.from('nif_files').update({ meta: payload.meta }).eq('id', newRec.id).eq('user_id', user.id);
        if (metaError) console.warn('[Publish] Asset registered, but review-video binding metadata could not be refreshed:', metaError.message);
      }
      }
    } catch (registrationError) {
      // A failed DB write must not leave inaccessible NIF/PLY objects behind.
      const orphanKeys = [fileKey, viewPlyKey].filter(Boolean);
      if (orphanKeys.length) {
        try {
          const cleanup = await r2.from('nif-files').remove(orphanKeys);
          if (cleanup.error) console.warn('[Publish] Could not clean up unregistered uploads:', cleanup.error);
        } catch (cleanupError) {
          console.warn('[Publish] Could not clean up unregistered uploads:', cleanupError);
        }
      }
      throw registrationError;
    }

    // Make the newly published record available to poster cloud-save immediately.
    window._fumocaCurrentRecord = {
      ...(rec || {}), id: finalId, user_id: user.id, r2_key: fileKey,
      title: title || rec?.title || S.fileName || 'Untitled Splat',
      meta: payload.meta || {}, metadata: payload.meta || {},
    };
    onProgress?.('Published!', 100);

    return {
      success: true,
      splatId: finalId,
      publicUrl,
      gaussianCount: aliveCount,
      feedUrl: `feed.html`,
      viewerUrl: `viewer.html?nifId=${encodeURIComponent(finalId)}`,
    };
  }

  // ── Build the publish UI panel ────────────────────────
  function buildPublishPanel(containerId) {
    const el = document.getElementById(containerId);
    if (!el) return;

    el.innerHTML = `
      <div class="section">
        <div class="sec-head">
          <span class="sec-label">🚀 Publish to Fumoca</span>
        </div>
        <div class="sec-body">
          <div class="hint" style="margin-bottom:12px;">
            Turn this edited splat into a shareable, discoverable asset on the Fumoca feed.
          </div>

          <div class="ctrl-row" style="margin-bottom:6px;">
            <span class="ctrl-label">Title</span>
          </div>
          <input type="text" id="pubTitle" placeholder="Give your splat a name…"
            style="width:100%;padding:8px 10px;border-radius:8px;background:rgba(255,255,255,.06);
                   border:1px solid rgba(255,255,255,.12);color:#fff;font-size:13px;margin-bottom:8px;">

          <div class="ctrl-row" style="margin-bottom:6px;">
            <span class="ctrl-label">Visibility</span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:12px;" id="pubVisGrid">
            <button class="pub-vis-btn active" data-vis="public"
              onclick="document.querySelectorAll('.pub-vis-btn').forEach(b=>b.classList.remove('active'));this.classList.add('active');"
              style="padding:8px 4px;border-radius:8px;font-size:11px;font-weight:700;cursor:pointer;
                     background:rgba(200,255,0,.14);border:1px solid rgba(200,255,0,.4);color:#c8ff00;">🌍 Public</button>
            <button class="pub-vis-btn" data-vis="followers"
              onclick="document.querySelectorAll('.pub-vis-btn').forEach(b=>b.classList.remove('active'));this.classList.add('active');"
              style="padding:8px 4px;border-radius:8px;font-size:11px;font-weight:700;cursor:pointer;
                     background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);color:#ccc;">👥 Followers</button>
            <button class="pub-vis-btn" data-vis="private"
              onclick="document.querySelectorAll('.pub-vis-btn').forEach(b=>b.classList.remove('active'));this.classList.add('active');"
              style="padding:8px 4px;border-radius:8px;font-size:11px;font-weight:700;cursor:pointer;
                     background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);color:#ccc;">🔒 Private</button>
          </div>

          <div class="ctrl-row" style="margin-bottom:6px;">
            <span class="ctrl-label">Review video</span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:12px;" id="pubReviewGrid">
            <button type="button" class="pub-review-btn active" data-review="without"
              style="padding:8px 4px;border-radius:8px;font-size:11px;font-weight:700;cursor:pointer;background:rgba(200,255,0,.14);border:1px solid rgba(200,255,0,.4);color:#c8ff00;">Without video</button>
            <button type="button" class="pub-review-btn" data-review="with"
              style="padding:8px 4px;border-radius:8px;font-size:11px;font-weight:700;cursor:pointer;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);color:#ccc;">With video</button>
          </div>

          <div id="pubProgress" style="display:none;margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:4px;">
              <span id="pubProgressLabel">Preparing…</span>
              <span id="pubProgressPct">0%</span>
            </div>
            <div style="height:4px;border-radius:999px;background:rgba(255,255,255,.08);overflow:hidden;">
              <div id="pubProgressBar" style="height:100%;width:0;background:#c8ff00;transition:width .3s;"></div>
            </div>
          </div>

          <button id="pubBtn" onclick="window.FumocaPublish._handlePublishClick()"
            style="width:100%;padding:12px;border-radius:10px;font-weight:800;font-size:14px;cursor:pointer;
                   background:linear-gradient(135deg,#c8ff00,#80d400);color:#040508;border:none;
                   letter-spacing:.04em;transition:opacity .2s;">
            🚀 PUBLISH TO FUMOCA
          </button>

          <div id="pubResult" style="display:none;margin-top:10px;padding:10px;border-radius:8px;
               background:rgba(200,255,0,.08);border:1px solid rgba(200,255,0,.3);font-size:12px;"></div>
        </div>
      </div>`;
    el.querySelectorAll('.pub-review-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        el.querySelectorAll('.pub-review-btn').forEach((b) => {
          b.classList.remove('active');
          b.style.background = 'rgba(255,255,255,.05)';
          b.style.borderColor = 'rgba(255,255,255,.1)';
          b.style.color = '#ccc';
        });
        btn.classList.add('active');
        btn.style.background = 'rgba(200,255,0,.14)';
        btn.style.borderColor = 'rgba(200,255,0,.4)';
        btn.style.color = '#c8ff00';
      });
    });
  }

  // ── Handle the publish button click ──────────────────
  async function _handlePublishClick() {
    const btn = document.getElementById('pubBtn');
    const progress = document.getElementById('pubProgress');
    const result = document.getElementById('pubResult');
    const title = document.getElementById('pubTitle')?.value?.trim();
    const visBtn = document.querySelector('.pub-vis-btn.active');
    const visibility = visBtn?.dataset.vis || 'public';
    const includeReview = document.querySelector('.pub-review-btn.active')?.dataset.review === 'with';

    if (btn) { btn.disabled = true; btn.textContent = '⏳ Publishing…'; }
    if (progress) progress.style.display = 'block';
    if (result) result.style.display = 'none';

    try {
      const out = await publish({
        title,
        visibility,
        includeReview,
        onProgress: (label, pct) => {
          const lbl = document.getElementById('pubProgressLabel');
          const p = document.getElementById('pubProgressPct');
          const bar = document.getElementById('pubProgressBar');
          if (lbl) lbl.textContent = label;
          if (p) p.textContent = `${pct}%`;
          if (bar) bar.style.width = `${pct}%`;
        }
      });

      if (result) {
        result.style.display = 'block';
        result.innerHTML = `
          ✅ <strong>Published!</strong> ${(out.gaussianCount || 0).toLocaleString()} Gaussians live on Fumoca.<br>
          <a href="${out.feedUrl}" style="color:#c8ff00;text-decoration:none;font-weight:700;">→ View on Feed</a>
          &nbsp;·&nbsp;
          <a href="${out.viewerUrl}" style="color:#0ef;text-decoration:none;font-weight:700;">→ Open Viewer</a>`;
      }

      window.dispatchEvent(new CustomEvent('fumoca:splatPublished', { detail: out }));

    } catch (err) {
      if (result) {
        result.style.display = 'block';
        result.style.background = 'rgba(255,80,80,.08)';
        result.style.borderColor = 'rgba(255,80,80,.3)';
        result.innerHTML = `⚠️ Publish failed: ${err.message}`;
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🚀 PUBLISH TO FUMOCA'; }
      if (progress) setTimeout(() => { progress.style.display = 'none'; }, 2000);
    }
  }

  async function assertFounderPublish(sb, user) {
    // Founder restrictions are off by owner decision; see founder-gate.js.
    if (!FOUNDER_GATE_ENABLED) return { via: 'gate_disabled', userId: user?.id || null };
    const worker = String(window.FUMOCA_RUNTIME_CONFIG?.r2WorkerUrl || window.FUMOCA_CONFIG?.r2WorkerUrl || '').replace(/\/$/, '');
    const { data: sessionData } = await sb.auth.getSession();
    const token = sessionData?.session?.access_token;
    if (worker && token) {
      const res = await fetch(worker + '/founder/me', { headers: { Authorization: 'Bearer ' + token } });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.ok === false) {
        throw new Error('Publish stopped: server founder check refused (' + (body.reason || ('HTTP ' + res.status)) + '). Nothing was uploaded.');
      }
      return { via: 'canPublish', userId: user.id };
    }
    const local = await window.FumocaFounderGate?.isFounder?.();
    if (!local?.ok) {
      throw new Error('Publish stopped: founder check failed (' + (local?.reason || 'no gate') + '). Nothing was uploaded.');
    }
    return { via: 'client-allowlist', userId: user.id };
  }

  return { publish, buildPublishPanel, _handlePublishClick, assertFounderPublish };
})();

window.FumocaPublish = FumocaPublish;
export default FumocaPublish;
