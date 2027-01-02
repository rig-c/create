import { AsyncLocalStorage } from 'node:async_hooks';
import { isAbsolute } from 'node:path';
import type { JobHostOptions } from '@rig-c/review/job-host';
import type { Finding } from './check-context.ts';
import { realpathSync } from './check-reads.ts';
import type { PendingJobAct } from './job-acts.ts';
import { isPublicationTime, jobHash, readWriterBinding, type CurrentPublicationOutput, type JobIdentity } from './job-outbox.ts';
import { jobRuntimeCommand } from './job-writer.ts';
import { projectCommandRenderer } from './project-command.ts';
import { shellWord } from './shell-word.ts';
import type { JsonObject } from './templates.ts';

// This dates live observations. The offline worked example has no bound listener.
export const OUTPUT_COMMENT_UNINGESTED_SINCE = '2026-12-04T12:00:00Z';
const cutoff = Date.parse(OUTPUT_COMMENT_UNINGESTED_SINCE);
const pendingCode = 'OUTPUT_COMMENT_UNINGESTED';
const unreadableCode = 'JOB_ACTS_READ_REFUSED';
// The child attaches to the bound host and reads its acts, each Review fetch bounded by
// REVIEW_ACT_FETCH_TIMEOUT_MS (10 s). A loaded machine must not turn a live host into a read refusal;
// a stopped host fails on connection refusal well before this bound.
const STANDING_ACTS_READ_TIMEOUT_MS = 15_000;

// The worked-example generator supplies its Review seed only for its own live read.
export const standingReviewSeed = new AsyncLocalStorage<NonNullable<JobHostOptions['seeded']>>();

export type StandingReviewComment = Pick<PendingJobAct, 'actId' | 'at' | 'command' | 'runnable_command'> & {
  recordedOutput?: CurrentPublicationOutput;
};

/** The moves that resolve an unreadable bound host: reopen it (the form job close prints), or close the job. */
export interface StandingReadResolution {
  readonly reopen?: string;
  readonly close: string;
  readonly relocated?: true;
}

/** Describe a fresh local job without suggesting that it can read the previous job's acts. */
export function relocatedReviewJobRemedy(dir: string, identity: Partial<JobIdentity>):
  { message: string; resolution: StandingReadResolution } | undefined {
  const reviewer = identity.reviewer;
  if (typeof identity.root !== 'string' || !isAbsolute(identity.root)
    || typeof reviewer?.id !== 'string' || !reviewer.id || reviewer.id.startsWith('-')
    || (reviewer.role !== 'owner' && reviewer.role !== 'delegate')) return;
  try {
    const root = realpathSync(dir);
    if (identity.root === root) return;
    const reopen = `rig-create job open ${shellWord(root)} --reviewer ${shellWord(reviewer.id)} --role ${reviewer.role}`;
    const close = `rig-create job close ${shellWord(root)}`;
    const render = projectCommandRenderer(root);
    return {
      resolution: { reopen, close, relocated: true },
      message: [
        'This project has a Review binding from another location. Start a new job with the first command. Wait for the Review URL and leave it running while you run the second command in another terminal. Pending acts stay with the previous job.',
        `  ${render(reopen)}`, `  ${render(close)}`,
      ].join('\n'),
    };
  } catch { /* The caller can still report the original read or close failure. */ }
}

/** A binding created at or after the cutoff refuses an unreadable host; an earlier or undated binding warns. */
export function standingReadEnforced(bindingCreatedAt: string | undefined): boolean {
  return isPublicationTime(bindingCreatedAt) && Date.parse(bindingCreatedAt) >= cutoff;
}

export function readStandingReviewComments(dir: string, project?: JsonObject): {
  acts: StandingReviewComment[];
  unavailable?: { finding: Finding; bindingCreatedAt?: string; resolution: StandingReadResolution };
} {
  let bindingCreatedAt: string | undefined;
  let identity: JobIdentity | undefined;
  let reopen: string | undefined;
  try {
    const binding = readWriterBinding(dir);
    if (!binding) return { acts: [] };
    bindingCreatedAt = binding.createdAt;
    identity = binding.identity;
    const reviewer = identity.reviewer;
    reopen = `rig-create job open ${shellWord(dir)} --reviewer ${shellWord(reviewer.id)} --role ${reviewer.role}`;
    const projectHash = project === undefined ? undefined : jobHash(JSON.stringify(project));
    const child = Bun.spawnSync(jobRuntimeCommand('standing-acts'), {
      stdin: Buffer.from(JSON.stringify({ root: dir, projectHash, seeded: standingReviewSeed.getStore() })),
      stdout: 'pipe', stderr: 'ignore', timeout: STANDING_ACTS_READ_TIMEOUT_MS,
    });
    if (child.success) {
      const acts: unknown = JSON.parse(child.stdout.toString());
      if (Array.isArray(acts)) return { acts: acts as StandingReviewComment[] };
    }
  } catch { /* Report the read failure without exposing private host state. */ }
  const relocated = identity && relocatedReviewJobRemedy(dir, identity);
  const resolution: StandingReadResolution = relocated?.resolution
    ?? { ...(reopen === undefined ? {} : { reopen }), close: `rig-create job close ${shellWord(dir)}` };
  const reopenStep = reopen === undefined ? 'reopen the bound host with rig-create job open' : `reopen the bound host with ${reopen}`;
  const detail = relocated?.message
    ?? `could not read pending comments from the bound Review host; ${reopenStep} and read them with rig-create job acts ${shellWord(dir)}, or close the job with ${resolution.close}, which removes the binding`;
  return { acts: [], unavailable: {
    bindingCreatedAt,
    resolution,
    finding: { code: unreadableCode, path: 'project.json', message: `project.json: ${detail}` },
  } };
}

export function checkStandingReviewComments(
  dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[], accepting: boolean,
): void {
  const { acts, unavailable } = readStandingReviewComments(dir, project);
  if (unavailable) {
    const { bindingCreatedAt, resolution } = unavailable;
    let finding = unavailable.finding;
    if (accepting && resolution.relocated) {
      finding = { ...finding, message: 'project.json: the binding points to a Review job at the previous location. Resume the original project and bound Review job there, resolve its pending comments, then retry acceptance there. Pending acts stay with that job.' };
    } else if (accepting && resolution.reopen !== undefined) {
      const render = projectCommandRenderer(dir);
      const retry = render(`rig-create advance accepted ${shellWord(dir)}`);
      finding = { ...finding, message: `project.json: could not read pending comments from the bound Review host; run ${render(resolution.reopen)}, then retry ${retry}` };
    }
    (accepting || standingReadEnforced(bindingCreatedAt) ? refusals : warnings).push(finding);
  }
  for (const act of acts) {
    if (act.recordedOutput === undefined) continue;
    (!accepting && Date.parse(act.at) < cutoff ? warnings : refusals).push({
      code: pendingCode, path: 'review_acts',
      message: `project.json.review_acts: Review comment act ${act.actId} on current.${act.recordedOutput} is awaiting ingestion; run ${act.runnable_command ?? act.command}`,
    });
  }
}

export function isStandingReviewCommentFinding(finding: Finding): boolean {
  return finding.code === pendingCode || finding.code === unreadableCode;
}
