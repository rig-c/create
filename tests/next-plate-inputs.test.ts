import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nextProject } from '../src/next.ts';
import { inputCommand } from '../src/inputs.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedScene } from './numbered-seed.ts';
import { testClock } from './clock.ts';

const CHAIN = join(import.meta.dir, '../templates/example-chain');
const hash = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
afterEach(() => testClock.reset());

function printedArgs(command: string): string[] {
  // Let the shell decode the displayed quoting, without executing a writer.
  const run = Bun.spawnSync(['bash', '-c', `function rig-create() { printf '%s\\0' "$@"; }\n${command}`]);
  expect(run.exitCode).toBe(0);
  expect(run.stderr.toString()).toBe('');
  return run.stdout.toString().split('\0').slice(0, -1);
}

function plateProject(composed = false) {
  const dir = join(tempDir(), "synthetic plate's project");
  cpSync(join(CHAIN, 'checkpoints/4-direction-post'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const item = arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_composition')!;
  const answer = obj(item.guide);
  const binding = obj(obj(answer.choice).set);
  const set = JSON.parse(readFileSync(join(dir, String(binding.path)), 'utf8')) as JsonObject;
  const background = "inputs/back plate's.png", foreground = 'inputs/front plate.png';
  const png = readFileSync(join(CHAIN, 'inputs/background.png'));
  writeFileSync(join(dir, background), png);
  writeFileSync(join(dir, foreground), Buffer.concat([png, Buffer.from('\n')]));
  const rect = { x: -64, y: 0, width: 128, height: 128 };
  const value: JsonObject = composed ? { compose: { canvas: { width: 128, height: 128 }, plates: [
    { name: 'back', image: background, at: [0, 0] }, { name: 'front', image: foreground, at: [0, 0] },
  ], order: ['back', 'actor', 'front'], character: { offset: [0, 0], scale: 1 }, idle_tracks: [
    { bone: 'back', property: 'translate', keys: [{ t: 0, v: [0, 0] }, { t: 4, v: [0, 0] }] },
  ] } }
    : { scene: { background: { path: background, rect }, foreground: { path: foreground, rect } } };
  answer.value = value;
  for (const option of arr(obj(arr(set.asks)[0]).options).map(obj).filter(option => option.kind === 'value')) option.fragment = value;
  const save = (): void => {
    const bytes = JSON.stringify(set);
    writeFileSync(join(dir, String(binding.path)), bytes);
    binding.sha256 = hash(bytes);
    for (const signature of arr(project.signoffs).map(obj)) {
      const hashes = selectAnswerHashes(dir, project, signature);
      if (hashes) signature.answer_hashes = hashes;
    }
    writeFileSync(file, JSON.stringify(project));
  };
  save();
  return { dir, file, project, item, answer, set, binding, background, foreground, save };
}

function openPostChoices(f: ReturnType<typeof plateProject>): void {
  f.project.stage = 'post-interview';
  f.project.signoffs = arr(f.project.signoffs).filter(row => obj(row).stage !== 'post-interview');
  f.project.advances = arr(f.project.advances).filter(row => obj(row).stage !== 'post');
  for (const step of arr(obj(f.project.plan).steps).map(obj).filter(step => step.phase === 'post')) {
    step.status = 'pending'; delete step.status_history;
  }
}

test.each([false, true])('#504 names each existing unregistered plate on a read-only numbered post (compose=%s)', composed => {
  const f = plateProject(composed);
  const before = readFileSync(f.file);
  expect(arr(f.project.inputs).map(obj).some(input => input.path === f.background)).toBe(false);
  const report = nextProject(f.dir, EXAMPLE_NOW);
  expect(report.refusals).toEqual([]);
  const registrations = report.moves.filter(move => move.command?.startsWith('rig-create input add '));
  expect(registrations).toHaveLength(2);
  expect(registrations.map(move => move.role)).toEqual(['agent', 'agent']);
  expect(registrations.map(move => printedArgs(move.command!))).toEqual([f.background, f.foreground].map(path =>
    ['input', 'add', path, f.dir, '--origin', '<origin>']));
  expect(report.awaits).toEqual(expect.arrayContaining(registrations.map(move => move.awaits)));
  const readOnly = report.moves.findIndex(move => move.field === 'versions' && move.command === null);
  expect(readOnly).toBeGreaterThan(report.moves.indexOf(registrations[1]!));
  expect(report.moves.some(move => /^rig-create (?:scene|direction) write\b/.test(move.command ?? ''))).toBe(false);
  expect(readFileSync(f.file)).toEqual(before);
  for (const move of registrations) {
    const args = printedArgs(move.command!).slice(1).map(arg => arg === '<origin>' ? 'synthetic plate source' : arg);
    expect(inputCommand(args, EXAMPLE_NOW).exit).toBe(0);
  }
  expect(nextProject(f.dir, EXAMPLE_NOW).moves.filter(move => move.command?.startsWith('rig-create input add '))).toEqual([]);
  if (!composed) {
    writeFileSync(join(f.dir, 'evidence/plate-citations.json'), JSON.stringify(Object.fromEntries(['background', 'foreground'].map(role =>
      [role, { guide: 'post_composition', asks: ['post_composition'], quote: f.answer.verbatim }]))));
    expect(seedRetainedScene(['write', f.dir, '--rig', '1', '--background', f.background, '--foreground', f.foreground,
      '--citations-file', 'evidence/plate-citations.json'], EXAMPLE_NOW).exit).toBe(0);
  }
});

test('#504 pending option sets include every offered plate, deduplicated across options', () => {
  const f = plateProject(true);
  delete f.item.guide;
  f.item.pending_options = f.binding;
  openPostChoices(f);
  const alternate = 'inputs/alternate.png';
  cpSync(join(f.dir, f.foreground), join(f.dir, alternate));
  obj(arr(obj(arr(f.set.asks)[0]).options)[1]).fragment = { scene: { background: { path: alternate } } };
  f.save();
  const report = nextProject(f.dir, EXAMPLE_NOW);
  expect(report.refusals.map(refusal => refusal.code)).toEqual(['INTERVIEW_INCOMPLETE']);
  const adds = report.moves.filter(move => move.command?.startsWith('rig-create input add '));
  expect(adds.map(move => printedArgs(move.command!)[2])).toEqual([f.background, f.foreground, alternate]);
  expect(report.moves.findIndex(move => move.field === 'interview.post.items[post_composition].pending_options')).toBeGreaterThan(report.moves.indexOf(adds.at(-1)!));
});

test.each(['complete', 'incomplete', 'cycle'])('#504 honors complete prepared-input fan-in chains and repairs missing registration (%s)', kind => {
  const f = plateProject(true);
  const input = obj(arr(f.project.inputs)[0]);
  const intermediate = 'inputs/prepared-intermediate.png';
  cpSync(join(f.dir, f.background), join(f.dir, intermediate));
  const binding = (path: string) => ({ path, sha256: hash(readFileSync(join(f.dir, path))) });
  f.project.derived = [
    { kind: 'prepared-input', ...binding(intermediate), source: kind === 'cycle' ? binding(f.background)
      : { path: input.path!, sha256: kind === 'complete' ? input.sha256! : '0'.repeat(64) }, operation: 'synthetic first preparation' },
    { kind: 'prepared-input', ...binding(f.background), sources: [binding(intermediate), { path: input.path!, sha256: input.sha256! }], operation: 'synthetic fan-in preparation' },
  ];
  f.save();
  const adds = nextProject(f.dir, EXAMPLE_NOW).moves.filter(move => move.command?.startsWith('rig-create input add '));
  expect(adds.map(move => printedArgs(move.command!)[2])).toEqual(kind === 'complete' ? [f.foreground] : [f.background, f.foreground]);
});

test('#504 discovers plates in the current delegated decision, outside the offered values', () => {
  const f = plateProject(true);
  const value = f.answer.value!;
  const choice = obj(f.answer.choice);
  const pick = obj(arr(choice.picks)[0]);
  const options = arr(obj(arr(f.set.asks)[0]).options).map(obj);
  const auto = options.find(option => option.kind === 'auto')!;
  for (const option of options.filter(option => option.kind === 'value')) option.fragment = { framing: 'plain' };
  pick.option_id = auto.id!;
  pick.shown = { label: auto.label!, effect: auto.effect! };
  f.answer.verbatim = `${auto.label}\n${auto.effect}`;
  f.answer.delegated = true;
  f.answer.asks = [{ id: 'post_composition', state: 'delegated' }];
  delete f.answer.value;
  f.answer.agent_decision = { by: 'agent', at: f.answer.at!, covers: 'post_composition', reasoning: 'Use the synthetic plates.',
    fragments: [{ ask: 'post_composition', fragment: value }], value };
  f.save();
  const report = nextProject(f.dir, EXAMPLE_NOW);
  expect(report.refusals).toEqual([]);
  const adds = report.moves.filter(move => move.command?.startsWith('rig-create input add '));
  expect(adds.map(move => printedArgs(move.command!)[2])).toEqual([f.background, f.foreground]);
  expect(report.moves.findIndex(move => move.field === 'versions' && move.command === null)).toBeGreaterThan(report.moves.indexOf(adds.at(-1)!));
});

test('#504 preserves changed-input refusal without suggesting duplicate registration', () => {
  const f = plateProject();
  inputCommand(['add', f.background, f.dir, '--origin', 'synthetic plate'], EXAMPLE_NOW);
  writeFileSync(join(f.dir, f.background), 'changed synthetic bytes');
  const report = nextProject(f.dir, EXAMPLE_NOW);
  expect(report.refusals.map(row => row.code)).toContain('INPUT_FILE_CHANGED');
  expect(report.moves.map(move => printedArgs(move.command!)[2])).toEqual([f.foreground]);
  writeFileSync(f.file, JSON.stringify({ ...JSON.parse(readFileSync(f.file, 'utf8')), current: {} }));
  const withCurrent = nextProject(f.dir, EXAMPLE_NOW);
  expect(withCurrent.refusals.map(row => row.code)).toContain('INPUT_FILE_CHANGED');
  expect(withCurrent.moves).toEqual(report.moves);
});

test('#504 keeps existing named refusals and offers registration before a blocked stored scene', () => {
  const dir = join(tempDir(), 'synthetic stored scene');
  cpSync(CHAIN, dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  // Exercise the committed scene alone, without the option/answer surfaces.
  const composition = arr(obj(obj(project.interview).post).items).map(obj).find(item => item.id === 'post_composition')!;
  delete composition.guide;
  project.inputs = arr(project.inputs).filter(row => obj(row).path !== 'inputs/background.png');
  writeFileSync(file, JSON.stringify(project));
  const before = readFileSync(file);
  const report = nextProject(dir, EXAMPLE_NOW);
  expect(report.refusals.map(row => row.code)).toContain('SCENE_PLATE_UNREGISTERED');
  expect(report.moves.map(move => printedArgs(move.command!))).toEqual([
    ['input', 'add', 'inputs/background.png', dir, '--origin', '<origin>'],
  ]);
  expect(report.accepted).toBe(false);
  expect(readFileSync(file)).toEqual(before);
});

test('#504 skips absent, escaping and symlink plate files', () => {
  const f = plateProject();
  rmSync(join(f.dir, f.foreground));
  const outside = join(tempDir(), 'outside.png');
  cpSync(join(f.dir, f.background), outside);
  symlinkSync(outside, join(f.dir, 'inputs/linked.png'));
  const options = arr(obj(arr(f.set.asks)[0]).options).map(obj);
  options[1]!.fragment = { compose: { plates: [{ image: 'inputs/linked.png' }, { image: '../outside.png' }, { image: outside }] } };
  f.save();
  const adds = nextProject(f.dir, EXAMPLE_NOW).moves.filter(move => move.command?.startsWith('rig-create input add '));
  expect(adds.map(move => printedArgs(move.command!)[2])).toEqual([f.background]);
});

test('#504 ignores historical answers and changed option-set bytes', () => {
  const f = plateProject();
  f.item.history = [structuredClone(f.answer)];
  delete f.item.guide;
  f.item.pending_options = f.binding;
  openPostChoices(f);
  f.save();
  writeFileSync(join(f.dir, String(f.binding.path)), '{}');
  const report = nextProject(f.dir, EXAMPLE_NOW);
  expect(report.refusals.map(row => row.code)).toContain('INTERVIEW_OPTIONS_FILE');
  expect(report.moves).toEqual([]);
});

test('#504 leading-dash plate names remain positional arguments in the printed command', () => {
  const f = plateProject();
  const path = '-alternate.png';
  cpSync(join(f.dir, f.background), join(f.dir, path));
  obj(arr(obj(arr(f.set.asks)[0]).options)[1]).fragment = { scene: { background: { path } } };
  f.save();
  const move = nextProject(f.dir, EXAMPLE_NOW).moves.find(move => move.command?.includes('./-alternate.png'))!;
  expect(move).toBeDefined();
  const args = printedArgs(move.command!).slice(1).map(arg => arg === '<origin>' ? 'synthetic alternate' : arg);
  expect(inputCommand(args, EXAMPLE_NOW).exit).toBe(0);
  expect(nextProject(f.dir, EXAMPLE_NOW).moves.some(move => move.command?.includes('./-alternate.png'))).toBe(false);
});

test('#1235 direction background registration starts after motion, clears when plates are registered and reappears when unregistered', () => {
  const dir = join(tempDir(), 'current-post-plates');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const save = (project: JsonObject): void => writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);

  const base = read();
  const advances = arr(base.advances).map(obj);
  const motionArrival = advances.findIndex(row => row.order === PROJECT_STAGE_ORDER && row.stage === 'motion');
  expect(motionArrival).toBeGreaterThanOrEqual(0);
  base.stage = 'motion';
  base.advances = advances.slice(0, motionArrival + 1);
  expect(obj(base.current).motion).toBeDefined();
  base.signoffs = arr(base.signoffs).filter(row => obj(row).stage !== 'direction-review');
  const interview = obj(base.interview);
  interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
  for (const item of arr(obj(interview.post).items).map(obj)) item.guide = null;
  obj(base.plan).steps = arr(obj(base.plan).steps).filter(step => obj(step).phase === 'rig');
  delete obj(base.current).direction;
  base.inputs = arr(base.inputs).filter(entry => obj(entry).path === base.painting);
  save(base);
  rmSync(join(dir, 'inputs/background.png'), { force: true });
  rmSync(join(dir, 'outputs/direction'), { recursive: true, force: true });
  rmSync(join(dir, 'specs/direction/scene.json'), { force: true });
  rmSync(join(dir, 'specs/direction/direction.json'), { force: true });

  const beforeDirection = nextProject(dir, EXAMPLE_NOW);
  expect(beforeDirection.stage).toBe('motion');
  expect(beforeDirection.awaits).not.toContain('inputs');
  expect(beforeDirection.moves.some(move => move.command?.startsWith('rig-create input add '))).toBe(false);
  expect(beforeDirection.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(advanceCommand(['direction', dir], EXAMPLE_NOW + 100).exit).toBe(0);
  expect(planCommand(['propose', 'direction', dir, '--file', 'plans/direction.md', '--by', 'agent'], EXAMPLE_NOW + 200).exit).toBe(0);

  // Reference inputs under inputs/references/ do not count as scene plates.
  const refPath = 'inputs/references/pose.png';
  cpSync(join(dir, 'inputs/painting.png'), join(dir, refPath));
  Bun.spawnSync(['git', 'init'], { cwd: dir });
  Bun.spawnSync(['git', 'config', 'user.name', 'Synthetic'], { cwd: dir });
  Bun.spawnSync(['git', 'config', 'user.email', 'synthetic@localhost'], { cwd: dir });
  Bun.spawnSync(['git', 'add', '-A'], { cwd: dir });
  Bun.spawnSync(['git', 'commit', '-m', 'seed'], { cwd: dir });
  expect(inputCommand(['add', refPath, dir, '--origin', 'Synthetic pose reference'], EXAMPLE_NOW + 1000).exit).toBe(0);

  const placeholderCommand = `rig-create input add '<background-image>' ${dir} --origin '<origin>'`;
  const initial = nextProject(dir, EXAMPLE_NOW + 2000);
  expect(initial.stage).toBe('direction');
  expect(initial.awaits).toContain('inputs');
  expect(initial.moves.filter(move => move.field === 'inputs').map(move => move.command)).toEqual([placeholderCommand]);
  expect(initial.moves.find(move => move.command === placeholderCommand)?.act)
    .toContain('run rig-parts assemble with config.scene in a separate output directory and use --mask-from figure-mask:<assemble-out>/rig');

  // Copy two plates into inputs/; registering only the first leaves the second unregistered so the move stays.
  cpSync(join(dir, 'outputs/parts/rig/parts/background.png'), join(dir, 'inputs/background.png'));
  cpSync(join(dir, 'outputs/parts/rig/parts/lantern.png'), join(dir, 'inputs/foreground.png'));
  expect(inputCommand(['add', 'inputs/background.png', dir, '--origin', 'Synthetic backdrop plate'], EXAMPLE_NOW + 3000).exit).toBe(0);
  const oneRegistered = nextProject(dir, EXAMPLE_NOW + 4000);
  expect(oneRegistered.awaits).toContain('inputs');
  expect(oneRegistered.moves.some(move => move.command === placeholderCommand)).toBe(true);

  // Registering the second plate clears the remaining input work before the composition pick.
  expect(inputCommand(['add', 'inputs/foreground.png', dir, '--origin', 'Synthetic foreground plate'], EXAMPLE_NOW + 5000).exit).toBe(0);
  const bothRegistered = nextProject(dir, EXAMPLE_NOW + 6000);
  expect(bothRegistered.refusals).toEqual([]);
  expect(bothRegistered.awaits).not.toContain('inputs');
  expect(bothRegistered.moves.filter(move => move.field === 'inputs')).toEqual([]);
  expect(bothRegistered.moves.some(move => move.field === 'current.motion')).toBe(false);
  expect(bothRegistered.moves.filter(move => move.command?.startsWith('rig-create interview-options '))
    .map(move => move.command!.split(' ')[2])).toEqual(['post_composition']);

  // A bound Layers run with changed bytes must leave unregistered input work visible.
  const layer = 'inputs/layers/background.png';
  const layerFile = join(dir, layer);
  const layerBytes = readFileSync(layerFile);
  writeFileSync(layerFile, Buffer.concat([layerBytes, Buffer.from('\n')]));
  const tamperedLayer = nextProject(dir, EXAMPLE_NOW + 6500);
  expect(tamperedLayer.refusals).toContainEqual(expect.objectContaining({
    code: 'DERIVED_FILE_CHANGED', message: expect.stringContaining(layer),
  }));
  expect(tamperedLayer.awaits).toContain('inputs');
  expect(tamperedLayer.moves.filter(move => move.field === 'inputs').map(move => move.command)).toEqual([placeholderCommand]);
  writeFileSync(layerFile, layerBytes);

  // Planted control: unregistering one plate makes the move and 'inputs' await reappear.
  const unregisteredOne = read();
  unregisteredOne.inputs = arr(unregisteredOne.inputs).filter(entry => obj(entry).path !== 'inputs/foreground.png');
  save(unregisteredOne);
  const reappeared = nextProject(dir, EXAMPLE_NOW + 7000);
  expect(reappeared.awaits).toContain('inputs');
  expect(reappeared.moves.filter(move => move.field === 'inputs').map(move => move.command)).toEqual([placeholderCommand]);
});
