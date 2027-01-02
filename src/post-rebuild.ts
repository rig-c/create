import type { Amendment } from './amend.ts';
import { hasKeyedCamera, validateCameraSceneBinding } from './camera-choice.ts';
import { asArray, isObject, type CheckReport, type Finding, type Item } from './check-context.ts';
import { isCurrentPathProject } from './check-stage-plan.ts';
import { ChoiceError, currentRigOptionContext, optionFile, pendingInterviewOptions, postOptionRigWasReplaced, validateContext } from './choices.ts';
import { ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { composeTilesIdle, composeWindDeclaration, readComposeWindResult } from './compose-wind.ts';
import { outputRoot, sha256 } from './current.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH, readComposedTake, type currentDirectionSource } from './current-direction.ts';
import { COMPOSE_CAMERA_REPORT_SPEC } from './direction-compose.ts';
import { COMPOSE_MODEL_PATH } from './direction-loop-seam.ts';
import { DirectionError, directionFail, directionJson } from './direction.ts';
import { postChoicePredatesAmendment, rebuiltTimingBasis, recordedPostChoice } from './post-timing.ts';
import { sceneBytes, SceneError } from './scene.ts';
import { PAUSED_STAGE, stageIndex } from './stages.ts';
import { sorted } from './step-hash.ts';
import { CURRENT_POST_QUESTION } from './waypoints.ts';
import type { JsonObject } from './templates.ts';

type Reask = { code: string; message: string };
type RebuildChoice = { setPath: string; reask?: Reask; basis?: string };

export const POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE = 'If Parts refuses, read the failure code in the terminal. If the chosen composition needs to change, register a fresh post_composition option set with interview-options and relay the owner’s pick in chat.';

export interface PostRebuild {
  from: string;
  choices: Map<string, RebuildChoice>;
  compositionOnly: boolean;
  green: boolean;
}

function recordedCompositionOnly(dir: string, project: JsonObject): boolean {
  const direction = isObject(project.current) ? project.current.direction : undefined;
  if (!isObject(direction)) return false;
  const binding = asArray(direction.built_from).filter(isObject).find(file => file.path === CURRENT_DIRECTION_PATH);
  if (!binding) return false;
  try {
    const bytes = sceneBytes(dir, CURRENT_DIRECTION_PATH, 'DIRECTION_SOURCE_CHANGED');
    if (sha256(bytes) !== binding.sha256) return false;
    const { citations } = directionJson(bytes, CURRENT_DIRECTION_PATH);
    return isObject(citations) && Object.keys(citations).length === 1 && isObject(citations.composition);
  } catch (error) {
    if (!(error instanceof SceneError) && !(error instanceof DirectionError)) throw error;
    return false;
  }
}

function retainedCameraBasis(dir: string, item: Item, compose: ComposeValueSpec | undefined): string {
  const recorded = recordedPostChoice(item);
  const value = recorded?.value;
  const preview = isObject(value) && isObject(value.compose) ? value.compose : undefined;
  if (!preview && isObject(value) && value.camera === 'fixed' && value.depth === false) {
    return 'the retained camera value still selects a fixed view without depth';
  }
  const binding = preview?.camera_scene ?? compose?.camera_scene;
  if (binding === undefined) return 'the composition has no selected keyed camera scene binding';
  const { path } = validateCameraSceneBinding(dir, `${recorded?.path ?? item.path}.compose`, binding);
  return `the selected camera scene ${path} matches its retained SHA-256`;
}

export function activePostRebuild(dir: string, project: JsonObject, items: readonly Item[], now: number, report: CheckReport,
  motionRebuild?: { amendment: Amendment; motion: JsonObject | undefined }) {
  const outputs = isObject(project.current) ? project.current : undefined;
  const rig = isObject(outputs?.rig) ? outputs.rig : undefined;
  const direction = isObject(outputs?.direction) ? outputs.direction : undefined;
  const stale = (kind: string) => report.warnings.some(warning => warning.code === 'OUTPUT_STALE' && warning.path === `current.${kind}`);
  if (!isCurrentPathProject(project, items) || report.stage === PAUSED_STAGE
    || (stageIndex(report.effective_stage ?? '') < stageIndex('post-interview') && !(report.stage === 'motion' && motionRebuild))
    || !rig || stale('parts') || stale('rig')) return;
  // A rebuilt rig can already validate its retained answers while motion is pending.
  const motion = stale('motion') ? undefined : motionRebuild?.motion;
  const rebuiltAt = Date.parse(String(motion?.at ?? rig.at));
  if (direction && Date.parse(String(direction.at)) >= rebuiltAt && !stale('direction')) return;
  return postRebuildChoices(dir, project, items, now, motion ? motionRebuild?.amendment : undefined, motion);
}

/** Read the retained options from before the rebuilt rig or amended motion. */
function postRebuildChoices(dir: string, project: JsonObject, items: readonly Item[], now: number,
  amendment?: Amendment, motion?: JsonObject): PostRebuild | undefined {
  let live: JsonObject;
  try { live = currentRigOptionContext(project, now, dir); }
  catch (error) {
    if (error instanceof ChoiceError) return;
    throw error;
  }
  if (!isObject(live.target) || typeof live.target.record_sha256 !== 'string') return;
  function priorSet(item: Item | undefined): RebuildChoice | undefined {
    if (!item || !('answer' in item.state)) return;
    const choice = item.state.answer.choice;
    if (!isObject(choice) || !isObject(choice.set) || typeof choice.set.path !== 'string') return;
    try {
      const { set } = optionFile(dir, choice.set);
      if (postOptionRigWasReplaced(dir, project, set, live)
        || (amendment && postChoicePredatesAmendment(item, set, amendment))) return { setPath: choice.set.path };
    } catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
      // check reports the broken option-set binding.
    }
  }

  const choices = new Map<string, RebuildChoice>();
  const composition = items.find(item => item.kind === 'post' && item.id === 'post_composition');
  const compositionChoice = priorSet(composition);
  if (compositionChoice) choices.set(CURRENT_POST_QUESTION, compositionChoice);
  const pending = compositionChoice && composition && pendingInterviewOptions(composition);
  if (pending) {
    try {
      validateContext(dir, project, optionFile(dir, pending).set, now, true);
      compositionChoice.reask = { code: 'INTERVIEW_REASK_PENDING', message: 'a fresh option set is already registered for the owner' };
    } catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
    }
  }

  const recorded = composition && recordedPostChoice(composition);
  const value = recorded?.value;
  const composeValue = isObject(value) ? value.compose : undefined;
  const path = recorded?.path ?? composition?.path ?? 'interview.post.items[post_composition].guide';
  const legacyRows = recordedCompositionOnly(dir, project) ? [] : ['camera_depth', 'post_timing'].flatMap(id => {
    const item = items.find(candidate => candidate.kind === 'post' && candidate.id === id);
    const row = priorSet(item);
    return item && row && recordedPostChoice(item) ? [{ item, row }] : [];
  });
  if (!compositionChoice && !motion && (!recorded || !legacyRows.length)) return;

  let compose: ComposeValueSpec | undefined;
  if (compositionChoice || legacyRows.length) {
    try {
      compose = readComposeValue(composeValue, `${path}.compose`);
    } catch (error) {
      if (!(error instanceof ComposeValueError)) throw error;
      if (compositionChoice) compositionChoice.reask ??= error;
    }
  }
  if (compositionChoice && compose && !compositionChoice.reask) {
    try {
      const wind = readComposeWindResult(dir, project);
      if (!wind.clips) {
        compositionChoice.reask = { code: 'INTERVIEW_OPTIONS_STALE',
          message: `${path}: ${wind.invalidMotion?.diagnostic ?? 'Parts could not read the bound rig motion for its physics-only clip names'}` };
      } else {
        compositionChoice.reask = composeWindDeclaration(value, wind.clips, path);
        if (!compositionChoice.reask) {
          if (compose.camera_scene) validateCameraSceneBinding(dir, `${path}.compose`, compose.camera_scene);
          compositionChoice.basis = 'the declaration and current Parts physics-only clip names match'
            + (compose.camera_scene ? ', and the selected camera scene matches its retained SHA-256' : '');
        }
      }
    } catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
      compositionChoice.reask = error;
    }
  }

  // A new composition pick after the replacement is the authority for this
  // take. Legacy rows still underpin a carried three-answer direction.
  const compositionOnly = !legacyRows.length || !compositionChoice;
  let invalidLegacyAuthority = false;
  if (compositionChoice) for (const { item, row } of legacyRows) {
    try {
      row.basis = item.id === 'camera_depth' ? retainedCameraBasis(dir, item, compose)
        : rebuiltTimingBasis(dir, project, item, composeTilesIdle(compose));
      choices.set(item.id, row);
    } catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
      invalidLegacyAuthority = true;
      compositionChoice.reask ??= error;
    }
  }
  // Parts binds what it consumes. A separate staging path keeps output from
  // an earlier render or amendment out even when those Parts inputs match.
  const identity = motion && amendment
    ? sha256(JSON.stringify(sorted({ rig: live.target, motion, amendment: { at: amendment.at, index: amendment.index } })))
    : live.target.record_sha256;
  return { from: `${outputRoot('direction')}.next-${identity}`, choices, compositionOnly: compositionOnly || invalidLegacyAuthority, green: false };
}

/** Reuse the direction recorder's input-bound Parts verification before offering its record command. */
export function verifyPostRebuildCompose(dir: string, project: JsonObject, from: string,
  input: ReturnType<typeof currentDirectionSource>, snapshots: Map<string, Buffer>): void {
  const root = outputRoot('direction');
  const model = (input.authoredScene.rig as { model: { sha256: string } }).model;
  const inventory = new Map([COMPOSE_RUN_PATH, COMPOSE_CHECK_PATH, COMPOSE_MODEL_PATH, 'scene.json'].map(path =>
    [`${root}/${path}`, sha256(sceneBytes(dir, `${from}/${path}`, 'DIRECTION_COMPOSE_RUN', snapshots))]));
  const { sceneReport } = readComposedTake(dir, project, from, root,
    { ...input, canvas: input.chosen.canvas }, model.sha256, inventory, snapshots);
  if (hasKeyedCamera(input.scene) !== (sceneReport.spec === COMPOSE_CAMERA_REPORT_SPEC)) {
    directionFail('DIRECTION_COMPOSE_RUN_SCENE', `${from}/scene.json`,
      'retain the Parts scene report for the exact selected camera scene and compose again');
  }
}

export function postRebuildWarning(rebuild: PostRebuild): Finding | undefined {
  const summaries = [...rebuild.choices].flatMap(([id, choice]) => {
    if (choice.reask || !choice.basis) return [];
    const status = id === 'post_timing' || rebuild.green ? 'carried' : 'carried pending compose';
    return [`${id} ${status} (${choice.basis})`];
  });
  if (!summaries.length) return;
  const reasking = [...rebuild.choices.values()].some(choice => choice.reask);
  const remedy = rebuild.green ? 'Record the verified direction.'
    : reasking ? 'Complete the re-asks before composing direction.'
      : `Prepare the current motion and stage and compose the direction to verify the pending answers. ${POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE}`;
  return { code: 'POST_REBUILD_ANSWERS_CARRIED', path: 'interview.post',
    message: `interview.post: After the rig rebuild, ${summaries.join(', ')}. ${remedy}` };
}
