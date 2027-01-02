import { historicalStepAmendments } from './amend.ts';
import { asArray, collectItems, declaredStepOutputFinding, isObject, loadCollection, type CheckReport, type Finding, type Item } from './check.ts';
import { currentFindings, type CurrentKind } from './current.ts';
import { collectReopens, reopenTime, type Reopen } from './reopen.ts';
import { transitionIssue as statusTransitionFinding } from './stage-step-transition.ts';
import type { JsonObject } from './templates.ts';

export const DERIVED_PLAN_SINCE = '2026-12-03T22:00:00.000Z';

export function recordCreationTime(record: JsonObject, at: string): void {
  if (Date.parse(at) >= Date.parse(DERIVED_PLAN_SINCE)) record.created_at = at;
}

export function usesDerivedPlan(record: JsonObject): boolean {
  return typeof record.created_at === 'string' && Date.parse(record.created_at) >= Date.parse(DERIVED_PLAN_SINCE);
}

const ROWS = [
  { id: 'seethrough', output: 'parts' }, { id: 'assemble', output: 'parts' },
  { id: 'bones', output: 'rig' }, { id: 'meshes', output: 'rig' }, { id: 'constraints', output: 'rig' },
  { id: 'motion', output: 'motion' }, { id: 'composition', output: 'direction' },
] as const;

export function derivedPlanFields(project: JsonObject, id: unknown): JsonObject | undefined {
  if (!usesDerivedPlan(project)) return;
  const index = ROWS.findIndex(row => row.id === id);
  const row = ROWS[index];
  if (!row) return;
  return { phase: row.output === 'direction' ? 'post' : 'rig', order: index + 1,
    rests_on: [row.id === 'composition' ? 'post_composition' : row.id],
    bar: `Record a valid current.${row.output} output for this step.` };
}

export function derivedStepKind(project: JsonObject, step: JsonObject): CurrentKind | undefined {
  if (!usesDerivedPlan(project)) return;
  if (step.id === 'turn' && step.phase === 'rig') {
    const rows = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
    return rows.some(row => row.id === 'bones' && derivedStepKind(project, row) === 'rig') ? 'rig' : undefined;
  }
  if (step.does !== undefined || step.produces !== undefined) return;
  return ROWS.find(row => row.id === step.id && step.phase === (row.output === 'direction' ? 'post' : 'rig'))?.output;
}

/** Routine rows omit status. An authored turn can also belong to a derived output group and carry an exception journal. */
export function isCompactPlanStep(project: JsonObject, step: JsonObject): boolean {
  return step.id !== 'turn' && derivedStepKind(project, step) !== undefined;
}

const REOPEN_STAGE: Record<CurrentKind, string> = { parts: 'parts', rig: 'rigging', motion: 'rigging', direction: 'post' };
const UPSTREAM: Partial<Record<CurrentKind, CurrentKind>> = { rig: 'parts', motion: 'rig', direction: 'motion' };
type OutputChecks = Pick<CheckReport, 'refusals' | 'warnings' | 'bound_layers'>;
export type StepStatusReader = (step: JsonObject) => 'pending' | 'done' | undefined;

/** Status is a view over verified output bindings. Never update the step or its journal. */
export function derivedStatusReader(dir: string, project: JsonObject, now: number, options: {
  items?: readonly Item[]; checked?: OutputChecks; reopens?: readonly Reopen[]; requirePostHistory?: boolean;
} = {}): StepStatusReader {
  if (!usesDerivedPlan(project)) return () => undefined;
  const answers = options.items ?? collectItems(project, { collection: loadCollection(dir, project) });
  const explicitReopens = (options.reopens ?? collectReopens(project, [])).filter(event => !('target' in event));
  const current = isObject(project.current) ? project.current : {};
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  let checked = options.checked;
  const journalStatus = (step: JsonObject, stage: string): 'pending' | 'done' | undefined => {
    const event = asArray(step.status_history).at(-1);
    if (!isObject(event) || statusTransitionFinding(event, '') !== null) return;
    const at = Date.parse(String(event.at));
    const reset = historicalStepAmendments(project, step)[0];
    if (at <= now && at >= Date.parse(String(step.drafted_at)) && at > reopenTime(explicitReopens, stage)
      && (!reset || at > reset.at)) return event.status === 'done' ? 'done' : 'pending';
  };
  // A recorded turn exception follows its own journal for this generation.
  const turnStatus = (step: JsonObject) => step.id === 'turn' && step.phase === 'rig' ? journalStatus(step, 'rigging') : undefined;
  const completed = new Map<CurrentKind, boolean>();
  const completedByOutput = (kind: CurrentKind): boolean => {
    const cached = completed.get(kind);
    if (cached !== undefined) return cached;
    const node = current[kind];
    const at = isObject(node) ? Date.parse(String(node.at)) : NaN;
    const upstream = UPSTREAM[kind];
    const source = upstream ? current[upstream] : undefined;
    const group = steps.filter(step => derivedStepKind(project, step) === kind && turnStatus(step) === undefined);
    const fresh = Number.isFinite(at) && at <= now && at > reopenTime(explicitReopens, REOPEN_STAGE[kind])
      && (!upstream || (isObject(source) && at >= Date.parse(String(source.at)) && completedByOutput(upstream)))
      && group.every(step => {
        const draft = Date.parse(String(step.drafted_at));
        const reset = historicalStepAmendments(project, step)[0];
        return at >= draft && (!reset || at > reset.at) && answers.every(item => !asArray(step.rests_on).includes(item.id)
          || !('answer' in item.state) || !(Date.parse(String(item.state.answer.at)) > at));
      });
    if (fresh && !checked) {
      const warnings: Finding[] = [];
      checked = { warnings, refusals: currentFindings(dir, project, warnings) };
    }
    const result = fresh && checked !== undefined
      && !declaredStepOutputFinding(dir, project, { id: 'current', kind, steps: group, checked, now });
    completed.set(kind, result);
    return result;
  };
  return step => {
    const explicitTurn = turnStatus(step);
    if (explicitTurn !== undefined) return explicitTurn;
    const kind = derivedStepKind(project, step);
    if (kind) return completedByOutput(kind) ? 'done' : 'pending';
    if (options.requirePostHistory && step.phase === 'post') return journalStatus(step, 'post') ?? 'pending';
  };
}

/** Freeze the derived view for replay through the existing advance history reader. */
export function advanceStepSnapshot(dir: string, project: JsonObject, now: number, accepting: boolean): JsonObject[] {
  const statusOf = derivedStatusReader(dir, project, now, { requirePostHistory: accepting });
  return asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject).map(step => {
    const status = statusOf(step) ?? step.status;
    return { id: step.id ?? null, phase: step.phase ?? null, ...(status === undefined ? {} : { status }) };
  });
}
