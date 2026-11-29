import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { JsonObject } from '../src/templates.ts';
import { arr, materializeFixture, obj, retainSignoffs, version, withdrawSignature } from '../tests/fixtures.ts';

const repo = join(import.meta.dir, '..');
const frozen = join(repo, 'tests/fixtures/historical-review/main');
const release = '@rig-c/create@1.27.0';
const verdictAt = '2026-11-28T12:00:00.000Z';
const bytes = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const project = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;

function generate(out: string, scratch: string): void {
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  const clock = join(scratch, 'clock.js');
  // The published bin takes its time from Date.now(). Inject just that clock in the child.
  writeFileSync(join(bin, 'bun'), '#!/bin/sh\nexec "$FIXTURE_BUN" --preload "$FIXTURE_CLOCK" "$@"\n', { mode: 0o700 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, FIXTURE_BUN: process.execPath,
    FIXTURE_CLOCK: clock, npm_config_cache: join(scratch, 'npm-cache'), npm_config_update_notifier: 'false' };
  function run(at: string, ...args: string[]): Buffer {
    writeFileSync(clock, `Date.now = () => Date.parse(${JSON.stringify(at)});\n`);
    const result = Bun.spawnSync(['npx', '-y', release, ...args], { cwd: scratch, env, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw Error(`${release} ${args.slice(0, 2).join(' ')} exited ${result.exitCode}\n${result.stderr}`);
    return result.stdout;
  }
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
  run(verdictAt, 'review', '3', migrated, '--verdict', 'provisional', '--by', 'owner', '--review', 'direction-review',
    '--verbatim', 'Checking the carried timing item.', '--source', 'chat', '--answers-feedback', '1:0', '--answers-feedback', '2:0');
  const v3 = version(project(migrated), 3);
  writeFileSync(join(out, 'pre-interview-v3-provisional.json'), bytes({ verdict: arr(v3.verdicts).at(-1), answers_feedback: v3.answers_feedback }));
}

const [destination, mode, ...extra] = process.argv.slice(2);
if (!destination || destination.startsWith('-') || (mode !== undefined && mode !== '--check') || extra.length) {
  throw Error('usage: bun scripts/generate-historical-review-fixture.ts <fresh dir> [--check]');
}
const out = resolve(destination);
mkdirSync(out);
const scratch = mkdtempSync(join(tmpdir(), 'rig-create-historical-review-'));
try {
  generate(out, scratch);
  const files = readdirSync(out).sort();
  if (mode === '--check') {
    if (files.join('\n') !== readdirSync(frozen).sort().join('\n')) throw Error('historical Review fixture inventory differs');
    for (const file of files) {
      if (!readFileSync(join(out, file)).equals(readFileSync(join(frozen, file)))) throw Error(`historical Review fixture differs: ${file}`);
    }
  }
  console.log(`${mode === '--check' ? 'Verified' : 'Generated'} ${files.length} historical Review fixtures using ${release}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
