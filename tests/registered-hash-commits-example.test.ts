import { expect, test } from 'bun:test';
import { cpSync, existsSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { generateExampleCurrentLive } from '../scripts/generate-example-current.ts';
import { checkProject } from '../src/check.ts';
import { sha256 } from '../src/choices.ts';
import { isRunRecordFile } from '../src/current.ts';
import { MOTION_SEAMS_REQUEST_SPEC } from '../src/direction-motion-seams.ts';
import { arr, obj } from './fixtures.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import { PROJECT, type Repo, success, git, bytes, json, putJson } from './registered-hash-commits-fixture.ts';

test('#1180 generateExampleCurrent leaves a clean tree with every cited file tracked and a fresh Git clone rebuilds from Git alone', async () => {
  const scratch = tempDir('example-1180-');
  const generated = await generateExampleCurrentLive(join(scratch, 'gen'));
  const genRepo: Repo = { dir: generated, env: gitEnv({ name: 'Synthetic example', email: 'example@localhost' }) };

  // Condition 3a: zero untracked or modified files in the generated repository.
  expect(git(genRepo, 'status', '--porcelain')).toBe('');
  const trackedSpecs = git(genRepo, 'ls-files', 'specs/').trim().split('\n').sort();
  expect(trackedSpecs).toEqual([
    'specs/direction/compose-scene.json',
    'specs/direction/direction.json',
    'specs/direction/intent.json',
    'specs/direction/scene.json',
    'specs/motion/loop-seam.json',
    'specs/rig/assemble.json',
    'specs/rig/config.json',
    'specs/rig/interview-requirements.json',
  ]);

  // Condition 3b: fresh git clone at HEAD contains none of the gitignored outputs/derived trees, yet rebuilds cleanly from Git alone.
  const cloneDir = join(scratch, 'cloned');
  success(run(['git', 'clone', '-q', generated, cloneDir], scratch, genRepo.env));
  const cloneRepo: Repo = { dir: cloneDir, env: genRepo.env };
  git(cloneRepo, 'config', '--local', 'user.name', 'Synthetic example');
  git(cloneRepo, 'config', '--local', 'user.email', 'example@localhost');
  for (const absent of ['outputs/rig', 'outputs/motion', 'outputs/direction', 'derived']) {
    expect(existsSync(join(cloneDir, absent))).toBe(false);
  }

  const repoRoot = resolve(import.meta.dir, '..');
  const prodEnv = {
    ...cloneRepo.env,
    PATH: `${join(repoRoot, 'node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`,
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };
  const partsBin = join(repoRoot, 'node_modules/@rig-c/parts/bin/rig-parts.cjs');
  const coreBin = join(repoRoot, 'node_modules/@rig-c/core/bin/rigc.cjs');

  success(run([process.execPath, partsBin, 'rig', '--config', 'specs/rig/config.json', '--parts', 'outputs/parts/rig', '--out', 'outputs/rig'], cloneDir, prodEnv));
  success(run([
    process.execPath, partsBin, 'check', '--rig', 'outputs/rig', '--parts', 'outputs/parts/rig',
    '--source', 'inputs/painting.png', '--requirements', 'specs/rig/interview-requirements.json',
    '--out', 'outputs/rig/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes',
  ], cloneDir, prodEnv));
  const motionFps = 1;
  success(run([
    process.execPath, coreBin, 'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion',
    '--animation', 'idle', '--fps', String(motionFps), '--max', '32', '--poser', 'core',
    '--loop-seam-bar', '8,0', '--loop-seam-cap', '12',
  ], cloneDir, prodEnv));
  cpSync(join(cloneDir, 'outputs/parts/rig'), join(cloneDir, 'derived/compose-character'), { recursive: true });
  for (const rel of ['rig.json', 'motion.json', 'images']) {
    cpSync(join(cloneDir, 'outputs/rig', rel), join(cloneDir, 'derived/compose-character/rig', rel), { recursive: true });
  }
  cpSync(join(cloneDir, 'outputs/rig/check/check.json'), join(cloneDir, 'derived/compose-character/check/check.json'));
  const directionOut = 'outputs/direction';
  const request = 'outputs/direction.motion-seams-request.json';
  putJson(cloneRepo, request, { spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps: motionFps });
  success(run([
    process.execPath, partsBin, 'compose', '--scene', 'specs/direction/compose-scene.json', '--out', directionOut,
    '--loop-seam-bar', '8,0', '--loop-seam-cap', '12', '--motion-seams', request,
  ], cloneDir, prodEnv));
  const verification = run([
    process.execPath, partsBin, 'compose', '--verify-motion-seams', directionOut, '--motion-seams', request,
  ], cloneDir, prodEnv);
  expect(verification.code, `${verification.stdout}\n${verification.stderr}`).toBe(1);
  expect(verification.stdout.trim()).toMatch(
    /^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/,
  );

  // Every non-run product file hash in the fresh clone rebuild matches the recorded hash in project.json.
  const recordedCurrent = obj(json(cloneRepo, PROJECT).current);
  for (const kind of ['rig', 'motion', 'direction'] as const) {
    const files = arr(obj(recordedCurrent[kind]).files).map(obj);
    for (const file of files) {
      const path = String(file.path);
      if (isRunRecordFile(path.slice(`outputs/${kind}/`.length))) continue;
      expect(sha256(bytes(cloneRepo, path))).toBe(String(file.sha256));
    }
  }
  // The only missing Parts inputs are the untracked See-through manifest and the PNGs the producer consumed.
  const assembleRun = json(cloneRepo, 'outputs/parts/run.json');
  const full = arr(assembleRun.inputs).map(obj).find(input => input.role === 'full')!;
  const manifest = 'derived/layers/layers.json';
  expect(full.path).toBe(`../../${manifest}`);
  const wrapperPngs = arr(assembleRun.wrapper_pngs).map(obj);
  expect(wrapperPngs.length).toBeGreaterThan(0);
  const expectedMissing = [{ path: manifest, sha256: full.sha256 }, ...wrapperPngs.map(png => {
    expect(png.role).toBe('full');
    return { path: `derived/layers/${String(png.path)}`, sha256: png.sha256 };
  })].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const missingPartsInputs = arr(obj(recordedCurrent.parts).built_from).map(obj)
    .filter(input => !existsSync(join(cloneDir, String(input.path))));
  expect(missingPartsInputs).toEqual(expectedMissing);

  // A rig with a Parts edge propagates Parts staleness to motion until those inputs are restored.
  const cloneOnlyReport = checkProject(cloneDir, undefined, { now: EXAMPLE_ANCHOR + 200_000 });
  expect(cloneOnlyReport.refusals).toEqual([]);
  expect(cloneOnlyReport.warnings.filter(warning => warning.path === 'current.parts')).toEqual([
    { code: 'OUTPUT_STALE', path: 'current.parts', message: expect.stringContaining(`${expectedMissing[0]!.path} is missing;`) },
  ]);
  const rigUsesParts = obj(json(cloneRepo, 'outputs/rig/run.json')).parts_input !== undefined;
  expect(arr(obj(recordedCurrent.rig).built_from).some(edge => obj(edge).path === 'outputs/parts')).toBe(rigUsesParts);
  const downstreamWarnings = cloneOnlyReport.warnings.filter(w => w.path === 'current.rig' || w.path === 'current.motion');
  expect(downstreamWarnings.map(({ code, path }) => ({ code, path }))).toEqual(rigUsesParts ? [
    { code: 'OUTPUT_STALE', path: 'current.rig' },
    { code: 'OUTPUT_STALE', path: 'current.motion' },
  ] : []);
  cpSync(join(generated, 'derived/layers'), join(cloneDir, 'derived/layers'), { recursive: true });
  const fullReport = checkProject(cloneDir, undefined, { now: EXAMPLE_ANCHOR + 200_000 });
  expect({ refusals: fullReport.refusals, warnings: fullReport.warnings }).toEqual({ refusals: [], warnings: [] });
  expect(git(cloneRepo, 'status', '--porcelain')).toBe('');
}, 120_000);
