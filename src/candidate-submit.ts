import { join } from 'node:path';
import type { JobHostOptions, JobOwnerHost } from '@rig-c/review/job-host';
import { jobEvents } from './job-acts.ts';
import { privateJson, writePrivateJson } from './job-outbox.ts';
import { refuse } from './refusal.ts';

export const CANDIDATE_SUBMIT_REFUSED = 'CANDIDATE_REVIEW_SUBMIT_REFUSED';
export const DISCARD_CANDIDATE_SUBMIT = '--discard-refused-candidate-submit';
const FILE = 'submit-refusal.json';

type Observation = Parameters<NonNullable<JobHostOptions['onRefusal']>>[0];

interface RecordedRefusal {
  id: string;
  job_id: string;
  publication_id: string;
  code: string;
  route: string;
  bytes: number;
  limit?: number;
  observed_at: string;
  generation: number | null;
}

export interface CandidateSubmitRefusal extends RecordedRefusal {
  question: string;
  set: string;
  ask: string;
  option: string;
}

export function observeCandidateSubmit(path: string, host: JobOwnerHost, publicationId: string, event: Observation): void {
  const observed_at = new Date().toISOString();
  let generation: number | null = null;
  try { generation = host.session.status().generation; }
  catch { /* The refusal still matters when the store is unavailable. */ }
  writePrivateJson(join(path, FILE), {
    id: crypto.randomUUID(), job_id: host.session.jobId, publication_id: publicationId,
    ...event, observed_at, generation,
  } satisfies RecordedRefusal);
}

export function readCandidateSubmit(path: string, jobId: string, publicationId: string): RecordedRefusal | undefined {
  let row: Partial<RecordedRefusal>;
  try { row = privateJson(join(path, FILE)) as RecordedRefusal; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (!row || typeof row.id !== 'string' || row.job_id !== jobId || row.publication_id !== publicationId
    || typeof row.code !== 'string' || row.route !== '/jobs/:jobId/ui/acts'
    || typeof row.bytes !== 'number' || !Number.isSafeInteger(row.bytes) || row.bytes < 0
    || typeof row.observed_at !== 'string' || !Number.isFinite(Date.parse(row.observed_at))
    || !(row.generation === null || Number.isSafeInteger(row.generation))) {
    refuse('JOB_PRIVATE_STORAGE_INVALID', 'scratch/candidates: restore the private submit refusal bound to this candidate job and publication');
  }
  return row as RecordedRefusal;
}

export async function hasFinalizedCandidateResend(host: JobOwnerHost, refusal: RecordedRefusal): Promise<boolean> {
  try {
    for await (const event of jobEvents(host, true)) {
      if (event.type === 'act' && event.act.kind === 'comments'
        && event.act.jobId === refusal.job_id && event.act.publicationId === refusal.publication_id
        && (refusal.generation === null
          ? Date.parse(event.act.at) > Date.parse(refusal.observed_at)
          : event.generation > refusal.generation)) return true;
    }
  } catch { /* An unreadable event stream cannot establish a finalized resend. */ }
  return false;
}

export function candidateSubmitMessage(row: CandidateSubmitRefusal, mode: 'pick' | 'late' | 'close' = 'pick'): string {
  const subject = `project.json.interview.post.items[${row.question}].guide: candidate ${row.set}/${row.ask}/${row.option} (job ${row.job_id}) has a refused reviewer submit ${row.code} at ${row.route} (${row.bytes} bytes read, observed ${row.observed_at}).`;
  if (mode === 'late') return `${subject} The answer is stored and the candidate host was kept. Ask the reviewer to resend and wait for the comment to finalize on this candidate, then run candidate close for this question.`;
  if (mode === 'close') return `${subject} Ask the reviewer to resend and wait for the comment to finalize on this candidate, then retry candidate close.`;
  return `${subject} Ask the reviewer to resend and wait for the comment to finalize on this candidate, or pass ${DISCARD_CANDIDATE_SUBMIT} <reason> to record the drop.`;
}
