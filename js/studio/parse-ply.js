/**
 * Worker-safe Gaussian / point-cloud PLY parser.
 * Replaces Three's PLYLoader so Studio can decode once, off the main thread,
 * without building a BufferGeometry that duplicates every SH attribute.
 */

const SH_C0 = 0.28209479177387814;
const TYPE_SIZE = {
  char: 1, uchar: 1, int8: 1, uint8: 1,
  short: 2, ushort: 2, int16: 2, uint16: 2,
  int: 4, uint: 4, int32: 4, uint32: 4,
  float: 4, float32: 4, double: 8, float64: 8,
};

function asBytes(buffer) {
  if (buffer instanceof Uint8Array) return buffer;
  if (buffer instanceof ArrayBuffer) return new Uint8Array(buffer);
  if (ArrayBuffer.isView(buffer)) return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  throw new Error('PLY data is missing.');
}

function readScalar(view, offset, type, littleEndian) {
  switch (type) {
    case 'char': case 'int8': return view.getInt8(offset);
    case 'uchar': case 'uint8': return view.getUint8(offset);
    case 'short': case 'int16': return view.getInt16(offset, littleEndian);
    case 'ushort': case 'uint16': return view.getUint16(offset, littleEndian);
    case 'int': case 'int32': return view.getInt32(offset, littleEndian);
    case 'uint': case 'uint32': return view.getUint32(offset, littleEndian);
    case 'float': case 'float32': return view.getFloat32(offset, littleEndian);
    case 'double': case 'float64': return view.getFloat64(offset, littleEndian);
    default: throw new Error('Unsupported PLY property type: ' + type);
  }
}

function parseHeader(bytes) {
  const scan = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 256 * 1024)));
  if (!/^ply\s/i.test(scan) && scan.slice(0, 3) !== 'ply') {
    throw new Error('This file is not a PLY (missing ply header).');
  }
  const marker = scan.search(/end_header\r?\n/);
  if (marker < 0) throw new Error('PLY header has no end_header line.');
  const headerBytes = marker + scan.slice(marker).match(/end_header\r?\n/)[0].length;
  const lines = scan.slice(0, marker).split(/\r?\n/);
  const formatLine = lines.find((l) => l.startsWith('format ')) || '';
  const format = formatLine.split(/\s+/)[1] || '';
  if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(format)) {
    throw new Error(`Unsupported PLY format "${format || 'none'}".`);
  }
  const elements = [];
  let current = null;
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === 'element') {
      current = { name: parts[1], count: Number(parts[2]) || 0, properties: [] };
      elements.push(current);
    } else if (parts[0] === 'property' && current) {
      if (parts[1] === 'list') {
        current.properties.push({ list: true, countType: parts[2], itemType: parts[3], name: parts[4] });
      } else {
        if (!TYPE_SIZE[parts[1]]) throw new Error(`Unknown PLY property type "${parts[1]}".`);
        current.properties.push({ list: false, type: parts[1], name: parts[2] });
      }
    }
  }
  const vertex = elements.find((el) => el.name === 'vertex');
  if (!vertex || !Number.isInteger(vertex.count) || vertex.count <= 0) {
    throw new Error('PLY header declares no vertices.');
  }
  if (vertex.properties.some((p) => p.list)) {
    throw new Error('PLY vertex list properties are not supported.');
  }
  return { format, headerBytes, elements, vertex, headerText: scan.slice(0, headerBytes) };
}

function metricAppFromHeader(headerText) {
  const m = headerText.match(/\b(Polycam|Scaniverse|KIRI|Luma ?AI|3d ?Scanner ?App|Record3D|SiteScape|Niantic)\b/i);
  return m ? m[1] : null;
}

function emptyResult() {
  return {
    positions: new Float32Array(0), colors: new Float32Array(0), opacity: new Float32Array(0),
    scale: new Float32Array(0), hasSourceColor: false, count: 0,
  };
}

function finishParsed(count, raw) {
  const positions = raw.positions;
  const colors = new Float32Array(count * 3);
  const opacity = new Float32Array(count).fill(1);
  const scale = new Float32Array(count).fill(0.012);
  const scaleXYZ = new Float32Array(count * 3).fill(0.012);
  const rotation = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) rotation[i * 4] = 1;

  const hasRgb = raw.rgb != null;
  const hasFdc = raw.fdc != null;
  const hasSourceColor = !!(hasRgb || hasFdc);
  if (hasRgb) {
    colors.set(raw.rgb);
  } else if (hasFdc) {
    for (let i = 0; i < count; i++) {
      colors[i * 3] = Math.max(0, Math.min(1, SH_C0 * raw.fdc[i * 3] + 0.5));
      colors[i * 3 + 1] = Math.max(0, Math.min(1, SH_C0 * raw.fdc[i * 3 + 1] + 0.5));
      colors[i * 3 + 2] = Math.max(0, Math.min(1, SH_C0 * raw.fdc[i * 3 + 2] + 0.5));
    }
  } else {
    for (let i = 0; i < count; i++) { colors[i * 3] = 0.72; colors[i * 3 + 1] = 0.68; colors[i * 3 + 2] = 0.64; }
  }

  let scaleRawXYZ = null;
  if (raw.scale) {
    scaleRawXYZ = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const sx0 = Math.exp(raw.scale[i * 3]);
      const sy0 = Math.exp(raw.scale[i * 3 + 1]);
      const sz0 = Math.exp(raw.scale[i * 3 + 2]);
      scaleRawXYZ[i * 3] = sx0; scaleRawXYZ[i * 3 + 1] = sy0; scaleRawXYZ[i * 3 + 2] = sz0;
      const sx = Math.max(0.001, Math.min(0.4, sx0));
      const sy = Math.max(0.001, Math.min(0.4, sy0));
      const sz = Math.max(0.001, Math.min(0.4, sz0));
      scaleXYZ[i * 3] = sx; scaleXYZ[i * 3 + 1] = sy; scaleXYZ[i * 3 + 2] = sz;
      scale[i] = Math.max(0.001, Math.min(0.4, (sx + sy + sz) / 3));
    }
  }
  if (raw.rotation) {
    for (let i = 0; i < count; i++) {
      const q = [raw.rotation[i * 4], raw.rotation[i * 4 + 1], raw.rotation[i * 4 + 2], raw.rotation[i * 4 + 3]];
      const qLen = Math.hypot(...q) || 1;
      rotation.set(q.map((v) => v / qLen), i * 4);
    }
  }
  if (raw.opacityLogit) {
    for (let i = 0; i < count; i++) opacity[i] = 1 / (1 + Math.exp(-raw.opacityLogit[i]));
  }

  const shAttributes = raw.shAttributes || [];
  const shCoefficients = raw.shCoefficients || null;
  return {
    positions, colors, opacity, scale, scaleXYZ, scaleRawXYZ, rotation,
    shAttributes, shCoefficients,
    intensities: raw.intensities, classifications: raw.classifications, returnNumbers: raw.returnNumbers,
    hasSourceColor, count, metricApp: raw.metricApp || null,
  };
}

function decodeBinary(bytes, header) {
  const little = header.format !== 'binary_big_endian';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = header.headerBytes;
  const vertexIndex = header.elements.findIndex((el) => el.name === 'vertex');
  for (let e = 0; e < vertexIndex; e++) {
    const el = header.elements[e];
    for (let i = 0; i < el.count; i++) {
      for (const prop of el.properties) {
        if (prop.list) {
          const n = readScalar(view, offset, prop.countType, little);
          offset += TYPE_SIZE[prop.countType] + n * TYPE_SIZE[prop.itemType];
        } else {
          offset += TYPE_SIZE[prop.type];
        }
      }
    }
  }
  const vertex = header.vertex;
  const stride = vertex.properties.reduce((n, p) => n + TYPE_SIZE[p.type], 0);
  const needed = offset + vertex.count * stride;
  if (bytes.byteLength < needed) throw new Error(`PLY payload is truncated (${bytes.byteLength} of ${needed} bytes).`);

  const names = vertex.properties.map((p) => p.name);
  const index = Object.fromEntries(names.map((n, i) => [n, i]));
  const propOffset = [];
  let run = 0;
  for (const p of vertex.properties) { propOffset.push(run); run += TYPE_SIZE[p.type]; }

  const count = vertex.count;
  const positions = new Float32Array(count * 3);
  const rgbNames = [
    ['red', 'diffuse_red', 'r', 'diffuse_r'],
    ['green', 'diffuse_green', 'g', 'diffuse_g'],
    ['blue', 'diffuse_blue', 'b', 'diffuse_b'],
  ].map((aliases) => aliases.find((n) => index[n] !== undefined));
  const hasRgb = rgbNames.every(Boolean);
  const rgbTypes = hasRgb ? rgbNames.map((n) => vertex.properties[index[n]].type) : null;
  const rgb = hasRgb ? new Float32Array(count * 3) : null;
  const hasFdc = ['f_dc_0', 'f_dc_1', 'f_dc_2'].every((n) => index[n] !== undefined);
  const fdc = hasFdc ? new Float32Array(count * 3) : null;
  const hasScale = ['scale_0', 'scale_1', 'scale_2'].every((n) => index[n] !== undefined);
  const scale = hasScale ? new Float32Array(count * 3) : null;
  const hasRot = ['rot_0', 'rot_1', 'rot_2', 'rot_3'].every((n) => index[n] !== undefined);
  const rotation = hasRot ? new Float32Array(count * 4) : null;
  const opacityLogit = index.opacity !== undefined ? new Float32Array(count) : null;
  const intensityName = index.intensity !== undefined ? 'intensity' : null;
  const className = index.classification !== undefined ? 'classification' : null;
  const returnName = index.return_number !== undefined ? 'return_number' : (index.returnNumber !== undefined ? 'returnNumber' : null);
  const intensities = intensityName ? new Uint16Array(count) : null;
  const classifications = className ? new Uint8Array(count) : null;
  const returnNumbers = returnName ? new Uint8Array(count) : null;
  const shAttributes = names.filter((n) => /^f_(?:dc|rest)_\d+$/.test(n)).sort((a, b) => {
    const ga = a.startsWith('f_dc_') ? 0 : 1, gb = b.startsWith('f_dc_') ? 0 : 1;
    return ga - gb || Number(a.split('_').pop()) - Number(b.split('_').pop());
  });
  const shCoefficients = shAttributes.length ? Object.fromEntries(shAttributes.map((n) => [n, new Float32Array(count)])) : null;

  const readProp = (i, name) => {
    const p = index[name];
    const type = vertex.properties[p].type;
    return readScalar(view, offset + i * stride + propOffset[p], type, little);
  };

  let maxIntensity = 0;
  const rawIntensity = intensities ? new Float32Array(count) : null;
  let rgbMax = 0;
  for (let i = 0; i < count; i++) {
    positions[i * 3] = readProp(i, 'x');
    positions[i * 3 + 1] = readProp(i, 'y');
    positions[i * 3 + 2] = readProp(i, 'z');
    if (hasRgb) {
      for (let c = 0; c < 3; c++) {
        const v = readProp(i, rgbNames[c]);
        rgb[i * 3 + c] = v;
        if (v > rgbMax) rgbMax = v;
      }
    }
    if (hasFdc) {
      fdc[i * 3] = readProp(i, 'f_dc_0');
      fdc[i * 3 + 1] = readProp(i, 'f_dc_1');
      fdc[i * 3 + 2] = readProp(i, 'f_dc_2');
    }
    if (hasScale) {
      scale[i * 3] = readProp(i, 'scale_0');
      scale[i * 3 + 1] = readProp(i, 'scale_1');
      scale[i * 3 + 2] = readProp(i, 'scale_2');
    }
    if (hasRot) {
      rotation[i * 4] = readProp(i, 'rot_0');
      rotation[i * 4 + 1] = readProp(i, 'rot_1');
      rotation[i * 4 + 2] = readProp(i, 'rot_2');
      rotation[i * 4 + 3] = readProp(i, 'rot_3');
    }
    if (opacityLogit) opacityLogit[i] = readProp(i, 'opacity');
    if (rawIntensity) {
      rawIntensity[i] = readProp(i, intensityName);
      if (rawIntensity[i] > maxIntensity) maxIntensity = rawIntensity[i];
    }
    if (classifications) classifications[i] = readProp(i, className);
    if (returnNumbers) returnNumbers[i] = readProp(i, returnName);
    if (shCoefficients) {
      for (const name of shAttributes) shCoefficients[name][i] = readProp(i, name);
    }
  }

  if (hasRgb) {
    const floatRgb = rgbTypes.every((t) => /^(?:float|float32|double|float64)$/.test(t));
    if (floatRgb && rgbMax <= 1.5) {
      // keep normalized linear-ish values; Studio previously converted sRGB→linear via THREE.Color
      for (let i = 0; i < rgb.length; i++) rgb[i] = srgbToLinear(rgb[i]);
    } else {
      for (let i = 0; i < rgb.length; i++) rgb[i] = rgb[i] > 1 ? rgb[i] / 255 : rgb[i];
      // PLYLoader converted byte sRGB to linear
      if (!floatRgb) for (let i = 0; i < rgb.length; i++) rgb[i] = srgbToLinear(rgb[i]);
    }
  }
  if (rawIntensity) {
    for (let i = 0; i < count; i++) intensities[i] = Math.round(maxIntensity <= 1 ? rawIntensity[i] * 65535 : rawIntensity[i]);
  }

  return finishParsed(count, {
    positions, rgb, fdc, scale, rotation, opacityLogit,
    intensities, classifications, returnNumbers, shAttributes, shCoefficients,
    metricApp: metricAppFromHeader(header.headerText),
  });
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function decodeAscii(bytes, header) {
  const text = new TextDecoder('latin1').decode(bytes.subarray(header.headerBytes));
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const vertex = header.vertex;
  if (lines.length < vertex.count) throw new Error('ASCII PLY payload is truncated.');
  const names = vertex.properties.map((p) => p.name);
  const index = Object.fromEntries(names.map((n, i) => [n, i]));
  const count = vertex.count;
  const positions = new Float32Array(count * 3);
  const rgbNames = [
    ['red', 'diffuse_red', 'r', 'diffuse_r'],
    ['green', 'diffuse_green', 'g', 'diffuse_g'],
    ['blue', 'diffuse_blue', 'b', 'diffuse_b'],
  ].map((aliases) => aliases.find((n) => index[n] !== undefined));
  const hasRgb = rgbNames.every(Boolean);
  const rgb = hasRgb ? new Float32Array(count * 3) : null;
  const hasFdc = ['f_dc_0', 'f_dc_1', 'f_dc_2'].every((n) => index[n] !== undefined);
  const fdc = hasFdc ? new Float32Array(count * 3) : null;
  const hasScale = ['scale_0', 'scale_1', 'scale_2'].every((n) => index[n] !== undefined);
  const scale = hasScale ? new Float32Array(count * 3) : null;
  const hasRot = ['rot_0', 'rot_1', 'rot_2', 'rot_3'].every((n) => index[n] !== undefined);
  const rotation = hasRot ? new Float32Array(count * 4) : null;
  const opacityLogit = index.opacity !== undefined ? new Float32Array(count) : null;
  const shAttributes = names.filter((n) => /^f_(?:dc|rest)_\d+$/.test(n)).sort((a, b) => {
    const ga = a.startsWith('f_dc_') ? 0 : 1, gb = b.startsWith('f_dc_') ? 0 : 1;
    return ga - gb || Number(a.split('_').pop()) - Number(b.split('_').pop());
  });
  const shCoefficients = shAttributes.length ? Object.fromEntries(shAttributes.map((n) => [n, new Float32Array(count)])) : null;
  let rgbMax = 0;
  for (let i = 0; i < count; i++) {
    const cols = lines[i].trim().split(/\s+/).map(Number);
    positions[i * 3] = cols[index.x];
    positions[i * 3 + 1] = cols[index.y];
    positions[i * 3 + 2] = cols[index.z];
    if (hasRgb) {
      for (let c = 0; c < 3; c++) {
        const v = cols[index[rgbNames[c]]];
        rgb[i * 3 + c] = v;
        if (v > rgbMax) rgbMax = v;
      }
    }
    if (hasFdc) {
      fdc[i * 3] = cols[index.f_dc_0];
      fdc[i * 3 + 1] = cols[index.f_dc_1];
      fdc[i * 3 + 2] = cols[index.f_dc_2];
    }
    if (hasScale) {
      scale[i * 3] = cols[index.scale_0];
      scale[i * 3 + 1] = cols[index.scale_1];
      scale[i * 3 + 2] = cols[index.scale_2];
    }
    if (hasRot) {
      rotation[i * 4] = cols[index.rot_0];
      rotation[i * 4 + 1] = cols[index.rot_1];
      rotation[i * 4 + 2] = cols[index.rot_2];
      rotation[i * 4 + 3] = cols[index.rot_3];
    }
    if (opacityLogit) opacityLogit[i] = cols[index.opacity];
    if (shCoefficients) for (const name of shAttributes) shCoefficients[name][i] = cols[index[name]];
  }
  if (hasRgb) {
    for (let i = 0; i < rgb.length; i++) {
      const v = rgb[i] > 1 ? rgb[i] / 255 : rgb[i];
      rgb[i] = srgbToLinear(v);
    }
  }
  return finishParsed(count, {
    positions, rgb, fdc, scale, rotation, opacityLogit,
    shAttributes, shCoefficients, metricApp: metricAppFromHeader(header.headerText),
  });
}

export function parsePly(buffer) {
  const bytes = asBytes(buffer);
  if (bytes.byteLength < 16) throw new Error('This PLY file is empty or truncated.');
  const header = parseHeader(bytes);
  const parsed = header.format === 'ascii' ? decodeAscii(bytes, header) : decodeBinary(bytes, header);
  if (!parsed.count) throw new Error('This PLY file contains no vertices.');
  return parsed;
}

export function isGaussianPlyHeader(buffer) {
  const bytes = asBytes(buffer);
  const header = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.byteLength, 65536)));
  return /property\s+(?:float|double)\s+f_dc_0\b/i.test(header)
    && /property\s+(?:float|double)\s+scale_0\b/i.test(header);
}

export { emptyResult };
