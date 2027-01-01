import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { treeFiles } from '../src/current.ts';
import { recordMotion, recordPartsOrRig } from '../src/record-outputs.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { treeDigest } from './helpers.ts';
import { currentRig, motionFrom, render } from './record-motion-direction-fixture.ts';
import { CONFIG, NEXT, project, read, record, sha, write } from './record-rig-fixture.ts';
import { sceneFixture } from './scene-fixture.ts';

afterEach(() => testClock.reset());

const report = `${NEXT}/check/check.json`;
const frames = `${motionFrom}/frames.json`;
const invalidReport = (detail: string) => ({
  code: 'RECORD_REPORT_INVALID',
  message: `${report}${detail}; run rig-parts check with --out ${NEXT}/check and record again`,
});
const changed = (path: string) => ({
  code: 'RECORD_SOURCE_CHANGED',
  message: `${path}: changed after the output inventory was read; let the producer finish and record again`,
});

test.each([
  ['escaped bar name', '"bar_outcomes":{"edge":{"status":"FAIL"},"\\u0065dge":{"status":"PASS"}}', ': duplicate JSON keys'],
  ['singleton exposure', '"bar_outcomes":{},"SOURCE_EXPOSURE":{"status":["FAIL"]}', '.SOURCE_EXPOSURE.status: expected a string'],
])('#1736 record rig cannot hide a failure behind %s', (_, fields, detail) => {
  const dir = project();
  const model = sha(readFileSync(join(dir, NEXT, 'check/build/skeleton.model.json')));
  write(dir, report, `{"spec":"rig-parts-check/1","build":{"model_sha256":"${model}"},${fields}}`);
  const original = readFileSync(join(dir, 'project.json'));
  const staged = treeDigest(join(dir, NEXT));
  expect(() => record(dir)).toThrow(expect.objectContaining(invalidReport(detail)));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(original);
  expect(treeDigest(join(dir, NEXT))).toEqual(staged);
  expect(existsSync(join(dir, 'outputs/rig'))).toBe(false);
});

test('#1736 matching config bytes do not make a shadowed input reference unambiguous', () => {
  const dir = project();
  const rawConfig = readFileSync(join(dir, CONFIG), 'utf8');
  expect(rawConfig.startsWith('{')).toBe(true);
  const config = `{"requi\\u0072ements":"absent.json",${rawConfig.slice(1)}`;
  write(dir, CONFIG, config);
  const stamp = `${NEXT}/run.json`;
  const run = JSON.parse(readFileSync(join(dir, stamp), 'utf8')) as { config: { sha256: string } };
  run.config.sha256 = sha(config);
  write(dir, stamp, JSON.stringify(run));
  expect(() => record(dir)).toThrow(expect.objectContaining({
    code: 'RECORD_INPUT_CHANGED',
    message: `current.rig.built_from: ${CONFIG}: duplicate JSON keys; restore the config-named inputs, rebuild and record again`,
  }));
});

test('#1736 a project path beginning with two dots still binds the check input', () => {
  const dir = project();
  const path = '..checks/requirements.json';
  const bytes = '{}';
  write(dir, path, bytes);
  const baseline = JSON.parse(readFileSync(join(dir, report), 'utf8')) as JsonObject;
  write(dir, report, JSON.stringify({ ...baseline, requirements: { lines: {}, file: { path: `../../../${path}`, sha256: sha(bytes) } } }));
  const files = treeFiles(dir, NEXT, 'outputs/rig');
  const details = recordPartsOrRig(dir, read(dir), 'rig', NEXT, CONFIG, testClock.iso(), files, new Map(files.map(f => [f.path, f.sha256])));
  expect(details.built_from).toContainEqual({ path, sha256: sha(bytes) });
});

test('#1736 a rig check swapped after inventory cannot vouch for the original digest', () => {
  const dir = project();
  const files = treeFiles(dir, NEXT, 'outputs/rig');
  const saved = new Map(files.map(f => [f.path, f.sha256]));
  write(dir, report, readFileSync(join(dir, report), 'utf8') + '\n');
  expect(() => recordPartsOrRig(dir, read(dir), 'rig', NEXT, CONFIG, testClock.iso(), files, saved))
    .toThrow(expect.objectContaining(changed(report)));
});

const validSet = '{"animation":"idle","fps":1,"written":2}';
const frameReport = (set: string) => `{"spec":"rigc-frames/1","sets":[${set}]}`;
const syntax = "expected rigc's frames.json";
const shape = 'expected rigc-frames/1 with at least one frame set';
test.each([
  ['escaped duplicate', `{"sets":[],"s\\u0065ts":[${validSet}],"spec":"rigc-frames/1"}`, syntax],
  ['invalid UTF-8', Buffer.concat([Buffer.from('{"x":"'), Buffer.from([0xff]), Buffer.from('",' + frameReport(validSet).slice(1))]), syntax],
  ['NUL directory', frameReport('{"dir":"idle\\u0000x"}'), shape],
  ['unpaired surrogate', frameReport('{"animation":"\\ud800"}'), shape],
  ['null row', frameReport('null'), shape],
  ['overflowing fps', frameReport('{"animation":"idle","fps":1e400}'), shape],
  ['unsafe frame count', frameReport('{"animation":"idle","written":9007199254740993}'), shape],
] as const)('#1736 motion rejects %s without a plan or a render stamp', (_, bytes, detail) => {
  const f = sceneFixture();
  currentRig(f);
  write(f.dir, frames, bytes);
  const inventory = new Map([['outputs/motion/frames.json', sha(bytes)]]);
  expect(() => recordMotion(f.dir, f.load(), motionFrom, inventory, testClock.now())).toThrow(expect.objectContaining({
    code: 'RECORD_MOTION_FRAMES_INVALID', message: `${frames}: ${detail}; render into ${motionFrom} and record again`,
  }));
});

test('#1736 a singleton frame set is readable only against its own inventory', () => {
  const f = sceneFixture();
  currentRig(f);
  render(f.dir, false);
  const inventory = new Map(treeFiles(f.dir, motionFrom, 'outputs/motion').map(row => [row.path, row.sha256]));
  const readMotion = () => recordMotion(f.dir, f.load(), motionFrom, inventory, testClock.now());
  expect(readMotion().rebuild).toMatchObject({ recorded: false });
  write(f.dir, frames, frameReport(validSet));
  expect(readMotion).toThrow(expect.objectContaining(changed(frames)));
});
