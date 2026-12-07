import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { resolveCandidateSet } from '../src/candidate.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { COMPOSE_REFUSAL_PATH } from '../src/compose-refusal.ts';
import { hasNumberedOutputs, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { COMPOSE_RUN_PATH } from '../src/current-direction.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH } from '../src/motion-loop-seam.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { stageCompose } from '../src/scene-stage-compose.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { stepHash } from '../src/step-hash.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj, plantHistoricalAdvance, step, type Mutate } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { directionPublicationMove, withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';

const scenePath = 'specs/direction/compose-scene.json';
const directionPath = 'specs/direction/direction.json';
const intentPath = 'specs/direction/intent.json';
const motionPath = 'outputs/rig/motion.json';
const choicePath = 'evidence/interview/post_composition.json';
const windChoicePath = 'evidence/interview/post_composition-wind.json';
const build = 'derived/compose-character';
const seamFlags = ['--loop-seam-bar', '8,0', '--loop-seam-cap', '12'];
const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));
const idleSeamRequest = '{"spec":"rig-parts-motion-seams-request/1","animation":"idle","fps":1}';
const verifiedSkip = /^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/m;

function legacyFixture(mutate?: Mutate, root = tempDir('rig-create-test-')) {
  const dir = join(root, 'project');
  copyLegacyCurrentExample(dir);
  if (mutate) {
    const path = join(dir, 'project.json');
    const project = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
    mutate(project);
    writeFileSync(path, JSON.stringify(project));
  }
  return dir;
}

function setup(change: 'strength' | 'removed' | 'added' | 'idle' | 'derived', stage = change === 'strength' ? 'accepted' : 'post') {
  const dir = legacyFixture(project => {
    if (stage === 'accepted') return; // Also exercise a stale direction on an accepted project.
    project.stage = stage;
    project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
    project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
  });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const write = (path: string, document: JsonObject) => {
    const bytes = `${JSON.stringify(document, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return { path, sha256: sha256(Buffer.from(bytes)) };
  };
  const project = read('project.json');
  const rig = read('outputs/rig/rig.json');
  arr(rig.bones).map(obj).find(bone => bone.name === 'body')!.length = 48;
  rig.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0 }];
  write('outputs/rig/rig.json', rig);
  const motion = read(motionPath);
  const clip = (duration: number, force: number): JsonObject => ({ duration, loop: true,
    tracks: [{ physics: 'body_wind', property: 'wind', keys: [{ t: 0, v: [0] }, { t: duration / 2, v: [force] }, { t: duration, v: [0] }] }] });
  const animations = obj(motion.animations);
  animations.wind = clip(2, 1);
  if (change === 'derived') obj(animations.idle).duration = 5;
  write(motionPath, motion);
  const originalMotion = read(motionPath);

  const composition = arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_composition')!;
  // The released three-answer record signs the original pick. Plant a later
  // wind pick and its plan revision while keeping both signed revisions intact.
  const signedGuide = obj(composition.guide);
  const approval = arr(project.signoffs).map(obj).find(row => row.stage === 'post-interview')!;
  const approvedAt = Date.parse(String(approval.at));
  const saidAt = new Date(approvedAt + 1).toISOString();
  const guide: JsonObject = { ...structuredClone(signedGuide), said_at: saidAt, at: new Date(approvedAt + 2).toISOString() };
  composition.history = [...arr(composition.history), signedGuide];
  composition.guide = guide;
  const value = obj(guide.value);
  const compose = obj(value.compose);
  obj(compose.character).with_idle = { wind: 2 };
  compose.idle = { duration: 4 };
  const scene = read(scenePath);
  Object.assign(obj(arr(scene.characters)[0]), obj(compose.character));
  obj(obj(scene.animations).idle).duration = 4;
  write(scenePath, scene);
  const set: JsonObject = { ...read(choicePath), id: 'post_composition-wind', drafted_at: saidAt };
  const [selected] = arr(obj(arr(set.asks)[0]).options).map(obj);
  selected!.fragment = value;
  selected!.reason = 'The take lasts 4 seconds.';
  obj(guide.choice).set = write(windChoicePath, set);

  const plan = obj(project.plan);
  const row = step(project, 'composition');
  const revisedAt = new Date(approvedAt + 3).toISOString();
  plan.replaced = [...arr(plan.replaced ?? []), {
    step: structuredClone(row), sha256: stepHash(row), action: 'revised', at: revisedAt, by: 'agent',
    reason: 'Recheck the same four-second plan against the selected wind clip.',
  }];
  row.drafted_at = revisedAt;

  const direction = read(directionPath);
  const current = obj(project.current);
  const priorDirection = obj(current.direction);
  if (change === 'derived') {
    obj(direction.citations).timing = { derived_from: 'composition', seconds: 5, loop: true };
    const binding = write(directionPath, direction);
    arr(priorDirection.built_from).map(obj).find(row => row.path === directionPath)!.sha256 = binding.sha256;
  }
  write(intentPath, { take: { duration: 4, loop: true }, citations: direction.citations! });

  switch (change) {
    case 'removed': delete animations.wind; break;
    case 'added': animations.gust = clip(2, 1); break;
    case 'idle': obj(animations.idle).duration = 5; break;
    default: animations.wind = clip(2, 2); break;
  }
  write(motionPath, motion);
  const rigNode = obj(current.rig);
  const files = treeFiles(dir, 'outputs/rig');
  rigNode.files = files;
  rigNode.files_sha256 = outputSetHash(files);
  rigNode.at = new Date(EXAMPLE_NOW - 60_000).toISOString();
  write('project.json', project);
  return { dir, read, write, originalMotion };
}

const warning = (next: ReturnType<typeof nextProject>) => next.warnings?.find(row => row.code === 'POST_REBUILD_ANSWERS_CARRIED')?.message;
const reasks = (next: ReturnType<typeof nextProject>) => next.moves.filter(move => move.command?.startsWith('rig-create interview-options '));
const composeMove = (next: ReturnType<typeof nextProject>) => next.moves.find(move => move.command?.includes(' && rig-parts compose '));
const recordsDirection = (next: ReturnType<typeof nextProject>) => next.moves.some(move => move.command?.startsWith('rig-create record direction '));
const refusalGuidance = 'If Parts refuses, read the failure code in the terminal. If the chosen composition needs to change, register a fresh post_composition option set with interview-options and relay the owner’s pick in chat.';

function prepare(dir: string) {
  const scene = sceneCommand(['write', dir, '--compose-scene', scenePath], EXAMPLE_NOW);
  expect(scene.exit, scene.stderr).toBe(0);
  const direction = directionCommand(['write', dir, '--file', intentPath], EXAMPLE_NOW);
  expect(direction.exit, direction.stderr).toBe(0);
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next.refusals).toEqual([]);
  expect(next.moves).toContainEqual(expect.objectContaining({ command: `rig-create scene stage-compose ${dir} --compose-scene ${scenePath}` }));
  rmSync(join(dir, build), { recursive: true });
  const stage = stageCompose([dir, '--compose-scene', scenePath]);
  expect(stage.exit, stage.stderr).toBe(0);
  const ready = nextProject(dir, EXAMPLE_NOW);
  expect(ready.refusals).toEqual([]);
  const command = composeMove(ready)?.command;
  const from = /--out (outputs\/direction\.next-[a-f0-9]{64}) /.exec(command ?? '')?.[1];
  expect(from, JSON.stringify(ready.moves)).toBeDefined();
  const request = `${from}.motion-seams-request.json`;
  expect(command).toBe(`(cd ${dir} && printf '%s\\n' '${idleSeamRequest}' > ${request} && rig-parts compose --scene ${scenePath} --out ${from} ${seamFlags.join(' ')} --motion-seams ${request}`
    + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams ${from} --motion-seams ${request} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
    + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
    + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`);
  return from!;
}

function create(dir: string, now: number, ...args: string[]): string {
  return createWithExit(dir, now, 0, ...args).stdout.toString();
}

function createWithExit(dir: string, now: number, expected: number, ...args: string[]) {
  const command = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString(), ...args];
  const result = Bun.spawnSync(command, { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode, `${command.map(arg => JSON.stringify(arg)).join(' ')}\n${result.stdout}${result.stderr}`).toBe(expected);
  return result;
}

test('a strength-only rebuild carries timing, verifies the pair through real Parts compose, then records direction', () => {
  const { dir, read, originalMotion } = setup('strength');
  expect(read(motionPath)).toEqual({
    ...originalMotion, animations: { ...obj(originalMotion.animations), wind: expect.objectContaining({
      ...obj(obj(originalMotion.animations).wind), tracks: [{ physics: 'body_wind', property: 'wind',
        keys: [{ t: 0, v: [0] }, { t: 1, v: [2] }, { t: 2, v: [0] }] }],
    }) },
  });
  const pending = nextProject(dir, EXAMPLE_NOW);
  expect(pending.refusals).toEqual([]);
  expect(pending.accepted).toBe(false);
  expect(reasks(pending)).toEqual([]);
  expect(warning(pending)).toContain('post_timing carried (its looping period matches');
  expect(warning(pending)).toContain('camera_depth carried pending compose');
  expect(warning(pending)).toContain('post_composition carried pending compose');
  const from = prepare(dir);

  // Copied pre-rebuild output cannot verify the replaced source.
  cpSync(join(dir, 'outputs/direction'), join(dir, from), { recursive: true });
  const stale = nextProject(dir, EXAMPLE_NOW);
  expect(warning(stale)).toContain('post_composition carried pending compose');
  expect(recordsDirection(stale)).toBe(false);
  expect(stale.moves.find(move => move.field === 'current.direction')?.act).toMatch(/DIRECTION_COMPOSE_RUN_(SCENE|RIG)/);
  rmSync(join(dir, from), { recursive: true });

  const command = composeMove(nextProject(dir, EXAMPLE_NOW))?.command;
  expect(command).toBeString();
  const result = printedMoveRunner(dir)(command!, EXAMPLE_NOW);
  expect(result.exitCode, `${result.stdout}${result.stderr}`).toBe(0);
  expect(result.stdout.toString()).toMatch(verifiedSkip);
  const green = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(green)).toEqual([]);
  expect(warning(green)).toContain('camera_depth carried (');
  expect(warning(green)).toContain('post_composition carried (');
  expect(warning(green)).not.toContain('pending compose');
  expect(green.moves).toContainEqual(expect.objectContaining({
    command: `rig-create record direction ${dir} --from ${from} --direction ${directionPath}`,
  }));
  const before = read('project.json').interview;
  const recorded = recordCommand(['direction', dir, '--from', from, '--direction', directionPath], EXAMPLE_NOW);
  expect(recorded.exit, recorded.stderr).toBe(0);
  expect(read('project.json').interview).toEqual(before);
}, 60_000);

test('after a real Parts preview refusal, a fresh composition pick supersedes the carried choices', () => {
  const { dir, read, write } = setup('strength', 'post');
  const from = prepare(dir);
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(next)).toEqual([]);
  expect(recordsDirection(next)).toBe(false);
  expect(existsSync(join(dir, from))).toBe(false);
  expect(warning(next)).toContain('camera_depth carried pending compose');
  expect(warning(next)).toContain('post_composition carried pending compose');
  const text = formatNext(next);
  expect(text).toContain(`    Compose the scene bound by the direction spec. After Parts succeeds, run next to verify the receipt and get the record command. ${refusalGuidance}`);
  expect(text.split('\n').find(line => line.includes('WARN [POST_REBUILD_ANSWERS_CARRIED]:'))).toContain(refusalGuidance);
  expect(next.post_option_context?.kind).toBe('current-rig');

  const red = producer(dir, partsCli, 'compose', '--scene', scenePath, '--out', from, ...seamFlags, '--output-profile', 'preview');
  expect(red.exitCode).toBe(1);
  expect(`${red.stdout}${red.stderr}`).toContain('COMPOSE_PREVIEW_REQUIRED_CHECK');
  expect(existsSync(join(dir, from, 'compose-run.json'))).toBe(false);
  const afterRed = nextProject(dir, EXAMPLE_NOW);
  expect(recordsDirection(afterRed)).toBe(false);
  expect(warning(afterRed)).toBe(warning(next));

  const item = (id: string) => arr(obj(obj(read('project.json').interview).post).items).map(obj)
    .find(row => row.id === id)!;
  const historical = ['camera_depth', 'post_timing'].map(item);
  const question = 'post_composition';
  const carried = item(question).guide;
  const earlierPicks = arr(item(question).history);
  const original = read(windChoicePath);
  const [, alternative] = arr(obj(arr(original.asks)[0]).options).map(obj);
  const alternateCompose = obj(obj(alternative!.fragment).compose);
  obj(alternateCompose.character).with_idle = { wind: 2 };
  alternateCompose.idle = { duration: 4 };
  alternative!.reason = 'The take lasts 4 seconds.';
  const id = 'post_composition-after-rebuild';
  const set = write(`evidence/interview/${id}.json`, {
    ...original, id, context: next.post_option_context!, drafted_at: new Date(EXAMPLE_NOW).toISOString(),
  });
  expect(JSON.parse(create(dir, EXAMPLE_NOW, 'interview-options', question, '.', '--file', set.path))).toEqual(set);
  expect(item(question).pending_options).toEqual(set);
  const registered = nextProject(dir, EXAMPLE_NOW);
  expect(registered.refusals).toEqual([]);
  expect(registered.moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`rig-create interview-answer ${question} `),
  }));
  expect(registered.moves).toContainEqual(expect.objectContaining({
    command: expect.stringMatching(/^rig-create candidate open .* --question post_composition /),
  }));
  expect(composeMove(registered)).toBeUndefined();
  expect(recordsDirection(registered)).toBe(false);

  const now = EXAMPLE_NOW + 1;
  const path = 'evidence/interview/post_composition-owner.txt';
  const ownerWords = 'Keep the proposed composition for the rebuilt rig.\n';
  writeFileSync(join(dir, path), ownerWords);
  const answer = JSON.parse(create(dir, now, 'interview-answer', question, '.', '--set', set.path, '--sha256', set.sha256,
    '--pick', 'post_composition=keep', '--by', 'owner', '--owner-chat', path,
    '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent'));
  expect(answer).toMatchObject({ source: 'owner chat, relayed', owner_words: ownerWords, choice: { set } });
  expect(item(question).guide).toEqual(answer);
  expect(item(question).history).toEqual([...earlierPicks, carried]);
  expect(item(question).pending_options).toBeUndefined();
  expect(['camera_depth', 'post_timing'].map(item)).toEqual(historical);
  const reanswered = nextProject(dir, now);
  expect(reanswered.refusals).toEqual([]);
  expect(warning(reanswered) ?? '').not.toMatch(/camera_depth carried|post_composition carried/);
  expect(reanswered.moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining('rig-create plan replace composition '),
  }));
  const row = step(read('project.json'), 'composition');
  create(dir, now + 1, 'plan', 'replace', 'composition', '.', '--by', 'agent', '--phase', 'post',
    '--order', String(row.order), '--does', 'Compose the newly selected four-second take.',
    '--produces', String(row.produces), '--rests-on', 'post_composition', '--bar', String(row.bar));
  expect(nextProject(dir, now + 1).moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining('rig-create direction write '),
    act: expect.stringContaining('Cite only citations.composition'),
  }));
  const citations = { composition: { guide: question, asks: [question], quote: answer.verbatim } };
  write(intentPath, { ...read(intentPath), citations });
  const sealed = directionCommand(['write', dir, '--file', intentPath], now + 2);
  expect(sealed.exit, sealed.stderr).toBe(0);
  expect(read(directionPath).citations).toEqual(citations);
  expect(recordsDirection(reanswered)).toBe(false);
  // Parts 2.76 keeps its scene-bound refusal report in the refused staging directory, with no receipt.
  expect(readdirSync(join(dir, from))).toEqual([COMPOSE_REFUSAL_PATH]);
}, 25_000);

test.each([['removed', 'extra ["wind"]'], ['added', 'missing ["gust"]']] as const)(
  'a %s physics clip re-asks composition before starting Parts', (change, diagnostic) => {
    const { dir } = setup(change);
    const next = nextProject(dir, EXAMPLE_NOW);
    expect(reasks(next).map(({ act }) => act)).toEqual([expect.stringContaining('COMPOSE_WIND_DECLARATION:')]);
    expect(reasks(next)[0]!.act).toContain(diagnostic);
    expect(composeMove(next)).toBeUndefined();
  });

test.each(['fixed', 'push_in', 'preview'] as const)('#1291 changed keyed bytes after a rig rebuild with a %s legacy camera request composition only', mode => {
  const dir = legacyFixture();
  const bytes = (path: string) => readFileSync(join(dir, path));
  const read = (path: string): JsonObject => JSON.parse(bytes(path).toString('utf8')) as JsonObject;
  const write = (path: string, value: JsonObject) => {
    const contents = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
    writeFileSync(join(dir, path), contents);
    return { path, sha256: sha256(contents) };
  };
  const offered = (set: JsonObject) => obj(arr(obj(arr(set.asks)[0]).options)[0]);
  let now = EXAMPLE_NOW;
  const rerecordRig = () => {
    const prior = obj(obj(read('project.json').current).rig);
    const recorded = recordCommand(['rig', dir, '--from', 'outputs/rig', '--config', 'specs/rig/config.json', '--json'], ++now);
    expect(recorded.exit, recorded.stderr).toBe(0);
    const rig = JSON.parse(recorded.stdout) as JsonObject;
    expect(rig.at).not.toBe(prior.at);
    expect(rig.files_sha256).toBe(prior.files_sha256);
  };
  const register = (question: 'camera_depth' | 'post_composition', value: JsonObject, id = `rebuild-${question}`) => {
    const set = read(`evidence/interview/${question}.json`);
    offered(set).fragment = value;
    const at = ++now;
    const context = optionContext(read('project.json'), 'post-interview', at, dir);
    const binding = write(`evidence/interview/${id}.json`, { ...set, id, context, drafted_at: new Date(at).toISOString() });
    expect(JSON.parse(interviewOptionsCommand([question, dir, '--file', binding.path], at))).toEqual(binding);
    return binding;
  };
  const pick = (question: 'camera_depth' | 'post_composition', binding: ReturnType<typeof register>, words: string) => {
    const path = join(dir, `evidence/interview/${question}-rebuild-words.txt`);
    writeFileSync(path, words);
    const at = ++now;
    return JSON.parse(interviewAnswerCommand([question, dir, '--set', binding.path, '--sha256', binding.sha256,
      '--pick', `${question}=keep`, '--by', 'owner', '--owner-chat', path,
      '--said-at', new Date(at).toISOString(), '--relayed-by', 'agent'], at)) as JsonObject;
  };

  // Supersede the accepted example's rig before registering the two new picks.
  expect(nextProject(dir, now)).toMatchObject({ accepted: true, refusals: [] });
  rerecordRig();
  const keyedPath = 'specs/direction/rebuild-camera.json';
  const scene = read(scenePath);
  const keyed = (zoom: number) => write(keyedPath, { ...scene, camera: { backdrop: 'backdrop', tracks: {
    idle: [{ t: 0, zoom: 1 }, { t: 2, zoom }, { t: 4, zoom: 1 }],
  } } });
  const originalScene = keyed(1.25);
  const compositionValue = obj(offered(read(choicePath)).fragment);
  const cameraCompose = { ...obj(compositionValue.compose), camera_scene: originalScene };
  // The preview-only control changes bytes solely under the retired camera
  // pick. The retained composition in this case remains valid and unkeyed.
  if (mode !== 'preview') compositionValue.compose = cameraCompose;
  const compositionSet = register('post_composition', compositionValue);
  pick('post_composition', compositionSet, 'Use this composed shot.\n');
  const cameraValue = { camera: mode === 'push_in' ? mode : 'fixed', depth: false,
    ...(mode === 'preview' ? { compose: cameraCompose } : {}) };
  const cameraSet = register('camera_depth', cameraValue);
  if (mode === 'preview') {
    const candidate = resolveCandidateSet(dir, read('project.json'), 'camera_depth', 'rebuild-camera_depth', now);
    expect(candidate.options).toEqual([expect.objectContaining({
      askId: 'camera_depth', optionId: 'keep', compose: cameraCompose,
    })]);
  }
  const answer = pick('camera_depth', cameraSet, mode === 'preview' ? 'Keep the shot as previewed.\n'
    : mode === 'push_in' ? 'Use the push-in from the selected scene without parallax.\n' : 'Keep the camera fixed without parallax.\n');
  expect(answer.value).toEqual(cameraValue);
  const original = read('project.json');
  expect(reasks(nextProject(dir, now))).toEqual([]);

  // The rig identity changes even when its producer bytes can be reused.
  rerecordRig();
  expect(keyed(1.375).sha256).not.toBe(originalScene.sha256);
  const projectBeforeNext = bytes('project.json');
  const evidenceBeforeNext = treeFiles(dir, 'evidence');
  const next = nextProject(dir, now);
  expect(next.refusals).toEqual([]);
  const repairs = reasks(next);
  expect(repairs.map(({ field }) => field)).toEqual(['interview.post.items[post_composition].guide']);
  for (const { act } of repairs) {
    expect(act).toContain('INTERVIEW_CAMERA_SCENE_INVALID:');
    expect(act).toContain(keyedPath);
    expect(act).toContain('candidate open');
  }
  expect(warning(next)).toContain('post_timing carried (');
  if (mode === 'fixed') expect(warning(next)).toContain('camera_depth carried pending compose (the retained camera value');
  expect(composeMove(next)).toBeUndefined();
  expect(recordsDirection(next)).toBe(false);
  expect(bytes('project.json')).toEqual(projectBeforeNext);
  expect(read('project.json').interview).toEqual(original.interview!);
  expect(treeFiles(dir, 'evidence')).toEqual(evidenceBeforeNext);

  const replacementPath = 'specs/direction/rebuild-camera-replacement.json';
  const replacement = write(replacementPath, read(keyedPath));
  const pending = register('post_composition', { compose: { ...cameraCompose, camera_scene: replacement } }, 'rebuild-composition-fresh');
  const afterPending = nextProject(dir, now);
  expect(afterPending.moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`interview-answer post_composition ${dir} --set ${pending.path}`),
  }));
  expect(afterPending.moves).toContainEqual(expect.objectContaining({
    command: expect.stringMatching(/^rig-create candidate open .* --question post_composition /),
  }));
  expect(afterPending.moves.some(move => /interview-(?:options|answer) (?:camera_depth|post_timing) /.test(move.command ?? ''))).toBe(false);
  pick('post_composition', pending, 'Use this shot for the repaired direction.\n');
  expect(reasks(nextProject(dir, now))).toEqual([]);
});

test('a changed idle period requests composition only while a matching bound derived timing citation carries', () => {
  const changed = nextProject(setup('idle').dir, EXAMPLE_NOW);
  expect(reasks(changed)).toEqual([expect.objectContaining({
    command: expect.stringMatching(/^rig-create interview-options post_composition /),
    act: expect.stringMatching(/POST_TIMING_TILED_MISMATCH:.*outputs\/rig\/motion\.json\.animations\.idle\.duration \(5 s\)/),
  })]);
  expect(composeMove(changed)).toBeUndefined();
  expect(recordsDirection(changed)).toBe(false);
  const derived = nextProject(setup('derived').dir, EXAMPLE_NOW);
  expect(reasks(derived)).toEqual([]);
  expect(warning(derived)).toContain('post_timing carried (its derived citation matches');
});

test('a changed idle period accepts a fresh tiled composition while preserving the retired picks', () => {
  const { dir, read, write } = setup('idle');
  const before = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(before).map(move => move.field)).toEqual(['interview.post.items[post_composition].guide']);
  const postItems = () => arr(obj(obj(read('project.json').interview).post).items).map(obj);
  const legacy = () => postItems().filter(item => item.id === 'camera_depth' || item.id === 'post_timing');
  const retained = legacy();
  const priorComposition = postItems().find(item => item.id === 'post_composition')!.guide;

  const set = read(windChoicePath);
  for (const option of arr(obj(arr(set.asks)[0]).options).map(obj).filter(row => row.kind === 'value')) {
    const compose = obj(obj(option.fragment).compose);
    Object.assign(obj(compose.character), { idle_repeats: 2, with_idle: { wind: 5 } });
    Object.assign(compose, { idle: { duration: 10 }, repeats: { idle: 2 } });
    option.reason = 'The tiled take lasts 10 seconds.';
  }
  const binding = write('evidence/interview/changed-idle-composition.json', {
    ...set, id: 'changed-idle-composition', context: before.post_option_context!,
    drafted_at: new Date(EXAMPLE_NOW).toISOString(),
  });
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', binding.path], EXAMPLE_NOW))).toEqual(binding);
  const pending = nextProject(dir, EXAMPLE_NOW);
  expect(pending.moves).toContainEqual(expect.objectContaining({
    command: expect.stringMatching(/^rig-create candidate open .* --question post_composition /),
  }));
  const now = EXAMPLE_NOW + 1;
  const words = join(dir, 'evidence/interview/changed-idle-owner.txt');
  writeFileSync(words, 'Use the ten-second take for the rebuilt rig.\n');
  const accepted = JSON.parse(interviewAnswerCommand(['post_composition', dir, '--set', binding.path, '--sha256', binding.sha256,
    '--pick', 'post_composition=keep', '--by', 'owner', '--owner-chat', words,
    '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent'], now));
  expect(accepted).toMatchObject({ choice: { set: binding }, value: { compose: { idle: { duration: 10 } } } });
  expect(legacy()).toEqual(retained);
  expect(postItems().find(item => item.id === 'post_composition')).toMatchObject({
    guide: accepted, history: expect.arrayContaining([priorComposition]),
  });
  expect(reasks(nextProject(dir, now))).toEqual([]);
});

const load = createRequire(import.meta.url);
const coreCli = join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs');
const partsRoot = 'outputs/parts/rig';
const rigConfig = 'specs/rig/wind-config.json';
const animations = 'specs/rig/wind-animations.json';
const requirements = 'specs/rig/interview-requirements.json';
const postRows = [['camera', 'camera_depth'], ['timing', 'post_timing'], ['composition', 'post_composition']] as const;

function producer(dir: string, bin: string, ...args: string[]) {
  return Bun.spawnSync([process.execPath, bin, ...args], {
    cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, PATH: [join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter),
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH },
  });
}

function produce(dir: string, bin: string, ...args: string[]) {
  const result = producer(dir, bin, ...args);
  if (result.exitCode !== 0) throw new Error(`${args.join(' ')} exited ${result.exitCode}\n${result.stdout}${result.stderr}`);
}

function renderIdle(dir: string) {
  produce(dir, coreCli, 'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
    '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core', ...seamFlags);
}

function printedMoveRunner(dir: string) {
  // Execute the offered commands with the real CLIs and a fixed clock per write.
  const bin = join(dir, 'derived', 'next-walk-bin');
  mkdirSync(bin, { recursive: true });
  for (const [name, args] of [
    ['rig-create', '"$WALK_CREATE" "$WALK_AT"'], ['rig-parts', '"$WALK_PARTS"'], ['rigc', '"$WALK_CORE"'],
  ] as const) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "$WALK_BUN" ${args} "$@"\n`, { mode: 0o700 });
  }
  return (command: string, at: number) => Bun.spawnSync(['/bin/sh', '-c', command], {
    cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, PATH: [bin, join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter),
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
      WALK_BUN: process.execPath, WALK_AT: new Date(at).toISOString(), WALK_CREATE: join(import.meta.dir, 'cli-at.ts'),
      WALK_PARTS: partsCli, WALK_CORE: coreCli },
  });
}

function replaceParts(dir: string, channel: number, record: (...args: string[]) => string) {
  const { replacementTreeDigest } = load('@rig-c/parts/replace-parts') as { replacementTreeDigest: (root: string) => string };
  const { decodePng, encodePng } = load('@rig-c/core/plate') as {
    decodePng: (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array };
    encodePng: (width: number, height: number, data: Uint8Array) => Uint8Array;
  };
  const manifest = JSON.parse(readFileSync(join(dir, partsRoot, 'parts.json'), 'utf8')) as {
    rig_size: [number, number]; parts: { name: string; x: number; y: number; w: number; h: number }[];
  };
  const part = manifest.parts.find(({ name }) => name === 'lantern')!;
  const original = readFileSync(join(dir, partsRoot, 'parts/lantern.png'));
  const { width, height, data } = decodePng(original);
  data[channel] = (data[channel]! + 1) % 256;
  const edited = Buffer.from(encodePng(width, height, data));
  const folder = `derived/wind-replacement-${channel}`;
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, folder, 'lantern.png'), edited);
  const edits = `${folder}/edits.json`;
  writeFileSync(join(dir, edits), JSON.stringify({
    rig_size: manifest.rig_size, dir: '.', edits: [{ box: [part.x, part.y, part.w, part.h], receipt: {
      part: part.name, file: 'lantern.png', sha256: sha256(edited), from_sha256: sha256(original), editor: 'synthetic-editor',
    } }],
  }));
  const staged = 'outputs/parts.next/rig';
  const sourceDigest = replacementTreeDigest(join(dir, partsRoot));
  produce(dir, partsCli, 'replace-parts', '--parts', partsRoot, '--edits', edits, '--out', staged, '--source-sha256', sourceDigest);
  produce(dir, partsCli, 'check-parts', '--parts', staged, '--out', 'outputs/parts.next/check');
  const pointer = JSON.parse(readFileSync(join(dir, staged, 'parts.json'), 'utf8')).replacement_record;
  expect(typeof pointer).toBe('string');
  return JSON.parse(record('record', 'parts', '.', '--from', 'outputs/parts.next', '--replacement-record', `${staged}/${pointer}`, '--json')) as JsonObject;
}

function retainedNumberedRig() {
  const version = obj(arr(readTemplate('example-chain/project.json').versions)[0]);
  const { evidence: _evidence, provenance: _provenance, review_package: _package, ...history } = version;
  const output = obj(arr(version.outputs)[0]);
  const path = String(output.path);
  const bytes = readFileSync(join(TEMPLATES_DIR, 'example-chain', path));
  expect(output).toMatchObject({ sha256: sha256(bytes), bytes: bytes.length });
  return { version: { ...history, provenance: { sections: {} } }, path, bytes };
}

// Keep three idle repeats and two wind repeats landing on the same endpoint.
const windIdleSeconds = 1;
const windClipSeconds = 1.5;
const windTakeSeconds = 3;
const tiledActor = { idle_repeats: 3, with_idle: { wind: 2 } };
const composeFields = { repeats: { idle: 3 }, idle: { duration: windTakeSeconds } };
const backdropHold = [{ bone: 'backdrop', property: 'translate', keys: [{ t: 0, v: [0, 0] }, { t: windIdleSeconds, v: [0, 0] }] }];

function windWalkProject(dir: string, start: number, citations: JsonObject) {
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const put = (path: string, value: JsonObject) => {
    const bytes = `${JSON.stringify(value, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return sha256(bytes);
  };
  const project = () => read('project.json');
  let now = start;
  const tick = () => now += 1000;
  const cli = (...args: string[]) => create(dir, tick(), ...args);
  const next = () => nextProject(dir, now);
  const relay = (subject: string, words: string) => {
    const file = `evidence/interview/${subject}-words.txt`;
    writeFileSync(join(dir, file), `${words}\n`);
    return ['--by', 'owner', '--owner-chat', file, '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent'];
  };
  const status = (id: string, value: string) => cli('step-status', id, value, '.', '--by', 'agent');
  const amend = (stage: string, kind: string, target: string, change: string, words: string) =>
    cli('amend', stage, '.', '--kind', kind, '--target', target, '--change', change, ...relay(`amend-${target}`, words));
  const putWind = (strength: number) => put(animations, { spec: 'rigc-motion/1', animations: { wind: {
    duration: windClipSeconds, loop: true, tracks: [{ physics: 'body_wind', property: 'wind',
      keys: [{ t: 0, v: [0] }, { t: windClipSeconds / 2, v: [strength] }, { t: windClipSeconds, v: [0] }] }],
  } } });
  const pick = (question: typeof postRows[number][1], run: string, selection = 'keep') => {
    const set = read(`evidence/interview/${question}.json`);
    set.id = `wind-${run}-${question.replaceAll('_', '-')}`;
    set.drafted_at = new Date(now).toISOString();
    set.context = optionContext(project(), 'post-interview', now, dir);
    if (question === 'post_timing' || question === 'post_composition') {
      const options = arr(obj(arr(set.asks)[0]).options).map(obj).filter(row => row.kind === 'value');
      for (const option of options) {
        if (question === 'post_timing') {
          obj(option.fragment).seconds = option.id === 'keep' ? windIdleSeconds : 2 * windIdleSeconds;
          continue;
        }
        const compose = obj(obj(option.fragment).compose);
        Object.assign(obj(compose.character), tiledActor, { offset: [0, 0] });
        Object.assign(compose, composeFields);
        option.reason = `The tiled take lasts ${windTakeSeconds} seconds.`;
        if (option.id === 'alternative') compose.idle_tracks = backdropHold;
      }
    }
    const path = `evidence/interview/${set.id}.json`;
    const digest = put(path, set);
    cli('interview-options', question, '.', '--file', path);
    return JSON.parse(cli('interview-answer', question, '.', '--set', path, '--sha256', digest,
      '--pick', `${question}=${selection}`, ...relay(`${run}-${question}`, `Use ${selection} for ${question}.`))) as JsonObject;
  };
  const cite = (row: string, question: string, answer: JsonObject) => {
    citations[row] = { guide: question, asks: [question], quote: answer.verbatim! };
  };
  const authorScene = (tracks: JsonObject[]) => {
    const scene = read(scenePath);
    Object.assign(obj(arr(scene.characters)[0]), tiledActor);
    scene.repeats = composeFields.repeats;
    Object.assign(obj(obj(scene.animations).idle), { duration: windTakeSeconds, tracks });
    put(scenePath, scene);
    put(intentPath, { take: { duration: windTakeSeconds, loop: true }, citations });
  };
  return { get now() { return now; }, tick, read, put, project, cli, next, relay, status, amend, putWind, pick, cite, authorScene };
}

// Register cleanup at file scope so the first walk cannot dispose of the shared prefix.
const windPrefixRoot = tempDir('rig-create-wind-prefix-', { scope: 'suite' });

function buildWindPrefix() {
  // Use the three-answer example at its historical interview boundary.
  const dir = legacyFixture(project => {
    project.stage = 'post-interview';
    const advances = arr(project.advances);
    const arrival = advances.findIndex(entry => obj(entry).stage === 'post-interview');
    expect(arrival).toBeGreaterThanOrEqual(0);
    project.advances = advances.slice(0, arrival + 1);
    project.signoffs = arr(project.signoffs).filter(entry => !['post-interview', 'direction-review'].includes(String(obj(entry).stage)));
    for (const [, question] of postRows) {
      const item = arr(obj(obj(project.interview).post).items).map(obj).find(row => row.id === question)!;
      item.guide = null;
    }
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
    delete obj(project.current).motion;
    delete obj(project.current).direction;
  }, windPrefixRoot);
  for (const path of ['outputs/motion', 'outputs/direction', 'specs/direction/scene.json', directionPath, build]) {
    rmSync(join(dir, path), { recursive: true });
  }
  const clock = windWalkProject(dir, EXAMPLE_NOW, {});
  const { tick, read, put, project, cli, relay, status, putWind, pick, cite, authorScene } = clock;
  const config = read('specs/rig/config.json');
  obj(arr(config.bones)[0]).tip = [64, 16];
  config.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0 }];
  const motion = obj(config.motion);
  const originalPeriod = Number(motion.duration);
  for (const track of arr(motion.tracks).map(obj)) {
    track.period = Number(track.period) * windIdleSeconds / originalPeriod;
  }
  Object.assign(motion, { duration: windIdleSeconds, animations_from: 'wind-animations.json' });
  put(rigConfig, config);
  putWind(1);
  produce(dir, partsCli, 'rig', '--config', rigConfig, '--parts', partsRoot, '--out', 'outputs/rig.next');
  produce(dir, partsCli, 'check', '--rig', 'outputs/rig.next', '--parts', partsRoot, '--source', 'inputs/painting.png',
    '--requirements', requirements, '--out', 'outputs/rig.next/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  expect(read('outputs/rig.next/check/check.json')).toHaveProperty('PASS', true);
  cli('record', 'rig', '.', '--from', 'outputs/rig.next', '--config', rigConfig);
  cli('plan', 'revise', 'constraints', '.', '--by', 'agent', '--physics-required',
    '--reason', 'The wind clip drives the body_wind physics constraint.');

  let firstComposition: JsonObject = {};
  for (const [index, [row, question]] of postRows.entries()) {
    const answer = pick(question, 'initial');
    if (question === 'post_composition') firstComposition = answer;
    cite(row, question, answer);
    cli('plan', 'add', row, '.', '--by', 'agent', '--phase', 'post', '--order', String(index + 7),
      '--does', `Prepare ${row} for the synthetic take.`, '--produces', `A recorded ${row} result.`,
      '--rests-on', question, '--bar', 'Match the recorded choice.');
  }
  cli('signoff', 'post-interview', '.', ...relay('initial-post-plan', 'The synthetic post plan matches the initial choices.'));
  const historicalPost = project();
  plantHistoricalAdvance(dir, historicalPost, 'post', tick());
  put('project.json', historicalPost);
  for (const [row] of postRows) status(row, 'in-progress');
  renderIdle(dir);
  cli('record', 'motion', '.', '--from', 'outputs/motion.next');

  authorScene([]);
  cli('scene', 'write', '.', '--compose-scene', scenePath);
  cli('direction', 'write', '.', '--file', intentPath);
  cli('scene', 'stage-compose', '.', '--compose-scene', scenePath);
  // #1550 row 4: read the recorded wind rig with no optional seam budget.
  const budget = join(dir, MOTION_LOOP_SEAM_POLICY_PATH);
  const heldBudget = `${budget}.held`;
  renameSync(budget, heldBudget);
  try {
    const offered = JSON.parse(create(dir, clock.now, 'next', '.', '--json')) as ReturnType<typeof nextProject>;
    const compose = offered.moves.find(move => move.field === 'current.direction' && move.role === 'producer');
    expect(compose).toMatchObject({
      command: expect.stringContaining(`rig-parts compose --scene ${scenePath} --out outputs/direction.next `),
      act: expect.stringContaining('Fill <periods> with a positive whole number of idle cycles, such as 3. See rig-parts build --help.'),
    });
  } finally {
    renameSync(heldBudget, budget);
  }
  const request = 'outputs/direction.next.motion-seams-request.json';
  writeFileSync(join(dir, request), `${idleSeamRequest}\n`);
  produce(dir, partsCli, 'compose', '--scene', scenePath, '--out', 'outputs/direction.next', ...seamFlags, '--motion-seams', request);
  // #1550 row 7: the first compose still cites the legacy pick written before any rig replacement.
  const stagedScene = 'outputs/direction.next/scene.json';
  const stagedSceneFile = join(dir, stagedScene);
  const originalScene = readFileSync(stagedSceneFile);
  const staged = read(stagedScene);
  obj(arr(staged.characters)[0]).idle_duration = 2;
  writeFileSync(stagedSceneFile, JSON.stringify(staged));
  const directionRecord = ['record', 'direction', '.', '--from', 'outputs/direction.next', '--direction', directionPath];
  try {
    const refused = createWithExit(dir, clock.now, 1, ...directionRecord);
    expect(refused.stderr.toString()).toMatch(/DIRECTION_COMPOSE_DURATION:.*post_timing.seconds=1.*report.characters\[0\].idle_duration=2/);
    expect(refused.stderr.toString()).toContain('--sha256 <sha256 printed by interview-options for this set>');
  } finally {
    writeFileSync(stagedSceneFile, originalScene);
  }
  cli(...directionRecord);
  return { dir, now: clock.now, firstComposition, outputs: treeFiles(dir, 'outputs') };
}

let windPrefix: ReturnType<typeof buildWindPrefix> | undefined;

function windAmendmentWalk(withReplacements: boolean) {
  // Each tail changes the project. Give it a private copy of the recorded prefix.
  const prefix = windPrefix ??= buildWindPrefix();
  const dir = join(tempDir('rig-create-wind-walk-'), 'project');
  cpSync(prefix.dir, dir, { recursive: true });
  expect(treeFiles(dir, 'outputs')).toEqual(prefix.outputs);
  const citations = obj(JSON.parse(readFileSync(join(dir, intentPath), 'utf8')).citations);
  const clock = windWalkProject(dir, prefix.now, citations);
  const { tick, read, put, project, cli, next, amend, putWind, pick, cite, authorScene } = clock;
  const { firstComposition } = prefix;
  const numbered = withReplacements ? retainedNumberedRig() : undefined;
  if (numbered) {
    put('project.json', { ...project(), versions: [numbered.version] });
    const path = join(dir, numbered.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, numbered.bytes);
  }
  const packedGates = arr(read('outputs/rig/check/build-report.json').gates).map(obj)
    .filter(gate => gate.atlas === 'packed');
  expect(packedGates).toEqual([expect.objectContaining({
    failures: [], stats: expect.objectContaining({ physicsConstraints: 1 }),
  })]);
  const recordedTake = () => obj(arr(read('outputs/direction/scene.json').characters)[0]);
  expect(recordedTake()).toMatchObject({ ...tiledActor, idle_duration: windIdleSeconds });

  for (const question of ['camera_depth', 'post_composition']) {
    amend('post-interview', 'interview-answer', question, `evidence/interview/wind-initial-${question.replaceAll('_', '-')}.json`,
      `Revisit the synthetic ${question} plan.`);
  }
  const latestCamera = pick('camera_depth', 'current');
  cite('camera', 'camera_depth', latestCamera);
  cli('plan', 'revise', 'camera', '.', '--by', 'agent', '--reason', 'Keep the camera plan after the confirmed pick.');
  cli('plan', 'revise', 'composition', '.', '--by', 'agent', '--reason', `Review the first selected ${windTakeSeconds}-second take.`);
  const compositionDraft = step(project(), 'composition');
  const latestPick = pick('post_composition', 'current', 'alternative');
  cite('composition', 'post_composition', latestPick);
  cli('advance', 'motion', '.');
  const beforeAmend = project();
  const { step_plans: priorPlans, ...priorInterview } = obj(beforeAmend.interview);
  const priorInterviewFiles = treeFiles(dir, 'evidence/interview');
  const directionPlanPath = 'plans/direction.md';
  const directionPlan = Buffer.from(`Keep the selected ${windTakeSeconds}-second take with the stationary backdrop.\n`);
  const directionPlanAwait = 'interview.step_plans[step=direction]';
  expect(arr(priorPlans).some(plan => obj(plan).step === 'direction')).toBe(false);
  expect(existsSync(join(dir, directionPlanPath))).toBe(false);
  const amendments = arr(beforeAmend.amendments).map(obj);
  expect(amendments.map(row => obj(row.target).id)).toEqual(['camera_depth', 'post_composition']);
  const at = (instant: unknown) => Date.parse(String(instant));
  expect(at(firstComposition.at)).toBeLessThan(at(amendments[0]!.at));
  expect(at(amendments[0]!.at)).toBeLessThan(at(latestCamera.at));
  expect(at(amendments[1]!.at)).toBeLessThan(at(compositionDraft.drafted_at));
  expect(at(compositionDraft.drafted_at)).toBeLessThan(at(latestPick.at));

  const repairMoves = (report: ReturnType<typeof nextProject>) => report.moves.filter(move =>
    /^rig-create plan (revise|replace) /.test(move.command ?? ''));
  const noInterviewMoves = (report: ReturnType<typeof nextProject>) => {
    const printed = formatNext(report);
    expect(report.refusals, printed).toEqual([]);
    expect(report.moves.filter(move => /^rig-create interview(?:-| )/.test(move.command ?? '')), printed).toEqual([]);
  };
  const noQuestions = (report: ReturnType<typeof nextProject>) => {
    noInterviewMoves(report);
    expect(report.moves.filter(move => move.role === 'human'), formatNext(report)).toEqual([]);
  };
  const baseline = next();
  noQuestions(baseline);
  expect(warning(baseline)).toBeUndefined();
  const genuine = repairMoves(baseline);
  expect(genuine).toEqual([expect.objectContaining({ field: 'plan.steps[composition]',
    command: `rig-create plan revise composition ${dir} --by agent --rests-on post_composition --reason '<why the revised row fits the current answer>'`,
  })]);

  const originalMotion = read(motionPath);
  const changeHash = putWind(2);
  const strengthWords = 'Increase only the wind strength.';
  amend('rigging', 'motion-track', 'wind', animations, strengthWords);
  const strengthAmendment = obj(arr(project().amendments).at(-1));
  expect(strengthAmendment).toMatchObject({ target: { stage: 'rigging', kind: 'motion-track', id: 'wind' },
    changes: [{ path: animations, sha256: changeHash }] });
  expect(at(latestPick.at)).toBeLessThan(at(strengthAmendment.at));

  let recordedParts = obj(beforeAmend.current).parts;
  if (withReplacements) {
    for (const channel of [0, 1]) {
      const replacement = replaceParts(dir, channel, cli);
      expect(replacement.replacement).toMatchObject({ previous: recordedParts, source: partsRoot });
      recordedParts = replacement;
    }
  }
  const resumed = next();
  noQuestions(resumed);
  expect(resumed).toMatchObject({ stage: 'motion', effective_stage: 'motion' });
  expect(repairMoves(resumed)).toEqual(genuine);
  expect(resumed.moves, formatNext(resumed)).toContainEqual(expect.objectContaining({
    field: 'plan.steps[motion].status', command: expect.stringContaining('rig-create step-status motion in-progress '),
  }));
  expect(resumed.warnings, formatNext(resumed)).toContainEqual(expect.objectContaining({
    code: 'OUTPUT_STALE', path: 'current.rig',
  }));
  expect(resumed.moves.some(move => move.field === 'current.motion'), formatNext(resumed)).toBe(false);
  if (numbered) {
    expect(hasNumberedOutputs(project())).toBe(true);
    expect(resumed.warnings, formatNext(resumed)).toContainEqual(expect.objectContaining({
      code: 'OUTPUT_STALE', path: 'current.direction',
    }));
  }
  expect(resumed.moves.filter(move => move.field === 'stage')).toEqual([]);
  const resetField = `amendments[${amendments.length}]`;
  const redoRows = (report: ReturnType<typeof nextProject>) => report.moves
    .filter(move => move.lapse?.target_field.startsWith('plan.steps['));
  for (const id of ['camera', 'composition']) expect(step(project(), id).status).toBe('pending');

  const runPrinted = printedMoveRunner(dir);
  const runnable = /^(?:\(cd |rig-create (?:advance |step-status |plan (?:propose direction|revise) |record (?:rig|motion|direction) |scene (?:write|stage-compose) |direction write ))/;
  const reason = 'The superseding pick explicitly holds the backdrop in place for the same tiled duration.';
  const executed = new Set<string>();
  let composedFrom: string | undefined;
  let directionPlanAt: string | undefined;
  let recorded = false;
  for (let i = 0; i < 24 && !recorded; i++) {
    const report = next();
    const printed = formatNext(report);
    noQuestions(report);
    const prematureRecord = report.moves.find(move => move.command?.startsWith('rig-create record direction ')
      && !move.command.includes(' --adopt '))?.command;
    if (!composedFrom && prematureRecord) {
      // Run a planted premature offer even when another move appears first.
      const before = readFileSync(join(dir, 'project.json'));
      const refused = runPrinted(prematureRecord, clock.now + 1000);
      const receipt = `${refused.stdout}${refused.stderr}`;
      expect(refused.exitCode, receipt).toBe(1);
      expect(receipt).toContain('DIRECTION_COMPOSE_RUN:');
      expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
      throw new Error(`Wind amendment walk offered record direction before compose at ${report.effective_stage}\n${receipt}\n${printed}`);
    }
    expect(redoRows(report).every(move => move.lapse?.source_field === resetField), printed).toBe(true);
    if (report.stage === 'motion' && warning(report)) {
      const record = project();
      const current = obj(record.current);
      const motionAt = at(obj(current.motion).at);
      const freshMotion = motionAt > at(strengthAmendment.at) && motionAt >= at(obj(current.rig).at) && motionAt <= clock.now
        && !report.warnings?.some(row => row.code === 'OUTPUT_STALE' && row.path === 'current.motion');
      const motionDone = step(record, 'motion').status === 'done';
      const advances = report.moves.filter(move => move.field === 'stage' && move.command !== null);
      expect(report.moves.filter(move => move.command !== null && (move.field === 'current.direction'
        || /^rig-create (?:scene (?:write|stage-compose)|direction write|record direction) /.test(move.command))), printed).toEqual([]);
      if (freshMotion && motionDone) {
        expect(advances.map(move => move.command), printed).toEqual([`rig-create advance direction ${dir}`]);
        if (report.warnings?.some(row => row.code === 'OUTPUT_STALE' && row.path === 'current.direction')) {
          expect(report.moves, printed).toContainEqual(expect.objectContaining({
            field: 'current.direction', command: null, act: expect.stringContaining('Run rig-create scene stage-compose '),
          }));
        }
      } else {
        expect(advances, printed).toEqual([]);
        if (!freshMotion) expect(report.moves, printed).toContainEqual(expect.objectContaining({
          field: 'current.motion', command: expect.stringContaining('rig-create record motion '),
        }));
        else expect(report.moves, printed).toContainEqual(expect.objectContaining({
          field: 'plan.steps[motion].status', command: expect.stringContaining('rig-create step-status motion '),
        }));
      }
    }
    const command = printed.split('\n')
      .map(line => /^  \[(?:agent|producer)\] \(.*? -> .*?\) (.*)$/.exec(line)?.[1])
      .find(line => line !== undefined && runnable.test(line));
    if (!command || executed.has(command)) {
      throw new Error(`Wind amendment walk stalled at ${report.effective_stage}${command ? ` after repeating ${command}` : ''}\n${printed}`);
    }
    executed.add(command);
    const proposingDirection = command.startsWith('rig-create plan propose direction ');
    if (proposingDirection) {
      expect(directionPlanAt, printed).toBeUndefined();
      expect(report.stage, printed).toBe('direction');
      expect(report.awaits, printed).toContain(directionPlanAwait);
      expect(report.moves.filter(move => move.awaits === directionPlanAwait), printed).toEqual([
        expect.objectContaining({
          field: 'interview.step_plans',
          command: `rig-create plan propose direction ${dir} --file '<plans/direction.md>' --by agent`,
        }),
      ]);
      writeFileSync(join(dir, directionPlanPath), directionPlan);
    }
    if (command.startsWith('rig-create scene write ')) authorScene(backdropHold);
    if (command.startsWith('rig-create scene stage-compose ') && existsSync(join(dir, build))) {
      renameSync(join(dir, build), join(dir, 'derived/compose-character-before-amendment'));
    }
    const composing = command.includes('&& rig-parts compose ');
    if (composing || /^rig-create (?:scene (?:write|stage-compose)|direction write|record direction) /.test(command)) {
      expect(report.stage, printed).toBe('direction');
    }
    if (composing) {
      expect(warning(report), printed).toContain('post_timing carried (');
      expect(warning(report), printed).toContain('camera_depth carried pending compose');
      expect(warning(report), printed).toContain('post_composition carried pending compose');
      expect(recordsDirection(report)).toBe(false);
    }
    recorded = command.startsWith('rig-create record direction ');
    if (recorded) {
      expect(warning(report), printed).toContain('camera_depth carried (');
      expect(warning(report), printed).toContain('post_composition carried (');
      expect(warning(report), printed).not.toContain('pending compose');
      expect(command).toContain(` --from ${composedFrom} --direction `);
    }
    const filled = command.replace("'<why the revised row fits the current answer>'", `'${reason}'`)
      .replace("'<plans/direction.md>'", directionPlanPath)
      .replace("'<frames-per-second>'", '1');
    const run = runPrinted(filled, tick());
    if (composing) {
      expect(run.exitCode, `${filled}\n${run.stdout}${run.stderr}`).toBe(0);
      expect(run.stdout.toString()).toMatch(verifiedSkip);
    } else if (run.exitCode !== 0) {
      throw new Error(`Wind amendment walk failed at ${report.effective_stage}: ${filled} (exit ${run.exitCode})\n${run.stdout}${run.stderr}\n${printed}`);
    }
    if (proposingDirection) {
      directionPlanAt = new Date(clock.now).toISOString();
      const planned = next();
      expect(planned.awaits, formatNext(planned)).not.toContain(directionPlanAwait);
    }
    if (composing) {
      const from = / --out (outputs\/direction\.next-[a-f0-9]{64}) /.exec(command)?.[1];
      expect(from, printed).toBeDefined();
      expect(existsSync(join(dir, from!, COMPOSE_RUN_PATH)), printed).toBe(true);
      composedFrom = from;
    }
  }
  if (!recorded) throw new Error(`Wind amendment walk exhausted its move limit\n${formatNext(next())}`);
  expect(executed.has(`rig-create advance direction ${dir}`)).toBe(true);

  const expectedMotion = structuredClone(originalMotion);
  const wind = obj(obj(expectedMotion.animations).wind);
  obj(arr(obj(arr(wind.tracks)[0]).keys)[1]).v = [2];
  expect(JSON.stringify(read(motionPath), null, 2)).toBe(JSON.stringify(expectedMotion, null, 2));
  const after = project();
  expect(after.advances).toEqual([...arr(beforeAmend.advances), expect.objectContaining({
    from_stage: 'motion', stage: 'direction', order: 'steps',
  })]);
  if (numbered) {
    expect(after.versions).toEqual([numbered.version]);
    expect(readFileSync(join(dir, numbered.path))).toEqual(numbered.bytes);
  }
  expect(step(after, 'motion').status).toBe('done');
  expect(obj(after.current).parts).toEqual(recordedParts!);
  expect(directionPlanAt).toBeDefined();
  const { step_plans: plans, ...interview } = obj(after.interview);
  expect(JSON.stringify(interview)).toBe(JSON.stringify(priorInterview));
  expect(plans).toEqual([...arr(priorPlans), expect.objectContaining({
    schema: 'rig-create/step-plan@1', step: 'direction', by: 'agent', at: directionPlanAt,
    path: directionPlanPath, sha256: sha256(directionPlan), bytes: directionPlan.length, feedback: [],
  })]);
  expect(readFileSync(join(dir, directionPlanPath))).toEqual(directionPlan);
  const amendmentWordsPath = 'evidence/interview/amend-wind-words.txt';
  const interviewFiles = treeFiles(dir, 'evidence/interview');
  expect(interviewFiles.filter(file => file.path !== amendmentWordsPath)).toEqual(priorInterviewFiles);
  expect(readFileSync(join(dir, amendmentWordsPath))).toEqual(Buffer.from(`${strengthWords}\n`));
  expect(obj(after.plan).replaced).toEqual([...arr(obj(beforeAmend.plan).replaced), expect.objectContaining({
    action: 'revised', reason, step: compositionDraft,
  })]);
  expect(obj(after.current).direction).toMatchObject({ at: new Date(clock.now).toISOString() });
  expect(recordedTake()).toMatchObject({ ...tiledActor, idle_duration: windIdleSeconds });
  expect(read(directionPath)).toMatchObject({ take: { duration: windTakeSeconds, loop: true },
    citations: { timing: { derived_from: 'composition', seconds: windIdleSeconds, loop: true } } });
  cli('interview', '--check', '.');
  const checked = next();
  const printed = formatNext(checked);
  noInterviewMoves(checked);
  expect(checked.moves.filter(move => move.role === 'human'), printed).toEqual([]);
  expect([...checked.awaits].sort(), printed).toEqual([
    'plan.steps[camera].status', 'plan.steps[composition].status', 'plan.steps[timing].status',
  ]);
  expect(repairMoves(checked)).toEqual([]);
}

test('#1239 next drives a strength-only wind rebuild with a genuine superseding pick',
  () => windAmendmentWalk(false), 325_000);
test('#1239 next drives a strength-only wind rebuild after two recorded Parts replacements with retained numbered output',
  () => windAmendmentWalk(true), 325_000);

const depthHelp = producer(import.meta.dir, partsCli, 'depth-apply', '--help', '--source-sha256', '0'.repeat(64));
const signedDepthUnavailable = depthHelp.exitCode === 2
  && depthHelp.stdout.toString().includes('depth-apply does not take "--source-sha256"');
if (depthHelp.exitCode !== 0 && !signedDepthUnavailable) {
  throw new Error(`rig-parts depth-apply capability probe exited ${depthHelp.exitCode}\n${depthHelp.stdout}${depthHelp.stderr}`);
}
const depthWalkTest = signedDepthUnavailable ? test.skip : test;

depthWalkTest('#1282 next returns to done after a recorded depth-only Parts replacement without re-asking', async () => {
  const dir = join(realpathSync(tempDir('create-depth-rebuild-')), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const bytes = (path: string) => readFileSync(join(dir, path));
  const read = (path: string) => JSON.parse(bytes(path).toString()) as JsonObject;
  const put = (path: string, value: JsonObject) => writeFileSync(join(dir, path), JSON.stringify(value));
  const project = () => read('project.json');
  const current = () => obj(project().current);
  const prior = project();
  const original = obj(prior.current);
  const priorEvidence = treeFiles(dir, 'evidence');
  const priorCitations = obj(read(directionPath).citations);
  expect(Object.keys(priorCitations)).toEqual(['composition']);
  let now = EXAMPLE_NOW;
  const cli = (...args: string[]) => create(dir, now += 1000, ...args);
  const runPrinted = printedMoveRunner(dir);
  const nextWith = (refusals: { code: string; field: string }[]) => {
    const report = JSON.parse(cli('next', '.', '--json')) as ReturnType<typeof nextProject>;
    const printed = formatNext(report);
    expect(report.refusals.map(({ code, field }) => ({ code, field })), printed).toEqual(refusals);
    expect(report.moves.filter(move => move.role === 'human' || move.unanswered_by_record
      || /^rig-create (?:interview(?:-| )|signoff )/.test(move.command ?? '')), printed).toEqual([]);
    return report;
  };
  const next = () => nextWith([]);
  const stale = (report: ReturnType<typeof nextProject>) => (report.warnings ?? [])
    .filter(row => row.code === 'OUTPUT_STALE').map(row => row.path);
  const execute = (command: string, report: ReturnType<typeof nextProject>) => {
    const run = runPrinted(command, now += 1000);
    const composing = command.includes(' && rig-parts compose --scene ');
    expect(run.exitCode, `${command}\n${run.stdout}${run.stderr}\n${formatNext(report)}`).toBe(0);
    if (composing) expect(run.stdout.toString()).toMatch(verifiedSkip);
  };
  const accepted = (report: ReturnType<typeof nextProject>) => {
    expect(report, formatNext(report)).toMatchObject({
      stage: 'accepted', effective_stage: 'accepted', accepted: true, awaits: [],
      moves: [expect.objectContaining({
        role: 'agent', field: 'current.rig', command: expect.stringContaining('rig-create handoff '),
      })],
    });
    expect(report.direction_intent_follow_up).toBeUndefined();
  };
  const baseline = next();
  accepted(baseline);
  expect(stale(baseline)).toEqual([]);

  const fixedConfig = 'specs/rig/config.json';
  const turnConfig = 'specs/rig/depth-rebuild-assembly.json';
  const staged = 'outputs/parts.next';
  const rigStage = 'outputs/rig.next';
  const sheetName = 'lantern_depth.png';
  const sheet = `${partsRoot}/parts/${sheetName}`;
  const model = 'outputs/rig/check/build/skeleton.model.json';
  const turn = { body: { bone: 'body', pivot: 15, roles: { lantern: 'surface' } } };
  put(turnConfig, { ...read(fixedConfig), turn });
  produce(dir, partsCli, 'assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers',
    '--config', turnConfig, '--out', staged);
  produce(dir, partsCli, 'check-parts', '--parts', `${staged}/rig`, '--out', `${staged}/check`);
  cli('record', 'parts', '.', '--from', staged, '--config', turnConfig);
  expect(current()).toEqual({ ...original, parts: expect.objectContaining({ built_from: expect.arrayContaining([
    { path: turnConfig, sha256: sha256(bytes(turnConfig)) },
  ]) }) });
  const part = arr(read(`${partsRoot}/parts.json`).parts).map(obj).find(row => row.name === 'lantern')!;
  const width = Number(part.w), height = Number(part.h);
  const colours = () => treeFiles(dir, `${partsRoot}/parts`).filter(file => file.path.endsWith('.png') && file.path !== sheet);
  const colourBefore = colours();
  const { replacementTreeDigest, readReplacementRecord } = load('@rig-c/parts/replace-parts') as
    ReturnType<typeof import('../src/record-replacement.ts').partsReplacementApi>;
  const binding = (path: string) => ({ path, sha256: sha256(bytes(path)) });

  const recordDepth = (pass: string, median: number) => {
    const before = current();
    const sourceDigest = replacementTreeDigest(join(dir, partsRoot));
    const input = `derived/depth-rebuild-${pass}`;
    const bundle = `specs/rig/depth-rebuild-${pass}`;
    const recipe = `${input}/recipe.json`;
    const map = `${input}/lantern.json`;
    const generatedConfig = `${bundle}/config.json`;
    mkdirSync(join(dir, input), { recursive: true });
    put(recipe, { spec: 'rig-parts-depth/1', prepare: { longSide: 64, paddingFraction: 0, padding: 0 },
      groups: { body: { near: 'white', zScale: 30, pivot: 15 } },
      parts: { lantern: { map: 'lantern.json', source: 'depth', frame: 'part', group: 'body', median, relief: 2 } }, clear: [] });
    put(map, { spec: 'rig-parts-map/1', width, height, channels: 1,
      data: Array.from({ length: width * height }, (_, i) => i / (width * height)) });
    produce(dir, partsCli, 'depth-prepare', '--parts', partsRoot, '--config', recipe, '--out', `${input}/prepared`);
    produce(dir, partsCli, 'depth-bind', '--map', map, '--input', `${input}/prepared/lantern.png`, '--part', 'lantern');
    produce(dir, partsCli, 'depth-apply', '--parts', partsRoot, '--manifest', `${input}/prepared/manifest.json`,
      '--config', recipe, '--rig-config', turnConfig, '--out', bundle, '--source-sha256', sourceDigest);
    const depthReport = read(`${bundle}/depth-report.json`);
    expect(depthReport.spec).toBe('rig-parts-depth-report/1');
    const [depthRow, ...otherRows] = arr(depthReport.parts).map(obj);
    expect(otherRows).toEqual([]);
    expect(depthRow).toMatchObject({ part: 'lantern', median, sheetSha256: binding(`${bundle}/set/parts/${sheetName}`).sha256 });
    expect(read(generatedConfig)).toMatchObject({ turn });
    const pointer = read(`${bundle}/set/parts.json`).replacement_record;
    expect(pointer).toBe(`.parts-replacements/${sourceDigest}.json`);
    const receipt = bytes(`${bundle}/set/${pointer}`);
    const replacement = readReplacementRecord(receipt);
    expect(replacement).toMatchObject({ change: 'depth', source_sha256: sourceDigest,
      rederived: ['parts.json', `parts/${sheetName}`].sort(), omitted: [] });
    mkdirSync(join(dir, staged));
    renameSync(join(dir, bundle, 'set'), join(dir, staged, 'rig'));
    produce(dir, partsCli, 'check-parts', '--parts', `${staged}/rig`, '--out', `${staged}/check`);
    cli('record', 'parts', '.', '--from', staged, '--replacement-record', `${staged}/rig/${pointer}`);
    const parts = obj(current().parts);
    expect(parts).toMatchObject({
      replacement: { change: 'depth', previous: before.parts, source: partsRoot,
        source_sha256: sourceDigest, result_sha256: replacement.result_sha256 },
      run: { path: `${partsRoot}/${pointer}`, sha256: sha256(receipt) },
    });
    expect(current()).toEqual({ ...before, parts });
    expect(bytes(`${partsRoot}/${pointer}`)).toEqual(receipt);
    expect(colours()).toEqual(colourBefore);
    expect(parts.files).toContainEqual(expect.objectContaining(binding(sheet)));
    return generatedConfig;
  };

  const rebuildRig = (pass: string, generatedConfig: string, replayConfig?: string) => {
    const report = next();
    const printed = formatNext(report);
    process.stdout.write(`\n${pass} Parts recorded\n${printed}\n`);
    expect(stale(report), printed).toEqual(['current.rig', 'current.motion', 'current.direction']);
    const move = report.moves[0];
    expect(move?.field, printed).toBe('current.rig');
    expect(report.moves.filter(row => row.command && row.field === 'current.direction'), printed).toEqual([]);
    // Use the generated config when the seed replay names the public fixed-view
    // config. The revision starts from a rig that already uses a compatible config.
    const config = move?.command ? replayConfig ?? generatedConfig : generatedConfig;
    if (move?.command) {
      const offeredConfig = replayConfig ?? fixedConfig;
      expect(move.command, printed).toContain(`rig-parts rig --config ${offeredConfig} --parts ${partsRoot} --out ${rigStage}`);
      expect(move.command, printed).toContain(`rig-parts check --rig ${rigStage}`);
      expect(move.command, printed).toContain(`--from ${rigStage} --config ${offeredConfig}`);
      if (replayConfig === undefined) {
        const refused = producer(dir, partsCli, 'rig', '--config', fixedConfig, '--parts', partsRoot, '--out', 'derived/old-config-rig');
        const diagnostic = `${refused.stdout}${refused.stderr}`;
        expect(refused.exitCode, diagnostic).not.toBe(0);
        expect(diagnostic).toContain('ASSEMBLY_CONFIG_STALE');
        expect(existsSync(join(dir, 'derived/old-config-rig'))).toBe(false);
        expect(move.command.split(`--config ${fixedConfig}`)).toHaveLength(3);
      }
      execute(move.command.replaceAll(`--config ${offeredConfig}`, `--config ${config}`), report);
    } else {
      expect(move?.act, printed).toContain('The recorded Parts replacement superseded this rig.');
      if (move?.command === null) {
        expect(move.act, printed).toContain(`Run rig-parts rig and rig-parts check with --parts ${partsRoot}`);
      }
      produce(dir, partsCli, 'rig', '--config', config, '--parts', partsRoot, '--out', rigStage);
      produce(dir, partsCli, 'check', '--rig', rigStage, '--parts', partsRoot, '--source', 'inputs/painting.png',
        '--page-edges', 'free', '--pack-shape', 'polygon', '--requirements', requirements, '--no-extremes', '--out', `${rigStage}/check`);
      cli('record', 'rig', '.', '--from', rigStage, '--config', config);
    }
    const live = current();
    const rig = obj(live.rig);
    expect(rig.built_from).toEqual(expect.arrayContaining([
      { path: 'outputs/parts', sha256: obj(live.parts).files_sha256 }, binding(config),
    ]));
    const sidecar = 'outputs/rig/depth_sheets.json';
    expect(rig.files).toContainEqual(expect.objectContaining(binding(sidecar)));
    const depth = read(sidecar);
    expect(depth.spec).toBe('rig-parts-depth-sheets/1');
    const [row, ...otherSheets] = arr(depth.parts).map(obj);
    expect(otherSheets).toEqual([]);
    expect(row?.part).toBe('lantern');
    expect(obj(row?.depth)).toMatchObject({ image: sheetName, near: 'white', zScale: 30 });
    expect(read('outputs/rig/check/check.json').PASS).toBe(true);
  };

  const rebuildTake = async (pass: string, previousMotion: JsonObject): Promise<{ acceptance: JsonObject; reviewJob: JsonObject }> => {
    const afterRig = next();
    const printed = formatNext(afterRig);
    expect(stale(afterRig), printed).toEqual(['current.motion', 'current.direction']);
    const motionMove = afterRig.moves.find(move => move.field === 'current.motion');
    expect(motionMove?.command, printed).not.toBeNull();
    expect(motionMove?.command ?? '', printed).toContain('rigc render ');
    expect(motionMove?.command ?? '', printed).toContain('rig-create record motion ');
    execute(motionMove!.command!, afterRig);
    const motion = obj(current().motion);
    expect(motion.at).not.toBe(previousMotion.at);
    expect(motion.built_from).toContainEqual(binding(model));

    const directionMoves: string[] = [];
    let composedFrom: string | undefined;
    for (let i = 0; i < 5 && !directionMoves.includes('record direction'); i++) {
      const report = next();
      const formatted = formatNext(report);
      expect(stale(report), formatted).toEqual(['current.direction']);
      const [move, ...other] = report.moves.filter(row => row.command !== null);
      expect(other, formatted).toEqual([]);
      const command = move?.command ?? '';
      if (command.startsWith('rig-create scene stage-compose ')) {
        renameSync(join(dir, build), join(dir, `derived/compose-character-before-${pass}`));
        directionMoves.push('stage-compose');
      } else if (command.includes('&& rig-parts compose ')) {
        composedFrom = / --out (outputs\/direction\.next-[a-f0-9]{64}) /.exec(command)?.[1];
        expect(composedFrom, formatted).toBeDefined();
        expect(warning(report), formatted).toContain('post_composition carried pending compose');
        directionMoves.push('compose');
      } else if (command.startsWith('rig-create record direction ')) {
        expect(composedFrom, formatted).toBeDefined();
        expect(command, formatted).toContain(`--from ${composedFrom} --direction ${directionPath}`);
        expect(existsSync(join(dir, composedFrom!, COMPOSE_RUN_PATH)), formatted).toBe(true);
        expect(warning(report), formatted).toContain('post_composition carried (');
        directionMoves.push('record direction');
      } else if (!/^rig-create (?:scene|direction) write /.test(command)) {
        throw new Error(`Depth replacement walk stalled at ${report.effective_stage}\n${formatted}`);
      }
      execute(command, report);
    }
    expect(directionMoves).toEqual(['stage-compose', 'compose', 'record direction']);
    const direction = obj(current().direction);
    expect(direction.run).toEqual(binding(`outputs/direction/${COMPOSE_RUN_PATH}`));
    expect(direction.built_from).toEqual(expect.arrayContaining([
      binding(model), binding(`${partsRoot}/parts.json`), { path: 'outputs/motion', sha256: motion.files_sha256 },
    ]));
    expect(read(directionPath).citations).toEqual(priorCitations);

    // The acceptance cites the earlier direction: publish the new one and accept again, with no owner words.
    const unpublished = [{ code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', field: 'current.direction' }];
    const advance = `rig-create advance accepted ${shellWord(dir)}`;
    const toPublish = nextWith(unpublished);
    expect(toPublish.moves.map(move => move.command), formatNext(toPublish)).toEqual([directionPublicationMove(dir), advance]);
    await withPublishedCurrentDirection(dir, now += 1000, () => {
      const toAccept = nextWith(unpublished);
      expect(toAccept.moves.map(move => move.command), formatNext(toAccept)).toEqual([advance]);
      execute(advance, toAccept);
      const toClose = next();
      expect(toClose.moves.map(move => move.command), formatNext(toClose)).toEqual([
        `rig-create job close ${shellWord(dir)}`, `rig-create handoff ${shellWord(dir)} --json`,
      ]);
    });
    cli('interview', '--check', '.');
    const done = next();
    expect(stale(done), formatNext(done)).toEqual([]);
    accepted(done);
    const acceptance = obj(arr(project().advances).at(-1));
    expect(acceptance).toMatchObject({ from_stage: 'accepted', stage: 'accepted' });
    expect(obj(acceptance.direction_publication).seeded).toBeUndefined();
    // job open records the Review job it published through; closing the job keeps the reference.
    const reviewJob = obj(project().review_job);
    expect(Object.keys(reviewJob).sort()).toEqual(['jobId', 'origin']);
    expect(reviewJob.jobId).toBe(obj(acceptance.direction_publication).job_id);
    expect(String(reviewJob.origin)).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    return { acceptance, reviewJob };
  };

  // Establish an accepted turn-compatible baseline before reapplying depth.
  const seedConfig = recordDepth('seed', 14);
  rebuildRig('seed', seedConfig);
  const { acceptance: seedAcceptance, reviewJob: seedJob } = await rebuildTake('seed', obj(original.motion));
  const before = current();
  const seedSheet = binding(sheet);
  const seedReceipt = obj(obj(before.parts).run);
  expect(project()).toEqual({ ...prior, current: before, advances: [...arr(prior.advances), seedAcceptance], review_job: seedJob });

  const revisedConfig = recordDepth('revision', 15);
  expect(binding(sheet).sha256).not.toBe(seedSheet.sha256);
  expect<JsonObject>(binding(String(seedReceipt.path))).toEqual(seedReceipt);
  expect(bytes(revisedConfig)).toEqual(bytes(seedConfig));
  rebuildRig('revision', revisedConfig, seedConfig);
  const { acceptance: revisionAcceptance, reviewJob: revisionJob } = await rebuildTake('revision', obj(before.motion));
  const after = current();
  for (const kind of ['rig', 'motion', 'direction']) expect(obj(after[kind]).at).not.toBe(obj(before[kind]).at);
  expect(project()).toEqual({ ...prior, current: after, advances: [...arr(prior.advances), seedAcceptance, revisionAcceptance],
    review_job: revisionJob });
  expect(treeFiles(dir, 'evidence')).toEqual(priorEvidence);
}, 240_000);

test('#1270 a same-rig motion-track amendment waits for fresh motion before carrying post answers', () => {
  const dir = legacyFixture();
  const project = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  let now = EXAMPLE_NOW;
  const cli = (...args: string[]) => create(dir, now += 1000, ...args);
  cli('plan', 'revise', 'constraints', '.', '--by', 'agent', '--no-physics-required',
    '--reason', 'The retained rig has zero physics constraints in its packed build report.');
  const original = project();
  const rig = obj(original.current).rig;
  const words = 'evidence/interview/motion-amendment-words.txt';
  writeFileSync(join(dir, words), 'Rerender the recorded idle with the same rig.\n');
  cli('amend', 'rigging', '.', '--kind', 'motion-track', '--target', 'idle', '--change', 'specs/motion/loop-seam.json',
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent');
  expect(nextProject(dir, now).moves).toContainEqual(expect.objectContaining({
    command: `rig-create step-status motion in-progress ${dir} --by agent`,
  }));
  for (const status of ['in-progress', 'done']) cli('step-status', 'motion', status, '.', '--by', 'agent');
  cli('advance', 'motion', '.');
  const waiting = nextProject(dir, now);
  expect(waiting.refusals).toEqual([]);
  expect(warning(waiting)).toBeUndefined();
  expect(reasks(waiting)).toEqual([]);
  expect(waiting.moves.some(move => move.field === 'current.motion')).toBe(true);
  expect(waiting.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);
  expect(recordsDirection(waiting)).toBe(false);
  const recordFile = join(dir, 'project.json');
  const beforeAdvance = readFileSync(recordFile);
  expect(() => advanceCommand(['direction', dir], now)).toThrow(expect.objectContaining({
    code: 'JOB_PUBLICATION_INVALID', message: expect.stringContaining('current.motion'),
  }));
  expect(readFileSync(recordFile)).toEqual(beforeAdvance);

  renderIdle(dir);
  cli('record', 'motion', '.', '--from', 'outputs/motion.next');
  const carried = nextProject(dir, now);
  expect(carried.refusals).toEqual([]);
  expect(reasks(carried)).toEqual([]);
  expect(warning(carried)).toContain('post_timing carried (');
  expect(warning(carried)).toContain('camera_depth carried pending compose');
  expect(warning(carried)).toContain('post_composition carried pending compose');
  expect(recordsDirection(carried)).toBe(false);
  const after = project();
  expect(obj(after.current).rig).toEqual(rig!);
  expect(after.interview).toEqual(original.interview!);
  expect(obj(after.plan).replaced).toEqual(obj(original.plan).replaced);
}, 30_000);

test('#1270 a rigging config-field amendment retains the full reset', () => {
  const dir = legacyFixture();
  const project = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const before = project();
  const words = 'evidence/interview/config-amendment-words.txt';
  writeFileSync(join(dir, words), 'Revisit the rig configuration.\n');
  create(dir, EXAMPLE_NOW, 'amend', 'rigging', '.', '--kind', 'config-field', '--target', 'bones', '--change', 'specs/rig/config.json',
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(EXAMPLE_NOW).toISOString(), '--relayed-by', 'agent');
  const after = project();
  for (const id of ['bones', 'meshes', 'constraints', 'motion', ...postRows.map(([row]) => row)]) {
    expect(step(before, id)).toHaveProperty('status', 'done');
    expect(step(after, id)).toEqual({ ...step(before, id), status: 'pending' });
  }
  expect(after.interview).toEqual(before.interview!);
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(next).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', refusals: [] });
  expect(next.moves).toContainEqual(expect.objectContaining({
    command: `rig-create step-status bones in-progress ${dir} --by agent`,
  }));
  expect(warning(next)).toBeUndefined();
});
