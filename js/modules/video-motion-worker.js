/** Runs learnOpening off the main thread (a 10 s clip is a few seconds of work). */
import { learnOpening } from './video-motion.js';

self.onmessage = (e) => {
  const { frames, box, fps } = e.data || {};
  try {
    const res = learnOpening(frames, box, { fps, onProgress: (p) => self.postMessage({ progress: p }) });
    self.postMessage({ done: true, curve: res.curve, quality: res.quality, samples: res.samples, start: res.start, end: res.end });
  } catch (err) {
    self.postMessage({ error: String(err?.message || err) });
  }
};
