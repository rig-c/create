import type { Amendment } from './amend.ts';
import { hasKeyedCamera, validateCameraSceneBinding } from './camera-choice.ts';
import { isCurrentPathProject, isObject, type CheckReport, type Finding, type Item } from './check.ts';
import { ChoiceError, currentRigOptionContext, optionFile, pendingInterviewOptions, postOptionRigWasReplaced, sameChoiceValue, selection, validateContext } from './choices.ts';
import { ComposeValueError, readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { composeTilesIdle, composeWindDeclaration, readComposeWindResult } from './compose-wind.ts';
import { outputRoot, sha256 } from './current.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, readComposedTake, type currentDirectionSource } from './current-direction.ts';
import { COMPOSE_CAMERA_REPORT_SPEC } from './direction-compose.ts';
import { COMPOSE_MODEL_PATH } from './direction-loop-seam.ts';
import { directionFail } from './direction.ts';
import { OWNER_CHAT_SOURCE } from './owner-chat.ts';
import { postChoicePredatesAmendment, rebuiltTimingBasis, recordedPostChoice } from './post-timing.ts';
import { sceneBytes } from './scene.ts';
import { PAUSED_STAGE, stageIndex } from './stages.ts';
import { sorted } from './step-hash.ts';
import { SECTIONLESS_POST_ITEMS } from './waypoints.ts';
import type { JsonObject } from './templates.ts';

type Reask = { code: string; message: string };
type RebuildChoice = { setPath: string; reask?: Reask; basis?: string };

export const POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE = 'If Parts refuses, read the failure code in the terminal, register fresh option sets for camera_depth and post_composition with interview-options, and re-answer both with the owner.';

export interface PostRebuild {
  from: string;
  choices: Map<string, RebuildChoice>;
  green: boolean;
}

function isExplicitFixedCamera(item: Item, set: JsonObject, choice: JsonObject): boolean {
  if (item.state.state !== 'user' || item.state.answer.source !== OWNER_CHAT_SOURCE
    || set.question !== item.id || !isObject(set.assembly)) return false;
  const value = recordedPostChoice(item)?.value;
  if (!sameChoiceValue(value, { camera: 'fixed', depth: false })) return false;
  try { return sameChoiceValue(value, selection(set, choice).value); }
  catch (error) {
    if (!(error instanceof ChoiceError)) throw error;
    return false; // check reports the invalid selection.
  }
}

export function activePostRebuild(dir: string, project: JsonObject, items: readonly Item[], now: number, report: CheckReport,
  motionRebuild?: { amendment: Amendment; motion: JsonObject | undefined }) {
  const outputs = isObject(project.current) ? project.current : undefined;
  const rig = isObject(outputs?.rig) ? outputs.rig : undefined;
  const direction = isObject(outputs?.direction) ? outputs.direction : undefined;
  const stale = (kind: string) => report.warnings.some(warning => warning.code === 'OUTPUT_STALE' && warning.path === `current.${kind}`);
  if (!isCurrentPathProject(project, items) || report.stage === PAUSED_STAGE
    || stageIndex(report.effective_stage ?? '') < stageIndex('post-interview')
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
  const choices = new Map<string, RebuildChoice>();
  let explicitFixedCamera = false;
  for (const item of items) {
    if (item.kind !== 'post' || !SECTIONLESS_POST_ITEMS.includes(item.id) || !('answer' in item.state)) continue;
    const choice = item.state.answer.choice;
    if (!isObject(choice) || !isObject(choice.set) || typeof choice.set.path !== 'string') continue;
    try {
      const { set } = optionFile(dir, choice.set);
      if (!postOptionRigWasReplaced(dir, project, set, live)
        && !(amendment && postChoicePredatesAmendment(item, set, amendment))) continue;
      if (item.id === 'camera_depth' && !amendment && live.kind === 'current-rig'
        && isObject(set.context) && set.context.kind === 'current-rig') {
        explicitFixedCamera = isExplicitFixedCamera(item, set, choice);
      }
    } catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
      continue; // check reports the broken option-set binding.
    }
    const row: RebuildChoice = { setPath: choice.set.path };
    choices.set(item.id, row);
    const pending = pendingInterviewOptions(item);
    if (!pending) continue;
    try {
      validateContext(dir, project, optionFile(dir, pending).set, now, true);
      row.reask = { code: 'INTERVIEW_REASK_PENDING', message: 'a fresh option set is already registered for the owner' };
    } catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
    }
  }
  if (!choices.size && !motion) return;

  const composition = items.find(item => item.id === 'post_composition');
  const timing = items.find(item => item.id === 'post_timing');
  const recorded = composition && recordedPostChoice(composition);
  const value = recorded?.value;
  const composeValue = isObject(value) ? value.compose : undefined;
  const path = recorded?.path ?? composition?.path ?? 'interview.post.items[post_composition].guide';
  let compose: ComposeValueSpec | undefined;
  const compositionChoice = choices.get('post_composition');
  try {
    compose = readComposeValue(composeValue, `${path}.compose`);
    if (compositionChoice && !compositionChoice.reask) {
      const wind = readComposeWindResult(dir, project);
      if (!wind.clips) {
        compositionChoice.reask = { code: 'INTERVIEW_OPTIONS_STALE',
          message: `${path}: ${wind.invalidMotion?.diagnostic ?? 'Parts could not read the bound rig motion for its physics-only clip names'}` };
      } else {
        compositionChoice.reask = composeWindDeclaration(value, wind.clips, path);
        compositionChoice.basis = 'the declaration shape and current Parts physics-only clip names match';
      }
    }
  } catch (error) {
    if (!(error instanceof ComposeValueError)) throw error;
    if (compositionChoice) compositionChoice.reask ??= error;
  }

  const camera = choices.get('camera_depth');
  if (camera && explicitFixedCamera && !camera.reask) {
    camera.basis = 'the retained camera value still selects a fixed view without depth';
  }
  if (camera || compositionChoice) {
    try {
      if (isObject(composeValue) && Object.hasOwn(composeValue, 'camera_scene')) {
        validateCameraSceneBinding(dir, `${path}.compose`, composeValue.camera_scene);
      }
      if (camera && !camera.reask && !explicitFixedCamera) {
        camera.basis = compose?.camera_scene
          ? `the selected camera scene ${String(compose.camera_scene.path)} matches its retained sha256`
          : 'the composition has no selected keyed camera scene binding';
      }
    } catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
      if (camera && !explicitFixedCamera) camera.reask ??= error;
      // The binding belongs to the composition pick. A new camera answer alone cannot replace it.
      if (compositionChoice) compositionChoice.reask ??= error;
    }
  }

  const timingChoice = choices.get('post_timing');
  if (timing && timingChoice && !timingChoice.reask) {
    try { timingChoice.basis = rebuiltTimingBasis(dir, project, timing, composeTilesIdle(compose)); }
    catch (error) {
      if (!(error instanceof ChoiceError)) throw error;
      timingChoice.reask = error;
    }
  }
  // Parts binds what it consumes. A separate staging path keeps output from
  // an earlier render or amendment out even when those Parts inputs match.
  const identity = motion && amendment
    ? sha256(JSON.stringify(sorted({ rig: live.target, motion, amendment: { at: amendment.at, index: amendment.index } })))
    : live.target.record_sha256;
  return { from: `${outputRoot('direction')}.next-${identity}`, choices, green: false };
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
