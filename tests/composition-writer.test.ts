import { queryScenePlacement } from '@rig-c/parts/scene-placement';
import { beforeAll, describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { generateExampleCurrent } from '../scripts/generate-example-current.ts';
import { checkProject } from '../src/check.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { choiceVerbatim, optionContext } from '../src/choices.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { COMPOSE_CHECK_PATH, CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH } from '../src/motion-loop-seam.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { currentTargetFor } from '../src/signoff-target.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { ownerChatArgs, run, tempDir, treeDigest } from './helpers.ts';

const manualScene = 'specs/direction/compose-scene.json';
const manualIntent = 'specs/direction/intent.json';
const optionPath = 'evidence/interview/post_composition.json';
const words = '  이번에는 중앙으로 해 주세요.\nUse the centered take.\n';
const example = resolve(import.meta.dir, '../templates/example-current');
const atCli = join(import.meta.dir, 'cli-at.ts');

describe('#1598 next guides a writer-produced composition', () => {
  const root = tempDir('rig-create-placement-walk-', { scope: 'suite' });
  const bin = join(root, 'bin');
  let pendingProject: string;

  beforeAll(() => {
    mkdirSync(bin);
    writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
    pendingProject = generateExampleCurrent(join(root, 'seed'), 'post_composition');
  }, 150_000);

  function pick(name: string, y: number, setId = 'placement-crop',
    { installWrapper = false, seedHistoricalPick = false } = {}) {
    const dir = join(root, name);
    cpSync(pendingProject, dir, { recursive: true });
    if (installWrapper) {
      const localBin = join(dir, 'node_modules/.bin');
      mkdirSync(localBin, { recursive: true });
      writeFileSync(join(localBin, 'rig-create'), '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
    }
    let now = EXAMPLE_NOW;
    const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
    const invoke = (argv: string[]) => {
      const child = Bun.spawnSync(argv, {
        cwd: dir, stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
        env: { ...process.env, CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli,
          CREATE_TEST_AT: new Date(now).toISOString(),
          PATH: [bin, resolve(import.meta.dir, '../node_modules/.bin'), process.env.PATH ?? ''].join(delimiter) },
      });
      expect(child.exitCode, `${argv.join(' ')}\n${child.stdout}\n${child.stderr}`).toBe(0);
      return child.stdout.toString();
    };
    const execute = (command: string) => { invoke(['sh', '-c', command]); now += 1000; };
    const next = () => JSON.parse(invoke(['rig-create', 'next', dir, '--json'])) as NextReport;
    const nextText = () => invoke(['rig-create', 'next', dir]);
    const offered = (predicate: (command: string) => boolean) => {
      const report = next();
      const move = report.moves.find(row => row.command && predicate(row.command));
      expect(move?.command, JSON.stringify(report)).toBeString();
      return move!.runnable_command ?? move!.command!;
    };
    let registered: { path: string; sha256: string } | undefined;
    if (y !== 0) {
      const set = read(optionPath);
      set.id = setId;
      set.drafted_at = new Date(now).toISOString();
      set.context = optionContext(read('project.json'), 'post-interview', now, dir);
      const option = arr(obj(arr(set.asks)[0]).options).map(obj).find(row => row.id === 'keep')!;
      obj(obj(obj(option.fragment).compose).character).offset = [0, y];
      const path = `evidence/interview/${setId}.json`;
      writeFileSync(join(dir, path), JSON.stringify(set));
      registered = JSON.parse(invoke(['rig-create', 'interview-options', 'post_composition', dir, '--file', path]));
      now += 1000;
    }
    const wordsFile = 'scratch/placement-pick.txt';
    const saidAt = new Date(now).toISOString();
    writeFileSync(join(dir, wordsFile), 'Use the first offered position.\n');
    if (seedHistoricalPick) {
      // Exercise post-pick recovery for a choice the preflight now sends to redraft.
      if (!registered) throw new Error('historical pick requires a freshly registered set');
      invoke(['rig-create', 'interview-answer', 'post_composition', dir, '--set', registered.path, '--sha256', registered.sha256,
        '--pick', 'post_composition=keep', '--by', 'owner', '--owner-chat', wordsFile, '--said-at', saidAt, '--relayed-by', 'agent']);
      now += 1000;
    } else {
      execute(offered(command => command.includes('interview-answer post_composition')
        && command.includes('post_composition=<option-id>'))
        .replace('<option-id>', 'keep').replace('<words file>', wordsFile)
        .replace('<owner>', 'owner').replace('<operator>', 'agent').replace('<ISO date>', saidAt));
    }
    execute(offered(command => command.includes('plan add composition')));
    const writer = () => offered(command => command.includes('scene write') && command.includes('--from-composition'));
    return {
      dir, invoke, execute, next, nextText, offered, read, writer, now: () => now,
      stage: (path: string) => invoke(['rig-create', 'scene', 'stage-compose', dir, '--compose-scene', path]),
    };
  }

  test('a crop gets the clipped writer and seals the exact scene Parts says can clip', () => {
    const project = pick('crop', 60);
    const writer = project.writer();
    expect(writer).toEndWith('--from-composition --canvas-clip');
    project.execute(writer);
    const source = String(obj(project.read(CURRENT_SCENE_PATH).compose).path);
    expect(obj(arr(project.read(source).characters)[0]).canvas_clip).toBe(true);
    expect(project.next().moves.some(row => row.command?.includes(`rig-parts compose --scene ${source} `))).toBe(true);
    project.stage(source);
    expect(queryScenePlacement(join(project.dir, source))).toEqual([
      { id: 'actor', bounds: [0, 60, 128, 188], overflow: true, clip: 'ok' },
    ]);
  });

  test('a plain seal for a crop gets the clipped writer before any compose', () => {
    const project = pick('plain-seal', 60);
    project.execute(project.writer().replace(/ --canvas-clip$/, ''));
    const moves = project.next().moves;
    expect(moves.find(row => row.field === CURRENT_SCENE_PATH)?.command).toEndWith('--from-composition --canvas-clip');
    expect(moves.some(row => row.command?.includes('rig-parts compose --scene'))).toBe(false);
  });

  test('an inside pick keeps the plain writer', () => {
    expect(pick('inside', 0).writer()).toEndWith('--from-composition');
  });

  test('#1550 row 13 registers a scene plate using the origin named by next', () => {
    const project = pick('scene-plate-registration', 0);
    const plate = 'inputs/alternate-background.png';
    cpSync(join(project.dir, 'inputs/background.png'), join(project.dir, plate));
    const set = project.read(optionPath);
    set.id = 'alternate-backdrop';
    set.drafted_at = new Date(project.now()).toISOString();
    set.context = optionContext(project.read('project.json'), 'post-interview', project.now(), project.dir);
    const keep = arr(obj(arr(set.asks)[0]).options).map(obj).find(option => option.id === 'keep')!;
    obj(arr(obj(obj(keep.fragment).compose).plates)[0]).image = plate;
    const path = 'evidence/interview/alternate-backdrop.json';
    writeFileSync(join(project.dir, path), JSON.stringify(set));
    const registrationOutput = project.invoke(['rig-create', 'interview-options', 'post_composition', project.dir, '--file', path]);
    expect(JSON.parse(registrationOutput)).toMatchObject({ path });

    const field = `inputs[path=${plate}]`;
    const registration = () => project.next().moves.find(move => move.field === field);
    const move = registration();
    if (move?.command == null) throw new Error(`next did not offer input registration for ${plate}`);
    const { command, runnable_command: runnable, act } = move;
    expect(move.role).toBe('agent');
    expect(move.awaits).toBe(field);
    expect(command).toContain(`input add ${plate} `);
    expect(command).toEndWith(" --origin '<origin>'");
    expect(act).toContain("Fill <origin> with the name of the plate's source asset or provider, or describe how you made it.");
    const origin = 'Alternate copy of the synthetic backdrop from Parts assemble.';
    project.execute((runnable ?? command).replace("'<origin>'", `'${origin}'`));
    expect(arr(project.read('project.json').inputs)).toContainEqual(expect.objectContaining({
      path: plate, origin, sha256: sha256(readFileSync(join(project.dir, plate))),
    }));
    expect(registration()).toBeUndefined();
  });

  test('#1601 an empty pick names the empty placement, prints no failing compose, and recovers via post_composition', () => {
    for (const wrapped of [false, true]) {
      const project = pick(wrapped ? 'empty-wrapped' : 'empty-bare', 200, 'placement-empty',
        { installWrapper: wrapped, seedHistoricalPick: true });
      const report = project.next();
      const text = project.nextText();
      expect(report.moves.some(row =>
        row.command?.includes('scene write') || row.command?.includes('stage-compose') || row.command?.includes('rig-parts compose'))).toBe(false);
      const question = report.moves.find(row => row.field === 'interview.post.items[post_composition].guide');
      expect(question?.command).toBe(`rig-create interview-options post_composition ${project.dir} --file '<option-set.json>'`);
      if (wrapped) expect(question?.runnable_command).toContain('bun x --no-install rig-create interview-options post_composition ');
      else expect(question?.runnable_command).toBeUndefined();
      expect(question?.act).toContain('empty canvas placement');
      expect(question?.act).toContain('bounds [0, 200, 128, 328]');
      expect(question?.act).toContain('128x128 canvas');
      expect(question?.act).toContain('clip: "empty"');
      expect(question?.act).toContain('fragment.compose.character.offset');
      expect(question?.act).toContain('keeps the bounds of the assembled part boxes in frame');
      expect(text).toContain(question!.act);
      expect(text).toContain('post_option_context');

      const set = project.read(optionPath);
      set.id = 'placement-in-frame';
      set.drafted_at = new Date(project.now()).toISOString();
      set.context = report.post_option_context!;
      const path = 'evidence/interview/placement-in-frame.json';
      writeFileSync(join(project.dir, path), JSON.stringify(set));
      project.execute((question!.runnable_command ?? question!.command!).replace("'<option-set.json>'", path));

      writeFileSync(join(project.dir, 'scratch/in-frame.txt'), 'Keep the character centered in frame.\n');
      project.execute(project.offered(cmd => cmd.includes('interview-answer post_composition')
        && cmd.includes('post_composition=<option-id>'))
        .replace('<option-id>', 'keep').replace('<words file>', 'scratch/in-frame.txt')
        .replace('<owner>', 'owner').replace('<operator>', 'agent').replace('<ISO date>', new Date(project.now()).toISOString()));
      project.execute(project.offered(cmd => cmd.includes('plan revise composition'))
        .replace("'<why this step fits the recorded answer>'", "'Keep the character in frame.'"));
      const writer = project.writer();
      expect(writer).toEndWith(wrapped ? '--from-composition)' : '--from-composition');
      project.execute(writer);
      project.execute(project.offered(cmd => cmd.includes('rig-parts compose --scene ')));
      // #1550 row 6: use this walk's staged Parts output before recording it.
      if (!wrapped) {
        const path = join(project.dir, 'outputs/direction.next/scene.json');
        const original = readFileSync(path);
        const report = project.read('outputs/direction.next/scene.json');
        expect(report.idle_duration).toBe(4);
        const rejected = Buffer.from(JSON.stringify({ ...report, idle_duration: 5 }));
        writeFileSync(path, rejected);
        try {
          const repair = project.next().moves.find(move => move.field === 'current.direction');
          expect(repair).toMatchObject({ role: 'producer', awaits: 'current.direction', command: null });
          expect(repair?.act).toContain('DIRECTION_COMPOSE_DURATION:');
          expect(repair?.act).toContain('report.idle_duration=5');
          expect(repair?.act).toContain('--file <retained direction intent JSON with the corrected take and citations>');
          expect(project.nextText()).toContain(repair!.act);
          expect(readFileSync(path)).toEqual(rejected);
        } finally {
          writeFileSync(path, original);
        }
      }
      project.execute(project.offered(cmd => cmd.includes('record direction ')));
      expect(checkProject(project.dir, project.read('project.json'), { now: project.now() }).refusals).toEqual([]);
    }
  }, 90_000);

  test('#1601 a pre-sealed empty pick names the empty placement instead of printing compose', () => {
    for (const clipped of [false, true]) {
      const project = pick(clipped ? 'empty-sealed-clip' : 'empty-sealed-plain', 200, 'placement-empty', { seedHistoricalPick: true });
      project.invoke(['rig-create', 'scene', 'write', project.dir, '--from-composition', ...(clipped ? ['--canvas-clip'] : [])]);
      const source = String(obj(project.read(CURRENT_SCENE_PATH).compose).path);
      const checkEmptyMove = () => {
        const report = project.next();
        expect(report.moves.some(row => row.command?.includes('stage-compose') || row.command?.includes('rig-parts compose'))).toBe(false);
        const question = report.moves.find(row => row.field === 'interview.post.items[post_composition].guide');
        expect(question?.command).toBe(`rig-create interview-options post_composition ${project.dir} --file '<option-set.json>'`);
        expect(question?.act).toContain('bounds [0, 200, 128, 328]');
        expect(question?.act).toContain('keeps the bounds of the assembled part boxes in frame');
      };
      checkEmptyMove();
      project.stage(source);
      expect(queryScenePlacement(join(project.dir, source))).toEqual([
        { id: 'actor', bounds: [0, 200, 128, 328], overflow: true, clip: 'empty' },
      ]);
      checkEmptyMove();
    }
  });

  test('#1601 placement query refusals and unaffected picks keep their next output unchanged', () => {
    const normal = pick('inside-control', 0);
    const expectedText = normal.nextText().split(normal.dir).join('<PROJECT>');
    const expectedJson = JSON.stringify(normal.next()).split(normal.dir).join('<PROJECT>');

    const dir = join(root, 'query-refused');
    cpSync(pendingProject, dir, { recursive: true });
    const now = EXAMPLE_NOW;
    const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
    const invoke = (argv: string[]) => {
      const child = Bun.spawnSync(argv, {
        cwd: dir, stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
        env: { ...process.env, CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli,
          CREATE_TEST_AT: new Date(now).toISOString(),
          PATH: [bin, resolve(import.meta.dir, '../node_modules/.bin'), process.env.PATH ?? ''].join(delimiter) },
      });
      expect(child.exitCode, `${argv.join(' ')}\n${child.stdout}\n${child.stderr}`).toBe(0);
      return child.stdout.toString();
    };
    const set = read(optionPath);
    set.id = 'placement-nonfinite';
    set.drafted_at = new Date(now).toISOString();
    set.context = optionContext(read('project.json'), 'post-interview', now, dir);
    const option = arr(obj(arr(set.asks)[0]).options).map(obj).find(row => row.id === 'keep')!;
    // Finite inputs whose placed x1 overflows IEEE-754 make queryScenePlacement throw SCENE_CHARACTER_CLIP_BOUNDS.
    obj(obj(option.fragment).compose).character = { offset: [1e308, 0], scale: 1e308 };
    const setFile = 'evidence/interview/placement-nonfinite.json';
    writeFileSync(join(dir, setFile), JSON.stringify(set));
    invoke(['rig-create', 'interview-options', 'post_composition', dir, '--file', setFile]);
    writeFileSync(join(dir, 'scratch/nonfinite.txt'), 'Use the first offered position.\n');
    const answerMove = (JSON.parse(invoke(['rig-create', 'next', dir, '--json'])) as NextReport).moves
      .find(row => row.command?.includes('interview-answer post_composition') && row.command.includes('post_composition=<option-id>'))!;
    invoke(['sh', '-c', answerMove.command!
      .replace('<option-id>', 'keep').replace('<words file>', 'scratch/nonfinite.txt')
      .replace('<owner>', 'owner').replace('<operator>', 'agent').replace('<ISO date>', new Date(now).toISOString())]);
    const planMove = (JSON.parse(invoke(['rig-create', 'next', dir, '--json'])) as NextReport).moves
      .find(row => row.command?.includes('plan add composition'))!;
    invoke(['sh', '-c', planMove.command!]);
    const refusedReport = JSON.parse(invoke(['rig-create', 'next', dir, '--json'])) as NextReport;
    expect(refusedReport.moves.find(row => row.field === CURRENT_SCENE_PATH)?.command).toEndWith('--from-composition');
    expect(refusedReport.moves.some(row => row.field === 'interview.post.items[post_composition].guide')).toBe(false);

    const checkInside = pick('inside-after', 0);
    expect(checkInside.nextText().split(checkInside.dir).join('<PROJECT>')).toBe(expectedText);
    expect(JSON.stringify(checkInside.next()).split(checkInside.dir).join('<PROJECT>')).toBe(expectedJson);
  });
});

function fixture(at?: number, historical = false) {
  const dir = join(tempDir(), 'project with spaces');
  cpSync(example, dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8'));
  const put = (path: string, doc: JsonObject) => {
    const bytes = `${JSON.stringify(doc, null, 2)}\n`;
    writeFileSync(join(dir, path), bytes);
    return sha256(bytes);
  };
  const project = read('project.json');
  project.stage = 'direction';
  project.advances = arr(project.advances).slice(0, -1);
  project.signoffs = arr(project.signoffs).filter(signoff => obj(signoff).stage !== 'direction-review');
  delete obj(project.current).direction;
  const comp = step(project, 'composition');
  const item = obj(arr(obj(obj(project.interview).post).items)[0]);
  const answer = obj(item.guide);
  expect(answer.owner_words).not.toBe(words);
  answer.owner_words = words;
  const choice = obj(answer.choice);
  expect(choice.registered_at).toBeDefined();
  if (historical) {
    // An earlier release stored the displayed contributions and no registration time.
    delete choice.registered_at;
    answer.verbatim = choiceVerbatim(arr(choice.picks).map(obj), choice.note);
  } else {
    // A relay of registered options keeps the owner's words as its verbatim.
    answer.verbatim = words;
  }
  put('project.json', project);
  const intent = read(manualIntent);
  obj(obj(intent.citations).composition).quote = answer.verbatim;
  put(manualIntent, intent);
  for (const path of [CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH, 'outputs/direction']) rmSync(join(dir, path), { recursive: true });

  const now = at ?? Date.parse(String(comp.at ?? answer.at)) + 300_000;
  const cli = (...args: string[]) => run([process.execPath, atCli, new Date(now).toISOString(), ...args], dir, {});
  const next = () => nextProject(dir, now);
  const seal = (...args: string[]) => sceneCommand(['write', dir, '--from-composition', ...args], now);
  const source = () => obj(read(CURRENT_SCENE_PATH).compose);
  function repick(pick: string, chat: string, edit?: (set: JsonObject) => void) {
    const set = read(optionPath);
    set.id = 'direction-repick';
    set.drafted_at = new Date(now - 60_000).toISOString();
    set.context = optionContext(read('project.json'), 'post-interview', now - 60_000, dir);
    edit?.(set);
    const path = 'evidence/interview/repick.json';
    const hash = put(path, set);
    interviewOptionsCommand(['post_composition', dir, '--file', path], now - 50_000);
    const chatFile = join(dir, 'scratch/pick.txt');
    mkdirSync(join(dir, 'scratch'), { recursive: true });
    writeFileSync(chatFile, chat);
    interviewAnswerCommand(['post_composition', dir, '--set', path, '--sha256', hash,
      '--pick', `post_composition=${pick}`, '--by', 'owner', ...ownerChatArgs(chatFile, new Date(now - 40_000).toISOString())], now - 40_000);
    planCommand(['revise', 'composition', dir, '--by', 'agent',
      '--reason', 'Compose the selected take and match the recorded composition.'], now - 30_000);
    return path;
  }
  return { dir, read, put, project, answer, item, now, cli, next, seal, source, repick };
}

test.each(['without wind', 'with wind'])('#1574 pending Other on a compose question %s prints the redraft and holds scene write', (variant) => {
  const f = fixture();
  for (const path of [manualScene, manualIntent]) rmSync(join(f.dir, path));
  const wind = variant === 'with wind';
  const project = f.read('project.json');
  obj(arr(obj(obj(project.interview).post).items)[0]).guide = null;
  if (wind) {
    // Give the synthetic recorded rig a Parts-readable physics-only clip.
    const motionPath = 'outputs/rig/motion.json';
    const source = f.read(motionPath);
    source.physics = { body_wind: { bone: 'body', rotate: 1 } };
    obj(source.animations).wind = { duration: 4, tracks: [{ physics: 'body_wind', property: 'wind', keys: [{ t: 0, v: 0 }] }] };
    const hash = f.put(motionPath, source);
    const rig = obj(obj(project.current).rig);
    const runPath = String(obj(rig.run).path);
    const run = f.read(runPath);
    obj(arr(run.outputs).find(file => obj(file).path === 'motion.json')).sha256 = hash;
    obj(rig.run).sha256 = f.put(runPath, run);
    const files = treeFiles(f.dir, 'outputs/rig');
    rig.files = files;
    rig.files_sha256 = outputSetHash(files);
    const signoff = obj(arr(project.signoffs).find(row => obj(row).stage === 'rig-review'));
    signoff.target = currentTargetFor(f.dir, project, 'rig', Date.parse(String(signoff.at)))!;
  }
  f.put('project.json', project);
  const declareWind = (set: JsonObject) => {
    if (!wind) return;
    for (const option of arr(obj(arr(set.asks)[0]).options).map(obj).filter(option => option.kind === 'value')) {
      obj(obj(obj(option.fragment).compose).character).with_idle = { wind: 1 };
    }
  };
  const bin = join(f.dir, 'scratch/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
  const env = {
    CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli, CREATE_TEST_AT: new Date(f.now).toISOString(),
    PATH: `${bin}:${process.env.PATH ?? ''}`,
  };
  const next = () => JSON.parse(f.cli('next', f.dir, '--json').stdout) as ReturnType<typeof f.next>;
  const execute = (command: string, exit = 0) => {
    const result = run(['sh', '-c', command], f.dir, env);
    expect(result.code, result.stdout + result.stderr).toBe(exit);
    return result;
  };
  const question = 'post_composition';
  const retained = 'evidence/interview/other-first.json';
  const original = f.read(optionPath);
  original.id = 'composition-before-other';
  original.drafted_at = new Date(f.now).toISOString();
  original.context = optionContext(f.read('project.json'), 'post-interview', f.now, f.dir);
  declareWind(original);
  f.put(retained, original);
  const shown = next().moves.find(move => move.command?.startsWith('rig-create interview-options post_composition '));
  expect(shown?.command, JSON.stringify(next())).toBeDefined();
  execute(shown!.command!.replace("'<option-set.json>'", retained));
  const fillRelay = (command: string, file: string) => command
    .replaceAll('<words file>', file)
    .replace("'<owner>'", 'owner')
    .replace("'<operator>'", 'operator')
    .replace("'<ISO date>'", new Date(f.now).toISOString());
  const ownerWords = '  Move the character slightly to the right.\r\n';
  writeFileSync(join(f.dir, 'scratch/other.txt'), ownerWords);
  const other = next().moves.find(move => move.command?.includes('--other') && move.command.includes('post_composition=other'));
  expect(other?.command, JSON.stringify(next())).toBeDefined();
  execute(fillRelay(other!.command!, 'scratch/other.txt'));
  const guide = () => obj(obj(arr(obj(obj(f.read('project.json').interview).post).items)[0]).guide);
  expect(guide()).toMatchObject({
    owner_words: ownerWords, verbatim: ownerWords, value: null,
    choice: { picks: [{ ask: question, option_id: 'other', other_text: ownerWords }] },
  });
  writeFileSync(join(f.dir, 'scratch/other-pending-record.json'), readFileSync(join(f.dir, 'project.json')));
  expect(f.cli('scene', 'write', f.dir, '--from-composition').stderr).toContain('DIRECTION_COMPOSE_CITATION');
  const report = next();
  const refusal = report.refusals.find(row => row.code === 'INTERVIEW_CHOICE_REQUIRED');
  expect(report.post_composition_physics_clips?.map(clip => clip.name) ?? []).toEqual(wind ? ['wind'] : []);
  expect(refusal?.message).toContain('fragment.compose');
  expect(refusal?.message).toContain('owner’s declared language');
  expect(refusal?.message).not.toContain('해요체');
  expect(report.moves.some(move => move.command?.includes('scene write'))).toBe(false);

  const draft = report.moves.find(move => move.command?.startsWith('rig-create interview-options post_composition '))!;
  expect(draft.act).toContain('fragment.compose');
  expect(draft.act).toContain('owner’s declared language');
  expect(f.cli('next', f.dir).stdout).toContain(draft.act);
  const set = f.read(retained);
  set.id = 'composition-after-other';
  set.drafted_at = new Date(f.now).toISOString();
  const option = obj(arr(obj(arr(set.asks)[0]).options)[0]);
  option.label = 'Move the character slightly right.';
  option.effect = 'Place the character two pixels to the right.';
  option.reason = 'This placement follows the requested adjustment.';
  obj(obj(obj(option.fragment).compose).character).offset = [2, 0];
  const newPath = 'evidence/interview/after-other.json';
  if (wind) {
    const invalid = structuredClone(set);
    const invalidOption = obj(arr(obj(arr(invalid.asks)[0]).options)[0]);
    delete obj(obj(obj(invalidOption.fragment).compose).character).with_idle;
    f.put(newPath, invalid);
    const before = readFileSync(join(f.dir, 'project.json'));
    const rejected = execute(draft.command!.replace("'<option-set.json>'", newPath), 1);
    expect(rejected.stderr).toContain('COMPOSE_WIND_DECLARATION');
    expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  }
  f.put(newPath, set);
  execute(draft.command!.replace("'<option-set.json>'", newPath));

  const pending = next();
  expect(pending.moves.some(move => move.command?.includes('scene write'))).toBe(false);
  const relay = pending.moves.find(move => move.command?.startsWith('rig-create interview-answer post_composition '))!;
  writeFileSync(join(f.dir, 'scratch/confirmed.txt'), 'Use the two-pixel adjustment.\n');
  if (wind) {
    const fragment = structuredClone(obj(option.fragment));
    delete obj(obj(fragment.compose).character).with_idle;
    f.put('scratch/wrong-fragment.json', fragment);
    const before = readFileSync(join(f.dir, 'project.json'));
    const otherRelay = pending.moves.find(move => move.command?.includes('--other') && move.command.includes('post_composition=other'))!;
    const wrong = execute(fillRelay(otherRelay.command!, 'scratch/other.txt')
      + ' --other-fragment post_composition=scratch/wrong-fragment.json', 1);
    expect(wrong.stderr).toContain('COMPOSE_WIND_DECLARATION');
    expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  }
  execute(fillRelay(relay.command!, 'scratch/confirmed.txt').replace('post_composition=<option-id>', 'post_composition=keep'));
  expect(guide()).toMatchObject({ owner_words: 'Use the two-pixel adjustment.\n', value: option.fragment! });

  const picked = next();
  const revise = picked.moves.find(move => move.command?.startsWith('rig-create plan revise composition '))!;
  execute(revise.command!.replace("'<why this step fits the recorded answer>'", "'Use the confirmed offset.'"));
  writeFileSync(join(f.dir, 'scratch/other-concrete-record.json'), readFileSync(join(f.dir, 'project.json')));
  const confirmed = next();
  expect(confirmed.refusals.some(row => row.code === 'INTERVIEW_CHOICE_REQUIRED')).toBe(false);
  const scene = confirmed.moves.find(move => move.command?.includes('scene write') && move.command.includes('--from-composition'));
  expect(scene?.command, JSON.stringify(confirmed)).toBeDefined();
  execute(scene!.command!);
  const character = obj(arr(f.read(String(f.source().path)).characters)[0]);
  expect(character.offset).toEqual([2, 0]);
  if (wind) expect(character.with_idle).toEqual({ wind: 1 });
  else expect(character.with_idle).toBeUndefined();
});

test('composition writer quotes exact recorded chat and retains manual and prior generated inputs across a re-pick', () => {
  const f = fixture();
  const before = treeDigest(join(f.dir, 'specs/direction'));
  const project = readFileSync(join(f.dir, 'project.json'));
  expect(f.seal().exit).toBe(0);
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(project);
  const firstScene = String(f.source().path);
  const firstBytes = readFileSync(join(f.dir, firstScene));
  const direction = f.read(CURRENT_DIRECTION_PATH);
  expect(direction.take).toEqual({ duration: 4, loop: true });
  expect(direction.citations).toEqual({ composition: { guide: 'post_composition', asks: ['post_composition'], quote: words } });
  expect(f.source().sha256).toBe(sha256(firstBytes));
  const sealed = treeDigest(join(f.dir, 'specs/direction'));
  for (const [path, hash] of before) expect(sealed.get(path)).toBe(hash);
  expect(f.seal().exit).toBe(0);
  expect(treeDigest(join(f.dir, 'specs/direction'))).toEqual(sealed);

  f.repick('alternative', 'Use the moved take.\n');
  const repicked = f.next().moves;
  expect(repicked.some(move => move.command?.includes('--from-composition'))).toBe(false);
  expect(repicked).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`--compose-scene ${manualScene}`),
    act: expect.stringContaining('DIRECTION_COMPOSE_CHOICE_MISMATCH'),
  }));
  expect(repicked.find(move => move.field === CURRENT_SCENE_PATH)?.act).toContain(`Retain ${firstScene}`);
  // The direct writer works after re-pick even in a project that also keeps its manual intent.
  expect(f.seal().exit).toBe(0);
  const secondScene = String(f.source().path);
  expect(secondScene).not.toBe(firstScene);
  expect(readFileSync(join(f.dir, firstScene))).toEqual(firstBytes);
  expect(obj(arr(f.read(secondScene).characters)[0]).offset).toEqual([4, 0]);
  expect(obj(obj(f.read(CURRENT_DIRECTION_PATH).citations).composition).quote).toBe('Use the moved take.\n');
  for (const [path, hash] of before) expect(treeDigest(join(f.dir, 'specs/direction')).get(path)).toBe(hash);
});

test('next keeps a separate stage-compose move for a hand-written scene citing a registered relay', () => {
  const f = fixture();
  expect(obj(f.answer.choice).registered_at).toBeDefined();
  const intent = f.read(manualIntent);
  intent.citations = { composition: { guide: 'post_composition', asks: ['post_composition'], quote: words } };
  f.put(manualIntent, intent);
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  expect(directionCommand(['write', f.dir, '--file', manualIntent], f.now).exit).toBe(0);
  rmSync(join(f.dir, 'derived/compose-character'), { recursive: true });
  const move = f.next().moves.find(entry => entry.field === 'current.direction');
  expect(move?.command, JSON.stringify(move)).toStartWith('rig-create scene stage-compose ');
  expect(move?.command).not.toContain('rig-parts compose');
});

test('next folds staging into compose for a scene derived from a registered relay', () => {
  const f = fixture();
  expect(obj(f.answer.choice).registered_at).toBeDefined();
  expect(f.seal().exit).toBe(0);
  const move = f.next().moves.find(entry => entry.field === 'current.direction');
  expect(move?.command, JSON.stringify(move)).toContain('rig-create scene stage-compose ');
  expect(move?.command).toContain(' && rig-parts compose ');
});

test('next withholds automatic authoring for a hand-edited scene resealed after deriving the pick', () => {
  const f = fixture();
  expect(f.seal().exit).toBe(0);
  const generated = String(f.source().path);
  const original = readFileSync(join(f.dir, generated));
  const edited = f.read(generated);
  obj(obj(edited.animations).idle).duration = 3;
  f.put(manualScene, edited);
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  expect(() => directionCommand(['write', f.dir, '--file', manualIntent], f.now))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_DURATION' }));
  // Follow CHECKS.md: align the scene with the pick and reseal before refreshing direction.
  obj(obj(edited.animations).idle).duration = 4;
  obj(arr(edited.plates)[0]).provenance = 'generated';
  f.put(manualScene, edited);
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  rmSync(join(f.dir, manualIntent));
  const before = treeDigest(f.dir);

  const next = f.next();
  expect(next.moves.some(move => move.command?.includes('--from-composition'))).toBe(false);
  const manual = next.moves.find(move => move.field === CURRENT_DIRECTION_PATH);
  expect(manual?.command).toContain(`--file ${manualIntent}`);
  for (const part of ['DIRECTION_CURRENT_SPEC_INVALID', 'reseal', '--compose-scene', 'rig-create record direction']) {
    expect(manual?.act).toContain(part);
  }
  expect(treeDigest(f.dir)).toEqual(before);
  expect(readFileSync(join(f.dir, generated))).toEqual(original);
});

test('next offers manual resealing for a divergent staged scene even without an intent or seal', () => {
  const f = fixture();
  rmSync(join(f.dir, manualIntent));
  const before = treeDigest(f.dir);
  const moves = f.next().moves;
  expect(moves.some(move => move.command?.includes('--from-composition'))).toBe(false);
  expect(moves).toContainEqual(expect.objectContaining({
    command: expect.stringContaining(`--compose-scene ${manualScene}`),
    act: expect.stringContaining(manualIntent),
  }));
  expect(treeDigest(f.dir)).toEqual(before);
});

for (const clip of [false, true]) {
  test(`next preserves the generated ${clip ? 'clipped' : 'unclipped'} variant when the direction seal is invalid or missing`, () => {
    const f = fixture();
    expect(f.seal(...(clip ? ['--canvas-clip'] : [])).exit).toBe(0);
    const expectReseal = () => {
      const before = treeDigest(f.dir);
      const move = f.next().moves.find(entry => entry.command?.includes('--from-composition'));
      expect(move?.command).toEndWith(clip ? '--from-composition --canvas-clip' : '--from-composition');
      expect(treeDigest(f.dir)).toEqual(before);
    };
    const invalid = f.read(CURRENT_DIRECTION_PATH);
    obj(invalid.take).duration = 3;
    f.put(CURRENT_DIRECTION_PATH, invalid);
    expectReseal();
    rmSync(join(f.dir, CURRENT_DIRECTION_PATH));
    expectReseal();
  });
}

test('composition writer refuses a changed option binding before changing any project bytes', () => {
  const f = fixture();
  expect(f.seal().exit).toBe(0);
  const set = f.read(optionPath);
  set.id = 'changed-after-pick';
  f.put(optionPath, set);
  const before = treeDigest(f.dir);
  expect(f.seal).toThrow(expect.objectContaining({ code: 'SCENE_CHOICE_MISSING' }));
  expect(treeDigest(f.dir)).toEqual(before);
});

test('composition writer requires attributed owner words and refuses a collision at an immutable generated path', () => {
  const f = fixture();
  const chat = f.answer.owner_words!;
  delete f.answer.owner_words;
  f.put('project.json', f.project);
  let before = treeDigest(f.dir);
  expect(f.seal).toThrow(expect.objectContaining({ code: 'OWNER_CHAT_INVALID' }));
  expect(treeDigest(f.dir)).toEqual(before);
  f.answer.owner_words = chat;
  f.put('project.json', f.project);
  expect(f.seal().exit).toBe(0);
  const path = String(f.source().path);
  f.put(path, { ...f.read(path), camera: 'occupied by the operator' });
  before = treeDigest(f.dir);
  expect(f.seal).toThrow(expect.objectContaining({ code: 'DIRECTION_SOURCE_CHANGED' }));
  expect(treeDigest(f.dir)).toEqual(before);
});

test('composition writer rechecks the frozen option set immediately before publication', () => {
  const f = fixture();
  const before = treeDigest(join(f.dir, 'specs/direction'));
  expect(() => sceneCommand(['write', '--from-composition', f.dir], f.now, {
    beforeCommit() { f.put(optionPath, { ...f.read(optionPath), id: 'changed-while-writing' }); },
  })).toThrow(expect.objectContaining({ code: 'DIRECTION_SOURCE_CHANGED' }));
  expect(treeDigest(join(f.dir, 'specs/direction'))).toEqual(before);
});

test('composition writer keeps a keyed scene at its original path and hash', () => {
  const f = fixture();
  const keyedPath = 'specs/direction/keyed-camera.json';
  const source = f.read(manualScene);
  source.camera = { backdrop: 'backdrop', tracks: { idle: [{ t: 0, pan: [0, 0], zoom: 1 }] } };
  const hash = f.put(keyedPath, source);
  f.repick('keep', words, set => {
    const keep = obj(arr(obj(arr(set.asks)[0]).options)[0]);
    obj(obj(keep.fragment).compose).camera_scene = { path: keyedPath, sha256: hash };
  });
  expect(f.seal().exit).toBe(0);
  expect(f.source()).toEqual({ path: keyedPath, sha256: hash });
  expect(sha256(readFileSync(join(f.dir, keyedPath)))).toBe(hash);
  const before = treeDigest(join(f.dir, 'specs/direction'));
  expect(() => f.seal('--canvas-clip')).toThrow(expect.objectContaining({ code: 'SCENE_CAMERA_CHOICE_MISMATCH' }));
  expect(treeDigest(join(f.dir, 'specs/direction'))).toEqual(before);
  rmSync(join(f.dir, manualIntent));
  rmSync(join(f.dir, CURRENT_DIRECTION_PATH));
  expect(f.next().moves.find(move => move.command?.includes('--from-composition'))?.command).toEndWith('--from-composition');
});

test('hand-written scene and intent still seal with the historical rendered choice citation', () => {
  const f = fixture(undefined, true);
  const scene = readFileSync(join(f.dir, manualScene));
  const intent = readFileSync(join(f.dir, manualIntent));
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  expect(directionCommand(['write', f.dir, '--file', manualIntent], f.now).exit).toBe(0);
  expect(obj(obj(f.read(CURRENT_DIRECTION_PATH).citations).composition).quote).toBe(f.answer.verbatim!);
  expect(readFileSync(join(f.dir, manualScene))).toEqual(scene);
  expect(readFileSync(join(f.dir, manualIntent))).toEqual(intent);
  const edited = f.read(manualIntent);
  obj(obj(edited.citations).composition).quote = words.trim();
  f.put(manualIntent, edited);
  const sealed = readFileSync(join(f.dir, CURRENT_DIRECTION_PATH));
  expect(() => directionCommand(['write', f.dir, '--file', manualIntent], f.now))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_CITATION' }));
  expect(readFileSync(join(f.dir, CURRENT_DIRECTION_PATH))).toEqual(sealed);
});

test('next uses Parts placement before composing and preserves occupied staging after a real refusal', () => {
  const f = fixture();
  f.repick('alternative', 'Use the take with clipping.\n');
  for (const path of [manualScene, manualIntent]) rmSync(join(f.dir, path));
  expect(f.next().moves.find(entry => entry.field === CURRENT_SCENE_PATH)?.command)
    .toEndWith('--from-composition --canvas-clip');
  expect(f.seal().exit).toBe(0);
  const scene = String(f.source().path);
  const from = 'outputs/direction.next';
  expect(f.cli('scene', 'stage-compose', f.dir, '--compose-scene', scene).code).toBe(0);
  const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));
  const red = run([process.execPath, partsCli, 'compose', '--scene', scene, '--out', from], f.dir, {
    PATH: [dirname(process.execPath), process.env.PATH].join(delimiter), TMPDIR: tmpdir(),
  });
  expect(red.code).toBe(1);
  expect(red.stdout + red.stderr).toContain('SCENE_CHARACTER_INSIDE_CANVAS');

  const occupied = () => {
    const move = f.next().moves.find(entry => entry.field === 'current.direction');
    expect(move).toMatchObject({ command: null });
    expect(move?.act).toContain('If Parts reports SCENE_CHARACTER_INSIDE_CANVAS');
    expect(move?.act).toContain('--from-composition --canvas-clip');
    return move;
  };
  if (existsSync(join(f.dir, from))) {
    const refused = treeDigest(f.dir);
    expect(occupied()?.act).toContain(`Preserve ${from}`);
    expect(treeDigest(f.dir)).toEqual(refused);
    renameSync(join(f.dir, from), join(f.dir, 'outputs/direction.refused'));
  }
  const unoccupied = f.next();
  expect(unoccupied.moves.find(entry => entry.field === CURRENT_SCENE_PATH)?.command)
    .toEndWith('--from-composition --canvas-clip');
  expect(unoccupied.moves.some(entry => entry.command?.includes('rig-parts compose --scene'))).toBe(false);
  mkdirSync(join(f.dir, from), { recursive: true });
  writeFileSync(join(f.dir, from, 'prior-output'), 'retain this output\n');
  const before = treeDigest(f.dir);
  expect(occupied()?.act).toContain(`Preserve ${from}`);
  expect(treeDigest(f.dir)).toEqual(before);
  expect(f.seal('--canvas-clip').exit).toBe(0);
  expect(obj(arr(f.read(String(f.source().path)).characters)[0]).canvas_clip).toBe(true);
  expect(f.next().moves.find(entry => entry.field === 'current.direction')?.act).not.toContain('--canvas-clip');
});

test('next prints a runnable scene write for a generated scene after a rig rebuild', () => {
  const f = fixture();
  rmSync(join(f.dir, manualScene));
  rmSync(join(f.dir, manualIntent));
  expect(f.next().moves.find(move => move.field === CURRENT_SCENE_PATH)?.command).toEndWith('--from-composition');
  expect(f.seal('--canvas-clip').exit).toBe(0);
  const prior = String(f.source().path);
  const priorBytes = readFileSync(join(f.dir, prior));

  const project = f.read('project.json');
  const current = obj(project.current);
  const rig = obj(current.rig);
  // Isolate the new model binding without changing the geometry or animation.
  const model = 'outputs/rig/check/build/skeleton.model.json';
  writeFileSync(join(f.dir, model), `${readFileSync(join(f.dir, model), 'utf8')}\n`);
  const files = treeFiles(f.dir, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  rig.at = new Date(f.now - 20_000).toISOString();
  const motion = obj(current.motion);
  obj(arr(motion.built_from).find(input => obj(input).path === model)).sha256 = files.find(file => file.path === model)!.sha256;
  motion.at = new Date(f.now - 19_000).toISOString();
  f.put('project.json', project);

  const next = f.next();
  const move = next.moves.find(entry => entry.field === CURRENT_SCENE_PATH);
  expect(move?.command, JSON.stringify({ moves: next.moves, refusals: next.refusals })).toBeString();
  const bin = join(f.dir, 'rig-create');
  writeFileSync(bin, '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
  const result = run(['sh', '-c', move!.command!], f.dir, {
    CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli, CREATE_TEST_AT: new Date(f.now).toISOString(),
    PATH: `${f.dir}:${process.env.PATH ?? ''}`,
  });
  expect(result.code, `${move!.command}\n${move!.act}\n${result.stdout}${result.stderr}`).toBe(0);
  expect(move?.command).toEndWith('--from-composition --canvas-clip');
  expect(f.source().path).not.toBe(prior);
  expect(readFileSync(join(f.dir, prior))).toEqual(priorBytes);
  expect(existsSync(join(f.dir, manualScene))).toBe(false);
  expect(existsSync(join(f.dir, manualIntent))).toBe(false);
});

test('next offers clipped resealing in a composition-only rebuild and preserves occupied staging', () => {
  const f = fixture();
  f.repick('alternative', 'Use the take with clipping.\n');
  expect(f.seal().exit).toBe(0);
  const project = f.read('project.json');
  // Re-recording the same rig bytes changes the option context, but leaves the derived scene identical.
  obj(obj(project.current).rig).at = new Date(f.now - 20_000).toISOString();
  // Keep the unchanged motion fresh against the re-recorded rig to isolate the direction retry.
  obj(obj(project.current).motion).at = new Date(f.now - 19_000).toISOString();
  f.put('project.json', project);
  const next = f.next();
  expect(next.moves.find(entry => entry.field === CURRENT_SCENE_PATH)?.command)
    .toEndWith('--from-composition --canvas-clip');
  expect(next.moves.some(entry => entry.command?.includes('rig-parts compose --scene'))).toBe(false);
  expect(f.seal('--canvas-clip').exit).toBe(0);
  const compose = f.next().moves.find(entry => entry.field === 'current.direction');
  const from = /--out (outputs\/direction\.next-[a-f0-9]{64})/.exec(compose?.command ?? '')?.[1];
  expect(from, JSON.stringify(next)).toBeDefined();
  expect(f.seal().exit).toBe(0);
  mkdirSync(join(f.dir, from!), { recursive: true });
  writeFileSync(join(f.dir, from!, 'prior-output'), 'retain this output\n');
  const before = treeDigest(f.dir);
  const after = f.next();
  const occupied = after.moves.find(entry => entry.field === 'current.direction');
  expect(occupied, JSON.stringify({ moves: after.moves, refusals: after.refusals })).toBeDefined();
  expect(occupied?.command).toBeNull();
  expect(occupied?.act).toContain('DIRECTION_COMPOSE_RUN');
  expect(occupied?.act).toContain(`Preserve ${from}`);
  expect(occupied?.act).toContain('--from-composition --canvas-clip');
  expect(treeDigest(f.dir)).toEqual(before);
});

test('public next commands seal the pick, stage and compose with Parts, then record direction', () => {
  const f = fixture(EXAMPLE_NOW);
  for (const path of [manualScene, manualIntent]) rmSync(join(f.dir, path));
  const bin = join(f.dir, 'scratch/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec "$CREATE_TEST_BUN" "$CREATE_TEST_CLI" "$CREATE_TEST_AT" "$@"\n', { mode: 0o700 });
  const env = {
    CREATE_TEST_BUN: process.execPath, CREATE_TEST_CLI: atCli, CREATE_TEST_AT: new Date(f.now).toISOString(),
    TMPDIR: tmpdir(), PATH: `${bin}:${resolve(import.meta.dir, '../node_modules/.bin')}:${process.env.PATH ?? ''}`,
  };
  const next = () => {
    const result = f.cli('next', f.dir, '--json');
    // The walk runs on the generated worked example, so next names its seeded publications.
    expect({ exit: result.code, stderr: result.stderr }).toEqual({ exit: 0, stderr: 'generated example: publications are seeded\n' });
    return (JSON.parse(result.stdout) as { moves: { field: string; act: string; command: string | null; runnable_command?: string }[] }).moves;
  };
  const execute = (fragment: string, expectedSkip = false) => {
    const move = next().find(entry => entry.command?.includes(fragment));
    expect(move).toBeDefined();
    const command = move!.runnable_command ?? move!.command!;
    const result = run(['sh', '-c', command], f.dir, env);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    if (expectedSkip) expect(result.stdout).toMatch(/^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/m);
    return command;
  };
  execute('--from-composition');
  expect(next().some(move => move.command?.includes('scene stage-compose') && move.command.includes(' && rig-parts compose '))).toBe(true);
  // An occupied staging slot from an older pick is never the current record move.
  const staged = join(f.dir, 'outputs/direction.next');
  cpSync(join(example, 'outputs/direction'), staged, { recursive: true });
  const stale = treeDigest(staged);
  expect(next().some(move => move.command?.includes('rig-create record direction '))).toBe(false);
  expect(treeDigest(staged)).toEqual(stale);
  rmSync(staged, { recursive: true });
  const compose = execute('rig-parts compose ', true);
  const bundle = join(staged, 'motion-seams');
  const heldBundle = join(f.dir, 'scratch/motion-seams');
  renameSync(bundle, heldBundle);
  const unattested = treeDigest(staged);
  const guard = compose.indexOf(' && (status=0; receipt=$(');
  expect(guard).toBeGreaterThan(0);
  const refused = run(['sh', '-ec', compose.slice(guard + ' && '.length, -1)], f.dir, env);
  expect(refused).toMatchObject({ code: 1, stdout: expect.stringContaining('COMPOSE_MOTION_SEAMS_BINDING'), stderr: '' });
  const holds = next().filter(move => move.command === null).map(move => move.act);
  expect(holds).toContainEqual(expect.stringMatching(/DIRECTION_MOTION_SEAMS_MISSING:.*Preserve outputs\/direction\.next/));
  expect(treeDigest(staged)).toEqual(unattested);
  renameSync(heldBundle, bundle);
  expect(next().some(move => move.command?.includes('rig-create record direction '))).toBe(true);
  const sealed = f.read(CURRENT_DIRECTION_PATH);
  const generated = String(f.source().path);
  const original = readFileSync(join(f.dir, generated));
  const manual = f.read(generated);
  obj(arr(manual.plates)[0]).provenance = 'generated';
  f.put(manualScene, manual);
  f.put(manualIntent, {
    take: sealed.take!,
    citations: { composition: { guide: 'post_composition', asks: ['post_composition'], quote: f.answer.verbatim! } },
  });
  expect(sceneCommand(['write', f.dir, '--compose-scene', manualScene], f.now).exit).toBe(0);
  expect(directionCommand(['write', f.dir, '--file', manualIntent], f.now).exit).toBe(0);
  const previousOutput = treeDigest(staged);
  const move = f.next().moves.find(entry => entry.field === 'current.direction');
  expect(move).toMatchObject({ command: null, act: expect.stringContaining('DIRECTION_COMPOSE_RUN_SCENE') });
  expect(treeDigest(staged)).toEqual(previousOutput);
  expect(readFileSync(join(f.dir, generated))).toEqual(original);

  // The prior run still identifies generated staging if its check report is missing and no seam policy applies.
  const stagedCheck = join(staged, COMPOSE_CHECK_PATH);
  const savedCheck = join(f.dir, 'scratch/prior-check.json');
  const seamPolicy = join(f.dir, MOTION_LOOP_SEAM_POLICY_PATH);
  const savedPolicy = join(f.dir, 'scratch/seam-policy.json');
  renameSync(stagedCheck, savedCheck);
  renameSync(seamPolicy, savedPolicy);
  const incomplete = treeDigest(staged);
  expect(f.next().moves.find(entry => entry.field === 'current.direction')).toMatchObject({
    command: null, act: expect.stringContaining('Preserve outputs/direction.next'),
  });
  expect(treeDigest(staged)).toEqual(incomplete);
  renameSync(savedCheck, stagedCheck);
  renameSync(savedPolicy, seamPolicy);
  expect(f.seal().exit).toBe(0);
  execute('rig-create record direction ');
  const project = f.read('project.json');
  expect(obj(project.current).direction).toBeDefined();
  expect(checkProject(f.dir, project, { now: f.now }).refusals).toEqual([]);
}, 60_000);
