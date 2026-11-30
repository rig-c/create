import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { stageCompose } from '../src/scene-stage-compose.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj } from './fixtures.ts';

const scenePath = 'specs/direction/compose-scene.json';
const directionPath = 'specs/direction/direction.json';
const intentPath = 'specs/direction/intent.json';
const motionPath = 'outputs/rig/motion.json';
const choicePath = 'evidence/interview/post_composition.json';
const build = 'derived/compose-character';
const seamFlags = ['--loop-seam-bar', '8,0', '--loop-seam-cap', '12'];
const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));

function setup(change: 'strength' | 'removed' | 'added' | 'camera' | 'idle' | 'derived', stage = change === 'strength' ? 'accepted' : 'post') {
  const dir = fixture(project => {
    if (stage === 'accepted') return; // Also exercise a stale direction on an accepted project.
    project.stage = stage;
    project.advances = arr(project.advances).filter(move => !['direction-review', 'accepted'].includes(String(obj(move).stage)));
    project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
  }, 'example-current/project.json');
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
  const guide = obj(composition.guide);
  const value = obj(guide.value);
  const compose = obj(value.compose);
  obj(compose.character).with_idle = { wind: 2 };
  compose.idle = { duration: 4 };
  const scene = read(scenePath);
  Object.assign(obj(arr(scene.characters)[0]), obj(compose.character));
  obj(obj(scene.animations).idle).duration = 4;
  if (change === 'camera') scene.camera = { tracks: { idle: [{ t: 0, zoom: 1 }] } };
  const sceneBinding = write(scenePath, scene);
  if (change === 'camera') compose.camera_scene = sceneBinding;
  const set = read(choicePath);
  const [selected] = arr(obj(arr(set.asks)[0]).options).map(obj);
  selected!.fragment = value;
  selected!.reason = 'The take lasts 4 seconds.';
  obj(guide.choice).set = write(choicePath, set);
  const signoff = arr(project.signoffs).map(obj).find(row => row.stage === 'post-interview')!;
  signoff.answer_hashes = selectAnswerHashes(dir, project, signoff)!;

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
  if (change === 'camera') appendFileSync(join(dir, scenePath), ' ');
  return { dir, read, write, originalMotion };
}

const warning = (next: ReturnType<typeof nextProject>) => next.warnings?.find(row => row.code === 'POST_REBUILD_ANSWERS_CARRIED')?.message;
const reasks = (next: ReturnType<typeof nextProject>) => next.moves.filter(move => move.command?.startsWith('rig-create interview-options '));
const composeMove = (next: ReturnType<typeof nextProject>) => next.moves.find(move => move.command?.includes(' && rig-parts compose '));
const recordsDirection = (next: ReturnType<typeof nextProject>) => next.moves.some(move => move.command?.startsWith('rig-create record direction '));
const refusalGuidance = 'If Parts refuses, read the failure code in the terminal, register fresh option sets for camera_depth and post_composition with interview-options, and re-answer both with the owner.';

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
  expect(command).toBe(`(cd ${dir} && rig-parts compose --scene ${scenePath} --out ${from} ${seamFlags.join(' ')})`);
  return from!;
}

function create(dir: string, now: number, ...args: string[]): string {
  const command = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString(), ...args];
  const result = Bun.spawnSync(command, { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) {
    throw new Error(`${command.map(arg => JSON.stringify(arg)).join(' ')} exited ${result.exitCode}\n${result.stdout}${result.stderr}`);
  }
  return result.stdout.toString();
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

  const result = Bun.spawnSync([process.execPath, partsCli, 'compose', '--scene', scenePath, '--out', from, ...seamFlags],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode, result.stdout.toString() + result.stderr.toString()).toBe(0);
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

test('both carried choices can be registered afresh and re-answered through owner chat while compose is pending', () => {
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

  const questions = ['camera_depth', 'post_composition'] as const;
  const item = (id: typeof questions[number]) => arr(obj(obj(read('project.json').interview).post).items).map(obj)
    .find(row => row.id === id)!;
  const sets = questions.map(question => {
    const original = read(`evidence/interview/${question}.json`);
    if (question === 'post_composition') {
      const [, alternative] = arr(obj(arr(original.asks)[0]).options).map(obj);
      const compose = obj(obj(alternative!.fragment).compose);
      obj(compose.character).with_idle = { wind: 2 };
      compose.idle = { duration: 4 };
      alternative!.reason = 'The take lasts 4 seconds.';
    }
    const id = `${question}-after-rebuild`;
    const set = write(`evidence/interview/${id}.json`, {
      ...original, id, context: next.post_option_context!, drafted_at: new Date(EXAMPLE_NOW).toISOString(),
    });
    expect(JSON.parse(create(dir, EXAMPLE_NOW, 'interview-options', question, '.', '--file', set.path))).toEqual(set);
    return { question, set };
  });
  for (const { question, set } of sets) expect(item(question).pending_options).toEqual(set);
  const registered = nextProject(dir, EXAMPLE_NOW);
  expect(registered.refusals).toEqual([]);
  for (const question of questions) {
    expect(registered.moves).toContainEqual(expect.objectContaining({
      command: expect.stringContaining(`rig-create interview-answer ${question} `),
    }));
  }
  expect(composeMove(registered)).toBeUndefined();
  expect(recordsDirection(registered)).toBe(false);

  for (const [index, { question, set }] of sets.entries()) {
    const now = EXAMPLE_NOW + index + 1;
    const path = `evidence/interview/${question}-owner.txt`;
    const ownerWords = `Keep the proposed ${question} for the rebuilt rig.\n`;
    writeFileSync(join(dir, path), ownerWords);
    const answer = JSON.parse(create(dir, now, 'interview-answer', question, '.', '--set', set.path, '--sha256', set.sha256,
      '--pick', `${question}=keep`, '--by', 'owner', '--owner-chat', path,
      '--said-at', new Date(now).toISOString(), '--relayed-by', 'agent'));
    expect(answer).toMatchObject({ source: 'owner chat, relayed', owner_words: ownerWords, choice: { set } });
    expect(item(question).guide).toEqual(answer);
    expect(item(question).pending_options).toBeUndefined();
  }
  const reanswered = nextProject(dir, EXAMPLE_NOW + sets.length);
  expect(reanswered.refusals).toEqual([]);
  expect(warning(reanswered) ?? '').not.toMatch(/camera_depth carried|post_composition carried/);
  expect(recordsDirection(reanswered)).toBe(false);
  expect(existsSync(join(dir, from))).toBe(false);
}, 25_000);

test.each([['removed', 'extra ["wind"]'], ['added', 'missing ["gust"]']] as const)(
  'a %s physics clip re-asks composition before starting Parts', (change, diagnostic) => {
    const { dir } = setup(change);
    const next = nextProject(dir, EXAMPLE_NOW);
    expect(reasks(next).map(({ act }) => act)).toEqual([expect.stringContaining('COMPOSE_WIND_DECLARATION:')]);
    expect(reasks(next)[0]!.act).toContain(diagnostic);
    expect(composeMove(next)).toBeUndefined();
  });

test('changed selected camera scene bytes re-ask camera and the composition that owns the binding', () => {
  const { dir } = setup('camera');
  const next = nextProject(dir, EXAMPLE_NOW);
  expect(reasks(next).map(({ field, act }) => [field, act])).toEqual([
    ['interview.post.items[camera_depth].guide', expect.stringContaining('INTERVIEW_CAMERA_SCENE_INVALID:')],
    ['interview.post.items[post_composition].guide', expect.stringContaining('INTERVIEW_CAMERA_SCENE_INVALID:')],
  ]);
  expect(composeMove(next)).toBeUndefined();
});

test('an idle period change re-asks timing while a bound matching derived citation carries it', () => {
  const changed = nextProject(setup('idle').dir, EXAMPLE_NOW);
  expect(reasks(changed).map(({ act }) => act)).toEqual([expect.stringContaining('POST_TIMING_TILED_MISMATCH:')]);
  const derived = nextProject(setup('derived').dir, EXAMPLE_NOW);
  expect(reasks(derived)).toEqual([]);
  expect(warning(derived)).toContain('post_timing carried (its derived citation matches');
});
