import { expect } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import type { JobPublishedChestLandmark } from '@rig-c/review/job-host';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, delimiter, join } from 'node:path';
import { treeFiles } from '../src/current.ts';
import { jobHash } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { createFixtureStore } from './fixture-cache.ts';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { readJson, runCli } from './job-open-current-fixture.ts';

export const CHEST_CONFIG = 'specs/rig/chest-config.json';
export const DEFAULT_RIG_CONFIG = 'specs/rig/config.json';
export const CHEST_PARTS = 'outputs/parts/rig';
const CHEST_RIG_NEXT = 'outputs/rig.next';
export const CHEST_MODEL = 'outputs/rig/check/build/skeleton.model.json';
export const CHEST_SOURCE = 'inputs/painting.png';
const CHEST_REQUIREMENTS = 'specs/rig/interview-requirements.json';
const CHEST_LAYERS = 'derived/chest-layers';
const CHEST_ASSEMBLE = 'specs/rig/chest-assemble.json';
const CHEST_POINTS = 'specs/rig/chest-landmarks.json';
const CHEST_PROPOSAL = 'scratch/chest-proposal';
const PENDING_CHEST_PARTS = 'outputs/parts.next';
const CHEST_PARTS_COMMANDS = [
  `rig-parts assemble --source ${CHEST_SOURCE} --full ${CHEST_LAYERS} --config ${CHEST_ASSEMBLE} --out ${PENDING_CHEST_PARTS}`,
  `rig-parts check-parts --parts ${PENDING_CHEST_PARTS}/rig --out ${PENDING_CHEST_PARTS}/check`,
] as const;
const CHEST_PROPOSE = `rig-parts propose --parts ${CHEST_PARTS} --source ${CHEST_SOURCE} --out ${CHEST_PROPOSAL} --write-config ${CHEST_CONFIG} --bust-landmarks ${CHEST_POINTS}`;
const CHEST_RIG_COMMANDS = [
  `rig-parts rig --config ${CHEST_CONFIG} --parts ${CHEST_PARTS} --out ${CHEST_RIG_NEXT}`,
  `rig-parts check --rig ${CHEST_RIG_NEXT} --source ${CHEST_SOURCE} --requirements ${CHEST_REQUIREMENTS} --out ${CHEST_RIG_NEXT}/check --page-edges free --pack-shape polygon --no-extremes`,
] as const;
const CHEST_PARTS_FIXTURE = [CHEST_LAYERS, CHEST_ASSEMBLE, PENDING_CHEST_PARTS] as const;
const CHEST_RIG_FIXTURE = [CHEST_CONFIG, CHEST_POINTS, CHEST_PROPOSAL, CHEST_RIG_NEXT] as const;
export const chestCache = createFixtureStore();

export function chestBust() {
  return { apex_r: [52, 76], apex_l: [76, 76], cleavage: [64, 76] } satisfies JobPublishedChestLandmark['bust'];
}

async function runChestParts(root: string, command: string): Promise<void> {
  const child = Bun.spawn(['/bin/sh', '-c', command], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${join(import.meta.dir, '../node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`,
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  expect(exit, `${command}\n${stdout}\n${stderr}`).toBe(0);
}

async function recordChestRig(root: string): Promise<JsonObject> {
  const recorded = await runCli(root, ['record', 'rig', root, '--from', CHEST_RIG_NEXT, '--config', CHEST_CONFIG, '--json']);
  expect(recorded.exit, recorded.stderr).toBe(0);
  const rig = (readJson(root, 'project.json').current as JsonObject).rig as JsonObject;
  expect(rig.built_from).toContainEqual({ path: CHEST_CONFIG, sha256: jobHash(readFileSync(join(root, CHEST_CONFIG))) });
  expect(readJson(root, 'outputs/rig/check/check.json').PASS).toBe(true);
  return rig;
}

export async function buildAndRecordChestRig(root: string): Promise<JsonObject> {
  for (const command of CHEST_RIG_COMMANDS) await runChestParts(root, command);
  return recordChestRig(root);
}

export function chestFixtureKey(root: string): string {
  const checkout = join(import.meta.dir, '..');
  const hashFiles = (paths: string[], from: string) => paths.map(path => [path, jobHash(readFileSync(join(from, path)))]);
  return jobHash(JSON.stringify({
    inputFiles: hashFiles([
      'project.json', CHEST_SOURCE, 'specs/rig/assemble.json', DEFAULT_RIG_CONFIG, CHEST_REQUIREMENTS,
    ], root),
    layers: treeFiles(root, 'derived/layers'),
    pins: hashFiles([
      'package.json', 'bun.lock', 'scripts/source-ci-pins.json',
      'node_modules/@rig-c/parts/package.json', 'node_modules/@rig-c/core/package.json',
    ], checkout),
    // This module owns both producer stages and their input construction.
    implementation: jobHash(readFileSync(import.meta.path)),
    commands: [...CHEST_PARTS_COMMANDS, CHEST_PROPOSE, ...CHEST_RIG_COMMANDS],
    sourceDateEpoch: EXAMPLE_SOURCE_DATE_EPOCH,
    runtime: [Bun.version, ...jobRuntimeExecArgv()],
  }));
}

async function produceChestParts(root: string): Promise<void> {
  cpSync(join(root, 'derived/layers'), join(root, CHEST_LAYERS), {
    recursive: true, filter: path => basename(path) !== 'layers.json',
  });
  const index = readJson(root, 'derived/layers/layers.json');
  // This bottomwear layer reuses the flat torso colour. It moves propose's
  // inferred hip below the neck so the chest falls inside the topwear art.
  const skirt = new Uint8Array(48 * 55 * 4);
  for (let offset = 0; offset < skirt.length; offset += 4) skirt.set([64, 144, 192, 255], offset);
  writeFileSync(join(root, CHEST_LAYERS, 'skirt.png'), encodePng(48, 55, skirt));
  (index.layers as JsonObject[]).push({
    name: 'bottomwear', filename: 'skirt.png', left: 40, top: 65, right: 88, bottom: 120, depth_median: null,
  });
  writeFileSync(join(root, CHEST_LAYERS, 'layers.json'), JSON.stringify(index));
  const assembly = readJson(root, 'specs/rig/assemble.json');
  ((assembly.assemble as JsonObject).plan as unknown[]).splice(2, 0, ['skirt', 'full', 'bottomwear']);
  writeFileSync(join(root, CHEST_ASSEMBLE), `${JSON.stringify(assembly, null, 2)}\n`);
  for (const command of CHEST_PARTS_COMMANDS) await runChestParts(root, command);
}

// Stage the chest Parts and the proposed rig config without building the rig, uncached.
// The membership test inspects the project between this and buildAndRecordChestRig.
export async function stageChestRigInputs(root: string): Promise<void> {
  await produceChestParts(root);
  const parts = await runCli(root, ['record', 'parts', root, '--from', PENDING_CHEST_PARTS, '--config', CHEST_ASSEMBLE]);
  expect(parts.exit, parts.stderr).toBe(0);
  const assembly = readJson(root, CHEST_ASSEMBLE);
  const config = { ...readJson(root, DEFAULT_RIG_CONFIG), assemble: assembly.assemble };
  writeFileSync(join(root, CHEST_CONFIG), `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(root, CHEST_POINTS), `${JSON.stringify(chestBust())}\n`);
  await runChestParts(root, CHEST_PROPOSE);
}

// Cache producer trees before each record command moves them. Every test still
// records them in its own project and uses its own Git and Review state.
export async function prepareChestRig(root: string): Promise<JsonObject> {
  return chestCache.withFixture(chestFixtureKey(root), root, async stage => {
    await stage(CHEST_PARTS_FIXTURE, () => produceChestParts(root));

    const parts = await runCli(root, ['record', 'parts', root, '--from', PENDING_CHEST_PARTS, '--config', CHEST_ASSEMBLE]);
    expect(parts.exit, parts.stderr).toBe(0);

    await stage(CHEST_RIG_FIXTURE, async () => {
      const assembly = readJson(root, CHEST_ASSEMBLE);
      const config = { ...readJson(root, DEFAULT_RIG_CONFIG), assemble: assembly.assemble };
      writeFileSync(join(root, CHEST_CONFIG), `${JSON.stringify(config, null, 2)}\n`);
      writeFileSync(join(root, CHEST_POINTS), `${JSON.stringify(chestBust())}\n`);
      await runChestParts(root, CHEST_PROPOSE);
      for (const command of CHEST_RIG_COMMANDS) await runChestParts(root, command);
    });
    return recordChestRig(root);
  });
}
