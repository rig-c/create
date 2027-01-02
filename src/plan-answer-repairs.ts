import { asArray, isObject, type Item } from './check-context.ts';
import { isCurrentPathProject, priorPlanAnswerDates } from './check-stage-plan.ts';
import { hasPendingOther } from './choices.ts';
import { shellWord } from './job-acts.ts';
import { planStepCompleted } from './plan-history.ts';
import { derivedPlanFields, derivedStepKind } from './derived-plan.ts';
import type { JsonObject } from './templates.ts';

export const PLAN_REPLACE_PLACEHOLDERS = {
  does: '<describe the step for the new pick>',
  produces: '<describe the output for the new pick>',
  bar: '<acceptance bar for the new pick>',
} as const;

export function completedPlanRepairCommand(
  step: JsonObject,
  dir: string,
  options: { placeholderText?: boolean } = {},
): string | null {
  const { id, phase, order, does, produces, bar } = step;
  const restsOn = asArray(step.rests_on);
  const nextDoes = options.placeholderText ? PLAN_REPLACE_PLACEHOLDERS.does : does;
  const nextProduces = options.placeholderText ? PLAN_REPLACE_PLACEHOLDERS.produces : produces;
  const nextBar = options.placeholderText ? PLAN_REPLACE_PLACEHOLDERS.bar : bar;
  if (typeof id !== 'string' || !id.trim() || id.startsWith('-') || (phase !== 'rig' && phase !== 'post')
    || typeof order !== 'number' || !Number.isFinite(order)
    || restsOn.length === 0 || new Set(restsOn).size !== restsOn.length
    || restsOn.some(value => typeof value !== 'string' || !value.trim() || value.includes(','))
    || [nextDoes, nextProduces, restsOn.join(','), nextBar].some(value => typeof value !== 'string' || !value.trim() || value.startsWith('--'))) {
    return null;
  }
  const target = `${shellWord(id)} ${shellWord(dir)} --by agent`;
  const definition = ['--phase', phase, '--order', String(order), '--does', String(nextDoes), '--produces', String(nextProduces),
    '--rests-on', restsOn.join(','), '--bar', String(nextBar)].map(shellWord).join(' ');
  return `rig-create plan replace ${target} ${definition}`;
}

export function supersededPlanAnswerRepairs(dir: string, project: JsonObject, items: readonly Item[]) {
  if (!isCurrentPathProject(project, items)) return [];
  const supersedingPicks = new Map<string, number>();
  for (const item of items) {
    if (!('answer' in item.state) || hasPendingOther(item)) continue;
    const at = Date.parse(String(item.state.answer.at));
    if (priorPlanAnswerDates(item).some(prior => prior < at)) supersedingPicks.set(item.id, at);
  }

  const plan = isObject(project.plan) ? project.plan : {};
  return asArray(plan.steps).filter(isObject).flatMap(step => {
    if (typeof step.id !== 'string' || !step.id.trim() || step.id.startsWith('-')) return [];
    const basis = asArray(step.rests_on);
    if (basis.some(id => typeof id !== 'string' || !id.trim() || id.includes(','))) return [];
    const draftedAt = Date.parse(String(step.drafted_at));
    // A dated execution event also proves an unstamped legacy definition existed by then.
    const executedBy = Math.min(...asArray(step.status_history).filter(isObject)
      .map(event => Date.parse(String(event.at))).filter(Number.isFinite));
    const definedBy = Number.isFinite(draftedAt) ? draftedAt : executedBy;
    const stale = basis.map(String).filter(id => definedBy < (supersedingPicks.get(id) ?? -Infinity));
    if (stale.length === 0) return [];

    const path = `plan.steps[${step.id}]`;
    if (derivedPlanFields(project, step.id) && derivedStepKind(project, step)) {
      return [{ path, command: `rig-create plan revise ${shellWord(step.id)} ${shellWord(dir)} --by agent --reason '<why this step fits the recorded answer>'`,
        message: `Review ${path} against the current answer for ${stale.join(', ')}, record the reason and rebuild the affected output.` }];
    }
    const completed = planStepCompleted(project, step);
    const command = completed ? completedPlanRepairCommand(step, dir, { placeholderText: true })
      : `rig-create plan revise ${shellWord(step.id)} ${shellWord(dir)} --by agent --rests-on ${shellWord(basis.join(','))} --reason '<why the revised row fits the current answer>'`;
    const review = `Review ${path} against the current answer for ${stale.join(', ')} and rewrite --does, --produces and --bar where the new pick changes the step.`;
    const message = command === null ? `${review} Restore the required fields so next can give a complete plan replace command.`
      : completed ? `${review} Replace the --does, --produces and --bar placeholders before running the shown command.`
        : `${review} Pass any updated --does, --produces or --bar flags and replace the --reason placeholder before running the shown command.`;
    return [{ path, command, message }];
  });
}
