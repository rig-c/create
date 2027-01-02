import type { ActV3, PendingAskV3, SourceV3 } from '@rig-c/review/job-host';
import type { CreateJobSelector } from './job-outbox.ts';
import type { RecordPublicationResult } from './job-publication.ts';
import { stageOfStep } from './stages.ts';
import { collectAmendments } from './amend.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import type { IngestedJobAct, PendingJobAct } from './job-acts-output.ts';
import { routePendingAct, unIngestedJobActs } from './job-acts-routing.ts';
import { selectPartsStructureSnapshot } from './job-acts-snapshot.ts';
import { actMatchesAsk, isMultiOptionSource, unresolvedTargetAsks, type PendingTargetAsk } from './job-acts-target.ts';
import { isRiggingDraftAct } from './parts-act.ts';
import { isRecordPicksAct, matchesActProjectSource, SIGNOFF_TARGET_KINDS } from './review-act.ts';
import { readVersions } from './review.ts';
import { liveSignoff } from './reopen.ts';
import { checkStructure } from './structure.ts';
import type { JsonObject } from './templates.ts';

export { agentCall, jobEvents, readHostActs, readHostActsAndAsks, type AgentReply } from './job-acts-host.ts';
export {
  actionablePendingAct, pendingActRemedy, ingestedSummary, jobActsJson, jobActsText,
  type IngestedJobAct, type PendingJobAct,
} from './job-acts-output.ts';
export { shellWord } from './shell-word.ts';

/** A record-only write has no publication target and cannot carry an ask forward. */
export type JobWriteAskTarget = CreateJobSelector | { kind: 'record-only'; writer?: 'interview' };
export type JobAskTarget = JobWriteAskTarget | RecordPublicationResult;

export type { PendingTargetAsk } from './job-acts-target.ts';

export function partsStructureSnapshot(
  root: string, project: JsonObject, draft: string, read?: (path: string) => Buffer | undefined,
): { path: string; valid: boolean } {
  return selectPartsStructureSnapshot(root, draft, (signoff, path) => {
    const errors: Finding[] = [];
    return checkStructure(root, project, signoff, path, errors) !== null && !errors.length;
  }, read);
}

export function pendingJobActs(project: JsonObject, acts: readonly ActV3[], root: string): PendingJobAct[] {
  return unIngestedJobActs(project, acts).map(act => routePendingAct(project, act, root, isRiggingDraftAct, stageOfStep));
}

/** Acts already ingested for the asks on the current publication head, so an empty pending list is never read as unanswered. */
export function ingestedJobActs(project: JsonObject, asks: readonly PendingAskV3[], acts: readonly ActV3[], root: string): IngestedJobAct[] {
  const receipts = asArray(project.review_acts);
  const signoffs = asArray(project.signoffs);
  let items: ReturnType<typeof collectItems> | undefined;
  const seen = new Set<string>();
  const rows: IngestedJobAct[] = [];
  for (const ask of asks) {
    for (const act of acts) {
      const key = JSON.stringify([act.jobId, act.actId]);
      if (seen.has(key) || !actMatchesAsk(act, ask)) continue;
      const receipt = receipts.findIndex(row => isObject(row) && row.jobId === act.jobId && row.actId === act.actId);
      const signature = signoffs.findIndex(row => isObject(row) && row.source === `review act ${act.jobId}/${act.actId}`);
      if (receipt < 0 && signature < 0) continue;
      seen.add(key);
      let recorded = signature >= 0 ? `signoffs[${signature}]` : `review_acts[${receipt}]`;
      const value = act.value as { questionId?: string; stage?: string; planStepId?: string };
      if (receipt >= 0 && isObject(receipts[receipt]) && (receipts[receipt] as JsonObject).kind === 'discarded') recorded += ' (discarded)';
      else if (act.kind === 'interview-picks') {
        items ??= collectItems(project, { collection: loadCollection(root, project) });
        const item = items.find(item => item.id === value.questionId);
        if (item && isObject(item.raw) && item.raw.at === act.at) recorded = item.path;
        else if (item) {
          const history = asArray(item.record.history).findIndex(row => isObject(row) && row.at === act.at);
          if (history >= 0) recorded = `${item.path.replace(/\.(answer|guide)$/, '')}.history[${history}]`;
        }
      }
      rows.push({ askId: ask.askId, actId: act.actId, kind: act.kind,
        ...(value.questionId !== undefined ? { question: value.questionId } : {}),
        ...(value.stage !== undefined ? { stage: value.stage } : {}),
        subject: value.questionId !== undefined ? `question ${value.questionId}` : value.stage !== undefined ? `stage ${value.stage}`
          : value.planStepId !== undefined ? `checkpoint ${value.planStepId}` : act.kind,
        at: act.at, recorded });
    }
  }
  return rows;
}

/**
 * A verdict ask or act on a rig or post version that a later amendment made
 * history is settled by the record: its act stays listed by job acts, and its ingest
 * still refuses REVIEW_ACT_SOURCE_STALE, but it no longer holds the job for a new ask.
 */
function supersededVerdictSource(project: JsonObject, subject: { kind: string; stage?: string }, source: SourceV3): boolean {
  if (subject.kind !== 'review-verdict' && !(subject.kind === 'signoff' && Object.hasOwn(SIGNOFF_TARGET_KINDS, String(subject.stage)))) return false;
  const selector = 'selector' in source ? source.selector : null;
  if (!selector || (selector.kind !== 'rig' && selector.kind !== 'post')) return false;
  const versions = readVersions(project);
  const amendments = collectAmendments(project, []);
  return (selector.kind === 'rig' ? versions.rigs : versions.posts).some(version => version.n === selector.version
    && !liveSignoff(amendments, selector.kind === 'rig' ? 'rig-review' : 'post', Date.parse(version.at ?? '')));
}

export function pendingJobAsksForTarget(
  project: JsonObject,
  asks: readonly PendingAskV3[],
  acts: readonly ActV3[],
  root: string,
  target: JobAskTarget,
  record?: Buffer,
): PendingTargetAsk[] {
  // Keep the public argument. Matching no longer needs to render commands relative to the project.
  void root;
  // Retired reopens stay visible in job acts and job close, but cannot gate a new target.
  const unresolved = unIngestedJobActs(project, acts.filter(act => act.kind !== 'reopen'));
  return unresolvedTargetAsks(asks, unresolved, target,
    (subject, source) => supersededVerdictSource(project, subject, source),
    act => isRecordPicksAct(act) && isMultiOptionSource(act.source)
      && record !== undefined && !matchesActProjectSource(act, record) ? act.actId : undefined);
}
