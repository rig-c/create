import type { RecordFinding } from './check-project-record.ts';
import { asArray, isObject } from './review-versions.ts';
import { STEP_STATUS_SCHEMA } from './stage-step-transition.ts';
import type { JsonObject } from './templates.ts';

export const PLANNED_SEETHROUGH_LAYERS_MISSING = 'PLANNED_SEETHROUGH_LAYERS_MISSING';
export const PLANNED_MOTION_RENDER_MISSING = 'PLANNED_MOTION_RENDER_MISSING';

interface PlanRow {
  id: string;
  phase: string;
  record: JsonObject;
}

interface Findings {
  refusals: RecordFinding[];
  warnings: RecordFinding[];
}

export function plannedOutputSteps<S extends PlanRow>(
  steps: S[], replaced: JsonObject[], needsStepOutputs: boolean, numberedOutputs: boolean,
  derivedKind: (step: S) => string | undefined, PHYSICS_PLAN_STEP: string,
) {
  const outputSteps = needsStepOutputs ? steps.filter(step => {
    if (step.phase !== 'rig' || !['seethrough', 'motion', PHYSICS_PLAN_STEP].includes(step.id)) return false;
    const transition = asArray(step.record.status_history).at(-1);
    // Adopting or rebuilding a numbered output does not rewrite its old step history.
    return derivedKind(step) !== undefined || !numberedOutputs || (isObject(transition) && transition.schema === STEP_STATUS_SCHEMA)
      || replaced.some(entry => entry.action === 'removed' && isObject(entry.step) && entry.step.id === step.id && entry.at === step.record.drafted_at);
  }) : [];
  const derivedLayers = outputSteps.find(step => step.id === 'seethrough' && derivedKind(step) === 'parts');
  return { outputSteps, derivedLayers };
}

export function checkLayerObligation<S extends PlanRow>(
  { refusals, warnings }: Findings, cursor: string, boundLayers: string | undefined,
  layersOutput: { step: S } | undefined, derivedLayers: S | undefined,
  derivedKind: (step: S) => string | undefined, missingLayers: () => RecordFinding | undefined,
): void {
  if (layersOutput) {
    const finding = missingLayers();
    if (finding) {
      const completion = asArray(layersOutput.step.record.status_history).at(-1);
      const stamped = isObject(completion) && Object.hasOwn(completion, 'bound_layers_required');
      if (derivedKind(layersOutput.step) !== undefined || stamped) refusals.push(finding);
      else warnings.push({ ...finding, message: `${finding.path}: the See-through completion was written by an earlier release, which did not record a Layers binding. The completion stands. To bind one, use an authored PSD registered with rig-create input add <PSD> --origin <origin>, run rig-parts layers --export <run-folder> <PSD>, then run rig-create derived add --source <PSD> --file <run-folder>.` });
    }
  } else if (cursor === 'parts' && derivedLayers && !boundLayers) {
    const path = 'plan.steps[seethrough]';
    warnings.push({ code: PLANNED_SEETHROUGH_LAYERS_MISSING, path,
      message: `${path}: the planned step still needs a verified Layers folder. Prepare the layers or restore the recorded folder, then bind it with rig-create derived add --source <actual-layer-source> --file <run-folder>.` });
  }
}

interface RigOutputChecks<S extends PlanRow> {
  current: JsonObject;
  explicitDone: (id: string) => S | undefined;
  crosses: (id: string) => boolean;
  plannedOutput: (id: 'motion', kind: 'motion') => { step: S; at: number } | undefined;
  outputFindings: (step: S | undefined, at?: number) => RecordFinding[];
}

/** Motion and physics need the later current-output findings, including staleness. */
export function checkMotionAndPhysics<S extends PlanRow>(
  { steps, refusals, warnings }: Findings & { steps: S[] },
  { current, explicitDone, crosses, plannedOutput, outputFindings }: RigOutputChecks<S>,
  rigWork: boolean, derivedKind: (step: S) => string | undefined, PHYSICS_PLAN_STEP: string,
  motionFinding: (stale: boolean) => RecordFinding | undefined,
  physicsFinding: (step: S, requireDeclaration: boolean) => RecordFinding | undefined,
): void {
  const motionOutput = plannedOutput('motion', 'motion');
  const recordedMotionNeedsCheck = rigWork && current.motion !== undefined
    && steps.some(step => step.id === 'motion' && step.phase === 'rig');
  if (motionOutput || recordedMotionNeedsCheck) {
    const stale = motionOutput !== undefined && crosses('motion')
      && warnings.some(finding => finding.code === 'OUTPUT_STALE' && finding.path === 'current.motion');
    const finding = motionFinding(stale);
    if (finding) outputFindings(motionOutput?.step, motionOutput?.at).push(finding);
  }
  const constraints = steps.find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
  if (constraints) {
    const constraintsDone = explicitDone(PHYSICS_PLAN_STEP);
    const transition = asArray(constraints.record.status_history).at(-1);
    const reopened = constraints.record.status === 'in-progress' && isObject(transition) && transition.from_status === 'done';
    const boundDerivedRig = derivedKind(constraints) === 'rig' && isObject(current.rig);
    const completed = constraintsDone !== undefined || boundDerivedRig;
    const stamped = isObject(transition) && Object.hasOwn(transition, 'physics_declaration_required');
    const legacy = constraintsDone !== undefined && !stamped && !Object.hasOwn(constraints.record, 'physics_required');
    const finding = physicsFinding(constraints, completed || reopened || (rigWork && current.rig !== undefined));
    if (finding) {
      if (legacy) warnings.push({ ...finding, message: `${finding.path}: the constraints completion was written by an earlier release, which did not record a physics declaration. The completion stands. To record one, run rig-create plan revise constraints --physics-required --by agent if the plan requires physics and the recorded rig attests to it. If the plan does not call for physics, use rig-create plan revise constraints --no-physics-required --by agent.` });
      else (completed ? refusals : warnings).push(finding);
    }
  }
}

/** Grade producer policy failures before applying the legacy membership exemption. */
export function checkProducerBars(
  { steps, refusals, warnings }: Findings & { steps: PlanRow[] },
  cursor: string, stages: readonly string[], paused: string,
  barFinding: (step: JsonObject) => RecordFinding | undefined,
): void {
  for (const step of steps) {
    const finding = barFinding(step.record);
    // An unavailable reading is already the current output's own finding at the same path.
    if (!finding || [...refusals, ...warnings].some(seen => seen.code === finding.code && seen.path === finding.path)) continue;
    const stageBound = step.phase === 'post' ? 'direction' : step.id === 'motion' ? 'motion' : 'rigging';
    const crossed = cursor !== paused && stages.indexOf(cursor) > stages.indexOf(stageBound);
    if (step.record.status === 'done' || crossed) refusals.push(finding);
    else warnings.push(finding);
  }
}

export function checkPartsMembership(
  { project, refusals, warnings }: Findings & { project: JsonObject },
  cursor: string, stages: readonly string[], forwardWrite: boolean | undefined, membershipCode: string,
): void {
  const membership = warnings.findIndex(finding => finding.code === membershipCode);
  if (membership >= 0) {
    const last = forwardWrite ? asArray(project.advances).at(-1) : undefined;
    const from = isObject(last) && typeof last.from_stage === 'string' ? stages.indexOf(last.from_stage) : -1;
    const advancing = isObject(last) && last.stage === cursor && from >= 0 && stages.indexOf(cursor) > from;
    const rig = isObject(project.current) && isObject(project.current.rig) ? project.current.rig : undefined;
    if (advancing || (rig && Object.hasOwn(rig, 'parts_publication_required'))) {
      refusals.push(...warnings.splice(membership, 1));
    } else {
      const finding = warnings[membership]!;
      warnings[membership] = { ...finding,
        message: `${finding.message} This rig was written by an earlier release, so check and handoff only warn; advancing the project is refused until the repair above.` };
    }
  }
}
