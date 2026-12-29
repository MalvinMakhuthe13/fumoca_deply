/**
 * Studio export encoders. Default quality path is binary Gaussian PLY with SH.
 * The 32-byte .splat path stays available and is labelled as lossy.
 */

export function splatColorAt(S, clamp, i) {
  const p = S.paintColors;
  return [0, 1, 2].map((c) => clamp(p?.[i * 3 + c] >= 0 ? p[i * 3 + c] : (S.colors?.[i * 3 + c] ?? 0.7), 0, 1));
}

export function rotationAt(S, i) {
  if (!S.rotation || i * 4 + 3 >= S.rotation.length) return [1, 0, 0, 0];
  const q = S.rotation.subarray(i * 4, i * 4 + 4);
  const len = Math.hypot(q[0], q[1], q[2], q[3]);
  return len > 1e-8 ? [q[0] / len, q[1] / len, q[2] / len, q[3] / len] : [1, 0, 0, 0];
}

export function encodeSplatRows(S, clamp, indices) {
  const rows = new Uint8Array(indices.length * 32);
  const view = new DataView(rows.buffer);
  indices.forEach((i, row) => {
    const o = row * 32;
    for (let c = 0; c < 3; c++) view.setFloat32(o + c * 4, S.positions[i * 3 + c], true);
    for (let c = 0; c < 3; c++) view.setFloat32(o + 12 + c * 4, Math.max(1e-6, S.scaleXYZ?.[i * 3 + c] || S.scale?.[i] || 0.01), true);
    const color = splatColorAt(S, clamp, i);
    for (let c = 0; c < 3; c++) rows[o + 24 + c] = Math.round(color[c] * 255);
    rows[o + 27] = Math.round(clamp(S.opacity?.[i] ?? 1, 0, 1) * 255);
    const q = rotationAt(S, i);
    for (let c = 0; c < 4; c++) rows[o + 28 + c] = Math.max(0, Math.min(255, Math.round(q[c] * 128 + 128)));
  });
  return rows;
}

export function fileScaleAt(S, i, c) {
  const cur = S.scaleXYZ?.[i * 3 + c] || S.scale?.[i] || 0.01, raw = S.scaleRawXYZ;
  if (raw && i * 3 + c < raw.length) {
    const r = raw[i * 3 + c];
    if (Number.isFinite(r) && r > 0 && Math.abs(Math.max(0.001, Math.min(0.4, r)) - cur) <= 1e-6 * Math.max(1, cur)) return r;
  }
  return cur;
}

export function encodeGaussianPlyBytes(S, clamp, indices) {
  const attributes = [...new Set([...(S.shAttributes || []), 'f_dc_0', 'f_dc_1', 'f_dc_2'])].sort((a, b) => {
    const ga = a.startsWith('f_dc_') ? 0 : 1, gb = b.startsWith('f_dc_') ? 0 : 1;
    return ga - gb || Number(a.split('_').pop()) - Number(b.split('_').pop());
  });
  const props = ['x', 'y', 'z', ...attributes, 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const header = new TextEncoder().encode(['ply', 'format binary_little_endian 1.0', `element vertex ${indices.length}`,
    ...props.map((p) => `property float ${p}`), 'end_header', ''].join('\n'));
  const stride = props.length * 4;
  const out = new Uint8Array(header.length + indices.length * stride);
  out.set(header);
  const dv = new DataView(out.buffer, header.length);
  const shIndex = new Map((S.shAttributes || []).map((attr, j) => [attr, j]));
  const shC0 = 0.28209479177387814;
  let row = 0;
  for (const i of indices) {
    const color = splatColorAt(S, clamp, i);
    const painted = [0, 1, 2].some((c) => S.paintColors?.[i * 3 + c] >= 0);
    const coeff = attributes.map((attr) => {
      if (painted && attr.startsWith('f_rest_')) return 0;
      const j = shIndex.get(attr);
      if (!painted && j !== undefined && S.shCoefficients) return S.shCoefficients[attr]?.[i] ?? S.shCoefficients[i * S.shAttributes.length + j] ?? 0;
      const c = attr === 'f_dc_0' ? 0 : attr === 'f_dc_1' ? 1 : attr === 'f_dc_2' ? 2 : -1;
      return c >= 0 ? (color[c] - 0.5) / shC0 : 0;
    });
    const alpha = clamp(S.opacity?.[i] ?? 1, 0.0001, 0.9999);
    const scale = [0, 1, 2].map((c) => Math.log(Math.max(1e-7, fileScaleAt(S, i, c))));
    const values = [S.positions[i * 3], S.positions[i * 3 + 1], S.positions[i * 3 + 2], ...coeff,
      Math.log(alpha / (1 - alpha)), ...scale, ...rotationAt(S, i)];
    const o = row * stride;
    for (let k = 0; k < values.length; k++) dv.setFloat32(o + k * 4, Number.isFinite(values[k]) ? values[k] : 0, true);
    row++;
  }
  return out;
}

export const SPLAT_QUALITY_NOTE = 'Export .splat drops view-dependent colour (SH) and quantises colour and rotation to 8 bits. Prefer PLY or SPZ for a lossless copy.';
