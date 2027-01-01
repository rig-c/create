import type { JobOwnerHost } from '@rig-c/review/job-host';
import { closeStorePresent, stoppedCloseDescriptor } from './job-close-host-files.ts';
import { refuse } from './refusal.ts';

export type StoppedCloseAttachment =
  | { kind: 'stopped-store'; host: JobOwnerHost; finish: () => void }
  | { kind: 'absent-store' };

interface StoppedCloseOptions {
  stateDir: string;
  canonicalStateDir: () => string;
  expected: { jobId: string; origin: string; listenerIncarnation: string };
  failure: { phase: string; reason: string };
  start: () => Promise<JobOwnerHost>;
  checkUnchanged: () => void;
  refuseAttach: () => never;
  refuseIncarnation: (host: JobOwnerHost) => never;
}

/** Retire an older bound job without starting an empty store or leaving a new live descriptor. */
export async function retireStoppedCloseHost({
  stateDir, canonicalStateDir, expected, failure, start, checkUnchanged, refuseAttach, refuseIncarnation,
}: StoppedCloseOptions): Promise<StoppedCloseAttachment> {
  const missing = failure.phase === 'state' && failure.reason === 'missing';
  const closed = failure.phase === 'state' && failure.reason === 'closed';
  const restart = failure.reason === 'probe' && (failure.phase === 'record' || failure.phase === 'probe')
    || failure.reason === 'missing' && failure.phase === 'record';
  if ((!missing && !closed && !restart) || (missing && stateDir !== canonicalStateDir())) return refuseAttach();

  let hasStore: boolean;
  try { hasStore = closeStorePresent(stateDir); }
  catch { return refuseAttach(); }
  if (missing) {
    if (hasStore) refuseAttach();
    return { kind: 'absent-store' };
  }
  if (!hasStore) refuseAttach();

  let saved: ReturnType<typeof stoppedCloseDescriptor>;
  try { saved = stoppedCloseDescriptor(stateDir, expected.jobId); }
  catch { return refuseAttach(); }
  if (saved.descriptor) {
    for (const field of ['jobId', 'origin', 'listenerIncarnation'] as const) {
      const actual = saved.descriptor[field];
      if (actual !== expected[field]) {
        refuse('JOB_HOST_REUSE_MISMATCH', `project.json: ${field} expected=${JSON.stringify(expected[field])} found=${JSON.stringify(actual ?? null)}; restore the bound host configuration, then run rig-create job close`);
      }
    }
  }
  if (closed) return { kind: 'absent-store' };

  const restore = (): void => {
    try { saved.restore(); }
    catch { return refuseAttach(); }
  };
  let host: JobOwnerHost;
  try { host = await start(); }
  catch {
    restore();
    return refuseAttach();
  }
  const finish = (): void => {
    try { host.stop(); }
    finally { restore(); }
  };
  try { checkUnchanged(); }
  catch (error) { finish(); throw error; }
  if (host.reused || host.session.jobId !== expected.jobId) {
    finish();
    refuseIncarnation(host);
  }
  return { kind: 'stopped-store', host, finish };
}
