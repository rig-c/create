import { randomUUID } from 'node:crypto';
import {
  chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync,
  writeFileSync, type Stats,
} from 'node:fs';
import { join } from 'node:path';
import { COLLECTION_SCHEMA } from './collection-binding-reader.ts';
import { tryJobDirectoryLock } from './job-outbox-storage.ts';
import { registrationObject } from './registration-json.ts';
import { Refusal, refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

interface CollectionSource {
  readonly file: string;
  readonly entry: Stats;
  readonly bytes: Buffer;
  readonly value: JsonObject;
}

function sameEntry(left: Stats | undefined, right: Stats): boolean {
  return left !== undefined && left.dev === right.dev && left.ino === right.ino;
}

function readRegularRecord(file: string): { entry: Stats; bytes: Buffer } {
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const entry = fstatSync(descriptor);
    if (!entry.isFile()) throw new Error('restore collection.json as a regular file without symlinks');
    return { entry, bytes: readFileSync(descriptor) };
  } finally {
    closeSync(descriptor);
  }
}

export function readCollectionRegistrationSource(dir: string): CollectionSource {
  const file = join(dir, 'collection.json');
  let source: ReturnType<typeof readRegularRecord>;
  let value: JsonObject;
  try {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry) refuse('INIT_NOT_A_COLLECTION', `${dir} is not a collection: it has no collection.json (make one with rig-create init --collection <dir>)`);
    if (!entry.isFile()) throw new Error('restore collection.json as a regular file without symlinks');
    source = readRegularRecord(file);
    value = registrationObject(source.bytes);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    refuse('INIT_NOT_A_COLLECTION', `${file}: ${detail}`);
  }
  if (value.schema !== COLLECTION_SCHEMA) {
    refuse('INIT_NOT_A_COLLECTION', `${file}: schema is ${JSON.stringify(value.schema ?? null)}, not ${COLLECTION_SCHEMA}`);
  }
  return { file, value, ...source };
}

export function assertAvailableMemberDirectory(collectionDir: string, collectionName: string, name: string): void {
  const parent = join(collectionDir, 'members');
  const entry = lstatSync(parent, { throwIfNoEntry: false });
  if (entry && (!entry.isDirectory() || lstatSync(join(parent, '.git'), { throwIfNoEntry: false }))) {
    refuse('INIT_NOT_A_COLLECTION', `${parent}: restore an ordinary members directory in the collection work tree`);
  }
  const dir = join(parent, name);
  if (entry && lstatSync(dir, { throwIfNoEntry: false })) {
    refuse('INIT_MEMBER_EXISTS', `${dir} already exists; collection '${collectionName}' has a folder for '${name}'`);
  }
}

function assertUnchanged(source: CollectionSource): void {
  try {
    const current = readRegularRecord(source.file);
    if (sameEntry(current.entry, source.entry) && current.bytes.equals(source.bytes)) return;
  } catch { /* A missing or non-regular destination also changed. */ }
  refuse('INIT_COLLECTION_DIRTY', `${source.file} changed while registering the member; review it before retrying`);
}

export function withCollectionMemberRegistration<T>(
  source: CollectionSource,
  register: (transaction: { assertUnchanged: () => void; publish: () => void }) => T,
): T {
  // Pin and member registration both replace collection.json.
  const release = tryJobDirectoryLock(`${source.file}.pin.lock`);
  if (!release) refuse('INIT_COLLECTION_DIRTY', `${source.file} has an active collection writer; retry when it finishes`);
  const verify = () => assertUnchanged(source);
  const publish = () => {
    const temp = `${source.file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(source.value, null, 2)}\n`, { flag: 'wx' });
      chmodSync(temp, source.entry.mode & 0o777);
      verify();
      renameSync(temp, source.file);
    } finally {
      rmSync(temp, { force: true });
    }
  };
  try {
    verify();
    return register({ assertUnchanged: verify, publish });
  } finally {
    release();
  }
}

export function writeNewMemberDirectory<T>(
  collectionDir: string, collectionName: string, name: string, write: (dir: string) => T,
): T {
  const parent = join(collectionDir, 'members');
  assertAvailableMemberDirectory(collectionDir, collectionName, name);
  try { mkdirSync(parent); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  assertAvailableMemberDirectory(collectionDir, collectionName, name);
  const parentEntry = lstatSync(parent);
  const dir = join(parent, name);
  try { mkdirSync(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') assertAvailableMemberDirectory(collectionDir, collectionName, name);
    throw error;
  }
  const entry = lstatSync(dir);
  try {
    return write(dir);
  } catch (error) {
    if (sameEntry(lstatSync(parent, { throwIfNoEntry: false }), parentEntry)
      && sameEntry(lstatSync(dir, { throwIfNoEntry: false }), entry)) {
      rmSync(dir, { recursive: true });
    }
    throw error;
  }
}
