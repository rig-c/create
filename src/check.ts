/**
 * Collect every finding for a stored project or a proposed write. The order
 * here is also the order in the report. Record publication omits producer
 * validation while retaining stage, answer and approval checks.
 */
import { resolve } from 'node:path';
import { amendmentSummaries } from './amend.ts';
import { checkAgentBounces } from './agent-bounce.ts';
import { checkAskCoverage } from './ask-coverage.ts';
import { checkCandidateReceipts } from './candidate-check.ts';
import { checkCgGates } from './cg-gates.ts';
import { runCommentAndVerdictChecks } from './check-comment-verdicts.ts';
import { type CheckReport, type Ctx, type Finding, type Item } from './check-context.ts';
import { checkDeclaredOutput, type DeclaredStepOutput } from './check-declared-output.ts';
import { checkAnswers, checkDerived, collectItems, compositionOnlyPostQuestions, loadCollection } from './check-interview.ts';
import { runCurrentOutputChecks, runPreparedOutputChecks } from './check-output-gates.ts';
import { locateCheckSource, readCheckSource } from './check-project-input.ts';
import { checkRecordValues, projectHeader } from './check-project-record.ts';
import { resolveStageState, resolveStoredStage } from './check-project-stage-state.ts';
import { checkProjectWaypoints, projectWaypoints } from './check-project-waypoints.ts';
import { recordCheckReads } from './check-reads.ts';
import { signed } from './check-signoffs.ts';
import { appearanceBarWarnings, checkPartsVerdictDrafts, checkPlanSteps, checkStages, isCurrentPathProject } from './check-stage-plan.ts';
import { checkCheckpointEvidence } from './checkpoint-evidence.ts';
import { checkChoices } from './choices.ts';
import { checkCollectionBinding, withCandidateProject } from './collection-binding-reader.ts';
import { checkComposeValues } from './compose-value.ts';
import { checkCorrections } from './corrections.ts';
import { checkCurrentDirectionCamera, checkCurrentDirectionMotionSeams } from './current-direction.ts';
import { PHYSICS_PLAN_STEP, hasRecordedMotionRender, outputRoot, plannedRigPhysicsFinding, type CurrentFindingInfo, type RigPartsMembership } from './current.ts';
import type { StepStatusReader } from './derived-plan.ts';
import { checkDirections } from './direction.ts';
import { checkDrafts, draftVersionFindings } from './drafts.ts';
import { type PartImageIdentity } from './edited-part-inputs.ts';
import { checkFeedback } from './feedback.ts';
import { checkFigureMask } from './figure-mask.ts';
import { checkFixLedger } from './fix-ledger.ts';
import { checkInputs } from './inputs.ts';
import { intakeWarnings } from './intake.ts';
import { boundAdvanceOutputFinding } from './job-advance.ts';
import { pendingPublicationHoles } from './job-outbox.ts';
import { checkMeshesBust } from './meshes-bust.ts';
import { checkOverrides } from './overrides.ts';
import { ownerChatFinding } from './owner-chat.ts';
import { ownerLanguageFinding } from './owner-language.ts';
import { agentGuideWarnings, createPinWarning, packageUpgradeFindings, packageUpgradeWarnings } from './package-upgrades.ts';
import { paintingBorderWarning } from './painting-opacity.ts';
import { partEditHoles } from './part-edit-coverage.ts';
import { type PendingPartsCheck } from './parts-check.ts';
import type { PartsSections } from './parts-sections.ts';
import { producerBarFinding } from './plan-bar-amendments.ts';
import { checkPreparedInputs } from './prepared-inputs.ts';
import { withProjectRestore } from './project-carry.ts';
import { checkProvenance } from './provenance.ts';
import { reopenLapseWarnings } from './reopen-lapses.ts';
import { isDiscardReceipt } from './review-act.ts';
import { checkTurnValue } from './rig-version.ts';
import { checkScenes } from './scene.ts';
import { checkScratchBindings } from './scratch-bindings.ts';
import { checkSetupPainting } from './setup-painting.ts';
import { checkSignoffAnswers } from './signoff-answers.ts';
import { checkAdvances, checkPauses, checkProgressLinkage, checkRiggingInterviewPainting, checkStepStatusHistory } from './stage-progress.ts';
import { HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES, STAGE_VALUES, approvalStageOfStep, canonicalProjectStage, hasStageOrder, matchesStageValues } from './stages.ts';
import { checkStepPlans } from './step-plans.ts';
import { checkRiggingContext } from './structure.ts';
import { type JsonObject } from './templates.ts';
import { type DerivedSet } from './waypoints.ts';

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
export { PLANNED_SEETHROUGH_LAYERS_MISSING, PLANNED_MOTION_RENDER_MISSING } from './check-planned-outputs.ts';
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

/** Interpret the stored cursor for historical phase readers, before pause and amendment handling. */
export function interpretProjectStage(project: JsonObject, items: readonly Item[], statusOf?: StepStatusReader): string | undefined {
  return resolveStoredStage(project, items, statusOf);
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
  const stageState = resolveStageState(dir, project, stage, cursor, items, collection, currentPath, refusals, warnings, options.now, options.recordPublication);
  const { reopens, historySignoffs, signoffs, replaced, firstBarAt, amendments, statusOf, effectiveStage, effectiveCursor, ctx } = stageState;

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
  const prepared = runPreparedOutputChecks(ctx, cursor, effectiveCursor, replaced, currentPath, statusOf, options, declaredStepOutputFinding);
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
    runCurrentOutputChecks(ctx, cursor, currentPath, statusOf, reopens, prepared, currentInfo, options, declaredStepOutputFinding);
  }
  const provenance = options.recordPublication ? [] : checkProvenance(ctx, parts);
  const feedback = options.recordPublication ? [] : checkFeedback(ctx, options.now);
  const { comments, closedWarnings } = runCommentAndVerdictChecks(ctx, currentPath, amendments, options);
  checkCgGates(ctx, options.recordPublication);
  if (!options.recordPublication) checkSetupPainting(ctx);
  if (!options.recordPublication) checkFigureMask(ctx);
  checkMeshesBust(ctx);
  checkTurnValue(ctx);
  if (!hasStageOrder(project)) warnings.push(STAGE_ORDER_LEGACY_FINDING);
  refusals.push(...prepared.inputFindings.refusals);
  warnings.push(...prepared.inputFindings.warnings);
  if (prepared.transparent) {
    if (prepared.flattenedPainting !== undefined) options.onFlattenedPainting?.(prepared.flattenedPainting);
    else warnings.push(paintingBorderWarning(dir, prepared.transparent.path));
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
    ...(prepared.boundLayers ? { bound_layers: prepared.boundLayers } : {}),
    feedback,
    ...(amendments.length === 0 ? {} : { amendments: amendmentSummaries(project, amendments, reopens) }),
    ...(ledger.length === 0 ? {} : { ledger }),
    ...(comments.length === 0 ? {} : { comments }),
    refusals,
    warnings: closedWarnings?.size
      ? warnings.filter(warning => warning.code !== 'REVIEW_ANSWER_COMMENT_ROUTED' || !closedWarnings.has(warning.path))
      : warnings,
    ...(holes.length ? { holes } : {}),
  };
}
