/**
 * A small WebM writer for 360° video: VP9 (or VP8) video, optional Opus audio,
 * and the Spherical Video V2 "Projection" element (equirectangular) that tells
 * YouTube, Facebook and VR players to show it as a 360° video you can look around.
 * Pure (no DOM). Feed it the chunks from WebCodecs encoders.
 */

const enc = new TextEncoder();
function vint(n) {   // EBML size, 8 bytes (simple and always valid)
  const b = new Uint8Array(8); b[0] = 0x01; let v = BigInt(n);
  for (let i = 7; i >= 1; i--) { b[i] = Number(v & 0xffn); v >>= 8n; }
  return b;
}
function idBytes(id) { const out = []; let v = id; while (v > 0) { out.unshift(v & 0xff); v = Math.floor(v / 256); } return Uint8Array.from(out); }
function cat(parts) { let n = 0; for (const p of parts) n += p.length; const o = new Uint8Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }
const el = (id, data) => cat([idBytes(id), vint(data.length), data]);
const uint = (id, v) => { const b = []; let x = BigInt(Math.max(0, Math.round(v))); do { b.unshift(Number(x & 0xffn)); x >>= 8n; } while (x > 0n); return el(id, Uint8Array.from(b)); };
const float = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return el(id, b); };
const str = (id, s) => el(id, enc.encode(s));
const bin = (id, b) => el(id, b instanceof Uint8Array ? b : new Uint8Array(b));

/** OpusHead for CodecPrivate when the encoder gives none. */
export function opusHead(channels = 2, rate = 48000, preSkip = 312) {
  const b = new Uint8Array(19), dv = new DataView(b.buffer);
  b.set(enc.encode('OpusHead'), 0); b[8] = 1; b[9] = channels; dv.setUint16(10, preSkip, true); dv.setUint32(12, rate, true); dv.setInt16(16, 0, true); b[18] = 0;
  return b;
}

/**
 * video: { codec: 'V_VP9' | 'V_VP8', width, height, chunks: [{ data:Uint8Array, timestampUs, key }] }
 * audio: null | { channels, rate, codecPrivate, chunks: [{ data, timestampUs }] }
 * spherical: true → equirectangular 360° metadata. Returns a Blob.
 */
export function writeWebm({ video, audio = null, spherical = true, durationMs = null, app = 'Fumoca 360' }) {
  const header = el(0x1A45DFA3, cat([uint(0x4286, 1), uint(0x42F7, 1), uint(0x42F2, 4), uint(0x42F3, 8), str(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2)]));
  const lastV = video.chunks.length ? video.chunks[video.chunks.length - 1].timestampUs / 1000 : 0;
  const dur = durationMs ?? Math.max(lastV, audio?.chunks?.length ? audio.chunks[audio.chunks.length - 1].timestampUs / 1000 : 0);
  const info = el(0x1549A966, cat([uint(0x2AD7B1, 1000000), str(0x4D80, app), str(0x5741, app), float(0x4489, dur)]));
  // Spherical Video V2: Projection { type 1 = equirectangular, private = 'equi' bounds (all 0), pose 0 }
  const projection = spherical ? el(0x7670, cat([uint(0x7671, 1), bin(0x7672, new Uint8Array(20)), float(0x7673, 0), float(0x7674, 0), float(0x7675, 0)])) : new Uint8Array(0);
  const vEntry = el(0xAE, cat([uint(0xD7, 1), uint(0x73C5, 1), uint(0x83, 1), str(0x86, video.codec), el(0xE0, cat([uint(0xB0, video.width), uint(0xBA, video.height), projection]))]));
  const tracks = [vEntry];
  if (audio) tracks.push(el(0xAE, cat([uint(0xD7, 2), uint(0x73C5, 2), uint(0x83, 2), str(0x86, 'A_OPUS'), bin(0x63A2, audio.codecPrivate || opusHead(audio.channels, audio.rate)), uint(0x56AA, 6500000), uint(0x56BB, 80000000), el(0xE1, cat([float(0xB5, audio.rate || 48000), uint(0x9F, audio.channels || 2)]))])));
  const tracksEl = el(0x1654AE6B, cat(tracks));
  // blocks in time order, both tracks
  const blocks = [
    ...video.chunks.map(c => ({ track: 1, t: c.timestampUs / 1000, key: !!c.key, data: c.data })),
    ...(audio ? audio.chunks.map(c => ({ track: 2, t: c.timestampUs / 1000, key: true, data: c.data })) : []),
  ].sort((a, b) => a.t - b.t || a.track - b.track);
  // clusters: a new one at each video key frame, or every 5 s (block times are int16 ms from the cluster)
  const clusters = [];
  let cur = null;
  const flush = () => { if (cur) clusters.push(el(0x1F43B675, cat([uint(0xE7, cur.t0), ...cur.parts]))); cur = null; };
  for (const b of blocks) {
    const t = Math.round(b.t);
    if (!cur || (b.track === 1 && b.key && t - cur.t0 > 0) || t - cur.t0 > 5000) { flush(); cur = { t0: t, parts: [] }; }
    const rel = t - cur.t0, head = new Uint8Array(4);
    head[0] = 0x80 | b.track; new DataView(head.buffer).setInt16(1, rel); head[3] = b.key ? 0x80 : 0x00;
    cur.parts.push(el(0xA3, cat([head, b.data])));
  }
  flush();
  const segment = el(0x18538067, cat([info, tracksEl, ...clusters]));
  return new Blob([header, segment], { type: 'video/webm' });
}

/** Read back the Projection type from a WebM we wrote (tests and a check before upload). */
export function readProjectionType(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < u.length - 12; i++) if (u[i] === 0x76 && u[i + 1] === 0x71 && u[i + 2] === 0x01) return u[i + 10];
  return null;
}
