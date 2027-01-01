import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { sha256, treeFiles } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkCorrections, directionCommand, testClock } from './clock.ts';
import { tempDir } from './helpers.ts';

export const FIXTURE_ROOT = join(import.meta.dir, 'fixtures/correction-current-direction');

export function cloneFixture(at = '2026-11-26T09:10:00Z') {
  const dir = join(tempDir(), 'project');
  cpSync(FIXTURE_ROOT, dir, { recursive: true });
  testClock.set(new Date(at));
  const load = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const save = (project: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
  return { dir, load, save };
}

export function findings(dir: string, project?: JsonObject) {
  const ctx = { dir, project: project ?? JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject, refusals: [] as Finding[], warnings: [] as Finding[] };
  checkCorrections(ctx);
  return ctx;
}

export function refusesByteIdentical(dir: string, code: string, exitCode: number, run: () => unknown): void {
  const before = readFileSync(join(dir, 'project.json'));
  const files = readdirSync(dir, { recursive: true });
  expect(run).toThrow(expect.objectContaining({ code, exitCode }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  expect(readdirSync(dir, { recursive: true })).toEqual(files);
}

export function restageAndRecordDirection(dir: string, intentFile: string, revision: number, writeAt: string, recordAt: string): void {
  testClock.set(new Date(writeAt));
  directionCommand(['write', dir, '--file', intentFile]);
  const composeStage = 'derived/compose-input';
  const directionFrom = 'outputs/direction.next';
  const partsScene = 'specs/direction/compose-scene.json';
  const backdropSha = sha256(readFileSync(join(dir, 'inputs/backdrop.png')));
  const model = JSON.stringify({
    spec: 'rigc-compiled/3',
    stage: { x: -32, y: 0, width: 64, height: 48 },
    animations: [{ name: 'idle', duration: 4 }],
    pages: [],
    synthetic_revision: revision,
  }, null, 2) + '\n';
  mkdirSync(join(dir, `${directionFrom}/check/build`), { recursive: true });
  writeFileSync(join(dir, `${directionFrom}/check/build/skeleton.model.json`), model);
  writeFileSync(join(dir, `${directionFrom}/${COMPOSE_CHECK_PATH}`), JSON.stringify({
    spec: 'rig-parts-check/1',
    PASS: true,
    gate_spine_html_green: true,
    build: { model_sha256: sha256(model) },
  }, null, 2) + '\n');
  writeFileSync(join(dir, `${directionFrom}/scene.json`), JSON.stringify({
    spec: 'spine-parts-scene-report/1',
    scene: partsScene,
    canvas: { width: 64, height: 48 },
    characters: [{ id: 'actor', build: `../../${composeStage}`, offset: [0, 0], scale: 1, rig_size: [64, 48], shift: [0, 0] }],
    plates: [{ name: 'backdrop', image: '../../inputs/backdrop.png', at: [0, 0], opaque_backdrop: true, sha256: backdropSha }],
  }, null, 2) + '\n');
  writeFileSync(join(dir, `${directionFrom}/${COMPOSE_RUN_PATH}`), JSON.stringify({
    spec: 'rig-compose-run/1',
    scene: { path: partsScene, sha256: sha256(readFileSync(join(dir, partsScene))) },
    characters: [{
      id: 'actor',
      build: `../../${composeStage}`,
      files: treeFiles(dir, composeStage).map(({ path, sha256: digest }) => ({
        path: path.slice(composeStage.length + 1),
        sha256: digest,
      })),
    }],
    plate: null,
    plates: [{ name: 'backdrop', path: '../../inputs/backdrop.png', sha256: backdropSha }],
  }, null, 2) + '\n');
  expect(recordCommand(['direction', dir, '--from', directionFrom, '--direction', CURRENT_DIRECTION_PATH], Date.parse(recordAt)).exit).toBe(0);
}

export function stageCameraReport({ modelMatches = true, track = 'idle', duration = 4, loop = true } = {}) {
  const f = cloneFixture();
  const sourcePath = 'specs/direction/compose-camera.json';
  const from = 'outputs/direction.next';
  const modelPath = 'check/build/skeleton.model.json';
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(f.dir, path), 'utf8')) as JsonObject;
  const put = (path: string, value: JsonObject): string => {
    const bytes = `${JSON.stringify(value, null, 2)}\n`;
    writeFileSync(join(f.dir, path), bytes);
    return sha256(bytes);
  };
  const backdrop = 'backdrop';
  const source = read('specs/direction/compose-scene.json');
  const keys = [{ t: 0, pan: [0, 0], zoom: 1 }, { t: 4, pan: [0, 0], zoom: 1 }];
  source.camera = { backdrop, tracks: { [track]: keys } };
  const sourceSha = put(sourcePath, source);
  expect(sceneCommand(['write', f.dir, '--compose-scene', sourcePath], Date.parse('2026-11-26T09:11:00Z')).exit).toBe(0);
  expect(directionCommand(['write', f.dir, '--file', 'evidence/intent-revised.json']).exit).toBe(0);
  cpSync(join(f.dir, 'outputs/direction'), join(f.dir, from), { recursive: true });
  const modelSha = sha256(readFileSync(join(f.dir, from, modelPath)));
  put(`${from}/${COMPOSE_RUN_PATH}`, { ...read(`${from}/${COMPOSE_RUN_PATH}`), scene: { path: sourcePath, sha256: sourceSha } });
  const reportSha = put(`${from}/scene.json`, { ...read(`${from}/scene.json`), spec: 'spine-parts-scene-report/2', scene: sourcePath,
    camera: { backdrop, model_sha256: modelMatches ? modelSha : '0'.repeat(64),
      tracks: { [track]: { duration, compiled_duration: 4, loop, keys } } } });
  const record = (now = Date.parse('2026-11-26T09:12:00Z')) =>
    recordCommand(['direction', f.dir, '--from', from, '--direction', CURRENT_DIRECTION_PATH], now);
  return { f, record, source, sourcePath, sourceSha, read, put, bindings: {
    report: { path: 'outputs/direction/scene.json', sha256: reportSha },
    model: { path: `outputs/direction/${modelPath}`, sha256: modelSha },
  } };
}
