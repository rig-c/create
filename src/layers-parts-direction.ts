import type { PostRebuild } from './post-rebuild.ts';
import { deriveFixedCompositionScene, isGeneratedCompositionScene, PARTS_SCENE_PATH } from './composition-writer.ts';
import { isDeepStrictEqual as equal } from 'node:util';
import { existsSync } from './check-reads.ts';
import { currentRigFileBinding } from './current.ts';
import { ADOPTED_COMPOSE_BUILD, adoptedComposeBuildMatches } from './adopted-compose.ts';
import { composeValueMismatch, CURRENT_DIRECTION_PATH, currentDirectionSource, readComposeSceneInputs } from './current-direction.ts';
import { recordedComposePlacement } from './scene-stage-compose.ts';
import { currentCompositionChoice, formatCompositionChoiceRef, refuseComposeChoiceMismatch } from './direction-compose.ts';
import { join, posix } from 'node:path';
import { isObject } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { shellWord } from './job-acts.ts';
import type { JsonObject } from './templates.ts';
import { currentCameraChoice } from './camera-choice.ts';
import { CURRENT_SCENE_PATH, partsSceneBuildPath, sceneBinding, sceneBytes, SceneError, validateCurrentScene } from './scene.ts';
import { DirectionError, directionJson } from './direction.ts';
import type { NextMove } from './next-report.ts';
import { compositionSceneVariant } from './next-composition-evidence.ts';
import type { PostStaging } from './layers-parts-staging.ts';
import { canOfferCompositionWriter, COMPOSITION_ONLY_DIRECTION, DIRECTION_INTENT_PATH, directionIntentCommand, type TiledDirectionIntent } from './layers-parts-intent.ts';
import { composeMove, type EmptyPlacementMove } from './layers-parts-compose.ts';

export function directionMove(staging: PostStaging, project: JsonObject, now: number, emptyPlacementMove: EmptyPlacementMove,
  directionRecord?: NextMove, adoptedBuild = false, tiledIntent?: TiledDirectionIntent, rebuild?: PostRebuild): NextMove | undefined {
  const { dir, field, retouchPathExists, record } = staging;
  if (!isObject(project.current) || !isObject(project.current.motion)) return;
  const compChoice = currentCompositionChoice(dir, project);
  const choiceNote = formatCompositionChoiceRef(compChoice?.picked);
  const postItem = collectItems(project, { collection: loadCollection(dir, project) })
    .find(item => item.kind === 'post' && item.id === 'post_composition');
  const compositionWriter = `rig-create scene write ${shellWord(dir)} --from-composition`;
  const derivableChoice = canOfferCompositionWriter(project, postItem, rebuild) ? compChoice?.compose : undefined;
  const manualIntent = existsSync(join(dir, DIRECTION_INTENT_PATH));
  let pickedScene: JsonObject | undefined;
  let sealedCompose: JsonObject | undefined;
  let sealedComposePath: string | undefined;
  const sceneVariant = (resealingRebuiltRig = false) => derivableChoice
    && (!sealedCompose && !retouchPathExists(dir, PARTS_SCENE_PATH) ? 'absent'
      : compositionSceneVariant(dir, project, derivableChoice, sealedCompose, resealingRebuiltRig));
  const pickedPlacement = () => {
    if (!derivableChoice || derivableChoice.camera_scene) return undefined;
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) return undefined;
    try {
      const { bytes } = deriveFixedCompositionScene(dir, project, derivableChoice, model.path, false);
      return recordedComposePlacement(dir, project, directionJson(bytes, PARTS_SCENE_PATH));
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return undefined;
    }
  };
  const fromComposition = (
    variant: ReturnType<typeof sceneVariant>,
    knownPlacement?: ReturnType<typeof recordedComposePlacement>,
  ): NextMove | undefined => {
    if (!variant || variant === 'diverged' || (manualIntent && !(sealedComposePath && isGeneratedCompositionScene(sealedComposePath)))) return;
    const placement = knownPlacement ?? (variant === 'keyed' ? undefined : pickedPlacement());
    if (placement?.clip === 'empty') return postItem
      ? emptyPlacementMove(dir, postItem, placement, derivableChoice?.canvas, compChoice?.picked) : undefined;
    const clip = variant === 'clip' || ((variant === 'absent' || variant === 'fixed') && placement?.clip === 'ok');
    return {
      role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: clip ? `${compositionWriter} --canvas-clip` : compositionWriter,
      act: `Seal the Parts scene and direction from the recorded owner pick${choiceNote}. Then run next for the Parts compose command.`,
    };
  };
  try {
    const binding = currentCameraChoice(dir, project)?.binding;
    if (sceneBinding(binding)) pickedScene = binding;
    const scene = directionJson(sceneBytes(dir, CURRENT_SCENE_PATH, 'SCENE_FILE_CHANGED'), CURRENT_SCENE_PATH);
    if (sceneBinding(scene.compose)) {
      sealedCompose = scene.compose;
      sealedComposePath = String(sealedCompose.path);
    }
    validateCurrentScene(dir, project, scene);
    if (!sealedCompose || !sealedComposePath) throw new SceneError('SCENE_MALFORMED', CURRENT_SCENE_PATH, 'expected a Parts compose scene');
    const path = sealedComposePath;
    const source = directionJson(sceneBytes(dir, path, 'SCENE_FILE_CHANGED'), path);
    if (pickedScene && !equal(sealedCompose, pickedScene)) {
      throw new SceneError('SCENE_CAMERA_CHOICE_MISMATCH', path, 'scene write must bind the current camera choice');
    }
    if (tiledIntent) {
      const idle = isObject(source.animations) ? source.animations.idle : undefined;
      if (!isObject(idle) || idle.duration !== tiledIntent.duration) {
        throw new SceneError('SCENE_MALFORMED', path, 'seal a Parts scene with the cited tiled idle duration');
      }
    }
    if (adoptedBuild) {
      if (partsSceneBuildPath(path, source) === ADOPTED_COMPOSE_BUILD && !adoptedComposeBuildMatches(dir, project)) {
        throw new SceneError('SCENE_MALFORMED', path, 'the Parts scene needs a verified adopted character build');
      }
    }
    if (compChoice?.compose) {
      const inputs = readComposeSceneInputs(dir, project, { path, sha256: String(sealedCompose.sha256) }, source, new Map());
      const mismatch = composeValueMismatch(compChoice.compose, source, inputs.character, inputs.idle, inputs.registered);
      if (mismatch) refuseComposeChoiceMismatch(path, mismatch, compChoice.picked);
    }
  } catch (error) {
    if (!(error instanceof SceneError || error instanceof DirectionError)) throw error;
    const resealingRebuiltRig = rebuild?.choices.has('post_composition') === true && !manualIntent
      && !retouchPathExists(dir, PARTS_SCENE_PATH) && error instanceof SceneError
      && (error.path === 'scene.rig.model' || error.path === 'scene.rig.animation');
    const variant = sceneVariant(resealingRebuiltRig);
    const automatic = fromComposition(variant);
    if (automatic) return automatic;
    if (adoptedBuild && !adoptedComposeBuildMatches(dir, project)) {
      return { role: 'agent', field, awaits: field, command: `rig-create scene stage-adopted ${shellWord(dir)}`,
        act: `Reuse the verified adopted rig and motion. Stage the retained Parts build at ${ADOPTED_COMPOSE_BUILD}, then run next for scene write.` };
    }
    if ((error instanceof DirectionError && error.code === 'DIRECTION_COMPOSE_CHOICE_MISMATCH')
      || (variant === 'diverged' && sealedComposePath && !pickedScene)) {
      const retained = variant === 'diverged' && sealedComposePath && isGeneratedCompositionScene(sealedComposePath) ? sealedComposePath : undefined;
      const targetPath = pickedScene ? String(pickedScene.path) : retained ? PARTS_SCENE_PATH : sealedComposePath ?? PARTS_SCENE_PATH;
      const repair = retained && !pickedScene
        ? `Retain ${retained}. Prepare ${targetPath} with the current pick, then reseal it against the recorded rig and motion. Use ${DIRECTION_INTENT_PATH} to write the direction spec.`
        : 'Reseal the edited Parts scene against the recorded rig and motion.';
      return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
        command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(targetPath)}`,
        act: `${error.code}: ${error.message}. ${repair}` };
    }
    if (pickedScene) return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(String(pickedScene.path))}`,
      act: `Seal the retained Parts scene shown with the selected camera${choiceNote}.` };
    const buildHint = adoptedBuild
      ? ` Set characters[0].build to ${posix.relative(posix.dirname(PARTS_SCENE_PATH), ADOPTED_COMPOSE_BUILD)} to use the staged adopted build.`
      : ' Point characters[0].build at a separate in-project folder (such as ../../derived/compose-character) containing the recorded Parts tree from outputs/parts/rig/ without run records (parts.json, any declared painting_in_rig.png and parts/*), rig/rig.json, rig/motion.json, rig/images/* and check/check.json (or let rig-create scene stage-compose stage it).';
    return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
      command: `rig-create scene write ${shellWord(dir)} --compose-scene ${PARTS_SCENE_PATH}`,
      act: variant === 'diverged'
        ? `Keep the staged Parts scene at ${PARTS_SCENE_PATH}. Align its scene fields with the recorded pick${choiceNote}, then reseal it against the recorded rig and motion. Use ${DIRECTION_INTENT_PATH} to write the direction spec.`
        : `Author the Parts scene from the owner's composition choice${choiceNote}. Resolve build and plate image paths relative to the Parts scene file.${buildHint} Then seal it against the recorded rig and motion.` };
  }

  let input: ReturnType<typeof currentDirectionSource>;
  let exactChat = false;
  const snapshots = new Map<string, Buffer>();
  try {
    const document = directionJson(sceneBytes(dir, CURRENT_DIRECTION_PATH, 'DIRECTION_SOURCE_CHANGED', snapshots), CURRENT_DIRECTION_PATH);
    if (rebuild?.compositionOnly && isObject(document.citations)
      && ('camera' in document.citations || 'timing' in document.citations)) {
      throw new DirectionError('DIRECTION_CITATION', 'direction.citations', COMPOSITION_ONLY_DIRECTION);
    }
    input = currentDirectionSource(dir, project, document, snapshots, now);
    const citation = isObject(document.citations) ? document.citations.composition : undefined;
    // A registered relay stores the owner's words as its verbatim, so a hand-written
    // direction quotes them too. Writer output is a scene derived from the pick without
    // a hand-written intent beside it, as for fromComposition.
    exactChat = derivableChoice !== undefined && isObject(citation) && citation.quote === compChoice?.answer.owner_words
      && sceneVariant() !== 'diverged'
      && (!manualIntent || (sealedComposePath !== undefined && isGeneratedCompositionScene(sealedComposePath)));
  } catch (error) {
    if (!(error instanceof SceneError || error instanceof DirectionError)) throw error;
    const variant = sceneVariant();
    const automatic = fromComposition(variant);
    if (automatic) return automatic;
    if (variant !== 'diverged' && error instanceof DirectionError && error.code === 'DIRECTION_COMPOSE_CHOICE_MISMATCH') {
      const targetPath = pickedScene ? String(pickedScene.path) : sealedComposePath ?? PARTS_SCENE_PATH;
      return { role: 'agent', field: CURRENT_SCENE_PATH, awaits: CURRENT_SCENE_PATH,
        command: `rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(targetPath)}`,
        act: `${error.code}: ${error.message}. Reseal the edited Parts scene against the recorded rig and motion.` };
    }
    const citationGuidance = rebuild && !rebuild.compositionOnly
      ? 'Reuse the validated camera, timing and composition citations for the looping take, then seal the direction spec.'
      : COMPOSITION_ONLY_DIRECTION;
    const manualRepair = variant === 'diverged'
      ? `${error.code}: ${error.message}. Keep the authored Parts scene. If you edit the scene, reseal it with rig-create scene write ${shellWord(dir)} --compose-scene ${shellWord(sealedComposePath ?? PARTS_SCENE_PATH)}. Prepare ${DIRECTION_INTENT_PATH} and write the direction spec. After compose succeeds, run ${directionRecord?.command ?? record().command}.`
      : '';
    return { role: 'agent', field: CURRENT_DIRECTION_PATH, awaits: CURRENT_DIRECTION_PATH,
      command: directionIntentCommand(dir),
      act: [manualRepair, tiledIntent?.repair, citationGuidance].filter(Boolean).join(' ') };
  }

  return composeMove(staging, project, now, {
    input, snapshots, exactChat, postItem, picked: compChoice?.picked, compositionWriter, directionRecord, rebuild,
    isFixed: () => sceneVariant() === 'fixed',
    clipPlacement: placement => fromComposition('clip', placement),
    emptyPlacementMove,
  });
}
