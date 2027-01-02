import { join } from 'node:path';
import type { JobHostReuseExpectation, JobReviewerBinding } from '@rig-c/review/job-host';
import { privateJson } from './job-outbox.ts';
import { refuse } from './refusal.ts';

export const CANDIDATE_HOST_FINGERPRINT = 'rig-create/candidate-review/1';
export const CANDIDATE_HOST_BINDING_FILE = 'host.json';

export function candidateHostOptions(path: string, reviewer: JobReviewerBinding) {
  return {
    root: join(path, 'package'),
    stateDir: join(path, 'state'),
    fingerprint: CANDIDATE_HOST_FINGERPRINT,
    reviewer,
  };
}

export function candidateHostBinding(path: string): JobHostReuseExpectation | undefined {
  let expected: JobHostReuseExpectation;
  try { expected = privateJson(join(path, CANDIDATE_HOST_BINDING_FILE)) as JobHostReuseExpectation; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const binding = expected !== null && typeof expected === 'object' ? expected.binding : undefined;
  const nominal = candidateHostOptions(path, binding?.reviewer as JobReviewerBinding);
  if (!binding || binding.root !== nominal.root || binding.stateDir !== nominal.stateDir
    || binding.fingerprint !== CANDIDATE_HOST_FINGERPRINT) {
    refuse('JOB_BINDING_INVALID', 'scratch/candidates: restore the private candidate job binding before retiring the candidate');
  }
  return expected;
}
