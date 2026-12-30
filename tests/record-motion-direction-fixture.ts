import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { CURRENT_RIG_MODEL, outputRoot, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { composeFixture } from './direction-compose-fixture.ts';
import { fixture } from './fixtures.ts';

export const seamSpec = 'specs/motion/loop-seam.json';
export const seamBudget = { channel_delta: 8, pixels_above: 0, warmup_cap: 12 };
export const motionFrom = 'outputs/motion.next';
export const motionRoot = outputRoot('motion');
export const motionPng = `${motionRoot}/idle@1fps/f0000.png`;
export const directionFrom = 'outputs/direction.next';
export const partsScene = 'specs/direction/compose-scene.json';
export const intentPath = 'evidence/direction-intent.json';
export const write = (dir: string, path: string, value: string | JsonObject): void => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), typeof value === 'string' ? value : JSON.stringify(value));
};
export const raw = (dir: string, path: string): Buffer => readFileSync(join(dir, path));
export const json = (dir: string, path: string): JsonObject => JSON.parse(raw(dir, path).toString()) as JsonObject;
export const binding = (dir: string, path: string) => ({ path, sha256: sha256(raw(dir, path)) });
export const recordMotion = (dir: string) => recordCommand(['motion', dir, '--from', motionFrom, '--json'], testClock.now());
export const recordDirection = (dir: string, ...flags: string[]) =>
  recordCommand(['direction', dir, '--from', directionFrom, '--direction', CURRENT_DIRECTION_PATH, '--json', ...flags], testClock.now());
export const check = (dir: string) => checkProject(dir, undefined, { now: testClock.now() });

export function currentRig(f: { dir: string; model: JsonObject; load: () => JsonObject; save: (value: JsonObject) => void }, idleDuration?: number): void {
  write(f.dir, CURRENT_RIG_MODEL, f.model);
  write(f.dir, 'outputs/rig/check/build/skeleton.json', '{}');
  write(f.dir, 'outputs/rig/check/build/skeleton.atlas', 'atlas bytes');
  write(f.dir, 'outputs/rig/run.json', '{}');
  write(f.dir, 'outputs/rig/check/check.json', { spec: 'rig-parts-check/1', PASS: true });
  write(f.dir, 'outputs/rig/rig.json', '{"synthetic":"current rig"}');
  write(f.dir, 'outputs/rig/motion.json', idleDuration === undefined ? '{"synthetic":"current motion"}'
    : { spec: 'rigc-motion/1', animations: { idle: { duration: idleDuration } } });
  write(f.dir, 'outputs/rig/images/body.png', 'current body');
  const files = treeFiles(f.dir, 'outputs/rig');
  const project = f.load();
  project.current = { rig: { at: testClock.iso(), built_by: 'agent', built_with: {},
    files, files_sha256: outputSetHash(files), built_from: [], run: binding(f.dir, 'outputs/rig/run.json'),
    report: binding(f.dir, 'outputs/rig/check/check.json'), rebuild: { recorded: false, note: 'synthetic rig producer' } } };
  f.save(project);
}

export function render(dir: string, stamped: boolean): JsonObject {
  write(dir, `${motionFrom}/frames.json`, { spec: 'rigc-frames/1', sets: [{ dir: 'idle@1fps', animation: 'idle', fps: 1, sampled: 2, written: 2, stride: 1 }] });
  write(dir, `${motionFrom}/idle@1fps/f0000.png`, 'synthetic frame');
  const run: JsonObject = { spec: 'rigc-run/2', package: { name: '@rig-c/core', version: '3.8.1' }, command: 'render',
    argv: ['--candidate', '../rig/check/build', '--out', '.', '--animation', 'idle'],
    started_at: '2026-11-25T00:00:00.000Z', finished_at: '2026-11-25T00:00:01.000Z',
    inputs: ['skeleton', 'atlas', 'model'].map((role, index) => {
      const file = ['skeleton.json', 'skeleton.atlas', 'skeleton.model.json'][index]!;
      return { role, path: `../rig/check/build/${file}`, sha256: binding(dir, `outputs/rig/check/build/${file}`).sha256 };
    }),
    outputs: treeFiles(dir, motionFrom).map(({ path, sha256 }) => ({ path: path.slice(motionFrom.length + 1), sha256 })),
  };
  if (stamped) write(dir, `${motionFrom}/render-run.json`, run);
  return run;
}

export function historicalComposeFixture(...args: Parameters<typeof composeFixture>): ReturnType<typeof composeFixture> {
  const fixture = composeFixture(...args);
  // The hand-seeded compose has the historical scene fixture's clock and no Parts motion-seams bundle.
  testClock.set('2026-11-07T10:00:00Z');
  return fixture;
}

export function stagedDirection(f: ReturnType<typeof composeFixture>, partsVersion?: string): void {
  const files = ['check/check.json', 'rig/rig.json', 'rig/motion.json', 'rig/images/body.png'];
  const stage = 'derived/compose-input';
  for (const path of files) {
    const current = `outputs/rig/${path.replace(/^rig\//, '')}`;
    mkdirSync(dirname(join(f.dir, stage, path)), { recursive: true });
    cpSync(join(f.dir, current), join(f.dir, stage, path));
  }
  write(f.dir, `${stage}/parts.json`, '{}');
  const scene = structuredClone(f.scene);
  (scene.characters as JsonObject[])[0]!.build = '../../derived/compose-input';
  for (const plate of scene.plates as JsonObject[]) plate.image = `../../${String(plate.image)}`;
  write(f.dir, partsScene, scene);
  sceneCommand(['write', f.dir, '--compose-scene', partsScene], testClock.now());
  write(f.dir, intentPath, { take: f.doc.take!, citations: f.doc.citations! });
  directionCommand(['write', f.dir, '--file', intentPath], testClock.now());
  write(f.dir, `${directionFrom}/check/build/skeleton.model.json`, f.model);
  write(f.dir, `${directionFrom}/${COMPOSE_CHECK_PATH}`, { spec: 'rig-parts-check/1', PASS: true, gate_spine_html_green: true,
    build: { model_sha256: binding(f.dir, `${directionFrom}/check/build/skeleton.model.json`).sha256 } });
  const report = structuredClone(f.report);
  report.scene = partsScene;
  (report.characters as JsonObject[])[0]!.build = '../../derived/compose-input';
  for (const plate of report.plates as JsonObject[]) plate.image = `../../${String(plate.image)}`;
  write(f.dir, `${directionFrom}/scene.json`, report);
  write(f.dir, `${directionFrom}/${COMPOSE_RUN_PATH}`, { spec: 'rig-compose-run/1',
    ...(partsVersion === undefined ? {} : { parts_version: partsVersion }), scene: binding(f.dir, partsScene),
    characters: [{ id: 'actor', build: '../../derived/compose-input', files: treeFiles(f.dir, stage)
      .map(({ path, sha256 }) => ({ path: path.slice(stage.length + 1), sha256 })) }],
    plate: null, plates: (scene.plates as JsonObject[]).map(plate => ({ name: plate.name!, path: plate.image!,
      sha256: binding(f.dir, String(plate.image).slice('../../'.length)).sha256 })) });
}

export function stagedDirectionAfterBounce() {
  const legacyPath = 'outputs/v2/compose/compose-run.json';
  const legacyBytes = '{"spec":"rig-compose-run/1"}';
  const dir = fixture(project => {
    delete (project.current as JsonObject).direction;
    project.stage = 'direction-review';
    project.signoffs = asArray(project.signoffs).filter(row => isObject(row) && row.stage !== 'direction-review');
    project.advances = asArray(project.advances).filter(row => isObject(row) && row.stage !== 'accepted');
    project.versions = [
      { n: 1, kind: 'rig', at: '2024-01-01T00:00:00.000Z', outputs: [], provenance: { sections: {} }, verdicts: [
        { review: 'rig-review', verdict: 'accepted', at: '2024-01-02T00:00:00.000Z',
          by: 'user', verbatim: 'The rig is ready.', source: 'synthetic chat', on_items: [] },
      ] },
      { n: 2, kind: 'post', rig_version: 1, at: '2024-01-03T00:00:00.000Z', built_by: 'agent', built_with: {}, provenance: { sections: {} },
        outputs: [{ path: legacyPath, sha256: sha256(legacyBytes), bytes: Buffer.byteLength(legacyBytes) }] },
    ];
  }, 'example-current/project.json', { [legacyPath]: legacyBytes });
  renameSync(join(dir, 'outputs/direction'), join(dir, directionFrom));
  for (const words of ['Keep the whole actor in frame.', 'Keep the background in view.']) {
    seedStoredVerdict(dir, 2, { review: 'direction-review', verdict: 'bounced',
      by: 'user', at: testClock.now(), verbatim: words, source: 'synthetic chat' });
  }
  expect(recordCommand(['direction', dir, '--adopt'], testClock.now()).exit).toBe(0);
  expect(check(dir).refusals).toEqual([]);
  return { dir, load: () => json(dir, 'project.json') };
}
