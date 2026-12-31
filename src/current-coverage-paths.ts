import { posix } from 'node:path';
import { type Json, type JsonObject } from './templates.ts';

export function retainedPathArgs(argv: Json | undefined, flags: readonly string[]): string[] {
  const args = Array.isArray(argv) ? argv : [];
  return args.flatMap((flag, index) => {
    const value = args[index + 1];
    return typeof flag === 'string' && flags.includes(flag) && typeof value === 'string'
      && value.length > 0 && !value.startsWith('--') && !value.includes('\0') ? [`${flag} ${JSON.stringify(value)}`] : [];
  });
}

export function assembleConfigPath(configSha: string, bindings: JsonObject[], inputs?: JsonObject[]): string | undefined {
  const matches = bindings
    .filter(entry => entry.sha256 === configSha && typeof entry.path === 'string');
  if (matches.length === 1) return String(matches[0]!.path);
  if (matches.length === 0 || !Array.isArray(inputs)) return undefined;
  const inputPaths = new Set<string>();
  for (const input of inputs) {
    if (typeof input.path !== 'string') continue;
    const raw = posix.normalize(input.path);
    inputPaths.add(raw);
    if (input.role === 'full' || input.role === 'head') {
      inputPaths.add(raw === '.' ? 'layers.json' : `${raw}/layers.json`);
    }
  }
  const nonInputs = matches.filter(entry => !inputPaths.has(String(entry.path)));
  return nonInputs.length === 1 ? String(nonInputs[0]!.path) : undefined;
}
