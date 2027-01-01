import { basename, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { lstatSync, readFileSync } from './check-reads.ts';
import {
  isLiveMemberRoot, isValidCollectionBindingPath, parseJsonObjectBytes,
  readExternalCollection, readRegularBindingFile, sha256Hex,
} from './collection-binding-files.ts';
import type { JsonObject } from './templates.ts';
import {
  extractCollectionInterviewSnapshot, extractInheritedAnswers, hasMemberRegistration,
  isObject, matchesBoundInheritedAnswers, projectUsesCollection,
} from './collection-binding-interview.ts';

export { extractCollectionInterviewSnapshot, extractInheritedAnswers, projectUsesCollection };

export const COLLECTION_SCHEMA = 'rig-create/collection@0';
export const COLLECTION_BINDING_SPEC = 'rig-create/collection-binding@1';
export const DEFAULT_COLLECTION_BINDING_PATH = 'evidence/collection-binding.json';

export {
  IGNORED_BINDING_ROOTS, collectionDirOf, externalCollectionFile, isLiveMemberRoot, isValidCollectionBindingPath,
  readExternalCollection, readRegularBindingFile, sha256Hex,
} from './collection-binding-files.ts';

export interface CollectionBindingFinding {
  readonly code: 'JOB_RECORD_COLLECTION_EXTERNAL';
  readonly path: string;
  readonly message: string;
}

export interface CollectionBindingVerification {
  readonly valid: boolean;
  readonly boundCollection: JsonObject | null;
  readonly bindingFile: { readonly path: string; readonly sha256: string } | null;
  readonly finding: CollectionBindingFinding | null;
}

const candidateStack: { readonly dir: string; readonly project: JsonObject }[] = [];

/**
 * Scope `loadCollection` calls inside `checkProjectOnce` or writer validation
 * so nested checks that call `loadCollection(dir)` without a `project` argument
 * read the in-memory candidate rather than a stale on-disk `project.json`.
 */
export function withCandidateProject<T>(dir: string, project: JsonObject, fn: () => T): T {
  const entry = { dir: resolve(dir), project };
  candidateStack.push(entry);
  try {
    return fn();
  } finally {
    candidateStack.pop();
  }
}

function resolveProjectRecord(dir: string, project?: JsonObject): JsonObject | null {
  if (project !== undefined) return project;
  const resolved = resolve(dir);
  for (let i = candidateStack.length - 1; i >= 0; i--) {
    if (candidateStack[i]!.dir === resolved) return candidateStack[i]!.project;
  }
  const file = join(resolved, 'project.json');
  try {
    if (!lstatSync(file).isFile()) return null;
    const parsed = parseJsonObjectBytes(readFileSync(file));
    return parsed.ok ? parsed.value : null;
  } catch {
    return null;
  }
}

function failBinding(path: string, detail: string): CollectionBindingVerification {
  return {
    valid: false,
    boundCollection: null,
    bindingFile: null,
    finding: {
      code: 'JOB_RECORD_COLLECTION_EXTERNAL',
      path,
      message: `${path}: ${detail}; bind the current ../../collection.json with rig-create collection-binding <member dir>`,
    },
  };
}

export function verifyCollectionBinding(
  dir: string,
  project: JsonObject,
  options: { readonly requireBindingWhenExternal?: boolean } = {},
): CollectionBindingVerification {
  const external = readExternalCollection(dir);
  const hasPointer = project.collection_binding !== undefined && project.collection_binding !== null;

  if (!hasPointer) {
    if (external.liveMember && options.requireBindingWhenExternal) {
      return failBinding(
        'project.json',
        "a member record's inherited answers depend on ../../collection.json, which the project-relative closure cannot seal without collection_binding",
      );
    }
    if (!external.liveMember && options.requireBindingWhenExternal && projectUsesCollection(project)) {
      return failBinding(
        'collection_binding',
        'member record references a collection without a retained collection_binding',
      );
    }
    return { valid: true, boundCollection: null, bindingFile: null, finding: null };
  }

  if (!isObject(project.collection_binding)) {
    return failBinding('collection_binding', 'collection_binding must be an object with path, sha256, spec, and collection_sha256');
  }
  const pointer = project.collection_binding;
  if (pointer.spec !== COLLECTION_BINDING_SPEC) {
    return failBinding('collection_binding.spec', `collection_binding.spec is ${JSON.stringify(pointer.spec ?? null)}, expected ${COLLECTION_BINDING_SPEC}`);
  }
  if (typeof pointer.path !== 'string' || !isValidCollectionBindingPath(pointer.path)) {
    return failBinding('collection_binding.path', 'collection_binding.path must be a safe project-relative .json path outside ignored roots');
  }
  if (typeof pointer.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pointer.sha256)) {
    return failBinding('collection_binding.sha256', 'collection_binding.sha256 must be a 64-character lowercase hex sha256');
  }
  if (typeof pointer.collection_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pointer.collection_sha256)) {
    return failBinding('collection_binding.collection_sha256', 'collection_binding.collection_sha256 must be a 64-character lowercase hex sha256');
  }

  const fileRead = readRegularBindingFile(dir, pointer.path);
  if (!fileRead.ok) {
    return failBinding('collection_binding.path', fileRead.reason);
  }
  const actualSha256 = sha256Hex(fileRead.bytes);
  if (actualSha256 !== pointer.sha256) {
    return failBinding('collection_binding.sha256', `${pointer.path} sha256 is ${actualSha256}, not bound ${pointer.sha256}`);
  }

  const parsed = parseJsonObjectBytes(fileRead.bytes);
  if (!parsed.ok) {
    return failBinding(pointer.path, `invalid JSON in ${pointer.path}: ${parsed.error}`);
  }
  const snapshot = parsed.value;
  if (snapshot.schema !== COLLECTION_BINDING_SPEC) {
    return failBinding(pointer.path, `${pointer.path} schema is ${JSON.stringify(snapshot.schema ?? null)}, expected ${COLLECTION_BINDING_SPEC}`);
  }
  if (!isObject(snapshot.collection) || typeof snapshot.collection.name !== 'string' || snapshot.collection.name.trim() === '') {
    return failBinding(pointer.path, `${pointer.path} collection.name must be a non-empty string`);
  }
  if (snapshot.collection.sha256 !== pointer.collection_sha256) {
    return failBinding(pointer.path, `${pointer.path} collection.sha256 does not match collection_binding.collection_sha256`);
  }
  if (typeof project.name !== 'string' || project.name.trim() === '' || snapshot.member !== project.name) {
    return failBinding(pointer.path, `${pointer.path} member ${JSON.stringify(snapshot.member ?? null)} does not match project.name ${JSON.stringify(project.name ?? null)}`);
  }
  if (project.collection !== undefined && project.collection !== null && project.collection !== snapshot.collection.name) {
    return failBinding('collection', `project.collection ${JSON.stringify(project.collection)} does not match bound collection '${snapshot.collection.name}'`);
  }
  if (external.liveMember && basename(resolve(dir)) !== project.name) {
    return failBinding('name', `member folder '${basename(resolve(dir))}' does not match project.name '${project.name}'`);
  }

  const normalizedSnapshotInterview = extractCollectionInterviewSnapshot({ interview: snapshot.interview });
  if (normalizedSnapshotInterview === null || !isDeepStrictEqual(snapshot.interview, normalizedSnapshotInterview)) {
    return failBinding(pointer.path, `${pointer.path} interview snapshot is malformed`);
  }
  if (!isObject(snapshot.inherited_answers)) {
    return failBinding(pointer.path, `${pointer.path} inherited_answers must be an object`);
  }

  const boundCollection: JsonObject = {
    schema: COLLECTION_SCHEMA,
    name: snapshot.collection.name,
    interview: snapshot.interview,
  };
  const fromSnapshot = extractInheritedAnswers(project, boundCollection);
  if (!fromSnapshot.ok) {
    return failBinding(pointer.path, fromSnapshot.reason);
  }
  if (!matchesBoundInheritedAnswers(snapshot.inherited_answers, fromSnapshot)) {
    return failBinding(pointer.path, `${pointer.path} inherited_answers does not match the member's inherited items and bound interview`);
  }

  // In a live member root (<collection>/members/<name>), external ../../collection.json
  // must exist, parse cleanly, and match the bound snapshot byte-for-byte and answer-for-answer.
  if (external.liveMember) {
    if (!external.exists || external.collection === null || external.sha256 === null) {
      return failBinding('collection_binding', `external ../../collection.json is missing or unreadable (${external.error ?? 'missing'})`);
    }
    if (external.collection.schema !== COLLECTION_SCHEMA) {
      return failBinding('collection_binding', `external ../../collection.json schema is ${JSON.stringify(external.collection.schema ?? null)}, not ${COLLECTION_SCHEMA}`);
    }
    if (external.collection.name !== snapshot.collection.name) {
      return failBinding('collection_binding', `external ../../collection.json name is ${JSON.stringify(external.collection.name ?? null)}, not bound '${snapshot.collection.name}'`);
    }
    if (!hasMemberRegistration(external.collection, project.name)) {
      return failBinding('collection_binding', `member '${project.name}' is not listed in external ../../collection.json members[]`);
    }
    if (external.sha256 !== pointer.collection_sha256) {
      return failBinding('collection_binding.collection_sha256', `external ../../collection.json sha256 changed from bound ${pointer.collection_sha256} to ${external.sha256}`);
    }
    const externalInterview = extractCollectionInterviewSnapshot(external.collection);
    if (externalInterview === null || !isDeepStrictEqual(snapshot.interview, externalInterview)) {
      return failBinding(pointer.path, `${pointer.path} interview/history snapshot differs from external ../../collection.json`);
    }
    const fromExternal = extractInheritedAnswers(project, external.collection);
    if (!fromExternal.ok || !matchesBoundInheritedAnswers(snapshot.inherited_answers, fromExternal)) {
      return failBinding(pointer.path, `${pointer.path} inherited_answers differs from external ../../collection.json`);
    }
  }

  return {
    valid: true,
    boundCollection,
    bindingFile: { path: pointer.path, sha256: pointer.sha256 },
    finding: null,
  };
}

/**
 * Loads the collection record for `dir`:
 * - In a live member root (`basename(dirname(dir)) === 'members'`), reads ONLY
 *   the external `../../collection.json` and never falls back to a bound snapshot
 *   if the external file is missing or malformed.
 * - Outside a live member root (such as an isolated `retained` root), returns the
 *   verified bound collection snapshot when `project.collection_binding` is valid.
 */
export function loadCollectionForDir(dir: string, project?: JsonObject): JsonObject | null {
  if (isLiveMemberRoot(dir)) {
    const external = readExternalCollection(dir);
    return external.collection;
  }
  const record = resolveProjectRecord(dir, project);
  if (record === null || record.collection_binding === undefined || record.collection_binding === null) {
    return null;
  }
  const verified = verifyCollectionBinding(dir, record);
  return verified.valid ? verified.boundCollection : null;
}

export function checkCollectionBinding(
  dir: string,
  project: JsonObject,
  refusals: { code: string; path: string; message: string }[],
): void {
  if (project.collection_binding === undefined) return;
  const verified = verifyCollectionBinding(dir, project);
  if (!verified.valid && verified.finding !== null) {
    refusals.push(verified.finding);
  }
}
