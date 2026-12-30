/**
 * `interview --check`: reads a project's `project.json` and reports, by name,
 * every place the record breaks the contract in docs/INTERVIEW.md and
 * docs/PROJECT.md — every refusal it finds, not the first. The codes and what
 * clears each are listed in docs/CHECKS.md; a code added here is added there.
 *
 * The waypoint set is not a hand list: it is derived from the installed
 * `@rig-c/parts` sections (src/parts-sections.ts) through the placement table
 * (src/waypoints.ts). The stage order comes from src/stages.ts.
 *
 * Later cards plug in as further `check*` functions over the same `Ctx`:
 * provenance per config section (src/provenance.ts, over `versions[].provenance`), the
 * review order and post hand-off (src/review.ts, with src/stages.ts), feedback
 * answered by the next version (#9, over `versions[].verdicts` and
 * `answers_feedback`), collection pins (#7, over `collection.json`), and the
 * CG gates a full-screen scene's rig versions declare (src/cg-gates.ts), and the
 * bust's default or reasoned exclusion at `meshes` (src/meshes-bust.ts).
 */

import { checkCandidateReceipts } from './candidate-check.ts';
import { shellWord } from './shell-word.ts';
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
  checkRiggingInterviewPainting, checkStepStatusHistory, STEP_STATUS_SCHEMA,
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
import { existsSync, recordCheckReads } from './check-reads.ts';
import { join, resolve } from 'node:path';
import { checkCollectionBinding, withCandidateProject } from './collection-binding-reader.ts';
import { PartsUnreadable, readPartsSections, type PartsSections } from './parts-sections.ts';
import { checkRiggingContext } from './structure.ts';
import { checkDrafts, draftVersionFindings } from './drafts.ts';
import { checkFixLedger } from './fix-ledger.ts';
import { checkCgGates } from './cg-gates.ts';
import { checkFigureMask } from './figure-mask.ts';
import { checkSetupPainting } from './setup-painting.ts';
import { checkChoices, pendingInterviewOptions } from './choices.ts';
import { translateInvariants } from './invariants.ts';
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
  type RigPartsMembership, type CurrentKind,
} from './current.ts';
import { checkPreInterview } from './pre-interview.ts';
import { checkStepPlans } from './step-plans.ts';
import { boundAdvanceOutputFinding, currentAdvanceOutputFinding } from './job-advance.ts';
import { latestPostMotionAmendment, recordedMotionAfterAmendment } from './post-timing.ts';
import { withProjectRestore } from './project-carry.ts';
import {
  HISTORICAL_STAGE_VALUES, PARTS_REVIEW, PARTS_STEPS, PAUSED_STAGE, PROJECT_STAGE_ORDER,
  approvalStageOfStep, canonicalProjectStage, currentStepPlan, hasStageOrder, interviewStageOfGuide,
  isProjectStage, LEGACY_STAGE_VALUES, matchesStageValues, silentInterviewItems, STAGE_VALUES, stageIndex,
  stageOfStep, type ProjectStage,
} from './stages.ts';
import { generatorProvenanceNotice } from './generator-provenance.ts';
import { type Json, type JsonObject } from './templates.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { reopenLapseWarnings } from './reopen-lapses.ts';
import { collectPlanReplaced, checkReplacedSignoffs, collectCheckpointWithdrawals } from './plan-history.ts';
import { deriveWaypoints, isRetiredPostQuestion, TURN_QUESTION_SPEC, type DerivedSet } from './waypoints.ts';
import {
  type Finding, type CheckReport, type Item, type Step, type Ctx, isObject, asArray, asString, time,
  readJsonObject, collectSteps,
} from './check-context.ts';
import { collectSignoffs, signed, latestSignoff, firstUnsignedStage, planApprovedBeforePartsReview } from './check-signoffs.ts';
import { answered, loadCollection, collectItems, compositionOnlyPostQuestions, checkDerived, checkAnswers } from './check-interview.ts';
import { PLANNED_STEP_INCOMPLETE, stepOutputChecks } from './check-step-outputs.ts';
import {
  appearanceBarWarnings, isCurrentPathProject, checkPlanSteps, checkStages, checkPartsVerdictDrafts,
  currentTargetSignoffs,
} from './check-stage-plan.ts';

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

export const PROJECT_SCHEMA = 'rig-create/project@0';
export const STAGE_ORDER_LEGACY_FINDING: Finding = { code: 'STAGE_ORDER_LEGACY', path: 'interview.order', message: 'interview.order: legacy interview order; preserve old rig guides as history, not as answers asked after parts; adopt explicitly with a fresh rigging-interview sign-off' };

export const COLLECTION_SCHEMA = 'rig-create/collection@0';
export const PLANNED_SEETHROUGH_LAYERS_MISSING = 'PLANNED_SEETHROUGH_LAYERS_MISSING';
export const PLANNED_MOTION_RENDER_MISSING = 'PLANNED_MOTION_RENDER_MISSING';
export const ADVANCE_STALE_PARTS_SINCE = '2026-12-04T04:00:00Z';

type DeclaredStepOutput =
  | { id: 'seethrough'; boundLayers: string | undefined }
  | { id: 'motion'; stale: boolean }
  | { id: typeof PHYSICS_PLAN_STEP; step: Pick<Step, 'record'>; requireDeclaration: boolean }
  | { id: 'current'; kind: CurrentKind; steps: readonly JsonObject[]; now: number;
      checked: Pick<CheckReport, 'refusals' | 'warnings' | 'bound_layers'> };

/**
 * Undefined means the declared output meets this row's evidence requirement.
 * Callers supply the verified Layers binding and any motion staleness from the
 * surrounding check. The caller decides when to check and how to date a finding.
 * Current output groups also need a live binding and the evidence for their declared rows.
 */
export function declaredStepOutputFinding(dir: string, project: JsonObject, output: DeclaredStepOutput): Finding | undefined {
  switch (output.id) {
    case 'seethrough': {
      if (output.boundLayers) return;
      const path = 'plan.steps[seethrough]';
      return { code: PLANNED_SEETHROUGH_LAYERS_MISSING, path,
        message: `${path}: the completed step needs a bound layers.json from the registered painting, its verified opaque working copy, or the registered PSD used for export. Restore the recorded folder, prepare See-through layers, or register an authored PSD with rig-create input add <PSD> --origin <origin> and export it with rig-parts layers --export <run-folder> <PSD>. Bind the folder with rig-create derived add --source <actual-layer-source> --file <run-folder>.` };
    }
    case 'motion': {
      if (!output.stale && hasRecordedMotionRender(dir, project)) return;
      const code = PLANNED_MOTION_RENDER_MISSING;
      const path = 'plan.steps[motion]';
      const reason = 'the step needs the verified frame inventory bound by current.motion before done';
      const motion = isObject(project.current) ? project.current.motion : undefined;
      return !output.stale && isObject(motion)
        ? withProjectRestore(code, path, reason, 'If rebuilding, render the rig and run rig-create record motion --from <render-out>.')
        : { code, path, message: output.stale
          ? `${path}: current.motion is stale. Render the current rig and run rig-create record motion --from <render-out> before advancing.`
          : `${path}: ${reason}. Restore the recorded files or render the rig and run rig-create record motion --from <render-out>.` };
    }
    case PHYSICS_PLAN_STEP:
      return plannedRigPhysicsFinding(dir, project, output.step, output.requireDeclaration);
    case 'current': {
      const { kind, steps, checked } = output;
      const path = `current.${kind}`;
      const invalid = checked.refusals.find(finding => finding.path === path
        || finding.path.startsWith(`${path}.`) || finding.path.startsWith(`${outputRoot(kind)}/`));
      if (invalid) return invalid;
      const binding = boundAdvanceOutputFinding(dir, project, kind, 'complete plan work', checked);
      if (binding) return binding;
      for (const step of steps) {
        const policy = producerBarFinding(dir, project, step, output.now);
        if (policy) return policy;
      }
      if (kind === 'parts' && steps.some(step => step.id === 'seethrough')) {
        const inputs = { dir, project, refusals: [], warnings: [] };
        const boundLayers = checked.bound_layers ?? checkPreparedInputs(inputs, true, checkInputs(inputs, true)).boundLayers;
        return declaredStepOutputFinding(dir, project, { id: 'seethrough', boundLayers });
      }
      if (kind === 'motion') return declaredStepOutputFinding(dir, project, { id: 'motion', stale: false });
      const constraints = kind === 'rig' ? steps.find(step => step.id === PHYSICS_PLAN_STEP) : undefined;
      if (constraints) return declaredStepOutputFinding(dir, project, {
        id: PHYSICS_PLAN_STEP, step: { record: constraints }, requireDeclaration: true,
      });
      return;
    }
  }
}

function stepCursorSubstage(project: JsonObject, stage: ProjectStage, items: readonly Item[], statusOf?: StepStatusReader): string {
  const current = isObject(project.current) ? project.current : {};
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const done = (step: JsonObject) => {
    const kind = derivedStepKind(project, step);
    // Record-only readers interpret the cursor without opening producer files.
    return kind ? (statusOf ? statusOf(step) === 'done' : isObject(current[kind])) : step.status === 'done';
  };
  if (stage === 'parts' && hasStageOrder(project) && !isObject(current.parts)) {
    const partsSteps = steps.filter(step => step.phase === 'rig' && PARTS_STEPS.includes(String(step.id)));
    const completed = partsSteps.some(step => step.id === 'assemble') && partsSteps.every(done);
    const pending = items.some(item => interviewStageOfGuide(item.id, item.kind === 'post', true) === 'interview'
      && pendingInterviewOptions(item) !== undefined);
    if (!completed && (pending || silentInterviewItems(project, items, 'interview').length > 0)) return 'interview';
  }
  if (stage === 'rigging') return 'rigging-interview';
  if (stage === 'motion') {
    return isObject(current.rig) && !steps.some(step => step.phase === 'rig'
      && !(step.id === 'motion' && derivedStepKind(project, step) === 'motion')
      && stageOfStep('rig', String(step.id)) === 'rigging' && !done(step))
      ? 'rig-review' : 'rigging';
  }
  if (stage === 'direction') {
    const currentPath = isCurrentPathProject(project, items);
    const openChoice = items.some(item => item.kind === 'post' && (!currentPath || !isRetiredPostQuestion(item.id))
      && (!answered(item.state) || pendingInterviewOptions(item) !== undefined));
    if (openChoice || (currentPath && currentStepPlan(project, 'direction') === undefined)) return 'post-interview';
    return isObject(current.direction) && !steps.some(step => step.phase === 'post' && !done(step))
      ? 'direction-review' : 'post';
  }
  return stage;
}

/** Interpret the stored cursor for historical phase readers, before pause and amendment handling. */
export function interpretProjectStage(project: JsonObject, items: readonly Item[], statusOf?: StepStatusReader): string | undefined {
  const raw = project.stage;
  if (!canonicalProjectStage(raw) || typeof raw !== 'string') return undefined;
  if (!isProjectStage(raw)) return raw;
  const latest = [...asArray(project.advances), ...asArray(project.reopens), ...asArray(project.pauses)]
    .filter(isObject).filter(entry => typeof entry.stage === 'string' && Number.isFinite(time(entry.at)))
    .sort((a, b) => time(a.at) - time(b.at)).at(-1);
  const currentValues = matchesStageValues(project.stage_values, STAGE_VALUES);
  // A step-status write can translate the cursor without changing its last historical move.
  if (latest && canonicalProjectStage(latest.stage) === raw) {
    if (latest.order === PROJECT_STAGE_ORDER) return stepCursorSubstage(project, raw, items, statusOf);
    if (currentValues) return asString(latest.stage) ?? raw;
  }
  const stepCursor = raw === 'motion' || raw === 'direction' || currentValues;
  return stepCursor ? stepCursorSubstage(project, raw, items, statusOf) : raw;
}

/** The waypoints and post items a project is checked against at the installed parts (`packages upgrade` regenerates `config[]` from it). */
export function deriveProjectWaypoints(project: JsonObject, parts: PartsSections,
  items = collectItems(project, { collection: null })): DerivedSet {
  const interview = isObject(project.interview) ? project.interview : {};
  const turnInterview = asArray(interview.waypoints).some(w => isObject(w) && w.id === 'turn')
    || interview.turn_question === TURN_QUESTION_SPEC;
  const legacyPost = !compositionOnlyPostQuestions(project, items);
  return deriveWaypoints(parts.sections, turnInterview, legacyPost);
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

// ---------------------------------------------------------------------- entry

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
  const run = (): CheckReport => candidate === undefined
    ? checkProjectOnce(projectDirArg, candidate, options)
    : withCandidateProject(projectDirArg, candidate, () => checkProjectOnce(projectDirArg, candidate, options));
  if (!options.recordReads) return run();
  const { value, reads } = recordCheckReads(projectDirArg, run);
  return { ...value, reads };
}

function checkProjectOnce(projectDirArg: string, candidate: JsonObject | undefined, options: CheckOptions): CheckReport {
  const dir = resolve(projectDirArg);
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  const holes = pendingPublicationHoles(dir, options.readOnly);
  const fail = (partial: Partial<CheckReport> = {}): CheckReport => ({
    ok: false,
    project_dir: dir,
    stage: null,
    effective_stage: null,
    parts: null,
    derived: null,
    invariants: null,
    provenance: [],
    feedback: [],
    refusals,
    warnings,
    ...(holes.length ? { holes } : {}),
    ...partial,
  });

  const file = join(dir, 'project.json');
  if (candidate === undefined && !existsSync(file)) {
    refusals.push({ code: 'PROJECT_JSON_MISSING', path: file, message: `${file} does not exist; run the check in a project folder or name one` });
    return fail();
  }
  const read = candidate === undefined ? readJsonObject(file) : { ok: true as const, value: candidate };
  if (!read.ok) {
    refusals.push({ code: 'PROJECT_JSON_INVALID', path: file, message: `${file}: ${read.error}` });
    return fail();
  }
  const project = read.value;
  const generatorNotice = options.onGeneratorProvenance && generatorProvenanceNotice(project);
  if (generatorNotice) options.onGeneratorProvenance?.(generatorNotice);
  if (project.schema !== PROJECT_SCHEMA) {
    refusals.push({ code: 'SCHEMA_UNKNOWN', path: 'schema', message: `schema is ${JSON.stringify(project.schema ?? null)}; this check reads ${PROJECT_SCHEMA}` });
    return fail();
  }
  const stage = asString(project.stage);
  const cursor = canonicalProjectStage(stage);
  if (stage === null || cursor === undefined) {
    refusals.push({ code: 'STAGE_UNKNOWN', path: 'stage', message: `stage is ${JSON.stringify(project.stage ?? null)}; the stages are ${STAGE_VALUES.join(', ')}` });
    return fail();
  }
  const invariants = translateInvariants(project);
  if (![STAGE_VALUES, HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES].some(values => matchesStageValues(project.stage_values, values))) {
    warnings.push({ code: 'STAGE_VALUES_STALE', path: 'stage_values', message: `stage_values is [${asArray(project.stage_values).join(', ')}]; the order in src/stages.ts is [${STAGE_VALUES.join(', ')}]; the next advance or step-status write regenerates it` });
  }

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
  const historySignoffs = collectSignoffs(project, refusals).filter(s => {
    if (HISTORICAL_STAGE_VALUES.includes(s.stage)) return true;
    const path = `signoffs[${s.index}]`;
    refusals.push({ code: 'SIGNOFF_UNKNOWN_STAGE', path, message: `${path}: unknown stage ${s.stage}; use a known stage` });
    return false;
  });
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
  // Superseded signatures grant no authority, but malformed checkpoint history is still reported.
  for (const s of historySignoffs) {
    if (s.checkpoint === null || liveRecordedSignoff(reopens, s)) continue;
    const found = [...steps, ...previousSteps].some(step => step.id === s.checkpoint
      && (s.stage === stageOfStep(step.phase, step.id) || (planApprovedAt !== null && s.stage === stageOfStep(step.phase, ''))));
    if (!found) {
      const path = `signoffs[${s.index}]`;
      refusals.push({ code: 'SIGNOFF_UNKNOWN_CHECKPOINT', path, message: `${path}: historical checkpoint ${s.checkpoint} names no step in ${s.stage}; restore the original signature` });
    }
  }
  const amendments = collectAmendments(project, []);
  const postItems = items.filter(i => i.kind === 'post');
  const noPost = postItems.length > 0 && postItems.every(i => i.state.state === 'not_applicable');
  const amendedFrom = Math.min(...amendments.map(a => stageIndex(a.stage)));
  const statusOf = !options.recordPublication && usesDerivedPlan(project)
    ? derivedStatusReader(dir, project, options.now, { items, reopens }) : undefined;
  const interpretedStage = interpretProjectStage(project, items, statusOf) ?? stage;
  const pause = asArray(project.pauses).at(-1);
  const pauseOrigin = stage === PAUSED_STAGE && isObject(pause) && pause.stage === PAUSED_STAGE
    && pause.order === PROJECT_STAGE_ORDER && isProjectStage(pause.from_stage) ? pause.from_stage : undefined;
  const resumeStage = pauseOrigin !== undefined ? stepCursorSubstage(project, pauseOrigin, items, statusOf)
    : stage === PAUSED_STAGE || (!currentPath && amendments.length > 0)
    ? firstUnsignedStage(signoffs, steps, planApprovedAt !== null, hasStageOrder(project), amendedFrom, noPost)
    : interpretedStage;
  const resumed = stage === PAUSED_STAGE || stageIndex(resumeStage) < stageIndex(interpretedStage);
  const effectiveStage = resumed ? resumeStage : interpretedStage;
  const effectiveCursor = pauseOrigin ?? (resumed ? canonicalProjectStage(effectiveStage) ?? cursor : cursor);
  // Only a project already past `parts-review` when the stage arrived is exempt; one still at or before it goes through it.
  const predatesPartsReview = planApprovedAt !== null && stageIndex(effectiveStage) > stageIndex(PARTS_REVIEW) ? planApprovedAt : null;
  const ctx: Ctx = { dir, project, refusals, warnings, items, signoffs, steps, stage, effectiveStage, collection, predatesPartsReview };

  for (const s of signoffs) checkSignoffAnswers(ctx, s.record, `signoffs[${s.index}]`, currentPath, replaced);

  let parts: PartsSections | null = null;
  let derived: DerivedSet | null = null;
  try {
    parts = readPartsSections(dir);
    derived = deriveProjectWaypoints(project, parts, items);
    checkDerived(ctx, parts, derived);
  } catch (e) {
    if (!(e instanceof PartsUnreadable)) throw e;
    refusals.push({ code: e.code, path: '@rig-c/parts', message: e.message });
  }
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
  const outputSteps = needsStepOutputs ? steps.filter(step => {
    if (step.phase !== 'rig' || !['seethrough', 'motion', PHYSICS_PLAN_STEP].includes(step.id)) return false;
    const transition = asArray(step.record.status_history).at(-1);
    // Adopting or rebuilding a numbered output does not rewrite its old step history.
    return derivedKind(step) !== undefined || !numberedOutputs || (isObject(transition) && transition.schema === STEP_STATUS_SCHEMA)
      || replaced.some(entry => entry.action === 'removed' && isObject(entry.step) && entry.step.id === step.id && entry.at === step.record.drafted_at);
  }) : [];
  const { advanceAt, crosses, current, explicitDone, plannedOutput, outputFindings, checkIncomplete } =
    stepOutputChecks(ctx, cursor, outputSteps, derivedKind, options);
  const rigWork = needsStepOutputs && !numberedOutputs && effectiveCursor === 'motion';
  const layersOutput = plannedOutput('seethrough', 'parts');
  const derivedLayers = outputSteps.find(step => step.id === 'seethrough' && derivedKind(step) === 'parts');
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
  if (!options.recordPublication && layersOutput) {
    const finding = declaredStepOutputFinding(dir, project, { id: 'seethrough', boundLayers });
    if (finding) {
      const completion = asArray(layersOutput.step.record.status_history).at(-1);
      const stamped = isObject(completion) && Object.hasOwn(completion, 'bound_layers_required');
      if (derivedKind(layersOutput.step) !== undefined || stamped) refusals.push(finding);
      else warnings.push({ ...finding, message: `${finding.path}: the See-through completion was written by an earlier release, which did not record a Layers binding. The completion stands. To bind one, use an authored PSD registered with rig-create input add <PSD> --origin <origin>, run rig-parts layers --export <run-folder> <PSD>, then run rig-create derived add --source <PSD> --file <run-folder>.` });
    }
  } else if (!options.recordPublication && cursor === 'parts' && derivedLayers && !boundLayers) {
    const path = 'plan.steps[seethrough]';
    warnings.push({ code: PLANNED_SEETHROUGH_LAYERS_MISSING, path,
      message: `${path}: the planned step still needs a verified Layers folder. Prepare the layers or restore the recorded folder, then bind it with rig-create derived add --source <actual-layer-source> --file <run-folder>.` });
  }
  checkAgentBounces(ctx);
  checkPlan(ctx, replaced, options.now, currentPath);
  checkCheckpointEvidence(dir, project, refusals);
  warnings.push(...appearanceBarWarnings(project, options.now));
  checkStages(ctx);
  checkRiggingInterviewPainting(ctx);
  checkStepStatusHistory(ctx);
  checkProgressLinkage(ctx);
  checkPauses(ctx);
  if (!options.recordPublication) checkPartsChecks(ctx, options.forwardWrite, options.pendingPartsCheck);
  if (!options.recordPublication) checkDirectionReviewAdvances(ctx, options.forwardWrite);
  if (!options.recordPublication) checkPreInterview(ctx);
  if (!options.recordPublication) checkReviews(ctx);
  if (!options.recordPublication) checkPublicationGenerations(dir, project, refusals);
  if (!options.recordPublication) checkReviewPackages(ctx);
  if (!options.recordPublication) refusals.push(...rigRegistrationFindings(dir, project, warnings, collection));
  const currentInfo: CurrentFindingInfo = {
    now: options.now,
    onPartsDisplayNotice: options.onPartsDisplayNotice,
  };
  if (!options.recordPublication) {
    refusals.push(...currentFindings(dir, project, warnings, currentInfo));
    for (const step of steps) {
      const finding = producerBarFinding(dir, project, step.record, options.now);
      // An unavailable reading is already the current output's own finding at the same path.
      if (!finding || [...refusals, ...warnings].some(seen => seen.code === finding.code && seen.path === finding.path)) continue;
      const stageBound = step.phase === 'post' ? 'direction' : step.id === 'motion' ? 'motion' : 'rigging';
      const crossed = cursor !== undefined && cursor !== PAUSED_STAGE && STAGE_VALUES.indexOf(cursor) > STAGE_VALUES.indexOf(stageBound);
      if (step.record.status === 'done' || crossed) refusals.push(finding);
      else warnings.push(finding);
    }
    if (currentInfo.partsMembership) options.onPartsMembership?.(currentInfo.partsMembership);
    const membership = warnings.findIndex(finding => finding.code === RIG_PARTS_MEMBERSHIP_CHANGED);
    if (membership >= 0) {
      const last = options.forwardWrite ? asArray(project.advances).at(-1) : undefined;
      const from = isObject(last) && isProjectStage(last.from_stage) ? STAGE_VALUES.indexOf(last.from_stage) : -1;
      const advancing = isObject(last) && last.stage === cursor && from >= 0 && STAGE_VALUES.indexOf(cursor) > from;
      const rig = isObject(project.current) && isObject(project.current.rig) ? project.current.rig : undefined;
      if (advancing || (rig && Object.hasOwn(rig, 'parts_publication_required'))) {
        refusals.push(...warnings.splice(membership, 1));
      } else {
        const finding = warnings[membership]!;
        warnings[membership] = { ...finding,
          message: `${finding.message} This rig was written by an earlier release, so check and handoff only warn; advancing the project is refused until the repair above.` };
      }
    }
    const motionOutput = plannedOutput('motion', 'motion');
    const recordedMotionNeedsCheck = rigWork && current.motion !== undefined
      && steps.some(step => step.id === 'motion' && step.phase === 'rig');
    if (motionOutput || recordedMotionNeedsCheck) {
      const stale = motionOutput !== undefined && crosses('motion')
        && warnings.some(finding => finding.code === 'OUTPUT_STALE' && finding.path === 'current.motion');
      const finding = declaredStepOutputFinding(dir, project, { id: 'motion', stale });
      if (finding) outputFindings(motionOutput?.step, motionOutput?.at).push(finding);
    }
    const constraints = steps.find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
    if (constraints) {
      const constraintsDone = explicitDone(PHYSICS_PLAN_STEP);
      const transition = asArray(constraints.record.status_history).at(-1);
      const reopened = constraints.record.status === 'in-progress' && isObject(transition) && transition.from_status === 'done';
      const boundDerivedRig = derivedKind(constraints) === 'rig' && isObject(current.rig);
      const completed = constraintsDone !== undefined || boundDerivedRig;
      const stamped = isObject(transition) && Object.hasOwn(transition, 'physics_declaration_required');
      const legacy = constraintsDone !== undefined && !stamped && !Object.hasOwn(constraints.record, 'physics_required');
      const finding = declaredStepOutputFinding(dir, project, {
        id: PHYSICS_PLAN_STEP, step: constraints,
        requireDeclaration: completed || reopened || (rigWork && current.rig !== undefined),
      });
      if (finding) {
        if (legacy) warnings.push({ ...finding, message: `${finding.path}: the constraints completion was written by an earlier release, which did not record a physics declaration. The completion stands. To record one, run rig-create plan revise constraints --physics-required --by agent if the plan requires physics and the recorded rig attests to it. If the plan does not call for physics, use rig-create plan revise constraints --no-physics-required --by agent.` });
        else (completed ? refusals : warnings).push(finding);
      }
    }
  }
  if (!options.recordPublication && options.forwardWrite && currentPath && stage === 'direction') {
    const move = asArray(project.advances).at(-1);
    if (isObject(move) && move.order === PROJECT_STAGE_ORDER && move.stage === stage) {
      const finding = currentAdvanceOutputFinding(dir, project, stage, { refusals, warnings });
      if (statusOf && move.from_stage === 'motion' && advanceAt >= Date.parse(ADVANCE_STALE_PARTS_SINCE)) {
        const incomplete = refusals.findIndex(row => row.code === PLANNED_STEP_INCOMPLETE
          && (row.path === `plan.steps[${PHYSICS_PLAN_STEP}].status` || row.path === 'plan.steps[motion].status'));
        const parts = current.parts;
        // Compact rig and motion rows become pending when their recorded Parts are stale.
        if (incomplete >= 0 && isObject(parts) && parts.adopted === undefined
          && steps.some(step => derivedKind(step) === 'parts' && statusOf(step.record) === 'pending')
          && boundAdvanceOutputFinding(dir, project, 'parts', stage, { refusals, warnings })?.code === 'JOB_PUBLICATION_INVALID') {
          refusals.splice(incomplete, 0, { code: 'OUTPUT_STALE', path: 'current.parts',
            message: `current.parts: ${outputRoot('parts')} is stale. Run rig-create next ${shellWord(dir)} and follow its Parts rebuild: rig-parts assemble, rig-parts check-parts, then rig-create record parts.` });
        }
      }
      if (finding && !refusals.includes(finding)) refusals.push(finding);
      const amendment = !finding ? latestPostMotionAmendment(project, options.now) : undefined;
      if (amendment && !recordedMotionAfterAmendment(dir, project, amendment, options.now)) {
        refusals.push({ code: 'JOB_PUBLICATION_INVALID', path: 'current.motion',
          message: 'current.motion: render and record motion after the amendment before advancing to direction' });
      }
    }
  }
  if (statusOf && options.forwardWrite && currentPath) {
    const move = asArray(project.advances).at(-1);
    const kind = stage === 'rigging' ? 'parts' : stage === 'direction' ? 'motion' : undefined;
    if (kind && isObject(move) && move.order === PROJECT_STAGE_ORDER && move.stage === stage
      && steps.some(({ record }) => derivedStepKind(project, record) === kind && statusOf(record) !== 'done')
      && !refusals.some(finding => finding.code === 'JOB_PUBLICATION_INVALID' && finding.path === `current.${kind}`)) {
      refusals.push({ code: 'JOB_PUBLICATION_INVALID', path: `current.${kind}`,
        message: `current.${kind}: the plan needs fresh valid output before advancing to ${stage}; rebuild and run rig-create record ${kind}` });
    }
  }
  if (!options.recordPublication && currentPath && stage === 'accepted') {
    const move = asArray(project.advances).findLast(entry => isObject(entry) && entry.stage === 'accepted');
    const acceptance = isObject(move) ? move : undefined;
    // Adopted outputs keep their numbered build dates, so they do not date the current path.
    const acceptedAt = Date.parse(String(acceptance?.at));
    const hadCurrentOutputs = isObject(project.current) && Object.values(project.current)
      .some(output => isObject(output) && output.adopted === undefined && Date.parse(String(output.at)) <= acceptedAt);
    if (options.forwardWrite || hadCurrentOutputs || !hasNumberedOutputs(project)) {
      checkAcceptedAdvance(ctx, asString(acceptance?.from_stage) ?? stage, acceptance, reopens, options.forwardWrite === true);
    }
  }
  if (!options.recordPublication) checkAppliedReview(ctx);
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
  const checkChat = (value: Json | undefined, path: string): void => {
    if (Array.isArray(value)) value.forEach((entry, index) => checkChat(entry, `${path}[${index}]`));
    else if (isObject(value)) {
      // These records validate their own relay fields, including any date-gated findings.
      const checked = value.from === 'picks' && /^project\.json\.signoffs\[\d+\]\.evidence$/.test(path)
        || /^project\.json\.(reopens|restarts)\[\d+\]$/.test(path)
        || /^project\.json\.amendments\[\d+\]$/.test(path)
        || /^project\.json\.feedback_withdrawals\[\d+\]$/.test(path)
        || /^project\.json\.comment_closures\[\d+\]$/.test(path)
        || /^project\.json\.interview\.step_plans\[\d+\]\.feedback\[\d+\]$/.test(path)
        || /^project\.json\.review_acts\[\d+\]$/.test(path) && isDiscardReceipt(value);
      const finding = checked ? undefined : ownerChatFinding(value, path);
      if (finding) ctx.refusals.push(finding);
      for (const [key, entry] of Object.entries(value)) checkChat(entry, `${path}.${key}`);
    }
  };
  checkChat(project, 'project.json');
  if (!options.recordPublication) {
    const correctionImages: PartImageIdentity[] = [];
    checkCorrections(ctx, options.now, correctionImages);
    let firstBarAt = Infinity;
    for (const signoff of historySignoffs) {
      if (signoff.checkpoint !== null && Number.isFinite(signoff.at) && [...steps, ...previousSteps].some(step =>
        step.id === signoff.checkpoint && (signoff.stage === stageOfStep(step.phase, step.id)
          || planApprovedAt !== null && signoff.stage === stageOfStep(step.phase, '')))) {
        firstBarAt = Math.min(firstBarAt, signoff.at);
      }
    }
    holes.push(...partEditHoles(ctx, firstBarAt, correctionImages));
  }
  if (!options.recordPublication) checkScenes(ctx);
  if (!options.recordPublication) checkDirections(ctx, options.now);
  if (!options.recordPublication) {
    checkCurrentDirectionCamera(dir, project, refusals, warnings);
    checkCurrentDirectionMotionSeams(dir, project, refusals, warnings);
  }
  if (!options.recordPublication) warnings.push(...intakeWarnings(dir, project, refusals));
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
