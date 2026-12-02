#!/usr/bin/env node
/**
 * Rebuild a Spark Gaussian PLY companion from a published NIF — locally only.
 *
 *   node scripts/regenerate-spark-companion.mjs <asset.nif> <out.ply> [--compare <old-companion>]
 *
 * Safety:
 *   - reads the NIF, never modifies it;
 *   - refuses to write if <out.ply> already exists (no overwrite);
 *   - makes no network calls, uploads nothing and touches no database.
 * Uploading the result and pointing meta.view_ply_r2_key at it is a separate,
 * human-approved step (write to a NEW key; keep the old object and metadata).
 */
import { readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { decodeNif } from '../js/modules/nif-format.js';
import { inspectGaussianPly, nifGaussiansToPly, readGaussianPly } from '../js/modules/gaussian-ply.js';

const [input, output, flag, compareWith] = process.argv.slice(2);
if (!input || !output || (flag && flag !== '--compare')) {
  console.error('usage: node scripts/regenerate-spark-companion.mjs <asset.nif> <out.ply> [--compare <old-companion>]');
  process.exit(2);
}
const exists = await access(output).then(() => true, () => false);
if (exists) { console.error(`Refusing to overwrite ${output}. Choose a new file name.`); process.exit(1); }

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const nifBytes = new Uint8Array(await readFile(input));
const decoded = await decodeNif(nifBytes.buffer.slice(nifBytes.byteOffset, nifBytes.byteOffset + nifBytes.byteLength));
const g = decoded.gaussians;
if (!g?.count) throw new Error('This NIF has no Gaussian geometry; there is nothing to regenerate.');

const ply = nifGaussiansToPly(g, { comment: `Regenerated from ${input.split(/[\\/]/).pop()} sha256:${sha(nifBytes).slice(0, 16)}` });
const verdict = inspectGaussianPly(ply);
if (!verdict.ok) throw new Error('Generated companion failed validation: ' + verdict.reason);
const back = readGaussianPly(ply);
let maxOpacity = 0;
for (let i = 0; i < g.count; i++) maxOpacity = Math.max(maxOpacity, Math.abs(back.opacityLogit[i] - g.data[i * 14 + 10]));
if (maxOpacity !== 0) throw new Error('Opacity changed during regeneration (max logit error ' + maxOpacity + ').');

const report = {
  source: { file: input, bytes: nifBytes.byteLength, sha256: sha(nifBytes), gaussians: g.count },
  output: { file: output, bytes: ply.byteLength, sha256: sha(ply), vertexCount: verdict.vertexCount, properties: verdict.properties.length },
  opacityLogitMaxError: maxOpacity,
};
if (compareWith) {
  const old = new Uint8Array(await readFile(compareWith));
  const oldVerdict = inspectGaussianPly(old);
  report.previousCompanion = { file: compareWith, bytes: old.byteLength, sha256: sha(old), valid: oldVerdict.ok, kind: oldVerdict.kind, reason: oldVerdict.reason || null };
}
await writeFile(output, ply, { flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
