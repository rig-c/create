import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { PROJECT_STAGE_ORDER, stageIndex } from '../src/stages.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { obj, retainSignoffs } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { CONFIG, put, binding, readProject, readObject, next } from './next-stale-fixture.ts';

test('#1245 next names the registered config for an adopted rig when no rigging amendment changed a config', () => {
  const dir = join(tempDir('next-adopted-unamended-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain/checkpoints/3-rig-review'), dir, { recursive: true });
  const registered = 'evidence/v1/config.json';
  expect(recordCommand(['rig', dir, '--adopt'], testClock.now()).exit).toBe(0);
  expect(obj(obj(readProject(dir).current).rig).built_from).toEqual([binding(dir, registered)]);

  const unamended = next(dir);
  expect(unamended.refusals).toEqual([]);
  expect(unamended.moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'agent', field: 'current.rig', awaits: 'current.rig',
    command: `rig-create record rig ${dir} --from outputs/rig.next --config ${registered}`,
  });

  // A rigging amendment that changes a non-config file keeps the registered config.
  const animations = 'specs/rig/animations.json';
  put(dir, animations, { spec: 'rigc-motion/1', animations: { turn: { duration: 2, tracks: [] } } });
  const words = join(dir, 'evidence/amend-non-config.txt');
  writeFileSync(words, 'Adjust external animations only.\n');
  const amendAt = testClock.now() + 1_000;
  expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'turn', '--change', animations,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(amendAt - 500).toISOString(),
    '--relayed-by', 'operator'], amendAt).exit).toBe(0);
  expect(nextProject(dir, amendAt).moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'agent', field: 'current.rig', awaits: 'current.rig',
    command: `rig-create record rig ${dir} --from outputs/rig.next --config ${registered}`,
  });
});

test('#1245 next names the amended config on an adopted rig and following it records with WARN RECORD_ADOPTED_RIG_INPUT_CHANGED', () => {
  const dir = join(tempDir('next-adopted-amended-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-chain'), dir, { recursive: true });
  const registered = 'evidence/v1/config.json';
  expect(recordCommand(['rig', dir, '--adopt'], testClock.now()).exit).toBe(0);
  expect(obj(obj(readProject(dir).current).rig).built_from).toEqual([binding(dir, registered)]);

  const configData = readObject(dir, registered);
  const tracks = asArray(obj(configData.motion).tracks);
  obj(tracks[0]).amp = 1.2;
  put(dir, CONFIG, configData);
  cpSync(join(dir, 'evidence/v1/interview-requirements.json'), join(dir, 'specs/rig/interview-requirements.json'));
  const words = join(dir, 'evidence/amend-motion.txt');
  writeFileSync(words, 'Make the body sway slightly stronger in the idle.\n');
  const amendAt = testClock.now() + 1_000;
  expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'idle', '--change', CONFIG,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(amendAt - 500).toISOString(),
    '--relayed-by', 'operator'], amendAt).exit).toBe(0);

  const afterAmend = nextProject(dir, amendAt);
  expect(afterAmend.refusals).toEqual([]);
  const rigMove = afterAmend.moves.find(move => move.field === 'current.rig');
  expect(rigMove).toMatchObject({
    role: 'agent', field: 'current.rig', awaits: 'current.rig',
    command: `rig-create record rig ${dir} --from outputs/rig.next --config ${CONFIG}`,
  });

  // If the amended config becomes unreadable, next reports RECORD_CONFIG_MISMATCH for the amended path rather than reverting to registered.
  const aside = join(dir, 'specs/rig/config.aside.json');
  renameSync(join(dir, CONFIG), aside);
  expect(nextProject(dir, amendAt).moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'agent', field: 'current.rig', awaits: 'current.rig', command: null,
    act: expect.stringContaining(`RECORD_CONFIG_MISMATCH: current.rig has no readable matching build config (${CONFIG}).`),
  });
  renameSync(aside, join(dir, CONFIG));

  const from = 'outputs/rig.next';
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  const runProducer = (bin: string, args: string[]) => {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, '../node_modules/@rig-c', bin), ...args],
      { cwd: dir, env, stderr: 'pipe' });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  };
  runProducer('parts/bin/rig-parts.cjs', ['rig', '--config', CONFIG, '--parts', 'outputs/v1/out', '--out', from]);
  runProducer('core/bin/rigc.cjs', ['build', '--rig', `${from}/rig.json`, '--motion', `${from}/motion.json`,
    '--out', `${from}/check/build`, '--profile', 'rig-play', '--pack', '--page-edges', 'free', '--pack-shape', 'polygon']);
  const modelSha = sha256(readFileSync(join(dir, from, 'check/build/skeleton.model.json')));
  put(dir, `${from}/check/check.json`, {
    spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: modelSha }, PASS: true,
  });

  const recordArgs = rigMove!.command!.slice('rig-create record '.length).split(' ');
  const recorded = recordCommand(recordArgs, amendAt + 1_000);
  expect(recorded.exit).toBe(0);
  expect(recorded.stderr).toContain('WARN RECORD_ADOPTED_RIG_INPUT_CHANGED');
  expect(recorded.stderr).toContain(`${registered} -> ${CONFIG}`);
  const updatedRig = obj(obj(readProject(dir).current).rig);
  expect(updatedRig.adopted).toBeUndefined();
  expect(updatedRig.built_from).toContainEqual(binding(dir, CONFIG));
  expect(checkProject(dir, undefined, { now: amendAt + 1_000, readOnly: true }).refusals).toEqual([]);
});

test('#1245 current rig producer move also names a rigging amendment config change', () => {
  const dir = join(tempDir('next-amended-build-move-'), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  const amendedConfig = 'specs/rig/amended-config.json';
  const configData = readObject(dir, CONFIG);
  obj(asArray(obj(configData.motion).tracks)[0]).amp = 1.2;
  put(dir, amendedConfig, configData);
  const project = readProject(dir);
  const advances = asArray(project.advances).filter(isObject);
  const arrival = advances.findIndex(row => row.order === PROJECT_STAGE_ORDER && row.stage === 'motion');
  if (arrival < 0) throw new Error('worked example has no canonical motion arrival');
  project.stage = 'motion';
  project.advances = advances.slice(0, arrival + 1);
  project.scenes = [];
  (project.interview as JsonObject).post = (readTemplate('project.json').interview as JsonObject).post!;
  const plan = project.plan as JsonObject;
  plan.steps = asArray(plan.steps).filter(step => isObject(step) && step.phase === 'rig');
  retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rig-review'));
  const current = obj(project.current);
  delete current.rig;
  delete current.motion;
  delete current.direction;
  put(dir, 'project.json', project);
  rmSync(join(dir, 'outputs/rig'), { recursive: true, force: true });
  rmSync(join(dir, 'outputs/motion'), { recursive: true, force: true });
  rmSync(join(dir, 'outputs/direction'), { recursive: true, force: true });

  const words = join(dir, 'evidence/amend-config.txt');
  mkdirSync(dirname(words), { recursive: true });
  writeFileSync(words, 'Rebuild the rig from the amended config.\n');
  const amendAt = EXAMPLE_ANCHOR + 120_000;
  expect(amendCommand(['rigging', dir, '--kind', 'config-field', '--target', 'motion', '--change', amendedConfig,
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(amendAt - 1_000).toISOString(),
    '--relayed-by', 'operator'], amendAt).exit).toBe(0);

  const report = nextProject(dir, amendAt);
  expect(report.refusals).toEqual([]);
  expect(report.moves.find(move => move.field === 'current.rig')).toMatchObject({
    role: 'producer', field: 'current.rig', awaits: 'current.rig',
    command: `(cd ${dir} && rig-parts rig --config ${amendedConfig} --parts outputs/parts/rig --out outputs/rig.next)`,
  });
});
