import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { asArray as arr, checkProject, isObject } from '../src/check.ts';
import { isRunRecordFile, treeFiles } from '../src/current.ts';
import { shellWord } from '../src/job-acts.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { TEMPLATES_DIR, type Json, type JsonObject } from '../src/templates.ts';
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

function produce(dir: string, configPath: string, partsPath: string) {
  const producer = join(import.meta.dir, '../node_modules/.bin/rig-parts');
  execute(dir, [producer, 'rig', '--config', configPath, '--parts', partsPath, '--out', stage]);
  execute(dir, [producer, 'check', '--rig', stage, '--out', `${stage}/check`, '--parts', partsPath,
    '--source', 'inputs/painting.png', '--page-edges', 'free', '--pack-shape', 'polygon',
    '--requirements', requirements, '--no-extremes']);
}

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

test.each(['accepted', 'direction'] as const)('next repairs a bound canonical unstamped split rig at %s', stageName => {
  const dir = fixture(stageName);
  const original = next(dir);
  // Registry and source-linked Core can write different reports for the same rig.
  // Seed the baseline with the producer that will also run the printed repair.
  produce(dir, config, parts);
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

test('an external Parts path stays blocked even for a byte-identical tree', () => {
  const dir = fixture();
  const external = 'inputs/retained-parts';
  cpSync(join(dir, parts), join(dir, external), { recursive: true });
  expect(treeFiles(dir, external, parts)).toEqual(treeFiles(dir, parts));
  produce(dir, config, external);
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
  expectBlocked(next(dir), unstamped, 'no longer matches its recorded sha256');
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

test('re-recording the same tied producer inputs keeps the config ambiguity', () => {
  const dir = fixture();
  const working = 'specs/rig/working config.json';
  const alias = 'specs/rig/working-requirements.json';
  const value = json(dir, config);
  value.requirements = 'working-requirements.json';
  write(dir, working, value);
  cpSync(join(dir, working), join(dir, alias));
  produce(dir, working, parts);
  record(dir, working);
  const report = warnOnly(dir, ambiguous);
  const warning = expectBlocked(report, ambiguous, 'tied across');
  expect(warning?.message).toContain(working);
  expect(warning?.message).toContain(alias);
  produce(dir, working, parts);
  record(dir, working);
  expectBlocked(warnOnly(dir, ambiguous), ambiguous, 'tied across');
}, 60_000);

test('next clears an old repeated config row where the writer can deduplicate the same exact path', () => {
  const dir = fixture();
  produce(dir, config, parts);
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
