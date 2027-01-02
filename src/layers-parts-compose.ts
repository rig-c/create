import { POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE, verifyPostRebuildCompose, type PostRebuild } from './post-rebuild.ts';
import { isGeneratedCompositionScene } from './composition-writer.ts';
import { existsSync } from './check-reads.ts';
import { currentRigPhysicsConstraintCount, outputRoot } from './current.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH } from './motion-loop-seam.ts';
import { boundComposeSeamFps, COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, type currentDirectionSource, DIRECTION_MOTION_SEAMS_SINCE, missingComposeRunFinding, missingDirectionMotionSeamsError, readComposedMotionSeams } from './current-direction.ts';
import { composeBuildDestinationProblem, currentComposeBuildMatches, recordedComposePlacement } from './scene-stage-compose.ts';
import { readComposeRun, type CompositionChoiceRef } from './direction-compose.ts';
import { directionLoopSeamFindings } from './direction-loop-seam.ts';
import { MOTION_SEAMS_REQUEST_SPEC } from './direction-motion-seams.ts';
import { join, relative, resolve, sep } from 'node:path';
import type { Item } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import type { JsonObject } from './templates.ts';
import { hasKeyedCamera } from './camera-choice.ts';
import { sceneBytes, SceneError } from './scene.ts';
import { DirectionError } from './direction.ts';
import type { NextMove } from './next-report.ts';
import { stagedSeamInventory } from './next-composition-evidence.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { MOTION_LOOP_SEAM_STARTING_BUDGET, stagingFileAllowed, type PostStaging } from './layers-parts-staging.ts';

const COMPOSE_MOTION_SEAMS_REQUIREMENTS = 'specs/direction/requirements.json';

function stagedGeneratedCompositionRun({ dir, from, retouchPathExists }: PostStaging, snapshots: Map<string, Buffer>): boolean {
  const path = `${from}/${COMPOSE_RUN_PATH}`;
  if (!retouchPathExists(dir, path)) return false;
  const bytes = sceneBytes(dir, path, 'DIRECTION_COMPOSE_RUN', snapshots);
  const run = readComposeRun(bytes, path);
  // The schema reader accepts parsed JSON. Check the original bytes before
  // using a replacement character or a last-wins scene path to select a move.
  try { checkNoDuplicateKeys(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch {
    throw new DirectionError('DIRECTION_COMPOSE_RUN', path, 'expected UTF-8 JSON with unique keys', 'compose again into a fresh output');
  }
  return isGeneratedCompositionScene(relative(dir, resolve(dir, run.scene.path)).split(sep).join('/'));
}

export type EmptyPlacementMove = (dir: string, item: Item, placement: NonNullable<ReturnType<typeof recordedComposePlacement>>,
  canvas?: { width: number; height: number }, choice?: CompositionChoiceRef) => NextMove;

interface ComposePlan {
  input: ReturnType<typeof currentDirectionSource>;
  snapshots: Map<string, Buffer>;
  exactChat: boolean;
  postItem?: Item;
  picked?: CompositionChoiceRef;
  compositionWriter: string;
  directionRecord?: NextMove;
  rebuild?: PostRebuild;
  isFixed: () => boolean;
  clipPlacement: (placement: NonNullable<ReturnType<typeof recordedComposePlacement>>) => NextMove | undefined;
  emptyPlacementMove: EmptyPlacementMove;
}

export function composeMove(staging: PostStaging, project: JsonObject, now: number, plan: ComposePlan): NextMove | undefined {
  const { dir, from, root, field, seam, seamProblem, flags, preserveStaging, inProject, record, retouchPathExists } = staging;
  const { input, snapshots, exactChat, postItem, picked, compositionWriter, directionRecord, rebuild, emptyPlacementMove } = plan;
  const stage = `rig-create scene stage-compose ${shellWord(dir)} --compose-scene ${shellWord(input.source.path)}`;
  let compose = `rig-parts compose --scene ${shellWord(input.source.path)} --out ${shellWord(from)}${flags}`;
  const frames = (input.authoredScene.rig as { animation: { frames: { path: string; sha256: string } } }).animation.frames;
  const requireMotionSeams = now >= Date.parse(DIRECTION_MOTION_SEAMS_SINCE);
  const composed = [COMPOSE_RUN_PATH, COMPOSE_CHECK_PATH].every(path => existsSync(join(dir, from, path)));
  const generatedScene = isGeneratedCompositionScene(input.source.path);
  const clip = generatedScene && input.character.canvas_clip !== true && plan.isFixed()
    ? ` If Parts reports SCENE_CHARACTER_INSIDE_CANVAS for a candidate shown with clipping, run ${compositionWriter} --canvas-clip and then next.` : '';
  let stagedGeneratedRun: boolean;
  try { stagedGeneratedRun = stagedGeneratedCompositionRun(staging, snapshots); }
  catch (error) {
    if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
    return preserveStaging(`${error.code}: ${error.message}.`, clip);
  }
  const verifyStaging = rebuild || exactChat || generatedScene || stagedGeneratedRun;
  if (rebuild && !composed && retouchPathExists(dir, from)) {
    return preserveStaging(`DIRECTION_COMPOSE_RUN: ${from} has no complete compose receipt. ${POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE}`, clip);
  }
  if (composed) {
    if (verifyStaging) {
      try { verifyPostRebuildCompose(dir, project, from, input, snapshots); }
      catch (error) {
        if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
        return preserveStaging(`${error.code}: ${error.message}.`, clip);
      }
    }
    if (seam) {
      const inventory = stagedSeamInventory(dir, root, from, 'direction');
      const path = `${root}/${COMPOSE_CHECK_PATH}`;
      const [problem] = directionLoopSeamFindings(dir, seam, inventory, from, { path, sha256: inventory.get(path) ?? null }, input.takeDuration);
      if (problem) return preserveStaging(`${problem.code}: ${problem.message}.`, clip);
    }
    try {
      const motionSeams = readComposedMotionSeams(dir, from, root, frames, input.takeDuration, undefined, snapshots);
      if (requireMotionSeams && !motionSeams) throw missingDirectionMotionSeamsError();
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return preserveStaging(`${error.code}: ${error.message}.`, clip);
    }
  } else {
    const composeFailure = missingComposeRunFinding(dir, from);
    if (composeFailure) return {
      role: 'producer', field, awaits: field, command: null,
      act: `${composeFailure.code}: ${composeFailure.message}. Preserve ${from} by moving the whole tree to an unused path before composing again.${clip}`,
    };
    if (retouchPathExists(dir, from) && (seam || verifyStaging)) {
      return preserveStaging(`Inspect the incomplete compose output and the Parts diagnostics for ${from}.`, clip);
    }
  }
  let cachedPlacement: ReturnType<typeof recordedComposePlacement>;
  let placementRead = false;
  const scenePlacement = () => {
    if (!placementRead) {
      placementRead = true;
      cachedPlacement = !input.chosen.camera_scene && !hasKeyedCamera(input.scene)
        ? recordedComposePlacement(dir, project, input.scene)
        : undefined;
    }
    return cachedPlacement;
  };
  const buildReady = currentComposeBuildMatches(dir, project, input.build);
  if (!buildReady) {
    const problem = input.build === outputRoot('rig')
      ? `The character build at ${input.build} lacks the verified Parts compose layout`
      : composeBuildDestinationProblem(project, input.build);
    if (problem) {
      return { role: 'agent', field, awaits: field, command: null,
        act: `${problem}. Set characters[0].build in ${input.source.path} to a separate in-project staging folder, reseal the scene and direction specs, then run ${stage}.${clip}` };
    }
    if (!composed && postItem && scenePlacement()?.clip === 'empty') {
      return emptyPlacementMove(dir, postItem, scenePlacement()!, input.chosen.canvas, input.pickedChoice ?? picked);
    }
    if (!exactChat || composed) {
      return { role: 'agent', field, awaits: field, command: stage,
        act: `Verify and stage the recorded Parts and rig files at ${input.build}. If the build holds different bytes, preserve it at an unused path, then stage again.${clip}` };
    }
  }
  if (composed) {
    if (rebuild) rebuild.green = true;
    return directionRecord ?? record();
  }
  const placement = scenePlacement();
  if (placement?.clip === 'empty' && postItem) {
    return emptyPlacementMove(dir, postItem, placement, input.chosen.canvas, input.pickedChoice ?? picked);
  }
  if (clip && exactChat && input.timing === undefined && placement?.clip === 'ok') {
    return plan.clipPlacement(placement);
  }
  // currentDirectionSource has already validated that the take loops.
  const seamGuidance = !rebuild && !seam && !seamProblem && (currentRigPhysicsConstraintCount(dir, project) ?? 0) > 0
    ? ' For standalone rig loop images, use rig-parts build --loop --lead-in <periods> to warm up physics. Fill <periods> with a positive whole number of idle cycles, such as 3. See rig-parts build --help.'
      + ` To judge the physics-on seam of this composed take, optionally declare channel_delta, pixels_above and warmup_cap in ${MOTION_LOOP_SEAM_POLICY_PATH}.`
      + ` ${MOTION_LOOP_SEAM_STARTING_BUDGET}`
      + ' A positive warmup_cap lets compose try lead-in periods.'
      + ' If you declare a budget, run next again and follow its moves for the compose command with --loop-seam-bar and --loop-seam-cap.'
      + ' Without measured seam evidence, the physics-on seam is unmeasured. If the plan promises seamless looping, declare the budget and verify the measured result meets it before claiming the take loops seamlessly.'
    : '';
  let motionSeamsNote = '';
  if (requireMotionSeams) {
    try {
      const fps = boundComposeSeamFps(dir, frames, snapshots);
      const requirements = retouchPathExists(dir, COMPOSE_MOTION_SEAMS_REQUIREMENTS) ? COMPOSE_MOTION_SEAMS_REQUIREMENTS : undefined;
      if (requirements) sceneBytes(dir, requirements, 'DIRECTION_MOTION_SEAMS_BINDING');
      const requestPath = `${from}.motion-seams-request.json`;
      if (!stagingFileAllowed(dir, requestPath)) {
        throw new DirectionError('DIRECTION_MOTION_SEAMS_BINDING', requestPath,
          'expected a regular request file without symlinks', 'preserve the existing entry at an unused path and run next again');
      }
      const request = shellWord(requestPath);
      const json = JSON.stringify({ spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps });
      const requirementFlag = requirements ? ` --requirements ${shellWord(requirements)}` : '';
      const verify = `rig-parts compose --verify-motion-seams ${shellWord(from)} --motion-seams ${request}`;
      const verifiedSkip = '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$';
      // Leave stderr live. The sentinel keeps command substitution from stripping stdout's trailing newlines.
      // Catch verifier failures inside the substitution so sh -e cannot skip the sentinel.
      // Leave the assignment unquoted so the project command renderer can qualify the nested Parts tool.
      const verifyCommand = `(status=0; receipt=$(${verify} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
        + 'receipt=${receipt%.}; printf \'%s\' "$receipt"; '
        + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '${verifiedSkip}'; printf .)" ]; then exit 0; fi; exit "$status")`;
      compose = `printf '%s\\n' ${shellWord(json)} > ${request} && ${compose}${requirementFlag} --motion-seams ${request} && ${verifyCommand}`;
      motionSeamsNote = ` Verify the composed idle at ${fps} fps. After a bound PASS or verified SKIP, run next to get the record command. A verified SKIP records the reason as unmeasured. If the command fails, inspect the Parts diagnostics before recording.`;
    } catch (error) {
      if (!(error instanceof DirectionError || error instanceof SceneError)) throw error;
      return { role: 'producer', field, awaits: field, command: null, act: `${error.code}: ${error.message}.` };
    }
  }
  return { role: 'producer', field: 'current.direction', awaits: 'current.direction',
    command: inProject(!buildReady ? `${stage} && ${compose}` : compose),
    act: rebuild
      ? `Compose the scene bound by the direction spec. After Parts succeeds, run next to verify the receipt and get the record command. ${POST_REBUILD_COMPOSE_REFUSAL_GUIDANCE}${clip}${motionSeamsNote}`
      : `Compose the scene bound by the direction spec${requireMotionSeams ? '.' : ', then record the staged direction.'} To restage the character build, run ${stage}.${clip}${seamGuidance}${motionSeamsNote}` };
}
