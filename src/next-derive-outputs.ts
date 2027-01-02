import { resolveCandidateSet } from './candidate.ts';
import { ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { deriveFixedCompositionScene, PARTS_SCENE_PATH } from './composition-writer.ts';
import { derivedStepKind } from './derived-plan.ts';
import { ChoiceError, optionFile, pendingInterviewOptions } from './choices.ts';
import {
  PHYSICS_PLAN_PATH,
  PHYSICS_PLAN_STEP,
  PLANNED_RIG_PHYSICS_MISSING,
  PLANNED_RIG_PHYSICS_UNAVAILABLE,
  PLANNED_RIG_PHYSICS_UNDECLARED,
  sha256,
  type CurrentKind,
} from './current.ts';
import { adoptedComposeBuildMatches } from './adopted-compose.ts';
import { composeValueMismatch, CURRENT_DIRECTION_PATH, readComposeSceneInputs } from './current-direction.ts';
import { currentComposeBuildMatches, recordedComposePlacement } from './scene-stage-compose.ts';
import { validateComposeDuration } from './direction-compose.ts';
import { asArray, isObject, type Item } from './check-context.ts';
import { PLANNED_SEETHROUGH_LAYERS_MISSING } from './check-planned-outputs.ts';
import { shellWord } from './job-acts.ts';
import { Refusal } from './refusal.ts';
import { resolveAdoptSource } from './record-adopt.ts';
import { PAUSED_STAGE } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';
import { currentSceneRig, sceneBinding, sceneBytes, SceneError } from './scene.ts';
import { DirectionError, directionJson, directionPath } from './direction.ts';
import type { NextComment } from './comment-closures.ts';
import type { NextMove } from './next-report.ts';
import { currentBuildMove, emptyPlacementMove, layersOutputMove, producerHashMatches, restoreRecordedLayersMove } from './next-layers-parts.ts';
import { physicsChoiceMoves, candidateStepStatus } from './next-derive-plans.ts';
import type { DerivationContext } from './next-derive-context.ts';

export function adoptionMove(dir: string, project: JsonObject, kind: CurrentKind): NextMove | undefined {
  const source = resolveAdoptSource(project, kind);
  if (!source.ok || !source.files.every(file => producerHashMatches(dir, file.path, file.sha256, file.bytes))) return;
  const field = `current.${kind}`;
  return { role: 'agent', field, awaits: field,
    command: `rig-create record ${kind} --adopt ${shellWord(dir)}`,
    act: `Adopt the bound ${kind} output of v${source.version} in place.` };
}

function authoredCandidatePlacement(dir: string, project: JsonObject, value: ComposeValueSpec, binding: JsonObject) {
  const source = { path: String(binding.path), sha256: String(binding.sha256) };
  const snapshots = new Map<string, Buffer>();
  const bytes = sceneBytes(dir, source.path, 'INTERVIEW_CAMERA_SCENE_INVALID', snapshots);
  if (sha256(bytes) !== source.sha256) return;
  const scene = directionJson(bytes, source.path);
  const { build, character, idle, registered } = readComposeSceneInputs(dir, project, source, scene, snapshots);
  if (composeValueMismatch(value, scene, character, idle, registered) || typeof idle.duration !== 'number') return;
  validateComposeDuration(source.path, { value, take: idle.duration, sceneIdle: idle.duration });
  const rig = isObject(project.current) ? project.current.rig : undefined;
  const buildMatches = isObject(rig) && isObject(rig.adopted)
    ? adoptedComposeBuildMatches(dir, project, build)
    : currentComposeBuildMatches(dir, project, build);
  // The scratch query reads recorded Parts bytes, so require the authored build to match them first.
  if (buildMatches) return recordedComposePlacement(dir, project, scene);
}

export function pendingCompositionPlacement(dir: string, project: JsonObject, item: Item, now: number): NextMove | undefined {
  const binding = pendingInterviewOptions(item);
  if (!sceneBinding(binding)) return;
  try {
    const { set } = optionFile(dir, binding);
    const selection = resolveCandidateSet(dir, project, item.id, String(set.id), now);
    const { rig } = currentSceneRig(dir, project);
    if (!sceneBinding(rig.model)) return;
    for (const option of selection.options) {
      try {
        const value = readComposeValue(option.compose, `options[${option.optionId}].fragment.compose`);
        const camera = value.camera_scene;
        let placement: ReturnType<typeof recordedComposePlacement>;
        if (camera !== undefined) {
          if (!sceneBinding(camera)) continue;
          placement = authoredCandidatePlacement(dir, project, value, camera);
        } else {
          const { bytes } = deriveFixedCompositionScene(dir, project, value, String(rig.model.path), true);
          placement = recordedComposePlacement(dir, project, directionJson(bytes, PARTS_SCENE_PATH));
        }
        if (placement?.clip === 'empty') return emptyPlacementMove(dir, item, placement, value.canvas,
          { setPath: String(selection.binding.path), optionId: option.optionId }, camera !== undefined);
      } catch (error) {
        if (!(error instanceof ComposeValueError || error instanceof DirectionError || error instanceof SceneError)) throw error;
      }
    }
  } catch (error) {
    if (!(error instanceof ChoiceError || error instanceof Refusal || error instanceof SceneError)) throw error;
  }
}

export function directionCommentFields(direction: Json | undefined, openComments: NextComment[]): string[] {
  if (!isObject(direction)) return [];
  const version = isObject(direction.adopted) ? direction.adopted.version : undefined;
  const specPath = typeof version === 'number' ? directionPath(version) : CURRENT_DIRECTION_PATH;
  const bindings = [
    ...asArray(direction.files).filter(isObject),
    ...asArray(direction.built_from).filter(isObject).filter(binding => binding.path === specPath),
  ];
  return openComments.filter(comment => comment.saw.some(seen =>
    bindings.some(binding => binding.path === seen.path && binding.sha256 === seen.sha256)))
    .map(comment => `comments[${comment.comment}]`);
}

export function plannedOutputMoves(context: DerivationContext, flattenedPainting?: string) {
  const { dir, project, currentPath, stage, steps, report, warnings, now } = context;
  const physicsMoves: NextMove[] = [];
  if (currentPath && stage !== PAUSED_STAGE) {
    const workingOnRig = stage === 'rigging' || stage === 'motion';
    const constraints = steps.find(step => step.id === PHYSICS_PLAN_STEP && step.phase === 'rig');
    const derivedConstraints = constraints !== undefined && derivedStepKind(project, constraints) === 'rig';
    const transition = asArray(constraints?.status_history).at(-1);
    const reopened = !derivedConstraints && constraints?.status === 'in-progress' && isObject(transition) && transition.from_status === 'done';
    const physicsFindings = workingOnRig || reopened || derivedConstraints ? [...report.refusals, ...warnings] : report.refusals;
    const missing = physicsFindings.some(finding => finding.code === PLANNED_RIG_PHYSICS_MISSING);
    const unavailable = physicsFindings.some(finding => finding.code === PLANNED_RIG_PHYSICS_UNAVAILABLE);
    const undeclared = report.refusals.some(finding => finding.code === PLANNED_RIG_PHYSICS_UNDECLARED)
      || ((workingOnRig || reopened || derivedConstraints) && constraints !== undefined
        && (derivedConstraints || constraints.status !== 'done') && typeof constraints.physics_required !== 'boolean');
    const revise: NextMove = { role: 'agent', field: PHYSICS_PLAN_PATH, awaits: PHYSICS_PLAN_PATH,
      command: `rig-create plan revise ${PHYSICS_PLAN_STEP} ${shellWord(dir)} --by agent`,
      act: 'Record the plan’s physics requirement before building the rig or advancing to direction.' };
    if (undeclared && !derivedConstraints && constraints?.status === 'done') {
      const command = candidateStepStatus(dir, project, PHYSICS_PLAN_STEP, 'in-progress', now);
      if (command) physicsMoves.push({ ...revise, command,
        act: 'If the plan calls for physics, reopen the completed constraints step. Run next to declare physics, build and record the rig, then mark the step done.' });
      physicsMoves.push(...physicsChoiceMoves(revise, [false]));
    } else if (undeclared) physicsMoves.push(...physicsChoiceMoves(revise));
    if (missing || unavailable) {
      const build = currentBuildMove(dir, project, 'rig', now, { flattenedPainting });
      physicsMoves.push({ ...build, act: `If the plan requires physics, build and check a rig with physics constraints and record its packed report. ${build.act}` },
        ...physicsChoiceMoves({ ...revise, act: 'Use this only if the plan changes.' }, [false]));
    }
    if (reopened && !workingOnRig && !undeclared && !missing && !unavailable) {
      const command = candidateStepStatus(dir, project, PHYSICS_PLAN_STEP, 'done', now);
      if (command) physicsMoves.push({ ...revise, command, act: 'Mark the constraints step done after checking its recorded evidence.' });
    }
  }
  const layersStep = currentPath && stage === 'parts' && steps.some(step => step.id === 'seethrough' && step.phase === 'rig'
    && (derivedStepKind(project, step) === 'parts' || ['in-progress', 'at-checkpoint'].includes(String(step.status))));
  const derivedLayers = steps.some(step => step.id === 'seethrough' && derivedStepKind(project, step) === 'parts');
  const needsLayerOutput = stage !== PAUSED_STAGE && (report.refusals.some(finding => finding.code === PLANNED_SEETHROUGH_LAYERS_MISSING)
    || (derivedLayers && warnings.some(finding => finding.code === PLANNED_SEETHROUGH_LAYERS_MISSING))
    || (layersStep && !report.bound_layers));
  const missingLayerRuns = needsLayerOutput ? report.warnings.filter(finding => finding.code === 'DERIVED_RESULT_MISSING') : [];
  const restoreLayers = currentPath && stage !== PAUSED_STAGE
    ? restoreRecordedLayersMove(dir, project, [...report.refusals, ...missingLayerRuns], flattenedPainting) : undefined;
  const layersMoves = restoreLayers ? [restoreLayers]
    : needsLayerOutput ? [layersOutputMove(dir, project, flattenedPainting, report.parts?.version)] : [];
  return { physicsMoves, layersMoves };
}
