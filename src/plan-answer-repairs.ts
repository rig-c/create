import { asArray, isCurrentPathProject, isObject, priorPlanAnswerDates, type Item } from './check.ts';
import { hasPendingOther } from './choices.ts';
import { shellWord } from './job-acts.ts';
import { planStepCompleted } from './plan-history.ts';
import type { JsonObject } from './templates.ts';

export function completedPlanRepairCommand(step: JsonObject, dir: string): string | null {
  const { id, phase, order, does, produces, bar, checkpoint_proposed: checkpoint } = step;
  const restsOn = asArray(step.rests_on);
  if (typeof id !== 'string' || !id.trim() || id.startsWith('-') || (phase !== 'rig' && phase !== 'post')
    || typeof order !== 'number' || !Number.isFinite(order) || typeof checkpoint !== 'boolean'
    || restsOn.length === 0 || new Set(restsOn).size !== restsOn.length
    || restsOn.some(value => typeof value !== 'string' || !value.trim() || value.includes(','))
    || [does, produces, restsOn.join(','), bar].some(value => typeof value !== 'string' || !value.trim() || value.startsWith('--'))) {
    return null;
  }
  const target = `${shellWord(id)} ${shellWord(dir)} --by agent`;
  const definition = ['--phase', phase, '--order', String(order), '--does', String(does), '--produces', String(produces),
    '--rests-on', restsOn.join(','), '--bar', String(bar), '--checkpoint-proposed', String(checkpoint)].map(shellWord).join(' ');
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
    const completed = planStepCompleted(project, step);
    const command = completed ? completedPlanRepairCommand(step, dir)
      : `rig-create plan revise ${shellWord(step.id)} ${shellWord(dir)} --by agent --rests-on ${shellWord(basis.join(','))} --reason '<why the revised row fits the current answer>'`;
    const review = `Review ${path} against the current answer for ${stale.join(', ')} and update any definition fields that need to change.`;
    const message = command === null ? `${review} Restore the required fields so next can give a complete plan replace command.`
      : `${review} Run the shown command with the reviewed definition.`;
    return [{ path, command, message }];
  });
}
