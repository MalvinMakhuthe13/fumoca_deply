/**
 * Decode a Studio import into CPU arrays.
 * PLY/SPLAT parse in a worker. SPZ/SOG/KSPLAT decode through Spark's worker.
 */
import { parsePly, isGaussianPlyHeader } from './parse-ply.js';
import { parseSplat } from './parse-splat.js';
import { fileExtension, emptySceneMessage, unsupportedFormatMessage } from './formats.js';

let worker = null;
let nextId = 1;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./parse-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (event) => {
      const { id, ok, parsed, error } = event.data || {};
      const job = pending.get(id);
      if (!job) return;
      pending.delete(id);
      if (ok) job.resolve(parsed);
      else job.reject(new Error(error || 'Decode failed'));
    };
    worker.onerror = (event) => {
      for (const job of pending.values()) job.reject(new Error(event.message || 'Decode worker failed'));
      pending.clear();
      worker = null;
    };
  } catch (_) {
    worker = null;
  }
  return worker;
}

function decodeInWorker(kind, buffer) {
  const w = getWorker();
  if (!w) {
    return Promise.resolve(kind === 'splat' ? parseSplat(buffer) : parsePly(buffer));
  }
  const id = nextId++;
  const copy = buffer.slice(0);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, kind, buffer: copy }, [copy]);
  }).catch(() => (kind === 'splat' ? parseSplat(buffer) : parsePly(buffer)));
}

function arraysFromPacked(packed) {
  const count = packed.numSplats || 0;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const opacity = new Float32Array(count);
  const scale = new Float32Array(count);
  const scaleXYZ = new Float32Array(count * 3);
  const rotation = new Float32Array(count * 4);
  packed.forEachSplat((i, center, scales, quaternion, a, color) => {
    positions[i * 3] = center.x; positions[i * 3 + 1] = center.y; positions[i * 3 + 2] = center.z;
    scaleXYZ[i * 3] = scales.x; scaleXYZ[i * 3 + 1] = scales.y; scaleXYZ[i * 3 + 2] = scales.z;
    scale[i] = (scales.x + scales.y + scales.z) / 3 || 0.01;
    colors[i * 3] = color.r; colors[i * 3 + 1] = color.g; colors[i * 3 + 2] = color.b;
    opacity[i] = a;
    rotation[i * 4] = quaternion.w;
    rotation[i * 4 + 1] = quaternion.x;
    rotation[i * 4 + 2] = quaternion.y;
    rotation[i * 4 + 3] = quaternion.z;
  });
  return {
    positions, colors, opacity, scale, scaleXYZ, scaleRawXYZ: Float32Array.from(scaleXYZ),
    rotation, hasSourceColor: true, count, shAttributes: [], shCoefficients: null,
  };
}

export async function decodeWithSpark(buffer, fileName) {
  const { PackedSplats } = await import('@sparkjsdev/spark');
  const fileBytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const packed = new PackedSplats({ fileBytes, fileName });
  await packed.initialized;
  if (!packed.numSplats) {
    throw new Error(emptySceneMessage(fileName, 'Spark could not read any Gaussians from this file.'));
  }
  return arraysFromPacked(packed);
}

export async function decodeStudioBuffer(buffer, fileName) {
  const ext = fileExtension(fileName);
  let parsed;
  if (ext === 'splat') parsed = await decodeInWorker('splat', buffer);
  else if (ext === 'ply') parsed = await decodeInWorker('ply', buffer);
  else if (ext === 'spz' || ext === 'sog' || ext === 'ksplat') parsed = await decodeWithSpark(buffer, fileName);
  else throw new Error(unsupportedFormatMessage(fileName));
  if (!parsed?.count) throw new Error(emptySceneMessage(fileName));
  return parsed;
}

export { parsePly, parseSplat, isGaussianPlyHeader };
