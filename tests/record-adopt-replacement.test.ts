import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { CURRENT_RIG_MODEL, currentFileBinding, currentMotionSetBinding, currentRigFileBinding, outputSetHash, sha256, treeFiles, verifiedLegacyMotionProvenance } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { at, now, outputs, build, config, fixture, acceptedLegacyFixture, postVersion, staleOutputs, stagedRig } from './record-adopt-fixture.ts';

test.each(['model', 'atlas', 'atlas page'] as const)('refuses changed accepted adopted rig %s bytes on the same recorded config', changed => {
  const f = acceptedLegacyFixture();
  const staged = stagedRig(f);
  f.version.registration.config_source = f.write(config, staged.configBytes);
  if (changed !== 'model') {
    f.version.outputs[0] = f.write(`${build}/skeleton.model.json`, staged.model);
    const filename = changed === 'atlas' ? 'skeleton.atlas' : 'skeleton.png';
    f.version.outputs.push(f.write(`${build}/${filename}`, 'different atlas bytes'));
  }
  f.save();
  f.record('rig');
  const original = f.original();
  const legacy = treeFiles(f.dir, outputs);
  const pending = treeFiles(f.dir, staged.from);
  expect(() => f.record('rig', staged.args)).toThrow(expect.objectContaining({ code: 'RECORD_ADOPTED_RIG_OUTPUT_CHANGED' }));
  expect(f.original()).toEqual(original);
  expect(treeFiles(f.dir, outputs)).toEqual(legacy);
  expect(treeFiles(f.dir, staged.from)).toEqual(pending);
  expect(existsSync(join(f.dir, 'outputs/rig'))).toBe(false);
});

test('warns when changed recorded input replaces accepted adopted rig bytes', () => {
  const f = acceptedLegacyFixture();
  f.record('rig');
  f.record('motion');
  const legacy = treeFiles(f.dir, outputs);
  const result = recordCommand(['rig', f.dir, ...stagedRig(f).args, '--json'], now);
  expect(result.exit).toBe(0);
  expect(result.stderr).toContain(`rig-create: WARN RECORD_ADOPTED_RIG_INPUT_CHANGED: current.rig.files: replacement of accepted v4 changes check/build/skeleton.model.json after recorded inputs changed at ${config} -> specs/rig/config.json`);
  expect(currentRigFileBinding(f.load(), 'check/build/skeleton.model.json')?.path).toBe(CURRENT_RIG_MODEL);
  expect(treeFiles(f.dir, outputs)).toEqual(legacy);
  expect(staleOutputs(f.dir).map(finding => finding.path)).toContain('current.motion');
});

test.each(['changed', 'uncovered', 'unchanged'] as const)(
  'record rig compares the rebuilt motion file with the adopted numbered package (%s)',
  coverage => {
    const f = acceptedLegacyFixture();
    const canonicalConfig = 'specs/rig/config.json';
    const requirements = 'specs/rig/interview-requirements.json';
    const animations = 'specs/rig/animations.json';
    const partsInput = 'inputs/parts';
    cpSync(join(TEMPLATES_DIR, 'example-draft/input'), join(f.dir, partsInput), { recursive: true });
    const specs = join(TEMPLATES_DIR, 'example-current/specs/rig');
    const cfg = JSON.parse(readFileSync(join(specs, 'config.json'), 'utf8')) as JsonObject;
    Object.assign(cfg.motion as JsonObject, { animations_from: 'animations.json' });
    const configBytes = JSON.stringify(cfg);
    f.write(canonicalConfig, configBytes);
    const req = f.write(requirements, readFileSync(join(specs, 'interview-requirements.json'), 'utf8'));
    const motion = (angle: number) => JSON.stringify({
      spec: 'rigc-motion/1', animations: { turn: { duration: 2, tracks: [
        { bone: 'body', property: 'rotate', keys: [{ t: 0, v: [0] }, { t: 2, v: [angle] }] },
      ] } },
    });
    const from = 'outputs/rig.next';
    const rebuild = (out: string) => {
      const producer = (bin: string, args: string[]) => {
        const result = Bun.spawnSync([process.execPath, join(import.meta.dir, '../node_modules/@rig-c', bin), ...args],
          { cwd: f.dir, env: { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH }, stderr: 'pipe' });
        expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
      };
      producer('parts/bin/rig-parts.cjs', ['rig', '--config', canonicalConfig,
        '--parts', partsInput, '--out', out]);
      producer('core/bin/rigc.cjs', ['build', '--rig', `${out}/rig.json`, '--motion', `${out}/motion.json`,
        '--out', `${out}/check/build`, '--profile', 'rig-play', '--pack', '--page-edges', 'free', '--pack-shape', 'polygon']);
      const modelSha = sha256(readFileSync(join(f.dir, out, 'check/build/skeleton.model.json')));
      f.write(`${out}/check/check.json`, JSON.stringify({
        spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: modelSha }, PASS: true,
      }));
    };
    f.write(animations, motion(3));
    if (coverage === 'changed') {
      const initial = 'outputs/rig.initial';
      rebuild(initial);
      f.version.outputs[0] = f.write(`${build}/skeleton.model.json`,
        readFileSync(join(f.dir, initial, 'check/build/skeleton.model.json'), 'utf8'));
    }
    f.version.registration.config_source = f.write(config, configBytes);
    const packagedConfig = { ...cfg, motion: { ...(cfg.motion as JsonObject), animations_from: 'retained/animations.json' } };
    const packaged = f.write('evidence/v4/review-config.json', JSON.stringify(packagedConfig));
    Object.assign(f.version, { review_package: {
      config: packaged,
      from: `${outputs}/out`, open: "rig-review open 'derived/review/v4/out'",
      files: [
        { path: 'config.json', sha256: packaged.sha256 },
        { path: 'interview-requirements.json', sha256: req.sha256 },
        ...(coverage === 'uncovered' ? [] : [{ path: 'retained/animations.json', sha256: sha256(motion(3)) }]),
      ],
    } });
    f.save();
    f.record('rig');
    const ref = f.write(animations, motion(coverage === 'unchanged' ? 3 : 1));
    rebuild(from);
    const args = ['rig', f.dir, '--from', from, '--config', canonicalConfig, '--json'];
    if (coverage === 'unchanged') {
      const before = f.original();
      expect(() => recordCommand(args, now)).toThrow(expect.objectContaining({ code: 'RECORD_ADOPTED_RIG_OUTPUT_CHANGED' }));
      expect(f.original()).toEqual(before);
      expect(existsSync(join(f.dir, 'outputs/rig'))).toBe(false);
      return;
    }
    const result = recordCommand(args, now);
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain('WARN RECORD_ADOPTED_RIG_INPUT_CHANGED');
    const reason = coverage === 'changed' ? 'changed at' : 'without a retained binding were used at';
    expect(result.stderr?.split(';')[0]).toEndWith(`recorded inputs ${reason} ${animations}`);
    expect((JSON.parse(result.stdout!) as JsonObject).built_from).toContainEqual({ path: animations, sha256: ref.sha256 });
  },
  30_000,
);

test.each(['changed', 'uncovered', 'unchanged', 'unrecorded'] as const)(
  'replaces an accepted adopted rig on unchanged config only with changed or uncovered recorded Parts (%s)',
  coverage => {
    const f = acceptedLegacyFixture();
    const staged = stagedRig(f);
    f.version.registration.config_source = f.write(config, staged.configBytes);
    const producer = join(TEMPLATES_DIR, 'example-current');
    const partsFrom = 'outputs/parts.next';
    const manifest = 'outputs/parts/rig/parts.json';
    const legacyManifest = `${outputs}/out/parts.json`;
    const oldManifestIndex = f.version.outputs.findIndex(file => file.path === legacyManifest);
    if (coverage === 'uncovered') f.version.outputs.splice(oldManifestIndex, 1);
    if (coverage === 'unchanged') {
      f.version.outputs[oldManifestIndex] = f.write(legacyManifest, readFileSync(join(producer, manifest), 'utf8'));
    }
    f.save();
    f.record('rig');
    f.record('parts');

    cpSync(join(producer, 'outputs/parts'), join(f.dir, partsFrom), { recursive: true });
    for (const path of ['inputs/painting.png', 'derived/layers', 'specs/rig/assemble.json']) {
      const target = join(f.dir, path);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(join(producer, path), target, { recursive: true });
    }
    f.record('parts', ['--from', partsFrom, '--config', 'specs/rig/assemble.json']);

    const input = coverage === 'unrecorded'
      ? f.write('outputs/parts/rig/unrecorded.json', '{}')
      : currentFileBinding(f.load(), 'parts', manifest)!;
    const runPath = `${staged.from}/check/build/run.json`;
    const run = JSON.parse(readFileSync(join(f.dir, runPath), 'utf8')) as JsonObject;
    (run.inputs as JsonObject[]).push({ role: 'manifest', path: posix.relative(posix.dirname(runPath), input.path), sha256: input.sha256 });
    f.write(runPath, JSON.stringify(run));

    const before = f.original();
    const args = ['rig', f.dir, ...staged.args, '--json'];
    if (coverage === 'unchanged' || coverage === 'unrecorded') {
      expect(() => recordCommand(args, now)).toThrow(expect.objectContaining({ code: 'RECORD_ADOPTED_RIG_OUTPUT_CHANGED' }));
      expect(f.original()).toEqual(before);
      expect(existsSync(join(f.dir, 'outputs/rig'))).toBe(false);
      return;
    }

    const result = recordCommand(args, now);
    expect(result.exit).toBe(0);
    expect(result.stderr).toContain('WARN RECORD_ADOPTED_RIG_INPUT_CHANGED');
    const reason = coverage === 'changed' ? 'changed' : 'without a retained binding were used';
    expect(result.stderr).toContain(`after recorded inputs ${reason} at ${manifest}`);
    const rig = (f.load().current as JsonObject).rig;
    expect(rig).toEqual(JSON.parse(result.stdout!));
    expect(rig).toMatchObject({ built_from: expect.arrayContaining([{ path: manifest, sha256: input.sha256 }]) });
    expect(rig).not.toHaveProperty('adopted');
    expect(currentRigFileBinding(f.load(), 'check/build/skeleton.model.json')?.path).toBe(CURRENT_RIG_MODEL);
    expect(existsSync(join(f.dir, staged.from))).toBe(false);
  },
);

test('allows a byte-identical rig replacement while retaining the adopted motion’s historical provenance', () => {
  const f = acceptedLegacyFixture();
  const staged = stagedRig(f);
  f.version.registration.config_source = f.write(config, staged.configBytes);
  f.version.outputs[0] = f.write(`${build}/skeleton.model.json`, staged.model);
  f.save();
  f.record('rig');
  const motion = f.record('motion');
  const result = recordCommand(['rig', f.dir, ...staged.args, '--json'], now);
  expect(result.exit).toBe(0);
  expect(result.stderr ?? '').not.toContain('RECORD_ADOPTED_RIG_INPUT_CHANGED');
  expect(staleOutputs(f.dir)).toContainEqual(expect.objectContaining({ path: 'current.motion', message: expect.stringContaining('requires upstream rig v4') }));
  expect(verifiedLegacyMotionProvenance(f.dir, f.load())).toEqual(motion.provenance as JsonObject);
});

test.each([
  [4, ['current.motion', 'current.direction']],
  [6, ['current.motion']],
] as const)('a different adopted rig marks each dependent of v4 stale when the post names rig v%i', (rigVersion, paths) => {
  const f = fixture();
  expect(f.record('motion').adopted).toEqual({ version: 4 });
  f.project.current = (JSON.parse(f.original().toString()) as JsonObject).current!;
  const newerRig = { ...f.version, n: 6, outputs: [f.write('outputs/v6/out/check/build/skeleton.model.json', '{"spec":"rigc-compiled/3"}')] };
  f.project.versions = [f.version, newerRig, postVersion(f, rigVersion)];
  f.save();
  expect(f.record('rig').adopted).toEqual({ version: 6 });
  expect(f.record('direction').adopted).toEqual({ version: 7 });
  expect(staleOutputs(f.dir)).toEqual(paths.map(path => expect.objectContaining({
    path, message: expect.stringContaining('requires upstream rig v4 (current.rig is adopted from v6)'),
  })));
});

test('record motion --from clears adoption and leaves the original idle output available to history', () => {
  const f = fixture();
  f.record('motion');
  f.project.current = (JSON.parse(f.original().toString()) as JsonObject).current!;
  const model = f.write(CURRENT_RIG_MODEL, '{}');
  const run = f.write('outputs/rig/run.json', '{}');
  const report = f.write('outputs/rig/check/check.json', '{}');
  const rigFiles = treeFiles(f.dir, 'outputs/rig');
  (f.project.current as JsonObject).rig = {
    at, built_by: 'synthetic-builder', built_with: {}, files: rigFiles, files_sha256: outputSetHash(rigFiles), built_from: [],
    run: { path: run.path, sha256: run.sha256 }, report: { path: report.path, sha256: report.sha256 },
    rebuild: { recorded: false, note: 'Synthetic bare rig' },
  };
  f.save();
  const idle = treeFiles(f.dir, `${outputs}/idle`);
  const from = 'outputs/motion.next';
  f.write(`${from}/frames.json`, '{"spec":"rigc-frames/1","sets":[{"animation":"idle","fps":1}]}');
  const node = f.record('motion', ['--from', from]);
  expect(node).not.toHaveProperty('adopted');
  expect(node.built_from).toEqual([{ path: model.path, sha256: model.sha256 }]);
  const project = JSON.parse(f.original().toString()) as JsonObject;
  expect(currentMotionSetBinding(f.dir, project)).toEqual({ path: 'outputs/motion', sha256: String(node.files_sha256) });
  expect(checkProject(f.dir, project, { now })).not.toHaveProperty('current_motion_provenance');
  expect(existsSync(join(f.dir, from))).toBe(false);
  expect(treeFiles(f.dir, `${outputs}/idle`)).toEqual(idle);
});
