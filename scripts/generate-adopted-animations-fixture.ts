/** Replay the public numbered writers and adopt their accepted rig and Parts outputs. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sha256 } from '../src/choices.ts';
import { sorted } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { fileHashes } from './check-example-numbered.ts';
import { type ChainStep } from './generate-example-chain.ts';
import { generatorArgs } from './generator-args.ts';

const repo = join(import.meta.dir, '..');
const chain = join(repo, 'templates/example-chain');
const fixture = join(repo, 'tests/fixtures/adopted-animations');
const createRelease = '1.27.0'; // Pins Parts 2.63.1 and Core 3.11.0.
const buildAt = '2026-11-29T00:01:00.000Z';
const configPath = 'specs/rig/config.json';
const animationsPath = 'specs/rig/animations.json';
const requirementsPath = 'specs/rig/interview-requirements.json';
const assembledParts = 'derived/drafts/chain/input';
const rigSteps = ['bones', 'meshes', 'constraints', 'motion'];
const approval = 'I accept the synthetic rig and its gesture animation.\n';
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
const jsonBytes = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function replayRiggingInterview(dir: string, write: (at: string, ...args: string[]) => void): void {
  for (const name of ['meshes', 'constraints', 'turn', 'motion']) {
    const path = `evidence/interview/${name}.json`;
    cpSync(join(chain, path), join(dir, path), { force: false, errorOnExist: true });
  }
  const steps = readJson(join(chain, 'chain.json')).steps as unknown as ChainStep[];
  for (const row of steps) {
    const match = /^writer-(\d+)$/.exec(row.step);
    const index = match ? Number(match[1]) : 0;
    if (index < 48 || index > 67 || row.kind !== 'writer') continue;
    const [, command, subject, ...flags] = row.command;
    let at: string;
    if (command === 'interview-options' || command === 'interview-answer') {
      const stamped = readJson(join(dir, `evidence/interview/${subject}.json`)).drafted_at as string;
      at = command === 'interview-options' ? stamped : stamped.replace('.000Z', '.500Z');
    } else {
      at = `2026-11-06T01:01:0${index - 62}.000Z`;
    }
    write(at, command!, subject!, ...flags);
  }
}

function generate(work: string): string {
  const install = join(work, 'install');
  const dir = join(work, 'project');
  const clock = join(work, 'clock.ts');
  mkdirSync(install);
  writeFileSync(clock, 'Date.now = () => Date.parse(process.env.FIXTURE_NOW!);\n');
  // These are the ranged dependencies of the released producer tree.
  writeFileSync(join(install, 'package.json'), jsonBytes({
    name: 'rig-create-adopted-animations-fixture', version: '1.0.0', private: true,
    overrides: { 'ag-psd': '31.0.3', '@types/node': '26.6.11', 'undici-types': '8.9.0' },
  }));
  const env = {
    ...process.env,
    TZ: 'UTC',
    SOURCE_DATE_EPOCH: String(Date.parse(buildAt) / 1000),
    npm_config_cache: join(work, 'npm-cache'),
    npm_config_update_notifier: 'false',
  };
  function run(cwd: string, args: string[], at = buildAt): void {
    const result = Bun.spawnSync(args, { cwd, env: { ...env, FIXTURE_NOW: at }, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) {
      throw Error(`${args.join(' ')} exited ${result.exitCode ?? result.signalCode}\n${result.stdout}\n${result.stderr}`);
    }
  }
  // npm 10.9.9 can omit optional packages' libc metadata on macOS, changing the retained lock bytes.
  run(install, ['npm', 'exec', '--yes', '--package=npm@11.21.3', '--',
    'npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact',
    '--lockfile-version=3', '--include=optional', `@rig-c/create@${createRelease}`]);
  const modules = join(install, 'node_modules');
  // The released Core in this install compresses PNGs with the runtime's zlib, whose bytes changed in
  // Bun 1.5.0. The recorded fixture holds the bytes of Bun 1.4.x, and the deflate the pinned Core
  // carries writes those on any runtime, so this copy uses it. Throws unless the call is there exactly once.
  const plate = join(modules, '@rig-c/core/tools/plate.ts');
  const source = readFileSync(plate, 'utf8');
  const call = 'deflateSync(raw, { level: 9 })';
  if (source.split(call).length !== 2) throw Error(`${plate}: expected exactly one ${call}`);
  const pinned = JSON.stringify(import.meta.resolve('@rig-c/core/plate'));
  writeFileSync(plate, `import { deflate9 } from ${pinned};\n${source.replace(call, 'deflate9(raw)')}`);
  const historical = (at: string, ...args: string[]) =>
    run(dir, [process.execPath, '--preload', clock, join(modules, '@rig-c/create/src/cli.ts'), ...args], at);
  const current = (...args: string[]) =>
    run(dir, [process.execPath, '--preload', clock, join(repo, 'src/cli.ts'), ...args], '2026-11-29T00:03:00.000Z');

  cpSync(join(chain, 'checkpoints/2-rigging-answers'), dir, { recursive: true });
  replayRiggingInterview(dir, historical);
  for (const [index, step] of rigSteps.entries()) {
    historical(`2026-11-29T00:00:1${index}.000Z`, 'step-status', step, 'in-progress', '--by', 'agent');
  }

  mkdirSync(join(dir, 'specs/rig'), { recursive: true });
  mkdirSync(join(dir, 'scratch'));
  const config = readJson(join(chain, 'evidence/v1/config.json'));
  config.motion = { ...config.motion as JsonObject, animations_from: 'animations.json' };
  writeFileSync(join(dir, configPath), jsonBytes(sorted(config)));
  cpSync(join(chain, 'evidence/v1/interview-requirements.json'), join(dir, requirementsPath));
  const animationsBytes = jsonBytes(sorted({
    spec: 'rigc-motion/1',
    animations: {
      gesture: {
        duration: 1,
        tracks: [{
          bone: 'body_ctl', property: 'translatey',
          keys: [{ t: 0, v: [0] }, { t: 0.5, v: [1] }, { t: 1, v: [0] }],
        }],
      },
    },
  }));
  writeFileSync(join(dir, animationsPath), animationsBytes);
  writeFileSync(join(dir, 'scratch/adapter.json'), '[]\n');
  const frozen = readJson(join(chain, 'project.json'));
  const [rig] = frozen.versions as JsonObject[];
  writeFileSync(join(dir, 'scratch/citations.json'), jsonBytes((rig!.provenance as JsonObject).sections));
  cpSync(join(install, 'package-lock.json'), join(dir, 'scratch/package-lock.json'));

  const rigBin = join(modules, '@rig-c/parts/bin/rig-parts.cjs');
  const coreBin = join(modules, '@rig-c/core/bin/rigc.cjs');
  run(dir, [process.execPath, rigBin, 'rig', '--config', configPath, '--parts', assembledParts, '--out', 'scratch/rig']);
  run(dir, [process.execPath, coreBin, 'build', '--rig', 'scratch/rig/rig.json', '--motion', 'scratch/rig/motion.json',
    '--out', 'scratch/build', '--profile', 'rig-play', '--pack', '--page-edges', 'free', '--pack-shape', 'polygon',
    '--report', 'scratch/compile-report.json']);
  run(dir, [process.execPath, coreBin, 'render', '--candidate', 'scratch/build', '--animation', 'idle',
    '--fps', '4', '--max', '128', '--poser', 'core', '--out', 'scratch/idle']);

  historical('2026-11-29T00:02:00.000Z', 'rig-version', '1',
    '--parts', assembledParts, '--rig', 'scratch/rig', '--build', 'scratch/build', '--idle', 'scratch/idle',
    '--config', configPath, '--path-adapter', 'scratch/adapter.json', '--compile-report', 'scratch/compile-report.json',
    '--toolchain-lock', 'scratch/package-lock.json', '--run-record', 'scratch/rig/run.json',
    '--run-record', 'scratch/build/run.json', '--at-source', 'scratch/build/run.json', '--at-pointer', '/finished_at',
    '--by', 'agent', '--citations', 'scratch/citations.json');
  for (const [index, step] of rigSteps.entries()) {
    historical(`2026-11-29T00:02:1${index}.000Z`, 'step-status', step, 'done', '--by', 'agent');
  }
  historical('2026-11-29T00:02:20.000Z', 'advance', 'rig-review');
  writeFileSync(join(dir, 'scratch/rig-approval.txt'), approval);
  historical('2026-11-29T00:02:21.000Z', 'review', '1', '--verdict', 'accepted', '--by', 'user',
    '--review', 'rig-review', '--verbatim-file', 'scratch/rig-approval.txt', '--source', 'synthetic');
  historical('2026-11-29T00:02:22.000Z', 'signoff', 'rig-review', '--version', '1', '--by', 'user',
    '--verbatim-file', 'scratch/rig-approval.txt');
  current('record', 'rig', '.', '--adopt', '--json');
  current('record', 'parts', '.', '--adopt', '--json');
  // All durable producer inputs and outputs are already retained by the numbered writer.
  rmSync(join(dir, 'scratch'), { recursive: true });
  current('interview', '--check', '--json');

  const [version] = readJson(join(dir, 'project.json')).versions as JsonObject[];
  const registration = (version!.registration as JsonObject).files as JsonObject[];
  const reviewPackage = (version!.review_package as JsonObject).files as JsonObject[];
  const digest = sha256(Buffer.from(animationsBytes));
  for (const [path, bindings] of [
    ['evidence/v1/registration/animations.json', registration],
    ['derived/review/v1/animations.json', reviewPackage],
  ] as const) {
    const bindingPath = bindings === reviewPackage ? 'animations.json' : path;
    if (bindings.find(row => row.path === bindingPath)?.sha256 !== digest
      || sha256(readFileSync(join(dir, path))) !== digest) {
      throw Error(`${path}: expected the original working animation bytes to be retained and bound`);
    }
  }
  return dir;
}

const { destination, check } = generatorArgs(import.meta.file,
  'usage: bun scripts/generate-adopted-animations-fixture.ts <fresh dir> [--check]');
const out = resolve(destination);
if (existsSync(out)) throw Error(`${out}: expected a fresh directory`);
// npm and Bun must see the same real spellings of temp paths, including on macOS.
const work = realpathSync(mkdtempSync(join(tmpdir(), 'rig-create-adopted-animations-')));
try {
  const dir = generate(work);
  const files = fileHashes(dir);
  for (const path of Object.keys(files).filter(path => path.endsWith('.json'))) {
    if (readFileSync(join(dir, path), 'utf8').includes(work)) throw Error(`${path}: retained a temporary absolute path`);
  }
  if (check) {
    const expected = fileHashes(fixture);
    for (const path of new Set([...Object.keys(expected), ...Object.keys(files)])) {
      if (files[path] !== expected[path]) throw Error(`${path}: adopted animations fixture inventory or bytes differ`);
    }
  }
  mkdirSync(out);
  cpSync(dir, out, { recursive: true });
  console.log(`${check ? 'Verified' : 'Generated'} ${Object.keys(files).length} adopted animations fixture files`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
