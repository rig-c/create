import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join } from 'node:path';
import { decodePng, encodePng } from '@rig-c/core/plate';
import { exportLayers, readPsdLayers } from '@rig-c/parts/src/layers.ts';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { main } from '../src/cli.ts';
import { checkProject, PLANNED_STEP_OUTPUTS_SINCE, type CheckReport } from '../src/check.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { interviewCommand } from '../src/interview.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { recordCommand } from '../src/record.ts';
import { STEP_STATUS_SCHEMA } from '../src/stage-progress.ts';
import { stepHash } from '../src/step-hash.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, byId, fixture, obj, retimeFixture, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const code = 'PLANNED_RIG_PHYSICS_MISSING';
const undeclared = 'PLANNED_RIG_PHYSICS_UNDECLARED';
const unavailable = 'PLANNED_RIG_PHYSICS_UNAVAILABLE';
const missingMotion = 'PLANNED_MOTION_RENDER_MISSING';
const missingLayers = 'PLANNED_SEETHROUGH_LAYERS_MISSING';
const unregisteredPsd = 'DERIVED_PSD_SOURCE_UNREGISTERED';
const layersSourceMismatch = 'DERIVED_LAYERS_SOURCE_MISMATCH';
const path = 'plan.steps[constraints].physics_required';
const reportPath = 'outputs/rig/check/build-report.json';
const checkRunPath = 'outputs/rig/check/check-run.json';
const legacyHash = '0f184dc72a194b2ab6f1c8bb8c7b4c0a504fa026b699506f9e407e40dad4b173';

const read = (dir: string, file = 'project.json'): JsonObject => JSON.parse(readFileSync(join(dir, file), 'utf8')) as JsonObject;
const write = (dir: string, file: string, record: JsonObject): void => writeFileSync(join(dir, file), JSON.stringify(record));
const check = (dir: string): CheckReport => checkProject(dir, undefined, { now: TEST_NOW, readOnly: true });
const next = (dir: string, now = TEST_NOW): NextReport => JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport;
const revise = (dir: string, args: string[], now = TEST_NOW): void => {
  expect(planCommand(['revise', 'constraints', dir, '--by', 'agent', ...args], now).exit).toBe(0);
};

/** Use the current example's producer evidence, but exercise the explicit-row journey. */
function explicitProject(mutate: (project: JsonObject) => void): string {
  return fixture(project => {
    // The explicit cohort predates the compact plan's creation marker.
    delete project.created_at;
    const outputs = obj(project.current);
    const advances = arr(project.advances).map(obj);
    const enteredAt = (stage: string): number => Date.parse(String(advances.find(move => move.stage === stage)?.at));
    const outputByStep = { seethrough: 'parts', assemble: 'parts', bones: 'rig',
      meshes: 'rig', constraints: 'rig', motion: 'motion', composition: 'direction' };
    for (const [id, output] of Object.entries(outputByStep)) {
      const row = step(project, id);
      // Start after drafting and entering the work stage. Finish after the
      // relevant output is recorded, before the next advance.
      const draftedAt = Date.parse(String(row.drafted_at));
      const startedAt = output === 'parts' ? draftedAt : Math.max(draftedAt, enteredAt(output === 'direction' ? 'direction' : 'motion'));
      const recordedAt = Date.parse(String(obj(outputs[output]).at));
      Object.assign(row, {
        does: `Prepare synthetic ${id}.`,
        produces: `Synthetic ${id} evidence.`,
        bar: 'Retain the proposed synthetic result.',
        status: 'done',
        status_history: [
          { schema: STEP_STATUS_SCHEMA, from_status: 'pending', status: 'in-progress', by: 'agent',
            at: new Date(startedAt + 1).toISOString() },
          { schema: STEP_STATUS_SCHEMA, from_status: 'in-progress', status: 'done', by: 'agent',
            at: new Date(recordedAt + 1).toISOString() },
        ],
      });
    }
    mutate(project);
  }, 'example-current/project.json');
}

function motionProject(mutate: (project: JsonObject) => void = () => {}): string {
  return explicitProject(project => {
    project.stage = 'motion';
    const arrivals = arr(project.advances).map(obj);
    project.advances = arrivals.slice(0, arrivals.findIndex(move => move.stage === 'motion') + 1);
    project.signoffs = arr(project.signoffs).filter(entry => obj(entry).stage === 'parts-review');
    const interview = obj(project.interview);
    byId(arr(obj(interview.post).items), 'post_composition').guide = null;
    interview.step_plans = arr(interview.step_plans).filter(entry => obj(entry).step !== 'direction');
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).filter(entry => obj(entry).phase === 'rig');
    delete obj(project.current).direction;
    delete step(project, 'constraints').physics_required;
    mutate(project);
  });
}

function reportWithCount(dir: string, count: Json | undefined): string {
  const report = read(dir, reportPath);
  const packed = arr(report.gates).map(obj).find(gate => gate.atlas === 'packed');
  const stats = obj(packed?.stats);
  if (count === undefined) delete stats.physicsConstraints;
  else stats.physicsConstraints = count;
  return JSON.stringify(report);
}

/** Change the synthetic producer report and keep its Parts receipt and Create inventory consistent. */
function bindReport(dir: string, bytes: string): void {
  writeFileSync(join(dir, reportPath), bytes);
  const receipt = read(dir, checkRunPath);
  const output = arr(receipt.outputs).map(obj).find(file => file.path === 'build-report.json')!;
  output.sha256 = sha256(bytes);
  write(dir, checkRunPath, receipt);

  const project = read(dir);
  const rig = obj(obj(project.current).rig);
  const files = treeFiles(dir, 'outputs/rig');
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  const rebuiltCheck = arr(obj(rig.rebuild).runs).map(obj).find(run => run.path === checkRunPath)!;
  rebuiltCheck.sha256 = files.find(file => file.path === checkRunPath)!.sha256;
  write(dir, 'project.json', project);
}

function expectRefusedWrite(dir: string, finding: string, run: () => unknown): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  expect(run).toThrow(expect.objectContaining({ code: finding }));
  expect(readFileSync(file)).toEqual(before);
}

const status = (dir: string, id: string, value: string, now = TEST_NOW) => stepStatusCommand([id, value, dir, '--by', 'agent'], now);
const advance = (dir: string, target = 'direction', now = TEST_NOW + 100) => advanceCommand([target, dir], now);
const incomplete = 'PLANNED_STEP_INCOMPLETE';
const cutoff = Date.parse(PLANNED_STEP_OUTPUTS_SINCE);

function dateCompletion(row: JsonObject, at: number): void {
  const [started, completed] = arr(row.status_history).map(obj);
  started!.at = new Date(at - 1).toISOString();
  completed!.at = new Date(at).toISOString();
}

function stampLayers(project: JsonObject): void {
  obj(arr(step(project, 'seethrough').status_history).at(-1)).bound_layers_required = true;
}

function useOldDirectionMoves(project: JsonObject): void {
  const [parts, rig, post, accept] = arr(project.advances).map(obj);
  project.advances = [parts!,
    { ...rig, stage: 'rig-review', order: 'split' },
    { ...post, from_stage: 'rig-review', stage: 'post-interview', order: 'split' },
    { ...accept, from_stage: 'post-interview', stage: 'direction-review', order: 'split', at: new Date(Date.parse(String(accept!.at)) - 1).toISOString() },
    { ...accept, from_stage: 'direction-review', order: 'split' }];
}

function waiveDirection(project: JsonObject, now = TEST_NOW): void {
  byId(arr(obj(obj(project.interview).post).items), 'post_composition').guide = { not_applicable: true,
    because: 'No direction take is required.', by: 'owner', at: new Date(now - 1000).toISOString() };
}

function runShownWriter(dir: string, prefix: string, now: number, suffix = ''): void {
  const command = next(dir, now).moves.find(move => move.command?.startsWith(`${prefix} `) && move.command.endsWith(suffix))?.command;
  expect(command).toBeDefined();
  expect(main(command!.split(' ').slice(1), now)).toBe(0);
}

function runShownProducer(dir: string, producer: string, now: number, fill: (command: string) => string = command => command): string {
  const report = next(dir, now);
  const command = report.moves.find(move => move.command?.includes(`&& ${producer} `))?.command;
  expect(command, JSON.stringify({ refusals: report.refusals, moves: report.moves })).toBeDefined();
  const searchPath = `${join(import.meta.dir, '../node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`;
  const result = Bun.spawnSync(['sh', '-c', fill(command!)], { env: { ...process.env, PATH: searchPath } });
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  return command!;
}

test('legacy constraints warn and a new completion requires a declaration and its evidence', () => {
  const dir = motionProject();
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: undeclared, path }));
  const advice = next(dir);
  expect(advice.moves.filter(move => move.field === path)).toEqual([]);
  expect(advice.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(advance(motionProject()).exit).toBe(0);
  expect(planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Review the same motion definition.'], TEST_NOW).exit).toBe(0);
  expect(status(dir, 'constraints', 'in-progress', TEST_NOW + 1).exit).toBe(0);
  expectRefusedWrite(dir, undeclared, () => status(dir, 'constraints', 'done', TEST_NOW + 1));

  runShownWriter(dir, 'rig-create plan revise constraints', TEST_NOW + 1, '--physics-required');
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code, path }));
  expectRefusedWrite(dir, code, () => status(dir, 'constraints', 'done', TEST_NOW + 2));

  revise(dir, ['--no-physics-required'], TEST_NOW + 2);
  expect(status(dir, 'constraints', 'done', TEST_NOW + 3).exit).toBe(0);
  expect(arr(step(read(dir), 'constraints').status_history).at(-1)).toMatchObject({ physics_declaration_required: true });
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(advance(dir).exit).toBe(0);
  expect(read(dir).stage).toBe('direction');
});

test.each([
  ['direction', 'true', undeclared],
  ['accepted', undefined, undeclared],
  ['accepted', true, code],
  ['motion', true, code],
] as const)('read-only check and next expose the retained %s boundary with physics_required=%s', (stage, value, finding) => {
  const dir = explicitProject(project => {
    if (stage === 'direction') project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
    if (stage === 'accepted') {
      // A retained current rig can belong to a walk with the old stage names.
      useOldDirectionMoves(project);
    }
    project.stage = stage;
    const row = step(project, 'constraints');
    if (value === undefined) {
      delete row.physics_required;
      obj(arr(row.status_history).at(-1)).physics_declaration_required = true;
    }
    else row.physics_required = value;
  });
  const before = readFileSync(join(dir, 'project.json'));
  const interview = interviewCommand(['--check', dir, '--json'], TEST_NOW);
  expect(interview.exit).toBe(1);
  expect((JSON.parse(interview.stdout) as CheckReport).refusals).toContainEqual(expect.objectContaining({ code: finding, path }));
  const advice = next(dir);
  expect(advice.refusals).toContainEqual(expect.objectContaining({ code: finding, field: path }));
  expect(advice.moves.some(move => move.command?.includes('plan revise constraints') && move.command.endsWith('--no-physics-required'))).toBe(true);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

test('next offers both honest authoring choices before a current rig is built', () => {
  const dir = motionProject(project => {
    project.stage = 'rigging';
    project.advances = arr(project.advances).filter(move => obj(move).stage !== 'motion');
    for (const kind of ['rig', 'motion']) delete obj(project.current)[kind];
    for (const id of ['constraints', 'motion']) {
      const row = step(project, id);
      row.status = 'pending';
      delete row.status_history;
    }
  });
  expect(check(dir).refusals).toEqual([]);
  expect(check(dir).warnings.map(finding => finding.code)).not.toContain(undeclared);
  const flagsFor = (action: string) => next(dir).moves.flatMap(move => move.command?.startsWith(`rig-create plan ${action} constraints `)
    ? [move.command.split(' ').at(-1)] : []);
  expect(flagsFor('revise')).toEqual(['--physics-required', '--no-physics-required']);
  expect(planCommand(['remove', 'constraints', dir, '--by', 'agent'], TEST_NOW).exit).toBe(0);
  expect(flagsFor('add')).toEqual(['--physics-required', '--no-physics-required']);
});

test('a bound positive count allows done and advance', () => {
  const dir = motionProject();
  bindReport(dir, reportWithCount(dir, 2));
  expect(status(dir, 'constraints', 'in-progress').exit).toBe(0);
  revise(dir, ['--physics-required']);
  expect(status(dir, 'constraints', 'done', TEST_NOW + 1).exit).toBe(0);
  expect(advance(dir).exit).toBe(0);
});

test.each([true, false])('the optional declaration clears the legacy constraints warning for physics_required=%s', required => {
  const dir = motionProject();
  if (required) bindReport(dir, reportWithCount(dir, 2));
  const flag = required ? '--physics-required' : '--no-physics-required';
  const legacy = check(dir);
  expect(legacy.refusals).toEqual([]);
  expect(legacy.warnings).toContainEqual(expect.objectContaining({ code: undeclared, path,
    message: expect.stringContaining(`rig-create plan revise constraints ${flag} --by agent`) }));
  const completion = step(read(dir), 'constraints').status_history;
  revise(dir, [flag]);
  expect(step(read(dir), 'constraints')).toMatchObject({ status: 'done', status_history: completion!, physics_required: required });
  const checked = check(dir);
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(finding => finding.code)).not.toContain(undeclared);
});

test.each([undefined, '0'] as const)('an unusable count %s refuses done separately from zero', count => {
  const dir = motionProject();
  expect(status(dir, 'constraints', 'in-progress').exit).toBe(0);
  bindReport(dir, reportWithCount(dir, count));
  revise(dir, ['--physics-required']);
  expectRefusedWrite(dir, unavailable, () => status(dir, 'constraints', 'done', TEST_NOW + 1));
  expect(next(dir).warnings).toContainEqual(expect.objectContaining({ code: unavailable, path }));
  expect(next(dir).moves.some(move => move.command?.includes('rig-parts rig '))).toBe(true);
});

test('an unreadable bound report and changed report bytes cannot attest zero physics', () => {
  const dir = motionProject(project => { step(project, 'constraints').physics_required = true; });
  const zero = readFileSync(join(dir, reportPath));
  bindReport(dir, '{');
  expect(check(dir).refusals.map(finding => finding.code)).toEqual([unavailable]);

  writeFileSync(join(dir, reportPath), zero);
  // The changed report is also a recorded rig file (#1489).
  expect(check(dir).refusals.map(finding => finding.code)).toEqual(['CURRENT_RIG_FILES_CHANGED', unavailable]);
  // The writer throws the first refusal; the zero-physics refusal stays in the check above.
  expectRefusedWrite(dir, 'CURRENT_RIG_FILES_CHANGED', () => advance(dir));
});

test('the plan writer binds explicit booleans and preserves undeclared hashes and history', () => {
  const dir = motionProject();
  revise(dir, ['--reason', 'The current definition still fits.']);
  const original = step(read(dir), 'constraints');
  expect(original.physics_required).toBeUndefined();
  expect(stepHash(original)).toBe(legacyHash);

  bindReport(dir, reportWithCount(dir, 2));
  revise(dir, ['--physics-required'], TEST_NOW + 1);
  const optedIn = step(read(dir), 'constraints');
  expect(optedIn.physics_required).toBe(true);
  expect(stepHash(optedIn)).not.toBe(legacyHash);
  revise(dir, ['--no-physics-required'], TEST_NOW + 2);
  const cleared = read(dir);
  const current = step(cleared, 'constraints');
  expect(current.physics_required).toBe(false);
  expect(stepHash(current)).not.toBe(legacyHash);
  expect(stepHash(current)).not.toBe(stepHash(optedIn));
  expect(arr(obj(cleared.plan).replaced).at(-1)).toMatchObject({ step: optedIn, sha256: stepHash(optedIn) });
  expect(checkProject(dir, undefined, { now: TEST_NOW + 2, readOnly: true }).warnings.map(finding => finding.code)).not.toContain(code);
});

test.each(['direction', 'accepted'])('a retained missing render blocks advance to %s and next offers render before done', target => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    delete obj(project.current).motion;
    if (target === 'accepted') waiveDirection(project);
  });
  expect(check(dir).refusals.map(finding => finding.code)).toEqual([missingMotion]);
  expectRefusedWrite(dir, missingMotion, () => advance(dir, target));
  expect(next(dir).moves.some(move => move.command?.includes('rigc render '))).toBe(true);
  expect(status(dir, 'motion', 'in-progress').exit).toBe(0);
  expectRefusedWrite(dir, incomplete, () => advance(dir, target));
  expectRefusedWrite(dir, missingMotion, () => status(dir, 'motion', 'done', TEST_NOW + 1));
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create step-status motion done '))).toBe(false);

  cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create record motion '))).toBe(true);
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], TEST_NOW + 2).exit).toBe(0);
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create step-status motion done '))).toBe(true);
  expect(status(dir, 'motion', 'done', TEST_NOW + 3).exit).toBe(0);
  expect(advance(dir, target).exit).toBe(0);
});

test('a recorded motion digest mismatch and an unbound layer run are both durable refusals', () => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    stampLayers(project);
    project.derived = [];
  });
  writeFileSync(join(dir, 'outputs/motion/frames.json'), '{}');
  expect(check(dir).refusals).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: missingMotion, path: 'plan.steps[motion]' }),
    expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]' }),
  ]));
});

test.each([-1, 0, 1])('only the motion output finding uses the completion timestamp at cutoff offset %i ms', offset => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = true;
    project.derived = [];
    delete obj(project.current).motion;
    for (const id of ['seethrough', 'constraints', 'motion']) dateCompletion(step(project, id), cutoff + offset);
  });
  const report = check(dir);
  const advice = next(dir);
  const layers = expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]' });
  expect(report.warnings).toContainEqual(layers);
  expect(report.refusals).not.toContainEqual(layers);
  expect(report.refusals).toContainEqual(expect.objectContaining({ code, path }));
  expect(advice.refusals).toContainEqual(expect.objectContaining({ code, field: path }));
  const motion = { code: missingMotion, path: 'plan.steps[motion]' };
  expect(report[offset < 0 ? 'warnings' : 'refusals']).toContainEqual(expect.objectContaining(motion));
  expect(report[offset < 0 ? 'refusals' : 'warnings']).not.toContainEqual(expect.objectContaining(motion));
  expect(advice[offset < 0 ? 'warnings' : 'refusals']).toContainEqual(expect.objectContaining(
    offset < 0 ? motion : { code: motion.code, field: motion.path }));
});

test.each([false, true])('historical numbered steps keep their output semantics after adoption=%s', adopted => {
  const dir = fixture(project => {
    project.derived = [];
    if (adopted) project.current = {};
  }, 'example-numbered/example-project.json');
  const report = check(dir);
  const codes = [...report.refusals, ...report.warnings].map(finding => finding.code);
  expect(codes).not.toContain(missingLayers);
  expect(codes).not.toContain(missingMotion);
  expect(codes).not.toContain(undeclared);
});

function partsProject(): string {
  return motionProject(project => {
    project.stage = 'parts';
    delete project.current;
    project.advances = [];
    project.signoffs = [];
    project.derived = [];
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(record => ['assemble', 'seethrough'].includes(String(obj(record).id)));
  });
}

test('current parts needs the layer folder bound to its painting before seethrough is done', () => {
  const dir = partsProject();
  const project = read(dir);
  stampLayers(project);
  write(dir, 'project.json', project);
  const refuseLayers = expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]' });
  expect(check(dir).refusals).toContainEqual(refuseLayers);
  expectRefusedWrite(dir, missingLayers, () => advance(dir, 'rigging'));
  expect(status(dir, 'seethrough', 'in-progress').exit).toBe(0);
  expectRefusedWrite(dir, incomplete, () => advance(dir, 'rigging'));
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', TEST_NOW + 1));
  expect(next(dir).moves.some(move => move.command?.includes('rig-create derived add '))).toBe(true);
  mkdirSync(join(dir, 'derived/incomplete-layers'));
  write(dir, 'derived/incomplete-layers/layers.json', { width: 1, height: 1, layers: [{ name: 'face', filename: 'absent.png' }] });
  expect(derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'derived/incomplete-layers'], TEST_NOW + 1).exit).toBe(0);
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', TEST_NOW + 2));
  expect(derivedCommand(['add', dir, '--source', 'inputs/painting.png', '--file', 'derived/layers'], TEST_NOW + 2).exit).toBe(0);
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create step-status seethrough done '))).toBe(true);
  expect(status(dir, 'seethrough', 'done', TEST_NOW + 3).exit).toBe(0);
  expect(arr(step(read(dir), 'seethrough').status_history).at(-1)).toMatchObject({ bound_layers_required: true });
  expect(check(dir).refusals).not.toContainEqual(refuseLayers);
  rmSync(join(dir, 'derived/layers/layers.json'));
  expect(check(dir).refusals).toContainEqual(refuseLayers);
});

test.each(['verified', 'unrecorded', 'edited', 'unrelated', 'mixed sources', 'original'] as const)(
  'seethrough checks the actual source of a Layers run (%s)', variant => {
    const dir = partsProject();
    const painting = 'inputs/painting.png';
    const workingCopy = 'inputs/painting-opaque.png';
    const unrelated = 'inputs/unrelated.png';
    const folder = 'inputs/layers';
    const opaque = readFileSync(join(dir, painting));
    const { width, height, data } = decodePng(opaque);
    data[3] = 0;
    const original = Buffer.from(encodePng(width, height, data));
    writeFileSync(join(dir, painting), original);
    const project = read(dir);
    Object.assign(arr(project.inputs).map(obj).find(input => input.path === painting)!,
      { sha256: sha256(original), bytes: original.length });
    write(dir, 'project.json', project);
    writeFileSync(join(dir, workingCopy), opaque);
    writeFileSync(join(dir, unrelated), opaque);

    expect(status(dir, 'seethrough', 'in-progress').exit).toBe(0);
    if (variant !== 'unrecorded') {
      expect(derivedCommand(['add', dir, '--source', painting, '--file', workingCopy, '--operation', 'flatten-painting'], TEST_NOW + 1).exit).toBe(0);
    }
    if (variant === 'edited') {
      // Bind the run after editing so its own source hash is intact. Only the
      // flatten-painting binding should reject these otherwise opaque bytes.
      const edited = decodePng(opaque);
      edited.data[0] = (edited.data[0]! + 1) % 256;
      writeFileSync(join(dir, workingCopy), encodePng(width, height, edited.data));
    }
    const sources = variant === 'mixed sources' ? [painting, unrelated]
      : [variant === 'original' ? painting : variant === 'unrelated' ? unrelated : workingCopy];
    expect(derivedCommand(['add', dir, ...sources.flatMap(source => ['--source', source]), '--file', folder], TEST_NOW + 2).exit).toBe(0);
    const report = check(dir);
    if (variant === 'verified' || variant === 'original') {
      expect(report.bound_layers).toBe(folder);
      expect(status(dir, 'seethrough', 'done', TEST_NOW + 3).exit).toBe(0);
      expect(check(dir).refusals).toEqual([]);
      if (variant === 'verified') {
        rmSync(join(dir, folder, 'layers.json'));
        expect(check(dir).refusals).toContainEqual(expect.objectContaining({ code: missingLayers }));
        expect(next(dir).moves.find(move => move.field === 'plan.steps[seethrough]')).toMatchObject({
          command: null, act: expect.stringContaining('Restore the recorded bytes'),
        });
      }
    } else {
      expect(report.bound_layers).toBeUndefined();
      if (variant === 'edited') {
        expect(report.refusals.map(finding => [finding.code, finding.path])).toEqual([
          ['DERIVED_FILE_CHANGED', 'derived[0].sha256'],
        ]);
      }
      expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', TEST_NOW + 3));
      const repair = next(dir).moves.find(move => move.field === 'plan.steps[seethrough]');
      expect(repair?.command).toContain("rig-parts layers --export '<new-layer-folder>'");
    }
    expect(read(dir).painting).toBe(painting);
    expect(readFileSync(join(dir, painting))).toEqual(original);
  },
);

test('step-status requires Layers for a rerun of a historical completion at any date', () => {
  const dir = partsProject();
  const project = read(dir);
  retimeFixture(project, cutoff - 5_000, false);
  dateCompletion(step(project, 'seethrough'), cutoff - 4);
  write(dir, 'project.json', project);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: missingLayers }));
  expect(status(dir, 'seethrough', 'in-progress', cutoff - 2).exit).toBe(0);
  const offered = (now: number) => next(dir, now).moves.some(move =>
    move.command?.startsWith('rig-create step-status seethrough done '));
  expect(offered(cutoff - 1)).toBe(false);
  expect(offered(cutoff)).toBe(false);
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', cutoff));
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', cutoff + 1));
  expectRefusedWrite(dir, missingLayers, () => status(dir, 'seethrough', 'done', cutoff - 1));
});

test('advance dates the candidate and rechecks pre-cutoff motion at direct acceptance', () => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    delete obj(project.current).motion;
    project.signoffs = [];
    for (const entry of arr(project.advances).map(obj)) {
      entry.signoff = null;
      entry.signoffs_before = [];
    }
    retimeFixture(project, cutoff - 5_000, false);
    waiveDirection(project, cutoff);
  });
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: missingMotion }));
  expectRefusedWrite(dir, missingMotion, () => advance(dir, 'accepted', cutoff));
  expectRefusedWrite(dir, missingMotion, () => advance(dir, 'accepted', cutoff + 1));
  const after = next(dir, cutoff);
  expect(after.moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(false);
  expect(after.moves.some(move => move.command?.includes('rigc render ')), JSON.stringify(after)).toBe(true);
  expect(advance(dir, 'accepted', cutoff - 1).exit).toBe(0);
  expect(check(dir).warnings).toContainEqual(expect.objectContaining({ code: missingMotion }));

  const candidate = read(dir);
  const move = obj(arr(candidate.advances).at(-1));
  expect(checkProject(dir, candidate, { now: TEST_NOW, forwardWrite: true, readOnly: true }).refusals).toEqual([]);
  move.at = PLANNED_STEP_OUTPUTS_SINCE;
  expect(checkProject(dir, candidate, { now: cutoff - 1, forwardWrite: true, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: missingMotion }));
});

test.each(['reopening', 'replacing'])('%s a done motion row does not bypass the direct acceptance boundary', action => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    waiveDirection(project);
  });
  if (action === 'reopening') {
    expect(status(dir, 'motion', 'in-progress').exit).toBe(0);
  } else {
    const previous = step(read(dir), 'motion');
    expect(planCommand(['replace', 'motion', dir, '--by', 'agent', '--phase', 'rig', '--order', String(previous.order),
      '--does', String(previous.does), '--produces', String(previous.produces), '--rests-on', 'motion', '--bar', String(previous.bar)], TEST_NOW).exit).toBe(0);
    expectRefusedWrite(dir, incomplete, () => advance(dir, 'accepted'));
    runShownWriter(dir, 'rig-create step-status motion in-progress', TEST_NOW + 1);
  }
  expectRefusedWrite(dir, incomplete, () => advance(dir, 'accepted'));
  runShownWriter(dir, 'rig-create step-status motion done', TEST_NOW + 2);
  runShownWriter(dir, 'rig-create advance accepted', TEST_NOW + 3);
});

test('direct acceptance needs a fresh render for completed motion', () => {
  const dir = motionProject(project => {
    step(project, 'constraints').physics_required = false;
    waiveDirection(project);
  });
  const config = join(dir, 'specs/rig/config.json');
  writeFileSync(config, `${readFileSync(config, 'utf8')}\n`);
  expect(check(dir).refusals).toEqual([]);
  expectRefusedWrite(dir, missingMotion, () => advance(dir, 'accepted'));
  expect(next(dir).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(false);
});

function plannedLayersProject(paintingName?: string) {
  const scratch = tempDir();
  const dir = join(scratch, 'project');
  const source = join(import.meta.dir, '../templates/example-composed-direction/inputs/source');
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Synthetic editor', GIT_AUTHOR_EMAIL: 'editor@example.invalid',
    GIT_COMMITTER_NAME: 'Synthetic editor', GIT_COMMITTER_EMAIL: 'editor@example.invalid' };
  const cliArgs = (now: number) => [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString()];
  const cli = (args: string[], now = TEST_NOW) => Bun.spawnSync([...cliArgs(now), ...args], { env });
  const create = (args: string[], now = TEST_NOW): string => {
    const result = cli(args, now);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    return result.stdout.toString();
  };
  const runCommand = (command: string, now: number): void => {
    const entry = cliArgs(now).map(shellWord).join(' ');
    const result = Bun.spawnSync(['bash', '-c', `rig-create() { ${entry} "$@"; }\n${command}`], { env });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  };
  const runShown = (prefix: string, now: number): void => {
    const report = next(dir, now);
    const command = report.moves.find(move => move.command?.startsWith(`${prefix} `))?.command;
    expect(command, `${prefix}\n${JSON.stringify(report)}`).toBeDefined();
    runCommand(command!, now);
  };
  const original = join(source, 'painting.png');
  const incoming = paintingName === undefined ? original : join(scratch, paintingName);
  if (paintingName !== undefined) cpSync(original, incoming);
  create(['init', dir, '--no-install', '--owner-language', 'en', '--painting', incoming,
    '--origin', 'synthetic source', '--projects-root', scratch]);
  const decisions = [
    { id: 'rig_type', value: 'character.idle', quote: 'Build a standing character with an idle loop.' },
    { id: 'assemble', value: { project: 'core' }, quote: 'Use core projection.' },
  ];
  mkdirSync(join(dir, 'plans'));
  writeFileSync(join(dir, 'plans/parts.md'), `${decisions.map(({ quote }) => quote).join('\n')}\n`);
  create(['plan', 'propose', 'parts', dir, '--file', 'plans/parts.md', '--by', 'agent']);
  const reason = join(scratch, 'reason.txt');
  const valueFile = join(scratch, 'value.json');
  const quoteFile = join(scratch, 'quote.txt');
  writeFileSync(reason, 'Follow the synthetic Parts plan.\n');
  for (const { id, value, quote } of decisions) {
    writeFileSync(valueFile, JSON.stringify(value));
    writeFileSync(quoteFile, quote);
    create(['interview-decision', id, dir, '--by', 'agent', '--reasoning-file', reason,
      '--value-file', valueFile, '--plan-quote-file', quoteFile]);
  }
  for (const [id, order] of [['seethrough', '1'], ['assemble', '2']] as const) {
    create(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', order,
      '--does', 'Prepare synthetic layers.', '--produces', 'Synthetic Parts inputs.', '--rests-on', id, '--bar', 'Keep the painting intact.']);
  }
  return { scratch, dir, source, cli, create, runCommand, runShown };
}

function writeLayeredPsd(file: string, red = 190): void {
  const { writePsd } = createRequire(new URL(import.meta.resolve('@rig-c/parts/package.json')))('ag-psd');
  const data = new Uint8ClampedArray(16 * 16 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([red, 70, 60, 255], i);
  writeFileSync(file, new Uint8Array(writePsd({ width: 128, height: 128, children: [
    { name: 'topwear', left: 48, top: 48, imageData: { width: 16, height: 16, data } },
  ] }, { noBackground: true })));
}

function exportPsdLayers(dir: string, folder: string, source: string): void {
  const searchPath = `${join(import.meta.dir, '../node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`;
  const result = Bun.spawnSync(['rig-parts', 'layers', '--export', folder, source], { cwd: dir, env: { ...process.env, PATH: searchPath } });
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
}

test('the optional PSD export and binding clear the legacy See-through warning', () => {
  const dir = motionProject(project => { project.derived = []; });
  const legacy = check(dir);
  expect(legacy.refusals).toEqual([]);
  expect(legacy.warnings).toContainEqual(expect.objectContaining({ code: missingLayers, path: 'plan.steps[seethrough]',
    message: expect.stringContaining('rig-parts layers --export <run-folder> <PSD>, then run rig-create derived add --source <PSD> --file <run-folder>') }));
  const completion = step(read(dir), 'seethrough').status_history;
  const art = 'inputs/synthetic.psd';
  const folder = 'derived/legacy-layers';
  writeLayeredPsd(join(dir, art));
  expect(main(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD'], TEST_NOW)).toBe(0);
  exportPsdLayers(dir, folder, art);
  expect(derivedCommand(['add', dir, '--source', art, '--file', folder], TEST_NOW + 1).exit).toBe(0);
  expect(step(read(dir), 'seethrough')).toMatchObject({ status: 'done', status_history: completion! });
  const checked = check(dir);
  expect(checked).toMatchObject({ bound_layers: folder, refusals: [] });
  expect(checked.warnings.map(finding => finding.code)).not.toContain(missingLayers);
});

test('#1536 next registers a copied authored PSD before exporting and binding its layers', () => {
  const { scratch, dir, cli, create, runCommand } = plannedLayersProject();
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent']);
  const outside = join(scratch, 'owner art.psd');
  const retained = 'inputs/owner art.psd';
  writeLayeredPsd(outside);
  const before = readFileSync(join(dir, 'project.json'));
  const text = nextCommand([dir], TEST_NOW + 1).stdout;
  expect(text).toContain('copy it into the project under inputs/');
  const register = text.split('\n').map(line => line.trim()).find(line => line.startsWith('rig-create input add '));
  const bind = text.split('\n').map(line => line.trim()).find(line => line.startsWith('rig-create derived add '));
  if (!register || !bind) throw new Error(text);
  const refused = cli(['input', 'add', outside, dir, '--origin', 'Synthetic authored PSD'], TEST_NOW + 1);
  expect(refused.exitCode).toBe(1);
  expect(refused.stderr.toString()).toContain('INPUT_PATH_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);

  cpSync(outside, join(dir, retained));
  runCommand(register.replace("'inputs/<authored-file.psd>'", shellWord(retained)).replace("'<origin>'", "'Synthetic authored PSD'"), TEST_NOW + 1);
  runShownProducer(dir, 'rig-parts layers --export', TEST_NOW + 2,
    command => command.replace("'<layered-input>'", shellWord(retained)));
  runCommand(bind.replace('--source inputs/painting.png', `--source ${shellWord(retained)}`), TEST_NOW + 2);
  expect(check(dir).bound_layers).toBe('inputs/layers');
  expect(obj(arr(read(dir).derived)[0]).source).toEqual({ path: retained, sha256: sha256(readFileSync(outside)) });
});

test('#1561 next runs assemble, propose and check with the registered flattened PNG beside an authored PSD', () => {
  const { scratch, dir, source, create, runShown } = plannedLayersProject('flattened artwork.png');
  const painting = 'inputs/flattened artwork.png';
  const art = 'inputs/authored artwork.psd';
  const layers = 'inputs/layers';
  const assembly = 'specs/rig/assemble.json';
  const rigConfig = 'specs/rig/config.json';
  const requirements = 'specs/rig/interview-requirements.json';
  const example = join(import.meta.dir, '../templates/example-current');
  let now = TEST_NOW + 1;

  const flattened = readFileSync(join(dir, painting));
  const { width, height, data } = decodePng(flattened);
  const manifest = read(source, 'layers/layers.json');
  const children = arr(manifest.layers).map(raw => {
    const { filename, name, left, top } = obj(raw);
    const png = decodePng(readFileSync(join(source, 'layers', String(filename))));
    return { name: String(name), left: Number(left), top: Number(top),
      imageData: { ...png, data: new Uint8ClampedArray(png.data) } };
  });
  // Reuse the lower torso pixels as a separate bottomwear layer. The flattened painting stays identical.
  const torso = children.find(layer => layer.name === 'topwear')!;
  const top = 80;
  const skirt = { name: 'bottomwear', left: torso.left, top, imageData: {
    width: torso.imageData.width, height: torso.top + torso.imageData.height - top,
    data: torso.imageData.data.slice((top - torso.top) * torso.imageData.width * 4),
  } };
  children.splice(children.indexOf(torso) + 1, 0, skirt);
  const { writePsd } = createRequire(new URL(import.meta.resolve('@rig-c/parts/package.json')))('ag-psd');
  const psd = Buffer.from(writePsd({ width, height, imageData: { width, height, data: new Uint8ClampedArray(data) }, children },
    { noBackground: true }));
  writeFileSync(join(dir, art), psd);
  create(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD'], now++);
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent'], now++);

  const path = [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'), process.env.PATH ?? ''].join(delimiter);
  const runPrinted = (operation: string, placeholders: Readonly<Record<string, string>> = {}, usesPainting = true, exit = 0): string => {
    const printed = nextCommand([dir], now++).stdout;
    const prefix = `rig-parts ${operation} `;
    const command = printed.split('\n').map(line => line.trim().replace(/^\[producer\] \([^)]*\) /, ''))
      .find(line => line.startsWith(prefix) || line.includes(`&& ${prefix}`));
    if (!command) throw new Error(printed);
    if (usesPainting) expect(command).toContain(`--source ${shellWord(painting)} `);
    let invocation = command;
    for (const [placeholder, value] of Object.entries(placeholders)) {
      const token = shellWord(placeholder);
      expect(invocation).toContain(token);
      invocation = invocation.replace(token, shellWord(value));
    }
    expect(invocation).not.toMatch(/'<[^']+>'/);
    const result = Bun.spawnSync(['/bin/sh', '-c', invocation], {
      cwd: dir, env: { ...process.env, PATH: path, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH },
      stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
    });
    expect(result.exitCode, `${invocation}\n${result.stdout}\n${result.stderr}`).toBe(exit);
    return `${result.stdout}\n${result.stderr}`;
  };

  runPrinted('layers --export', { '<layered-input>': art }, false);
  runShown('rig-create derived add', now++);
  runShown('rig-create step-status seethrough done', now++);
  expect(check(dir).bound_layers).toBe(layers);
  expect(read(dir)).toMatchObject({ painting, inputs: [
    expect.objectContaining({ path: painting, sha256: sha256(flattened) }),
    expect.objectContaining({ path: art, sha256: sha256(psd) }),
  ], derived: [expect.objectContaining({ path: layers, source: { path: art, sha256: sha256(psd) } })] });

  const assembleSpec = read(example, assembly);
  arr(obj(assembleSpec.assemble).plan).splice(2, 0, ['skirt', 'full', 'bottomwear']);
  mkdirSync(join(dir, dirname(assembly)), { recursive: true });
  write(dir, assembly, assembleSpec);
  runPrinted('assemble');
  runPrinted('check-parts', {}, false);
  runShown('rig-create record parts', now++);
  create(['structure-snapshot', dir], now++);
  create(['advance', 'rigging', dir, '--retain-parts-check', 'evidence/parts-check.json'], now++);

  const reason = 'Keep the synthetic rigid torso.';
  const fixed = 'Keep the painted view.';
  writeFileSync(join(dir, 'plans/rigging.md'), `${fixed} ${reason}\n`);
  writeFileSync(join(dir, 'plans/motion.md'), 'Give the body a four-second breathing loop.\n');
  for (const step of ['rigging', 'motion']) create(['plan', 'propose', step, dir, '--by', 'agent', '--file', `plans/${step}.md`], now++);
  for (const [id, value, quote] of [
    ['turn', { mode: 'fixed' }, fixed], ['meshes', { bust: { excluded: true, reason } }, reason],
  ] as const) {
    write(scratch, 'value.json', value);
    writeFileSync(join(scratch, 'quote.txt'), quote);
    create(['interview-decision', id, dir, '--by', 'agent', '--reasoning-file', join(scratch, 'reason.txt'),
      '--value-file', join(scratch, 'value.json'), '--plan-quote-file', join(scratch, 'quote.txt')], now++);
  }
  for (const step of ['bones', 'meshes', 'constraints', 'motion']) {
    create(['plan', 'add', step, dir, '--by', 'agent', ...(step === 'constraints' ? ['--no-physics-required'] : [])], now++);
  }
  runShown('rig-create advance motion', now++);
  const draft = nextCommand([dir], now).stdout;
  expect(draft).toContain('list its exact part name under not_swinging');
  expect(draft).toContain('AUTHORING.md#CHECK_CARRIER_NOT_EXCITED and #CHECK_TIP_OVER_ROOT');
  expect(existsSync(join(dir, 'outputs/rig.next'))).toBe(false);
  const proposal = 'scratch/rig proposal';
  runPrinted('propose', { '<new-proposal-folder>': proposal });
  const proposed = read(dir, `${proposal}/proposal.json`);
  expect(arr(proposed.bones).length).toBeGreaterThan(0);
  expect(arr(obj(proposed.motion).tracks)).toContainEqual(expect.objectContaining({ chain: 'skirt_c' }));

  // Author the small, independently checked example rig after the exploratory proposal.
  const rigSpec = read(example, rigConfig);
  rigSpec.assemble = assembleSpec.assemble!;
  obj(rigSpec.regions).skirt = 'body';
  write(dir, rigConfig, rigSpec);
  const requirementSpec = read(example, requirements);
  write(dir, requirements, requirementSpec);
  expect(nextCommand([dir], now).stdout).not.toContain('not_swinging');
  runPrinted('rig', {}, false);
  const rig = read(dir, 'outputs/rig.next/rig.json');
  expect(rig.slots).toContainEqual(expect.objectContaining({ name: 'skirt', bone: 'body', attachment: 'skirt' }));
  const reportPath = 'outputs/rig.next/check/check.json';
  const red = runPrinted('check', {}, true, 1);
  const report = read(dir, reportPath);
  expect(red).toContain('CHECK_TIP_OVER_ROOT');
  expect(report).toMatchObject({ PASS: false, TIP_OVER_ROOT: { status: 'FAIL' }, BREATH_VISIBLE: { status: 'PASS' } });
  // The fitted skirt rides the body as a rigid region throughout the idle.
  write(dir, requirements, { ...requirementSpec, not_swinging: ['skirt'] });
  runPrinted('check');
  expect(read(dir, 'outputs/rig.next/check/check.json')).toMatchObject({
    PASS: true,
    TIP_OVER_ROOT: { status: 'SKIP', declared_not_swinging: ['skirt'],
      parts: [expect.objectContaining({ part: 'skirt', unmeasured_reason: 'declared_not_swinging' })] },
    SETUP_MATCHES_PAINTING: { status: 'PASS',
      regions: [expect.objectContaining({ name: 'whole-painting', status: 'PASS', pixel_count: 0 })] },
  });
  expect(readFileSync(join(dir, painting))).toEqual(flattened);
  expect(readFileSync(join(dir, art))).toEqual(psd);
}, 90_000);

test.each(['painting', 'painting with a registered PSD', 'PSD'])('next binds a %s layers run and moves on through the public CLI', (kind) => {
  const { scratch, dir, source, cli, create, runCommand, runShown } = plannedLayersProject();
  const painting = 'inputs/painting.png';
  const art = 'inputs/art with space.psd';
  const unregistered = 'evidence/unregistered.psd';
  const folder = 'inputs/layers';
  const input = kind === 'PSD' ? join(dir, art) : 'scratch/painting-layers';
  if (kind !== 'painting') {
    writeLayeredPsd(join(dir, art));
    if (kind !== 'PSD') create(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD']);
  }
  if (kind !== 'PSD') cpSync(join(source, 'layers'), join(dir, input), { recursive: true });
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent']);
  expect(existsSync(join(dir, folder))).toBe(false);
  expect(check(dir).bound_layers).toBeUndefined();
  if (kind === 'painting with a registered PSD') {
    cpSync(join(dir, input), join(dir, folder), { recursive: true });
    expect(read(dir, `${folder}/layers.json`).source).toBeUndefined();
  } else {
    runShownProducer(dir, 'rig-parts layers --export', TEST_NOW + 1,
      command => command.replace("'<layered-input>'", shellWord(input)));
  }
  const actualSource = kind === 'PSD' ? art : painting;
  if (kind === 'PSD') {
    const artBytes = readFileSync(join(dir, art));
    expect(read(dir, `${folder}/layers.json`).source).toMatchObject({
      path: input, format: 'psd', sha256: sha256(artBytes), parts_version: expect.any(String), command: 'rig-parts layers --export',
    });
    const beforeRegistration = readFileSync(join(dir, 'project.json'));
    const register = next(dir, TEST_NOW + 2).moves.find(move => move.field === 'plan.steps[seethrough]');
    expect(register?.command).toBe(`rig-create input add ${shellWord(art)} ${shellWord(dir)} --origin '<origin>'`);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeRegistration);
    runCommand(register!.command!.replace("'<origin>'", "'Synthetic authored PSD'"), TEST_NOW + 2);

    const bind = (psd: string) => derivedCommand(['add', dir, '--source', psd, '--file', folder], TEST_NOW + 2);
    cpSync(join(dir, art), join(dir, unregistered));
    expectRefusedWrite(dir, unregisteredPsd, () => bind(unregistered));
    const scratchPsd = 'scratch/unregistered.psd';
    cpSync(join(dir, art), join(dir, scratchPsd));
    expectRefusedWrite(dir, 'SCRATCH_BINDING_FORBIDDEN', () => bind(scratchPsd));
    const mismatchedRun = join(scratch, 'mismatched-layers');
    const matchingRun = join(scratch, 'matching-layers');
    writeLayeredPsd(join(dir, art), 100);
    const changedHash = sha256(readFileSync(join(dir, art)));
    try {
      const drift = next(dir, TEST_NOW + 2);
      expect(drift.refusals).toContainEqual(expect.objectContaining({ code: 'INPUT_FILE_CHANGED' }));
      expect(drift.moves.some(move => move.command?.startsWith('rig-create derived add '))).toBe(false);
      expectRefusedWrite(dir, layersSourceMismatch, () => bind(art));
      exportPsdLayers(dir, mismatchedRun, input);
    } finally {
      writeFileSync(join(dir, art), artBytes);
    }
    // The input record is intact again. Only the active export names different source bytes.
    renameSync(join(dir, folder), matchingRun);
    renameSync(mismatchedRun, join(dir, folder));
    try {
      const report = next(dir, TEST_NOW + 2);
      expect(report.refusals).toEqual([]);
      const mismatch = report.moves.find(move => move.field === 'plan.steps[seethrough]');
      expect(mismatch?.command).toBeNull();
      expect(mismatch?.act ?? '').toContain(layersSourceMismatch);
      expect(mismatch?.act ?? '').toContain(sha256(artBytes));
      expect(mismatch?.act ?? '').toContain(changedHash);
    } finally {
      renameSync(join(dir, folder), mismatchedRun);
      renameSync(matchingRun, join(dir, folder));
    }
    const other = 'inputs/other.psd';
    writeFileSync(join(dir, other), Buffer.concat([artBytes, Buffer.from([0])]));
    create(['input', 'add', other, dir, '--origin', 'Different registered PSD bytes'], TEST_NOW + 2);
    const beforeRefusal = readFileSync(join(dir, 'project.json'));
    for (const supplied of [[other], [painting], [art, painting]]) {
      const refused = cli(['derived', 'add', dir, ...supplied.flatMap(path => ['--source', path]), '--file', folder], TEST_NOW + 2);
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.toString()).toContain(`rig-create: ${layersSourceMismatch}:`);
      expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeRefusal);
    }
  }
  const advice = next(dir, TEST_NOW + 2).moves.find(move => move.command?.startsWith('rig-create derived add '));
  if (kind === 'painting') {
    expect(advice?.command).toEndWith(`--source ${painting} --file ${folder}`);
    expect(advice?.act).toContain(`${input}/layers.json`);
    expect(advice?.act).toContain("Confirm that wrapper's painting lineage");
  } else if (kind === 'painting with a registered PSD') {
    expect(advice?.command).toEndWith(`--source '<actual-layer-source>' --file ${folder}`);
    expect(advice?.act).toContain('actual export invocation');
    expect(advice?.act).toContain('PNG actually used by See-through');
    expect(`${advice?.command}\n${advice?.runnable_command}\n${advice?.act}`).not.toContain(art);
  } else {
    expect(advice?.command).toBe(`rig-create derived add ${shellWord(dir)} --source ${shellWord(art)} --file ${folder}`);
  }
  runCommand(advice!.command!.replace("'<actual-layer-source>'", actualSource), TEST_NOW + 2);
  expect(obj(arr(read(dir).derived)[0])).toMatchObject({ kind: 'run', path: folder,
    source: { path: actualSource, sha256: sha256(readFileSync(join(dir, actualSource))) } });
  expect(obj(arr(read(dir).derived)[0]).operation).toBeUndefined();
  if (kind === 'painting') {
    const retained = join(scratch, 'retained-layers');
    renameSync(join(dir, folder), retained);
    try {
      const repair = next(dir, TEST_NOW + 3).moves.find(move => move.field === 'plan.steps[seethrough]');
      expect(repair?.command).toContain('rig-parts layers --export');
      expect(repair?.act).toContain(`--source ${painting} --file`);
    } finally {
      renameSync(retained, join(dir, folder));
    }
    writeLayeredPsd(join(dir, art));
    create(['input', 'add', art, dir, '--origin', 'Unrelated synthetic PSD'], TEST_NOW + 3);
    expectRefusedWrite(dir, layersSourceMismatch,
      () => derivedCommand(['add', dir, '--source', art, '--file', folder], TEST_NOW + 3));
  }
  runShown('rig-create step-status seethrough done', TEST_NOW + 3);
  const checked = JSON.parse(create(['interview', '--check', dir, '--json'], TEST_NOW + 4)) as CheckReport;
  expect(checked).toMatchObject({ ok: true, bound_layers: folder });
  const moves = next(dir, TEST_NOW + 4).moves;
  expect(moves.some(move => move.command?.includes('rig-parts layers --export'))).toBe(false);
  expect(moves.some(move => move.command?.includes(`rig-parts assemble --source ${painting} --full ${folder}`))).toBe(true);
  expect(read(dir).painting).toBe(painting);
  if (kind === 'PSD') {
    // The former writer could bind the same bytes at an unregistered path.
    const historical = read(dir);
    obj(obj(arr(historical.derived)[0]).source).path = unregistered;
    const oldReport = checkProject(dir, historical, { now: TEST_NOW + 4, readOnly: true });
    expect(oldReport.bound_layers).toBeUndefined();
    expect(oldReport.refusals.map(finding => [finding.code, finding.path])).toEqual([[missingLayers, 'plan.steps[seethrough]']]);

    const retained = join(scratch, 'retained.psd');
    renameSync(join(dir, art), retained);
    try {
      const refused = cli(['interview', '--check', dir, '--json'], TEST_NOW + 5);
      expect(refused.exitCode).toBe(1);
      expect(JSON.parse(refused.stdout.toString()).refusals).toContainEqual(expect.objectContaining({
        code: 'DERIVED_FILE_UNREADABLE', path: 'derived[0].source.path',
      }));
      const repair = next(dir, TEST_NOW + 5).moves.find(move => move.field === 'plan.steps[seethrough]');
      expect(repair).toMatchObject({ command: null, act: expect.stringContaining('Restore the recorded bytes') });
    } finally {
      renameSync(retained, join(dir, art));
    }
    expect(checkProject(dir, undefined, { now: TEST_NOW + 6, readOnly: true }).bound_layers).toBe(folder);

    const pngNamedPsd = 'evidence/painting.psd';
    const paintingBytes = readFileSync(join(dir, painting));
    writeFileSync(join(dir, pngNamedPsd), paintingBytes);
    create(['input', 'add', pngNamedPsd, dir, '--origin', 'Synthetic PNG with a PSD suffix'], TEST_NOW + 7);
    const mislabeled = read(dir);
    obj(arr(mislabeled.derived)[0]).source = { path: pngNamedPsd, sha256: sha256(paintingBytes) };
    expect(checkProject(dir, mislabeled, { now: TEST_NOW + 8, readOnly: true }).bound_layers).toBeUndefined();
    mislabeled.painting = pngNamedPsd;
    expect(checkProject(dir, mislabeled, { now: TEST_NOW + 8, readOnly: true }).bound_layers).toBe(folder);
  }
}, 30_000);

test('Parts staging binds the existing PSD export at derived/layers before assembling', () => {
  const { dir, source, create, runCommand } = plannedLayersProject();
  const painting = 'inputs/painting.png';
  const art = 'inputs/art with space.psd';
  const earlier = 'evidence/earlier-layers';
  const folder = 'derived/layers';
  cpSync(join(source, 'layers'), join(dir, earlier), { recursive: true });
  create(['derived', 'add', dir, '--source', painting, '--file', earlier]);
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent']);
  expect(check(dir).bound_layers).toBe(earlier);

  writeLayeredPsd(join(dir, art));
  create(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD']);
  exportPsdLayers(dir, folder, art);
  const move = next(dir, TEST_NOW + 1).moves.find(move => move.field === 'current.parts');
  expect(move?.command).toBe(`rig-create derived add ${shellWord(dir)} --source ${shellWord(art)} --file ${folder}`);
  runCommand(move!.command!, TEST_NOW + 1);
  const resumed = next(dir, TEST_NOW + 2).moves.find(move => move.field === 'current.parts');
  expect(resumed?.command).toContain(`rig-parts assemble --source ${painting} --full ${folder}`);
  expect(read(dir).derived).toEqual([
    expect.objectContaining({ path: earlier }),
    expect.objectContaining({ path: folder, source: { path: art, sha256: sha256(readFileSync(join(dir, art))) } }),
  ]);
}, 30_000);

test('next restores a missing PSD Layers run with a historical painting binding', () => {
  const { scratch, dir, create, runShown } = plannedLayersProject();
  const painting = 'inputs/painting.png';
  const art = 'inputs/art.psd';
  const folder = 'inputs/layers';
  const seethrough = 'plan.steps[seethrough]';
  writeLayeredPsd(join(dir, art));
  create(['input', 'add', art, dir, '--origin', 'Synthetic authored PSD']);
  create(['step-status', 'seethrough', 'in-progress', dir, '--by', 'agent']);
  exportLayers(readPsdLayers(join(dir, art)), join(dir, folder));
  expect(read(dir, `${folder}/layers.json`).source).toBeUndefined();
  const unbound = next(dir, TEST_NOW + 2).moves.find(move => move.field === seethrough);
  expect(unbound?.command).toEndWith(`--source '<actual-layer-source>' --file ${folder}`);

  const custom = 'inputs/layers-other';
  const retained = join(scratch, 'retained-layers');
  renameSync(join(dir, folder), join(dir, custom));
  create(['derived', 'add', dir, '--source', art, '--file', custom], TEST_NOW + 2);
  expect(checkProject(dir, undefined, { now: TEST_NOW + 3, readOnly: true }).bound_layers).toBe(custom);
  renameSync(join(dir, custom), retained);
  try {
    const report = checkProject(dir, undefined, { now: TEST_NOW + 3, readOnly: true });
    expect(report.bound_layers).toBeUndefined();
    const missing = report.warnings.find(finding => finding.code === 'DERIVED_RESULT_MISSING' && finding.path === 'derived[0].path');
    expect(missing).toBeDefined();
    const repairs = next(dir, TEST_NOW + 3).moves.filter(move => move.field === seethrough);
    expect(repairs).toHaveLength(1);
    expect(repairs[0]!.command).toBeNull();
    expect(repairs[0]!.act).toContain(missing!.message);
  } finally {
    renameSync(retained, join(dir, folder));
  }

  // Preserve the historical declaration and append the actual export source.
  create(['derived', 'add', dir, '--source', painting, '--file', folder], TEST_NOW + 3);
  const historical = arr(read(dir).derived);
  expect(historical).toHaveLength(2);
  create(['derived', 'add', dir, '--source', art, '--file', folder], TEST_NOW + 4);
  const record = read(dir);
  const [, paintingRun, psdRun] = arr(record.derived).map(obj);
  expect(arr(record.derived)).toEqual([...historical, psdRun!]);
  expect(record.painting).toBe(painting);
  for (const [entry, source] of [[paintingRun, painting], [psdRun, art]] as const) {
    expect(entry).toMatchObject({ kind: 'run', path: folder,
      source: { path: source, sha256: sha256(readFileSync(join(dir, source))) } });
  }
  expect(psdRun?.members).toEqual(paintingRun?.members);
  expect(psdRun?.sha256).toBe(paintingRun?.sha256);
  const checked = JSON.parse(create(['interview', '--check', dir, '--json'], TEST_NOW + 5)) as CheckReport;
  expect(checked).toMatchObject({ ok: true, bound_layers: folder, refusals: [] });
  expect(checked.warnings).toContainEqual(expect.objectContaining({ code: 'DERIVED_RESULT_MISSING', path: 'derived[0].path' }));
  expect(next(dir, TEST_NOW + 5).moves.some(move => move.field === seethrough)).toBe(false);

  for (const [source, missingBindings] of [[painting, [1]], [art, [0, 2]]] as const) {
    const retained = join(scratch, 'retained-source');
    renameSync(join(dir, source), retained);
    try {
      const report = checkProject(dir, undefined, { now: TEST_NOW + 5, readOnly: true });
      expect(report.bound_layers).toBe(folder);
      expect(report.refusals.filter(finding => finding.code === 'DERIVED_FILE_UNREADABLE').map(finding => finding.path))
        .toEqual(missingBindings.map(index => `derived[${index}].source.path`));
    } finally {
      renameSync(retained, join(dir, source));
    }
  }

  renameSync(join(dir, folder), retained);
  try {
    const report = checkProject(dir, undefined, { now: TEST_NOW + 5, readOnly: true });
    expect(report.bound_layers).toBeUndefined();
    const missing = report.warnings.filter(finding => finding.code === 'DERIVED_RESULT_MISSING');
    expect(missing.map(finding => finding.path)).toEqual(['derived[0].path', 'derived[1].path', 'derived[2].path']);
    const moves = next(dir, TEST_NOW + 5).moves;
    const paintingBindings = moves.flatMap(move => [move.command ?? '', move.runnable_command ?? '', ...move.act.split('\n')])
      .filter(line => line.includes('rig-create derived add ') && line.includes(`--source ${painting} --file`));
    expect(paintingBindings).toEqual([]);
    const repairs = moves.filter(move => move.field === seethrough);
    expect(repairs, JSON.stringify(moves)).toHaveLength(1);
    expect(repairs[0]!.command).toBeNull();
    expect(repairs[0]!.act).toContain(missing[2]!.message);
    expect(repairs[0]!.act).toContain('Restore the recorded bytes');
  } finally {
    renameSync(retained, join(dir, folder));
  }
  runShown('rig-create step-status seethrough done', TEST_NOW + 6);
  const moves = next(dir, TEST_NOW + 7).moves;
  expect(moves.some(move => move.field === seethrough)).toBe(false);
  expect(moves.some(move => `${move.command}\n${move.act}`.includes('rig-create derived add '))).toBe(false);
  expect(moves.some(move => move.command?.includes(`rig-parts assemble --source ${painting} --full ${folder}`))).toBe(true);
  expect(read(dir).derived).toEqual(record.derived);
}, 30_000);

test('next on accepted current history repairs Layers and leaves the unstamped constraints complete', () => {
  const dir = explicitProject(project => {
    stampLayers(project);
    project.derived = [];
    delete step(project, 'constraints').physics_required;
    useOldDirectionMoves(project);
  });
  const report = next(dir);
  expect(report.accepted).toBe(false);
  expect(report.refusals.map(finding => finding.code)).toEqual([missingLayers]);
  expect(report.refusals).toContainEqual(expect.objectContaining({ code: missingLayers, field: 'plan.steps[seethrough]' }));
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: undeclared, path }));
  expect(report.moves.filter(move => move.field === path)).toEqual([]);
  expect(report.moves.some(move => move.command?.startsWith('rig-create advance '))).toBe(false);
  runShownWriter(dir, 'rig-create derived add', TEST_NOW + 3);
  expect(next(dir, TEST_NOW + 4).refusals).toEqual([]);
});

test('next sequences reopen, declaration, rig rebuild and done on a completed undeclared row', () => {
  const dir = motionProject();
  let now = TEST_NOW;
  expect(status(dir, 'constraints', 'in-progress', now++).exit).toBe(0);
  runShownWriter(dir, 'rig-create plan revise constraints', now++, '--physics-required');
  expectRefusedWrite(dir, code, () => status(dir, 'constraints', 'done', now));
  const configPath = 'specs/rig/config.json';
  const config = read(dir, configPath);
  obj(arr(config.bones)[0]).tip = [64, 16];
  config.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0 }];
  write(dir, configPath, config);
  const beforeBuild = readFileSync(join(dir, 'project.json'));
  const build = runShownProducer(dir, 'rig-parts rig', now++);
  expect(build).not.toMatch(/rig-parts check |rig-create record rig /);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeBuild);
  expect(existsSync(join(dir, 'outputs/rig.next/check'))).toBe(false);
  const checkMove = next(dir, now).moves.find(move => move.field === 'current.rig');
  expect(checkMove?.command).toContain('&& rig-parts check --rig outputs/rig.next ');
  expect(checkMove?.command).not.toContain('rig-create record rig ');
  // Use a synthetic attestation for the done preview. The real producer-backed
  // check/record path is exercised independently of this test's timeout.
  bindReport(dir, reportWithCount(dir, 1));
  runShownWriter(dir, 'rig-create step-status constraints done', now++);
  expect(step(read(dir), 'constraints')).toMatchObject({ status: 'done', physics_required: true });
});
