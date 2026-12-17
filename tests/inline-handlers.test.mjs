// Every inline on*="fn(...)" handler in a page must call a function the page
// actually exposes globally. Functions declared inside <script type="module">
// are NOT global, so a button wired to one silently does nothing.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILTIN = new Set(['alert', 'confirm', 'prompt', 'history', 'location', 'event', 'document', 'window', 'setTimeout', 'navigator', 'open', 'print', 'parseInt', 'Number', 'String', 'console', 'this', 'if', 'for', 'while', 'void', 'typeof']);

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === 'vendor') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}
const jsGlobals = walk(join(ROOT, 'js')).map((f) => readFileSync(f, 'utf8')).join('\n');

const failures = [];
for (const page of readdirSync(ROOT).filter((f) => f.endsWith('.html'))) {
  const html = readFileSync(join(ROOT, page), 'utf8');
  const classic = [...html.matchAll(/<script(?![^>]*type=["']module["'])[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  const names = new Set([...html.matchAll(/\son(?:click|change|input|submit|keyup|keydown)="\s*(?:return\s+)?([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]));
  for (const n of names) {
    if (BUILTIN.has(n)) continue;
    const globalAssign = new RegExp(`window\\.${n}\\s*=|globalThis\\.${n}\\s*=`);
    const classicDecl = new RegExp(`function\\s+${n}\\s*\\(|(?:var|let|const)\\s+${n}\\s*=`);
    if (globalAssign.test(html) || globalAssign.test(jsGlobals) || classicDecl.test(classic)) continue;
    failures.push(`${page}: ${n}() is not defined globally`);
  }
}
if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('inline handlers: all resolve');
