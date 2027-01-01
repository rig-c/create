/**
 * Collect every finding for a stored project or a proposed write. The order
 * here is also the order in the report. Record publication omits producer
 * validation while retaining stage, answer and approval checks.
 */
import { checkCandidateReceipts } from './candidate-check.ts';
import { derivedStatusReader, derivedStepKind, usesDerivedPlan, type StepStatusReader } from './derived-plan.ts';
import { ownerChatFinding } from './owner-chat.ts';
import { ownerLanguageFinding } from './owner-language.ts';
import { agentGuideWarnings, createPinWarning, packageUpgradeFindings, packageUpgradeWarnings } from './package-upgrades.ts';
import { checkScratchBindings } from './scratch-bindings.ts';
import { checkPublicationGenerations } from './job-publication.ts';
import { collectBarAmendments, producerBarFinding } from './plan-bar-amendments.ts';
import { partsReadFindings, latestPartsVerdictFinding, PARTS_VERDICT_LATEST_SINCE } from './parts-verdict-record.ts';
import { partsActFindings } from './parts-act.ts';
import { isDiscardReceipt, reviewActFindings, type VerifiedInterviewPick } from './review-act.ts';
import { checkCommentClosures, openOutputCommentFinding, projectCommentViews } from './comment-closures.ts';
import { checkStandingReviewComments } from './check-review-comments.ts';
import { checkInterviewCommentClosures } from './interview-comment-closures.ts';
import { checkCheckpointEvidence } from './checkpoint-evidence.ts';
import {
  checkAcceptedAdvance, checkAdvances, checkDirectionReviewAdvances, checkPauses, checkProgressLinkage,
  checkRiggingInterviewPainting, checkStepStatusHistory,
} from './stage-progress.ts';
import { checkPartsChecks, type PendingPartsCheck } from './parts-check.ts';
import { pendingPublicationHoles } from './job-outbox.ts';
import { checkSignoffAnswers } from './signoff-answers.ts';
import { checkSignoffTarget, isCurrentPartsSignoff, signoffTargetFormat } from './signoff-target.ts';
import { checkOverrides } from './overrides.ts';
import { intakeWarnings } from './intake.ts';
import { checkDirections } from './direction.ts';
import { checkCurrentDirectionCamera, checkCurrentDirectionMotionSeams } from './current-direction.ts';
import { checkScenes } from './scene.ts';
import { checkCorrections } from './corrections.ts';
import { partEditHoles } from './part-edit-coverage.ts';
import { type PartImageIdentity } from './edited-part-inputs.ts';
import { amendmentSummaries, collectAmendments, liveRecordedSignoff } from './amend.ts';
import { recordCheckReads } from './check-reads.ts';
import { resolve } from 'node:path';
import { checkCollectionBinding, withCandidateProject } from './collection-binding-reader.ts';
import { checkProjectWaypoints, projectWaypoints } from './check-project-waypoints.ts';
import type { PartsSections } from './parts-sections.ts';
import { withProjectRestore } from './project-carry.ts';
import { checkRiggingContext } from './structure.ts';
import { checkDrafts, draftVersionFindings } from './drafts.ts';
import { checkFixLedger } from './fix-ledger.ts';
import { checkCgGates } from './cg-gates.ts';
import { checkFigureMask } from './figure-mask.ts';
import { checkSetupPainting } from './setup-painting.ts';
import { checkChoices, pendingInterviewOptions } from './choices.ts';
import { checkAskCoverage } from './ask-coverage.ts';
import { checkAgentBounces } from './agent-bounce.ts';
import { checkInputs } from './inputs.ts';
import { paintingBorderWarning } from './painting-opacity.ts';
import { checkPreparedInputs } from './prepared-inputs.ts';
import { checkMeshesBust } from './meshes-bust.ts';
import { checkComposeValues } from './compose-value.ts';
import { checkProvenance } from './provenance.ts';
import { checkFeedback } from './feedback.ts';
import { checkReviews } from './review.ts';
import { checkAppliedReview } from './applied-review.ts';
import { checkReviewPackages } from './review-package.ts';
import { checkTurnValue, rigRegistrationFindings } from './rig-version.ts';
import {
  currentFindings, hasNumberedOutputs, hasRecordedMotionRender, isCurrentProject, outputRoot,
  PHYSICS_PLAN_STEP, plannedRigPhysicsFinding, RIG_PARTS_MEMBERSHIP_CHANGED, type CurrentFindingInfo,
  type RigPartsMembership,
} from './current.ts';
import { checkPreInterview } from './pre-interview.ts';
import { checkStepPlans } from './step-plans.ts';
import { boundAdvanceOutputFinding, currentAdvanceOutputFinding } from './job-advance.ts';
import { latestPostMotionAmendment, recordedMotionAfterAmendment } from './post-timing.ts';
import {
  HISTORICAL_STAGE_VALUES, PARTS_REVIEW, PARTS_STEPS, PAUSED_STAGE, PROJECT_STAGE_ORDER,
  approvalStageOfStep, canonicalProjectStage, currentStepPlan, hasStageOrder, interviewStageOfGuide,
  isProjectStage, LEGACY_STAGE_VALUES, matchesStageValues, silentInterviewItems, STAGE_VALUES, stageIndex,
  stageOfStep,
} from './stages.ts';
import { type JsonObject } from './templates.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { reopenLapseWarnings } from './reopen-lapses.ts';
import { collectPlanReplaced, checkReplacedSignoffs, collectCheckpointWithdrawals } from './plan-history.ts';
import { isRetiredPostQuestion, type DerivedSet } from './waypoints.ts';
import {
  type Finding, type CheckReport, type Item, type Step, type Ctx, isObject, asArray, time,
  collectSteps,
} from './check-context.ts';
import { collectSignoffs, signed, latestSignoff, firstUnsignedStage, planApprovedBeforePartsReview } from './check-signoffs.ts';
import { answered, loadCollection, collectItems, checkAnswers, checkDerived, compositionOnlyPostQuestions } from './check-interview.ts';
import { PLANNED_STEP_INCOMPLETE, stepOutputChecks } from './check-step-outputs.ts';
import {
  appearanceBarWarnings, isCurrentPathProject, checkPlanSteps, checkStages, checkPartsVerdictDrafts,
  currentTargetSignoffs,
} from './check-stage-plan.ts';
import { projectHeader, checkRecordValues } from './check-project-record.ts';
import { locateCheckSource, readCheckSource } from './check-project-input.ts';
import { firstCheckpointTime, historicalSignoffs } from './check-project-history.ts';
import { storedStage } from './check-stage-cursor.ts';
import { checkEffectiveCursor } from './check-effective-cursor.ts';
import {
  plannedOutputSteps, checkLayerObligation, checkProducerBars, checkPartsMembership, checkMotionAndPhysics,
  PLANNED_SEETHROUGH_LAYERS_MISSING, PLANNED_MOTION_RENDER_MISSING,
} from './check-planned-outputs.ts';
import { checkAdvanceOutputs } from './check-advance-outputs.ts';
import { checkDeclaredOutput, type DeclaredStepOutput } from './check-declared-output.ts';

export {
  APPEARANCE_IN_MOTION_PHRASES, appearanceBarWarnings, isCurrentPathProject, PLAN_STEP_ANSWER_SINCE,
  priorPlanAnswerDates, activeCurrentSignoffTargetPath,
} from './check-stage-plan.ts';
export { formatReport } from './check-report.ts';

export {
  type Finding, type CheckReport, type AnswerState, type Item, type Step, type Ctx, isObject, asArray,
  asString, readJsonObject,
} from './check-context.ts';
export { collectSignoffs } from './check-signoffs.ts';
export {
  collectionQuestion, collectionAnswer, classify, isDecision, answered, loadCollection, collectItems,
  itemFor, postNotPassed,
} from './check-interview.ts';
export { PLANNED_STEP_OUTPUTS_SINCE } from './check-step-outputs.ts';

export { PROJECT_SCHEMA } from './check-project-record.ts';
export { PLANNED_SEETHROUGH_LAYERS_MISSING, PLANNED_MOTION_RENDER_MISSING };
export { ADVANCE_STALE_PARTS_SINCE } from './check-advance-outputs.ts';

export const STAGE_ORDER_LEGACY_FINDING: Finding = { code: 'STAGE_ORDER_LEGACY', path: 'interview.order', message: 'interview.order: legacy interview order; preserve old rig guides as history, not as answers asked after parts; adopt explicitly with a fresh rigging-interview sign-off' };

export const COLLECTION_SCHEMA = 'rig-create/collection@0';

export function declaredStepOutputFinding(dir: string, project: JsonObject, output: DeclaredStepOutput): Finding | undefined {
  return checkDeclaredOutput(dir, project, output, {
    physicsStep: PHYSICS_PLAN_STEP, hasRecordedMotionRender, plannedRigPhysicsFinding, outputRoot,
    boundAdvanceOutputFinding, producerBarFinding, withProjectRestore,
    boundLayers(dir, project) {
      const inputs = { dir, project, refusals: [], warnings: [] };
      return checkPreparedInputs(inputs, true, checkInputs(inputs, true)).boundLayers;
    },
  });
}

function cursorReaders(project: JsonObject, items: readonly Item[], statusOf?: StepStatusReader) {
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

/** Interpret the stored cursor for historical phase readers, before pause and amendment handling. */
export function interpretProjectStage(project: JsonObject, items: readonly Item[], statusOf?: StepStatusReader): string | undefined {
  return storedStage(cursorReaders(project, items, statusOf), project, {
    canonicalProjectStage, isProjectStage, time, order: PROJECT_STAGE_ORDER,
    currentValues: matchesStageValues(project.stage_values, STAGE_VALUES),
  });
}

/** The waypoints and post items a project is checked against at the installed parts (`packages upgrade` regenerates `config[]` from it). */
export function deriveProjectWaypoints(project: JsonObject, parts: PartsSections,
  items = collectItems(project, { collection: null })): DerivedSet {
  return projectWaypoints(project, parts, !compositionOnlyPostQuestions(project, items));
}

function checkPlan(ctx: Ctx, replaced: JsonObject[], now: number, currentPath: boolean): void {
  const planSigned = signed(ctx, 'plan-approved') || signed(ctx, 'rigging-interview');
  checkPlanSteps(ctx, replaced, now, currentPath, planSigned);
  if (planSigned) {
    for (const item of ctx.items) {
      if (item.kind !== 'waypoint' || item.id === 'turn' || !signed(ctx, approvalStageOfStep('rig', item.id, hasStageOrder(ctx.project)))) continue;
      if ((item.state.state === 'user' || item.state.state === 'delegated') && !ctx.steps.some((s) => s.phase === 'rig' && s.id === item.id)) {
        ctx.refusals.push({ code: 'STEP_MISSING_FOR_WAYPOINT', path: `plan.steps[${item.id}]`, message: `waypoint '${item.id}' has a guide but the signed plan has no rig step '${item.id}'; one step per waypoint the plan passes` });
      }
    }
  }
}

interface CheckOptions {
  now: number;
  onGeneratorProvenance?: (notice: string) => void;
  forwardWrite?: boolean;
  /** Report bytes to publish with the final advance after candidate validation. */
  pendingPartsCheck?: PendingPartsCheck;
  readOnly?: boolean;
  /** Reader entry points can check pending comments on the accepted project's bound Review job. */
  includeLiveReviewComments?: boolean;
  /** The stored record before a new acceptance, which is what the job reader can verify. */
  beforeAcceptance?: JsonObject;
  recordReads?: boolean;
  recordPublication?: boolean;
  /** Next must derive and verify its actions against the exact stored record that check read. */
  onStoredProject?: (project: JsonObject, bytes: Buffer, assertUnchanged: () => void) => void;
  /** Internal phase readers need the stored identity and the interpreted historical effective stage. */
  rawStageReport?: boolean;
  /** Forward producer guidance can use the verified opaque working copy without exposing it in the report. */
  onFlattenedPainting?: (path: string) => void;
  /** Supply next with the verified member paths of a bound inputs/layers run. */
  onLayerInputPaths?: (paths: readonly string[]) => void;
  /** Supply next with the retained Parts comparison after publication clears it. */
  onPartsDisplayNotice?: (finding: Finding) => void;
  onPartsMembership?: (membership: RigPartsMembership) => void;
  /** Exact target selected by the resume writer when validating the pause exit. */
  resumeStage?: string;
  includeRoutedAnswerWarnings?: boolean;
  /** Candidate `comment_closures[]` index whose `after` hashes must match disk at write time. */
  verifyingCommentClosure?: number;
  /** Test-only override for the running Create version; never set by any CLI path. */
  runningCreateVersion?: string;
}

/**
 * With a candidate record, validate the would-be write against the same project files without writing it.
 * `options.now` is the instant the check runs at (ms since the epoch); see docs/CLOCK.md "The clock".
 * With `options.recordReads`, the report also lists every project file the check read (`reads`).
 * `recordPublication` checks the decision record and its answer/approval evidence,
 * without revalidating producer artifacts. Stage resolution and record predicates
 * are shared; the default remains the full project check.
 * `includeRoutedAnswerWarnings` adds informational Review answer comments for next.
 */
export function checkProject(projectDirArg: string, candidate: JsonObject | undefined, options: CheckOptions): CheckReport {
  const dir = resolve(projectDirArg);
  const source = locateCheckSource(projectDirArg, candidate);
  const check = () => checkProjectOnce(dir, source, options);
  const run = () => candidate === undefined ? check() : withCandidateProject(dir, candidate, check);
  if (!options.recordReads) return run();
  const { value, reads } = recordCheckReads(dir, run);
  return { ...value, reads };
}

function checkProjectOnce(dir: string, input: ReturnType<typeof locateCheckSource>, options: CheckOptions): CheckReport {
  const { source, bytes, assertUnchanged } = readCheckSource(input, options.onStoredProject !== undefined);
  // Outbox reconciliation can read project.json to date pending versions.
  const holes = 'failure' in source && source.failure.code === 'PROJECT_JSON_INVALID'
    ? [] : pendingPublicationHoles(dir, options.readOnly);
  const header = projectHeader(source, dir, holes, {
    stages: STAGE_VALUES,
    canonical: canonicalProjectStage,
    recognizes: raw => [STAGE_VALUES, HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES].some(values => matchesStageValues(raw, values)),
  }, options.onGeneratorProvenance);
  if (!header.valid) return header.report;
  const { project, stage, cursor, invariants, refusals, warnings } = header;
  if (bytes && assertUnchanged) options.onStoredProject?.(project, bytes, assertUnchanged);

  refusals.push(...packageUpgradeFindings(project));
  warnings.push(...packageUpgradeWarnings(project));
  checkScratchBindings(project, refusals, warnings);
  checkCollectionBinding(dir, project, refusals);
  const collection = loadCollection(dir, project);
  const items = collectItems(project, { collection });
  const currentPath = isCurrentPathProject(project, items);
  if (!options.recordPublication) {
    const createPin = createPinWarning(dir, collection, options.runningCreateVersion, currentPath);
    if (createPin) warnings.push(createPin);
    warnings.push(...agentGuideWarnings(dir, collection, currentPath));
  }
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
  collectCheckpointWithdrawals(project, refusals, options.now);
  collectBarAmendments(project, refusals, options.now);
  const replaced = collectPlanReplaced(project, refusals);
  checkReplacedSignoffs(project, replaced, refusals);
  const previousSteps = collectSteps({ plan: { steps: replaced.map(entry => entry.step) } }, []);
  const planApprovedAt = planApprovedBeforePartsReview(historySignoffs);
  const firstBarAt = firstCheckpointTime(historySignoffs, signoffs, [...steps, ...previousSteps], planApprovedAt, stageOfStep, refusals);
  const amendments = collectAmendments(project, []);
  const postItems = items.filter(i => i.kind === 'post');
  const noPost = postItems.length > 0 && postItems.every(i => i.state.state === 'not_applicable');
  const statusOf = !options.recordPublication && usesDerivedPlan(project)
    ? derivedStatusReader(dir, project, options.now, { items, reopens }) : undefined;
  const interpretedStage = interpretProjectStage(project, items, statusOf) ?? stage;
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

  for (const s of signoffs) checkSignoffAnswers(ctx, s.record, `signoffs[${s.index}]`, currentPath, replaced);

  const { parts, derived } = checkProjectWaypoints(dir, project, !compositionOnlyPostQuestions(project, items), refusals,
    (parts, derived) => checkDerived(ctx, parts, derived));
  if (!options.recordPublication) checkDrafts(dir, project, refusals, warnings);
  const ledger = options.recordPublication ? [] : checkFixLedger(dir, project, refusals, warnings, options.now);
  if (!options.recordPublication) refusals.push(...draftVersionFindings(dir, project));
  checkRiggingContext(dir, project, effectiveStage, refusals, warnings);
  if (!options.recordPublication) checkPartsVerdictDrafts(ctx, historySignoffs);
  checkAdvances(ctx);
  checkAnswers(ctx, currentPath);
  checkOverrides(project, collection, refusals, warnings);
  checkAskCoverage(ctx);
  const needsStepOutputs = currentPath && (isCurrentProject(project) || matchesStageValues(project.stage_values, STAGE_VALUES));
  const numberedOutputs = hasNumberedOutputs(project);
  const derivedKind = (step: Step) => statusOf ? derivedStepKind(project, step.record) : undefined;
  const stepStatus = (step: Step) => statusOf?.(step.record) ?? step.record.status;
  const { outputSteps, derivedLayers } = plannedOutputSteps(steps, replaced, needsStepOutputs, numberedOutputs, derivedKind, PHYSICS_PLAN_STEP);
  const outputs = stepOutputChecks(ctx, cursor, outputSteps, derivedKind, options);
  const { advanceAt, current, plannedOutput, checkIncomplete } = outputs;
  const rigWork = needsStepOutputs && !numberedOutputs && effectiveCursor === 'motion';
  const layersOutput = plannedOutput('seethrough', 'parts');
  // Verify the Layers and their source before describing an incomplete Parts step.
  // Emit the input and prepared-input findings in their existing report positions.
  const inputFindings: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'> = { dir, project, refusals: [], warnings: [] };
  const preparedFindings: typeof inputFindings = { dir, project, refusals: [], warnings: [] };
  const transparent = checkInputs(inputFindings, !options.recordPublication);
  const { flattenedPainting, boundLayers, layerInputPaths } = options.recordPublication ? {}
    : checkPreparedInputs(preparedFindings, layersOutput !== undefined || derivedLayers !== undefined || (needsStepOutputs && effectiveCursor === 'parts'),
      transparent, options.onLayerInputPaths !== undefined);
  checkIncomplete(stepStatus, boundLayers);
  refusals.push(...preparedFindings.refusals);
  warnings.push(...preparedFindings.warnings);
  if (layerInputPaths) options.onLayerInputPaths?.(layerInputPaths);
  if (!options.recordPublication) checkLayerObligation(ctx, cursor, boundLayers, layersOutput, derivedLayers, derivedKind,
    () => declaredStepOutputFinding(dir, project, { id: 'seethrough', boundLayers }));
  checkAgentBounces(ctx);
  checkPlan(ctx, replaced, options.now, currentPath);
  checkCheckpointEvidence(dir, project, refusals);
  warnings.push(...appearanceBarWarnings(project, options.now));
  checkStages(ctx);
  checkRiggingInterviewPainting(ctx);
  checkStepStatusHistory(ctx);
  checkProgressLinkage(ctx);
  checkPauses(ctx);
  const currentInfo: CurrentFindingInfo = { now: options.now, onPartsDisplayNotice: options.onPartsDisplayNotice };
  if (!options.recordPublication) {
    checkPartsChecks(ctx, options.forwardWrite, options.pendingPartsCheck);
    checkDirectionReviewAdvances(ctx, options.forwardWrite);
    checkPreInterview(ctx);
    checkReviews(ctx);
    checkPublicationGenerations(dir, project, refusals);
    checkReviewPackages(ctx);
    refusals.push(...rigRegistrationFindings(dir, project, warnings, collection));
    refusals.push(...currentFindings(dir, project, warnings, currentInfo));
    checkProducerBars(ctx, cursor, STAGE_VALUES, PAUSED_STAGE, record => producerBarFinding(dir, project, record, options.now));
    if (currentInfo.partsMembership) options.onPartsMembership?.(currentInfo.partsMembership);
    checkPartsMembership(ctx, cursor, STAGE_VALUES, options.forwardWrite, RIG_PARTS_MEMBERSHIP_CHANGED);
    checkMotionAndPhysics(ctx, outputs, rigWork, derivedKind, PHYSICS_PLAN_STEP,
      stale => declaredStepOutputFinding(dir, project, { id: 'motion', stale }),
      (step, requireDeclaration) => declaredStepOutputFinding(dir, project, { id: PHYSICS_PLAN_STEP, step, requireDeclaration }));
    if (currentPath) checkAdvanceOutputs(ctx, {
      current, advanceAt, forwardWrite: options.forwardWrite, order: PROJECT_STAGE_ORDER,
      incompleteCode: PLANNED_STEP_INCOMPLETE, physicsStep: PHYSICS_PLAN_STEP, partsRoot: outputRoot('parts'),
      needsOutput: statusOf && ((kind, pendingOnly) => steps.some(step => derivedKind(step) === kind
        && (pendingOnly ? statusOf(step.record) === 'pending' : statusOf(step.record) !== 'done'))),
      directionFinding: () => currentAdvanceOutputFinding(dir, project, 'direction', { refusals, warnings }),
      partsFinding: () => boundAdvanceOutputFinding(dir, project, 'parts', 'direction', { refusals, warnings }),
      motionNeedsRender() {
        const amendment = latestPostMotionAmendment(project, options.now);
        return !!amendment && !recordedMotionAfterAmendment(dir, project, amendment, options.now);
      },
      hasNumberedOutputs,
      checkAcceptance: (from, acceptance) => checkAcceptedAdvance(ctx, from, acceptance, reopens, options.forwardWrite === true),
    });
    checkAppliedReview(ctx);
  }
  const provenance = options.recordPublication ? [] : checkProvenance(ctx, parts);
  const feedback = options.recordPublication ? [] : checkFeedback(ctx, options.now);
  const picks: VerifiedInterviewPick[] | undefined = project.interview_comment_closures === undefined ? undefined : [];
  refusals.push(
    ...reviewActFindings(project, warnings, options.includeRoutedAnswerWarnings ? warnings : undefined, picks),
    ...partsActFindings(dir, project),
    ...(options.recordPublication ? [] : partsReadFindings(dir, project)),
  );
  const closures = picks && checkInterviewCommentClosures(dir, project, picks, options.now);
  if (closures) refusals.push(...closures.findings);
  const commentClosures = checkCommentClosures(dir, project, options.now, options.verifyingCommentClosure);
  refusals.push(...commentClosures.findings);
  warnings.push(...commentClosures.warnings);
  const comments = options.recordPublication ? []
    : projectCommentViews(dir, project, commentClosures.closed, currentPath);
  const open = openOutputCommentFinding(dir, comments, commentClosures.repairable);
  if (open) {
    if (stage === 'accepted') {
      const acceptance = asArray(project.advances).findLast(entry => isObject(entry) && entry.stage === 'accepted');
      if (options.forwardWrite || (isObject(acceptance) && 'comment_dispositions' in acceptance)) refusals.unshift(open);
      else warnings.push({ ...open,
        message: `project.json.${open.path}: an earlier release recorded this acceptance with comment dispositions optional, so check and handoff only warn; a new rig-create advance accepted is refused until each open comment has a disposition.` });
    } else warnings.push(open);
  }
  if (currentPath && stage === 'accepted' && (options.includeLiveReviewComments || options.beforeAcceptance)) {
    checkStandingReviewComments(dir, options.beforeAcceptance ?? project, refusals, warnings, options.beforeAcceptance !== undefined);
  }
  const draftAmendments = amendments.filter(amendment => amendment.target.kind === 'draft');
  for (const [index, raw] of asArray(project.signoffs).entries()) {
    if (!isObject(raw) || raw.stage !== PARTS_REVIEW || isCurrentPartsSignoff(raw) || typeof raw.draft_id !== 'string') continue;
    const at = typeof raw.at === 'string' ? Date.parse(raw.at) : NaN;
    if (!liveSignoff(draftAmendments, PARTS_REVIEW, at)) continue;
    const finding = latestPartsVerdictFinding(project, raw.draft_id, `signoffs[${index}].draft_id`);
    if (finding) (at < Date.parse(PARTS_VERDICT_LATEST_SINCE) ? warnings : refusals).push(finding);
  }
  checkCgGates(ctx, options.recordPublication);
  if (!options.recordPublication) checkSetupPainting(ctx);
  if (!options.recordPublication) checkFigureMask(ctx);
  checkMeshesBust(ctx);
  checkTurnValue(ctx);
  if (!hasStageOrder(project)) warnings.push(STAGE_ORDER_LEGACY_FINDING);
  refusals.push(...inputFindings.refusals);
  warnings.push(...inputFindings.warnings);
  if (transparent) {
    if (flattenedPainting !== undefined) options.onFlattenedPainting?.(flattenedPainting);
    else warnings.push(paintingBorderWarning(dir, transparent.path));
  }
  checkChoices(ctx);
  if (!options.recordPublication && !options.recordReads) checkCandidateReceipts(ctx);
  checkStepPlans(dir, project, refusals, warnings, ctx.items, effectiveStage);
  checkComposeValues(ctx);
  checkRecordValues(project, refusals, isDiscardReceipt, ownerChatFinding);
  if (!options.recordPublication) {
    const correctionImages: PartImageIdentity[] = [];
    checkCorrections(ctx, options.now, correctionImages);
    holes.push(...partEditHoles(ctx, firstBarAt, correctionImages));
    checkScenes(ctx);
    checkDirections(ctx, options.now);
    checkCurrentDirectionCamera(dir, project, refusals, warnings);
    checkCurrentDirectionMotionSeams(dir, project, refusals, warnings);
    warnings.push(...intakeWarnings(dir, project, refusals));
  }
  warnings.push(...reopenLapseWarnings(project));
  const language = ownerLanguageFinding(project);
  if (language) warnings.push(language);

  return {
    ok: refusals.length === 0 && holes.length === 0,
    project_dir: dir,
    stage: options.rawStageReport ? stage : cursor,
    effective_stage: options.rawStageReport ? effectiveStage : effectiveCursor,
    parts: parts === null ? null : { version: parts.version, read_from: parts.read_from, dir: parts.dir },
    derived: derived === null ? null : { waypoints: derived.waypoints.map((w) => w.id), post_items: derived.post_items.map((p) => p.id) },
    invariants,
    provenance,
    ...(currentInfo.motionProvenance ? { current_motion_provenance: currentInfo.motionProvenance } : {}),
    ...(boundLayers ? { bound_layers: boundLayers } : {}),
    feedback,
    ...(amendments.length === 0 ? {} : { amendments: amendmentSummaries(project, amendments, reopens) }),
    ...(ledger.length === 0 ? {} : { ledger }),
    ...(comments.length === 0 ? {} : { comments }),
    refusals,
    warnings: closures?.closed.size
      ? warnings.filter(warning => warning.code !== 'REVIEW_ANSWER_COMMENT_ROUTED' || !closures.closed.has(warning.path))
      : warnings,
    ...(holes.length ? { holes } : {}),
  };
}
