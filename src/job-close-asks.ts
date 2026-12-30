import { OWNER_CHAT_USAGE } from './owner-chat.ts';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { startJobHost, type JobHostOptions, type JobOwnerHost } from '@rig-c/review/job-host';
import { pendingJobAsksForTarget, readHostActsAndAsks, shellWord, type JobAskTarget } from './job-acts.ts';
import { readWriterBinding } from './job-outbox.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';
import { attachCreateJobForClose } from './job-close-host.ts';

export async function assertNoPendingJobAsk(
  root: string,
  target: JobAskTarget,
  startHost: (options: JobHostOptions) => Promise<JobOwnerHost> = startJobHost,
): Promise<string | null> {
  root = realpathSync(root);
  const binding = readWriterBinding(root);
  if (!binding || binding.identity.root !== root) return null;
  let host: JobOwnerHost;
  try {
    host = await attachCreateJobForClose(root, binding, startHost);
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'JOB_HOST_ATTACH_REFUSED' || error.code === 'JOB_HOST_REUSE_MISMATCH')) {
      return null;
    }
    throw error;
  }
  try {
    return await refusePendingJobAsks(root, binding.jobId, host, target);
  } finally {
    host.stop();
  }
}

/**
 * Publishing supersedes old asks. Only unresolved, finalized acts can hold a write
 * or publication. Returns the job's head publication.
 */
export async function refusePendingJobAsks(root: string, jobId: string, host: JobOwnerHost, target: JobAskTarget): Promise<string | null> {
  const bytes = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  const { head, asks, acts } = await readHostActsAndAsks(host);
  const pending = pendingJobAsksForTarget(project, asks, acts, root, target, bytes);
  if (pending.length > 0) {
    const listed = pending.map(item => item.label).join('; ');
    const inspect = `run rig-create job acts ${shellWord(root)} to inspect the finalized acts, then follow the reported command or withdraw them`;
    const retry = target.kind === 'record-only' ? 're-run this command' : 're-run this command to publish into the existing job';
    let remedy = `${inspect}; ${retry}`;
    const staleActIds = new Set(pending.flatMap(item => item.staleInterviewActId === undefined ? [] : [item.staleInterviewActId]));
    const [staleActId] = staleActIds;
    if (staleActId !== undefined) {
      const binding = staleActIds.size === 1 ? readWriterBinding(root) : null;
      const canWithdraw = binding?.jobId === jobId && binding.identity.root === root
        && binding.origin === host.origin && host.session.status().status === 'active';
      const discard = canWithdraw
        ? `relay the owner's authorization with rig-create job withdraw-act ${shellWord(staleActId)} ${shellWord(root)} ${OWNER_CHAT_USAGE}`
        : 'use job close --discard-acts <reason> --by agent to record the stale acts';
      remedy = `run rig-create job acts ${shellWord(root)} to inspect the finalized acts. After ingesting any current acts, ${discard}, then open the remaining sets on the current record`;
      if (target.kind === 'record-only') remedy += '; re-run this command once the remaining asks are settled';
    } else if (target.kind === 'record-only' && target.writer === 'interview' && pending.some(item => item.interview)) {
      remedy += ". For a finalized interview act, run job close with the owner's authorization (or job withdraw-act <actId> for one stale act), then retry with --owner-chat.";
    }
    refuse('JOB_ASK_PENDING', `project.json: bound job ${jobId} holds unresolved finalized act(s) ${listed}; ${remedy}`);
  }
  return head;
}
