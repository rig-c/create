/** Eligibility, re-sign scope, and pending-hole filtering for record publications. */
import { isDeepStrictEqual } from 'node:util';
import { asArray, checkProject, isObject, type Finding, type Item } from './check.ts';
import { isRecordResult, pendingPublications } from './job-outbox.ts';
import type { RecordPublicationResult } from './job-publication-record-options.ts';
import { Refusal, refuse } from './refusal.ts';
import { PLAN_BOUND_SIGNOFF_STAGES } from './review-act.ts';
import { guideSignoffMatcher, staleSignoffAnswer } from './signoff-answers.ts';
import { PAUSED_STAGE, hasStageOrder, interviewStageOfGuide, isOpenInterviewStage, isUnansweredCodeReadValue, silentInterviewItems, stepCoveredByApproval } from './stages.ts';
import type { JsonObject } from './templates.ts';

export class RecordClosureIncomplete extends Refusal {
  constructor(readonly details: readonly { code: string; path: string }[]) {
    super('JOB_RECORD_CLOSURE_INCOMPLETE', 'project.json: the retained check refuses while its sealed files match, so the retained root lacks or changed a file of the inventory closure; restore the complete inventory closure before finalization');
  }
}

function planResignScope(project: JsonObject, refusals: readonly Finding[]): { stage: string | null; blocking: readonly Finding[] } {
  const signoffs = asArray(project.signoffs);
  const guides = new Set<string>();
  const stages = new Set<string | null>();
  for (const finding of refusals) {
    const stale = staleSignoffAnswer(finding);
    if (!stale) continue;
    guides.add(stale.id);
    const signoff = signoffs[stale.index];
    stages.add(isObject(signoff) && typeof signoff.stage === 'string' && typeof signoff.checkpoint !== 'string'
      ? signoff.stage : null);
  }
  const [stage] = stages;
  const singleStage = stages.size === 1 && typeof stage === 'string' && PLAN_BOUND_SIGNOFF_STAGES.includes(stage);
  const affected = guideSignoffMatcher(guides);
  const blocking = refusals.filter(finding => !affected(finding));
  // Prefer an unrelated finding even when stale signatures precede it in check order.
  if (blocking.length) return { stage: null, blocking };
  return singleStage ? { stage, blocking } : { stage: null, blocking: refusals };
}

export function recordEligibility(
  root: string, project: JsonObject, now: number, phase: 'inventory' | 'retained',
  result: RecordPublicationResult, recordHash: string, items: Item[], steps: JsonObject[],
  seal: (file: JsonObject) => void,
) {
  const pausedPlan = result.kind === 'plan' && project.stage === PAUSED_STAGE;
  const report = checkProject(root, project, { now, readOnly: true, recordReads: true, recordPublication: true, rawStageReport: true });
  for (const { path, sha256 } of report.reads ?? []) seal({ path, sha256 });
  const openQuestions = (result.kind === 'option-set' || pausedPlan)
    && isOpenInterviewStage(report.effective_stage)
    ? new Set(silentInterviewItems(project, items, report.effective_stage).map(item => item.path))
    : new Set<string>();
  const coversPlanDate = (finding: Finding, stage: string | null): boolean => finding.code !== 'PLAN_STEP_PREDATES_ANSWER'
    || (result.kind === 'plan' && steps.some(step => finding.path === `plan.steps[${String(step.id)}]`
      && stepCoveredByApproval(project, step, stage)));
  const openValues = new Set<string>();
  const splitOrder = hasStageOrder(project);
  if (result.kind === 'option-set' && isOpenInterviewStage(report.effective_stage)) {
    for (const item of items) {
      if (interviewStageOfGuide(item.id, item.kind === 'post', splitOrder) === report.effective_stage
        && isUnansweredCodeReadValue(project, item)) openValues.add(item.path);
    }
  }
  const scopedRefusals = report.refusals.filter(finding => coversPlanDate(finding, report.effective_stage)
    && (finding.code !== 'INTERVIEW_INCOMPLETE' || !openQuestions.has(finding.path))
    && (finding.code !== 'INTERVIEW_VALUE_UNANSWERED' || !openValues.has(finding.path)));
  const stalePlan = scopedRefusals.find(finding => finding.code === 'PLAN_STEP_PREDATES_ANSWER');
  if (stalePlan) refuse(stalePlan.code, stalePlan.message);
  const canResign = result.kind === 'plan' && !pausedPlan
    && scopedRefusals.some(finding => staleSignoffAnswer(finding) !== undefined);
  const baseline = canResign && phase === 'inventory' ? checkProject(root, project, { now, readOnly: true }) : undefined;
  const refusals = baseline?.refusals.filter(finding => coversPlanDate(finding, report.effective_stage)) ?? scopedRefusals;
  const { stage: resignStage, blocking } = canResign ? planResignScope(project, refusals) : { stage: null, blocking: refusals };
  if (resignStage !== null) {
    const stale = (baseline?.refusals ?? report.refusals).find(finding =>
      finding.code === 'PLAN_STEP_PREDATES_ANSWER' && coversPlanDate(finding, resignStage));
    if (stale) refuse(stale.code, stale.message);
  }
  if (blocking.length && phase === 'retained') {
    throw new RecordClosureIncomplete(blocking.map(({ code, path }) => ({ code, path })));
  }
  const pending = phase === 'inventory' ? pendingPublications(root) : [];
  const ownPending = pending.find(entry => entry.phase === 'pending'
    && entry.recordHash === recordHash && isRecordResult(entry.result) && isDeepStrictEqual(entry.result, result));
  const sameBatch = ownPending && pending.every(entry => entry.phase === 'pending'
    && entry.recordHash === ownPending.recordHash && entry.jobId === ownPending.jobId
    && entry.origin === ownPending.origin && isDeepStrictEqual(entry.identity, ownPending.identity)
    && (isDeepStrictEqual(entry.result, result) || entry.result.selector?.kind === 'draft'));
  const holes = sameBatch ? report.holes?.filter(hole => hole.code !== 'JOB_PUBLISH_PENDING') : report.holes;
  const finding = blocking[0] ?? holes?.[0];
  if (finding) throw Error(`${finding.code} at ${finding.path}`);
  const stage = resignStage ?? report.effective_stage;
  return { stage, pausedPlan };
}
