// Runs Content-Aware Fill off the main thread so Studio stays responsive.
import { contentAwareFill } from './content-fill.js';
self.onmessage = (e) => {
  const { rgba, w, h, mask, opts } = e.data;
  try {
    const out = contentAwareFill(rgba, w, h, mask, { ...opts, onProgress: (p) => self.postMessage({ type: 'progress', ...p }) });
    const source = out.source;
    self.postMessage({ type: 'done', rgba: out, source }, [out.buffer, source.buffer]);
  } catch (err) { self.postMessage({ type: 'error', message: err.message || String(err) }); }
};
