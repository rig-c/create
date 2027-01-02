import { resolve } from 'node:path';
import { ADOPTED_COMPOSE_BUILD } from './adopted-compose.ts';
import { cameraBindingFinding, cameraChoiceId, hasKeyedCamera } from './camera-choice.ts';
import { isObject, type Item } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { PROJECT_SCHEMA } from './check-project-record.ts';
import { compositionModelIdleDuration, declaredCompositionDuration, pendingInterviewOptions } from './choices.ts';
import { readComposeValue, type ComposeValueSpec } from './compose-value.ts';
import { fixedCompositionScene } from './composition-scene.ts';
import { assertCurrentDirectionPlanAnswers, CURRENT_DIRECTION_PATH, prepareCurrentDirection } from './current-direction.ts';
import { directionSpecBytes, writeDirectionSpecs } from './direction-spec-write.ts';
import { directionFail, directionHash, directionJson, objects } from './direction.ts';
import type { CommandResult } from './command-result.ts';
import { matchesOwnerChatQuote, ownerChatAuthorityFinding } from './owner-chat.ts';
import { commitProjectStep } from './project-step-commit.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { resolveAnswerValue } from './scene-authority.ts';
import { CURRENT_SCENE_PATH, CURRENT_SCENE_SPEC, currentSceneRig, sceneBinding, sceneBytes, sceneFail } from './scene.ts';
import { boundPathExclusion } from './structure.ts';
import type { JsonObject } from './templates.ts';

export const FROM_COMPOSITION_USAGE = 'scene write --from-composition [--canvas-clip] [<dir>]';
const QUESTION = 'post_composition';
const CODE = 'DIRECTION_COMPOSE_CITATION';
const retainedPath = (kind: 'scene' | 'intent', bytes: Buffer) => `specs/direction/composition-${directionHash(bytes)}.${kind}.json`;
export const isGeneratedCompositionScene = (path: string) => /^specs\/direction\/composition-[a-f0-9]{64}\.scene\.json$/.test(path);
export const PARTS_SCENE_PATH = 'specs/direction/compose-scene.json';

function pickedAnswer(item: Item | undefined): JsonObject | undefined {
  if (item?.state.state === 'user' && !pendingInterviewOptions(item)) {
    const answer = item.state.answer;
    if (isObject(answer.choice) && objects(answer.choice.picks).some(pick => pick.ask === QUESTION && !('other_text' in pick))) {
      return answer;
    }
  }
}

/** A historical choice can still use the existing manual writers. */
export function canWriteFromComposition(item: Item | undefined): boolean {
  const answer = pickedAnswer(item);
  return typeof answer?.owner_words === 'string' && matchesOwnerChatQuote(answer, answer.owner_words);
}

function composeCharacterBuild(project: JsonObject): string {
  const current = isObject(project.current) ? project.current : {};
  const { parts, rig } = current;
  if (isObject(rig) && isObject(rig.adopted)) return ADOPTED_COMPOSE_BUILD;
  if (!isObject(parts) || !isObject(rig) || typeof parts.files_sha256 !== 'string' || typeof rig.files_sha256 !== 'string') {
    directionFail('DIRECTION_COMPOSE_RUN_RIG', 'project.json.current', 'record current Parts and rig before preparing the compose scene');
  }
  // A rebuild uses a fresh staging tree and keeps the prior producer inputs intact.
  const build = directionHash(Buffer.from(JSON.stringify([parts.files_sha256, rig.files_sha256])));
  return `outputs/compose-character-${build}`;
}

export function deriveFixedCompositionScene(dir: string, project: JsonObject, value: ComposeValueSpec,
  modelPath: string, canvasClip: boolean, snapshots?: Map<string, Buffer>) {
  const duration = declaredCompositionDuration(value)
    ?? compositionModelIdleDuration(directionJson(sceneBytes(dir, modelPath, 'DIRECTION_COMPOSE_DURATION', snapshots), modelPath));
  if (typeof duration !== 'number') directionFail('DIRECTION_COMPOSE_DURATION', modelPath, 'restore a current model with a positive idle duration');
  const bytes = directionSpecBytes(fixedCompositionScene(PARTS_SCENE_PATH, value, composeCharacterBuild(project), duration, canvasClip));
  return { bytes, duration };
}

export function writeFromComposition(args: string[], now: number, beforeCommit?: () => void): CommandResult {
  const roots = args.filter(arg => !arg.startsWith('-'));
  const flags = args.filter(arg => arg.startsWith('-'));
  if (roots.length > 1 || flags.length > 1 || flags.some(flag => flag !== '--canvas-clip')) {
    refuse('SCENE_MALFORMED', `scene: use ${FROM_COMPOSITION_USAGE}`, USAGE_EXIT);
  }
  const dir = resolve(roots[0] ?? process.cwd());
  const canvasClip = flags.includes('--canvas-clip');
  let sourcePath: string;
  let intentPath: string;
  const boundHashes = new Map<string, string>();
  const stderr = writeDirectionSpecs(dir, CURRENT_SCENE_PATH, 'DIRECTION_SOURCE_CHANGED', snapshots => {
    const project = directionJson(sceneBytes(dir, 'project.json', 'DIRECTION_SOURCE_CHANGED', snapshots), 'project.json');
    if (project.schema !== PROJECT_SCHEMA) directionFail('SCENE_MALFORMED', 'project.json.schema', `expected ${PROJECT_SCHEMA}`);
    const item = collectItems(project, { collection: loadCollection(dir, project) })
      .find(row => row.kind === 'post' && row.id === QUESTION);
    const answer = pickedAnswer(item);
    if (!item || !answer) {
      directionFail(CODE, item?.path ?? 'project.json.interview.post', 'finish the current post_composition option pick with rig-create interview-answer --owner-chat and rerun next');
    }
    const words = answer.owner_words;
    const authority = ownerChatAuthorityFinding(answer, item.path, words);
    if (authority) refuse(authority.code, authority.message);
    if (typeof words !== 'string') refuse('OWNER_CHAT_INVALID', `${item.path}.owner_words: relay the exact owner words with interview-answer --owner-chat`);
    const citation = { guide: QUESTION, asks: [QUESTION], quote: words };
    const selected = resolveAnswerValue(dir, item.path, answer, citation, snapshots);
    if (!isObject(selected.value) || selected.value.compose === undefined) {
      directionFail(CODE, selected.valuePath, 'register a composition option and relay the owner pick with interview-answer --owner-chat');
    }
    const value = readComposeValue(selected.value.compose, `${selected.valuePath}.compose`);
    assertCurrentDirectionPlanAnswers(dir, project);
    const { rig, stage } = currentSceneRig(dir, project, snapshots);
    let composed: Buffer | undefined;
    let duration: unknown;
    let sha256: string;
    if (sceneBinding(value.camera_scene)) {
      if (canvasClip) directionFail('SCENE_CAMERA_CHOICE_MISMATCH', String(value.camera_scene.path),
        'use the bound camera scene exactly as shown and omit --canvas-clip');
      sourcePath = String(value.camera_scene.path);
      if ([CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH].includes(sourcePath)) {
        sceneFail('SCENE_MALFORMED', sourcePath, 'retain the keyed camera input at a separate path and bind it in a fresh option set');
      }
      const bytes = sceneBytes(dir, sourcePath, 'INTERVIEW_CAMERA_SCENE_INVALID', snapshots);
      sha256 = directionHash(bytes);
      const scene = directionJson(bytes, sourcePath);
      const problem = cameraBindingFinding({ path: sourcePath, sha256 }, hasKeyedCamera(scene), cameraChoiceId(answer), value.camera_scene);
      if (problem) throw problem;
      const idle = isObject(scene.animations) && isObject(scene.animations.idle) ? scene.animations.idle : undefined;
      if (idle?.loop === false) directionFail('DIRECTION_COMPOSE_LOOP', `${sourcePath}.animations.idle.loop`,
        'current direction needs a looping take; register a looping composition and relay its pick');
      duration = idle?.duration;
    } else {
      const modelPath = String((rig.model as JsonObject).path);
      ({ bytes: composed, duration } = deriveFixedCompositionScene(dir, project, value, modelPath, canvasClip, snapshots));
      sha256 = directionHash(composed);
      sourcePath = retainedPath('scene', composed);
    }
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) {
      directionFail('DIRECTION_COMPOSE_DURATION', `${sourcePath}.animations.idle.duration`, 'use the positive idle duration shown in the picked take');
    }
    const sealed = directionSpecBytes({ schema: CURRENT_SCENE_SPEC, rig, frame: { space: 'rig-world-y-up', stage },
      compose: { path: sourcePath, sha256 } });
    const intent = { take: { duration, loop: true }, citations: { composition: citation } };
    const intentBytes = directionSpecBytes(intent);
    intentPath = retainedPath('intent', intentBytes);
    const doc = prepareCurrentDirection(dir, project, intent, snapshots, now, { sealed, ...(composed ? { compose: composed } : {}) });
    const files = [
      ...(composed ? [{ path: sourcePath, bytes: composed, immutable: true }] : []),
      { path: intentPath, bytes: intentBytes, immutable: true },
      { path: CURRENT_SCENE_PATH, bytes: sealed },
      { path: CURRENT_DIRECTION_PATH, bytes: directionSpecBytes(doc) },
    ];
    for (const path of [sourcePath, ...files.map(file => file.path)]) {
      const exclusion = boundPathExclusion(dir, path);
      if (exclusion) sceneFail('DIRECTION_SOURCE_CHANGED', path, `path is excluded by ${exclusion}; retain the scene and intent inside the project`);
    }
    boundHashes.set(sourcePath, sha256);
    for (const file of files) boundHashes.set(file.path, directionHash(file.bytes));
    return files;
  }, originals => {
    // The exact set includes the sealed scene, intent and Parts input, with no project.json mutation.
    return commitProjectStep(dir, 'direction', ['scene', 'write', '--from-composition', ...flags].join(' '),
      CURRENT_DIRECTION_PATH, undefined, [], { exactPaths: [...boundHashes.keys()], boundHashes, originals });
  }, beforeCommit);
  return { stdout: `scene: sealed ${sourcePath!} and ${intentPath!}; run rig-create next for compose and record`, exit: 0,
    ...(stderr ? { stderr } : {}) };
}
