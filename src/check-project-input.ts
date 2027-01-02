import { resolve } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { projectSource, type RecordFinding } from './check-project-record.ts';
import { isBindingPathString } from './collection-binding-files.ts';
import { decodeRecordObject, hasRoundedInteger } from './record-json.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

type ProjectSource = ReturnType<typeof projectSource>;

interface CheckedSource {
  source: ProjectSource;
  assertUnchanged?: () => void;
  bytes?: Buffer;
}

function invalid(path: string, reason: string): RecordFinding {
  return { code: 'PROJECT_JSON_INVALID', path, message: `${path}: ${reason}` };
}

export function locateCheckSource(dir: string, candidate?: JsonObject): ProjectSource {
  return isBindingPathString(dir) ? projectSource(resolve(dir), candidate)
    : { failure: invalid('project.json', 'name a project directory with a valid UTF-8 path and no NUL') };
}

function hasJsonPrototype(value: Json, ancestors = new WeakSet<object>()): boolean {
  if (value === null || typeof value !== 'object') return true;
  if (ancestors.has(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  const ordinary = Array.isArray(value) ? prototype === Array.prototype
    : prototype === Object.prototype || prototype === null;
  if (!ordinary) return false;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, i);
        if (!descriptor || !('value' in descriptor) || !hasJsonPrototype(descriptor.value as Json, ancestors)) return false;
      }
      return true;
    }
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor) || !hasJsonPrototype(descriptor.value as Json, ancestors)) return false;
    }
    return true;
  } finally {
    ancestors.delete(value);
  }
}

export function readCheckSource(source: ProjectSource, trackIdentity: boolean): CheckedSource {
  if ('failure' in source) return { source };
  if ('candidate' in source) return hasJsonPrototype(source.candidate) ? { source }
    : { source: { failure: invalid('project.json', 'supply candidate objects and arrays without inherited record fields') } };
  const { file } = source;
  try {
    const entry = lstatSync(file, { bigint: true });
    if (!entry.isFile()) {
      return { source: { failure: invalid(file, 'restore project.json as a regular file without a symlink') } };
    }
    const identity = trackIdentity ? entry : undefined;
    const bytes = readFileSync(file);
    const project = decodeRecordObject(bytes);
    if (hasRoundedInteger(bytes.toString('utf8'))) {
      return { source: { failure: invalid(file, 'restore JSON integer literals that retain their exact value when read') } };
    }
    return {
      source: { candidate: project }, bytes,
      ...(identity && { assertUnchanged() {
        try {
          const current = lstatSync(file, { bigint: true });
          if (current.isFile() && current.dev === identity.dev && current.ino === identity.ino
            && readFileSync(file).equals(bytes)) return;
        } catch { /* A vanished or unreadable record no longer matches. */ }
        const finding = invalid(file, 'the record changed while resolving its actions; let the writer finish and retry next');
        refuse(finding.code, finding.message);
      } }),
    };
  } catch {
    return { source: { failure: invalid(file, 'restore a UTF-8 JSON object with unique keys') } };
  }
}
