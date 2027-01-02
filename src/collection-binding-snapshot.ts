import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { PROJECT_SCHEMA } from './check-project-record.ts';
import { isBindingPathString, isLiveMemberRoot, parseJsonObjectBytes, readExternalCollection, sha256Hex } from './collection-binding-files.ts';
import { extractCollectionInterviewSnapshot, extractInheritedAnswers, hasMemberRegistration } from './collection-binding-interview.ts';
import { COLLECTION_BINDING_SPEC, COLLECTION_SCHEMA } from './collection-binding-reader.ts';
import { Refusal, refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export interface CollectionBindingPointer {
  readonly path: string;
  readonly sha256: string;
  readonly spec: typeof COLLECTION_BINDING_SPEC;
  readonly collection_sha256: string;
}

export interface CollectionBindingResult {
  readonly dir: string;
  readonly collection: string;
  readonly member: string;
  readonly binding: CollectionBindingPointer;
}

function missingProject(dir: string): never {
  refuse('PROJECT_JSON_MISSING', `${join(dir, 'project.json')} does not exist; run collection-binding in a member project folder`);
}

export function resolveMemberRoot(targetDir: string): string {
  if (!isBindingPathString(targetDir)) {
    refuse('COLLECTION_BINDING_PATH_INVALID', 'collection-binding: use a valid member directory path');
  }
  const dir = resolve(targetDir);
  try {
    if (lstatSync(dir).isSymbolicLink() || (isLiveMemberRoot(dir) && lstatSync(dirname(dir)).isSymbolicLink())) {
      refuse('COLLECTION_BINDING_PATH_INVALID', `collection-binding: ${dir} must not traverse a member symlink`);
    }
    return realpathSync(dir);
  } catch (e) {
    if (e instanceof Refusal) throw e;
    missingProject(dir);
  }
}

export function projectRecordFile(dir: string): string {
  const file = join(dir, 'project.json');
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) missingProject(dir);
    if (!stat.isFile() || realpathSync(file) !== file) {
      refuse('PROJECT_JSON_INVALID', `${file}: must be a regular file without symlinks`);
    }
    return file;
  } catch (e) {
    if (e instanceof Refusal) throw e;
    refuse('PROJECT_JSON_INVALID', `${file}: unreadable project record`);
  }
}

function projectBytes(dir: string): Buffer {
  const file = projectRecordFile(dir);
  try { return readFileSync(file); }
  catch { refuse('PROJECT_JSON_INVALID', `${file}: unreadable project record`); }
}

export interface BindingSnapshot {
  readonly result: CollectionBindingResult;
  readonly project: JsonObject;
  readonly originalProjectBytes: Buffer;
  readonly originalCollectionBytes: Buffer;
  readonly snapshotBytes: Buffer;
}

/** Compare the exact inputs that supplied the snapshot after a deferred lock acquisition. */
export function inputsStillMatch(snapshot: BindingSnapshot): boolean {
  const { dir } = snapshot.result;
  return projectBytes(dir).equals(snapshot.originalProjectBytes)
    && readExternalCollection(dir).rawBytes?.equals(snapshot.originalCollectionBytes) === true;
}

export function prepareBinding(realRoot: string, outPath: string): BindingSnapshot {
  const originalProjectBytes = projectBytes(realRoot);
  const parsed = parseJsonObjectBytes(originalProjectBytes);
  if (!parsed.ok) refuse('PROJECT_JSON_INVALID', `${join(realRoot, 'project.json')}: ${parsed.error}`);
  const project = parsed.value;
  if (project.schema !== PROJECT_SCHEMA) {
    refuse('SCHEMA_UNKNOWN', `schema is ${JSON.stringify(project.schema ?? null)}; collection-binding reads ${PROJECT_SCHEMA}`);
  }

  if (!isLiveMemberRoot(realRoot)) {
    refuse(
      'COLLECTION_BINDING_NOT_A_MEMBER',
      `${realRoot}: not a member project under <collection>/members/<name>/`,
    );
  }
  const external = readExternalCollection(realRoot);
  if (!external.exists || external.collection === null || external.sha256 === null || external.rawBytes === null) {
    refuse(
      'COLLECTION_BINDING_NOT_A_MEMBER',
      `${external.file}: missing or invalid collection.json (${external.error ?? 'missing'})`,
    );
  }
  if (external.collection.schema !== COLLECTION_SCHEMA) {
    refuse(
      'COLLECTION_BINDING_NOT_A_MEMBER',
      `${external.file}: schema is ${JSON.stringify(external.collection.schema ?? null)}, not ${COLLECTION_SCHEMA}`,
    );
  }
  const collectionName =
    typeof external.collection.name === 'string' && external.collection.name.trim() !== ''
      ? external.collection.name
      : null;
  if (collectionName === null) {
    refuse('COLLECTION_BINDING_NOT_A_MEMBER', `${external.file}: collection name is missing`);
  }

  const folderMemberName = basename(realRoot);
  if (typeof project.name !== 'string' || project.name.trim() === '' || project.name !== folderMemberName) {
    refuse(
      'COLLECTION_BINDING_MEMBER_MISMATCH',
      `project.json: project.name ${JSON.stringify(project.name ?? null)} does not match member folder '${folderMemberName}'`,
    );
  }
  if (project.collection !== undefined && project.collection !== null && project.collection !== collectionName) {
    refuse(
      'COLLECTION_BINDING_MEMBER_MISMATCH',
      `project.json: project.collection ${JSON.stringify(project.collection)} does not match parent collection '${collectionName}'`,
    );
  }
  if (!hasMemberRegistration(external.collection, folderMemberName)) {
    refuse(
      'COLLECTION_BINDING_MEMBER_MISMATCH',
      `project.json: member '${folderMemberName}' is not registered in ${external.file} members[]`,
    );
  }

  const interviewSnapshot = extractCollectionInterviewSnapshot(external.collection);
  if (interviewSnapshot === null) {
    refuse('COLLECTION_BINDING_NOT_A_MEMBER', `${external.file}: collection interview structure is malformed`);
  }

  const inherited = extractInheritedAnswers(project, external.collection);
  if (!inherited.ok) {
    refuse('COLLECTION_BINDING_INHERITED_INVALID', `project.json: ${inherited.reason}`);
  }

  const snapshotRecord: JsonObject = {
    schema: COLLECTION_BINDING_SPEC,
    collection: {
      name: collectionName,
      sha256: external.sha256,
    },
    member: folderMemberName,
    interview: interviewSnapshot,
    inherited_answers: inherited.answers,
  };
  const snapshotBytes = Buffer.from(`${JSON.stringify(snapshotRecord, null, 2)}\n`, 'utf8');
  const snapshotSha256 = sha256Hex(snapshotBytes);

  const binding: CollectionBindingPointer = {
    path: outPath,
    sha256: snapshotSha256,
    spec: COLLECTION_BINDING_SPEC,
    collection_sha256: external.sha256,
  };

  return {
    result: { dir: realRoot, collection: collectionName, member: folderMemberName, binding },
    project, originalProjectBytes, originalCollectionBytes: external.rawBytes, snapshotBytes,
  };
}
