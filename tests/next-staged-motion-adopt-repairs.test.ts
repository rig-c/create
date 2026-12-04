import { expect, test } from 'bun:test';
import { decodePng, encodePng } from '@rig-c/core/plate';
import { appendFileSync, cpSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { sha256, treeFiles } from '../src/current.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { currentOutputMove, withStaleOutputs } from '../src/next-stale.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, materializeFixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const MOTION = 'MOTION_RENDER_INPUTS_UNATTESTED';
const ADOPTED = 'ADOPTED_OUTPUT_INPUTS_UNBOUND';
const load = createRequire(import.meta.url);
const example = join(TEMPLATES_DIR, 'example-current');

function readJson(path: string): JsonObject {
  return JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
}

function next(dir: string): NextReport {
  const result = nextCommand([dir, '--json'], EXAMPLE_NOW);
  expect(result.exit, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout) as NextReport;
  expect(report.refusals).toEqual([]);
  return report;
}

function writerEnv(dir: string, now: number): NodeJS.ProcessEnv {
  const bin = join(dir, 'test-bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(realpathSync(process.execPath), join(bin, 'bun'));
  const writer = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString()];
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${writer.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  return { ...process.env, PATH: bin, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
}

function execute(dir: string, command: string, env: NodeJS.ProcessEnv) {
  return Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
}

function assertExit(result: ReturnType<typeof execute>) {
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
}

function forwardMotion(project: JsonObject): void {
  const current = obj(project.current);
  project.current = { parts: current.parts, rig: current.rig, motion: current.motion };
  project.stage = 'motion';
  project.advances = arr(project.advances).slice(0, 2).map(advance => ({ ...obj(advance), signoffs_before: [], signoff: null }));
  project.signoffs = [];
  const arrival = obj(arr(project.advances).at(-1));
  const statuses = new Map(arr(arrival.steps_before).map(obj).map(row => [row.id, row.status]));
  const at = Date.parse(String(arrival.at));
  const plan = obj(project.plan);
  plan.steps = arr(plan.steps).map(obj).flatMap(row => {
    const status = statuses.get(row.id);
    if (status === undefined) return [];
    const status_history = arr(row.status_history).map(obj).filter(event => Date.parse(String(event.at)) <= at);
    return [{ ...row, status, status_history }];
  });
  const post = obj(obj(project.interview).post);
  post.held = false;
  post.date = null;
  for (const item of arr(post.items).map(obj)) {
    item.guide = null;
    item.history = [];
  }
}

test.each(['accepted', 'motion'])('records a verified staged render at %s and clears its attestation warning', stage => {
  const dir = join(realpathSync(tempDir()), "agent's project; still literal");
  if (stage === 'motion') materializeFixture(dir, forwardMotion);
  else cpSync(example, dir, { recursive: true });
  const prior = obj(obj(readJson(join(dir, 'project.json')).current).motion);
  const from = 'outputs/motion.next';
  const leaf = 'render-run.json';
  const staged = join(dir, from);
  const env = writerEnv(dir, EXAMPLE_NOW);
  cpSync(join(dir, 'outputs/motion'), staged, { recursive: true });
  const receipt = readFileSync(join(staged, leaf));
  rmSync(join(staged, leaf));
  assertExit(execute(dir, `rig-create record motion ${shellWord(dir)} --from ${from}`, env));

  const unbound = next(dir);
  expect(unbound.stage).toBe(stage);
  expect(unbound.warnings).toContainEqual(expect.objectContaining({ code: MOTION }));
  const blocked = unbound.moves.find(move => move.field === 'current.motion' && move.act.includes('REBUILD_ARGS_UNRECORDED'));
  expect(blocked).toMatchObject({ command: null, act: expect.stringContaining('no verified staged render') });
  expect(blocked?.runnable_command).toBeUndefined();
  const retained = treeFiles(dir, 'outputs/motion');

  // The original Core producer directory is exact evidence for the unstamped copy.
  cpSync(join(example, 'outputs/motion'), staged, { recursive: true });
  if (stage === 'accepted') {
    const changed = join(staged, 'idle@1fps/f0000.png');
    appendFileSync(changed, 'changed');
    expect(next(dir).moves).toContainEqual(expect.objectContaining({ field: 'current.motion', command: null,
      act: expect.stringContaining('differs from the retained motion payload') }));
    cpSync(join(example, 'outputs/motion/idle@1fps/f0000.png'), changed);
    const wrongRig = readJson(join(staged, leaf));
    const skeleton = arr(wrongRig.inputs).map(obj).find(input => input.role === 'skeleton')!;
    skeleton.sha256 = '0'.repeat(64);
    writeFileSync(join(staged, leaf), JSON.stringify(wrongRig));
    expect(next(dir).moves).toContainEqual(expect.objectContaining({ field: 'current.motion', command: null,
      act: expect.stringMatching(/^RECORD_RUN_INVALID: .*does not match the receipt's skeleton input/) }));
    writeFileSync(join(staged, leaf), receipt);
    const invalid = readJson(join(staged, leaf));
    invalid.argv = [...arr(invalid.argv), '--out=other'];
    writeFileSync(join(staged, leaf), JSON.stringify(invalid));
    expect(next(dir).moves).toContainEqual(expect.objectContaining({ field: 'current.motion', command: null,
      act: expect.stringContaining('repeats --out') }));
    writeFileSync(join(staged, leaf), receipt);
  }

  const ready = next(dir);
  const move = ready.moves.find(move => move.field === 'current.motion' && move.act.includes('verified outputs/motion.next/render-run.json'));
  const command = move?.runnable_command ?? move?.command;
  if (!command) throw new Error(JSON.stringify(ready));
  expect(ready.accepted).toBe(stage === 'accepted');
  expect(ready.warnings).toContainEqual(expect.objectContaining({ code: MOTION }));
  expect(ready.moves.filter(move => move.field !== 'current.motion')).toEqual(unbound.moves.filter(move => move.field !== 'current.motion'));
  expect(ready.awaits).toEqual(unbound.awaits);
  expect(command).toContain('record motion');
  expect(command).not.toContain('rigc render');
  if (stage === 'accepted') {
    const project = readJson(join(dir, 'project.json'));
    const current = obj(project.current);
    const existing = currentOutputMove(dir, 'motion', shellWord);
    const forward = { ...ready, moves: [...ready.moves.filter(candidate => candidate !== move), existing] };
    const deduped = withStaleOutputs(dir, current, ready.warnings ?? [], forward, shellWord, new Map(), project, false, EXAMPLE_NOW, {});
    expect(deduped.moves).toEqual(forward.moves);
    expect(deduped.awaits).toEqual(forward.awaits);

    const upstream = { code: 'OUTPUT_STALE', path: 'current.rig', message: 'current.rig: changed rig input' };
    const blocked = withStaleOutputs(dir, current, [upstream, ...(ready.warnings ?? [])],
      { ...forward, moves: [] }, shellWord, new Map(), project, false, EXAMPLE_NOW, {});
    expect(blocked.moves.map(candidate => candidate.field)).toEqual(['current.rig']);

    const before = readFileSync(join(dir, 'project.json'));
    appendFileSync(join(staged, leaf), '\n');
    const rejected = execute(dir, command, env);
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr.toString()).toContain('changed since next');
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    expect(treeFiles(dir, 'outputs/motion')).toEqual(retained);
    writeFileSync(join(staged, leaf), receipt);
  }
  assertExit(execute(dir, command, env));
  const after = next(dir);
  expect(after.stage).toBe(stage);
  expect(after.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: MOTION }));
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked).toMatchObject({ ok: true, refusals: [] });
  expect(checked.warnings).not.toContainEqual(expect.objectContaining({ code: MOTION }));
  expect(treeFiles(dir, 'outputs/motion').filter(file => !file.path.endsWith(`/${leaf}`))).toEqual(retained);
  expect(obj(obj(readJson(join(dir, 'project.json')).current).motion)).toMatchObject({
    files_sha256: prior.files_sha256, run: { path: `outputs/motion/${leaf}`, sha256: sha256(receipt) },
  });
});

function adoptedPartsProject(): string {
  const dir = join(realpathSync(tempDir('staged-v1-parts-')), 'project');
  cpSync(realpathSync(join(import.meta.dir, 'fixtures/adopted-animations')), dir, { recursive: true });
  return dir;
}

function stageAssembly(dir: string): void {
  cpSync(join(example, 'derived/layers'), join(dir, 'derived/layers'), { recursive: true });
  cpSync(join(example, 'specs/rig/assemble.json'), join(dir, 'specs/rig/assemble.json'));
  cpSync(join(example, 'outputs/parts'), join(dir, 'outputs/parts.next'), { recursive: true });
}

test('records a staged assembly carrying the exact adopted v1 Parts payload', () => {
  const dir = adoptedPartsProject();
  const env = writerEnv(dir, EXAMPLE_NOW);
  const numbered = treeFiles(dir, 'outputs/v1');
  const isPartsWarning = expect.objectContaining({ code: ADOPTED, path: 'current.parts' });
  const before = next(dir);
  expect(before.warnings).toContainEqual(isPartsWarning);
  expect(before.moves).toContainEqual(expect.objectContaining({ field: 'current.parts', command: null,
    act: expect.stringContaining('REBUILD_ARGS_UNRECORDED: current.parts does not establish a runnable assemble recipe') }));
  expect(before.moves).toContainEqual(expect.objectContaining({ field: 'current.rig', command: null,
    act: expect.stringContaining('REBUILD_ARGS_UNRECORDED: current.rig needs a producer-backed Parts basis') }));

  stageAssembly(dir);
  const config = join(dir, 'specs/rig/assemble.json');
  const original = readFileSync(config);
  appendFileSync(config, '\n');
  expect(next(dir).moves).toContainEqual(expect.objectContaining({ field: 'current.parts', command: null,
    act: expect.stringContaining('must match the staged assemble config binding') }));
  writeFileSync(config, original);
  const ready = next(dir);
  const move = ready.moves.find(move => move.field === 'current.parts' && move.act.includes('byte-identical numbered Parts payload'));
  const command = move?.runnable_command ?? move?.command;
  if (!command) throw new Error(JSON.stringify(ready));
  expect(ready.moves.filter(move => move.field !== 'current.parts')).toEqual(before.moves.filter(move => move.field !== 'current.parts'));
  expect(command).toContain('record parts');
  expect(command).toContain('--config specs/rig/assemble.json');
  expect(command).not.toContain('rig-parts assemble');
  const receipt = readFileSync(join(dir, 'outputs/parts.next/run.json'));
  assertExit(execute(dir, command, env));

  const after = next(dir);
  expect(after.stage).toBe(before.stage);
  expect(after.warnings ?? []).not.toContainEqual(isPartsWarning);
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked.ok).toBeTrue();
  expect(checked.warnings).not.toContainEqual(isPartsWarning);
  expect(treeFiles(dir, 'outputs/v1')).toEqual(numbered);
  expect(obj(obj(readJson(join(dir, 'project.json')).current).parts)).toMatchObject({
    run: { path: 'outputs/parts/run.json', sha256: sha256(receipt) },
  });
});

test('a real colour replacement with an adopted root requires a replay recipe before any record', () => {
  const dir = adoptedPartsProject();
  const env = writerEnv(dir, EXAMPLE_NOW);
  const source = 'outputs/v1/out';
  const from = 'outputs/parts.next';
  const crop = readFileSync(join(dir, source, 'parts/lantern.png'));
  const { width, height, data } = decodePng(crop);
  data[0] = (data[0]! + 1) % 256;
  const changed = Buffer.from(encodePng(width, height, data));
  const manifest = readJson(join(dir, source, 'parts.json'));
  const part = arr(manifest.parts).map(obj).find(row => row.name === 'lantern')!;
  mkdirSync(join(dir, 'derived/coverage-edit'), { recursive: true });
  writeFileSync(join(dir, 'derived/coverage-edit/lantern.png'), changed);
  writeFileSync(join(dir, 'derived/coverage-edit/edits.json'), JSON.stringify({
    rig_size: manifest.rig_size, dir: '.', edits: [{ box: [part.x, part.y, part.w, part.h], receipt: {
      part: part.name, file: 'lantern.png', sha256: sha256(changed), from_sha256: sha256(crop), editor: 'synthetic-editor',
    } }],
  }));
  const runParts = (args: string[]) => assertExit(Bun.spawnSync([process.execPath, load.resolve('@rig-c/parts/cli.ts'), ...args], {
    cwd: dir, env, stdout: 'pipe', stderr: 'pipe',
  }));
  const digest = partsReplacementApi().replacementTreeDigest(join(dir, source));
  runParts(['replace-parts', '--parts', source, '--edits', 'derived/coverage-edit/edits.json',
    '--out', `${from}/rig`, '--source-sha256', digest]);
  runParts(['check-parts', '--parts', `${from}/rig`, '--out', `${from}/check`]);
  const receipt = readJson(join(dir, from, 'rig/parts.json')).replacement_record;
  expect(typeof receipt).toBe('string');
  assertExit(execute(dir, `rig-create record parts ${shellWord(dir)} --from ${from} --replacement-record ${shellWord(`${from}/rig/${String(receipt)}`)}`, env));
  stageAssembly(dir);
  const report = next(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: ADOPTED, path: 'current.parts' }));
  const moves = report.moves.filter(move => move.field === 'current.parts');
  expect(moves).toContainEqual(expect.objectContaining({
    command: null, act: expect.stringContaining('REBUILD_ARGS_UNRECORDED: current.parts.replacement'),
  }));
  expect(moves.every(move => move.command === null && move.runnable_command === undefined)).toBeTrue();
});

test('records matching numbered motion from a staged render of the exact adopted rig', () => {
  const dir = adoptedPartsProject();
  const env = writerEnv(dir, EXAMPLE_NOW);
  assertExit(execute(dir, `rig-create record motion ${shellWord(dir)} --adopt`, env));
  const numbered = treeFiles(dir, 'outputs/v1');
  const warning = expect.objectContaining({ code: ADOPTED, path: 'current.motion' });
  const before = next(dir);
  expect(before.warnings).toContainEqual(warning);
  expect(before.moves).toContainEqual(expect.objectContaining({
    field: 'current.motion', command: null, act: expect.stringContaining('REBUILD_ARGS_UNRECORDED:'),
  }));

  // The numbered fixture's receipt describes the pre-registration layout. Let
  // Core produce a new receipt with the actual retained build path.
  const core = load.resolve('@rig-c/core/bin/rigc');
  assertExit(Bun.spawnSync([process.execPath, core, 'render', '--candidate', 'outputs/v1/out/check/build',
    '--out', 'outputs/motion.next', '--animation', 'idle', '--fps', '4', '--max', '128', '--poser', 'core'],
  { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' }));
  const ready = next(dir);
  const move = ready.moves.find(move => move.field === 'current.motion' && move.act.includes('verified outputs/motion.next/render-run.json'));
  const command = move?.runnable_command ?? move?.command;
  if (!command) throw new Error(JSON.stringify(ready));
  expect(command).toContain('record motion');
  const receipt = readFileSync(join(dir, 'outputs/motion.next/render-run.json'));
  assertExit(execute(dir, command, env));
  const after = next(dir);
  expect(after.stage).toBe(before.stage);
  expect(after.warnings ?? []).not.toContainEqual(warning);
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked.ok).toBeTrue();
  expect(checked.warnings).not.toContainEqual(warning);
  expect(treeFiles(dir, 'outputs/v1')).toEqual(numbered);
  expect(obj(obj(readJson(join(dir, 'project.json')).current).motion)).toMatchObject({
    run: { path: 'outputs/motion/render-run.json', sha256: sha256(receipt) },
  });
});

test('a numbered direction inventory leaves its current scene and compose inputs unbound', () => {
  const dir = join(realpathSync(tempDir('staged-numbered-direction-')), 'project');
  // Match the numbered-post adoption control in record-adopt.test.ts.
  const compose = {
    'outputs/v4/compose/compose-run.json': '{"spec":"rig-compose-run/1"}',
    'outputs/v4/compose/check/check.json': '{"spec":"rig-parts-check/1","PASS":true}',
    'outputs/v4/compose/check/build/skeleton.model.json': '{"spec":"rigc-compiled/3"}',
    'outputs/v4/compose/check/extremes/actor:body_turn/extremes.json': '{"extremes":[]}',
    'outputs/v4/compose/check/extremes/actor:body_turn/extremes.png': 'synthetic extreme pose',
    'outputs/v4/compose/check/extremes/actor:tilt/extremes.json': '{"extremes":[]}',
  };
  materializeFixture(dir, project => {
    const post = arr(project.versions).map(obj).find(version => version.n === 4)!;
    post.outputs = [...arr(post.outputs), ...Object.entries(compose).map(([path, bytes]) => ({
      path, sha256: sha256(bytes), bytes: Buffer.byteLength(bytes),
    }))];
  }, 'example-numbered/example-project.json', compose);
  assertExit(execute(dir, `rig-create record direction ${shellWord(dir)} --adopt`, writerEnv(dir, EXAMPLE_NOW)));
  const report = next(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: ADOPTED, path: 'current.direction' }));
  const moves = report.moves.filter(move => move.field === 'current.direction');
  expect(moves).toContainEqual(expect.objectContaining({ command: null,
    act: expect.stringContaining('REBUILD_ARGS_UNRECORDED: current.direction needs a current scene and direction binding') }));
  expect(moves.every(move => move.command === null && move.runnable_command === undefined)).toBeTrue();
});
