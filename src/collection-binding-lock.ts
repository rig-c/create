import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { acquireJobLock, pendingPublications, readWriterBinding } from './job-outbox.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { Refusal, refuse } from './refusal.ts';

export interface CollectionBindingWriteHooks {
  /** Called immediately before attempting to acquire the shared job write lock. */
  readonly beforeLock?: () => void;
  /** Called on each contention retry while waiting for an active writer lock to release. */
  readonly onContention?: () => void;
}

const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepMs(ms: number): void {
  if (ms <= 0) return;
  Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function isLiveJobLockHeld(realRoot: string): boolean {
  const lock = join(realRoot, '.rig-create-job-write.lock');
  try {
    if (!existsSync(lock) || !lstatSync(lock).isDirectory()) return false;
    const owners = readdirSync(lock);
    const owner = owners.length === 1 && /^\d+-[a-f0-9-]{36}$/.test(owners[0]!) ? owners[0]! : null;
    if (!owner) return true;
    try {
      process.kill(Number(owner.split('-')[0]), 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH';
    }
  } catch {
    return false;
  }
}

export function acquireWriteLockWithRetry(
  realRoot: string,
  waitMs: number,
  hooks?: CollectionBindingWriteHooks,
): () => void {
  const deadline = Date.now() + Math.max(0, waitMs);
  for (;;) {
    if (isLiveJobLockHeld(realRoot)) {
      hooks?.onContention?.();
      if (isLiveJobLockHeld(realRoot)) {
        if (Date.now() < deadline) {
          sleepMs(10);
          continue;
        }
        refuse('JOB_WRITE_BUSY', 'project.json: a bound writer holds its publication freeze; wait before retrying');
      }
    }
    try {
      if (readWriterBinding(realRoot)) {
        return acquireBoundJobWrite(realRoot);
      }
      const release = acquireJobLock(realRoot, true)!;
      try {
        if (readWriterBinding(realRoot) && pendingPublications(realRoot, true).length) {
          refuse(
            'JOB_PUBLISH_PENDING',
            'project.json: an earlier committed publication is pending; run rig-create job reconcile before another bound write',
          );
        }
      } catch (error) {
        release();
        throw error;
      }
      return release;
    } catch (error) {
      if (error instanceof Refusal && error.code === 'JOB_WRITE_BUSY') {
        hooks?.onContention?.();
        if (Date.now() < deadline) {
          sleepMs(10);
          continue;
        }
      }
      throw error;
    }
  }
}

/**
 * Acquires the shared `.rig-create-job-write.lock` BEFORE reading `project.json`
 * or `../../collection.json` when the project is bound or a writer lock is active,
 * waiting up to `waitMs` on contention so concurrent writes are serialized rather
 * than overwritten by a stale candidate. When neither a binding nor an active lock
 * is present at entry, defers directory lock creation until validation succeeds so
 * validation refusals leave the member directory metadata (`mtimeMs`/`ctimeMs`) untouched.
 */
export function acquireSharedWriteLock(
  realRoot: string,
  waitMs: number,
  hooks?: CollectionBindingWriteHooks,
): (() => void) | null {
  hooks?.beforeLock?.();
  if (!readWriterBinding(realRoot) && !existsSync(join(realRoot, '.rig-create-job-write.lock'))) {
    return null;
  }
  return acquireWriteLockWithRetry(realRoot, waitMs, hooks);
}
