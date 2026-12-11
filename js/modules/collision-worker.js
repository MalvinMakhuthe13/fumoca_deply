// Builds the collision shell off the page's main thread.
import { buildShell } from './collision-shell.js';
self.onmessage = (e) => {
  const { positions, count, opacity, scale, opts } = e.data;
  try {
    const sh = buildShell(positions, count, { ...opts, opacity, scale, onProgress: (p) => self.postMessage({ progress: p }) });
    self.postMessage({ shell: sh }, [sh.solid.buffer]);
  } catch (err) { self.postMessage({ error: String(err?.message || err) }); }
};
