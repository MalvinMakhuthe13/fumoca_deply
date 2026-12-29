/** Off-main-thread PLY / SPLAT decode for Studio. */
import { parsePly } from './parse-ply.js';
import { parseSplat } from './parse-splat.js';

function transferList(parsed) {
  const out = [];
  for (const value of Object.values(parsed)) {
    if (ArrayBuffer.isView(value) && value.buffer) out.push(value.buffer);
    else if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const inner of Object.values(value)) {
        if (ArrayBuffer.isView(inner) && inner.buffer) out.push(inner.buffer);
      }
    }
  }
  return [...new Set(out)];
}

self.onmessage = (event) => {
  const { id, kind, buffer } = event.data || {};
  try {
    const parsed = kind === 'splat' ? parseSplat(buffer) : parsePly(buffer);
    self.postMessage({ id, ok: true, parsed }, transferList(parsed));
  } catch (error) {
    self.postMessage({ id, ok: false, error: error?.message || String(error) });
  }
};
