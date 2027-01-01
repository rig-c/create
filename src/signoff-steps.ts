import { asArray, isObject } from './check-context.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { approvalStageOfStep, hasStageOrder } from './stages.ts';
import type { JsonObject } from './templates.ts';

/** Select the approved steps in plan order. */
export function signoffSteps(project: JsonObject, stage: string, stepsOption: string | undefined, postUnanswered: () => boolean) {
  const phase = stage === 'post-interview' ? 'post' : ['plan-approved', 'rigging-interview'].includes(stage) ? 'rig' : undefined;
  if (phase === undefined && stepsOption !== undefined) refuse('SIGNOFF_OPTION_INVALID', '--steps requires plan-approved, rigging-interview or post-interview', USAGE_EXIT);
  const requested = stepsOption?.split(',');
  if (requested !== undefined && (requested.some((id) => id === '') || new Set(requested).size !== requested.length)) refuse('SIGNOFF_STEP_INVALID', '--steps needs distinct non-empty step ids', USAGE_EXIT);
  const steps = phase === undefined ? [] : asArray(isObject(project.plan) ? project.plan.steps : undefined)
    .filter((step): step is JsonObject => isObject(step) && step.phase === phase && approvalStageOfStep(phase, String(step.id), hasStageOrder(project) || stage === 'rigging-interview') === stage);
  for (const id of requested ?? []) {
    if (!steps.some((step) => step.id === id)) refuse('SIGNOFF_STEP_INVALID', `${id}: no step in phase ${phase}`);
  }
  const covered = steps.filter((step) => requested === undefined || requested.includes(step.id as string));
  const emptyPost = stage === 'post-interview' && requested === undefined && steps.length === 0
    && postUnanswered();
  if (phase !== undefined && covered.length === 0 && !emptyPost) refuse('SIGNOFF_STEP_INVALID', `no ${phase} steps to sign`);
  const ids = covered.map((step) => step.id);
  if (ids.some((id) => typeof id !== 'string' || id === '') || new Set(ids).size !== ids.length) refuse('SIGNOFF_STEP_INVALID', 'covered steps need distinct non-empty string ids');
  return { phase, requested, covered, ids };
}
