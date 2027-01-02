/** Prepared-input, layer-obligation, and current-output checks preserving report order. */
import { checkAdvanceOutputs } from './check-advance-outputs.ts';
import type { Ctx, Finding, Step } from './check-context.ts';
import {
  checkLayerObligation, checkMotionAndPhysics, checkPartsMembership, checkProducerBars, plannedOutputSteps,
} from './check-planned-outputs.ts';
import { PLANNED_STEP_INCOMPLETE, stepOutputChecks } from './check-step-outputs.ts';
import {
  PHYSICS_PLAN_STEP, RIG_PARTS_MEMBERSHIP_CHANGED, currentFindings, hasNumberedOutputs, isCurrentProject,
  outputRoot, type CurrentFindingInfo, type RigPartsMembership,
} from './current.ts';
import { derivedStepKind, type StepStatusReader } from './derived-plan.ts';
import { checkInputs } from './inputs.ts';
import { boundAdvanceOutputFinding, currentAdvanceOutputFinding } from './job-advance.ts';
import { checkPublicationGenerations } from './job-publication.ts';
import { checkPartsChecks, type PendingPartsCheck } from './parts-check.ts';
import { producerBarFinding } from './plan-bar-amendments.ts';
import { latestPostMotionAmendment, recordedMotionAfterAmendment } from './post-timing.ts';
import { checkPreInterview } from './pre-interview.ts';
import { checkPreparedInputs } from './prepared-inputs.ts';
import { checkReviewPackages } from './review-package.ts';
import { checkAppliedReview } from './applied-review.ts';
import { checkReviews } from './review.ts';
import { rigRegistrationFindings } from './rig-version.ts';
import { checkAcceptedAdvance, checkDirectionReviewAdvances } from './stage-progress.ts';
import { PAUSED_STAGE, PROJECT_STAGE_ORDER, STAGE_VALUES, matchesStageValues, type ProjectStage } from './stages.ts';
import type { JsonObject } from './templates.ts';
import type { Reopen } from './reopen.ts';
import type { DeclaredStepOutput } from './check-declared-output.ts';

export interface PreparedOutputResult {
  outputs: ReturnType<typeof stepOutputChecks>;
  derivedKind: (step: Step) => ReturnType<typeof derivedStepKind> | undefined;
  rigWork: boolean;
  transparent: ReturnType<typeof checkInputs>;
  flattenedPainting: string | undefined;
  boundLayers: ReturnType<typeof checkPreparedInputs>['boundLayers'];
  inputFindings: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'>;
}

export function runPreparedOutputChecks(
  ctx: Ctx,
  cursor: ProjectStage,
  effectiveCursor: string,
  replaced: JsonObject[],
  currentPath: boolean,
  statusOf: StepStatusReader | undefined,
  options: {
    now: number;
    forwardWrite?: boolean;
    recordPublication?: boolean;
    resumeStage?: string;
    onLayerInputPaths?: (paths: readonly string[]) => void;
  },
  declaredFinding: (dir: string, project: JsonObject, output: DeclaredStepOutput) => Finding | undefined,
): PreparedOutputResult {
  const { dir, project, refusals, warnings, steps } = ctx;
  const needsStepOutputs = currentPath && (isCurrentProject(project) || matchesStageValues(project.stage_values, STAGE_VALUES));
  const numberedOutputs = hasNumberedOutputs(project);
  const derivedKind = (step: Step) => statusOf ? derivedStepKind(project, step.record) : undefined;
  const stepStatus = (step: Step) => statusOf?.(step.record) ?? step.record.status;
  const { outputSteps, derivedLayers } = plannedOutputSteps(steps, replaced, needsStepOutputs, numberedOutputs, derivedKind, PHYSICS_PLAN_STEP);
  const outputs = stepOutputChecks(ctx, cursor, outputSteps, derivedKind, options);
  const rigWork = needsStepOutputs && !numberedOutputs && effectiveCursor === 'motion';
  const layersOutput = outputs.plannedOutput('seethrough', 'parts');
  // Verify the Layers and their source before describing an incomplete Parts step.
  // Emit the input and prepared-input findings in their existing report positions.
  const inputFindings: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'> = { dir, project, refusals: [], warnings: [] };
  const preparedFindings: typeof inputFindings = { dir, project, refusals: [], warnings: [] };
  const transparent = checkInputs(inputFindings, !options.recordPublication);
  const { flattenedPainting, boundLayers, layerInputPaths } = options.recordPublication ? {}
    : checkPreparedInputs(preparedFindings, layersOutput !== undefined || derivedLayers !== undefined || (needsStepOutputs && effectiveCursor === 'parts'),
      transparent, options.onLayerInputPaths !== undefined);
  outputs.checkIncomplete(stepStatus, boundLayers);
  refusals.push(...preparedFindings.refusals);
  warnings.push(...preparedFindings.warnings);
  if (layerInputPaths) options.onLayerInputPaths?.(layerInputPaths);
  if (!options.recordPublication) checkLayerObligation(ctx, cursor, boundLayers, layersOutput, derivedLayers, derivedKind,
    () => declaredFinding(dir, project, { id: 'seethrough', boundLayers }));
  return { outputs, derivedKind, rigWork, transparent, flattenedPainting, boundLayers, inputFindings };
}

export function runCurrentOutputChecks(
  ctx: Ctx,
  cursor: ProjectStage,
  currentPath: boolean,
  statusOf: StepStatusReader | undefined,
  reopens: Reopen[],
  prepared: PreparedOutputResult,
  currentInfo: CurrentFindingInfo,
  options: {
    now: number;
    forwardWrite?: boolean;
    pendingPartsCheck?: PendingPartsCheck;
    onPartsMembership?: (membership: RigPartsMembership) => void;
  },
  declaredFinding: (dir: string, project: JsonObject, output: DeclaredStepOutput) => Finding | undefined,
): void {
  const { dir, project, refusals, warnings, steps, collection } = ctx;
  const { outputs, derivedKind, rigWork } = prepared;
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
    stale => declaredFinding(dir, project, { id: 'motion', stale }),
    (step, requireDeclaration) => declaredFinding(dir, project, { id: PHYSICS_PLAN_STEP, step, requireDeclaration }));
  if (currentPath) checkAdvanceOutputs(ctx, {
    current: outputs.current, advanceAt: outputs.advanceAt, forwardWrite: options.forwardWrite, order: PROJECT_STAGE_ORDER,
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
