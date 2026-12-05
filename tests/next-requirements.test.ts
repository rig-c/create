import { expect, test } from 'bun:test';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { readRequirements } from '@rig-c/parts/src/requirements.ts';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj } from './fixtures.ts';

const configPath = 'specs/rig/config.json';
const assemblePath = 'specs/rig/assemble.json';
const requirementsPath = 'specs/rig/interview-requirements.json';
const requirements = { spec: 'spine-parts-requirements/1', requirements: [] };
const bars = /^(CUT_JOINT_MATERIAL|ART_JOINT_DISTANCE|SEAM_OVER_RANGE|SETUP_MATCHES_PAINTING|BOUNDARY_COLOUR_STEP) — /;
const optionalLimit = /optional.*SKIP \(undeclared\).*Continue with the runnable moves.*only when the owner or project supplies the limits/;

function read(dir: string, path: string): JsonObject {
  return JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
}

function write(dir: string, path: string, value: JsonObject) {
  writeFileSync(join(dir, path), `${JSON.stringify(value)}\n`);
}

function rigBoundary(): string {
  return fixture(project => {
    project.current = { parts: obj(project.current).parts };
    project.stage = 'motion';
    project.advances = arr(project.advances).slice(0, 2).map(advance => ({
      ...obj(advance), signoffs_before: [], signoff: null,
    }));
    project.signoffs = [];
    const arrival = obj(arr(project.advances).at(-1));
    const ids = new Set(arr(arrival.steps_before).map(row => obj(row).id));
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).filter(row => ids.has(obj(row).id));
    const post = obj(obj(project.interview).post);
    post.held = false;
    post.date = null;
    for (const row of arr(post.items).map(obj)) {
      row.guide = null;
      row.history = [];
    }
  }, 'example-current/project.json');
}

function initialAssembly(): string {
  return fixture(project => {
    project.stage = 'parts';
    project.current = {};
    project.advances = [];
    project.signoffs = [];
    project.inputs = arr(project.inputs).filter(input => obj(input).path !== 'inputs/background.png');
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).filter(step => ['seethrough', 'assemble'].includes(String(obj(step).id)));
    delete plan.rigging_drafted_at;
    const interview = obj(project.interview);
    interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step === 'parts');
    for (const row of arr(interview.waypoints).map(obj)) {
      if (row.id !== 'seethrough' && row.id !== 'assemble') row.guide = null;
    }
    const post = obj(interview.post);
    post.held = false;
    post.date = null;
    for (const row of arr(post.items).map(obj)) {
      row.guide = null;
      row.history = [];
    }
  }, 'example-current/project.json');
}

function authoredLimb(ranged: boolean): JsonObject {
  // Split the shipped synthetic torso rectangle (x 40..87, y 56..119) through its centre.
  return {
    bones: [
      { name: 'body', parent: 'root', at: [64, 64] },
      { name: 'lower', parent: 'body', at: [64, 88], tip: [64, 112] },
    ],
    limbs: { sample: { segments: [
      { part: 'upper', from: 'torso', bone: 'body' },
      { part: 'lower', from: 'torso', bone: 'lower', joint: 'bend', ...(ranged ? { range: [0, 0] } : {}) },
    ] } },
    motion_seams: [{ part: 'upper', neighbour: 'lower' }],
  };
}

function runParts(dir: string, ...args: string[]) {
  const parts = join(import.meta.dir, '../node_modules/.bin/rig-parts');
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    PATH: [dirname(process.execPath), process.env.PATH ?? ''].join(delimiter) };
  const run = Bun.spawnSync([parts, ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 15_000 });
  expect(run.exitCode, `${run.stdout}\n${run.stderr}`).toBe(0);
}

function next(dir: string): NextReport {
  const result = nextCommand([dir, '--json'], EXAMPLE_NOW);
  expect(result.exit, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as NextReport;
  expect(report.refusals).toEqual([]);
  return report;
}

test('next explains optional setup-painting limits and the printed rig commands still run without them', () => {
  const dir = rigBoundary();
  write(dir, requirementsPath, requirements);
  const projectBefore = readFileSync(join(dir, 'project.json'));
  const specBefore = readFileSync(join(dir, configPath));
  const report = next(dir);
  expect(report.moves).toContainEqual(expect.objectContaining({
    field: 'current.rig', command: expect.stringContaining('rig-parts rig --config specs/rig/config.json'),
  }));
  expect(report.moves).toContainEqual(expect.objectContaining({
    role: 'agent', field: `${requirementsPath}.setup_painting`, command: null,
    act: expect.stringMatching(/SETUP_MATCHES_PAINTING.*rgb_tolerance.*max_pixels.*SKIP \(undeclared\)/),
  }));
  expect(nextCommand([dir], EXAMPLE_NOW).stdout).toMatch(optionalLimit);
  for (const subcommand of ['rig', 'check']) {
    const move = next(dir).moves.find(entry => entry.field === 'current.rig'
      && entry.command?.includes(`rig-parts ${subcommand} `));
    const command = move?.runnable_command ?? move?.command;
    if (!command) throw new Error(`next omitted rig-parts ${subcommand}`);
    const run = Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
      env: { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
        PATH: [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'), process.env.PATH ?? ''].join(delimiter) } });
    expect(run.exitCode, `${run.stdout}\n${run.stderr}`).toBe(0);
  }
  const outcomes = obj(read(dir, 'outputs/rig.next/check/check.json').bar_outcomes);
  for (const bar of ['SETUP_MATCHES_PAINTING', 'BOUNDARY_COLOUR_STEP']) {
    expect(outcomes[bar]).toEqual({ status: 'SKIP', reason: 'undeclared' });
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(projectBefore);
  expect(readFileSync(join(dir, configPath))).toEqual(specBefore);
});

test('worked example declarations and multiple parts alone leave the build move unchanged', () => {
  const dir = rigBoundary();
  const report = next(dir);
  expect(report.moves.filter(move => bars.test(move.act))).toEqual([]);
  expect(report.moves.find(move => move.field === 'current.rig')?.command).toContain('rig-parts rig --config');
});

test('next names the config requirements pointer when the rig does not bind a requirements file', () => {
  const dir = rigBoundary();
  const spec = read(dir, configPath);
  delete spec.requirements;
  write(dir, configPath, spec);
  expect(next(dir).moves.filter(move => bars.test(move.act))).toEqual([
    expect.objectContaining({ field: `${configPath}.requirements`, command: null,
      act: expect.stringContaining('Create a spine-parts-requirements/1 file with the requirements array') }),
  ]);
});

test('next makes no declaration claim when the named requirements file is unreadable', () => {
  const dir = rigBoundary();
  writeFileSync(join(dir, requirementsPath), '{');
  const report = next(dir);
  expect(report.moves.filter(move => bars.test(move.act))).toEqual([]);
  expect(report.moves.find(move => move.field === 'current.rig')?.command).toContain('rig-parts rig --config');
});

test('a hash-bound split rig gets declaration advice alongside the runnable check', () => {
  const dir = rigBoundary();
  write(dir, requirementsPath, requirements);
  cpSync(join(dir, 'outputs/rig'), join(dir, 'outputs/rig.next'), { recursive: true });
  rmSync(join(dir, 'outputs/rig.next/check'), { recursive: true });
  const report = next(dir);
  expect(report.moves.find(move => move.field === 'current.rig')?.command)
    .toContain(`rig-parts check --rig outputs/rig.next --parts outputs/parts/rig --source inputs/painting.png --requirements ${requirementsPath}`);
  expect(report.moves.filter(move => bars.test(move.act)).map(move => move.field)).toEqual([`${requirementsPath}.setup_painting`]);
});

test('next offers assembly-time declarations for a lower segment and passes authored cut requirements to Parts', () => {
  const dir = initialAssembly();
  const assemble = { ...read(dir, assemblePath), ...authoredLimb(false) };
  write(dir, assemblePath, assemble);
  const before = next(dir);
  expect(before.moves.filter(move => bars.test(move.act)).map(move => move.act.split(' — ')[0])).toEqual([
    'CUT_JOINT_MATERIAL', 'SEAM_OVER_RANGE',
  ]);
  expect(before.moves.find(move => move.field === 'current.parts')?.command).toContain('rig-parts assemble');

  write(dir, assemblePath, { ...assemble, ...authoredLimb(true), requirements: 'interview-requirements.json' });
  write(dir, requirementsPath, { ...requirements, cut_material: [
    { part: 'lower', joint: 'bend', at: [64, 88], axis: [0, 1], reach_px: 2, bend_degrees: [0, 0] },
  ] });
  expect(readRequirements(join(dir, requirementsPath)).cut_material).toHaveLength(1);
  const after = next(dir);
  expect(after.moves.filter(move => bars.test(move.act))).toEqual([]);
  const assembleCommand = after.moves.find(move => move.field === 'current.parts')?.command;
  expect(assembleCommand).toContain(`--config ${assemblePath} --requirements ${requirementsPath}`);
  const run = Bun.spawnSync(['/bin/sh', '-c', assembleCommand!], { cwd: dir, env: {
    ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    PATH: [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'), process.env.PATH ?? ''].join(delimiter),
  }, stdout: 'pipe', stderr: 'pipe', timeout: 15_000 });
  expect(run.exitCode, `${run.stdout}\n${run.stderr}`).toBe(0);
  expect(read(dir, 'outputs/parts.next/rig/cut_material_sources.json').spec).toBe('rig-parts-cut-material-sources/1');
});

test('recorded lower segments and explicit seam pairs offer the applicable rig declarations', () => {
  const dir = rigBoundary();
  const limb = authoredLimb(false);
  write(dir, assemblePath, { ...read(dir, assemblePath), ...limb });
  const rig = read(dir, configPath);
  const regions = obj(rig.regions);
  delete regions.torso;
  write(dir, configPath, { ...rig, ...limb });
  write(dir, requirementsPath, requirements);
  const stage = 'outputs/parts.next';
  runParts(dir, 'assemble', '--source', 'inputs/painting.png', '--full', 'inputs/layers', '--config', assemblePath, '--out', stage);
  runParts(dir, 'check-parts', '--parts', `${stage}/rig`, '--out', `${stage}/check`);
  expect(readPartsManifest(join(dir, stage, 'rig/parts.json')).motion_seams).toEqual([{ part: 'upper', neighbour: 'lower' }]);
  const recorded = recordCommand(['parts', dir, '--from', stage, '--config', assemblePath], EXAMPLE_NOW - 1);
  expect(recorded.exit, recorded.stderr).toBe(0);
  const report = next(dir);
  const declaration = report.moves.filter(move => bars.test(move.act));
  expect(declaration.map(move => move.act.split(' — ')[0])).toEqual([
    'CUT_JOINT_MATERIAL', 'SEAM_OVER_RANGE', 'ART_JOINT_DISTANCE', 'SETUP_MATCHES_PAINTING', 'BOUNDARY_COLOUR_STEP',
  ]);
  expect(declaration[0]?.act).toMatch(/--requirements.*cut_material_sources\.json.*check-parts.*record parts/);
  expect(declaration[1]?.field).toBe(`${assemblePath}.limbs`);
  expect(declaration[1]?.act).toMatch(/range.*"lower".*check-parts.*record parts/);
  expect(declaration[2]?.act).toMatch(/fixed setup skeleton.*fixed_skeleton.*within_px/);
  expect(declaration[4]?.act).toContain('boundary_colour.max_step_excess');
  for (const move of declaration.slice(3)) {
    expect(move.command).toBeNull();
    expect(move.act).toMatch(optionalLimit);
  }

  const path = join(dir, 'outputs/parts/rig/parts.json');
  writeFileSync(path, `${readFileSync(path, 'utf8')}\n`);
  expect(next(dir).moves.filter(move => bars.test(move.act))).toEqual([]);
});
