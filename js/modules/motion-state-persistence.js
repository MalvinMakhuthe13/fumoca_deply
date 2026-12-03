/**
 * FUMOCA Motion-state persistence (pure)
 * ════════════════════════════════════════════════════════════════════════════
 * Dependency-free helpers for routing motion-state saves to the correct table.
 * Safe for Node's standard ESM test runner: no R2, Supabase SDK, browser
 * globals, CDN modules, or other external imports.
 */

/**
 * Resolve the persistence contract from an explicitly tagged asset or its
 * canonical row shape. Unknown records fail closed rather than guessing.
 *
 * Classification order:
 * 1. Explicit kind markers: _assetKind / assetKind / asset_kind ('nif' | 'legacy')
 * 2. NIF schema signals: own property `r2_key` or `meta`
 * 3. Legacy schema signals: own properties `metadata` and `splat_url`
 * 4. Otherwise null (fail closed)
 */
export function resolveMotionStateAssetKind(record) {
  const explicit = String(record?._assetKind || record?.assetKind || record?.asset_kind || '').toLowerCase();
  if (explicit === 'nif' || explicit === 'legacy') return explicit;
  if (record && (Object.prototype.hasOwnProperty.call(record, 'r2_key') ||
      Object.prototype.hasOwnProperty.call(record, 'meta'))) return 'nif';
  if (record && Object.prototype.hasOwnProperty.call(record, 'metadata') &&
      Object.prototype.hasOwnProperty.call(record, 'splat_url')) return 'legacy';
  return null;
}

/**
 * Persist motion states only to the table that owns the confirmed asset.
 * A failed NIF write is terminal; it must never fall through to the legacy table.
 * Local record metadata is updated only after a successful database write.
 *
 * @param {object} record - Asset row (mutated only on success)
 * @param {Array} states - Motion state list to store under motion_states
 * @param {{ from: Function }} sb - Supabase-like client (injected by caller)
 * @param {{ key?: string }} [options] - meta field to write. Motion States
 *   ("moments") use motion_states; the Camera Director uses camera_states so
 *   the two features can never overwrite each other's lists.
 * @returns {Promise<{ assetKind: string, assetId: string }>}
 */
export async function persistMotionStates(record, states, sb, options = {}) {
  const field = String(options.key || 'motion_states');
  if (!/^[a-z_]{1,40}$/.test(field)) throw new Error('Motion-state persistence refused: invalid meta field.');
  if (!record?.id) throw new Error('Motion-state persistence requires an asset id.');
  if (!sb || typeof sb.from !== 'function') {
    throw new Error('Motion-state persistence is unavailable: Supabase client is missing.');
  }

  const assetKind = resolveMotionStateAssetKind(record);
  if (!assetKind) {
    throw new Error('Motion-state persistence refused: asset type is not explicitly identifiable.');
  }

  let sourceMeta = assetKind === 'nif' ? record.meta : record.metadata;
  if (assetKind === 'nif') {
    // Merge into the row's latest meta, never a copy the page loaded earlier:
    // poster, Present settings or a Spark companion saved elsewhere since
    // Studio opened must survive a camera-path save.
    const { data: latest, error: readError } = await sb.from('nif_files')
      .select('meta').eq('id', record.id).maybeSingle();
    if (readError) {
      throw new Error(`NIF motion-state persistence failed: ${readError.message || String(readError)}`);
    }
    if (!latest) {
      throw new Error(`NIF motion-state persistence failed: no nif_files row is readable for asset ${record.id}.`);
    }
    sourceMeta = latest.meta;
  }
  const currentMeta = {
    ...(sourceMeta && typeof sourceMeta === 'object' && !Array.isArray(sourceMeta) ? sourceMeta : {}),
    [field]: states.map(state => ({ ...state })),
  };

  if (assetKind === 'nif') {
    const { data, error } = await sb.from('nif_files')
      .update({ meta: currentMeta }).eq('id', record.id).select('id').maybeSingle();
    if (error) {
      throw new Error(`NIF motion-state persistence failed: ${error.message || String(error)}`);
    }
    if (!data?.id) {
      throw new Error(`NIF motion-state persistence failed: no nif_files row was updated for asset ${record.id}.`);
    }
    record.meta = currentMeta;
    return { assetKind, assetId: data.id };
  }

  // Confirmed legacy only — never reached for NIF records.
  const { data, error } = await sb.from('splats')
    .update({ metadata: currentMeta }).eq('id', record.id).select('id').maybeSingle();
  if (error) {
    throw new Error(`Legacy motion-state persistence failed: ${error.message || String(error)}`);
  }
  if (!data?.id) {
    throw new Error(`Legacy motion-state persistence failed: no splats row was updated for asset ${record.id}.`);
  }
  record.metadata = currentMeta;
  return { assetKind, assetId: data.id };
}
