import { requireBindingDestination, saveBinding } from './collection-binding-commit.ts';
import { acquireSharedWriteLock, acquireWriteLockWithRetry, type CollectionBindingWriteHooks } from './collection-binding-lock.ts';
import { DEFAULT_COLLECTION_BINDING_PATH } from './collection-binding-reader.ts';
import {
  inputsStillMatch, prepareBinding, projectRecordFile, resolveMemberRoot, type CollectionBindingResult,
} from './collection-binding-snapshot.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';

export type { CollectionBindingPointer, CollectionBindingResult } from './collection-binding-snapshot.ts';
export type { CollectionBindingWriteHooks } from './collection-binding-lock.ts';
export {
  COLLECTION_BINDING_SPEC,
  COLLECTION_SCHEMA,
  DEFAULT_COLLECTION_BINDING_PATH,
  IGNORED_BINDING_ROOTS,
  checkCollectionBinding,
  externalCollectionFile,
  extractCollectionInterviewSnapshot,
  extractInheritedAnswers,
  isLiveMemberRoot,
  isValidCollectionBindingPath,
  loadCollectionForDir,
  projectUsesCollection,
  readExternalCollection,
  readRegularBindingFile,
  sha256Hex,
  verifyCollectionBinding,
  withCandidateProject,
  type CollectionBindingFinding,
  type CollectionBindingVerification,
} from './collection-binding-reader.ts';

export const COLLECTION_BINDING_HELP = `collection-binding:
  rig-create collection-binding [<member dir>] [--out <project-relative .json path>]
    bind ../../collection.json and inherited answers into the member record (default: evidence/collection-binding.json)`;

function usage(why: string): never {
  refuse('COLLECTION_BINDING_USAGE', `collection-binding: ${why}; usage: rig-create collection-binding [<member dir>] [--out <path>]`, USAGE_EXIT);
}

export function writeCollectionBinding(
  targetDir: string,
  options: {
    readonly out?: string;
    readonly now?: number;
    readonly waitMs?: number;
    readonly hooks?: CollectionBindingWriteHooks;
  } = {},
): CollectionBindingResult {
  const now = options.now ?? Date.now();
  const outPath = options.out === undefined ? DEFAULT_COLLECTION_BINDING_PATH : options.out;
  const waitMs = options.waitMs ?? 2000;
  if (!Number.isFinite(now) || !Number.isFinite(waitMs)) usage('expected finite clock and wait values');
  const dir = resolveMemberRoot(targetDir);
  requireBindingDestination(dir, outPath);
  projectRecordFile(dir);

  // Bound or contended writers must hold the lock before reading either record.
  // Otherwise validate first to avoid touching directory metadata on refusal.
  let release = acquireSharedWriteLock(dir, waitMs, options.hooks);
  try {
    requireBindingDestination(dir, outPath);
    let snapshot = prepareBinding(dir, outPath);
    if (release === null) {
      release = acquireWriteLockWithRetry(dir, waitMs, options.hooks);
      if (!inputsStillMatch(snapshot)) snapshot = prepareBinding(dir, outPath);
    }
    saveBinding(snapshot, now);
    return snapshot.result;
  } finally {
    release?.();
  }
}

export function collectionBindingCommand(args: string[], now = Date.now()): string {
  const positional: string[] = [];
  let out: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (typeof arg !== 'string') usage('expected a string argument');
    if (arg === '--out') {
      const value = args[++i];
      if (typeof value !== 'string' || value.startsWith('-')) usage('--out needs a path');
      if (out !== undefined) usage('duplicate --out');
      out = value;
    } else if (arg.startsWith('--out=')) {
      const value = arg.slice('--out='.length);
      if (!value) usage('--out needs a path');
      if (out !== undefined) usage('duplicate --out');
      out = value;
    } else if (arg.startsWith('-')) {
      refuse('UNKNOWN_OPTION', `collection-binding does not take ${arg}`, USAGE_EXIT);
    } else {
      positional.push(arg);
    }
  }
  if (positional.length > 1) {
    usage('takes at most one member directory');
  }
  const result = writeCollectionBinding(positional[0] ?? '.', { ...(out === undefined ? {} : { out }), now });
  return JSON.stringify(result.binding);
}
