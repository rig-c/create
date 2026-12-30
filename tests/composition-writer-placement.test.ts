import { queryScenePlacement } from '@rig-c/parts/scene-placement';
import { beforeAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { generateExampleCurrent } from '../scripts/generate-example-current.ts';
import { checkProject } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { type NextReport } from '../src/next.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { optionPath, atCli } from './composition-writer-fixture.ts';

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
