import { isAbsolute, win32 } from 'node:path';

export const absolute = (path: string): boolean => isAbsolute(path) || win32.isAbsolute(path);
// Reject strings that cannot name a file without changing the supplied spelling.
export const isPathString = (path: string): boolean => !path.includes('\0') && Buffer.from(path).toString('utf8') === path;
export const literal = (path: string): boolean => !!path && isPathString(path) && !absolute(path) && !path.includes('\\') && !path.includes(':') && path.split('/').every(p => p !== '' && p !== '.' && p !== '..');

const RESERVED_REGISTRATION_NAMES = new Set([
  'at-source.json',
  'compile-report.json',
  'config-source.json',
  'requirements-source.json',
  'config.json',
  'package-lock.json',
  'path-adapter.json',
  'citations.json',
  'depth-manifest.json',
  'depth-report.json',
  'depth-source-parts.json',
  'depth-map-bindings',
]);

export function isValidAdaptedTarget(target: string): boolean {
  return literal(target)
    && !RESERVED_REGISTRATION_NAMES.has(target)
    && !/^rig(?:c)?-run-\d+\.json$/.test(target)
    && target !== 'out'
    && !target.startsWith('out/');
}
