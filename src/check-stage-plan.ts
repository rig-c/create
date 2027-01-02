import { derivedPlanFields } from './derived-plan.ts';
import { effectiveBar } from './plan-bar-amendments.ts';
import { recordedPartsVerdict, recordedPartsFinding } from './parts-verdict-record.ts';
import { isUnsignedCurrentPauseEntry } from './stage-progress-pause.ts';
import { isCurrentPartsSignoff, signoffTargetFormat } from './signoff-target.ts';
import { liveRecordedSignoff, stepLapseEvents } from './amend.ts';
import { basename } from 'node:path';
import { hasPendingOther, pendingInterviewOptions } from './choices.ts';
import { checkDiffMap } from './diff-map.ts';
import { latestAccepted, readVersions } from './review.ts';
import { hasNumberedOutputs, isCurrentProject } from './current.ts';
import {
  HISTORICAL_STAGE_VALUES, PARTS_REVIEW, PARTS_REVIEW_SINCE, PAUSED_STAGE, approvalStageOfStep,
  coveredByStepPlan, hasStageOrder, stageIndex, stageOfStep, stepPlanValue,
} from './stages.ts';
import { type JsonObject } from './templates.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { completedPlanStepNeedsAmendment, planStepCompleted } from './plan-history.ts';
import {
  type Finding, type Item, type Signoff, type Step, type Ctx, isObject, asArray, asString, time,
  effectiveIndex, stepFor,
} from './check-context.ts';
import { collectSignoffs, signed, latestSignoff, checkpointStages } from './check-signoffs.ts';
import { classify, answered, itemFor, compositionOnlyPostQuestions } from './check-interview.ts';
import { appearanceBarFinding } from './check-stage-plan-appearance.ts';
import { draftOrderFinding, firstPlanAnswerDate } from './check-stage-plan-chronology.ts';

export { APPEARANCE_IN_MOTION_PHRASES } from './check-stage-plan-appearance.ts';
export { PLAN_STEP_ANSWER_SINCE } from './check-stage-plan-chronology.ts';

/** Warning-only wording lint; it cannot watch motion or certify a numeric clause. */
export function appearanceBarWarnings(project: JsonObject, now = Date.now()): Finding[] {
  const plan = isObject(project.plan) ? project.plan : {};
  const warnings: Finding[] = [];
  for (const raw of asArray(plan.steps)) {
    if (!isObject(raw) || typeof raw.id !== 'string' || (raw.phase !== 'rig' && raw.phase !== 'post') || typeof raw.bar !== 'string') continue;
    const finding = appearanceBarFinding(raw.id, raw.phase, effectiveBar(project, raw, now));
    if (finding) warnings.push(finding);
  }
  return warnings;
}

export function isCurrentPathProject(project: JsonObject, items: readonly Item[]): boolean {
  // Adoption starts the current walk while retaining numbered evidence.
  if (isCurrentProject(project)) return true;
  if (hasNumberedOutputs(project)) return false;
  if (project.stage === 'parts') return true;
  // A composition-only interview also identifies the current path before
  // the first output, including when an uncovered question has a chat pick.
  if (compositionOnlyPostQuestions(project, items)) return true;
  const usesLegacyRigInterview = items.some(item => item.kind !== 'post'
    && (pendingInterviewOptions(item) !== undefined
      || ((item.state.state === 'user' || item.state.state === 'delegated') && !stepPlanValue(project, item, item.state.answer))));
  return !usesLegacyRigInterview;
}

const curStageIndex = (ctx: Ctx): number => stageIndex(ctx.effectiveStage);

export function priorPlanAnswerDates(item: Item): number[] {
  return asArray(item.record.history).flatMap(raw => {
    const state = classify(raw, { collection: null });
    if (!('answer' in state) || hasPendingOther({ ...item, raw, state })) return [];
    const at = time(state.answer.at);
    return Number.isFinite(at) ? [at] : [];
  });
}

function checkPlanAnswerOrder(ctx: Ctx, step: Step, restsOn: string[], approval: string, previousEdit: JsonObject | undefined, now: number, currentPath: boolean): void {
  if ((approval !== 'rigging-interview' && approval !== 'post-interview') || curStageIndex(ctx) < stageIndex(approval)) return;
  let latest: { path: string; at: number; historical: boolean } | undefined;
  for (const id of restsOn) {
    const item = itemFor(ctx, id);
    const state = item?.state;
    if (!item || item.kind === 'framing' || !state || !('answer' in state) || hasPendingOther(item)) continue;
    const currentAt = time(state.answer.at);
    // On the current path check still enforces answer-before-draft. A later pick
    // prompts replanning at next and direction write without invalidating stored work.
    const at = currentPath ? firstPlanAnswerDate(currentAt, priorPlanAnswerDates(item)) : currentAt;
    if (Number.isFinite(at) && (!latest || at > latest.at)) latest = { path: item.path, at, historical: at !== currentAt };
  }
  if (!latest) return;
  const stamp = time(step.record.drafted_at);
  const revision = previousEdit?.action === 'revised' ? time(previousEdit.at) : NaN;
  const plan = isObject(ctx.project.plan) ? ctx.project.plan : undefined;
  const rigging = approval === 'rigging-interview' ? time(plan?.rigging_drafted_at) : NaN;
  const finding = draftOrderFinding(step.path, latest, { stamp, revision, rigging });
  if (!finding) return;
  const remedy = planStepCompleted(ctx.project, step.record)
    ? `review the recorded answer, ${!currentPath && completedPlanStepNeedsAmendment(ctx.project, step.record, now)
      ? `record an owner amendment at ${approval} or earlier after completion, ` : ''}then use plan replace ${step.id} with the same phase and the reviewed definition`
    : `record the answer, then use plan revise ${step.id}`;
  const { warning, code, message } = finding;
  (warning ? ctx.warnings : ctx.refusals).push({ code, path: step.path, message: `${message}; ${remedy}` });
}

export function checkPlanSteps(ctx: Ctx, replaced: JsonObject[], now: number, currentPath: boolean, planSigned: boolean): void {
  if (planSigned && ctx.steps.length === 0) {
    ctx.refusals.push({ code: 'PLAN_EMPTY', path: 'plan.steps', message: 'plan-approved is signed, but plan.steps is empty' });
  }
  const recordWaypointIds = new Set(ctx.items.filter((i) => i.kind === 'waypoint').map((i) => i.id));
  const seen = new Set<string>();
  const events = collectReopens(ctx.project, []);
  const history = collectSignoffs(ctx.project, []);
  const previousEdits = new Map(replaced.map(entry => [(entry.step as JsonObject).id, entry]));
  for (const step of ctx.steps) {
    const { path, record } = step;
    const derived = derivedPlanFields(ctx.project, step.id);
    if (derived && record.does === undefined && record.produces === undefined
      && Object.entries(derived).some(([key, value]) => JSON.stringify(record[key]) !== JSON.stringify(value))) {
      ctx.refusals.push({ code: 'PLAN_STEP_INVALID', path, message: `${path}: restore the derived row with plan replace and record any owner policy with plan bar-amend` });
    }
    // An interview-answer amendment cuts only the approvals of steps resting on the changed answer.
    const stepEvents = stepLapseEvents(events, record.rests_on);
    const approving: Ctx = stepEvents.length === events.length ? ctx
      : { ...ctx, signoffs: history.filter(s => HISTORICAL_STAGE_VALUES.includes(s.stage) && liveRecordedSignoff(stepEvents, s)) };
    if (seen.has(step.id)) ctx.refusals.push({ code: 'STEP_MALFORMED', path, message: `${path}: id '${step.id}' is used by more than one step` });
    seen.add(step.id);
    if (step.phase === 'rig' && !recordWaypointIds.has(step.id)) {
      ctx.refusals.push({ code: 'STEP_NOT_A_WAYPOINT', path, message: `${path}: a rig step's id is the waypoint's; '${step.id}' is no waypoint of this interview` });
    }
    const laterDraft = hasStageOrder(ctx.project) && stageIndex(stageOfStep(step.phase, step.id)) > curStageIndex(ctx)
      && (record.status === undefined || record.status === 'pending');
    const restsOn = asArray(record.rests_on).filter((x): x is string => typeof x === 'string');
    if (restsOn.length === 0) {
      ctx.refusals.push({ code: 'STEP_NO_BASIS', path, message: `${path}: rests_on is empty; a step never rests on nothing` });
    }
    for (const id of restsOn) {
      const item = itemFor(ctx, id);
      if (item === undefined) {
        ctx.refusals.push({ code: 'STEP_BASIS_UNKNOWN', path, message: `${path}: rests on '${id}', which is no framing, waypoint or post item of this interview` });
      } else if (!answered(item.state) && !laterDraft && !coveredByStepPlan(ctx.project, item)) {
        ctx.refusals.push({ code: 'STEP_BASIS_SILENT', path, message: `${path}: rests on '${id}', which has no answer (${item.path} is ${item.state.state})` });
      }
    }
    const approvedBy = approvalStageOfStep(step.phase, step.id, hasStageOrder(ctx.project));
    const approval = latestSignoff(approving, approvedBy, step.id);
    if (currentPath || approval === undefined) checkPlanAnswerOrder(ctx, step, restsOn, approvedBy, previousEdits.get(step.id), now, currentPath);
    const status = record.status === undefined ? 'pending' : record.status;
    if (typeof status !== 'string' || !['pending', 'in-progress', 'at-checkpoint', 'done'].includes(status)) {
      ctx.refusals.push({ code: 'STEP_STATUS_UNKNOWN', path: `${path}.status`, message: `${path}.status: unknown status ${JSON.stringify(status)}; use pending before approval, then in-progress, at-checkpoint or done` });
      continue;
    }
    const checkpoint = classify(record.checkpoint, { collection: null });
    if (
      signed(approving, approvedBy) &&
      checkpoint.state === 'delegated' &&
      (!checkpoint.decided || typeof (checkpoint.answer.agent_decision as JsonObject).value !== 'boolean')
    ) {
      ctx.refusals.push({ code: 'DELEGATION_UNDECIDED', path: `${path}.checkpoint`, message: `${path}.checkpoint: delegated, but agent_decision has no boolean value and reasoning, and ${approvedBy} is signed` });
    }
    if (checkpoint.state === 'malformed') {
      ctx.refusals.push({ code: 'ANSWER_MALFORMED', path: `${path}.checkpoint`, message: `${path}.checkpoint: ${checkpoint.why}` });
    }
  }
}

export function checkStages(ctx: Ctx): void {
  for (const s of ctx.signoffs) {
    const path = `signoffs[${s.index}]`;
    if (stageIndex(s.stage) === -1 && s.stage !== PAUSED_STAGE) {
      ctx.refusals.push({ code: 'SIGNOFF_UNKNOWN_STAGE', path, message: `${path}: stage '${s.stage}' is not a stage (${HISTORICAL_STAGE_VALUES.join(', ')})` });
      continue;
    }
    if (s.checkpoint !== null) {
      const step = stepFor(ctx, s.checkpoint);
      if (step === undefined || !checkpointStages(ctx, step).includes(s.stage)) {
        ctx.refusals.push({ code: 'SIGNOFF_UNKNOWN_CHECKPOINT', path, message: `${path}: checkpoint '${s.checkpoint}' names no plan step of the '${s.stage}' phase` });
      }
    }
  }
  const pause = asArray(ctx.project.pauses).at(-1);
  if (ctx.stage === PAUSED_STAGE && !(isObject(pause) && isUnsignedCurrentPauseEntry(pause, isCurrentPathProject({ ...ctx.project, stage: pause.from_stage }, ctx.items)))
    && !ctx.signoffs.some((s) => s.stage === PAUSED_STAGE)) {
    ctx.refusals.push({ code: 'PAUSED_UNSIGNED', path: 'stage', message: 'stage is paused without a current pause entry or a paused sign-off; restore the pause history' });
  }
  checkPartsStages(ctx);
}

/**
 * The parts are made and reviewed before any rig is built (rig-c/create#48):
 * past `parts`, every step it runs is `done` (its bar met); no step of
 * `rigging` has run before `parts-review` is signed; and a project that passed
 * `plan-approved` before the two stages existed is reported, not refused.
 *
 * Once rigging has started (the stage is past `parts-review`, or a rigging
 * step is past `pending`) and until a rig version is accepted at rig-review
 * (while the stage is at most `rigging`, or no rig version is accepted yet),
 * the latest numbered `parts-review` sign-off binds its retained API response (src/parts-verdict-record.ts). An in-flight
 * project keeps the warning above and is not asked for one.
 */
function checkPartsStages(ctx: Ctx): void {
  const cur = effectiveIndex(ctx);
  const reviewIdx = stageIndex(PARTS_REVIEW);
  if (ctx.predatesPartsReview !== null) {
    if (cur > reviewIdx && !signed(ctx, PARTS_REVIEW)) {
      const name = asString(ctx.project.name) ?? basename(ctx.dir);
      ctx.warnings.push({
        code: 'PARTS_REVIEW_PREDATES_STAGE',
        path: 'signoffs',
        message: `project '${name}' passed plan-approved at ${ctx.predatesPartsReview}, before the parts and parts-review stages existed (${PARTS_REVIEW_SINCE}); its parts were not reviewed before rigging, and no sign-off is assumed for them`,
      });
    }
    // A legacy project may omit a map, but a map it does carry is checked in full.
    if (latestSignoff(ctx, PARTS_REVIEW)?.record.diff_map !== undefined || ctx.project.diff_map !== undefined) checkPartsReviewEvidence(ctx);
    return;
  }
  checkPartsReviewEvidence(ctx);
}

function checkPartsReviewEvidence(ctx: Ctx): void {
  const cur = effectiveIndex(ctx);
  const reviewIdx = stageIndex(PARTS_REVIEW);
  const riggingStarted =
    cur > reviewIdx || ctx.steps.some((s) => stageOfStep(s.phase, s.id) === 'rigging' && (asString(s.record.status) ?? 'pending') !== 'pending');
  // The parts gate rigging until a rig version is accepted at rig-review; after that a numbered part change is a new
  // rig version, which RIG_VERSION_UNACCEPTED refuses (src/review.ts), and derived/ need not survive a clone. On the
  // current path, handoff refuses a missing or changed recorded rig file with CURRENT_RIG_FILES_CHANGED.
  const gating = cur <= stageIndex('rigging') || latestAccepted(readVersions(ctx.project)) === null;
  if (!riggingStarted || !gating) return;
  const latest = latestSignoff(ctx, PARTS_REVIEW);
  if (latest === undefined || isCurrentPartsSignoff(latest.record)) return;
  const at = `signoffs[${latest.index}]`;
  let partsFile: string | undefined;
  if (!recordedPartsFinding(ctx.dir, ctx.project, latest.record, at)) partsFile = recordedPartsVerdict(ctx.dir, ctx.project, latest.record.draft_id, latest.record.evidence, { requireAvailable: false }).partsFile;
  checkDiffMap(ctx.dir, latest.record, at, partsFile, ctx.refusals, ctx.warnings, ctx.project);
}

/**
 * Every numbered parts-review signature, reopened ones included, binds a retained API receipt.
 * Legacy saved-file bindings WARN without opening their files.
 */
export function checkPartsVerdictDrafts(ctx: Ctx, history: readonly Signoff[]): void {
  for (const s of history) {
    if (s.stage !== PARTS_REVIEW || isCurrentPartsSignoff(s.record)) continue;
    const finding = recordedPartsFinding(ctx.dir, ctx.project, s.record, `signoffs[${s.index}]`);
    if (finding) (finding.code === 'PARTS_VERDICT_FILE_LEGACY' ? ctx.warnings : ctx.refusals).push(finding);
  }
}

export function currentTargetSignoffs(signoffs: Signoff[]): Signoff[] {
  return signoffs.filter(s => signoffTargetFormat(s.record.target) === 'current');
}

/** The exact binding that a normal record of this output can invalidate. */
export function activeCurrentSignoffTargetPath(project: JsonObject, kind: 'parts' | 'rig' | 'direction'): string | undefined {
  const stage = kind === 'parts' ? PARTS_REVIEW : kind === 'rig' ? 'rig-review' : 'direction-review';
  const reopens = collectReopens(project, []);
  const signoffs = collectSignoffs(project, []).filter(s => s.stage === stage && liveSignoff(reopens, s.stage, s.at));
  const active = latestSignoff({ signoffs: currentTargetSignoffs(signoffs) }, stage);
  const target = active?.record.target;
  if (active && isObject(target) && target.subject === `current.${kind}`) {
    return `signoffs[${active.index}].target`;
  }
}
