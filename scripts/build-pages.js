
const fs = require("fs");
const path = require("path");

const root = process.cwd();
const output = path.join(root, "dist-site");
const MAX_BYTES = 25 * 1024 * 1024;

// Skipped anywhere in the tree.
const excludedDirs = new Set([
  ".git", ".wrangler", ".pytest_cache", "node_modules"
]);
// Skipped only at the top level. Library folders such as
// vendor/sparkjsdev-spark/2.5.0/dist/ must still be published.
const excludedTopDirs = new Set([
  "third_party", "engine-next", "test-artifacts",
  "kaggle", "cloudflare", "dist", "dist-site",
  "scripts"
]);

const excludedFiles = new Set([
  ".gitignore", ".gitmodules",
  "package.json", "package-lock.json",
  "DEPLOY.md", "DEPLOYMENT.md", "INSTALL.txt",
  "README.md", "FUMOCA_BIBLE.md", "VISION.md",
  "KAGGLE_SETUP.md",
  "fumoca_feature_pack.zip", "fumoca_merged_FIXED (2).zip",
  "wrangler.jsonc", "worker-configuration.d.ts",
  "config.example.js", "migrate-to-r2.js",
  "supabase_migration_commerce.sql",
  "supabase_migration_embeds.sql",
  "supabase_schema.sql", "supabase_storage_policies.sql"
]);

function copyTree(source, destination) {
  fs.mkdirSync(destination, { recursive: true });

  for (const entry of fs.readdirSync(source, {
    withFileTypes: true
  })) {
    const name = entry.name;
    const src = path.join(source, name);
    const dest = path.join(destination, name);

    if (entry.isDirectory()) {
      if (
        excludedDirs.has(name) ||
        (source === root && excludedTopDirs.has(name)) ||
        name.startsWith(".venv") ||
        (name.startsWith(".") && name !== ".well-known")
      ) {
        continue;
      }

      copyTree(src, dest);
      continue;
    }

    if (!entry.isFile() || excludedFiles.has(name)) {
      continue;
    }

    if (
      /\.(log|txt|sql|d\.ts|jsonc)$/i.test(name) ||
      /\.before[-_]/i.test(name) ||
      /\.backup[-_]/i.test(name)
    ) {
      continue;
    }

    const size = fs.statSync(src).size;

    if (size > MAX_BYTES) {
      console.log(`Skipped oversized file: ${name} (${size} bytes)`);
      continue;
    }

    fs.copyFileSync(src, dest);
  }
}

fs.rmSync(output, { recursive: true, force: true });
copyTree(root, output);

for (const required of [
  "index.html",
  "_redirects",
  "_headers",
  "viewer.html",
  "viewer-core.html"
]) {
  if (!fs.existsSync(path.join(output, required))) {
    throw new Error(`Required website file missing: ${required}`);
  }
}


// Self-hosted 3D libraries: without these the photoreal view, moving parts
// and physics silently fall back (the server answers with an HTML page).
for (const lib of [
  "vendor/sparkjsdev-spark/2.5.0/dist/spark.module.js",
  "vendor/fumoca-spark/index.js",
  "vendor/three/0.180.0/build/three.module.js",
  "vendor/dimforge-rapier3d-compat/0.21.0/dist/rapier.mjs"
]) {
  if (!fs.existsSync(path.join(output, lib))) {
    throw new Error(`Required 3D library missing from the site: ${lib}`);
  }
}

const requiredEngineFiles = [
  ["engine-next/format/NIFSpec.js", "engine-next/format/NIFSpec.js"],
  ["engine-next/math/NIFMath.js", "engine-next/math/NIFMath.js"]
];

for (const [source, relativeDestination] of requiredEngineFiles) {
  const sourcePath = path.join(root, source);
  const destinationPath = path.join(output, relativeDestination);

  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Required engine module missing: ${source}`);
  }

  fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
  fs.copyFileSync(sourcePath, destinationPath);

  console.log(`Included engine module: ${relativeDestination}`);
}

// Every module the site imports must be on the site. Folders such as
// engine-next/ are left out as a whole, so follow the import graph of every
// published page and script and bring in what it needs (a missing module
// makes the browser drop the whole page script: the viewer then never loads).
const IMPORT_RE = /(?:^|[;\s}])import\s*(?:[\w*{}\s,$]+\s*from\s*)?['"](\.{1,2}\/[^'"\n]+)['"]|(?:^|[;\s}])export\s*[\w*{}\s,$]*\s*from\s*['"](\.{1,2}\/[^'"\n]+)['"]|import\(\s*['"](\.{1,2}\/[^'"\n]+)['"]\s*\)/g;
function importsOf(file) {
  // comments can show example imports: leave them out
  const text = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const out = [];
  for (const m of text.matchAll(IMPORT_RE)) {
    const spec = (m[1] || m[2] || m[3]).split(/[?#]/)[0];
    if (/\.(m?js)$/i.test(spec)) out.push({ spec, dynamic: !!m[3] });
  }
  return out;
}
function walkFiles(dir, list = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (dir !== output || entry.name !== "tests") walkFiles(p, list); }
    else if (/\.(m?js|html)$/i.test(entry.name) && !p.includes(`${path.sep}vendor${path.sep}`)) list.push(p);
  }
  return list;
}
const queue = walkFiles(output), seen = new Set(queue), pulledIn = [], missing = [];
while (queue.length) {
  const file = queue.pop();
  for (const { spec, dynamic } of importsOf(file)) {
    const target = path.resolve(path.dirname(file), spec);
    if (!target.startsWith(output + path.sep)) continue;
    if (fs.existsSync(target)) {
      if (!seen.has(target)) { seen.add(target); queue.push(target); }
      continue;
    }
    const source = path.join(root, path.relative(output, target));
    if (fs.existsSync(source) && fs.statSync(source).size <= MAX_BYTES) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
      pulledIn.push(path.relative(output, target));
      seen.add(target); queue.push(target);
    } else if (!dynamic) {
      missing.push(`${path.relative(output, file)} → ${spec}`);
    }
  }
}
for (const f of pulledIn) console.log(`Included imported module: ${f}`);
if (missing.length) {
  throw new Error(`Published pages import modules that do not exist:\n  ${missing.join("\n  ")}`);
}

console.log(`Pages output prepared: ${output}`);

