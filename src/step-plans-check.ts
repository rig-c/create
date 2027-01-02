/** Read-only validation of recorded step plans and plan quotes. */
import { asArray, isObject, type Finding, type Item } from './check-context.ts';
import { MOTION_PLAN_FACTS_SINCE, validMotionPlanFacts } from './motion-plan.ts';
import { PLAN_STEPS, STEP_PLAN_SCHEMA, currentStepPlan, planStepOfGuide, stepPlanValue, unansweredCodeReadValues, type PlanStep } from './stages.ts';
import { feedbackChronologyFinding, feedbackFinding } from './step-plans-feedback.ts';
import { STEP_PLAN_HEX, insidePath, isIsoClock, nonblank, stepPlanFileHash, stepPlanText } from './step-plans-paths.ts';
import type { JsonObject } from './templates.ts';

export const INTERVIEW_VALUE_UNANSWERED_SINCE = '2026-12-03T00:00:00Z';

function denseInputsValid(inputs: unknown): boolean {
  if (!Array.isArray(inputs)) return false;
  for (let i = 0; i < inputs.length; i++) {
    if (!Object.hasOwn(inputs, i)) return false;
    const input = inputs[i];
    if (!isObject(input) || !insidePath(input.path) || typeof input.sha256 !== 'string' || !STEP_PLAN_HEX.test(input.sha256)) {
      return false;
    }
  }
  return true;
}

/** Invalid shapes and new chronology violations refuse; legacy chronology and stale plans warn. */
export function checkStepPlans(
  dir: string,
  project: JsonObject,
  refusals: Finding[],
  warnings: Finding[],
  items: readonly Item[] = [],
  effectiveStage = '',
): void {
  const interview = isObject(project.interview) ? project.interview : {};
  if (interview.step_plans === undefined) return;
  if (!Array.isArray(interview.step_plans)) {
    refusals.push({ code: 'STEP_PLAN_INVALID', path: 'interview.step_plans', message: 'interview.step_plans: must be a list of step plans; restore it or record plans with plan propose' });
    return;
  }
  for (let index = 0; index < interview.step_plans.length; index++) {
    const path = `interview.step_plans[${index}]`;
    if (!Object.hasOwn(interview.step_plans, index)) {
      refusals.push({ code: 'STEP_PLAN_INVALID', path, message: `${path}: restore the missing step plan entry` });
      continue;
    }
    const entry = interview.step_plans[index];
    const inputs = isObject(entry) ? entry.inputs : undefined;
    if (!isObject(entry) || entry.schema !== STEP_PLAN_SCHEMA || !PLAN_STEPS.includes(entry.step as PlanStep)
      || !insidePath(entry.path) || typeof entry.sha256 !== 'string' || !STEP_PLAN_HEX.test(entry.sha256)
      || typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0
      || !nonblank(entry.by) || !isIsoClock(entry.at)
      || !denseInputsValid(inputs)
      || !Array.isArray(entry.feedback)) {
      refusals.push({ code: 'STEP_PLAN_INVALID', path, message: `${path}: a step plan is {schema: "${STEP_PLAN_SCHEMA}", step (${PLAN_STEPS.join(', ')}), path inside the project, sha256, bytes, inputs [{path, sha256}], by, at, feedback []}; restore the writer's record or propose the plan again with plan propose` });
      continue;
    }
    if (entry.motion_facts !== undefined && (entry.step !== 'motion' || !validMotionPlanFacts(entry.motion_facts))) {
      (Date.parse(entry.at) < Date.parse(MOTION_PLAN_FACTS_SINCE) ? warnings : refusals).push({
        code: 'STEP_PLAN_MOTION_FACTS_INVALID', path: `${path}.motion_facts`,
        message: `${path}.motion_facts: expected a motion proposal with finite idle fps of at least 1, positive ordered period bounds, or both; restore the proposal or use plan propose motion with the idle flags`,
      });
    }
    for (let feedbackIndex = 0; feedbackIndex < entry.feedback.length; feedbackIndex++) {
      const feedbackPath = `${path}.feedback[${feedbackIndex}]`;
      if (!Object.hasOwn(entry.feedback, feedbackIndex)) {
        refusals.push({ code: 'STEP_PLAN_FEEDBACK_INVALID', path: feedbackPath, message: `${feedbackPath}: feedback is an object; record it with plan feedback` });
        continue;
      }
      const feedback = entry.feedback[feedbackIndex];
      if (!isObject(feedback)) {
        refusals.push({ code: 'STEP_PLAN_FEEDBACK_INVALID', path: feedbackPath, message: `${feedbackPath}: feedback is an object; record it with plan feedback` });
        continue;
      }
      const invalid = feedbackFinding(feedback, feedbackPath);
      if (invalid) {
        refusals.push(invalid);
        continue;
      }
      const chronology = feedbackChronologyFinding(feedback, entry.at, feedbackPath);
      if (chronology) {
        if (feedback.relay_chronology_checked !== undefined) refusals.push(chronology);
        else warnings.push({ ...chronology,
          message: `${feedbackPath}: this plan feedback was relayed by an earlier release without this chronology check. The feedback stands; no action is needed.` });
      }
    }
  }
  for (const step of PLAN_STEPS) {
    const current = currentStepPlan(project, step);
    if (!current || !insidePath(current.path)) continue;
    const index = interview.step_plans.indexOf(current);
    const changed = [{ path: current.path, sha256: current.sha256 }, ...asArray(current.inputs).filter(isObject)]
      .filter(bound => insidePath(bound.path) && stepPlanFileHash(dir, bound.path) !== bound.sha256).map(bound => String(bound.path));
    if (changed.length > 0) warnings.push({ code: 'STEP_PLAN_STALE', path: `interview.step_plans[${index}]`,
      message: `interview.step_plans[${index}] (${step}): ${changed.join(', ')} no longer match${changed.length === 1 ? 'es' : ''} the bytes the plan was proposed against; propose the plan again with plan propose ${step} so feedback binds the current content` });
  }
  for (const item of unansweredCodeReadValues(project, items, effectiveStage)) {
    const step = planStepOfGuide(item.id, item.kind === 'post');
    const current = currentStepPlan(project, step);
    const at = Date.parse(String(current?.at));
    const legacy = Number.isFinite(at) && at < Date.parse(INTERVIEW_VALUE_UNANSWERED_SINCE);
    (legacy ? warnings : refusals).push({
      code: 'INTERVIEW_VALUE_UNANSWERED',
      path: item.path,
      message: `${item.path}: ${item.id} is read by code and remains unanswered under the ${step} plan${legacy ? ` (proposed before ${INTERVIEW_VALUE_UNANSWERED_SINCE})` : ''}; state the value in plain words in the ${step} plan and record it with rig-create interview-decision ${item.id} --by agent --reasoning-file <why.md> --value-file <value.json> --plan-quote-file <plan sentence>`,
    });
  }
  for (const item of items) {
    if (item.state.state !== 'delegated' || !stepPlanValue(project, item, item.state.answer)) continue;
    const step = planStepOfGuide(item.id, item.kind === 'post');
    const current = currentStepPlan(project, step);
    const binding = item.state.answer.step_plan;
    if ((effectiveStage === 'rigging' || effectiveStage === 'rigging-interview')
      && step === 'rigging' && (item.id === 'meshes' || item.id === 'turn')
      && isObject(binding) && typeof current?.sha256 === 'string' && binding.sha256 !== current.sha256) {
      const path = `${item.path}.step_plan`;
      warnings.push({ code: 'STEP_PLAN_VALUE_SUPERSEDED', path,
        message: `${path}: the ${item.id} decision cites an earlier rigging proposal. Review the value against the current plan. To record a current decision and retain the earlier one in history, run rig-create interview-decision ${item.id} <project-dir> --by agent --reasoning-file <why.md> --value-file <value.json> --plan-quote-file <plan sentence>` });
    }
    const warning = stepPlanQuoteFinding(dir, item, step, current, item.state.answer.plan_quote);
    if (warning) warnings.push(warning);
  }
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function stepPlanQuoteFinding(dir: string, item: Pick<Item, 'id' | 'path'>, step: PlanStep,
  current: JsonObject | undefined, rawQuote: unknown, showExpectedQuote = false): Finding | undefined {
  const quote = typeof rawQuote === 'string' ? collapseWhitespace(rawQuote) : '';
  const text = current && insidePath(current.path) ? stepPlanText(dir, current.path) : undefined;
  const normalized = text === undefined ? undefined : collapseWhitespace(text);
  // Only whitespace is normalized. The substring must match case and punctuation.
  if (quote !== '' && normalized?.includes(quote)) return;
  const message = `${item.path}: the ${item.id} value's plan_quote does not match text in the current ${step} plan${current ? ` (${String(current.path)})` : ''}. Copy the plan's wording with the same case and punctuation into --plan-quote-file when re-recording with interview-decision ${item.id}. If the value is missing, state it in the plan and propose the plan again first.`;
  // A case-only match identifies the plan wording. Other mismatches keep the general remedy.
  const expected = showExpectedQuote && quote !== '' ? normalized?.match(new RegExp(quote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu'))?.[0] : undefined;
  return { code: 'STEP_PLAN_VALUE_UNSAID', path: item.path,
    message: expected === undefined ? message : `${message} Matching plan text: ${JSON.stringify(expected)}` };
}
