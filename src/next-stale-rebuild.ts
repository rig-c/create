// Fall back to recorded producer runs or instructions for rebuilding by hand.

import { basename, dirname, join } from 'node:path';
import { realpathSync } from './check-reads.ts';
import { asArray, isObject, type Finding } from './check-context.ts';
import { CURRENT_DIRECTION_PATH, DIRECTION_MOTION_SEAMS_SINCE } from './current-direction.ts';
import { MOTION_SEAMS_REQUEST_SPEC } from './direction-motion-seams.ts';
import { outputRoot, type CurrentKind } from './current.ts';
import { directionJson } from './direction.ts';
import type { NextMove } from './next-report.ts';
import { CURRENT_SCENE_PATH, CURRENT_SCENE_SPEC, partsSceneBuildPath, sceneBinding, sceneBytes } from './scene.ts';
import type { JsonObject } from './templates.ts';
import { type ShellWord, adoptedOutputPath, inDirectory, staleOutputReason } from './next-stale-output.ts';
import { recordConfig } from './next-stale-receipts.ts';
import { replayRuns } from './next-stale-replay.ts';
import { partsReplacementRebuildMove } from './next-stale-parts.ts';
import { rigInputAssemblyChanges } from './next-stale-config.ts';

function currentComposeCharacter(dir: string): { scene: string; build: string } | undefined {
  try {
    const authored = directionJson(sceneBytes(dir, CURRENT_SCENE_PATH, 'SCENE_FILE_CHANGED'), CURRENT_SCENE_PATH);
    if (authored.schema !== CURRENT_SCENE_SPEC || !sceneBinding(authored.compose)) return;
    const scene = String(authored.compose.path);
    const source = directionJson(sceneBytes(dir, scene, 'SCENE_FILE_CHANGED'), scene);
    const build = partsSceneBuildPath(scene, source);
    if (build) return { scene, build };
  } catch { /* The operator can resolve the build from the Parts scene before rebinding it. */ }
}

function directionRebuildSteps(dir: string, target: string, quote: ShellWord, now: number): string {
  const character = currentComposeCharacter(dir);
  const steps = ['Record the current rig and motion first.'];
  if (!character) {
    steps.push(`Resolve characters[0].build relative to the Parts scene referenced by ${CURRENT_SCENE_PATH} (for example, to derived/compose-character).`);
  } else if (character.build === outputRoot('rig')) {
    steps.push(`Use outputs/rig directly if it already supplies the Parts compose layout (characters[0].build in ${quote(character.scene)}). For split outputs, point characters[0].build at a separate in-project staging folder.`);
  }
  const scene = quote(character?.scene ?? '<Parts scene file>');
  const build = character && character.build !== outputRoot('rig') ? ` at ${quote(character.build)}` : '';
  steps.push(`Run rig-create scene stage-compose ${quote(dir)} --compose-scene ${scene} to verify and stage the recorded Parts and rig files${build}. Preserve any occupied staging build with different bytes at an unused path first.`);
  steps.push(`Fill <intent.json> with the project-relative path to a retained JSON file containing {take, citations}. See rig-create direction --help. Run rig-create scene write ${quote(dir)} --compose-scene ${scene}, then rig-create direction write ${quote(dir)} --file '<intent.json>'.`);
  const requireMotionSeams = now >= Date.parse(DIRECTION_MOTION_SEAMS_SINCE);
  const request = quote(`${target}.motion-seams-request.json`);
  if (requireMotionSeams) {
    steps.push(`Read the idle fps from the frame manifest sealed by the new scene. Write ${request} with spec ${MOTION_SEAMS_REQUEST_SPEC}, animation idle, and that numeric fps.`);
  }
  const seamFlag = requireMotionSeams ? ` with --motion-seams ${request}` : '';
  steps.push(`Then obtain the compose arguments from the operator and run rig-parts compose from the project root with the same Parts scene into a fresh ${target}${seamFlag}.`);
  if (requireMotionSeams) {
    steps.push(`Verify with rig-parts compose --verify-motion-seams ${quote(target)} --motion-seams ${request}. Proceed to record after a bound PASS, or when verification exits 1 and prints the "bound motion seams: SKIP" receipt with its reason, verified frame count and binding SHA-256 on stdout. For other verification failures, inspect the Parts diagnostics before recording.`);
  }
  return steps.join(' ');
}

export function rebuildMove(dir: string, kind: CurrentKind, node: JsonObject, finding: Finding, quote: ShellWord, warnings: Finding[],
  now: number, partialRigParts?: JsonObject): NextMove {
  if (kind === 'parts' && isObject(node.replacement)) return partsReplacementRebuildMove(dir, node, finding, quote);
  const field = finding.path;
  const why = staleOutputReason(kind, finding);
  const target = `${outputRoot(kind)}.next`;
  const retained = adoptedOutputPath(kind, node);
  if (retained && (kind === 'rig' || kind === 'motion')) {
    const recipe = kind === 'rig' ? 'rig build' : 'render';
    return { role: 'agent', field, awaits: field, command: null,
      act: `${why}. Retain the previous ${kind} at ${retained}. If its hashes still match, the retained output can be reused for its recorded inputs. REBUILD_ARGS_UNRECORDED: ${field}.rebuild has no verified recipe for ${target}. Obtain the ${recipe} arguments from the operator before rebuilding.` };
  }
  const stage = join(realpathSync(dir), target);
  const { runs, missing } = kind === 'direction' ? { runs: [], missing: [] } : replayRuns(dir, kind, node, stage, quote, warnings);
  const canBindWriterConfig = kind === 'parts' || kind === 'rig';
  const config = canBindWriterConfig ? recordConfig(dir, kind, node) : undefined;
  const source = kind === 'direction' ? ` --direction ${CURRENT_DIRECTION_PATH}`
    : config === undefined ? '' : ` --config ${quote(config)}`;
  const record = `rig-create record ${kind} ${quote(dir)} --from ${target}${source}`;
  const producer = runs.map(run => run.step).join(' && ');
  const staged = `${inDirectory(dirname(stage), `mkdir -- ${quote(basename(stage))}`, quote)} && ${producer}`;
  const hasBuild = kind === 'rig' && runs.some(run => run.command === 'build');
  const complete = hasBuild || (kind === 'motion' && runs.some(run => run.command === 'render'));
  // `rig-parts build` assembles from source. It cannot replay a direct dependency on the once-recorded Parts tree.
  const needsParts = hasBuild && asArray(node.built_from).some(input => isObject(input) && typeof input.path === 'string'
    && (input.path === outputRoot('parts') || input.path.startsWith(`${outputRoot('parts')}/`)));
  if (complete && !needsParts && missing.length === 0 && (!canBindWriterConfig || config !== undefined)) {
    return { role: 'producer', field, awaits: field, command: `${staged} && ${record}`,
      act: `${why}. Use the current upstream inputs. Rebuild in ${target}, then record the green output.` };
  }

  const tasks = [`${why}.`];
  if (missing.length > 0) tasks.push(`Rebuild arguments need operator review (${missing.join('; ')}).`);
  if (needsParts) tasks.push('The recorded rig-parts build assembles from source. Have the operator incorporate the current parts into the assembly inputs or supply a rig build that reads those parts before recording.');
  if (kind === 'parts') tasks.push(`Obtain the assemble and parts-check arguments from the operator and prepare green output in a fresh ${target}.`);
  else if (kind === 'rig' && !hasBuild) tasks.push(`Obtain the missing rig build arguments from the operator and build the rig into a fresh ${target} before running any recorded check or render.`);
  else if (kind === 'direction') tasks.push(directionRebuildSteps(dir, target, quote, now));
  else if (!complete) tasks.push(`Obtain the render arguments from the operator and render into a fresh ${target}.`);
  if (kind === 'rig' && !hasBuild && producer && partialRigParts
    && (config === undefined || rigInputAssemblyChanges(dir, partialRigParts, config).length === 0)) {
    tasks.push('Run the recorded producer steps once the rig is staged.');
    if (config === undefined) tasks.push(`Then run ${record} with --config set to the exact producer config.`);
    else tasks.push('The command records the checked output after the producer succeeds.');
    return { role: 'agent', field, awaits: field, command: null,
      runnable_command: config === undefined ? producer : `${producer} && ${record}`, act: tasks.join(' ') };
  }
  if (producer) tasks.push(`Recorded producer ${runs.length === 1 ? 'step' : 'steps'}: ${complete ? staged : producer}.`);
  tasks.push(canBindWriterConfig && config === undefined
    ? `After rebuilding, run ${record} with --config set to the exact producer config supplied by the operator.`
    : `After rebuilding, run ${record}.`);
  return { role: complete && !needsParts && missing.length === 0 ? 'producer' : 'agent', field, awaits: field, command: null, act: tasks.join(' ') };
}
