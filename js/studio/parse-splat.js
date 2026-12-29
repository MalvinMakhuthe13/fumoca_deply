/** Decode antimatter15 32-byte .splat rows into Studio CPU arrays. */

export function parseSplat(buffer) {
  if (!buffer || buffer.byteLength < 32) {
    throw new Error('This .splat file is empty or truncated.');
  }
  if (buffer.byteLength % 32 !== 0) {
    throw new Error(`This .splat file is truncated (${buffer.byteLength} bytes is not a multiple of 32).`);
  }
  const rowSize = 32;
  const count = Math.floor(buffer.byteLength / rowSize);
  const dv = new DataView(buffer);
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const opacity = new Float32Array(count);
  const scale = new Float32Array(count);
  const scaleXYZ = new Float32Array(count * 3);
  const rotation = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const o = i * rowSize;
    positions[i * 3] = dv.getFloat32(o, true);
    positions[i * 3 + 1] = dv.getFloat32(o + 4, true);
    positions[i * 3 + 2] = dv.getFloat32(o + 8, true);
    const sx = Math.abs(dv.getFloat32(o + 12, true));
    const sy = Math.abs(dv.getFloat32(o + 16, true));
    const sz = Math.abs(dv.getFloat32(o + 20, true));
    scaleXYZ.set([sx || 0.01, sy || 0.01, sz || 0.01], i * 3);
    scale[i] = (sx + sy + sz) / 3 || 0.01;
    colors[i * 3] = dv.getUint8(o + 24) / 255;
    colors[i * 3 + 1] = dv.getUint8(o + 25) / 255;
    colors[i * 3 + 2] = dv.getUint8(o + 26) / 255;
    opacity[i] = dv.getUint8(o + 27) / 255;
    const q = [dv.getUint8(o + 28), dv.getUint8(o + 29), dv.getUint8(o + 30), dv.getUint8(o + 31)].map((v) => (v - 128) / 128);
    const qLen = Math.hypot(...q) || 1;
    rotation.set(q.map((v) => v / qLen), i * 4);
  }
  return { positions, colors, opacity, scale, scaleXYZ, rotation, hasSourceColor: true, count, splatRowSize: rowSize };
}
