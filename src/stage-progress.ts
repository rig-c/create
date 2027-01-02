import { isDeepStrictEqual } from 'node:util';
import { asArray, collectItems, collectSignoffs, interpretProjectStage, isCurrentPathProject, isObject, loadCollection, postNotPassed, type Ctx, type Finding } from './check.ts';
import { currentShapeFindings, isCurrentProject, PHYSICS_PLAN_STEP } from './current.ts';
import { directionBytes, DIRECTION_SCENE_SINCE } from './direction.ts';
import { DIRECTION_COMPOSE_SPEC } from './direction-compose.ts';
import { currentAdvanceOutputFinding } from './job-advance.ts';
import { acknowledgedDirectionCitation, currentDirectionPublicationVersion } from './job-outbox.ts';
import { derivedStatusReader, derivedStepKind, isCompactPlanStep, usesDerivedPlan } from './derived-plan.ts';
import { currentScene as currentSceneEntry, SceneError, sceneCurrentAt } from './scene.ts';
import { canonicalProjectStage, isProjectStage, LEGACY_STAGES, PARTS_REVIEW_SINCE, PAUSED_STAGE, PROJECT_STAGE_ORDER, STAGE_VALUES, STAGES, stageIndex, stageOfStep, type StageSpec } from './stages.ts';
import { amendmentResetsStep, collectAmendments, isRiggingMotionAmendment } from './amend.ts';
import { collectReopens, liveSignoff, type Reopen } from './reopen.ts';
import type { Json, JsonObject } from './templates.ts';
import { missingDirectionProducerChecks } from './unmeasured.ts';

import { decodeRecordObject } from './record-json.ts';
import { checkDirectionMove, type DirectionReviewPostState, numberedPostState } from './stage-progress-direction.ts';
import { checkAdvanceHistory, checkPauseHistory, checkStepHistory } from './stage-progress-history.ts';
import { checkStepLinkage } from './stage-progress-linkage.ts';
import { checkAcceptedDirectionPublication } from './stage-progress-publication.ts';
import { STEP_STATUS_SCHEMA, transitionIssue } from './stage-step-transition.ts';
import { checkMoveLinkage, eventTime, type Move } from './stage-move-linkage.ts';

export type { DirectionReviewPostState };
export { DIRECTION_REVIEW_ADVANCE_SINCE } from './stage-progress-direction.ts';
export { signoffIdentity, isSignoffIdentity, matchesSignoff } from './stage-signoff-identity.ts';
export { STEP_STATUS_SCHEMA, nextStepStatus } from './stage-step-transition.ts';
export { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress-publication.ts';

/** Dates a history link break by the earliest recorded event the unrecorded move must follow. */
export const PROGRESS_HISTORY_SINCE = '2026-11-08T00:00:00Z';

/** Dates completeness at the current-path accepted boundary by the move's own `at`. */
export const ADVANCE_ACCEPTED_SINCE = '2026-11-29T00:00:00Z';

/** Dates missing stage-owned direction checks by the acceptance's own `at`. */
export const ADVANCE_ACCEPTED_PRODUCER_SKIP_SINCE = '2026-12-04T01:00:00Z';

/** Dates the required painting declaration by the move into production rigging. */
export const RIGGING_INTERVIEW_PAINTING_SINCE = '2026-11-22T00:00:00Z';

export function checkRiggingInterviewPainting(ctx: Ctx): void {
  if (ctx.project.painting !== undefined) return;
  const exit = asArray(ctx.project.advances).findLast(move => isObject(move) && (move.order === PROJECT_STAGE_ORDER
    ? move.stage === 'motion' && move.from_stage === 'rigging'
    : move.stage === 'rigging' && ['rigging-interview', 'parts-review', 'plan-approved'].includes(String(move.from_stage))));
  const rigging = stageIndex('rigging');
  const storedStage = stageIndex(interpretProjectStage(ctx.project, ctx.items) ?? ctx.stage);
  // Before explicit moves, a retained downstream signature witnesses that the project
  // had already crossed the boundary, even when the project has since reopened.
  const historicalDates = exit === undefined ? collectSignoffs(ctx.project, [])
    .filter(s => stageIndex(s.stage) >= rigging
      || (s.stage === 'rigging-interview' && s.checkpoint === null && storedStage >= rigging))
    .map(s => s.at).filter(Number.isFinite) : [];
  if (!isObject(exit) && historicalDates.length === 0) return;
  const at = isObject(exit) ? Date.parse(String(exit.at)) : Math.min(...historicalDates);
  const old = Number.isFinite(at) && at < Date.parse(RIGGING_INTERVIEW_PAINTING_SINCE);
  const boundary = isObject(exit) && exit.order === PROJECT_STAGE_ORDER ? 'rigging' : 'rigging-interview';
  (old ? ctx.warnings : ctx.refusals).push({
    code: old ? 'RIGGING_INTERVIEW_PAINTING_LEGACY' : 'RIGGING_INTERVIEW_PAINTING_REQUIRED',
    path: 'painting',
    message: `painting: ${old ? `historical ${boundary} exit has no declared painting` : `declare a painting before leaving ${boundary}`}; run rig-create input painting <registered input path>`,
  });
}

/** Select the latest signature at the furthest still-live closing stage. */
export function furthestStageSignoff(signoffs: Ctx['signoffs']): Ctx['signoffs'][number] | undefined {
  return signoffs.filter(s => s.checkpoint === null && STAGES.some(stage => stage.id === s.stage && stage.closed_by === 'signoff'))
    .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage)
      || (Number.isFinite(b.at) ? b.at : -Infinity) - (Number.isFinite(a.at) ? a.at : -Infinity) || b.index - a.index)[0];
}

/** The historical stage order an old advance entry's `order` names. */
export function advanceOrder(order: Json | undefined): readonly StageSpec[] {
  return order === 'pre-parts' ? LEGACY_STAGES.filter(s => !['parts', 'parts-review'].includes(s.id))
    : order === 'legacy' ? LEGACY_STAGES : STAGES;
}

/** Advances are history: a shape check only. Any stage may follow any other; signoff is the live signature at the move, or null. */
export function checkAdvances(ctx: Ctx): void {
  checkAdvanceHistory(ctx.project, ctx.refusals, entry => entry.order === PROJECT_STAGE_ORDER
    ? [entry.stage, entry.from_stage].every(stage => isProjectStage(stage) && stage !== PAUSED_STAGE)
    : typeof entry.order === 'string' && ['legacy', 'split', 'pre-parts'].includes(entry.order)
      && [entry.stage, entry.from_stage].every(stage => typeof stage === 'string' && stageIndex(stage) >= 0));
}

/**
 * pauses[] is the pause and resume writers' own history, kept apart from advances[] and reopens[], so the
 * move linkage reads exactly what it read before it existed. Only the shape is checked here; the field did not exist before, so no earlier record is refused.
 */
export function checkRecordPauses(
  record: JsonObject,
  refusals: Finding[],
  inOrder: (stage: string, entry: JsonObject) => boolean,
  unsignedCurrentPause: (entry: JsonObject) => boolean,
): void {
  checkPauseHistory(PAUSED_STAGE, record, refusals, inOrder, unsignedCurrentPause);
}

export function checkPausedStage(
  record: JsonObject,
  stage: string,
  signoffs: readonly { stage: string; checkpoint: string | null; at: number }[],
  refusals: Finding[],
  unsignedCurrentPause: (entry: JsonObject) => boolean,
): void {
  const pause = asArray(record.pauses).at(-1);
  if (stage === PAUSED_STAGE && !(isObject(pause) && unsignedCurrentPause(pause))
    && !signoffs.some((s) => s.stage === PAUSED_STAGE && s.checkpoint === null && Number.isFinite(s.at))) {
    refusals.push({ code: 'PAUSED_UNSIGNED', path: 'stage', message: 'stage is paused without a current pause entry or a paused sign-off; restore the pause history' });
  }
}

export const CURRENT_PAUSE_SINCE = '2026-11-28T00:00:00Z';

export function isUnsignedCurrentPauseEntry(entry: JsonObject, currentPath: boolean): boolean {
  return currentPath && entry.stage === PAUSED_STAGE && entry.signoff === null
    && Date.parse(String(entry.at)) >= Date.parse(CURRENT_PAUSE_SINCE);
}

export function checkPauses(ctx: Ctx): void {
  checkRecordPauses(ctx.project, ctx.refusals, (stage, entry) => entry.order === PROJECT_STAGE_ORDER
    ? isProjectStage(stage) && stage !== PAUSED_STAGE
    : stageIndex(stage) >= 0, entry => isUnsignedCurrentPause(ctx, entry));
}

export function isUnsignedCurrentPause(ctx: Pick<Ctx, 'project' | 'items'>, entry: JsonObject): boolean {
  return isUnsignedCurrentPauseEntry(
    entry,
    isCurrentPathProject({ ...ctx.project, stage: entry.from_stage }, ctx.items),
  );
}

/** Read only the document kind here; checkProject already validates its seal. */
export function composedPost(dir: string, project: JsonObject, at = Infinity): boolean {
  const reopens = collectReopens(project, []).filter(r => Number.isFinite(r.at) && !(r.at > at));
  const post = asArray(project.versions).filter(isObject).filter(v => v.kind === 'post' && liveSignoff(reopens, 'post', Date.parse(String(v.at)))).at(-1);
  if (!post || !isObject(post.provenance) || !isObject(post.provenance.direction) || typeof post.provenance.direction.path !== 'string') return false;
  try {
    const bytes = directionBytes(dir, post.provenance.direction.path);
    return decodeRecordObject(bytes).schema === DIRECTION_COMPOSE_SPEC;
  } catch { return false; }
}

export function composeChoice(project: JsonObject, dir: string): boolean {
  const item = collectItems(project, { collection: loadCollection(dir) }).find(i => i.id === 'post_composition');
  if (!item || (item.state.state !== 'user' && item.state.state !== 'delegated')) return false;
  const answer = item.state.answer;
  const value = isObject(answer.agent_decision) ? answer.agent_decision.value : answer.value;
  return isObject(value) && value.compose !== undefined;
}

/** Shared predicate for the current direction or numbered post that `direction-review` awaits. */
export function directionReviewPostState(dir: string, project: JsonObject, at = Infinity, { historicalMove = false } = {}): DirectionReviewPostState {
  const reopens = collectReopens(project, []).filter(r => Number.isFinite(r.at) && !(r.at > at));
  const versions = asArray(project.versions).filter(isObject);
  const postVersions = versions.filter(
    v => v.kind === 'post' && typeof v.n === 'number' && liveSignoff(reopens, 'post', Date.parse(String(v.at))),
  );
  const latestPost = postVersions[postVersions.length - 1];
  const postN = typeof latestPost?.n === 'number' ? latestPost.n : null;
  const maxVersionN = Math.max(0, ...versions.map(v => (typeof v.n === 'number' ? v.n : 0)));
  const nextPostN = postN ?? maxVersionN + 1;
  const direction = isObject(project.current) ? project.current.direction : undefined;
  if (isObject(direction) && currentShapeFindings('direction', direction).length === 0) {
    const recordedAt = Date.parse(String(direction.at));
    // Re-recording replaces current.direction; its latest timestamp cannot date the historical move.
    if (Number.isFinite(recordedAt) && (recordedAt <= at || (historicalMove && postN === null)) && liveSignoff(reopens, 'post', recordedAt)) {
      return { ready: true, latestPost, postN, nextPostN, composed: true, currentScene: undefined, missingScene: false, missing: [] };
    }
  }
  if (!historicalMove && isCurrentProject(project)) {
    return { ready: false, latestPost, postN, nextPostN, composed: true, currentScene: undefined,
      missingScene: false, missing: ['current.direction'] };
  }
  const composed = postN === null ? composeChoice(project, dir) : composedPost(dir, project, at);
  let currentScene: JsonObject | undefined;
  if (postN !== null) {
    currentScene = asArray(project.scenes).filter(isObject).at(-1);
  } else {
    try {
      currentScene = sceneCurrentAt(dir, project, at);
    } catch (error) {
      if (error instanceof SceneError) {
        try { currentScene = currentSceneEntry(project, at); }
        catch { currentScene = asArray(project.scenes).filter(isObject).at(-1); }
      } else throw error;
    }
  }
  return numberedPostState(project, latestPost, nextPostN, composed, currentScene, DIRECTION_SCENE_SINCE);
}

/**
 * A `post` → `direction-review` advance needs a live current direction or a numbered post
 * with the direction contract and current scene (or composed `direction@3` post).
 * Missing on the move being written or from `DIRECTION_REVIEW_ADVANCE_SINCE` is refused;
 * on an earlier move it WARNs with the same code.
 */
export function checkDirectionReviewAdvances(ctx: Ctx, forwardWrite = false): void {
  if (stageIndex(ctx.effectiveStage) < stageIndex('direction-review') || postNotPassed(ctx)) return;
  checkDirectionMove(ctx, forwardWrite, PROJECT_STAGE_ORDER, (at, historicalMove) =>
    directionReviewPostState(ctx.dir, ctx.project, at, { historicalMove }));
}

/** Check the active acceptance. Later amendments and reopens start a new walk. */
export function checkAcceptedAdvance(ctx: Ctx, from: string, move: JsonObject | undefined, reopens: readonly Reopen[], forwardWrite: boolean): void {
  const at = Date.parse(String(move?.at));
  if (!forwardWrite && Number.isFinite(at) && !liveSignoff(reopens, 'accepted', at)) return;
  const noPost = !forwardWrite && typeof move?.post_not_passed === 'boolean' ? move.post_not_passed : postNotPassed(ctx);
  const stepCursor = move?.order === PROJECT_STAGE_ORDER;
  const requiredStage = stepCursor ? (noPost ? 'motion' : 'direction') : (noPost ? 'post-interview' : 'direction-review');
  const index = stepCursor ? (stage: string) => STAGE_VALUES.indexOf(stage) : stageIndex;
  const missing: string[] = [];
  if (from === PAUSED_STAGE || index(from) < index(requiredStage)) {
    missing.push(`effective stage is ${from}; complete the work and run rig-create advance ${requiredStage}`);
  }
  if (!noPost) {
    const derived = usesDerivedPlan(ctx.project);
    const statusOf = derived && (forwardWrite || move === undefined)
      ? derivedStatusReader(ctx.dir, ctx.project, Number.isFinite(at) ? at : Infinity,
        { items: ctx.items, checked: ctx, reopens, requirePostHistory: true }) : undefined;
    const steps = forwardWrite || move === undefined ? ctx.steps.map(step => step.record) : asArray(move.steps_before);
    for (const step of steps.filter(isObject)) {
      const status = statusOf ? statusOf(step) : step.status;
      if (step.phase === 'post' && status !== 'done') {
        const id = String(step.id);
        missing.push(derivedStepKind(ctx.project, step)
          ? `plan.steps[${id}].status is ${String(status ?? 'pending')}; rebuild and record the current direction for the plan`
          : `plan.steps[${id}].status is ${String(status ?? 'pending')}; finish the step and use rig-create step-status ${id} <next-status> --by agent through done`);
      }
    }
    const direction = isObject(ctx.project.current) ? ctx.project.current.direction : undefined;
    // Today's bytes and input bindings can change after a valid historical move.
    if (!isObject(direction)) {
      missing.push('current.direction is absent; compose and run rig-create record direction');
    } else if (!liveSignoff(reopens, 'post', Date.parse(String(direction.at))) || (forwardWrite
      && currentAdvanceOutputFinding(ctx.dir, ctx.project, stepCursor ? 'accepted' : 'direction-review', {
        refusals: ctx.refusals.filter(f => f.path === 'current.direction' || f.path.startsWith('current.direction.')),
        warnings: ctx.warnings,
      }))) {
      missing.push('current.direction is stale or invalid; rebuild and run rig-create record direction');
    } else if (direction.adopted === undefined && (forwardWrite || Date.parse(String(direction.at)) <= at)) {
      const skipped = missingDirectionProducerChecks(ctx.dir, ctx.project);
      if (skipped.length > 0) {
        const path = 'current.direction.report';
        const checks = skipped.map(row => row.field).join(', ');
        const report = skipped[0]!.report;
        const finding = { code: 'ADVANCE_ACCEPTED_PRODUCER_SKIP', path,
          message: `${path}: ${report} reports SKIP/no-parts for ${checks}. Restore the Parts inputs for the listed checks, rerun rig-parts compose, and use rig-create record direction before rig-create advance accepted.` };
        if (forwardWrite) ctx.refusals.unshift(finding);
        else if (!Number.isFinite(at) || at >= Date.parse(ADVANCE_ACCEPTED_PRODUCER_SKIP_SINCE)) ctx.refusals.push(finding);
        else ctx.warnings.push(finding);
      }
    }
  }
  if (missing.length > 0) {
    const path = 'project.json.stage';
    const finding = { code: 'ADVANCE_ACCEPTED_INCOMPLETE', path, message: `${path}: ${missing.join('. ')}.` };
    if (forwardWrite) ctx.refusals.unshift(finding);
    else if (!Number.isFinite(at) || at >= Date.parse(ADVANCE_ACCEPTED_SINCE)) ctx.refusals.push(finding);
    else ctx.warnings.push(finding);
  }
  if (!noPost) checkAcceptedDirectionPublication(ctx, move, forwardWrite, citation => forwardWrite
    ? isDeepStrictEqual(citation, acknowledgedDirectionCitation(ctx.dir, ctx.project, citation.publication_id))
    : citation.version_sha256 === currentDirectionPublicationVersion(ctx.project));
}

export function stepStatusEntry(step: JsonObject, status: string, by: string, now: number): JsonObject {
  if (!Number.isFinite(now)) throw new RangeError('step-status timestamp must be a finite epoch ms');
  const entry: JsonObject = { schema: STEP_STATUS_SCHEMA, from_status: step.status ?? 'pending', status, by, at: new Date(now).toISOString() };
  if (status === 'done' && step.phase === 'rig') {
    if (step.id === PHYSICS_PLAN_STEP) entry.physics_declaration_required = true;
    if (step.id === 'seethrough') entry.bound_layers_required = true;
  }
  return entry;
}

/** Shared transition validation for the public writer and retained status history. */
export function statusTransitionFinding(entry: JsonObject, path: string): Finding | null {
  return transitionIssue(entry, path);
}

export function checkStepStatusHistory(ctx: Ctx): void {
  for (const step of ctx.steps) {
    checkStepHistory(ctx.project, step, ctx.refusals, at => {
      const allowed = [stageOfStep(step.phase, step.id)];
      const legacyAtEvent = collectSignoffs(ctx.project, []).some(s => s.stage === 'plan-approved' && s.checkpoint === null
        && s.at < Date.parse(PARTS_REVIEW_SINCE) && s.at <= at);
      if (legacyAtEvent) allowed.push(stageOfStep(step.phase, ''));
      return allowed;
    });
  }
}

/**
 * Advances and reopens must chain from the initial stage, and each step's status_history must chain from
 * pending through reopen and amendment resets to the row's status. An omitted status on an explicitly
 * tracked row means pending. A reopen's steps_before must hold the chained status at the reopen.
 * A break is dated by the latest recorded event the unrecorded move must follow, so a later writer entry
 * does not turn an older hand move into a refusal.
 */
export function checkProgressLinkage(ctx: Ctx): void {
  const since = Date.parse(PROGRESS_HISTORY_SINCE);
  const remedies: Record<string, string> = {
    STAGE_MOVE_UNLINKED: 'preserve the history and record the move through advance or reopen',
    STEP_STATUS_UNLINKED: 'preserve the history and record the move through step-status',
    REOPEN_STEP_UNLINKED: 'restore the historical reopen snapshot and its recorded step-status chain',
  };
  const push = (code: string, path: string, why: string, after: number): void => {
    (after >= since ? ctx.refusals : ctx.warnings).push({ code, path, message: `${path}: ${why}; ${remedies[code]!}` });
  };
  const signatures = collectSignoffs(ctx.project, []).filter(s => s.checkpoint === null && Number.isFinite(s.at) && stageIndex(s.stage) >= 0);
  const moves = [
    ...asArray(ctx.project.advances).map((record, index) => ({ record, path: `advances[${index}]`, advance: true, index })),
    ...asArray(ctx.project.reopens).map((record, index) => ({ record, path: `reopens[${index}]`, advance: false, index })),
  ].filter((move): move is Move => isObject(move.record) && typeof move.record.stage === 'string'
    && typeof move.record.from_stage === 'string' && Number.isFinite(eventTime(move.record.at)));
  const stepsMove = (move: Move): boolean => move.advance && move.record.order === PROJECT_STAGE_ORDER;
  checkMoveLinkage(moves, signatures, {
    stepsMove, paused: PAUSED_STAGE, canonical: canonicalProjectStage,
    stepIndex: id => STAGE_VALUES.indexOf(canonicalProjectStage(id) ?? ''), stageIndex,
  }, push);

  const legacy = collectSignoffs(ctx.project, []).some(s => s.stage === 'plan-approved' && s.checkpoint === null && s.at < Date.parse(PARTS_REVIEW_SINCE));
  const amendments = collectAmendments(ctx.project, []);
  for (const step of ctx.steps) {
    const history = step.record.status_history;
    if (!Array.isArray(history) || history.length === 0
      || Array.from(history).some(raw => statusTransitionFinding(isObject(raw) ? raw : {}, '') !== null)) continue;
    const executes = [stageOfStep(step.phase, step.id), ...(legacy ? [stageOfStep(step.phase, '')] : [])];
    const reopenResets = asArray(ctx.project.reopens).map((r, index) => ({ r, index })).filter(({ r }) => isObject(r)
      && (Array.isArray(r.steps_before) ? r.steps_before.some(s => isObject(s) && s.id === step.id)
        : stageIndex(stageOfStep(step.phase, step.id)) >= stageIndex(String(r.stage))))
      .map(({ r, index }) => ({ index, at: eventTime((r as JsonObject).at) }));
    const amendResets = amendments.filter(a => amendmentResetsStep(a.target, step.phase, step.id, step.record.rests_on)).map(a => a.at);
    // Older interview-answer and rigging motion-track amendments could reset the full stage suffix.
    const allowedResets = amendments.filter(a => (a.target.kind === 'interview-answer' || isRiggingMotionAmendment(a.target))
      && !amendmentResetsStep(a.target, step.phase, step.id, step.record.rests_on)
      && stageIndex(stageOfStep(step.phase, step.id)) >= stageIndex(a.stage)).map(a => a.at);
    const stepStage = stageOfStep(step.phase, step.id);
    const stepArrival = stepStage === 'parts' ? 'parts' : stepStage === 'rigging' ? 'motion' : 'direction';
    const arrivals = moves.filter(m => m.advance && (stepsMove(m) ? m.record.stage === stepArrival
      : executes.includes(String(m.record.stage)))).map(m => eventTime(m.record.at));
    checkStepLinkage(step, history as JsonObject[], asArray(ctx.project.reopens), isCompactPlanStep(ctx.project, step.record),
      { reopenResets, amendResets, allowedResets, arrivals }, push);
  }
}
