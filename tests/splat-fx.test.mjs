// The reel effects rewrite Spark's packed splat bytes each frame; restore() must give back every byte.
import { SplatFx } from '../js/modules/splat-fx.js';
const n = 500, arr = new Uint32Array(n * 4);
for (let i = 0; i < arr.length; i++) arr[i] = (Math.imul(i + 1, 2654435761) >>> 0);
const before = arr.slice();
const centres = Array.from({ length: n }, (_, i) => ({ x: Math.cos(i) * (0.2 + i / 60), y: (i % 7) * 0.2, z: Math.sin(i) * (0.2 + i / 60) }));
let ver = 0;
const ps = { packedArray: arr, numSplats: n, needsUpdate: false, forEachSplat(cb) { for (let i = 0; i < n; i++) cb(i, centres[i]); } };
const mesh = { packedSplats: ps, updateVersion() { ver++; } };
const fx = new SplatFx(mesh);
if (!fx.ok) throw new Error('fx not ready');
fx.keysFromSpot([0, 0, 0]);
const a = fx.apply({ p: 0.5, points: 1, ghost: 1, hot: [255, 150, 40], time: 1 });
const b = fx.apply({ p: 0.5, points: 0, ghost: 0, hot: [255, 255, 255], glitter: true, time: 2 });
if (!(a > 0 && a < n) || a !== b) throw new Error(`partial reveal count wrong: ${a} ${b}`);
if (fx.apply({ p: 2 }) !== n) throw new Error('full reveal should show everything');
// hidden splats really are hidden
fx.apply({ p: -1, ghost: 0 }); const by = new Uint8Array(arr.buffer); for (let i = 0; i < n; i++) if (by[i * 16 + 3] !== 0) throw new Error('splat not hidden');
// changed bytes only where expected (centres and rotation untouched)
for (let i = 0; i < n; i++) if (arr[i * 4 + 1] !== before[i * 4 + 1] || arr[i * 4 + 2] !== before[i * 4 + 2]) throw new Error('centre/rotation bytes touched');
fx.restore();
for (let i = 0; i < arr.length; i++) if (arr[i] !== before[i]) throw new Error('restore did not give back byte ' + i);
if (!ver || !ps.needsUpdate) throw new Error('Spark not told to update');
console.log('splat fx: reveal, points, ghost, glow, restore exact — ok');
