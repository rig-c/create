import { shellWord } from './shell-word.ts';
import { existsSync } from './check-reads.ts';
import type { CurrentKind } from './current-inventory.ts';
import { projectCommandRenderer } from './project-command.ts';
import { PAUSED_STAGE, PROJECT_STAGE_ORDER, isProjectStage, STAGE_VALUES, type ProjectStage } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { type Finding, type Step, type Ctx, isObject, asArray, time } from './check-context.ts';

export const PLANNED_STEP_INCOMPLETE = 'PLANNED_STEP_INCOMPLETE';
export const PLANNED_STEP_OUTPUTS_SINCE = '2026-12-03T18:00:00Z';

/** Date explicit and derived output obligations against the pending stage advance. */
export function stepOutputChecks(
  ctx: Ctx, cursor: ProjectStage, outputSteps: readonly Step[],
  derivedKind: (step: Step) => CurrentKind | undefined,
  options: { now: number; forwardWrite?: boolean; recordPublication?: boolean },
) {
  const { dir, project, stage, refusals, warnings } = ctx;
  const explicitDone = (id: string): Step | undefined => outputSteps.find(step => step.id === id
    && derivedKind(step) === undefined && step.record.status === 'done');
  const move = options.forwardWrite ? asArray(project.advances).at(-1) : undefined;
  const from = !options.recordPublication && isObject(move) && move.order === PROJECT_STAGE_ORDER && move.stage === stage
    && isProjectStage(move.from_stage) && move.from_stage !== PAUSED_STAGE ? STAGE_VALUES.indexOf(move.from_stage) : -1;
  const advanceAt = isObject(move) ? time(move.at) : NaN;
  const since = Date.parse(PLANNED_STEP_OUTPUTS_SINCE);
  const crosses = (stepId: string): boolean => {
    const boundary = STAGE_VALUES.indexOf(stepId === 'seethrough' ? 'rigging' : 'direction');
    return from >= 0 && from < boundary && cursor !== PAUSED_STAGE && STAGE_VALUES.indexOf(cursor) >= boundary;
  };
  const explicitDoneAt = (step: Step | undefined): number => {
    const completion = asArray(step?.record.status_history).findLast(event => isObject(event) && event.status === 'done');
    return isObject(completion) ? time(completion.at) : NaN;
  };
  const current = isObject(project.current) ? project.current : {};
  const plannedOutput = (id: 'seethrough' | 'motion', kind: 'parts' | 'motion') => {
    const explicit = explicitDone(id);
    if (explicit) return { step: explicit, at: explicitDoneAt(explicit) };
    const step = outputSteps.find(step => step.id === id && derivedKind(step) === kind);
    if (!step) return;
    const bound = current[kind];
    const draftedAt = time(step.record.drafted_at);
    const inGeneration = (at: number) => at >= draftedAt && at <= options.now;
    const snapshotSaysDone = (entry: JsonObject) => asArray(entry.steps_before).some(row => isObject(row)
      && row.id === step.id && row.phase === step.phase && row.status === 'done');
    const boundAt = isObject(bound) ? time(bound.at) : NaN;
    let at = inGeneration(boundAt) ? boundAt : -Infinity;
    // The live derived status already depends on this evidence check. Use the
    // recorded output and earlier advance snapshots to date its obligation.
    for (const entry of asArray(project.advances)) {
      if (!isObject(entry) || entry === move || entry.order !== PROJECT_STAGE_ORDER) continue;
      const snapshotAt = time(entry.at);
      if (inGeneration(snapshotAt) && snapshotSaysDone(entry)) at = Math.max(at, snapshotAt);
    }
    const claimsDoneAtAdvance = crosses(id) && (step.record.status === 'done' || (isObject(move) && snapshotSaysDone(move)));
    if (isObject(bound) || Number.isFinite(at) || claimsDoneAtAdvance) return { step, at };
  };
  const outputFindings = (completed: Step | undefined, doneAt = explicitDoneAt(completed)): Finding[] => {
    if (!completed) return warnings;
    // A status candidate carries its own completion event. A new boundary crossing
    // rechecks the live output, including for a row completed before the contract.
    return doneAt >= since || (advanceAt >= since && crosses(completed.id)) ? refusals : warnings;
  };

  function checkIncomplete(stepStatus: (step: Step) => Json | undefined, boundLayers: string | undefined): void {
    for (const step of outputSteps) {
      if (!crosses(step.id)) continue;
      const status = stepStatus(step) ?? 'pending';
      if (status === 'done') continue;
      const path = `${step.path}.status`;
      const kind = derivedKind(step);
      let finish: string;
      if (kind === 'parts') {
        const next = `rig-create next ${shellWord(dir)}`;
        const command = existsSync(dir) ? projectCommandRenderer(dir)(next) : next;
        const guidance = boundLayers
          ? 'The Layers run is verified. Run the command below and follow the prerequisite or Parts rebuild it reports.'
          : 'Run the command below to see which prerequisite, Layers preparation or Parts rebuild is needed.';
        finish = `${guidance}\n  ${command}`;
      } else if (kind === 'motion') {
        finish = `Render the current rig and run rig-create record motion ${shellWord(dir)} --from <render-out> before advancing.`;
      } else {
        finish = kind ? `Complete the declared evidence and record current.${kind} before advancing.`
          : `Record its bound output and finish the step with rig-create step-status ${step.id} <next-status> --by agent before advancing.`;
      }
      (advanceAt >= since ? refusals : warnings).push({ code: PLANNED_STEP_INCOMPLETE, path,
        message: `${path}: ${step.id} is ${String(status)}. ${finish}` });
    }
  }

  return { advanceAt, crosses, current, explicitDone, plannedOutput, outputFindings, checkIncomplete };
}
