import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { currentFindings, sha256 } from '../src/current.ts';
import { NEXT_SCHEMA, nextProject, type NextReport } from '../src/next.ts';
import { amendedRigConfig, stagedMotionRigStatus, withStaleOutputs } from '../src/next-stale.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { recordCommand } from '../src/record.ts';
import { testClock } from './clock.ts';
import { ownerChatArgs, tempDir } from './helpers.ts';

const CONFIG = 'specs/rig/config.json';
const ATLAS = 'outputs/rig/check/build/skeleton.atlas';
const FRAMES = 'outputs/motion/frames.json';
const STAMP = 'outputs/motion.next/render-run.json';
const ALL = ['current.parts', 'current.rig', 'current.motion', 'current.direction'];

function example() {
  const dir = join(realpathSync(tempDir()), 'cascade project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const file = (path: string) => join(dir, path);
  const read = (path: string) => obj(JSON.parse(readFileSync(file(path), 'utf8')));
  const write = (path: string, record: JsonObject) => writeFileSync(file(path), JSON.stringify(record));
  const project = read('project.json');
  const current = obj(project.current);
  const next = () => nextProject(dir, EXAMPLE_NOW);
  const healthy = next();
  expect(healthy).toMatchObject({ stage: 'accepted', accepted: true, refusals: [], awaits: [] });
  expect(stale(healthy)).toEqual([]);
  expect(healthy.moves.map(move => move.command)).toEqual([`rig-create handoff ${shellWord(dir)} --json`]);
  return { dir, file, read, write, project, current, next };
}

function stale(report: Pick<NextReport, 'warnings'>) {
  return (report.warnings ?? []).filter(row => row.code === 'OUTPUT_STALE').map(row => row.path);
}

// Inspect the recorded edges independently of the plan cursor and its completion warnings.
function graph(dir: string, project: JsonObject) {
  const warnings: Finding[] = [];
  const refusals = currentFindings(dir, project, warnings, { now: EXAMPLE_NOW });
  return { warnings, refusals };
}

// Feed real edge findings into the public planner with a pending forward move.
function replay(dir: string, project: JsonObject, deferMotion = false) {
  const { warnings, refusals } = graph(dir, project);
  expect(refusals).toEqual([]);
  const forward: NextReport = {
    schema: NEXT_SCHEMA, project_id: String(project.name), stage: 'direction', effective_stage: 'direction',
    accepted: false, refusals: [], warnings, awaits: ['project.stage'],
    moves: [{ role: 'agent', field: 'stage', awaits: 'project.stage', act: 'Advance to acceptance.',
      command: `rig-create advance accepted ${shellWord(dir)}` }],
  };
  return withStaleOutputs(dir, obj(project.current), warnings, forward, shellWord, new Map(),
    project, deferMotion, EXAMPLE_NOW, {});
}

function editRig(config: JsonObject, amplitude: number) {
  obj(arr(obj(config.motion).tracks)[0]).amp = amplitude;
  return config;
}

for (const [path, expected] of [
  ['inputs/background.png', ['current.direction']],
  ['inputs/painting.png', ALL],
] as const) {
  test(`#1670 same-size hash drift at ${path} invalidates only its consumers and blocks duplicate registration`, () => {
    const { file, project, next } = example();
    const index = arr(project.inputs).findIndex(row => obj(row).path === path);
    const original = readFileSync(file(path));
    expect(obj(arr(project.inputs)[index])).toMatchObject({ sha256: sha256(original), bytes: original.length });
    // The plate and the Parts layer start byte-identical but have different consumers.
    expect(readFileSync(file('derived/layers/background.png'))).toEqual(readFileSync(file('inputs/background.png')));
    const changed = Buffer.from(original);
    changed[changed.length - 1] ^= 1;
    writeFileSync(file(path), changed);
    const result = next();
    expect(result.accepted).toBe(false);
    expect(result.refusals).toContainEqual(expect.objectContaining({ code: 'INPUT_FILE_CHANGED', field: `inputs[${index}]` }));
    expect(stale(result)).toEqual([...expected]);
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: 'OUTPUT_STALE', path: expected[0], message: expect.stringContaining(`${path} now hashes ${sha256(changed).slice(0, 12)}`),
    }));
    expect(result.moves.some(move => /rig-create (input add|record |advance |handoff )/.test(move.command ?? ''))).toBe(false);
    writeFileSync(file(path), original);
    expect(next()).toMatchObject({ accepted: true, refusals: [], awaits: [] });
  });
}

test('#1670 rig-only drift keeps Parts and guards the ordered build, check and record with the edited digest', () => {
  const { dir, file, read, write, next } = example();
  write(CONFIG, editRig(read(CONFIG), 1.2));
  const digest = sha256(readFileSync(file(CONFIG)));
  const result = next();
  expect(result.refusals).toEqual([]);
  expect(stale(result)).toEqual(ALL.slice(1));
  expect(result.warnings?.filter(row => row.code === 'OUTPUT_CONFIG_UNAFFECTED').map(row => row.path)).toEqual(['current.parts']);
  expect(result.awaits[0]).toBe('current.rig');
  const rig = result.moves.find(move => move.field === 'current.rig');
  expect(rig).toMatchObject({ role: 'producer', awaits: 'current.rig' });
  const command = rig?.command ?? '';
  const guard = command.indexOf(`${CONFIG} ${digest}`);
  const build = command.indexOf(`rig-parts rig --config ${CONFIG} --parts outputs/parts/rig --out outputs/rig.next`);
  const check = command.indexOf('rig-parts check --rig outputs/rig.next --out outputs/rig.next/check');
  const record = command.indexOf(`rig-create record rig ${shellWord(dir)} --from outputs/rig.next --config ${CONFIG}`);
  expect(guard).toBeGreaterThanOrEqual(0);
  expect(build).toBeGreaterThan(guard);
  expect(check).toBeGreaterThan(build);
  expect(record).toBeGreaterThan(check);
  expect(result.moves.some(move => move.field === 'stage' || move.field === 'current.parts')).toBe(false);
});

test('#1670 the latest applicable amended config reaches both rig commands and motion waits for that rig', () => {
  const { dir, file, read, write, project, current } = example();
  const rig = obj(current.rig);
  const revised = 'specs/rig/revised.json';
  const amendment = (path: string, time: number) => {
    const at = new Date(time).toISOString();
    return { target: { stage: 'rigging', kind: 'config-field', id: 'motion' },
      by: 'owner', at, verbatim: 'Revise the idle motion.', source: 'owner chat, relayed', said_at: at, relayed_by: 'operator',
      changes: [{ path, sha256: sha256(readFileSync(file(path))) }] };
  };
  project.amendments = [amendment(CONFIG, Date.parse(String(rig.at)) - 1)];
  expect(amendedRigConfig(dir, project, rig)).toBeUndefined();
  write(CONFIG, editRig(read(CONFIG), 1.2));
  write(revised, editRig(read(CONFIG), 1.4));
  arr(project.amendments).push(amendment(CONFIG, EXAMPLE_NOW), amendment(revised, EXAMPLE_NOW));
  expect(amendedRigConfig(dir, project, rig)).toBe(revised);
  const result = replay(dir, project, true);
  expect(stale(result)).toEqual(ALL.slice(1));
  expect(result.awaits).toEqual(['current.rig', 'current.direction']);
  expect(result.moves.map(move => move.field)).toEqual(result.awaits);
  expect(result.moves[0]?.command).toContain(`rig-parts rig --config ${revised} --parts outputs/parts/rig`);
  expect(result.moves[0]?.command).toContain(`rig-create record rig ${shellWord(dir)} --from outputs/rig.next --config ${revised}`);
  expect(result.moves[1]?.command).toBeNull();

  write(revised, editRig(read(revised), 1.6));
  const [blocked] = replay(dir, project, true).moves;
  expect(blocked).toMatchObject({ field: 'current.rig', command: null });
  expect(blocked?.runnable_command).toBeUndefined();
});

test('#1670 an unrecorded rig recipe requires operator input and an empty recorded recipe is malformed', () => {
  const { dir, read, write, project, current } = example();
  const rig = obj(current.rig);
  write(CONFIG, editRig(read(CONFIG), 1.2));
  expect(replay(dir, project).moves[0]?.command).toContain('rig-parts check --rig outputs/rig.next');
  rig.rebuild = { recorded: false, note: 'Original check arguments unavailable.' };
  const manual = replay(dir, project);
  expect(stale(manual)).toEqual(ALL.slice(1));
  expect(manual.warnings).toContainEqual(expect.objectContaining({
    code: 'REBUILD_ARGS_UNRECORDED', path: 'current.rig.rebuild',
  }));
  expect(manual.moves[0]).toMatchObject({ field: 'current.rig', role: 'agent', command: null });
  expect(manual.moves[0]?.runnable_command).toBeUndefined();
  expect(manual.moves[0]?.act).toContain('Original check arguments unavailable.');
  rig.rebuild = { recorded: true, runs: [] };
  expect(graph(dir, project).refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_MALFORMED', path: 'current.rig.rebuild',
  }));
});

test('#1670 an unchecked split build offers only its bound check and a truncated staged product loses that check', () => {
  const { dir, file, read, write, project } = example();
  // Change only the JSON spelling so the original products can stand in for an equivalent build.
  write(CONFIG, read(CONFIG));
  const stage = 'outputs/rig.next';
  cpSync(file('outputs/rig'), file(stage), { recursive: true });
  rmSync(file(`${stage}/check`), { recursive: true });
  const receipt = read(`${stage}/run.json`);
  obj(receipt.config).sha256 = sha256(readFileSync(file(CONFIG)));
  write(`${stage}/run.json`, receipt);
  const [check] = replay(dir, project).moves;
  expect(check).toMatchObject({ field: 'current.rig', role: 'producer' });
  expect(check?.command).toContain('rig-parts check --rig outputs/rig.next --out outputs/rig.next/check');
  expect(check?.command).not.toContain('rig-create record');
  expect(check?.command).not.toContain('rig-parts rig ');

  const broken = file(`${stage}/rig.json`);
  const partial = readFileSync(broken).subarray(0, 32);
  writeFileSync(broken, partial);
  const [blocked] = replay(dir, project).moves;
  expect(blocked).toMatchObject({ field: 'current.rig', command: null, role: 'agent' });
  expect(blocked?.act).toContain(`${stage}/run.json.outputs`);
  // The writer can still be invoked to validate staging. No producer may overwrite it.
  expect(blocked?.runnable_command).toBe(`rig-create record rig ${shellWord(dir)} --from ${stage} --config ${CONFIG}`);
  expect(readFileSync(broken)).toEqual(partial);
});

test('#1670 staged motion distinguishes a matching rig, changed role hashes, a redirected path and a partial stamp', () => {
  const { dir, file, read, write, project, current, next } = example();
  const status = () => stagedMotionRigStatus(dir, project);
  expect(status()).toBeUndefined();
  cpSync(file('outputs/motion'), file('outputs/motion.next'), { recursive: true });
  const original = readFileSync(file(STAMP));
  expect(status()).toBe('matches');
  // The recorded motion needs replacing. Only the staged receipt varies below.
  const atlas = arr(obj(current.motion).built_from).map(obj).find(row => row.path === ATLAS)!;
  atlas.sha256 = '0'.repeat(64);
  write('project.json', project);
  const ready = next();
  expect(stale(ready)).toEqual(ALL.slice(2));
  expect(ready.moves.find(move => move.field === 'current.motion')?.command)
    .toBe(`rig-create record motion ${shellWord(dir)} --from outputs/motion.next`);
  for (const role of ['skeleton', 'atlas', 'model']) {
    const stamp = read(STAMP);
    const input = arr(stamp.inputs).map(obj).find(row => row.role === role)!;
    input.sha256 = '0'.repeat(64);
    write(STAMP, stamp);
    expect(status()).toBe('stale');
    writeFileSync(file(STAMP), original);
  }
  const redirected = read(STAMP);
  obj(arr(redirected.inputs)[0]).path = '../rig/check/build/other.json';
  write(STAMP, redirected);
  expect(status()).toBe('stale');
  const mismatch = next();
  expect(stale(mismatch)).toEqual(ALL.slice(2));
  const render = mismatch.moves.find(move => move.field === 'current.motion');
  expect(render?.command).toContain('mkdir -- outputs/motion.next && rigc render --candidate outputs/rig/check/build');
  expect(render?.act).toContain('Preserve outputs/motion.next');
  expect(mismatch.moves.some(move => (move.runnable_command ?? move.command)?.includes('rig-create record motion'))).toBe(false);
  writeFileSync(file(STAMP), original.subarray(0, 32));
  expect(status()).toBeUndefined();
  const before = readFileSync(file('project.json'));
  const refused = recordCommand(['motion', dir, '--from', 'outputs/motion.next'], EXAMPLE_NOW);
  expect(refused.exit).not.toBe(0);
  expect(refused.stderr).toContain('RECORD_RUN_INVALID');
  expect(readFileSync(file('project.json'))).toEqual(before);
  expect(readFileSync(file(STAMP))).toEqual(original.subarray(0, 32));
  writeFileSync(file(STAMP), original);
  expect(status()).toBe('matches');
});

test('#1670 a missing dependency list and a direct self-edge are refused at distinct fields', () => {
  const { file, project, current, write, next } = example();
  const motion = obj(current.motion);
  const inputs = arr(motion.built_from);
  delete motion.built_from;
  write('project.json', project);
  const missing = next();
  expect(missing.accepted).toBe(false);
  expect(missing.refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_MALFORMED', field: 'current.motion.built_from',
  }));
  motion.built_from = [...inputs, { path: FRAMES, sha256: sha256(readFileSync(file(FRAMES))) }];
  write('project.json', project);
  const circular = next();
  expect(circular.accepted).toBe(false);
  expect(circular.refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_MALFORMED', field: `current.motion.built_from[${inputs.length}]`,
  }));
  motion.built_from = inputs;
  write('project.json', project);
  expect(next()).toMatchObject({ accepted: true, refusals: [], awaits: [] });
});

test('#1670 a missing atlas still invalidates motion and direction when the rig record is absent', () => {
  const { dir, file, current, project } = example();
  const atlas = readFileSync(file(ATLAS));
  expect(arr(obj(current.motion).built_from)).toContainEqual({ path: ATLAS, sha256: sha256(atlas) });
  delete current.rig;
  rmSync(file(ATLAS));
  const result = graph(dir, project);
  expect(stale(result)).toEqual(ALL.slice(2));
  expect(result.warnings).toContainEqual(expect.objectContaining({
    code: 'OUTPUT_STALE', path: 'current.motion', message: expect.stringContaining(`${ATLAS} is missing`),
  }));
  expect(result.warnings).toContainEqual(expect.objectContaining({
    code: 'OUTPUT_STALE', path: 'current.direction', message: expect.stringContaining('upstream motion is stale'),
  }));
});

test('#1670 a changed input in a rig-motion cycle reaches each consumer once in upstream order', () => {
  const { dir, file, project, current } = example();
  expect(replay(dir, project).awaits).toEqual(['project.stage']);
  // Only motion has a mismatched digest. The synthetic back edge is the sole route to rig.
  arr(obj(current.rig).built_from).push({ path: FRAMES, sha256: sha256(readFileSync(file(FRAMES))) });
  const atlas = arr(obj(current.motion).built_from).map(obj).find(row => row.path === ATLAS)!;
  atlas.sha256 = '0'.repeat(64);
  project.current = { direction: current.direction, rig: current.rig, motion: current.motion, parts: current.parts };
  const result = replay(dir, project);
  expect(stale(result)).toEqual(ALL.slice(1));
  expect(result.warnings).toContainEqual(expect.objectContaining({
    code: 'OUTPUT_STALE', path: 'current.rig', message: expect.stringContaining('upstream motion is stale'),
  }));
  expect(result.moves.map(move => move.field)).toEqual(ALL.slice(1));
  expect(result.awaits).toEqual(ALL.slice(1));
});

test('#1670 an interrupted project write fails before deriving moves and leaves the partial bytes intact', () => {
  const { file, next } = example();
  const path = file('project.json');
  const original = readFileSync(path);
  const partial = original.subarray(0, Math.floor(original.length / 2));
  writeFileSync(path, partial);
  expect(next).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID' }));
  expect(readFileSync(path)).toEqual(partial);
  writeFileSync(path, original);
  expect(next()).toMatchObject({ accepted: true, refusals: [], awaits: [] });
});

test('#1670 truncated and parseable but hash-mismatched rig receipts both block replay of a stale rig', () => {
  const { file, read, write, next } = example();
  write(CONFIG, editRig(read(CONFIG), 1.2));
  const receipt = 'outputs/rig/check/check-run.json';
  const original = readFileSync(file(receipt));
  const canRebuild = () => next().moves.some(move => move.command?.includes('rig-parts rig --config'));
  expect(canRebuild()).toBe(true);
  for (const damaged of [original.subarray(0, 32), Buffer.concat([original, Buffer.from('\n')])]) {
    writeFileSync(file(receipt), damaged);
    const result = next();
    expect(result.accepted).toBe(false);
    expect(result.refusals).toContainEqual(expect.objectContaining({
      code: 'CURRENT_RIG_FILES_CHANGED', field: 'current.rig.files', message: expect.stringContaining(receipt),
    }));
    expect(result.moves.some(move => /rig-parts (rig|check) |rig-create record rig /.test(move.runnable_command ?? move.command ?? ''))).toBe(false);
    expect(readFileSync(file(receipt))).toEqual(damaged);
  }
  writeFileSync(file(receipt), original);
  expect(canRebuild()).toBe(true);
});

test('#1670 an adopted rig must not offer record after readable amended bytes drift', () => {
  const dir = join(realpathSync(tempDir()), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain'), dir, { recursive: true });
  const now = testClock.now();
  expect(recordCommand(['rig', dir, '--adopt'], now).exit).toBe(0);
  const source = obj(JSON.parse(readFileSync(join(dir, 'evidence/v1/config.json'), 'utf8')));
  const config = join(dir, CONFIG);
  mkdirSync(join(dir, 'specs/rig'), { recursive: true });
  const amended = JSON.stringify(editRig(source, 1.2));
  writeFileSync(config, amended);
  cpSync(join(dir, 'evidence/v1/interview-requirements.json'), join(dir, 'specs/rig/interview-requirements.json'));
  const words = join(dir, 'evidence/amend-motion.txt');
  writeFileSync(words, 'Increase the idle sway.');
  expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'idle', '--change', CONFIG,
    '--by', 'owner', ...ownerChatArgs(words, new Date(now + 500).toISOString())], now + 1000).exit).toBe(0);
  const move = () => nextProject(dir, now + 1000).moves.find(row => row.field === 'current.rig');
  const record = `rig-create record rig ${shellWord(dir)} --from outputs/rig.next --config ${CONFIG}`;
  expect(move()?.command).toBe(record);
  writeFileSync(config, JSON.stringify(editRig(source, 1.6)));
  expect(move()).toMatchObject({ command: null, act: expect.stringContaining('RECORD_CONFIG_MISMATCH') });
  writeFileSync(config, amended);
  expect(move()?.command).toBe(record);
});
