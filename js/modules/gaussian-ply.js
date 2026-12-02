/**
 * Gaussian PLY companion helpers (no DOM, no GPU — safe in Node tests).
 *
 * inspectGaussianPly(bytes)  → validates a Spark companion before it is
 *   uploaded or handed to Spark. Older publishes stored raw 32-byte .splat
 *   rows under a view_*.ply key; Spark rejects those with "Invalid PLY file".
 * nifGaussiansToPly(gaussians) → rebuilds a standard binary 3DGS PLY from the
 *   canonical NIF arrays (14 floats per splat) without changing opacity,
 *   colour, scale or rotation. Opacity and scale are copied as stored
 *   (logit / log), so the round trip is exact for those fields.
 */

export const SH_C0 = 0.28209479177387814;
const NIF_FLOATS = 14;
export const GAUSSIAN_PLY_REQUIRED = Object.freeze([
  'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
  'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
]);
const TYPE_SIZE = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };

function asBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  return null;
}

/**
 * @returns {{ok:boolean, reason?:string, kind?:string, vertexCount?:number,
 *   properties?:string[], stride?:number, headerBytes?:number, format?:string}}
 */
export function inspectGaussianPly(input) {
  const bytes = asBytes(input);
  if (!bytes || bytes.byteLength < 16) return { ok: false, kind: 'empty', reason: 'Companion is empty.' };
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
  if (magic !== 'ply' || (bytes[3] !== 0x0a && bytes[3] !== 0x0d)) {
    // A raw antimatter15 .splat is exactly 32 bytes per splat with no header.
    const looksSplat = bytes.byteLength % 32 === 0;
    return {
      ok: false,
      kind: looksSplat ? 'raw-splat' : 'not-ply',
      reason: looksSplat
        ? `Companion has no PLY header; it looks like raw .splat rows (${bytes.byteLength / 32} × 32 bytes).`
        : 'Companion has no PLY header.',
    };
  }
  const scan = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 65536)));
  const marker = scan.search(/end_header\r?\n/);
  if (marker < 0) return { ok: false, kind: 'bad-header', reason: 'PLY header has no end_header line.' };
  const headerBytes = marker + scan.slice(marker).match(/end_header\r?\n/)[0].length;
  const lines = scan.slice(0, marker).split(/\r?\n/);
  const format = (lines.find(l => l.startsWith('format ')) || '').split(/\s+/)[1] || '';
  if (format !== 'binary_little_endian') {
    return { ok: false, kind: 'bad-format', format, reason: `Spark companions must be binary_little_endian (got "${format || 'none'}").` };
  }
  let vertexCount = null, inVertex = false, stride = 0, sawOtherElementFirst = false;
  const properties = [];
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'element') {
      if (parts[1] === 'vertex') { inVertex = true; vertexCount = Number(parts[2]); }
      else { if (vertexCount === null) sawOtherElementFirst = true; inVertex = false; }
    } else if (parts[0] === 'property' && inVertex) {
      if (parts[1] === 'list') return { ok: false, kind: 'bad-header', reason: 'Vertex list properties are not Gaussian attributes.' };
      const size = TYPE_SIZE[parts[1]];
      if (!size) return { ok: false, kind: 'bad-header', reason: `Unknown PLY property type "${parts[1]}".` };
      stride += size;
      properties.push(parts[2]);
    }
  }
  if (!Number.isInteger(vertexCount) || vertexCount <= 0) {
    return { ok: false, kind: 'bad-header', reason: 'PLY header declares no vertices.' };
  }
  if (sawOtherElementFirst) return { ok: false, kind: 'bad-header', reason: 'Vertex element must come first.' };
  const missing = GAUSSIAN_PLY_REQUIRED.filter(p => !properties.includes(p));
  if (missing.length) {
    return { ok: false, kind: 'not-gaussian', vertexCount, properties, reason: `Not a Gaussian PLY; missing ${missing.join(', ')}.` };
  }
  const needed = headerBytes + vertexCount * stride;
  if (bytes.byteLength < needed) {
    return { ok: false, kind: 'truncated', vertexCount, properties, stride, headerBytes,
      reason: `PLY payload is truncated (${bytes.byteLength} of ${needed} bytes).` };
  }
  return { ok: true, kind: 'gaussian-ply', format, vertexCount, properties, stride, headerBytes };
}

function sigmoid(x) { return 1 / (1 + Math.exp(-x)); }

/**
 * Build a binary 3DGS Gaussian PLY from canonical NIF gaussians.
 * @param {{count:number, data:Float32Array}} gaussians  from decodeNif(...).gaussians
 * @param {{comment?:string}} [options]
 * @returns {Uint8Array}
 */
export function nifGaussiansToPly(gaussians, options = {}) {
  const count = Number(gaussians?.count) || 0;
  const data = gaussians?.data;
  if (!count || !data || data.length < count * NIF_FLOATS) throw new Error('NIF gaussians are missing or incomplete.');
  const comment = String(options.comment || 'Regenerated from canonical NIF by FUMOCA').replace(/[\r\n]+/g, ' ');
  const header = new TextEncoder().encode([
    'ply', 'format binary_little_endian 1.0', `comment ${comment}`,
    `element vertex ${count}`,
    ...GAUSSIAN_PLY_REQUIRED.map(p => `property float ${p}`),
    'end_header', '',
  ].join('\n'));
  const stride = GAUSSIAN_PLY_REQUIRED.length * 4;
  const out = new Uint8Array(header.byteLength + count * stride);
  out.set(header, 0);
  const dv = new DataView(out.buffer, header.byteLength);
  for (let i = 0; i < count; i++) {
    const s = i * NIF_FLOATS, o = i * stride;
    let qw = data[s + 6], qx = data[s + 7], qy = data[s + 8], qz = data[s + 9];
    const ql = Math.hypot(qw, qx, qy, qz);
    if (ql > 0) { qw /= ql; qx /= ql; qy /= ql; qz /= ql; } else { qw = 1; qx = qy = qz = 0; }
    const values = [
      data[s], data[s + 1], data[s + 2],
      (sigmoid(data[s + 11]) - 0.5) / SH_C0,
      (sigmoid(data[s + 12]) - 0.5) / SH_C0,
      (sigmoid(data[s + 13]) - 0.5) / SH_C0,
      data[s + 10],                       // opacity logit, copied as stored
      data[s + 3], data[s + 4], data[s + 5], // log scales, copied as stored
      qw, qx, qy, qz,                     // rot_0 = w (3DGS convention)
    ];
    for (let k = 0; k < values.length; k++) {
      const v = values[k];
      dv.setFloat32(o + k * 4, Number.isFinite(v) ? v : 0, true);
    }
  }
  return out;
}

/**
 * Read a Gaussian PLY written with float properties back into plain arrays.
 * Used by tests and the recovery script's self-check.
 */
export function readGaussianPly(input) {
  const bytes = asBytes(input);
  const info = inspectGaussianPly(bytes);
  if (!info.ok) throw new Error(info.reason);
  const dv = new DataView(bytes.buffer, bytes.byteOffset + info.headerBytes);
  const index = Object.fromEntries(info.properties.map((p, i) => [p, i]));
  if (info.stride !== info.properties.length * 4) throw new Error('readGaussianPly only reads all-float PLYs.');
  const n = info.vertexCount;
  const get = (i, p) => dv.getFloat32(i * info.stride + index[p] * 4, true);
  const out = { count: n, positions: new Float32Array(n * 3), opacityLogit: new Float32Array(n),
    logScales: new Float32Array(n * 3), rotations: new Float32Array(n * 4), colors01: new Float32Array(n * 3) };
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      out.positions[i * 3 + a] = get(i, 'xyz'[a]);
      out.logScales[i * 3 + a] = get(i, 'scale_' + a);
      out.colors01[i * 3 + a] = 0.5 + SH_C0 * get(i, 'f_dc_' + a);
    }
    out.opacityLogit[i] = get(i, 'opacity');
    for (let a = 0; a < 4; a++) out.rotations[i * 4 + a] = get(i, 'rot_' + a);
  }
  return out;
}
