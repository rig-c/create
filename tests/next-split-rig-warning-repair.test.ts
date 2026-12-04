import { afterAll, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { asArray as arr, checkProject, isObject } from '../src/check.ts';
import { isRunRecordFile, sha256, treeFiles } from '../src/current.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { TEMPLATES_DIR, type Json, type JsonObject } from '../src/templates.ts';
import { createFixtureStore } from './fixture-cache.ts';
import { tempDir, unstampPartsInput } from './helpers.ts';

function obj(value: Json | undefined): JsonObject {
  if (!isObject(value)) throw new Error('expected a fixture object');
  return value;
}

const config = 'specs/rig/config.json';
const requirements = 'specs/rig/interview-requirements.json';
const parts = 'outputs/parts/rig';
const stage = 'outputs/rig.next';
const rig = 'outputs/rig';
const checkRun = 'check/check-run.json';
const unstamped = { code: 'RIG_PARTS_INPUT_UNSTAMPED', path: 'current.rig.run' };
const ambiguous = { code: 'CURRENT_RIG_CONFIG_AMBIGUOUS', path: 'current.rig.built_from' };
const splitFixtures = createFixtureStore();
afterAll(() => splitFixtures.cleanup());
const fixturePins = ['bun.lock', 'scripts/source-ci-pins.json']
  .map(path => sha256(readFileSync(join(import.meta.dir, '..', path))));

const json = (dir: string, path = 'project.json') => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
const write = (dir: string, path: string, value: JsonObject) =>
  writeFileSync(join(dir, path), `${JSON.stringify(value, null, 1)}\n`);
const currentRig = (dir: string) => obj(obj(json(dir).current).rig);

function fixture(stageName: 'accepted' | 'direction' = 'accepted') {
  const dir = join(realpathSync(tempDir()), "synthetic rig's $(printf BAD) project");
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  if (stageName === 'direction') {
    const project = json(dir);
    project.stage = 'direction';
    project.advances = arr(project.advances).slice(0, -1);
    write(dir, 'project.json', project);
  }
  return dir;
}

function next(dir: string): NextReport {
  const result = nextCommand([dir, '--json'], EXAMPLE_NOW);
  expect(result.exit, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as NextReport;
}

function record(dir: string, path = config) {
  const result = recordCommand(['rig', dir, '--from', stage, '--config', path], EXAMPLE_NOW);
  expect(result.exit, result.stderr).toBe(0);
}

function recordUnstampedRig(dir: string, retainCheckStamp = true) {
  const staged = join(dir, stage);
  const exactCheck = readFileSync(join(staged, checkRun));
  unstampPartsInput(staged);
  if (retainCheckStamp) writeFileSync(join(staged, checkRun), exactCheck);
  record(dir);
  return exactCheck;
}

function legacyRig(dir: string, retainCheckStamp = true) {
  cpSync(join(dir, rig), join(dir, stage), { recursive: true });
  recordUnstampedRig(dir, retainCheckStamp);
}

function execute(dir: string, args: string[]) {
  const bin = tempDir('next-split-rig-bin-');
  const cli = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(EXAMPLE_NOW).toISOString()];
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  const node = Bun.which('node');
  const result = Bun.spawnSync(args, { cwd: dir, stdout: 'pipe', stderr: 'pipe', timeout: 45_000, env: {
    ...process.env,
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    PATH: [bin, join(import.meta.dir, '../node_modules/.bin'), dirname(process.execPath),
      ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(delimiter),
  } });
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
}

async function produce(dir: string, configPath: string, partsPath: string) {
  const producer = join(import.meta.dir, '../node_modules/.bin/rig-parts');
  const source = 'inputs/painting.png';
  const commands = [
    [producer, 'rig', '--config', configPath, '--parts', partsPath, '--out', stage],
    [producer, 'check', '--rig', stage, '--out', `${stage}/check`, '--parts', partsPath,
      '--source', source, '--page-edges', 'free', '--pack-shape', 'polygon',
      '--requirements', requirements, '--no-extremes'],
  ];
  const digest = sha256(JSON.stringify({ commands, fixturePins, bun: Bun.version, epoch: EXAMPLE_SOURCE_DATE_EPOCH,
    configs: treeFiles(dir, dirname(configPath)), parts: treeFiles(dir, partsPath),
    painting: sha256(readFileSync(join(dir, source))) }));
  let built = false;
  await splitFixtures.withFixture(digest, dir, stageOutput => stageOutput([stage], () => {
    built = true;
    for (const command of commands) execute(dir, command);
  }));
  if (!built) {
    // Cache entries are published after both green exits. Verify the copied receipts before recording.
    expect(json(join(dir, stage), 'run.json').command).toBe('rig');
    expect(json(join(dir, stage), checkRun).command).toBe('check');
  }
}

function editMotion(dir: string, amp: number) {
  const value = json(dir, config);
  obj(arr(obj(value.motion).tracks)[0]).amp = amp;
  write(dir, config, value);
}

test('next rebuilds a recorded split rig after a direct edit to its config', () => {
  const dir = fixture();
  const before = readFileSync(join(dir, 'project.json'));
  const motionBefore = readFileSync(join(dir, rig, 'motion.json'));
  editMotion(dir, 1);

  const report = next(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toContainEqual(expect.objectContaining({
    code: 'OUTPUT_STALE', path: 'current.rig', message: expect.stringContaining(config),
  }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  const move = report.moves.find(entry => entry.field === 'current.rig');
  const command = move?.runnable_command ?? move?.command;
  if (!command) throw new Error(`Expected a rig rebuild command, got ${JSON.stringify(move)}`);
  expect(command).toContain(`rig-parts rig --config ${config} --parts ${parts} --out ${stage}`);
  expect(command).toContain(`rig-parts check --rig ${stage} --out ${stage}/check --parts ${parts} --source inputs/painting.png --page-edges free --pack-shape polygon --requirements ${requirements} --no-extremes`);
  expect(command).toContain(`rig-create record rig ${shellWord(dir)} --from ${stage} --config ${config}`);
  expect(nextCommand([dir], EXAMPLE_NOW).stdout).toContain(command);

  execute(dir, ['/bin/sh', '-c', command]);
  expect(existsSync(join(dir, stage))).toBe(false);
  expect(readFileSync(join(dir, rig, 'motion.json'))).not.toEqual(motionBefore);
  expect(arr(currentRig(dir).built_from)).toContainEqual({
    path: config, sha256: sha256(readFileSync(join(dir, config))),
  });
  const repaired = next(dir);
  expect(repaired.stage).toBe('accepted');
  expect(repaired.refusals).toEqual([]);
  expect(repaired.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
}, 60_000);

test.each(['missing check receipt', 'changed check receipt', 'changed assembly settings'] as const)(
  'next withholds split rig replay after a config edit with %s', mode => {
    const dir = fixture();
    editMotion(dir, 1);
    const receipt = join(dir, rig, checkRun);
    if (mode === 'missing check receipt') renameSync(receipt, `${receipt}.retained`);
    else if (mode === 'changed check receipt') writeFileSync(receipt, readFileSync(receipt, 'utf8') + '\n');
    else {
      const value = json(dir, config);
      obj(value.assemble).rig_scale = 2;
      write(dir, config, value);
    }
    const report = next(dir);
    expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
    const moves = report.moves.filter(entry => entry.field === 'current.rig');
    expect(moves.every(move => move.command === null && move.runnable_command === undefined)).toBe(true);
    expect(existsSync(join(dir, stage))).toBe(false);
  },
);

test('a further config edit invalidates the printed split replay before staging', () => {
  const dir = fixture();
  editMotion(dir, 1);
  const move = next(dir).moves.find(entry => entry.field === 'current.rig');
  const command = move?.runnable_command ?? move?.command;
  if (!command) throw new Error(`Expected a rig rebuild command, got ${JSON.stringify(move)}`);
  editMotion(dir, 1.1);

  const result = Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, PATH: [dirname(process.execPath), process.env.PATH].join(delimiter) } });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(`${config} changed since next`);
  expect(existsSync(join(dir, stage))).toBe(false);
  expect(next(dir).moves.find(entry => entry.field === 'current.rig')?.command).toContain(`rig-parts rig --config ${config}`);
});

function warnOnly(dir: string, finding: typeof unstamped) {
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings).toContainEqual(expect.objectContaining(finding));
  expect(checked.warnings.map(warning => warning.code)).not.toContain('OUTPUT_STALE');
  const report = next(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining(finding));
  return report;
}

function follow(dir: string, report: NextReport, finding: typeof unstamped) {
  const original = json(dir);
  const payload = () => treeFiles(dir, rig).filter(file => !isRunRecordFile(file.path));
  const before = payload();
  const move = report.moves.find(entry => entry.field === finding.path);
  const command = move?.runnable_command ?? move?.command;
  if (!command) throw new Error(`Expected the repair command for ${finding.code}, got ${JSON.stringify(move)}`);
  expect(command).toContain('rig-parts rig');
  expect(command).toContain('rig-parts check');
  expect(command).toContain(`rig-create record rig ${shellWord(dir)} --from ${stage}`);
  expect(nextCommand([dir], EXAMPLE_NOW).stdout).toContain(command);
  execute(dir, ['/bin/sh', '-c', command]);
  expect(existsSync(join(dir, stage))).toBe(false);

  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(warning => warning.code)).not.toContain(finding.code);
  const repaired = next(dir);
  expect(repaired.warnings?.map(warning => warning.code) ?? []).not.toContain(finding.code);
  expect(json(dir)).toMatchObject({ stage: original.stage, advances: original.advances });
  expect(payload()).toEqual(before);
  expect(arr(currentRig(dir).built_from)).toContainEqual({
    path: 'outputs/parts', sha256: obj(obj(original.current).parts).files_sha256,
  });
  return repaired;
}

test.each(['accepted', 'direction'] as const)('next repairs a bound canonical unstamped split rig at %s', async stageName => {
  const dir = fixture(stageName);
  const original = next(dir);
  // Registry and source-linked Core can write different reports for the same rig.
  // Seed the baseline with the producer that will also run the printed repair.
  await produce(dir, config, parts);
  const exactCheck = recordUnstampedRig(dir);
  expect(readFileSync(join(dir, rig, checkRun))).toEqual(exactCheck);
  expect(json(dir, `${rig}/run.json`).parts_input).toBeUndefined();
  const report = warnOnly(dir, unstamped);
  expect(report.stage).toBe(original.stage);
  expect(report.effective_stage).toBe(original.effective_stage);
  const repaired = follow(dir, report, unstamped);
  // The older motion must be rendered and recorded against the re-recorded rig before compose.
  for (const { moves } of [report, repaired]) {
    const motion = moves.find(move => move.field === 'current.motion');
    const command = motion?.runnable_command ?? motion?.command;
    expect(command).toContain('rigc render --candidate ../rig/check/build --out .');
    expect(command).toContain(`rig-create record motion ${shellWord(dir)} --from outputs/motion.next`);
    expect(moves.some(move => (move.runnable_command ?? move.command)?.includes('rig-parts compose '))).toBe(false);
  }
  expect(readFileSync(join(dir, rig, checkRun))).toEqual(exactCheck);
  expect(json(dir, `${rig}/run.json`).parts_input).toMatchObject({ path: '../parts/rig' });
}, 60_000);

function expectBlocked(report: NextReport, finding: typeof unstamped, reason: string) {
  const warning = report.warnings?.find(row => row.code === finding.code && row.path === finding.path);
  expect(warning?.message).toContain(reason);
  expect(report.moves.some(entry => entry.field === finding.path)).toBe(false);
  expect(report.moves.some(entry => entry.command?.includes('rig-create record rig '))).toBe(false);
  return warning;
}

test('canonical check argv alone cannot identify the unstamped Parts bytes', () => {
  const dir = fixture();
  legacyRig(dir, false);
  expectBlocked(warnOnly(dir, unstamped), unstamped, 'has no Parts digest');
});

test('an external Parts path stays blocked even for a byte-identical tree', async () => {
  const dir = fixture();
  const external = 'inputs/retained-parts';
  cpSync(join(dir, parts), join(dir, external), { recursive: true });
  expect(treeFiles(dir, external, parts)).toEqual(treeFiles(dir, parts));
  await produce(dir, config, external);
  unstampPartsInput(join(dir, stage));
  record(dir);
  expectBlocked(warnOnly(dir, unstamped), unstamped, '--parts must name outputs/parts/rig');
}, 60_000);

test('an inventory-bound check receipt may not be replaced by equivalent JSON bytes', () => {
  const dir = fixture();
  legacyRig(dir);
  const path = join(dir, rig, checkRun);
  const receipt = readFileSync(path, 'utf8');
  writeFileSync(path, receipt + '\n');
  // The changed receipt is a recorded rig file, so check refuses it before any split repair (#1489).
  const report = next(dir);
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'CURRENT_RIG_FILES_CHANGED', field: 'current.rig.files', message: expect.stringContaining(`${rig}/${checkRun} is missing or differs`),
  }));
  expect(report.warnings?.some(row => row.code === unstamped.code && row.path === unstamped.path)).toBe(true);
  expect(report.moves.some(entry => entry.field === unstamped.path)).toBe(false);
  expect(report.moves.some(entry => entry.command?.includes('rig-create record rig '))).toBe(false);
});

test('a changed split receipt stops the printed move before staging', () => {
  const dir = fixture();
  legacyRig(dir);
  const move = warnOnly(dir, unstamped).moves.find(entry => entry.field === unstamped.path);
  const command = move?.runnable_command ?? move?.command;
  if (!command) throw new Error(`Expected the verified split repair, got ${JSON.stringify(move)}`);
  const receipt = join(dir, rig, checkRun);
  writeFileSync(receipt, readFileSync(receipt, 'utf8') + '\n');
  const result = Bun.spawnSync(['/bin/sh', '-c', command], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain(`${rig}/${checkRun} changed since next`);
  expect(existsSync(join(dir, stage))).toBe(false);
});

test('next refuses duplicate check flags even if the receipt bytes are bound', () => {
  const dir = fixture();
  const staged = join(dir, stage);
  cpSync(join(dir, rig), staged, { recursive: true });
  const receipt = json(staged, checkRun);
  receipt.argv = [...arr(receipt.argv), '--no-extremes'];
  unstampPartsInput(staged);
  write(staged, checkRun, receipt);
  record(dir);
  expectBlocked(warnOnly(dir, unstamped), unstamped, 'duplicate check flag --no-extremes');
});

test('re-recording the same tied producer inputs keeps the config ambiguity', async () => {
  const dir = fixture();
  const working = 'specs/rig/working config.json';
  const alias = 'specs/rig/working-requirements.json';
  const value = json(dir, config);
  value.requirements = 'working-requirements.json';
  write(dir, working, value);
  cpSync(join(dir, working), join(dir, alias));
  await produce(dir, working, parts);
  record(dir, working);
  const report = warnOnly(dir, ambiguous);
  const warning = expectBlocked(report, ambiguous, 'tied across');
  expect(warning?.message).toContain(working);
  expect(warning?.message).toContain(alias);
  await produce(dir, working, parts);
  record(dir, working);
  expectBlocked(warnOnly(dir, ambiguous), ambiguous, 'tied across');
}, 60_000);

test('next clears an old repeated config row where the writer can deduplicate the same exact path', async () => {
  const dir = fixture();
  await produce(dir, config, parts);
  record(dir);
  const project = json(dir);
  const node = obj(obj(project.current).rig);
  const binding = arr(node.built_from).map(obj).find(row => row.path === config);
  if (!binding) throw new Error('expected the example rig config binding');
  node.built_from = [...arr(node.built_from), binding];
  write(dir, 'project.json', project);
  follow(dir, warnOnly(dir, ambiguous), ambiguous);
  expect(arr(currentRig(dir).built_from).map(obj).filter(row => row.path === config)).toEqual([binding]);
}, 60_000);
