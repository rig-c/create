import { expect } from 'bun:test';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { CAMERA_SCENE_BINDING_SINCE, validateCameraOptions } from '../src/camera-choice.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { objects } from '../src/direction.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, directionCommand, testClock } from './clock.ts';
import { refusesByteIdentical, restageAndRecordDirection, stageCameraReport } from './current-direction-correction-fixture.ts';

export function checkCameraOptions(): void {
  const { f, source, sourcePath, sourceSha, put, read, record } = stageCameraReport();
  const project = f.load();
  const answer = collectItems(project, { collection: null }).find(item => item.id === 'post_composition')!.raw as JsonObject;
  const choice = answer.choice as JsonObject;
  const setBinding = choice.set as JsonObject;
  const setPath = String(setBinding.path);
  const set = read(setPath);
  const ask = objects(set.asks)[0]!;
  const options = objects(ask.options).filter(option => option.kind === 'value');
  const keep = options.find(option => option.id === objects(choice.picks)[0]!.option_id)!;
  const other = options.find(option => option !== keep)!;
  const first = { path: sourcePath, sha256: sourceSha };
  const secondPath = 'specs/direction/compose-other-camera.json';
  const second = { path: secondPath, sha256: put(secondPath, { ...source, camera: {
    backdrop: 'backdrop', tracks: { idle: [{ t: 0, pan: [2, 0], zoom: 1 }] },
  } }) };
  const plain = structuredClone(other);
  plain.id = 'plain';
  plain.recommended = false;
  (keep.fragment as JsonObject).compose = { ...((keep.fragment as JsonObject).compose as JsonObject), camera_scene: first };
  (other.fragment as JsonObject).compose = { ...((other.fragment as JsonObject).compose as JsonObject), camera_scene: second };
  ask.options = [...objects(ask.options), plain];
  validateCameraOptions(f.dir, set);
  put(secondPath, { ...source, camera: undefined } as unknown as JsonObject);
  expect(() => validateCameraOptions(f.dir, set)).toThrow(expect.objectContaining({ code: 'INTERVIEW_CAMERA_SCENE_INVALID' }));
  put(secondPath, { ...source, camera: { backdrop: 'backdrop', tracks: { idle: [{ t: 0, pan: [2, 0], zoom: 1 }] } } });
  choice.set = { path: setPath, sha256: put(setPath, set) };
  answer.value = keep.fragment!;
  f.save(project);

  const now = Date.parse(CAMERA_SCENE_BINDING_SINCE);
  const write = (path: string) => sceneCommand(['write', f.dir, '--compose-scene', path], now);
  const before = readFileSync(join(f.dir, 'specs/direction/scene.json'));
  refusesByteIdentical(f.dir, 'SCENE_CAMERA_CHOICE_MISMATCH', 1, () => write(secondPath));
  expect(readFileSync(join(f.dir, 'specs/direction/scene.json'))).toEqual(before);
  expect(write(sourcePath).exit).toBe(0);
  expect(read('specs/direction/scene.json').compose).toEqual(first);
  testClock.set(now);
  expect(directionCommand(['write', f.dir, '--file', 'evidence/intent-revised.json']).exit).toBe(0);
  expect(record(now).exit).toBe(0);
  expect(checkProject(f.dir).refusals.filter(finding => finding.code.startsWith('SCENE_CAMERA_CHOICE_'))).toEqual([]);
  const plainPath = 'specs/direction/compose-scene.json';
  refusesByteIdentical(f.dir, 'SCENE_CAMERA_CHOICE_MISSING', 1, () => write(plainPath));
  expect(read('specs/direction/scene.json').compose).toEqual(first);
  for (const value of [readFileSync(join(f.dir, setPath), 'utf8'), JSON.stringify(answer)]) {
    expect(value).not.toMatch(/"(pan|zoom|t)"\s*:/);
  }

  const legacy = sceneCommand(['write', f.dir, '--compose-scene', plainPath], now - 3000);
  expect(legacy.stderr).toContain('WARN SCENE_CAMERA_CHOICE_MISSING');
  const intentPath = 'evidence/intent-revised.json';
  const directionBytes = readFileSync(join(f.dir, CURRENT_DIRECTION_PATH));
  refusesByteIdentical(f.dir, 'SCENE_CAMERA_CHOICE_MISSING', 1, () =>
    directionCommand(['write', f.dir, '--file', intentPath]));
  expect(readFileSync(join(f.dir, CURRENT_DIRECTION_PATH))).toEqual(directionBytes);
  restageAndRecordDirection(f.dir, intentPath, 2, new Date(now - 2000).toISOString(), new Date(now - 1000).toISOString());
  const legacyReport = checkProject(f.dir);
  expect(legacyReport.warnings).toContainEqual(expect.objectContaining({ code: 'SCENE_CAMERA_CHOICE_MISSING', path: plainPath }));
  expect(legacyReport.refusals.map(finding => finding.code)).not.toContain('SCENE_CAMERA_CHOICE_MISSING');
  cpSync(join(f.dir, 'outputs/direction'), join(f.dir, 'outputs/direction.next'), { recursive: true });
  refusesByteIdentical(f.dir, 'SCENE_CAMERA_CHOICE_MISSING', 1, () => record(now));
  const recorded = f.load();
  ((recorded.current as JsonObject).direction as JsonObject).at = CAMERA_SCENE_BINDING_SINCE;
  expect(checkProject(f.dir, recorded).refusals).toContainEqual(expect.objectContaining({
    code: 'SCENE_CAMERA_CHOICE_MISSING', path: plainPath,
  }));
}

export function checkCameraChoiceCutoff(): void {
  const { f, sourcePath } = stageCameraReport();
  const cutoff = Date.parse(CAMERA_SCENE_BINDING_SINCE);
  const args = ['write', f.dir, '--compose-scene', sourcePath];
  const sceneFile = join(f.dir, 'specs/direction/scene.json');
  const before = readFileSync(sceneFile);
  expect(sceneCommand(args, cutoff - 1).stderr).toContain('WARN SCENE_CAMERA_CHOICE_MISSING');
  expect(readFileSync(sceneFile)).toEqual(before);
  refusesByteIdentical(f.dir, 'SCENE_CAMERA_CHOICE_MISSING', 1, () => sceneCommand(args, cutoff));
  testClock.set(cutoff);
  refusesByteIdentical(f.dir, 'SCENE_CAMERA_CHOICE_MISSING', 1,
    () => directionCommand(['write', f.dir, '--file', 'evidence/intent-revised.json']));
  expect(readFileSync(sceneFile)).toEqual(before);
}
