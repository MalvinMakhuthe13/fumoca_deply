import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('../', import.meta.url);

export function readStudioSource() {
  const html = readFileSync(new URL('edit.html', root), 'utf8');
  const dir = new URL('js/studio/', root);
  const files = readdirSync(dir).filter((name) => name.endsWith('.js')).sort();
  const js = files.map((name) => readFileSync(new URL(name, dir), 'utf8')).join('\n');
  return html + '\n' + js;
}

export function studioJsPath(name) {
  return join('js/studio', name);
}
