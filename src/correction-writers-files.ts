import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Json, JsonObject } from './templates.ts';

const isObject = (v: Json | undefined): v is JsonObject => v !== null && typeof v === 'object' && !Array.isArray(v);

export function collectCorrectionBoundPaths(value: Json | undefined, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectCorrectionBoundPaths(item, out);
    return out;
  }
  if (!isObject(value)) return out;
  if (typeof value.path === 'string' && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256)) {
    out.push(value.path);
  }
  if (typeof value.file === 'string') out.push(value.file);
  if (Array.isArray(value.files) && value.files.every((entry): entry is string => typeof entry === 'string')) {
    out.push(...value.files);
  }
  for (const child of Object.values(value)) collectCorrectionBoundPaths(child, out);
  return out;
}

export function replaceCorrectionRecord(file: string, next: JsonObject): void {
  const tmp = join(dirname(file),`.correction-${process.pid}-${crypto.randomUUID()}.tmp`);
  try { writeFileSync(tmp,`${JSON.stringify(next,null,2)}\n`,{flag:'wx'});renameSync(tmp,file); }
  finally { rmSync(tmp,{force:true}); }
}
