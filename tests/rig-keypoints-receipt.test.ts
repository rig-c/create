import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import type { CheckReport } from '../src/check.ts';
import { interviewCommand } from '../src/interview.ts';
import { nextCommand } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { Refusal } from '../src/refusal.ts';
import { handoffCommand } from '../src/review-handoff.ts';
import { TEMPLATES_DIR } from '../src/templates.ts';
import { cli, gitEnv, run, tempDir, treeDigest } from './helpers.ts';

const PROJECT = 'project.json';
const RIG = 'outputs/rig';
const STAGED = `${RIG}.next`;
const CONFIG = 'specs/rig/config.json';
const KEYPOINTS = 'specs/rig/keypoints.json';
const RECEIPT = 'specs/rig/propose-write-config.json';
const RECEIPT_SPEC = 'rig-parts-propose-write-config/1';
const FIXTURE = join(import.meta.dir, 'fixtures/rig-keypoints-receipt');

const bytes = (dir: string, path: string) => readFileSync(join(dir, path));
const digest = (dir: string, path: string) => createHash('sha256').update(bytes(dir, path)).digest('hex');
const binding = (dir: string, path: string) => ({ path, sha256: digest(dir, path) });
const receiptFile = (dir: string, path: string) => ({ file: basename(path), sha256: digest(dir, path) });
const recordArgs = (dir: string, keypoints = KEYPOINTS) => ['rig', dir, '--from', STAGED, '--config', CONFIG,
  '--keypoints-receipt', RECEIPT, '--keypoints', keypoints];

interface RigReceiptRecord {
  current: { rig: { keypoints_receipt_required?: boolean; keypoints_receipt?: unknown } };
}

function readProject(dir: string): RigReceiptRecord {
  return JSON.parse(bytes(dir, PROJECT).toString('utf8')) as RigReceiptRecord;
}

function copyProject(): string {
  const dir = join(realpathSync(tempDir()), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  return dir;
}

function stageRig(dir: string): void {
  // Both output folders have the same relative paths to the checked inputs.
  cpSync(join(dir, RIG), join(dir, STAGED), { recursive: true });
}

function retainEvidence(dir: string, spec = RECEIPT_SPEC, config = receiptFile(dir, CONFIG)): void {
  cpSync(join(FIXTURE, basename(KEYPOINTS)), join(dir, KEYPOINTS));
  const fixtureBytes = readFileSync(join(FIXTURE, basename(RECEIPT)));
  const fixture = JSON.parse(fixtureBytes.toString('utf8')) as { spec: string; config: typeof config };
  const receipt = { ...fixture, spec, config };
  const unchanged = spec === fixture.spec && config.file === fixture.config.file && config.sha256 === fixture.config.sha256;
  writeFileSync(join(dir, RECEIPT), unchanged ? fixtureBytes : `${JSON.stringify(receipt, null, 2)}\n`);
}

function recordRig(dir: string): void {
  const result = recordCommand(recordArgs(dir), EXAMPLE_NOW);
  expect(result.exit, result.stderr || result.stdout).toBe(0);
}

function stagedProject(spec = RECEIPT_SPEC): string {
  const dir = copyProject();
  stageRig(dir);
  retainEvidence(dir, spec);
  return dir;
}

const check = (dir: string) => interviewCommand(['--check', dir, '--json'], EXAMPLE_NOW);
const handoff = (dir: string) => handoffCommand([dir, '--json'], EXAMPLE_NOW);

function expectHandoffRefusal(dir: string, code: string, path: string): void {
  const checked = check(dir);
  expect(checked.exit, checked.stdout).toBe(1);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.refusals).toContainEqual(expect.objectContaining({ code, path }));

  const handedOff = handoff(dir);
  expect(handedOff.exit, handedOff.stdout || handedOff.stderr).toBe(1);
  const handoffReport = JSON.parse(handedOff.stdout) as Pick<CheckReport, 'ok' | 'refusals'>;
  expect(handoffReport.ok).toBe(false);
  expect(handoffReport.refusals).toEqual(report.refusals);
}

function expectWriterRefusal(dir: string, code: string, keypoints = KEYPOINTS): void {
  const projectBefore = bytes(dir, PROJECT);
  const outputsBefore = treeDigest(join(dir, 'outputs'));
  let refused: unknown;
  try { recordCommand(recordArgs(dir, keypoints), EXAMPLE_NOW); }
  catch (error) { refused = error; }
  expect(refused).toBeInstanceOf(Refusal);
  expect(refused).toMatchObject({ code });
  expect(bytes(dir, PROJECT)).toEqual(projectBefore);
  expect(treeDigest(join(dir, 'outputs'))).toEqual(outputsBefore);
}

test('#1453 record rig seals the selected Parts receipt and raw keypoints for check and handoff', () => {
  const dir = stagedProject();
  const expected = { receipt: binding(dir, RECEIPT), keypoints: binding(dir, KEYPOINTS) };

  const recorded = recordCommand([...recordArgs(dir), '--json'], EXAMPLE_NOW);
  expect(recorded.exit, recorded.stderr || recorded.stdout).toBe(0);
  expect(JSON.parse(recorded.stdout)).toMatchObject({ keypoints_receipt_required: true, keypoints_receipt: expected });

  const rig = readProject(dir).current.rig;
  expect(rig.keypoints_receipt_required).toBe(true);
  expect(rig.keypoints_receipt).toEqual(expected);
  expect(binding(dir, RECEIPT)).toEqual(expected.receipt);
  expect(binding(dir, KEYPOINTS)).toEqual(expected.keypoints);
  expect(existsSync(join(dir, STAGED))).toBe(false);
  const checked = check(dir);
  expect(checked.exit, checked.stdout).toBe(0);
  expect(JSON.parse(checked.stdout)).toMatchObject({ ok: true, refusals: [] });
  const handedOff = handoff(dir);
  expect(handedOff.exit, handedOff.stdout || handedOff.stderr).toBe(0);
  expect(JSON.parse(handedOff.stdout)).toMatchObject({ ok: true, record: 'current.rig' });
});

test.each([[KEYPOINTS, 'keypoints'], [CONFIG, 'config'], [RECEIPT, 'receipt']] as const)(
  '#1453 check and handoff refuse changed bytes in %s', (path, role) => {
    const dir = stagedProject();
    recordRig(dir);
    appendFileSync(join(dir, path), '\n');

    expectHandoffRefusal(dir, 'RIG_KEYPOINTS_RECEIPT_DIGEST_MISMATCH', `current.rig.keypoints_receipt.${role}`);
  },
);

test('#1453 check and handoff refuse missing bound keypoints', () => {
  const dir = stagedProject();
  recordRig(dir);
  rmSync(join(dir, KEYPOINTS));

  expectHandoffRefusal(dir, 'RIG_KEYPOINTS_RECEIPT_DIGEST_MISMATCH', 'current.rig.keypoints_receipt.keypoints');
});

test('#1453 check and handoff refuse a missing binding while the required stamp remains', () => {
  const dir = stagedProject();
  recordRig(dir);
  const project = readProject(dir);
  expect(project.current.rig.keypoints_receipt_required).toBe(true);
  expect(project.current.rig.keypoints_receipt).toBeDefined();
  delete project.current.rig.keypoints_receipt;
  writeFileSync(join(dir, PROJECT), `${JSON.stringify(project, null, 2)}\n`);

  expectHandoffRefusal(dir, 'RIG_KEYPOINTS_RECEIPT_REQUIRED', 'current.rig.keypoints_receipt');
  const next = nextCommand([dir, '--json'], EXAMPLE_NOW);
  expect(JSON.parse(next.stdout)).toMatchObject({ accepted: false, refusals: expect.arrayContaining([
    expect.objectContaining({ code: 'RIG_KEYPOINTS_RECEIPT_REQUIRED', field: 'current.rig.keypoints_receipt' }),
  ]) });
});

test('#1453 record rig refuses an unsupported receipt spec before writing', () => {
  const dir = stagedProject('rig-parts-propose-write-config/999');
  expectWriterRefusal(dir, 'RIG_KEYPOINTS_RECEIPT_SPEC_UNKNOWN');
});

test('#1453 record rig refuses keypoints that differ from the selected receipt before writing', () => {
  const dir = stagedProject();
  appendFileSync(join(dir, KEYPOINTS), '\n');
  expectWriterRefusal(dir, 'RIG_KEYPOINTS_RECEIPT_DIGEST_MISMATCH');
});

test('#1453 record rig refuses an identically hashed keypoints file with a different basename', () => {
  const dir = stagedProject();
  const alias = 'specs/rig/keypoints-copy.json';
  cpSync(join(dir, KEYPOINTS), join(dir, alias));

  expectWriterRefusal(dir, 'RIG_KEYPOINTS_RECEIPT_INVALID', alias);
});

test('#1453 record rig refuses a receipt for different config bytes even when the staged rig matches --config', () => {
  const dir = copyProject();
  stageRig(dir);
  const stagedConfig = bytes(dir, CONFIG);
  appendFileSync(join(dir, CONFIG), '\n');
  retainEvidence(dir);
  writeFileSync(join(dir, CONFIG), stagedConfig);

  expectWriterRefusal(dir, 'RIG_KEYPOINTS_RECEIPT_DIGEST_MISMATCH');
});

test('#1453 historical rig check and next ignore unbound keypoints and receipt files', () => {
  const dir = copyProject();
  const rig = readProject(dir).current.rig;
  expect(rig.keypoints_receipt_required).toBeUndefined();
  expect(rig.keypoints_receipt).toBeUndefined();
  expect(existsSync(join(dir, KEYPOINTS))).toBe(false);
  expect(existsSync(join(dir, RECEIPT))).toBe(false);
  const reports = () => ({
    checkText: interviewCommand(['--check', dir], EXAMPLE_NOW),
    checkJson: check(dir),
    nextText: nextCommand([dir], EXAMPLE_NOW),
    nextJson: nextCommand([dir, '--json'], EXAMPLE_NOW),
  });
  const before = reports();
  for (const report of Object.values(before)) expect(report.exit, report.stdout).toBe(0);
  expect(JSON.parse(before.checkJson.stdout)).toMatchObject({ ok: true, warnings: [], refusals: [] });

  retainEvidence(dir);
  expect(reports()).toEqual(before);

  appendFileSync(join(dir, KEYPOINTS), '\n');
  writeFileSync(join(dir, RECEIPT), 'Changed unbound receipt bytes\n');
  expect(reports()).toEqual(before);

  rmSync(join(dir, KEYPOINTS));
  rmSync(join(dir, RECEIPT));
  expect(reports()).toEqual(before);
}, 15_000);

test('#1453 record rig commits both selected source files and preserves an unrelated staged file', () => {
  const dir = copyProject();
  const env = gitEnv({ name: 'Synthetic Test', email: 'synthetic@example.test' });
  const git = (...args: string[]) => {
    const result = run(['git', ...args], dir, env);
    expect(result.code, result.stderr).toBe(0);
    return result.stdout;
  };
  git('init', '-q');
  git('add', '--', '.gitignore', PROJECT, 'specs');
  git('commit', '-qm', 'Seed synthetic project');
  const unrelated = 'specs/rig/unrelated.json';
  writeFileSync(join(dir, unrelated), '{}\n');
  git('add', '--', unrelated);
  stageRig(dir);
  retainEvidence(dir);

  const result = cli(['record', ...recordArgs(dir)], dir, env);
  expect(result.code, result.stderr || result.stdout).toBe(0);
  const committed = git('show', '--format=', '--name-only', '--no-renames', '-z', 'HEAD');
  expect(committed.split('\0').filter(Boolean).sort()).toEqual([PROJECT, KEYPOINTS, RECEIPT].sort());
  expect(git('show', `HEAD:${KEYPOINTS}`)).toBe(bytes(dir, KEYPOINTS).toString('utf8'));
  expect(git('show', `HEAD:${RECEIPT}`)).toBe(bytes(dir, RECEIPT).toString('utf8'));
  expect(git('diff', '--cached', '--name-only')).toBe(`${unrelated}\n`);
}, 15_000);
