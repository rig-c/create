import { ASSEMBLE_VALUE_OPTIONS } from './assemble-answers.ts';
import { RIG_TYPES } from './cg-gates.ts';
import { MESHES_KEY_HINT } from './meshes-bust.ts';
import { derivedPlanFields, derivedStepKind } from './derived-plan.ts';
import { requiredInterviewSteps } from './pick-signoff.ts';
import { hasPendingOther, isUndecidedDelegation, pendingInterviewOptions } from './choices.ts';
import { PHYSICS_PLAN_STEP } from './current.ts';
import { stepPlanProposalHash, validMotionPlanFacts } from './motion-plan.ts';
import { answered, asArray, checkProject, isObject, postNotPassed, type CheckReport, type Item } from './check.ts';
import { shellWord } from './job-acts.ts';
import { carriedRefusals, newFindings } from './refusal-baseline.ts';
import { stepStatusEntry, statusTransitionFinding } from './stage-progress.ts';
import {
  coveredByStepPlan,
  canonicalProjectStage,
  currentStepPlan,
  PLAN_STEPS,
  planStepOfGuide,
  STAGE_VALUES,
  stepPlanValue,
  isUnansweredCodeReadValue,
  type PlanStep,
} from './stages.ts';
import type { JsonObject } from './templates.ts';
import { CURRENT_POST_QUESTION, SECTIONLESS_POST_ITEMS } from './waypoints.ts';
import { ACCEPTED_TURN_VALUES } from './rig-version.ts';
import { missingPostPlanRows, POST_PLAN_ROWS } from './direction.ts';
import type { NextMove } from './next-report.ts';

const DECISION_VALUE_SHAPES = new Map([
  ['rig_type', `a JSON string, one of ${RIG_TYPES.map(value => JSON.stringify(value)).join(', ')}`],
  ['assemble', `an object with "project" set to ${ASSEMBLE_VALUE_OPTIONS.project.map(value => JSON.stringify(value)).join(' or ')}. `
    + 'Core uses the part mask as its boundary. Visible follows the painting rim and can include backdrop pixels. '
    + `For visible projection, include "ground" set to ${ASSEMBLE_VALUE_OPTIONS.ground.map(value => JSON.stringify(value)).join(' or ')}`],
  ['turn', `one of ${ACCEPTED_TURN_VALUES.map(value => JSON.stringify(value)).join(', ')}`],
  ['meshes', MESHES_KEY_HINT],
]);

export function codeReadValueMove(dir: string, item: Item): NextMove {
  const shape = DECISION_VALUE_SHAPES.get(item.id);
  return {
    role: 'agent', field: item.path, awaits: item.path,
    command: `rig-create interview-decision ${shellWord(item.id)} ${shellWord(dir)} --by agent --reasoning-file '<why.md>' --value-file '<value.json>' --plan-quote-file '<plan sentence>'`,
    act: `record the ${item.id} value the ${planStepOfGuide(item.id, item.kind === 'post')} plan states in plain words. Put that exact sentence in the quote file. Write your rationale for the plan-stated value in a UTF-8 text file and pass its path as --reasoning-file <why.md>.`,
    ...(shape === undefined ? {} : { value_shape: shape }),
    unanswered_by_record: item.path,
  };
}

/**
 * New work gets one plan per step (INTERVIEW.md § Step plans).
 * Composition keeps its owner route when a direction plan exists.
 * A numbered interview retains its earlier proposal and question sequence.
 */
export function stepPlanQuestions(dir: string, project: JsonObject, stageItems: Item[], currentPath: boolean, compositionReady: boolean): { questionItems: Item[]; moves: NextMove[] } {
  const started = !currentPath && stageItems.some(item => pendingInterviewOptions(item) !== undefined
    || ((item.state.state === 'user' || item.state.state === 'delegated') && !stepPlanValue(project, item, item.state.answer)));
  const uncovered = stageItems.filter(item => !coveredByStepPlan(project, item));
  const ownerChoice = (item: Item) => item.kind === 'post'
    && (currentPath ? item.id === CURRENT_POST_QUESTION : SECTIONLESS_POST_ITEMS.includes(item.id));
  const questionItems = currentPath
    ? stageItems.filter(item => ownerChoice(item) ? compositionReady : !coveredByStepPlan(project, item))
    : [...uncovered.filter(item => started || item.state.state !== 'silent'),
      ...stageItems.filter(item => ownerChoice(item) && coveredByStepPlan(project, item))];
  if (started) return { questionItems, moves: [] };
  // Code reads these values, so a covered question still gets one, stated in the plan's prose.
  const values = stageItems.filter(item => isUnansweredCodeReadValue(project, item))
    .map(item => codeReadValueMove(dir, item));
  const steps = new Set(uncovered.filter(item => item.state.state === 'silent').map(item => planStepOfGuide(item.id, item.kind === 'post')));
  if (currentPath && project.stage === 'direction' && stageItems.some(item => item.kind === 'post')
    && !postNotPassed({ items: stageItems }) && !currentStepPlan(project, 'direction')) {
    steps.add('direction');
  }
  const moves = PLAN_STEPS.filter(step => steps.has(step)).map((step): NextMove => ({
    role: 'agent', field: 'interview.step_plans', awaits: `interview.step_plans[step=${step}]`,
    command: `rig-create plan propose ${step} ${shellWord(dir)} --file '<plans/${step}.md>' --by agent`,
    act: `write one ${step} plan for the whole figure: what you will do and why, in the owner's language. Propose it at once and talk the direction through in chat or Review comments; record what the person says with plan feedback. Feedback is discussion, not a gate`
      + (currentPath && step === 'motion'
        ? '. For a rig with a tagged torso, plan a visible chest breath in the idle (a translate track on the bone that moves the torso), since the rig check requires it and offers no waiver.'
        : ''),
    unanswered_by_record: `interview.step_plans[step=${step}]`,
  }));
  return { questionItems, moves: [...moves, ...values] };
}

export function stepPlanChatMove(dir: string, project: JsonObject, step: PlanStep,
  { refusals, warnings }: Pick<CheckReport, 'refusals' | 'warnings'>): NextMove | undefined {
  const plan = currentStepPlan(project, step);
  if (typeof plan?.path !== 'string' || typeof plan.sha256 !== 'string') return;
  const plans = isObject(project.interview) ? asArray(project.interview.step_plans) : [];
  const index = plans.indexOf(plan);
  const planPath = `interview.step_plans[${index}]`;
  if ([...refusals, ...warnings].some(finding => finding.path === planPath)) return;
  const field = `${planPath}.feedback`;
  // The motion feedback chronology warning explicitly retains earlier-release feedback.
  const feedbackFindings = [...refusals, ...warnings.filter(finding =>
    step !== 'motion' || finding.code !== 'STEP_PLAN_FEEDBACK_PREDATES_PLAN')];
  // A rigging revision can answer feedback while the reply remains on the proposal the owner saw.
  const hasFeedback = plans.some((proposal, proposalIndex) => {
    if (!isObject(proposal) || proposal.step !== step || proposalIndex > index
      || (step !== 'rigging' && proposalIndex !== index)) return false;
    const proposalPath = `interview.step_plans[${proposalIndex}]`;
    if (feedbackFindings.some(finding => finding.path === proposalPath)) return false;
    return asArray(proposal.feedback).some((entry, feedbackIndex) => {
      const path = `${proposalPath}.feedback[${feedbackIndex}]`;
      return isObject(entry) && !feedbackFindings.some(finding => finding.path === path || finding.path.startsWith(`${path}.`));
    });
  });
  if (hasFeedback) return;
  const target = step === 'motion' && validMotionPlanFacts(plan.motion_facts)
    ? `--proposal ${index}:${stepPlanProposalHash(plan)}` : `--sha256 ${shellWord(plan.sha256)}`;
  return {
    role: 'agent', field, awaits: field,
    command: `rig-create plan feedback ${step} ${shellWord(dir)} ${target} --words-file '<words file>' --by '<owner>' --said-at '<ISO date>' --relayed-by '<operator>'`,
    act: `Read the proposed plan at ${JSON.stringify(plan.path)}. If it says to ask the owner about a question it covers, ask it in chat and record the owner's exact reply with this command. Skip questions already answered. Stage work can continue before a reply.`,
  };
}

export function physicsChoiceMoves(move: NextMove, flags = [true, false]): NextMove[] {
  return flags.map(required => ({
    ...move,
    command: `${move.command} ${required ? '--physics-required' : '--no-physics-required'}`,
    act: `${required ? 'If the constraints plan calls for physics' : 'If the constraints plan calls for no physics'}, choose this command. ${move.act}`,
  }));
}

export function interviewPlanMoves(dir: string, project: JsonObject, stageItems: Item[], stage: string, steps: JsonObject[],
  currentPath: boolean, postRecovery = false) {
  const phase = postRecovery || stage === 'post-interview' ? 'post' : 'rig';
  const exactPostRows = phase === 'post' && (currentPath || postRecovery);
  const postRows = currentPath ? missingPostPlanRows([], true) : POST_PLAN_ROWS;
  const planIds = phase === 'post' ? postRows.map(row => row.id) : requiredInterviewSteps(stage);
  const guideForStep = (id: string) => postRows.find(row => row.id === id)?.guide ?? id;
  const missingPlanIds = exactPostRows ? missingPostPlanRows(steps, currentPath).map(row => row.id)
    : planIds.filter(id => !steps.some(step => step.phase === phase && (step.id === id
      || phase === 'post' && asArray(step.rests_on).includes(guideForStep(id)))));
  const lastOrder = Math.max(0, ...steps.map(step => Number(step.order) || 0));
  const moves: NextMove[] = [];
  for (const [index, id] of missingPlanIds.entries()) {
    const guideId = guideForStep(id);
    const item = stageItems.find(item => item.id === guideId);
    if (!item || (item.state.state === 'silent' && !coveredByStepPlan(project, item)) || hasPendingOther(item) || isUndecidedDelegation(item)) continue;
    if (currentPath && phase === 'post' && (!answered(item.state) || pendingInterviewOptions(item))) continue;
    const order = lastOrder + index + 1;
    const command = `rig-create plan add ${id} ${shellWord(dir)} --by agent`;
    const derived = derivedPlanFields(project, id);
    const move: NextMove = { role: 'agent', field: 'plan.steps', awaits: 'plan.steps',
      command: derived ? command : `${command} --phase ${phase} --order ${order} --does '<work>' --produces '<result>' --rests-on ${guideId} --bar '<acceptance bar>'`,
      act: derived ? `Record the ${id} row from the ${guideId} basis.` : postRecovery
        ? `Record the ${id} plan step from the recorded ${guideId} answer; replace the work, result and acceptance bar placeholders.`
        : `author the ${id} plan step at ${stage}; replace the work, result and acceptance bar placeholders`,
      unanswered_by_record: 'plan.steps' };
    moves.push(...(currentPath && phase === 'rig' && id === PHYSICS_PLAN_STEP ? physicsChoiceMoves(move) : [move]));
  }
  return { planIds, missingPlanIds, moves };
}

export function candidateStepStatus(
  dir: string,
  project: JsonObject,
  stepId: string,
  nextStatus: string,
  now: number,
): string | null {
  const before = structuredClone(project);
  const clone = structuredClone(project);
  const matches = asArray(isObject(clone.plan) ? clone.plan.steps : undefined).filter(
    (s): s is JsonObject => isObject(s) && s.id === stepId,
  );
  const step = matches[0];
  if (matches.length !== 1 || step === undefined || (step.phase !== 'rig' && step.phase !== 'post')) return null;
  if (derivedStepKind(project, step)) return null;
  const entry = stepStatusEntry(step, nextStatus, 'agent', now);
  if (statusTransitionFinding(entry, `project.json.plan.steps[${stepId}].status_history`)) return null;
  if (step.status_history !== undefined && !Array.isArray(step.status_history)) return null;
  step.status_history = [...asArray(step.status_history), entry];
  step.status = nextStatus;
  clone.stage = canonicalProjectStage(clone.stage) ?? clone.stage;
  clone.stage_values = [...STAGE_VALUES];
  const allowed = carriedRefusals(dir, before, { now, forwardWrite: false });
  const checked = checkProject(dir, clone, { now, forwardWrite: false, readOnly: true });
  if (newFindings(allowed, checked.refusals).length > 0) return null;
  return `rig-create step-status ${shellWord(stepId)} ${nextStatus} ${shellWord(dir)} --by agent`;
}
