import { afterAll, beforeAll, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import partsPackage from '@rig-c/parts/package.json';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { asArray, isObject } from '../src/check.ts';
import { isRunRecordFile, RIG_BUILD_WRAPPER_PNGS_SINCE, sha256, treeFiles } from '../src/current.ts';
import { usesDerivedPlan } from '../src/derived-plan.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, materializeFixture, obj, retimeFixture } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { stageHistoricalBuildOut } from './rig-producer-fixture.ts';

const FIELD = 'current.rig.run';
const CONFIG = 'specs/rig/config.json';
const RIG = 'outputs/rig';
const STAGE = 'outputs/rig.next';
const RUN = `${RIG}/build-run.json`;
const CHECK_REPORT = `${RIG}/check/check.json`;
const PRODUCER_TIMEOUT = 75_000;
const partsBin = join(dirname(Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/package.json'))), partsPackage.bin['rig-parts']);
const toolDirs = [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin')];
const env = { ...process.env, PATH: [...toolDirs, process.env.PATH ?? ''].join(delimiter), SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
const source = jobRuntimeExecArgv()[0];
const baselineEnv = source === undefined ? env : { ...env, BUN_OPTIONS: source };
let suiteRoot: string | undefined;
let seed: string;
let baseline: string;

function publicMotionFixture(dir: string): string {
  // Same pre-rig boundary and step snapshot as next-motion-parts-rebuild.
  const project = materializeFixture(dir, record => {
    record.current = { parts: obj(record.current).parts };
    record.stage = 'motion';
    record.advances = arr(record.advances).slice(0, 2).map(move => ({ ...obj(move), signoffs_before: [], signoff: null }));
    record.signoffs = [];
    const arrival = obj(arr(record.advances).at(-1));
    const stepsBefore = arr(arrival.steps_before).map(obj);
    expect(stepsBefore).toContainEqual({ id: 'motion', phase: 'rig', status: 'pending' });
    const arrivedSteps = new Set(stepsBefore.map(row => row.id));
    const plan = obj(record.plan);
    plan.steps = arr(plan.steps).map(obj).filter(row => arrivedSteps.has(row.id));
    const post = obj(obj(record.interview).post);
    post.held = false;
    post.date = null;
    for (const item of arr(post.items).map(obj)) {
      item.guide = null;
      item.history = [];
    }
    // Leave room for the WARN-era /3 recording after Parts and the rig drafts.
    retimeFixture(record, Date.parse(RIG_BUILD_WRAPPER_PNGS_SINCE), false);
    expect(usesDerivedPlan(record)).toBeTrue();
  }, 'example-current/project.json');
  for (const kind of ['rig', 'motion', 'direction']) rmSync(join(project, 'outputs', kind), { recursive: true, force: true });
  return realpathSync(project);
}

function requireSuccess(command: string[], cwd: string, environment: NodeJS.ProcessEnv, label: string): void {
  const proc = Bun.spawnSync(command, { cwd, env: environment, stdout: 'pipe', stderr: 'pipe', timeout: PRODUCER_TIMEOUT });
  expect(proc.exitCode, `${label}\n${proc.stdout}\n${proc.stderr}`).toBe(0);
}

afterAll(() => {
  if (suiteRoot !== undefined) rmSync(suiteRoot, { recursive: true, force: true });
});

beforeAll(() => {
  suiteRoot = mkdtempSync(join(tmpdir(), 'rig-build-coverage-'));
  seed = publicMotionFixture(join(suiteRoot, 'project'));
  baseline = join(suiteRoot, 'build');
  // One real producer run shared by both legacy cohorts and every negative.
  // Requirements are deliberately implicit, via the bound config file.
  requireSuccess([process.execPath, partsBin, 'build', '--config', CONFIG,
    '--source', 'inputs/painting.png', '--full', 'inputs/layers',
    '--out', STAGE, '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes'],
  seed, baselineEnv, 'baseline rig-parts build');
  renameSync(join(seed, STAGE), baseline);
}, PRODUCER_TIMEOUT + 5_000);

function historicalProject(spec: 'rig-run/2' | 'rig-run/3', adjustArgv?: (argv: string[]) => void): string {
  const dir = join(realpathSync(tempDir("rig build's replay-")), 'project');
  cpSync(seed, dir, { recursive: true });
  stageHistoricalBuildOut(baseline, join(dir, STAGE), spec, adjustArgv);
  const recordedAt = spec === 'rig-run/3' ? Date.parse(RIG_BUILD_WRAPPER_PNGS_SINCE) - 1 : EXAMPLE_NOW;
  const written = recordCommand(['rig', dir, '--from', STAGE, '--config', CONFIG], recordedAt);
  expect(written.exit, written.stderr).toBe(0);
  return dir;
}

function readJson(dir: string, name: string): JsonObject {
  return JSON.parse(readFileSync(join(dir, name), 'utf8')) as JsonObject;
}

function rigPayload(dir: string) {
  return treeFiles(dir, RIG).filter(file => !isRunRecordFile(file.path));
}

function next(dir: string, now = EXAMPLE_NOW): NextReport {
  const result = nextCommand([dir, '--json'], now);
  expect(result.exit, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as NextReport;
}

const classes = [
  ['rig-run/2', 'RIG_BUILD_INPUTS_UNATTESTED'],
  ['rig-run/3', 'RIG_BUILD_WRAPPER_PNGS_UNBOUND'],
] as const;

test.each(classes)('%s next replays the real build and clears %s', (spec, code) => {
  const dir = historicalProject(spec);
  const before = next(dir);
  const old = readJson(dir, RUN);
  expect(before.refusals).toEqual([]);
  expect(before.warnings?.map(finding => finding.code)).toContain(code);
  const staleRig = expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' });
  expect(before.warnings ?? []).not.toContainEqual(staleRig);
  const moves = before.moves.filter(move => move.field === FIELD);
  expect(moves).toHaveLength(1);
  const move = moves[0]!;
  const command = move.runnable_command ?? move.command;
  if (command == null) throw new Error(`No runnable build command: ${move.act}`);
  const text = nextCommand([dir], EXAMPLE_NOW);
  expect(text.exit).toBe(0);
  expect(text.stdout).toContain(command);

  const protectedBefore = spec === 'rig-run/3' ? { files: rigPayload(dir), report: readJson(dir, CHECK_REPORT) } : undefined;
  requireSuccess(['/bin/sh', '-c', command], dir, env, 'printed next command');
  // The printed shell command runs the real CLI on its wall clock.
  const after = next(dir, Math.max(EXAMPLE_NOW, Date.now()));
  expect(after.stage).toBe(before.stage);
  expect(after.refusals).toEqual([]);
  expect(after.warnings?.map(finding => finding.code) ?? []).not.toContain(code);
  expect(after.warnings ?? []).not.toContainEqual(staleRig);
  expect(after.moves.find(move => move.field === FIELD)).toBeUndefined();
  const modern = readJson(dir, RUN);
  expect(modern.spec).toBe('rig-run/3');
  expect(modern.package).toEqual({ name: partsPackage.name, version: partsPackage.version });
  expect(modern.argv).toEqual(old.argv);
  expect(asArray(modern.argv)).not.toContain('--requirements');
  const leaves = asArray(modern.wrapper_pngs).filter(isObject);
  expect(leaves).toHaveLength(6);
  const rig = obj(obj(readJson(dir, 'project.json').current).rig);
  expect(rig.run).toEqual({ path: RUN, sha256: sha256(readFileSync(join(dir, RUN))) });
  expect(rig.built_from).toContainEqual({
    path: 'specs/rig/interview-requirements.json',
    sha256: sha256(readFileSync(join(dir, 'specs/rig/interview-requirements.json'))),
  });
  for (const leaf of leaves) {
    const path = `inputs/layers/${String(leaf.path)}`;
    expect(leaf.sha256).toBe(sha256(readFileSync(join(dir, path))));
    expect(rig.built_from).toContainEqual({ path, sha256: leaf.sha256 });
  }
  if (protectedBefore !== undefined) {
    expect(protectedBefore.files.map(file => file.path)).toContain(CHECK_REPORT);
    const reportAfter = readJson(dir, CHECK_REPORT);
    const beforeKeys = Object.keys(protectedBefore.report);
    const afterKeys = Object.keys(reportAfter);
    const changedKeys = [...new Set([...beforeKeys, ...afterKeys])]
      .filter(key => !isDeepStrictEqual(protectedBefore.report[key], reportAfter[key]));
    expect(rigPayload(dir), `Check report keys ${JSON.stringify({ beforeKeys, afterKeys, changedKeys })}`).toEqual(protectedBefore.files);
  }
}, PRODUCER_TIMEOUT + 5_000);

function expectBlocked(dir: string, code: string, blocker: string): void {
  const report = next(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code, path: FIELD, message: expect.stringContaining(blocker) }));
  expect(report.moves.some(move => move.field === FIELD)).toBe(false);
}

test('a v2 rebuild mirror without its original receipt has no runnable coverage move', () => {
  const dir = historicalProject('rig-run/2');
  renameSync(join(dir, RUN), join(dir, 'saved-build-run.json'));
  // The receipt is a recorded rig file, so its absence refuses first (#1489) and no coverage move is offered.
  const report = next(dir);
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_RIG_FILES_CHANGED', field: 'current.rig.files', message: expect.stringContaining(`${RUN} is missing or differs`),
  }));
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'RIG_BUILD_INPUTS_UNATTESTED', path: FIELD }));
  expect(report.moves.some(move => move.field === FIELD)).toBe(false);
});

test('an explicit projection override has no runnable coverage move', () => {
  const dir = historicalProject('rig-run/2', argv => { argv.push('--project', 'core'); });
  expectBlocked(dir, 'RIG_BUILD_INPUTS_UNATTESTED', '--project overrides config.assemble.project');
});

test('a distinct tied config path blocks the standalone build alongside its config warning', () => {
  const dir = historicalProject('rig-run/2');
  const alias = 'specs/rig/config-alias.json';
  cpSync(join(dir, CONFIG), join(dir, alias));
  const project = readJson(dir, 'project.json');
  const rig = obj(obj(project.current).rig);
  rig.built_from = [...arr(rig.built_from), { path: alias, sha256: sha256(readFileSync(join(dir, alias))) }];
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));

  const report = next(dir);
  expect(report.warnings).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'RIG_BUILD_INPUTS_UNATTESTED', path: FIELD,
      message: expect.stringMatching(/config-alias\.json.*Resolve the tie before offering the combined rebuild/) }),
    expect.objectContaining({ code: 'CURRENT_RIG_CONFIG_AMBIGUOUS', path: 'current.rig.built_from',
      message: expect.stringContaining(alias) }),
  ]));
  expect(report.moves.filter(move => move.field === FIELD || move.field === 'current.rig.built_from')).toEqual([]);
});

test('an occupied rig stage has no runnable wrapper coverage move', () => {
  const dir = historicalProject('rig-run/3');
  mkdirSync(join(dir, STAGE));
  expectBlocked(dir, 'RIG_BUILD_WRAPPER_PNGS_UNBOUND', 'Preserve the occupied outputs/rig.next');
});

test('a same-byte source alias disagrees with the v3 receipt path', () => {
  const dir = historicalProject('rig-run/3', argv => {
    argv[argv.indexOf('--source') + 1] = '../../inputs/alias.png';
  });
  cpSync(join(dir, 'inputs/painting.png'), join(dir, 'inputs/alias.png'));
  expectBlocked(dir, 'RIG_BUILD_WRAPPER_PNGS_UNBOUND', 'exact path/hash bindings');
});

test('the v3 check report must remain hash-bound before and during replay', () => {
  const dir = historicalProject('rig-run/3');
  const move = next(dir).moves.find(entry => entry.field === FIELD);
  const command = move?.runnable_command ?? move?.command;
  if (command == null) throw new Error(`No runnable build command: ${move?.act}`);
  // Keep valid JSON while changing the producer report bytes after next.
  const report = join(dir, CHECK_REPORT);
  writeFileSync(report, readFileSync(report, 'utf8') + '\n');
  const projectPath = join(dir, 'project.json');
  const projectBefore = readFileSync(projectPath);
  const replay = Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 5_000 });
  expect(replay.exitCode).toBe(1);
  expect(replay.stderr.toString()).toContain(`${CHECK_REPORT} changed since next`);
  expect(existsSync(join(dir, STAGE))).toBe(false);
  expect(readFileSync(projectPath)).toEqual(projectBefore);

  const after = next(dir);
  expect(after.warnings).toContainEqual(expect.objectContaining({ code: 'RIG_BUILD_WRAPPER_PNGS_UNBOUND', path: FIELD }));
  expect(after.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
  expect(after.moves.some(move => move.field === FIELD)).toBe(false);
});
