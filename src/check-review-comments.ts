import type { Finding } from './check.ts';
import type { PendingJobAct } from './job-acts.ts';
import { isPublicationTime, jobHash, readWriterBinding, type CurrentPublicationOutput } from './job-outbox.ts';
import { jobRuntimeCommand } from './job-writer.ts';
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

export type StandingReviewComment = Pick<PendingJobAct, 'actId' | 'at' | 'command' | 'runnable_command'> & {
  recordedOutput?: CurrentPublicationOutput;
};

/** The moves that resolve an unreadable bound host: reopen it (the form job close prints), or close the job. */
export interface StandingReadResolution {
  readonly reopen?: string;
  readonly close: string;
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
  let reopen: string | undefined;
  try {
    const binding = readWriterBinding(dir);
    if (!binding) return { acts: [] };
    bindingCreatedAt = binding.createdAt;
    const reviewer = binding.identity.reviewer;
    reopen = `rig-create job open ${shellWord(dir)} --reviewer ${shellWord(reviewer.id)} --role ${reviewer.role}`;
    const projectHash = project === undefined ? undefined : jobHash(JSON.stringify(project));
    const child = Bun.spawnSync(jobRuntimeCommand('standing-acts'), {
      stdin: Buffer.from(JSON.stringify({ root: dir, projectHash })), stdout: 'pipe', stderr: 'ignore', timeout: STANDING_ACTS_READ_TIMEOUT_MS,
    });
    if (child.success) {
      const acts: unknown = JSON.parse(child.stdout.toString());
      if (Array.isArray(acts)) return { acts: acts as StandingReviewComment[] };
    }
  } catch { /* Report the read failure without exposing private host state. */ }
  const resolution: StandingReadResolution = { ...(reopen === undefined ? {} : { reopen }), close: `rig-create job close ${shellWord(dir)}` };
  const reopenStep = reopen === undefined ? 'reopen the bound host with rig-create job open' : `reopen the bound host with ${reopen}`;
  return { acts: [], unavailable: {
    bindingCreatedAt,
    resolution,
    finding: {
      code: unreadableCode, path: 'project.json',
      message: `project.json: could not read pending comments from the bound Review host; ${reopenStep} and read them with rig-create job acts ${shellWord(dir)}, or close the job with ${resolution.close}, which removes the binding`,
    },
  } };
}

export function checkStandingReviewComments(
  dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[], accepting: boolean,
): void {
  const { acts, unavailable } = readStandingReviewComments(dir, project);
  if (unavailable) {
    const { bindingCreatedAt } = unavailable;
    const finding = accepting && unavailable.resolution.reopen !== undefined ? {
      ...unavailable.finding,
      message: `project.json: could not read pending comments from the bound Review host; run ${unavailable.resolution.reopen}, then retry rig-create advance accepted ${shellWord(dir)}`,
    } : unavailable.finding;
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
