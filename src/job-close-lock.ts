import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { acquireJobLock, readWriterBinding, type WriterBinding } from './job-outbox.ts';
import { refuse } from './refusal.ts';

export function assertUnchangedBindingAndRecord(
  root: string,
  file: string,
  binding: WriterBinding,
  original: Buffer,
  verb: 'close' | 'withdraw-act',
  checkRecord = true,
): void {
  const current = readWriterBinding(root);
  if (!current || !isDeepStrictEqual(current, binding)) {
    refuse('JOB_BINDING_INVALID', `project.json: private live-job binding changed during ${verb}; restore the writer-owned binding`);
  }
  if (checkRecord && !readFileSync(file).equals(original)) {
    refuse('JOB_BINDING_INVALID', `project.json: record changed during ${verb}; retry against the current record`);
  }
}

/** How long `job close` waits for another process's job write lock (a restarted host's publication freeze) before refusing. */
export const CLOSE_LOCK_WAIT_MS = 120_000;
const LOCK_POLL_MS = 100;

/** The pid in the live lock owner's token, or null when the lock is absent or not a single owner token. */
function jobLockHolder(root: string): number | null {
  try {
    const owners = readdirSync(join(root, '.rig-create-job-write.lock'));
    return owners.length === 1 && /^\d+-[a-f0-9-]{36}$/.test(owners[0]!) ? Number(owners[0]!.split('-')[0]) : null;
  } catch { return null; }
}

/**
 * Take the job write lock, waiting up to `waitMs` while another live process holds it.
 * A refusal names the holding pid and what clears it; nothing is written before the lock.
 */
export async function acquireJobLockWaiting(root: string, waitMs: number, verb: 'close' | 'withdraw-act', onWait?: (holder: number | null) => void): Promise<() => void> {
  const deadline = Date.now() + Math.max(0, waitMs);
  let waited = false;
  for (;;) {
    const release = acquireJobLock(root, false);
    if (release) return release;
    const holder = jobLockHolder(root);
    if (Date.now() >= deadline) {
      const who = holder === null ? 'another rig-create process' : `live process ${holder}`;
      const after = waitMs > 0 ? `; job ${verb} waited ${Math.ceil(waitMs / 1000)} s` : '';
      refuse('JOB_WRITE_BUSY', `project.json: the job write lock .rig-create-job-write.lock is held by ${who} (a bound writer, job reconcile, or a job open host publishing into the job)${after}; it clears when that process finishes its publication, so retry rig-create job ${verb} then`);
    }
    if (!waited) { onWait?.(holder); waited = true; }
    await Bun.sleep(LOCK_POLL_MS);
  }
}
