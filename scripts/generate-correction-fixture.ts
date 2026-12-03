import { syntheticReviewRunner } from '../tests/review-read-fixture.ts';
import { generatorArgs } from './generator-args.ts';
/** Consumer writer fixtures. Applied-and-checked is synthetic shape-only, never producer-gate proof. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { HISTORICAL_STAGE_VALUES } from '../src/stages.ts';
import { correctionFixture } from '../tests/correction-fixture.ts';
import { testClock } from '../tests/clock.ts';

const version = '2.8.0';
const release = `@rig-c/create@${version}`;
const releasedDriver = `
  const { correctionCommand } = await import(Bun.argv[1]);
  for (const { kind, capture, close, response } of await Bun.stdin.json()) {
    const runner = response && (() => ({ ...response, stdout: Buffer.from(response.stdout, 'base64') }));
    try {
      correctionCommand(capture, Date.parse('2026-11-04T09:10:00Z'), runner);
      correctionCommand(close, Date.parse('2026-11-04T10:00:00Z'));
    } catch (error) {
      throw new Error(kind + ' correction fixture failed', { cause: error });
    }
  }
`;

function filesOf(root: string, directory = ''): Record<string, Buffer> {
  return Object.fromEntries(readdirSync(join(root, directory), { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? Object.entries(filesOf(root, path)) : [[path, readFileSync(join(root, path))]];
  }));
}

export function generateCorrectionFixture(dir: string): Record<string, Buffer> {
  const destination = resolve(dir);
  if (existsSync(destination)) throw Error('generation requires a fresh directory');
  const install = mkdtempSync(join(tmpdir(), 'create-correction-release-'));
  const callerClock = testClock.now();
  try {
    writeFileSync(join(install, 'package.json'), JSON.stringify({ private: true, dependencies: { '@rig-c/create': version } }));
    const installed = Bun.spawnSync([process.execPath, 'install', '--ignore-scripts', '--no-progress'],
      { cwd: install, timeout: 45_000, stderr: 'pipe', stdout: 'pipe' });
    if (installed.exitCode !== 0) throw Error(`${release} install failed (${installed.signalCode ?? installed.exitCode}): ${installed.stderr}`);
    const writer = join(install, 'node_modules/@rig-c/create/src/correction-writers.ts');
    const invocations = (['post', 'rig', 'parts'] as const).map(kind => {
      const root = join(destination, kind);
      const fixture = correctionFixture(root, kind);
      fixture.project.stage_values = [...HISTORICAL_STAGE_VALUES];
      writeFileSync(join(root, 'project.json'), `${JSON.stringify(fixture.project, null, 2)}\n`);
      const stage = kind === 'post' ? 'direction-review' : kind === 'rig' ? 'rig-review' : 'parts-review';
      const capture = ['record', root, '--id', 'response', '--path', kind === 'rig' ? 'made' : 'described', '--stage', stage,
        '--by', kind === 'rig' ? 'user' : 'reviewer', ...fixture.args,
        ...(kind === 'rig' ? ['--feedback-file', 'evidence/feedback.json', '--item', 'synthetic-apply'] : ['--verbatim-file', join(root, 'words.txt')])];
      const close = ['resolve', 'response', root, ...fixture.outcome, '--by', 'agent', '--reasoning-file', join(root, 'reasoning.txt')];
      // Inject the captured synthetic CLI response into the released capture writer.
      const read = kind === 'rig' ? syntheticReviewRunner(root, []) : undefined;
      const response = read && { ...read, stdout: Buffer.from(read.stdout).toString('base64') };
      return { kind, capture, close, response };
    });
    const wrote = Bun.spawnSync([process.execPath, '-e', releasedDriver, writer], {
      cwd: install, stdin: Buffer.from(JSON.stringify(invocations)), timeout: 15_000, stderr: 'pipe', stdout: 'pipe',
    });
    if (wrote.exitCode !== 0) throw Error(`${release} fixture writer failed (${wrote.signalCode ?? wrote.exitCode}): ${wrote.stderr}`);
    return filesOf(destination);
  } finally {
    testClock.set(callerClock);
    rmSync(install, { recursive: true, force: true });
  }
}
function reconcileReviewReads(root: string, files: Record<string, Buffer>, check: boolean, directory: string): void {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      reconcileReviewReads(root, files, check, path);
    } else if (!Object.hasOwn(files, path)) {
      if (check) throw Error(`${path}: unexpected file in correction fixture`);
      unlinkSync(join(root, path));
    }
  }
}

if (import.meta.main) {
  const { destination, check } = generatorArgs(import.meta.file, 'usage: generate-correction-fixture.ts <fresh directory> [--check]');
  const files = generateCorrectionFixture(resolve(destination));
  const root = join(import.meta.dir, '../tests/fixtures/correction-api-path');
  if (check) {
    const expected = filesOf(root);
    const unexpected = Object.keys(expected).filter(path => !Object.hasOwn(files, path));
    if (unexpected.length) throw Error(`correction fixture has files the writer did not produce: ${unexpected.join(', ')}`);
  }
  for (const [path, bytes] of Object.entries(files)) {
    const file = join(root, path);
    if (check) {
      if (!readFileSync(file).equals(bytes)) throw Error(`${path}: correction fixture differs`);
    } else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
  }
  reconcileReviewReads(root, files, check, 'rig/evidence/review-reads');
  console.log(`${Object.keys(files).length} correction fixture files reproduce through ${release}`);
}
