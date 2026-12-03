import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { JsonObject } from '../src/templates.ts';
import { runChildSyncBytes } from '../tests/child-deadline.ts';
import { arr, materializeFixture, obj, retainSignoffs, version, withdrawSignature } from '../tests/fixtures.ts';
import { generatorArgs } from './generator-args.ts';
import { generateHistoricalReviewActFixtures } from './historical-review-act-fixtures.ts';
import { generateHistoricalReviewBustFixtures } from './historical-review-bust-fixtures.ts';
import { generateHistoricalReviewPackageEvents } from './historical-review-package-events.ts';
import { generateHistoricalReviewStills } from './historical-review-still-fixtures.ts';

const repo = join(import.meta.dir, '..');
const frozen = join(repo, 'tests/fixtures/historical-review');
const release = '@rig-c/create@1.27.0';
const firstRelease = '@rig-c/create@1.0.0';
const verdictAt = '2026-11-28T12:00:00.000Z';
const bytes = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const project = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;

function inventory(root: string, dir = ''): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? inventory(root, path) : [path];
  }).sort();
}

function checkInventory(out: string, expected: string): number {
  const files = inventory(out);
  if (files.join('\n') !== inventory(expected).join('\n')) {
    throw Error(`historical Review fixture inventory differs: ${expected}`);
  }
  for (const file of files) {
    if (!readFileSync(join(out, file)).equals(readFileSync(join(expected, file)))) {
      throw Error(`historical Review fixture differs: ${join(expected, file)}`);
    }
  }
  return files.length;
}

async function generate(out: string, scratch: string, check: boolean): Promise<number> {
  const clock = join(scratch, 'clock.js');
  // The published bin takes its time from Date.now(). Inject just that clock in the child.
  writeFileSync(clock, 'Date.now = () => Date.parse(process.env.FIXTURE_NOW);\n');
  const env = { ...process.env, npm_config_cache: join(scratch, 'npm-cache'), npm_config_update_notifier: 'false' };
  function installRelease(writer: string, dir: string): string {
    const root = join(scratch, dir);
    mkdirSync(root);
    writeFileSync(join(root, 'package.json'), '{"private":true}\n');
    const install = runChildSyncBytes(['npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', writer],
      { cwd: root, env, timeoutMs: 90_000 });
    if (install.code !== 0) throw Error(`${writer} install exited ${install.code}\n${install.stderr}`);
    return root;
  }
  const firstInstall = installRelease(firstRelease, 'first-release');
  const lastInstall = installRelease(release, 'last-release');
  const firstModules = join(firstInstall, 'node_modules');
  function invoke(writer: string, root: string, cwd: string, at: string, args: string[]): Buffer {
    const cli = join(root, 'node_modules/@rig-c/create/src/cli.ts');
    const result = runChildSyncBytes([process.execPath, '--preload', clock, cli, ...args], {
      cwd, env: { ...env, FIXTURE_NOW: at }, timeoutMs: 25_000,
    });
    if (result.code !== 0) throw Error(`${writer} ${args.slice(0, 2).join(' ')} exited ${result.code}\n${result.stderr}`);
    return result.stdout;
  }
  const run = (at: string, ...args: string[]) => invoke(release, lastInstall, scratch, at, args);
  const runFirst = (at: string, ...args: string[]) => invoke(firstRelease, firstInstall, firstInstall, at, args);
  function signoff(dir: string, name: string, at: string, stage: string, n: string, by: string, flags: string[]): void {
    const output = run(at, 'signoff', stage, dir, '--version', n, '--by', by, ...flags, '--json');
    if (output.toString() !== bytes(arr(project(dir).signoffs).at(-1))) throw Error(`${name}: signoff output differs from stored row`);
    writeFileSync(join(out, name), output);
  }

  const chain = join(repo, 'templates/example-chain');
  const direction = join(scratch, 'direction');
  cpSync(chain, direction, { recursive: true });
  const before = project(direction);
  before.stage = 'direction-review';
  retainSignoffs(before, row => row.stage !== 'direction-review');
  before.advances = arr(before.advances).filter(row => obj(row).stage !== 'accepted');
  writeFileSync(join(direction, 'project.json'), bytes(before));
  const directionWords = join(direction, 'words.txt');
  writeFileSync(directionWords, '  Synthetic owner review words.\r\n');
  signoff(direction, 'direction-review-v2.json', '2026-11-06T01:01:27.000Z', 'direction-review', '2', 'user',
    ['--owner-chat', directionWords, '--said-at', '2026-11-06T01:01:26.000Z', '--relayed-by', 'synthetic-operator']);

  const rig = materializeFixture(join(scratch, 'rig'), undefined, 'legacy-example-project.json');
  const rigAt = withdrawSignature(rig, 'rig-review');
  const rigWords = join(rig, 'words.txt');
  writeFileSync(rigWords, '\uFEFF  Approve this output.\r\n\r\n');
  signoff(rig, 'rig-review-v2-raw-verbatim.json', rigAt, 'rig-review', '2', 'owner', ['--verbatim-file', rigWords]);

  const mesh = join(scratch, 'mesh');
  cpSync(join(chain, 'checkpoints/3-rig-review'), mesh, { recursive: true });
  run(verdictAt, 'review', '1', mesh, '--verdict', 'bounced', '--by', 'user', '--review', 'rig-review',
    '--verbatim', 'Adjust the synthetic mesh.\n', '--source', 'synthetic bounce', '--item', 'meshes:user');
  writeFileSync(join(out, 'chained-mesh-v1-bounce.json'), bytes(arr(version(project(mesh), 1).verdicts).at(-1)));

  const historical = JSON.parse(readFileSync(join(repo, 'tests/data/pre-interview.json'), 'utf8')) as {
    versions: JsonObject[];
    files: Record<string, string>;
  };
  const migrated = materializeFixture(join(scratch, 'migrated'), record => {
    record.versions = [...historical.versions, version(record, 3), version(record, 4)];
    version(record, 3).answers_feedback = [];
  }, 'legacy-example-project.json', historical.files);
  runFirst(verdictAt, 'review', '3', migrated, '--verdict', 'provisional', '--by', 'owner', '--review', 'direction-review',
    '--verbatim', 'Checking the carried timing item.', '--source', 'chat', '--answers-feedback', '1:0', '--answers-feedback', '2:0');
  const v3 = version(project(migrated), 3);
  writeFileSync(join(out, 'pre-interview-v3-provisional.json'), bytes({ verdict: arr(v3.verdicts).at(-1), answers_feedback: v3.answers_feedback }));

  const accepted = join(scratch, 'accepted');
  cpSync(join(chain, 'checkpoints/3-rig-review'), accepted, { recursive: true });
  // The 1.0.0 signoff resolves the project-local Parts config reader.
  symlinkSync(firstModules, join(accepted, 'node_modules'), 'dir');
  const rigApproval = join(accepted, 'evidence/approval.txt');
  runFirst(verdictAt, 'review', '1', accepted, '--verdict', 'accepted', '--by', 'user', '--review', 'rig-review',
    '--verbatim', readFileSync(rigApproval, 'utf8'), '--source', 'synthetic example');
  const signedRig = runFirst(verdictAt, 'signoff', 'rig-review', accepted, '--version', '1', '--by', 'user',
    '--verbatim-file', rigApproval, '--json');
  const acceptedProject = project(accepted);
  const rigSignoff = arr(acceptedProject.signoffs).at(-1);
  if (signedRig.toString() !== bytes(rigSignoff)) throw Error('rig v1 signoff output differs from stored row');
  writeFileSync(join(out, 'rig-review-v1-accepted-signed.json'), bytes({
    verdict: arr(version(acceptedProject, 1).verdicts).at(-1),
    signoff: rigSignoff,
  }));

  const parts = materializeFixture(join(scratch, 'parts'), undefined, 'example-numbered/example-project.json');
  const partsAt = withdrawSignature(parts, 'parts-review');
  const partsWords = join(parts, 'words.txt');
  writeFileSync(partsWords, '  좋아\r\n초안대로\n\n');
  const signedParts = runFirst(partsAt, 'signoff', 'parts-review', parts, '--draft', 'example', '--by', 'user',
    '--structure-file', 'evidence/structure-example.json', '--verbatim-file', partsWords, '--json');
  if (signedParts.toString() !== bytes(arr(project(parts).signoffs).at(-1))) {
    throw Error('draft parts-review signoff output differs from stored row');
  }
  writeFileSync(join(out, 'parts-review-example-signoff.json'), signedParts);

  const mainCount = check ? checkInventory(out, join(frozen, 'main')) : readdirSync(out).length;
  const stills = join(out, 'stills');
  await generateHistoricalReviewStills(stills, scratch, firstInstall);
  const stillCount = check ? checkInventory(stills, join(frozen, 'stills', 'snapshots')) : readdirSync(stills).length;
  const acts = join(out, 'acts');
  mkdirSync(acts);
  await generateHistoricalReviewActFixtures(acts, scratch, firstInstall);
  const actCount = check ? checkInventory(acts, join(frozen, 'acts', 'fold-signoff-actor', 'snapshots')) : readdirSync(acts).length;
  const packages = join(out, 'package-events');
  await generateHistoricalReviewPackageEvents(packages, scratch, firstInstall);
  const packageCount = check ? checkInventory(packages, join(frozen, 'package-events', 'snapshots')) : readdirSync(packages).length;
  const bust = join(out, 'bust');
  await generateHistoricalReviewBustFixtures(bust, scratch);
  const bustCount = check ? checkInventory(bust, join(frozen, 'bust', 'snapshots')) : inventory(bust).length;
  return mainCount + stillCount + actCount + packageCount + bustCount;
}

const { destination, check } = generatorArgs(
  import.meta.file, 'usage: bun scripts/generate-historical-review-fixture.ts <fresh dir> [--check]',
);
const out = resolve(destination);
mkdirSync(out);
const scratch = mkdtempSync(join(tmpdir(), 'rig-create-historical-review-'));
try {
  const count = await generate(out, scratch, check);
  console.log(`${check ? 'Verified' : 'Generated'} ${count} historical Review fixtures using Create 1.0.0, 1.8.0, 1.19.0 and 1.27.0`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
