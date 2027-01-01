import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { finiteFragment } from './choices-fragments.ts';
import { decodeRecordObject } from './record-json.ts';
import type { JsonObject } from './templates.ts';

interface CloseFile {
  info: Stats;
  bytes: Buffer;
}

export function readCloseFile(path: string, privateFile = false): CloseFile | null {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return null;
  if (!entry.isFile()) throw Error('expected a regular file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || !sameEntry(info, entry) || (privateFile && !ownerOnly(info))) {
      throw Error('expected the inspected regular file');
    }
    return { info, bytes: readFileSync(fd) };
  } finally { closeSync(fd); }
}

export function closeFileObject(file: CloseFile | null): JsonObject {
  if (!file) throw Error('missing JSON file');
  const value = decodeRecordObject(file.bytes);
  if (!finiteFragment(value)) throw Error('expected finite numbers');
  return value;
}

export function closeFileUnchanged(path: string, saved: CloseFile | null, privateFile = false): boolean {
  try {
    const current = readCloseFile(path, privateFile);
    return saved && current
      ? sameEntry(saved.info, current.info) && saved.bytes.equals(current.bytes)
      : saved === current;
  } catch { return false; }
}

function sameEntry(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function ownerOnly(info: Stats): boolean {
  return (info.mode & 0o077) === 0 && (!process.getuid || info.uid === process.getuid());
}

/** Check ancestors even when the final directory is absent under a dangling link. */
function stateDirectory(path: string): Stats | undefined {
  if (resolve(path) !== path) throw Error('expected an absolute directory');
  const entry = lstatSync(path, { throwIfNoEntry: false });
  let existing = path;
  while (!lstatSync(existing, { throwIfNoEntry: false })) existing = dirname(existing);
  if (realpathSync(existing) !== existing || !lstatSync(existing).isDirectory()) throw Error('unsafe state directory');
  return entry;
}

export function closeStorePresent(state: string): boolean {
  if (!stateDirectory(state)) return false;
  const store = lstatSync(join(state, 'jobs.sqlite'), { throwIfNoEntry: false });
  if (!store) return false;
  if (!store.isFile()) throw Error('unsafe state store');
  return true;
}

/** Keep the old descriptor byte-identical and never restore it through a replaced state directory. */
export function stoppedCloseDescriptor(state: string, jobId: string): {
  descriptor: JsonObject | undefined;
  restore: () => void;
} {
  if (!jobId || jobId.includes('\0') || /[/\\]/.test(jobId)) throw Error('expected a single job id');
  const stateInfo = stateDirectory(state);
  if (!stateInfo) throw Error('missing state directory');
  const control = join(state, 'job-ui');
  const controlInfo = stateDirectory(control);
  const path = join(control, `${jobId}.json`);
  const saved = readCloseFile(path, true);
  const descriptor = saved ? closeFileObject(saved) : undefined;

  return {
    descriptor,
    restore: () => {
      const currentState = stateDirectory(state);
      const currentControl = stateDirectory(control);
      if (!currentState || !sameEntry(currentState, stateInfo)
        || (controlInfo && (!currentControl || !sameEntry(currentControl, controlInfo)))) {
        throw Error('stopped close descriptor directory changed');
      }
      const current = readCloseFile(path, true);
      if (!saved) {
        if (current) rmSync(path);
        return;
      }
      if (current?.bytes.equals(saved.bytes)) return;
      const temporary = `${path}.${randomUUID()}.restore.tmp`;
      writeFileSync(temporary, saved.bytes, { flag: 'wx', mode: 0o600 });
      try { renameSync(temporary, path); }
      finally { rmSync(temporary, { force: true }); }
    },
  };
}
