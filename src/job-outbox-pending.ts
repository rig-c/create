import { closeSync, constants, fsyncSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync, lstatSync, readdirSync, realpathSync } from './check-reads.ts';
import { join } from 'node:path';
import { publicationProject, isSha256, readProjectBytes } from './job-outbox-json.ts';
import { privatePublicationDirectory, readReceipt } from './job-outbox-receipt.ts';
import { assertPublicationSelection, publicationVersionHash, resultVersionHash, validPublicationResult } from './job-outbox-result.ts';
import {
  acquireJobLock, assertPrivateFile, ensureJobPrivateIgnores, isRecordResult, jobHash, jobPrivateRoot, privateDirectory,
  syncDirectory, writePrivateJson, type PendingPublication, type PublicationResult, type WriterBinding,
} from './job-outbox-storage.ts';
import { isJsonObject } from './job-outbox-version.ts';
import { requireOwnerLanguage } from './owner-language.ts';
import { Refusal, refuse } from './refusal.ts';

export function enqueuePublication<R extends PublicationResult>(
  root: string, binding: WriterBinding, result: R, intentBytes?: Buffer, commit?: string,
  options: { privateIgnoresChecked?: boolean } = {},
): PendingPublication & { result: R } {
  const bytes = intentBytes ?? readProjectBytes(root);
  const project = publicationProject(bytes);
  requireOwnerLanguage(project);
  const recordHash = jobHash(bytes);
  const versionHash = resultVersionHash(project, result, recordHash);
  if (versionHash === null) refuse('JOB_PUBLICATION_INVALID', 'project.json: publication version is absent; restore the recorded rig/post before publishing');
  assertPublicationSelection(project, result);
  const id = jobHash(JSON.stringify([binding.jobId, versionHash, result]));
  const previous = intentBytes ? publicationVersionHash(readProjectBytes(root), result) : null;
  const pending: PendingPublication & { result: R } = {
    schema: 'rig-create/job-pending@1', root: realpathSync(root), id, jobId: binding.jobId, origin: binding.origin,
    identity: binding.identity, recordHash, versionHash,
    ...(commit !== undefined ? { commit } : {}),
    ...(intentBytes && previous !== versionHash ? { previousVersionHash: previous ?? undefined } : {}),
    result, failure: null, phase: intentBytes ? 'intent' : 'pending',
  };
  assertPending(pending, pending.root, id);
  const path = pendingPath(root, id);
  const existing = privatePublicationDirectory(root, 'outbox') && lstatSync(path, { throwIfNoEntry: false })
    ? readReceipt(path) as PendingPublication & { result: R } : undefined;
  if (existing) assertPending(existing, pending.root, id);
  if (!options.privateIgnoresChecked) ensureJobPrivateIgnores(root);
  if (existing) return existing;
  writePrivateJson(path, pending);
  return pending;
}

function currentVersionHash(root: string, entry: PendingPublication): string | null {
  return publicationVersionHash(readProjectBytes(root), entry.result);
}

function pendingPath(root: string, id: string): string {
  if (!isSha256(id)) refuse('JOB_OUTBOX_INVALID', 'project.json: invalid pending identity; restore the writer-owned outbox');
  return join(jobPrivateRoot(root), 'outbox', `${id}.json`);
}

function assertPending(entry: PendingPublication, canonicalRoot: string, id: string): void {
  if (entry?.schema !== 'rig-create/job-pending@1' || !isSha256(entry.id) || entry.id !== id
    || entry.phase !== undefined && entry.phase !== 'intent' && entry.phase !== 'pending'
    || entry.root !== canonicalRoot || !isSha256(entry.recordHash)
    || entry.versionHash !== undefined && !isSha256(entry.versionHash)
    || entry.previousVersionHash !== undefined && !isSha256(entry.previousVersionHash)
    || entry.commit !== undefined && (typeof entry.commit !== 'string' || !/^[a-f0-9]{40}$/.test(entry.commit))
    || entry.generation !== undefined && (!Number.isSafeInteger(entry.generation) || entry.generation < 0)
    || !validPublicationResult(entry.result) || !entry.identity || typeof entry.identity !== 'object' || Array.isArray(entry.identity)
    || entry.failure != null && (typeof entry.failure.code !== 'string' || !entry.failure.code || typeof entry.failure.message !== 'string')
    || isRecordResult(entry.result) && entry.versionHash !== undefined && entry.versionHash !== entry.recordHash
    || entry.result.selector?.kind === 'current' && entry.result.selector.record !== entry.recordHash
    || entry.generationKeyed !== undefined && (entry.generationKeyed !== true || entry.result.selector?.kind !== 'current')) {
    refuse('JOB_OUTBOX_INVALID', 'project.json: malformed pending publication; restore the writer-owned outbox before reconciling');
  }
}

/** A dangling link is an unsafe outbox, even when the target does not exist. */
function pendingDirectory(root: string): string | undefined {
  return privatePublicationDirectory(root, 'outbox');
}

export function pendingPublications(root: string, recoverIntents = false): PendingPublication[] {
  const directory = pendingDirectory(root);
  if (!directory) return [];
  const canonicalRoot = realpathSync(root);
  const entries = readdirSync(directory).filter(name => name.endsWith('.json')).sort().map(name => {
    const entry = readReceipt(join(directory, name)) as PendingPublication;
    assertPending(entry, canonicalRoot, name.slice(0, -'.json'.length));
    return entry;
  });
  return entries.flatMap(entry => {
    if (!entry.versionHash) {
      if (jobHash(readProjectBytes(root)) !== entry.recordHash) refuse('JOB_OUTBOX_INVALID', 'project.json: legacy receipt cannot identify its version after later edits; restore its original receipt/source before reconciling');
      entry.versionHash = currentVersionHash(root, entry) ?? undefined;
    }
    if (entry.phase === 'intent' && uncommitted(root, entry)) {
      if (recoverIntents) discardIntent(root, entry);
      return [];
    }
    return [entry];
  });
}

function uncommitted(root: string, entry: PendingPublication): boolean {
  const bytes = readProjectBytes(root);
  const project = publicationProject(bytes);
  const current = resultVersionHash(project, entry.result, bytes);
  const selector = entry.result.selector;
  // An absent output can precede the first write. A damaged one cannot prove the write never happened.
  if (current === null && selector?.kind === 'current' && project.current !== undefined
    && (!isJsonObject(project.current) || Object.hasOwn(project.current, selector.output))) {
    refuse('JOB_PUBLICATION_INVALID', `project.json: restore current.${selector.output} and its files before recovering the publication`);
  }
  return current === null || current === entry.previousVersionHash;
}

function discardIntent(root: string, entry: PendingPublication): void {
  const log = join(jobPrivateRoot(root), 'discarded-intents.jsonl');
  if (lstatSync(log, { throwIfNoEntry: false })) assertPrivateFile(log);
  const fd = openSync(log, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify({ id: entry.id, versionHash: entry.versionHash, event: 'intent-not-committed' })}\n`);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  rmSync(pendingPath(root, entry.id), { force: true });
  syncDirectory(join(jobPrivateRoot(root), 'outbox'));
}

export function cancelUncommittedIntent(root: string, entry: PendingPublication | null): void {
  if (entry && pendingDirectory(root) && existsSync(pendingPath(root, entry.id)) && uncommitted(root, entry)) discardIntent(root, entry);
}

/** Receipt updates and reconciliation never rewrite the published project. */
export function failPublication(root: string, entry: PendingPublication, failure: PendingPublication['failure']): void {
  writePrivateJson(pendingPath(root, entry.id), { ...entry, failure });
}

/** Explicit close recovery retains the complete failed receipt; it never acknowledges publication. */
export function retireRefusedPublications(root: string, entries: PendingPublication[]): void {
  const canonicalRoot = realpathSync(root);
  const planned: { entry: PendingPublication; pending: string; path: string; exists: boolean }[] = [];
  for (const entry of entries) {
    if (!entry.failure) refuse('JOB_PUBLISH_PENDING', 'project.json: an unfailed publication cannot be retired; run rig-create job reconcile first');
    assertPending(entry, canonicalRoot, entry.id);
    pendingDirectory(root);
    privatePublicationDirectory(root, 'retired-publications');
    const directory = join(jobPrivateRoot(root), 'retired-publications');
    privateDirectory(directory);
    const pending = pendingPath(root, entry.id);
    const receipt = JSON.stringify(entry);
    // The active ID deduplicates pending work. A later retirement of that ID
    // may carry a different generation or failure. Keep the first path readable.
    let path = join(directory, `${entry.id}.json`);
    if (existsSync(path) && JSON.stringify(readReceipt(path)) !== receipt) {
      path = join(directory, `${entry.id}-${jobHash(receipt)}.json`);
    }
    const exists = existsSync(path);
    if (exists && JSON.stringify(readReceipt(path)) !== receipt) {
      refuse('JOB_OUTBOX_INVALID', 'project.json: retirement identity conflicts with a retained receipt; restore the original writer-owned archive');
    }
    planned.push({ entry, pending, path, exists });
  }
  for (const { entry, pending, path, exists } of planned) {
    if (!exists) writePrivateJson(path, entry);
    rmSync(pending);
    syncDirectory(join(jobPrivateRoot(root), 'outbox'));
  }
}

export async function reconcilePublication(root: string, entry: PendingPublication,
  publish: (entry: PendingPublication) => Promise<unknown>): Promise<void> {
  const bytes = readProjectBytes(root);
  if (publicationVersionHash(bytes, entry.result) !== entry.versionHash) {
    refuse('JOB_PUBLICATION_STALE', 'project.json: the pending version entry is absent or changed; restore that retained version and its files before rig-create job reconcile');
  }
  const recordHash = jobHash(bytes);
  if (recordHash !== entry.recordHash) {
    entry.recordHash = recordHash;
    delete entry.generation;
    delete entry.commit;
    if (!isRecordResult(entry.result) && entry.result.selector?.kind === 'current') {
      entry.result = { ...entry.result, selector: { ...entry.result.selector, record: recordHash } };
    }
  }
  entry.phase = 'pending';
  failPublication(root, entry, entry.failure);
  await publish(entry);
  rmSync(pendingPath(root, entry.id));
  syncDirectory(join(jobPrivateRoot(root), 'outbox'));
}

export function pendingPublicationHoles(root: string, readOnly = false): { code: string; path: string; message: string }[] {
  try {
    if (!existsSync(root) || !pendingDirectory(root)) return [];
    const release = readOnly ? null : acquireJobLock(root, false);
    let entries: PendingPublication[];
    try { entries = pendingPublications(root, release !== null); }
    finally { release?.(); }
    return entries.map(entry => {
      const changed = currentVersionHash(root, entry) !== entry.versionHash;
      return {
        code: changed ? 'JOB_PUBLICATION_STALE' : 'JOB_PUBLISH_PENDING', path: 'project.json',
        message: `project.json: HOLE publication ${entry.id} for version hash ${entry.versionHash} ${changed ? 'has a changed or missing version' : 'is pending'}${entry.failure ? ` (${entry.failure.code}: ${entry.failure.message})` : ''}; restore the retained version/files and run rig-create job reconcile`,
      };
    });
  } catch (error) {
    if (error instanceof Refusal && error.code === 'JOB_PUBLICATION_INVALID') {
      return [{ code: error.code, path: 'project.json', message: error.message }];
    }
    return [{ code: 'JOB_OUTBOX_INVALID', path: 'project.json', message: 'project.json: HOLE private publication outbox is unreadable; restore its owner-only bytes before rig-create job reconcile' }];
  }
}
