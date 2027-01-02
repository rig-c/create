/** Stage, signoff, amendment, and effective cursor state for project checks. */
import { collectAmendments, liveRecordedSignoff } from './amend.ts';
import { type Ctx, type Finding, type Item, type Step, collectSteps, time } from './check-context.ts';
import { checkEffectiveCursor } from './check-effective-cursor.ts';
import { answered } from './check-interview.ts';
import { firstCheckpointTime, historicalSignoffs } from './check-project-history.ts';
import { collectSignoffs, firstUnsignedStage, latestSignoff, planApprovedBeforePartsReview } from './check-signoffs.ts';
import { storedStage } from './check-stage-cursor.ts';
import { currentTargetSignoffs, isCurrentPathProject } from './check-stage-plan.ts';
import { pendingInterviewOptions } from './choices.ts';
import { derivedStatusReader, derivedStepKind, usesDerivedPlan, type StepStatusReader } from './derived-plan.ts';
import { collectBarAmendments } from './plan-bar-amendments.ts';
import { checkReplacedSignoffs, collectCheckpointWithdrawals, collectPlanReplaced } from './plan-history.ts';
import { collectReopens } from './reopen.ts';
import { checkSignoffTarget, signoffTargetFormat } from './signoff-target.ts';
import {
  HISTORICAL_STAGE_VALUES, PARTS_REVIEW, PARTS_STEPS, PAUSED_STAGE, PROJECT_STAGE_ORDER,
  STAGE_VALUES, canonicalProjectStage, currentStepPlan, hasStageOrder, interviewStageOfGuide,
  isProjectStage, matchesStageValues, silentInterviewItems, stageIndex, stageOfStep, type ProjectStage,
} from './stages.ts';
import type { JsonObject } from './templates.ts';
import { isRetiredPostQuestion } from './waypoints.ts';

export function cursorReaders(project: JsonObject, items: readonly Item[], statusOf?: StepStatusReader) {
  return {
    derivedStepKind, statusOf, hasStageOrder, stageOfStep, partsSteps: PARTS_STEPS,
    inPartsInterview() {
      return items.some(item => interviewStageOfGuide(item.id, item.kind === 'post', true) === 'interview'
        && pendingInterviewOptions(item) !== undefined) || silentInterviewItems(project, items, 'interview').length > 0;
    },
    inPostInterview() {
      const currentPath = isCurrentPathProject(project, items);
      const openChoice = items.some(item => item.kind === 'post' && (!currentPath || !isRetiredPostQuestion(item.id))
        && (!answered(item.state) || pendingInterviewOptions(item) !== undefined));
      return openChoice || (currentPath && currentStepPlan(project, 'direction') === undefined);
    },
  };
}

export function resolveStoredStage(project: JsonObject, items: readonly Item[], statusOf?: StepStatusReader): string | undefined {
  return storedStage(cursorReaders(project, items, statusOf), project, {
    canonicalProjectStage, isProjectStage, time, order: PROJECT_STAGE_ORDER,
    currentValues: matchesStageValues(project.stage_values, STAGE_VALUES),
  });
}

export interface StageState {
  reopens: ReturnType<typeof collectReopens>;
  historySignoffs: ReturnType<typeof collectSignoffs>;
  signoffs: ReturnType<typeof collectSignoffs>;
  steps: Step[];
  replaced: JsonObject[];
  firstBarAt: number;
  amendments: ReturnType<typeof collectAmendments>;
  statusOf: StepStatusReader | undefined;
  effectiveStage: string;
  effectiveCursor: string;
  predatesPartsReview: string | null;
  ctx: Ctx;
}

export function resolveStageState(
  dir: string,
  project: JsonObject,
  stage: string,
  cursor: ProjectStage,
  items: Item[],
  collection: JsonObject | null,
  currentPath: boolean,
  refusals: Finding[],
  warnings: Finding[],
  now: number,
  recordPublication: boolean | undefined,
): StageState {
  const reopens = collectReopens(project, refusals, warnings);
  const historySignoffs = historicalSignoffs(collectSignoffs(project, refusals), HISTORICAL_STAGE_VALUES, refusals);
  const signoffs = historySignoffs.filter(s => liveRecordedSignoff(reopens, s));
  const currentSignoffs = currentTargetSignoffs(signoffs);
  const activeReviewSignoffs = new Set([PARTS_REVIEW, 'rig-review', 'direction-review'].map(review => latestSignoff({ signoffs: currentSignoffs }, review)));
  for (const s of historySignoffs) {
    // Mixed records keep the legacy rule that only the active signature binds the current tree.
    if (!currentPath && signoffTargetFormat(s.record.target) === 'current' && !activeReviewSignoffs.has(s)) continue;
    checkSignoffTarget(dir, project, s.record, `signoffs[${s.index}]`, refusals, warnings);
  }
  const steps = collectSteps(project, refusals);
  collectCheckpointWithdrawals(project, refusals, now);
  collectBarAmendments(project, refusals, now);
  const replaced = collectPlanReplaced(project, refusals);
  checkReplacedSignoffs(project, replaced, refusals);
  const previousSteps = collectSteps({ plan: { steps: replaced.map(entry => entry.step) } }, []);
  const planApprovedAt = planApprovedBeforePartsReview(historySignoffs);
  const firstBarAt = firstCheckpointTime(historySignoffs, signoffs, [...steps, ...previousSteps], planApprovedAt, stageOfStep, refusals);
  const amendments = collectAmendments(project, []);
  const postItems = items.filter(i => i.kind === 'post');
  const noPost = postItems.length > 0 && postItems.every(i => i.state.state === 'not_applicable');
  const statusOf = !recordPublication && usesDerivedPlan(project)
    ? derivedStatusReader(dir, project, now, { items, reopens }) : undefined;
  const interpretedStage = resolveStoredStage(project, items, statusOf) ?? stage;
  const { effectiveStage, effectiveCursor, predatesPartsReview } = checkEffectiveCursor(project, cursorReaders(project, items, statusOf), {
    stage, cursor, interpretedStage, planApprovedAt,
    ...(stage === PAUSED_STAGE || (!currentPath && amendments.length > 0) ? {
      resumeUnsigned: () => firstUnsignedStage(signoffs, steps, planApprovedAt !== null, hasStageOrder(project),
        Math.min(...amendments.map(amendment => stageIndex(amendment.stage))), noPost),
    } : {}),
  }, {
    paused: PAUSED_STAGE, order: PROJECT_STAGE_ORDER, partsReview: PARTS_REVIEW,
    isProjectStage, canonical: canonicalProjectStage, index: stageIndex,
  });
  const ctx: Ctx = { dir, project, refusals, warnings, items, signoffs, steps, stage, effectiveStage, collection, predatesPartsReview };
  return { reopens, historySignoffs, signoffs, steps, replaced, firstBarAt, amendments, statusOf, effectiveStage, effectiveCursor, predatesPartsReview, ctx };
}
