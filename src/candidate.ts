import { constants, copyFileSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADOPTED_COMPOSE_BUILD, adoptedComposeBuildMatches, stageAdoptedCompose } from './adopted-compose.ts';
import { hasKeyedCamera, validateCameraOptions } from './camera-choice.ts';
import { readCandidateWindAttempt, retainWindRefusal } from './candidate-wind-refusal.ts';
import { eligibleWindRefusalClips } from './compose-wind.ts';
import { isObject, type Item } from './check-context.ts';
import { collectItems, loadCollection } from './check-interview.ts';
import { compositionModelIdleDuration, declaredCompositionDuration, optionFile, pendingInterviewOptions, validateContext, validateSet } from './choices.ts';
import { COMPOSE_REFUSAL_PATH, composeStageFindings, idleSearchLimitReached, readComposeRefusal, type ComposeRefusal } from './compose-refusal.ts';
import { composableOptions, readComposeValue } from './compose-value.ts';
import { fixedCompositionScene } from './composition-scene.ts';
import { currentFileBinding, outputRoot, sha256, treeFiles } from './current.ts';
import { COMPOSE_RUN_PATH, composeValueMismatch, readComposedTake, readComposeSceneInputs } from './current-direction.ts';
import { COMPOSE_CAMERA_REPORT_SPEC, composeGreenRemedy, refuseComposeChoiceMismatch, validateComposeDuration } from './direction-compose.ts';
import { directionFail, directionJson, objects } from './direction.ts';
import { refuse } from './refusal.ts';
import { currentSceneRig, sceneBinding, sceneBytes } from './scene.ts';
import { shellWord } from './shell-word.ts';
import type { JsonObject } from './templates.ts';

const CANDIDATE_OPTION_SET_STALE = 'CANDIDATE_OPTION_SET_STALE';

type Binding = { path: string; sha256: string };

export function resolveCandidateSet(root: string, project: JsonObject, question: string, setId: string, now: number) {
  const stale = (): never => refuse(CANDIDATE_OPTION_SET_STALE,
    `project.json: ${question}/${setId} is no longer the pending post option set. Run rig-create next <dir> and use the candidate open command it shows for the current set.`);
  const collection = loadCollection(root, project);
  const matches = collectItems(project, { collection }).filter(item => item.kind === 'post' && item.id === question);
  if (matches.length !== 1) return stale();
  const item: Item = matches[0]!;
  const binding = pendingInterviewOptions(item);
  if (!sceneBinding(binding)) return stale();
  const { set } = optionFile(root, binding);
  if (set.id !== setId || set.stage !== 'post-interview') return stale();
  validateSet(project, item, set, collection);
  validateContext(root, project, set, now, true);
  validateCameraOptions(root, set);
  return { set, binding, options: composableOptions(set) };
}

function readCandidateScene(root: string, source: Binding, snapshots: Map<string, Buffer>): JsonObject {
  const bytes = sceneBytes(root, source.path, 'INTERVIEW_CAMERA_SCENE_INVALID', snapshots);
  if (sha256(bytes) !== source.sha256) {
    directionFail('INTERVIEW_CAMERA_SCENE_INVALID', source.path, 'restore the exact scene bound by the current option or register a new option set');
  }
  return directionJson(bytes, source.path);
}

/** Compact current-rig staging uses the same Parts build layout as the worked example. */
function stageCurrentCandidateBuild(root: string, project: JsonObject, path: string, snapshots: Map<string, Buffer>): string {
  const rigRoot = outputRoot('rig');
  const rig = isObject(project.current) ? project.current.rig : undefined;
  const parts = isObject(project.current) ? project.current.parts : undefined;
  const fail = (file: string): never => directionFail('DIRECTION_COMPOSE_RUN_RIG', file,
    'restore the recorded current rig, parts and check files before opening candidates');
  if (!isObject(rig)) return fail('current.rig');
  if (currentFileBinding(project, 'rig', `${rigRoot}/parts.json`)
    && currentFileBinding(project, 'rig', `${rigRoot}/rig/rig.json`)
    && currentFileBinding(project, 'rig', `${rigRoot}/rig/motion.json`)) return rigRoot;
  const rigFiles = objects(rig.files);
  if (!isObject(parts)) return fail('current.parts');
  const partsRoot = isObject(parts.adopted)
    ? `outputs/v${String(parts.adopted.version)}/out/` : `${outputRoot('parts')}/rig/`;
  if (!currentFileBinding(project, 'parts', `${partsRoot}parts.json`)) return fail('current.parts');
  const rigPrefix = currentFileBinding(project, 'rig', `${rigRoot}/rig/rig.json`) ? `${rigRoot}/rig/` : `${rigRoot}/`;
  const rigRelative = (value: JsonObject) => String(value.path).slice(rigPrefix.length);
  const inputs = [
    ...objects(parts.files).filter(value => String(value.path).startsWith(partsRoot))
      .map(value => ({ file: value, target: String(value.path).slice(partsRoot.length) })),
    ...rigFiles.filter(value => String(value.path).startsWith(rigPrefix)
        && (['rig.json', 'motion.json'].includes(rigRelative(value)) || rigRelative(value).startsWith('images/')))
      .map(value => ({ file: value, target: `rig/${rigRelative(value)}` })),
    { file: currentFileBinding(project, 'rig', `${rigRoot}/check/check.json`), target: 'check/check.json' },
  ];
  for (const rel of ['parts.json', 'rig/rig.json', 'rig/motion.json', 'check/check.json']) {
    if (!inputs.some(input => input.target === rel && input.file)) return fail(rel);
  }
  for (const { file, target } of inputs) {
    if (!file || typeof file.path !== 'string' || typeof file.sha256 !== 'string') return fail(target);
    const bytes = sceneBytes(root, file.path, 'DIRECTION_COMPOSE_RUN_RIG', snapshots);
    if (sha256(bytes) !== file.sha256) return fail(file.path);
    const to = join(root, path, target);
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    copyFileSync(join(root, file.path), to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    if (sha256(readFileSync(to)) !== file.sha256) return fail(file.path);
  }
  return path;
}

export function prepareCandidateScene(root: string, project: JsonObject, option: ReturnType<typeof composableOptions>[number],
  generatedPath: string, snapshots: Map<string, Buffer>) {
  const value = readComposeValue(option.compose, `options[${option.optionId}].fragment.compose`);
  const { rig } = currentSceneRig(root, project, snapshots);
  if (!sceneBinding(rig.model)) directionFail('SCENE_CURRENT_RIG_REQUIRED', 'current.rig.files', 'record the rig with its compiled model before scene write');
  const adopted = isObject(project.current) && isObject(project.current.rig) && isObject(project.current.rig.adopted);
  const authoredScene = value.camera_scene;
  const generated = !sceneBinding(authoredScene);
  let source: Binding;
  let scene: JsonObject;
  if (!generated) {
    source = { path: String(authoredScene.path), sha256: String(authoredScene.sha256) };
    scene = readCandidateScene(root, source, snapshots);
  } else {
    const modelPath = String(rig.model.path);
    const model = directionJson(sceneBytes(root, modelPath, 'SCENE_MODEL_MISMATCH', snapshots), modelPath);
    const duration = compositionModelIdleDuration(model);
    if (duration === undefined) {
      directionFail('DIRECTION_COMPOSE_DURATION', modelPath, 'restore a current model with a positive idle duration');
    }
    const build = adopted ? ADOPTED_COMPOSE_BUILD : stageCurrentCandidateBuild(root, project, posix.join(posix.dirname(generatedPath), 'character'), snapshots);
    scene = fixedCompositionScene(generatedPath, value, build, declaredCompositionDuration(value) ?? duration, true);
    const bytes = Buffer.from(`${JSON.stringify(scene, null, 2)}\n`);
    source = { path: generatedPath, sha256: sha256(bytes) };
    writeFileSync(join(root, generatedPath), bytes, { flag: 'wx', mode: 0o600 });
    snapshots.set(source.path, bytes);
  }
  const inputs = readComposeSceneInputs(root, project, source, scene, snapshots);
  if (adopted && inputs.build === ADOPTED_COMPOSE_BUILD && !adoptedComposeBuildMatches(root, project, inputs.build)) {
    stageAdoptedCompose([root]);
  }
  if (adopted && !adoptedComposeBuildMatches(root, project, inputs.build)) {
    directionFail('DIRECTION_COMPOSE_RUN_RIG', source.path, 'stage and verify the adopted rig build with rig-create scene stage-adopted');
  }
  const mismatch = composeValueMismatch(value, scene, inputs.character, inputs.idle, inputs.registered);
  if (mismatch) refuseComposeChoiceMismatch(source.path, mismatch);
  const takeDuration = inputs.idle.duration;
  if (typeof takeDuration !== 'number') {
    directionFail('DIRECTION_COMPOSE_DURATION', `${source.path}.animations.idle.duration`,
      `scene idle duration is ${JSON.stringify(takeDuration) ?? 'missing'}. Declare a positive finite take duration`);
  }
  validateComposeDuration(source.path, { value, take: takeDuration, sceneIdle: inputs.idle.duration });
  return {
    ...inputs, source, scene, takeDuration, canvas: value.canvas, chosen: value,
    generated, keyed: hasKeyedCamera(scene), loop: inputs.idle.loop !== false, modelSha256: String(rig.model.sha256), rigModelPath: String(rig.model.path),
  };
}

export function verifyCandidateOutput(root: string, project: JsonObject, from: string,
  input: ReturnType<typeof prepareCandidateScene>, snapshots: Map<string, Buffer>) {
  const inventory = treeFiles(root, from);
  const files = new Map(inventory.map(({ path, sha256 }) => [path, sha256]));
  const take = readComposedTake(root, project, from, from, input, input.modelSha256, files, snapshots, 'no-extremes');
  if (input.keyed !== (take.sceneReport.spec === COMPOSE_CAMERA_REPORT_SPEC)) {
    directionFail('DIRECTION_COMPOSE_RUN_SCENE', take.run.binding.path, 'compose the exact candidate scene into a fresh output directory');
  }
  const clockPath = input.keyed ? `${from}/scene.json` : `${from}/rig/motion.json`;
  const clockBytes = sceneBytes(root, clockPath, 'DIRECTION_COMPOSE_DURATION', snapshots);
  if (sha256(clockBytes) !== files.get(clockPath)) {
    directionFail('DIRECTION_COMPOSE_DURATION', clockPath, 'restore the exact producer clock evidence or compose into a fresh candidate directory');
  }
  const clock = directionJson(clockBytes, clockPath);
  const clips = input.keyed && isObject(clock.camera) ? clock.camera.tracks : clock.animations;
  const idle = isObject(clips) ? clips.idle : undefined;
  if (!isObject(idle) || idle.duration !== input.takeDuration || idle.loop !== input.loop) {
    const reportedDuration = isObject(idle) ? idle.duration : undefined;
    const reportedLoop = isObject(idle) ? idle.loop : undefined;
    directionFail('DIRECTION_COMPOSE_DURATION', clockPath,
      `producer idle duration=${JSON.stringify(reportedDuration) ?? 'missing'}, take duration=${input.takeDuration}, producer loop=${JSON.stringify(reportedLoop) ?? 'missing'}, scene loop=${input.loop}. Compose the exact candidate scene`);
  }
  return { ...take, inventory, duration: input.takeDuration, loop: input.loop };
}

function hasComposeArtifact(root: string, path: string): boolean {
  return lstatSync(join(root, path), { throwIfNoEntry: false }) !== undefined;
}

/** A completed red Parts check can exit without a structured compose refusal. */
function completedCheckCodes(stdout: Buffer): string[] {
  const lines = stdout.toString('utf8').trimEnd().split(/\r?\n/);
  const stop = /^compose: stopped at check; ([1-9]\d*) bar\(s\) or requirement\(s\) not met \(/.exec(lines.pop() ?? '');
  if (!stop || !lines.pop()?.startsWith('[check] check: FAIL — ')) return [];
  const count = Number(stop[1]);
  if (count > lines.length) return [];
  const rows = lines.slice(-count).map(line =>
    /^\[check\]   FAIL  ([A-Z][A-Z0-9_]+): .+ — .+ \(see rig-parts guide \1\)$/.exec(line));
  return rows.every(match => match !== null) ? rows.map(match => match![1]!) : [];
}

/** Invoke the same pinned Parts producer used by the recorded-direction path. */
export async function composeCandidate(root: string, project: JsonObject, from: string,
  input: ReturnType<typeof prepareCandidateScene>, snapshots: Map<string, Buffer>,
  selection?: { question: string; optionId: string }) {
  const partsCli = fileURLToPath(import.meta.resolve('@rig-c/parts/cli.ts'));
  const option = selection ? ` for option ${JSON.stringify(selection.optionId)}` : '';
  const run = async () => {
    const attempt = new Map<string, Buffer>();
    let windScene: Buffer | undefined;
    let evidenceError: unknown;
    try { windScene = readCandidateWindAttempt(root, input, attempt); }
    catch (error) { evidenceError = error; }
    // The candidate package retains the take and producer receipts, with no extremes diagnostics.
    const child = Bun.spawn([process.execPath, partsCli, 'compose', '--scene', input.source.path, '--out', from, '--no-extremes'], {
      cwd: root, stdin: 'ignore', stdout: 'pipe', stderr: 'inherit',
    });
    const stdout = Buffer.from(await new Response(child.stdout).arrayBuffer());
    const exit = await child.exited;
    let reportBytes: Buffer | undefined;
    let report: ComposeRefusal | undefined;
    let reportAbsent = false;
    if (exit !== 0) {
      const path = `${from}/${COMPOSE_REFUSAL_PATH}`;
      try {
        if (!hasComposeArtifact(root, `${from}/${COMPOSE_RUN_PATH}`)) {
          reportAbsent = !hasComposeArtifact(root, path);
          if (!reportAbsent) {
            reportBytes = sceneBytes(root, path, 'DIRECTION_COMPOSE_GREEN', attempt);
            report = readComposeRefusal(reportBytes, path, input.source);
          }
        }
      } catch { /* A present but unreadable report gives neither codes nor recovery evidence. */ }
    }
    return { stdout, exit, attempt, windScene, evidenceError, reportBytes, report, reportAbsent };
  };
  let result = await run();
  // Parts owns the bounds decision. Retry only its single bound refusal for this actor.
  const findings = composeStageFindings(result.report);
  const [finding] = findings;
  if (input.generated && input.character.canvas_clip === true && findings.length === 1
    && finding?.code === 'SCENE_CHARACTER_CLIP_UNUSED' && finding.data === null
    && finding.object === `scene.characters[0] "${String(input.character.id)}"`) {
    readCandidateScene(root, input.source, new Map());
    const character = { ...input.character };
    delete character.canvas_clip;
    const scene = { ...input.scene, characters: [character] };
    const bytes = Buffer.from(`${JSON.stringify(scene, null, 2)}\n`);
    const source = { ...input.source, sha256: sha256(bytes) };
    writeFileSync(join(root, source.path), bytes, { mode: 0o600 });
    snapshots.set(source.path, bytes);
    input = { ...input, source, character, scene };
    result = await run();
  }
  if (result.exit !== 0) {
    if (result.stdout.length) process.stderr.write(result.stdout);
    const refusalFindings = composeStageFindings(result.report);
    const clips = eligibleWindRefusalClips(input.scene, refusalFindings);
    let evidenceFailure = '';
    if (clips.length && result.reportBytes) {
      try {
        if (!result.windScene) throw result.evidenceError ?? Error('the attempted scene could not be bound');
        const scene = readCandidateWindAttempt(root, input, result.attempt);
        if (!scene?.equals(result.windScene)) throw Error('the attempted scene changed');
        sceneBytes(root, `${from}/${COMPOSE_REFUSAL_PATH}`, 'DIRECTION_COMPOSE_GREEN', result.attempt);
        const evidence = retainWindRefusal(root, input.modelSha256, input.source, scene, result.reportBytes);
        for (const clip of clips) console.log(`[compose] wind refusal evidence ${JSON.stringify({ [clip]: evidence })}`);
      } catch (error) {
        evidenceFailure = ` Refusal evidence was unavailable: ${error instanceof Error ? error.message : String(error)}.`;
      }
    }
    const idleSearchExhausted = eligibleWindRefusalClips(input.scene, refusalFindings.filter(idleSearchLimitReached)).length > 0;
    const isWindRefusal = clips.length > 0 || refusalFindings.some(row =>
      row.code === 'SCENE_WITH_IDLE_DURATION' && row.object.startsWith('scene.characters[0].with_idle['));
    const windRemedy = isWindRefusal ? ` ${composeGreenRemedy(idleSearchExhausted)}${evidenceFailure}` : '';
    const codes = [...new Set(result.report?.findings.map(row => row.code)
      ?? (result.reportAbsent ? completedCheckCodes(result.stdout) : []))];
    const diagnostic = codes.length ? `Parts reported ${codes.join(', ')}` : 'Parts compose failed';
    const failure = `${diagnostic}${option}.${windRemedy}`;
    if (selection?.question === 'post_composition') {
      const dir = shellWord(root);
      refuse('DIRECTION_COMPOSE_GREEN', `${from}: ${failure} Address the Parts diagnostic for the named option. For framing, revise its fragment.compose.character.offset. Write a fresh post_composition option set with a new id and file, then run:\n`
        + `  rig-create interview-options post_composition ${dir} --file '<option-set.json>'\n  rig-create next ${dir}`);
    }
    directionFail('DIRECTION_COMPOSE_GREEN', from, `${failure} Resolve the diagnostic and run candidate open again.`);
  }
  if (hasComposeArtifact(root, `${from}/${COMPOSE_REFUSAL_PATH}`)) {
    directionFail('DIRECTION_COMPOSE_GREEN', from, `Parts left a compose refusal after reporting success${option}. Preserve the output and compose into a fresh directory.`);
  }
  // Check the literal scene again after the producer has consumed it.
  readCandidateScene(root, input.source, new Map());
  return { input, output: verifyCandidateOutput(root, project, from, input, snapshots) };
}
