import { afterEach, expect, test } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { objects, readDirection } from '../src/direction.ts';
import { composeRunMatchesAcceptedRig, readComposeRun } from '../src/direction-compose.ts';
import type { JsonObject } from '../src/templates.ts';
import { cleanup, fixture, rejected, consumedFiles, saveRun, reseal } from './direction-compose-test-fixture.ts';

afterEach(cleanup);

const malformedRuns: [string, (run: JsonObject) => void][] = [
  ['missing scene', run => { delete run.scene; }],
  ['missing characters', run => { delete run.characters; }],
  ['missing plate', run => { delete run.plate; }],
  ['missing plates', run => { delete run.plates; }],
  ['unknown top-level field', run => { run.clock = 'not in the contract'; }],
  ['unknown scene field', run => { (run.scene as JsonObject).extra = true; }],
  ['invalid scene hash', run => { (run.scene as JsonObject).sha256 = 'bad'; }],
  ['empty scene path', run => { (run.scene as JsonObject).path = ''; }],
  ['nonobject character', run => { run.characters = [null]; }],
  ['empty characters', run => { run.characters = []; }],
  ['duplicate character', run => { (run.characters as JsonObject[]).push(structuredClone(objects(run.characters)[0]!)); }],
  ['unknown character field', run => { objects(run.characters)[0]!.extra = true; }],
  ['missing build', run => { delete objects(run.characters)[0]!.build; }],
  ['nonarray files', run => { objects(run.characters)[0]!.files = {}; }],
  ['unknown file field', run => { objects(objects(run.characters)[0]!.files)[0]!.extra = true; }],
  ['invalid file hash', run => { objects(objects(run.characters)[0]!.files)[0]!.sha256 = 'bad'; }],
  ['duplicate file', run => { const c = objects(run.characters)[0]!; (c.files as JsonObject[]).push(structuredClone(objects(c.files)[0]!)); }],
  ['unsafe file path', run => { objects(objects(run.characters)[0]!.files)[1]!.path = '../parts.json'; }],
  ['unknown consumed file', run => { objects(objects(run.characters)[0]!.files)[1]!.path = 'unrelated.json'; }],
  ['missing consumed check', run => { const c = objects(run.characters)[0]!; c.files = objects(c.files).filter(f => f.path !== 'check/check.json'); }],
  ['unknown legacy plate field', run => { run.plate = { path: 'background.png', sha256: 'a'.repeat(64), extra: true }; }],
  ['invalid legacy plate hash', run => { run.plate = { path: 'background.png', sha256: 'bad' }; }],
  ['nonarray plates', run => { run.plates = {}; }],
  ['nonobject plate', run => { run.plates = [null]; }],
  ['unknown named plate field', run => { objects(run.plates)[0]!.extra = true; }],
  ['invalid named plate hash', run => { objects(run.plates)[0]!.sha256 = 'bad'; }],
  ['missing plate name', run => { delete objects(run.plates)[0]!.name; }],
  ['duplicate plate name', run => { objects(run.plates)[1]!.name = objects(run.plates)[0]!.name!; }],
];
for (const [name, mutate] of malformedRuns) test(`DIRECTION_COMPOSE_RUN refuses ${name}`, () => {
  const f = fixture(); mutate(f.run); saveRun(f); rejected(f, 'DIRECTION_COMPOSE_RUN');
});
for (const bytes of ['not JSON', '[]', '{"spec":"rig-compose-run/1"}']) test(`DIRECTION_COMPOSE_RUN refuses incomplete producer bytes ${bytes}`, () => {
  const f = fixture(); f.put('compose-out/compose-run.json', bytes); rejected(f, 'DIRECTION_COMPOSE_RUN');
});

const rigFiles = ['parts.json', 'rig/rig.json', 'rig/motion.json', 'rig/images/body.png', 'rig/images/depth.png'];
for (const path of rigFiles) {
  test(`DIRECTION_COMPOSE_RUN_RIG refuses changed consumed ${path}`, () => {
    const f = fixture(); consumedFiles(f).find(row => row.path === path)!.sha256 = '0'.repeat(64); saveRun(f); rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
  });
  if (path.startsWith('rig/images/')) test(`direction@3 permits accepted image ${path} absent from the consumed set`, () => {
    const f = fixture(); objects(f.run.characters)[0]!.files = consumedFiles(f).filter(row => row.path !== path); saveRun(f);
    expect(f.publish().exit).toBe(0); expect(() => readDirection(f.dir, f.load(), 2)).not.toThrow();
  });
  else test(`DIRECTION_COMPOSE_RUN_RIG refuses missing consumed ${path}`, () => {
    const f = fixture(); objects(f.run.characters)[0]!.files = consumedFiles(f).filter(row => row.path !== path); saveRun(f); rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
  });
  test(`DIRECTION_COMPOSE_RUN_RIG refuses missing frozen inventory ${path}`, () => {
    const f = fixture(); const p = f.load(); const rig = objects(p.versions)[0]!;
    rig.outputs = objects(rig.outputs).filter(row => row.path !== `outputs/v1/out/${path}`); f.save(p); rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
  });
}
test('DIRECTION_COMPOSE_RUN_RIG refuses an additional consumed image', () => {
  const f = fixture(); (objects(f.run.characters)[0]!.files as JsonObject[]).push({ path: 'rig/images/extra.png', sha256: '0'.repeat(64) });
  saveRun(f); rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
});
test('direction@3 permits an extra unused image in matching frozen and sealed inventories', () => {
  const f = fixture(); const p = f.load(); const rig = objects(p.versions)[0]!; const pkg = rig.review_package as JsonObject;
  const image = f.put('outputs/v1/out/rig/images/unused.png', 'synthetic unused encoded image');
  rig.outputs = [...objects(rig.outputs), image];
  pkg.files = [...objects(pkg.files), { path: 'out/rig/images/unused.png', sha256: image.sha256! }]; reseal(f, p);
  expect(consumedFiles(f).some(row => row.path === 'rig/images/unused.png')).toBe(false);
  expect(f.publish().exit).toBe(0); expect(() => readDirection(f.dir, f.load(), 2)).not.toThrow();
});
for (const inventory of ['sealed', 'both']) test(`DIRECTION_COMPOSE_RUN_RIG refuses a consumed image absent from ${inventory} inventories`, () => {
  const f = fixture(); const p = f.load(); const rig = objects(p.versions)[0]!; const pkg = rig.review_package as JsonObject;
  pkg.files = objects(pkg.files).filter(row => row.path !== 'out/rig/images/depth.png');
  if (inventory === 'both') rig.outputs = objects(rig.outputs).filter(row => row.path !== 'outputs/v1/out/rig/images/depth.png');
  reseal(f, p); rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
});
test('DIRECTION_COMPOSE_RUN_RIG refuses differing frozen and sealed image sets even when the image is unused', () => {
  const f = fixture(); const p = f.load(); const rig = objects(p.versions)[0]!;
  rig.outputs = objects(rig.outputs).filter(row => row.path !== 'outputs/v1/out/rig/images/depth.png'); f.save(p);
  objects(f.run.characters)[0]!.files = consumedFiles(f).filter(row => row.path !== 'rig/images/depth.png'); saveRun(f);
  rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
});
test('DIRECTION_COMPOSE_RUN_RIG refuses differing frozen and sealed hashes for an unused image', () => {
  const f = fixture(); const p = f.load(); const rig = objects(p.versions)[0]!;
  objects(rig.outputs).find(row => row.path === 'outputs/v1/out/rig/images/depth.png')!.sha256 = '0'.repeat(64); f.save(p);
  objects(f.run.characters)[0]!.files = consumedFiles(f).filter(row => row.path !== 'rig/images/depth.png'); saveRun(f);
  rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
});
test('DIRECTION_COMPOSE_RUN_RIG refuses an inventory hash outside the accepted package seal', () => {
  const f = fixture(); const p = f.load(); objects(objects(p.versions)[0]!.outputs)[0]!.sha256 = '0'.repeat(64);
  consumedFiles(f).find(row => row.path === 'parts.json')!.sha256 = '0'.repeat(64); f.save(p); saveRun(f);
  rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
});
test('DIRECTION_COMPOSE_RUN_RIG refuses mandatory rig files absent from both lists', () => {
  const f = fixture(); const p = f.load(); const rig = objects(p.versions)[0]!; const pkg = rig.review_package as JsonObject;
  rig.outputs = objects(rig.outputs).filter(row => row.path !== 'outputs/v1/out/parts.json');
  pkg.files = objects(pkg.files).filter(row => row.path !== 'out/parts.json'); reseal(f, p);
  objects(f.run.characters)[0]!.files = consumedFiles(f).filter(row => row.path !== 'parts.json'); saveRun(f); rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
});
for (const field of ['from', 'outputs']) test(`DIRECTION_COMPOSE_RUN_RIG refuses absent accepted ${field}`, () => {
  const f = fixture(); const p = f.load(); const rig = objects(p.versions)[0]!;
  if (field === 'from') delete (rig.review_package as JsonObject).from; else delete rig.outputs;
  reseal(f, p); rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
});
for (const field of ['id', 'build']) test(`DIRECTION_COMPOSE_RUN_RIG refuses a character ${field} differing from the retained scene`, () => {
  const f = fixture(); objects(f.run.characters)[0]![field] = 'different'; saveRun(f); rejected(f, 'DIRECTION_COMPOSE_RUN_RIG');
});
test('direction@3 compares build bytes across paths and does not compare the consumed check hash', () => {
  const f = fixture(); consumedFiles(f).find(row => row.path === 'check/check.json')!.sha256 = 'f'.repeat(64);
  expect(existsSync(join(f.dir, 'outputs/v1/out/check/check.json'))).toBe(false);
  saveRun(f); expect(f.publish().exit).toBe(0);
  expect(() => readDirection(f.dir, f.load(), 2, true)).not.toThrow();
});
test('composeRunMatchesAcceptedRig compares every character in its binding list', () => {
  const f = fixture(); const rig = objects(f.load().versions)[0]!;
  const second = structuredClone(objects(f.run.characters)[0]!); second.id = 'other'; second.build = 'another-build';
  (f.run.characters as JsonObject[]).push(second);
  const compare = () => composeRunMatchesAcceptedRig(f.dir, readComposeRun(Buffer.from(JSON.stringify(f.run)), 'compose-run.json'),
    [{ id: 'actor', build: 'producer-build', rig }, { id: 'other', build: 'another-build', rig }], 'compose-run.json');
  expect(compare).not.toThrow();
  objects(second.files).find(row => row.path === 'rig/rig.json')!.sha256 = '0'.repeat(64);
  expect(compare).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_RUN_RIG' }));
});
test('compose run keeps an optional Parts version immediately after spec', () => {
  const { run } = fixture();
  const { spec, ...body } = run;
  const path = 'compose-run.json';
  const read = (receipt: JsonObject) => readComposeRun(Buffer.from(JSON.stringify(receipt)), path);
  const legacy = read(run);
  expect<unknown>(legacy).toEqual(run);
  expect(Object.hasOwn(legacy, 'parts_version')).toBe(false);
  const stamped = { spec: spec!, parts_version: '7.4.2', ...body };
  expect<unknown>(read(stamped)).toEqual(stamped);

  const refusal = expect.objectContaining({ code: 'DIRECTION_COMPOSE_RUN', path });
  for (const parts_version of ['', '   ', 42, null]) {
    expect(() => read({ spec: spec!, parts_version, ...body })).toThrow(refusal);
  }
  expect(() => read({ parts_version: '7.4.2', ...run })).toThrow(refusal);
  expect(() => read({ ...run, parts_version: '7.4.2' })).toThrow(refusal);
});

test('only a candidate reader may accept the no-extremes compose run profile', () => {
  const f = fixture();
  const path = 'compose-run.json';
  const refusal = expect.objectContaining({ code: 'DIRECTION_COMPOSE_RUN' });
  const { spec, ...body } = f.run;
  for (const run of [f.run, { spec, parts_version: '7.4.2', ...body }]) {
    const receipt = (profile: string) => Buffer.from(JSON.stringify({ ...run, output_profile: profile }));
    expect(readComposeRun(receipt('no-extremes'), path, undefined, 'no-extremes').output_profile).toBe('no-extremes');
    expect(() => readComposeRun(receipt('no-extremes'), path)).toThrow(refusal);
    expect(() => readComposeRun(receipt('preview'), path, undefined, 'no-extremes')).toThrow(refusal);
  }
});
for (const target of ['missing', 'changed']) test(`DIRECTION_COMPOSE_RUN_RIG reads ${target} frozen bytes at check`, () => {
  const f = fixture(); f.publish();
  if (target === 'missing') rmSync(join(f.dir, 'outputs/v1/out/rig/images/depth.png'));
  else f.put('outputs/v1/out/rig/images/depth.png', 'changed');
  expect(() => readDirection(f.dir, f.load(), 2)).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_RUN_RIG' }));
});
