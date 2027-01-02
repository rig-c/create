import { missingPickSignoffSteps, pickSignoffEvidence } from './pick-signoff.ts';
import { hasPendingOther, isUndecidedDelegation } from './choices.ts';
import { currentAdvanceOutputFinding, isPublishAdvanceStage } from './job-advance.ts';
import { postNotPassed } from './check-interview.ts';
import { shellWord } from './job-acts.ts';
import { pausedFrom } from './pause.ts';
import { canonicalProjectStage, isOpenInterviewStage, PAUSED_STAGE } from './stages.ts';
import type { JsonObject } from './templates.ts';
import type { NextReport } from './next-report.ts';
import { NEEDS_DIRECTION_PUBLICATION, candidateAdvance, nextStageInOrder, previewAdvance, stagePlanMove } from './next-layers-parts.ts';
import { interviewQuestionMoves } from './next-derive-questions.ts';
import { stepPlanQuestions, interviewPlanMoves } from './next-derive-plans.ts';
import type { DerivationContext, StageWork } from './next-derive-context.ts';
import { numberedStageSignoffMove, type LapseState } from './next-derive-lapses.ts';
import { partsMoves, rigMoves, postMoves } from './next-derive-production.ts';

export function stageMoves(context: DerivationContext, work: StageWork, lapses: LapseState,
  collection: JsonObject | null, rigN: number | null): NextReport | undefined {
  const { dir, project, report, now, steps, currentPath, allItems, compositionReady, stage, effectiveStage,
    stageItems, needsQuestion } = context;
  const { moves, addAwait, allowPostOptions } = work;
  const { stageHasPendingOptions, hasLiveStageSignoff, recordedLapseTargets } = lapses;
  const pushCurrentStageProgression = (): boolean => {
    const reviewReady = !isPublishAdvanceStage(effectiveStage)
      || currentAdvanceOutputFinding(dir, project, effectiveStage, report) === undefined;
    if (!reviewReady) return false;
    const noPost = postNotPassed({ items: allItems });
    const nextStage = stage === 'motion' ? (noPost ? 'accepted' : 'direction')
      : stage === 'direction' ? 'accepted'
        : effectiveStage === 'rigging-interview' || effectiveStage === 'rigging' ? 'motion'
          : effectiveStage === 'post-interview' ? (noPost ? 'accepted' : 'direction')
            : nextStageInOrder(project, effectiveStage, noPost);
    const candidate = nextStage !== null ? previewAdvance(dir, project, nextStage, now) : null;
    if (candidate === NEEDS_DIRECTION_PUBLICATION) return true;
    if (candidate !== null && nextStage !== null) {
      const planStep = stage === 'motion' || stage === 'direction' || stage === 'rigging'
        ? stage : undefined;
      const planMove = stagePlanMove(dir, project, effectiveStage, steps, planStep);
      if (planMove) moves.push(planMove);
      addAwait('project.stage');
      moves.push({
        role: 'agent',
        field: 'stage',
        awaits: 'project.stage',
        command: candidate,
        act: `advance stage from ${canonicalProjectStage(stage)} to ${canonicalProjectStage(nextStage)}`,
      });
    }
    return false;
  };

  if (stage === PAUSED_STAGE) {
    const resumeTarget = canonicalProjectStage(pausedFrom(project))!;
    addAwait('project.stage');
    moves.push({
      role: 'human',
      field: 'pauses',
      awaits: 'project.stage',
      command: `rig-create resume ${shellWord(resumeTarget)} --by '<who>' --verbatim-file '<file>' ${shellWord(dir)}`,
      act: `resume paused project to ${resumeTarget}. For --verbatim-file <file>, save the exact words from the person asking to resume in a UTF-8 file and pass its path (relative to where you run the command, or absolute).`,
    });
  } else if (isOpenInterviewStage(effectiveStage)) {
    const stepPlans = stepPlanQuestions(dir, project, stageItems, currentPath, compositionReady);
    const questionMoves = [...stepPlans.moves, ...interviewQuestionMoves(dir, stepPlans.questionItems, effectiveStage)];
    for (const move of questionMoves) {
      addAwait(move.awaits);
      moves.push(move);
    }

    const { planIds, missingPlanIds, moves: planMoves } = interviewPlanMoves(dir, project, stageItems, effectiveStage, steps, currentPath);
    const needsPlanSteps = missingPlanIds.length > 0;
    if (needsPlanSteps) {
      addAwait('plan.steps');
      moves.push(...planMoves);
    }

    const missingStepNames = missingPlanIds.length === planIds.length ? '' : `${missingPlanIds.join(', ')} `;
    const missingStepKind = effectiveStage === 'post-interview' ? 'post' : 'rig';
    const missingPlanReason = `plan.steps has no ${missingStepNames}${missingStepKind} step${missingPlanIds.length === 1 ? '' : 's'}`;
    const pendingOtherFields = stageItems.filter(item => needsQuestion(item) && hasPendingOther(item)).map(item => item.path);
    const undecidedFields = stageItems.filter(item => needsQuestion(item) && isUndecidedDelegation(item)).map(item => `${item.path}.agent_decision`);

    if (currentPath) {
      if (questionMoves.length === 0 && !needsPlanSteps && !stageHasPendingOptions
        && pendingOtherFields.length === 0 && undecidedFields.length === 0 && stage !== 'parts'
        && (postNotPassed({ items: allItems }) || (stage !== 'direction' && (!allowPostOptions || compositionReady)))) {
        pushCurrentStageProgression();
      }
    } else {
      const signoffAwait = `signoffs[stage=${effectiveStage}]`;
      if (!stageHasPendingOptions && !hasLiveStageSignoff(effectiveStage) && !recordedLapseTargets.has(signoffAwait)) {
        addAwait(signoffAwait);
        const unansweredSignoff = needsPlanSteps
          ? 'plan.steps'
          : pendingOtherFields.length > 0
            ? pendingOtherFields.join(', ')
            : undecidedFields.length > 0
              ? undecidedFields.join(', ')
              : undefined;
        const fromPicks = pickSignoffEvidence(dir, project, effectiveStage, now);
        if (fromPicks && !unansweredSignoff) moves.push({
          role: 'agent', field: 'signoffs', awaits: signoffAwait,
          command: `rig-create signoff ${effectiveStage} ${shellWord(dir)} --from-picks`,
          act: `record ${effectiveStage} approval from the ingested owner picks`,
        });
        else moves.push(numberedStageSignoffMove(dir, effectiveStage, effectiveStage, {
          role: 'human',
          field: 'signoffs',
          awaits: signoffAwait,
          command: null,
          act: needsPlanSteps
            ? effectiveStage === 'rigging-interview'
              ? `numbered stage rigging-interview signs only on Create 1.27.x (unanswered by record: ${missingPlanReason} approved at rigging-interview); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`
              : `numbered stage ${effectiveStage} signs only on Create 1.27.x (unanswered by record: ${effectiveStage === 'post-interview' ? missingPlanReason : steps.length === 0 ? 'plan.steps is empty' : 'plan.steps has uncovered parts guides'} in project.json); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`
            : pendingOtherFields.length > 0
              ? `numbered stage ${effectiveStage} signs only on Create 1.27.x (unanswered by record: ${pendingOtherFields.join(', ')} has pending Other; resolve INTERVIEW_CHOICE_REQUIRED before approval); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`
              : undecidedFields.length > 0
                ? `numbered stage ${effectiveStage} signs only on Create 1.27.x (unanswered by record: ${undecidedFields.join(', ')} requires agent decision before approval); use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`
                : `numbered stage ${effectiveStage} signs only on Create 1.27.x; use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)`,
          ...(unansweredSignoff !== undefined ? { unanswered_by_record: unansweredSignoff } : {}),
        }));
      } else if (hasLiveStageSignoff(effectiveStage)) {
        const nextStage = nextStageInOrder(project, stage);
        if (nextStage !== null) {
          const cmd = candidateAdvance(dir, project, nextStage, now);
          if (cmd !== null) {
            addAwait('project.stage');
            moves.push({
              role: 'agent',
              field: 'stage',
              awaits: 'project.stage',
              command: cmd,
              act: `advance stage from ${stage} to ${canonicalProjectStage(nextStage) ?? nextStage}`,
            });
          }
        }
      }
    }
  } else if (effectiveStage === 'plan-approved') {
    if (currentPath) {
      pushCurrentStageProgression();
    } else {
      const signoffAwait = 'signoffs[stage=plan-approved]';
      if (!hasLiveStageSignoff('plan-approved') && !recordedLapseTargets.has(signoffAwait)) {
        addAwait(signoffAwait);
        const fromPicks = pickSignoffEvidence(dir, project, effectiveStage, now);
        const missing = fromPicks ? missingPickSignoffSteps(project, effectiveStage) : [];
        if (missing.length) {
          addAwait('plan.steps');
          moves.push({ role: 'agent', field: 'plan.steps', awaits: 'plan.steps', command: null,
            act: `add the missing plan steps with plan add: ${missing.join(', ')}`, unanswered_by_record: 'plan.steps' });
        } else if (fromPicks) moves.push({
          role: 'agent', field: 'signoffs', awaits: signoffAwait,
          command: `rig-create signoff ${effectiveStage} ${shellWord(dir)} --from-picks`,
          act: `record ${effectiveStage} approval from the ingested owner picks`,
        });
        else moves.push(numberedStageSignoffMove(dir, 'plan-approved', effectiveStage, {
          role: 'human',
          field: 'signoffs',
          awaits: signoffAwait,
          command: null,
          act: 'numbered stage plan-approved signs only on Create 1.27.x; use Create 1.27.x to keep writing, or adopt (docs/PROJECT.md#adopting-existing-numbered-outputs)',
        }));
      } else if (hasLiveStageSignoff('plan-approved')) {
        const nextStage = nextStageInOrder(project, stage);
        if (nextStage !== null) {
          const cmd = candidateAdvance(dir, project, nextStage, now);
          if (cmd !== null) {
            addAwait('project.stage');
            moves.push({
              role: 'agent',
              field: 'stage',
              awaits: 'project.stage',
              command: cmd,
              act: `advance stage from ${stage} to ${canonicalProjectStage(nextStage) ?? nextStage}`,
            });
          }
        }
      }
    }
  } else if (effectiveStage === 'parts' || effectiveStage === 'parts-review') {
    return partsMoves(context, work, lapses);
  } else if (effectiveStage === 'rigging' || effectiveStage === 'rig-review') {
    rigMoves(context, work, lapses, collection, rigN, pushCurrentStageProgression);
  } else if (effectiveStage === 'post' || effectiveStage === 'direction-review') {
    postMoves(context, work, lapses, pushCurrentStageProgression);
  }
}
