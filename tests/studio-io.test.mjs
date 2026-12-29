import assert from 'node:assert/strict';
import { parseSplat } from '../js/studio/parse-splat.js';
import { parsePly, isGaussianPlyHeader } from '../js/studio/parse-ply.js';
import { encodeSplatRows, encodeGaussianPlyBytes } from '../js/studio/export-encode.js';
import { applyUprightIfNeeded, detectVerticalConvention, flipYDownToYUp } from '../js/studio/orientation.js';
import { fileExtension, unsupportedFormatMessage, STUDIO_IMPORT_ACCEPT } from '../js/studio/formats.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function makeState(n = 8) {
  const positions = new Float32Array(n * 3);
  const colors = new Float32Array(n * 3);
  const opacity = new Float32Array(n);
  const scale = new Float32Array(n);
  const scaleXYZ = new Float32Array(n * 3);
  const rotation = new Float32Array(n * 4);
  const sh = { f_dc_0: new Float32Array(n), f_dc_1: new Float32Array(n), f_dc_2: new Float32Array(n), f_rest_0: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    positions[i * 3] = i * 0.1; positions[i * 3 + 1] = 0.5 + i * 0.05; positions[i * 3 + 2] = -0.2;
    colors[i * 3] = 0.2; colors[i * 3 + 1] = 0.4; colors[i * 3 + 2] = 0.6;
    opacity[i] = 0.8; scale[i] = 0.03;
    scaleXYZ[i * 3] = 0.03; scaleXYZ[i * 3 + 1] = 0.04; scaleXYZ[i * 3 + 2] = 0.05;
    rotation[i * 4] = 1;
    sh.f_dc_0[i] = (0.2 - 0.5) / 0.28209479177387814;
    sh.f_dc_1[i] = (0.4 - 0.5) / 0.28209479177387814;
    sh.f_dc_2[i] = (0.6 - 0.5) / 0.28209479177387814;
    sh.f_rest_0[i] = 0.12;
  }
  return {
    positions, colors, opacity, scale, scaleXYZ, scaleRawXYZ: Float32Array.from(scaleXYZ), rotation,
    shAttributes: Object.keys(sh), shCoefficients: sh, paintColors: new Float32Array(n * 3).fill(-1),
  };
}

{
  const S = makeState();
  const idx = [...Array(8).keys()];
  const ply = encodeGaussianPlyBytes(S, clamp, idx);
  assert.equal(isGaussianPlyHeader(ply), true);
  const parsed = parsePly(ply);
  assert.equal(parsed.count, 8);
  assert.ok(Math.abs(parsed.positions[3] - 0.1) < 1e-6);
  assert.ok(parsed.shCoefficients.f_rest_0[0] === Math.fround(0.12) || Math.abs(parsed.shCoefficients.f_rest_0[0] - 0.12) < 1e-6);
  const again = encodeGaussianPlyBytes({ ...S, ...parsed, paintColors: S.paintColors }, clamp, idx);
  const round = parsePly(again);
  assert.equal(round.count, parsed.count);
  for (let i = 0; i < parsed.count * 3; i++) {
    assert.ok(Math.abs(round.positions[i] - parsed.positions[i]) < 1e-6);
  }
}

{
  const S = makeState(4);
  const rows = encodeSplatRows(S, clamp, [0, 1, 2, 3]);
  const parsed = parseSplat(rows.buffer);
  assert.equal(parsed.count, 4);
  assert.ok(Math.abs(parsed.positions[0] - S.positions[0]) < 1e-6);
}

{
  assert.throws(() => parseSplat(new ArrayBuffer(10)), /truncated|empty/i);
  assert.throws(() => parsePly(new TextEncoder().encode('not a ply file!!!!').buffer), /not a PLY|empty|truncated/i);
  assert.throws(() => parsePly(new TextEncoder().encode('ply\nformat ascii 1.0\nend_header\n').buffer), /no vertices/i);
}

{
  assert.equal(fileExtension('scan.SPZ'), 'spz');
  assert.match(unsupportedFormatMessage('foo.obj'), /\.obj/);
  assert.match(STUDIO_IMPORT_ACCEPT, /\.spz/);
  assert.match(STUDIO_IMPORT_ACCEPT, /\.sog/);
  assert.match(STUDIO_IMPORT_ACCEPT, /\.ksplat/);
}

{
  // Y-down fixture: mass sits at high Y (floor), head at low Y.
  const count = 200;
  const positions = new Float32Array(count * 3);
  const opacity = new Float32Array(count).fill(1);
  const rotation = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (i % 10) * 0.01;
    positions[i * 3 + 1] = i < 160 ? 1.6 + (i % 5) * 0.01 : 0.1; // floor mass at +Y
    positions[i * 3 + 2] = 0;
    rotation[i * 4] = 1;
  }
  assert.equal(detectVerticalConvention(positions, opacity, count), 'y-down');
  const parsed = { positions, opacity, rotation, count };
  applyUprightIfNeeded(parsed, { fileName: 'colmap-room.ply' });
  assert.equal(parsed.orientationFlipped, true);
  assert.ok(parsed.positions[1] < 0, 'Y-down floor mass is flipped onto the Y-up side');
}

{
  const parsed = {
    count: 2,
    positions: new Float32Array([0, 1, 2, 0, 3, 4]),
    rotation: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0]),
    opacity: new Float32Array([1, 1]),
  };
  flipYDownToYUp(parsed);
  assert.deepEqual([...parsed.positions], [0, -1, -2, 0, -3, -4]);
}

{
  const count = 200;
  const positions = new Float32Array(count * 3);
  const opacity = new Float32Array(count).fill(1);
  for (let i = 0; i < count; i++) {
    positions[i * 3 + 1] = i < 160 ? 0.05 : 1.8; // floor mass at low Y
  }
  const parsed = { positions, opacity, count, rotation: new Float32Array(count * 4) };
  applyUprightIfNeeded(parsed, { fileName: 'scaniverse-room.ply', metricApp: 'Scaniverse' });
  assert.equal(parsed.orientationFlipped, undefined);
}

console.log('studio io: parse, export round-trip, errors, formats and orientation passed');
