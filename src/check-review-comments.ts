import type { Finding } from './check.ts';
import type { PendingJobAct } from './job-acts.ts';
import { isPublicationTime, jobHash, readWriterBinding, type CurrentPublicationOutput } from './job-outbox.ts';
import { jobRuntimeCommand } from './job-writer.ts';
import { shellWord } from './shell-word.ts';
import type { JsonObject } from './templates.ts';

// This dates live observations. The offline worked example has no bound listener.
export const OUTPUT_COMMENT_UNINGESTED_SINCE: string = '2026-12-04T11:00:00Z';
const cutoff = Date.parse(OUTPUT_COMMENT_UNINGESTED_SINCE);
const pendingCode = 'OUTPUT_COMMENT_UNINGESTED';
const unreadableCode = 'JOB_ACTS_READ_REFUSED';

export type StandingReviewComment = Pick<PendingJobAct, 'actId' | 'at' | 'command' | 'runnable_command'> & {
  recordedOutput?: CurrentPublicationOutput;
};

export function readStandingReviewComments(dir: string, project?: JsonObject): {
  acts: StandingReviewComment[];
  unavailable?: { finding: Finding; bindingCreatedAt?: string };
} {
  let bindingCreatedAt: string | undefined;
  try {
    const binding = readWriterBinding(dir);
    if (!binding) return { acts: [] };
    bindingCreatedAt = binding.createdAt;
    const projectHash = project === undefined ? undefined : jobHash(JSON.stringify(project));
    const child = Bun.spawnSync(jobRuntimeCommand('standing-acts'), {
      stdin: Buffer.from(JSON.stringify({ root: dir, projectHash })), stdout: 'pipe', stderr: 'ignore', timeout: 4_000,
    });
    if (child.success) {
      const acts: unknown = JSON.parse(child.stdout.toString());
      if (Array.isArray(acts)) return { acts: acts as StandingReviewComment[] };
    }
  } catch { /* Report the read failure without exposing private host state. */ }
  return { acts: [], unavailable: {
    bindingCreatedAt,
    finding: {
      code: unreadableCode, path: 'project.json',
      message: `project.json: could not read pending comments from the bound Review host; restore the host and run rig-create job acts ${shellWord(dir)}`,
    },
  } };
}

export function checkStandingReviewComments(
  dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[],
): void {
  const { acts, unavailable } = readStandingReviewComments(dir, project);
  if (unavailable) {
    const { bindingCreatedAt, finding } = unavailable;
    const enforce = isPublicationTime(bindingCreatedAt) && Date.parse(bindingCreatedAt) >= cutoff;
    (enforce ? refusals : warnings).push(finding);
  }
  for (const act of acts) {
    if (act.recordedOutput === undefined) continue;
    (Date.parse(act.at) < cutoff ? warnings : refusals).push({
      code: pendingCode, path: 'review_acts',
      message: `project.json.review_acts: Review comment act ${act.actId} on current.${act.recordedOutput} is awaiting ingestion; run ${act.runnable_command ?? act.command}`,
    });
  }
}

export function isStandingReviewCommentFinding(finding: Finding): boolean {
  return finding.code === pendingCode || finding.code === unreadableCode;
}
