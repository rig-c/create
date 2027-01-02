import { hasPendingOther, isUndecidedDelegation } from './choices.ts';
import { outputRoot, PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, PLANNED_RIG_PHYSICS_UNDECLARED } from './current.ts';
import { isPublishAdvanceStage } from './job-advance.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { answered } from './check-interview.ts';
import { PLANNED_MOTION_RENDER_MISSING, PLANNED_SEETHROUGH_LAYERS_MISSING } from './check-planned-outputs.ts';
import { shellWord } from './job-acts.ts';
import { acknowledgedDirectionCitation } from './job-outbox.ts';
import { ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED } from './stage-progress.ts';
import { isOpenInterviewStage, PAUSED_STAGE, stageIndex, stepCoveredByApproval, unansweredCodeReadValues } from './stages.ts';
import type { JsonObject } from './templates.ts';
import { isOpenOutputCommentFinding } from './comment-closures.ts';
import type { NextMove, NextReport } from './next-report.ts';
import { candidateAdvance, currentOpenMove, currentPostOutputMove, directionPublicationRepairMove } from './next-layers-parts.ts';
import { interviewQuestionMoves, runnableNextMoves, postCompositionSceneRepairMoves } from './next-derive-questions.ts';
import { codeReadValueMove, stepPlanQuestions, interviewPlanMoves } from './next-derive-plans.ts';
import { plateRegistrations } from './next-derive-plates.ts';
import { plannedOutputMoves } from './next-derive-outputs.ts';
import type { DerivationContext, StageWork } from './next-derive-context.ts';
import { currentReviewKind, ownerChatSignoffCommand } from './next-derive-lapses.ts';

function isOpenInterviewTodo(finding: Finding, effectiveStage: string, openPaths?: ReadonlySet<string>): boolean {
  if (!isOpenInterviewStage(effectiveStage)) return false;
  if (finding.code === 'INTERVIEW_VALUE_UNANSWERED') return openPaths?.has(finding.path) === true;
  return finding.code === 'INTERVIEW_INCOMPLETE' || finding.code === 'INTERVIEW_CHOICE_REQUIRED';
}

/** Whether the active acceptance carries the direction publication citation its writer stamps. */
function stampedAcceptance(project: JsonObject): boolean {
  const accepted = asArray(project.advances).filter(isObject).findLast(entry => entry.stage === 'accepted');
  return isObject(accepted?.direction_publication);
}

export function initialMoves(context: DerivationContext, staleSteps: { finding: Finding; step: JsonObject }[],
  flattenedPainting: string | undefined, layerInputPaths: readonly string[]): StageWork | (NextReport & { blocksOutputMoves: true }) {
  const { dir, project, report, now, steps, currentPath, allItems, compositionReady, NEXT_SCHEMA,
    stage, effectiveStage, numberedReadOnly, warnings, partsItems, needsPartsInterview, stageItems,
    warningFields, holes, blockingHoles, refusals } = context;
  const depthFinding = effectiveStage === 'rigging-interview'
    ? [...report.refusals, ...report.warnings].find(finding => finding.code === 'RIG_DEPTH_PLAN_MISSING') : undefined;
  const depthMoves: NextMove[] = depthFinding ? [{ role: 'agent', field: 'plan.steps[turn]', awaits: 'plan.steps[turn]', command: null,
    act: `${depthFinding.code}: ${depthFinding.message}. Record the chosen depth route and reason in its text, with a bar that reads the producer depth reports.` }] : [];
  const phaseApproval = effectiveStage === 'rigging-interview' || effectiveStage === 'post-interview';
  const hasStaleApprovalStep = (stage: string, checkpoint: string | null = null): boolean => staleSteps.some(({ step }) =>
    checkpoint === null ? stepCoveredByApproval(project, step, stage) : step.id === checkpoint);
  const scopedStale = new Set(staleSteps.filter(({ step }) => !phaseApproval || stepCoveredByApproval(project, step, effectiveStage))
    .map(({ finding }) => finding));
  const openInterviewPaths = isOpenInterviewStage(effectiveStage) ? new Set(stageItems.map(item => item.path)) : undefined;
  const allUnansweredValueMoves = stage === PAUSED_STAGE ? []
    : unansweredCodeReadValues(project, allItems, effectiveStage).map(item => codeReadValueMove(dir, item));
  const carryOverValueMoves = allUnansweredValueMoves.filter(move => !openInterviewPaths?.has(move.field));
  const openPartsFields = needsPartsInterview ? new Set(partsItems.map(item => item.path)) : undefined;
  const outputRefusals = new Set<string>([PLANNED_MOTION_RENDER_MISSING, PLANNED_SEETHROUGH_LAYERS_MISSING,
    PLANNED_RIG_PHYSICS_MISSING, PLANNED_RIG_PHYSICS_UNAVAILABLE, PLANNED_RIG_PHYSICS_UNDECLARED]);
  const repairMotion = [...report.refusals, ...warnings].some(finding => finding.code === PLANNED_MOTION_RENDER_MISSING);
  const blockingRefusals = report.refusals.filter(r => r.code === 'PLAN_STEP_PREDATES_ANSWER' ? scopedStale.has(r)
    : !outputRefusals.has(r.code) && !isOpenInterviewTodo(r, effectiveStage, openInterviewPaths)
      && !isOpenOutputCommentFinding(r)
      && !(repairMotion && r.code === 'CURRENT_MALFORMED' && (r.path === 'current.motion' || r.path.startsWith('current.motion.')))
      && !((r.code === 'FRAMING_SILENT' || r.code === 'WAYPOINT_SILENT') && openPartsFields?.has(r.path)));
  const { physicsMoves, layersMoves } = plannedOutputMoves(context, flattenedPainting);
  const { beforeDirection, allowPostOptions, registrations } = plateRegistrations(context, layerInputPaths);
  if (blockingHoles.length > 0 || blockingRefusals.length > 0) {
    const signoffs = asArray(project.signoffs);
    const readyToResign = new Map<string, boolean>();
    for (const finding of report.refusals) {
      if (currentPath || finding.code !== 'SIGNOFF_ANSWERS_STALE') continue;
      const match = /^signoffs\[(\d+)\]\.answer_hashes\[(.+)\]$/.exec(finding.path);
      if (!match) continue;
      const signoff = signoffs[Number(match[1])];
      if (!isObject(signoff) || typeof signoff.stage !== 'string') continue;
      const item = allItems.find(item => item.id === match[2]);
      // A missing or unfinished answer needs repair before the owner can re-sign.
      const ready = item !== undefined && answered(item.state) && !hasPendingOther(item) && !isUndecidedDelegation(item);
      readyToResign.set(signoff.stage, readyToResign.get(signoff.stage) !== false && ready);
    }
    const interviewCanContinue = holes.length === 0
      && blockingRefusals.every(r => r.code === 'PLAN_STEP_PREDATES_ANSWER' || r.code === 'INTERVIEW_VALUE_UNANSWERED')
      && stage !== PAUSED_STAGE && isOpenInterviewStage(effectiveStage);
    const moves = [...layersMoves, ...physicsMoves, ...(interviewCanContinue ? carryOverValueMoves : allUnansweredValueMoves), ...depthMoves, ...registrations];
    if (stage === 'accepted' && currentPath && blockingHoles.length === 0
      && blockingRefusals.every(finding => finding.code === ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED)) {
      const command = candidateAdvance(dir, project, 'accepted', now);
      if (command) moves.push({ role: 'agent', field: 'stage', awaits: 'project.stage', command,
        act: 'Record the accepted boundary again with the verified direction publication.' });
      else if (!acknowledgedDirectionCitation(dir, project)) {
        const publish = currentOpenMove(dir, project, report, 'direction', true) ?? directionPublicationRepairMove(dir, project, now);
        if (publish) {
          moves.push(publish, { role: 'agent', field: 'stage', awaits: 'project.stage',
            command: `rig-create advance accepted ${shellWord(dir)}`,
            act: 'After the recorded direction is published, record the accepted boundary again. No owner words are needed.' });
        }
      }
    }
    if (currentPath && stage !== PAUSED_STAGE && (stage === 'motion' || stageIndex(effectiveStage) >= stageIndex('post'))
      && blockingHoles.length === 0 && blockingRefusals.length > 0) {
      const repairKinds = blockingRefusals.map(finding => (['motion', 'direction'] as const).find(kind => {
        if (kind === 'motion' && finding.code.startsWith('MOTION_PLAN_')) return true;
        if (stageIndex(effectiveStage) < stageIndex('post')) return false;
        if (kind === 'direction' && finding.code === 'DIRECTION_MOTION_SEAMS_MISSING' && finding.path === 'current.direction.motion_seams') return true;
        const code = `${kind.toUpperCase()}_LOOP_SEAM_`;
        return (finding.code === `${code}MISSING` || finding.code === `${code}UNJUDGED`) && finding.path.startsWith(`${outputRoot(kind)}/`);
      }));
      const kind = repairKinds.includes('motion') ? 'motion' : 'direction';
      if (!repairKinds.includes(undefined) && !report.warnings.some(finding => finding.code === 'OUTPUT_STALE'
        && (finding.path === 'current.rig' || (kind === 'direction' && finding.path === 'current.motion')))) {
        const repair = currentPostOutputMove(dir, project, kind, now);
        // A stamped acceptance covers only the direction it cites; a repaired direction is accepted again.
        const reaccept = stage === 'accepted' && kind === 'direction' && stampedAcceptance(project)
          ? ' The project then needs the new direction published with rig-create job open --current direction and rig-create advance accepted again.' : '';
        if (repair) moves.push(repair.command?.startsWith(`rig-create record ${kind} `) ? {
          ...repair,
          command: null,
          act: `Copy the existing ${outputRoot(kind)} tree to an unused backup path before replacing it. Then run ${repair.command}.${reaccept}`,
        } : { ...repair, act: `${repair.act}${reaccept}` });
      }
    }
    for (const [stage, ready] of readyToResign) {
      if (!ready) continue;
      if (hasStaleApprovalStep(stage)) continue;
      if (!numberedReadOnly && isPublishAdvanceStage(stage)) {
        const path = `current.${currentReviewKind(stage)}`;
        if (report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === path)) continue;
      }
      const command = ownerChatSignoffCommand(dir, project, { kind: 'signoff', stage }, `signoff ${shellWord(stage)}`);
      if (command) moves.push({
        role: 'human', field: 'signoffs', awaits: `signoffs[stage=${stage}]`, command,
        act: `re-sign ${stage} after confirming the intended answers and relay the owner's exact words`,
      });
    }
    // Keep the interview and plan drafting available while a stale step blocks approval.
    const postComp = allItems.find(item => item.id === 'post_composition');
    const sceneChoiceMoves = !beforeDirection && (!currentPath || compositionReady) && report.refusals.some(r => r.code === 'SCENE_CHOICE_MISSING')
      ? postCompositionSceneRepairMoves(dir, project, postComp, effectiveStage, now)
      : [];
    const stepPlans = stepPlanQuestions(dir, project, stageItems, currentPath, compositionReady);
    const questions = [...sceneChoiceMoves, ...(interviewCanContinue ? [...stepPlans.moves, ...interviewQuestionMoves(dir, stepPlans.questionItems, effectiveStage)] : [])];
    const plan = interviewCanContinue ? interviewPlanMoves(dir, project, stageItems, effectiveStage, steps, currentPath) : undefined;
    const awaits = [...moves, ...questions].map(move => move.awaits);
    if (plan?.missingPlanIds.length) awaits.push('plan.steps');
    return {
      schema: NEXT_SCHEMA,
      project_id: String(project.name ?? ''),
      stage,
      effective_stage: effectiveStage,
      blocksOutputMoves: true,
      accepted: false,
      refusals,
      ...warningFields,
      awaits,
      moves: [...moves, ...runnableNextMoves(dir, project, effectiveStage, questions), ...(plan?.moves ?? [])],
    };
  }

  const awaitsList: string[] = [];
  const addAwait = (target: string): void => {
    if (!awaitsList.includes(target)) awaitsList.push(target);
  };
  const moves: NextMove[] = [...layersMoves, ...physicsMoves, ...carryOverValueMoves, ...depthMoves, ...registrations];
  moves.forEach(move => addAwait(move.awaits));
  return { moves, awaitsList, addAwait, allowPostOptions, hasStaleApprovalStep };
}
