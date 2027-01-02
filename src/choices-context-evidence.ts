/** Files shown with an option set and their recorded byte identities. */
import { isAbsolute, relative, sep } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import type { Json, JsonObject } from './templates.ts';

interface FileReaders {
  draftFileUnavailable: (dir: string, path: string, root: string) => boolean;
  literalFile: (dir: string, path: string) => string;
  sha256: (bytes: Uint8Array) => string;
}

export function readBoundFile(dir: string, path: string, digest: string, fresh: boolean,
  { draftFileUnavailable, literalFile, sha256 }: FileReaders): Buffer | undefined {
  if (path.startsWith('derived/drafts/')) {
    const root = path.split('/').slice(0, 3).join('/');
    if (draftFileUnavailable(dir, path, root)) {
      if (fresh) throw Error('viewed draft bytes unavailable');
      return;
    }
  }
  const file = literalFile(dir, path);
  const rel = relative(realpathSync(dir), realpathSync(file));
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !lstatSync(file).isFile()) throw Error('context file changed or escaped');
  const bytes = readFileSync(file);
  if (sha256(bytes) !== digest) throw Error('context file changed or escaped');
  return bytes;
}

interface ContextChecks {
  isObject: (value: Json | undefined) => value is JsonObject;
  asArray: (value: Json | undefined) => Json[];
  fail: (code: string, why: string) => never;
}

export function contextFiles(context: JsonObject, checks: ContextChecks): Json[] {
  const { isObject, asArray } = checks;
  if (context.kind === 'current-rig') return [context.run as Json, context.config as Json];
  const files: Json[] = [...(context.kind === 'inputs' ? asArray(context.files) : isObject(context.parts) ? asArray(context.parts.files) : [])];
  if (context.kind === 'parts') {
    if (!isObject(context.accepted_parts)) return checks.fail('INTERVIEW_OPTIONS_STALE', 'retain the accepted parts approval');
    files.push(context.structure as Json, context.accepted_parts.evidence as Json);
  }
  if (context.kind === 'current-parts') files.push(context.structure as Json, context.run as Json, context.config as Json);
  if (context.kind === 'rig') files.push(context.config as Json);
  if (context.kind === 'scene') {
    if (!isObject(context.scene)) return checks.fail('INTERVIEW_OPTIONS_STALE', 'retain the scene reference');
    files.push({ path: context.scene.path as Json, sha256: context.scene.sha256 as Json });
  }
  if (context.kind === 'intake') files.push(context.report as Json);
  return files;
}
