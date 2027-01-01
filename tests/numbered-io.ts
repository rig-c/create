import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '../src/templates.ts';

export const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

export function readProjectJson(dir: string): { file: string; project: JsonObject } {
  const file = join(dir, 'project.json');
  return { file, project: JSON.parse(readFileSync(file, 'utf8')) as JsonObject };
}

export function writeProjectJson(dir: string, project: JsonObject): void {
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
}

export function walkFiles(root: string, prefix = ''): { path: string; sha256: string; bytes: number }[] {
  const out: { path: string; sha256: string; bytes: number }[] = [];
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const rel = prefix ? `${prefix}/${name}` : name;
    const full = join(root, rel);
    const stat = lstatSync(full);
    if (stat.isDirectory()) out.push(...walkFiles(root, rel));
    else if (stat.isFile()) {
      const content = readFileSync(full);
      out.push({ path: rel, sha256: sha(content), bytes: content.length });
    }
  }
  return out;
}
