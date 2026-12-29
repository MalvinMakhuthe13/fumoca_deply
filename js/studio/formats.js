/** Studio import/export format helpers. */

export const STUDIO_IMPORT_EXTENSIONS = Object.freeze([
  'ply', 'splat', 'nif', 'spz', 'sog', 'ksplat',
]);

export const STUDIO_IMPORT_ACCEPT = STUDIO_IMPORT_EXTENSIONS.map((ext) => '.' + ext).join(',');

export const SPARK_FILE_EXTENSIONS = Object.freeze([
  'ply', 'splat', 'spz', 'sog', 'ksplat',
]);

export function fileExtension(nameOrUrl) {
  const clean = String(nameOrUrl || '').split(/[?#]/, 1)[0];
  const base = clean.split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function isStudioImportName(nameOrUrl) {
  return STUDIO_IMPORT_EXTENSIONS.includes(fileExtension(nameOrUrl));
}

export function isSparkNativeName(nameOrUrl) {
  return SPARK_FILE_EXTENSIONS.includes(fileExtension(nameOrUrl));
}

export function isCompressedSplatName(nameOrUrl) {
  return ['spz', 'sog', 'ksplat'].includes(fileExtension(nameOrUrl));
}

export function unsupportedFormatMessage(nameOrUrl) {
  const ext = fileExtension(nameOrUrl) || 'unknown';
  return `Cannot open .${ext}. Studio reads .ply, .splat, .nif, .spz, .sog and .ksplat.`;
}

export function emptySceneMessage(nameOrUrl, detail) {
  const label = nameOrUrl || 'this file';
  return detail
    ? `${label} loaded 0 splats. ${detail}`
    : `${label} loaded 0 splats. The file may be truncated, empty, or not a Gaussian splat.`;
}
