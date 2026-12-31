import { expect, test } from 'bun:test';
import { readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_COLLECTION_BINDING_PATH, extractInheritedAnswers, sha256Hex, verifyCollectionBinding, writeCollectionBinding,
} from '../src/collection-binding.ts';
import { validateComposeCitations, validateComposeDuration } from '../src/direction-compose.ts';
import { directionFail } from '../src/direction.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { memberFixture, saveJson } from './collection-binding-fixture.ts';
import { obj } from './fixtures.ts';

const shadow = ['constructor', '__proto__', 'toString'];
const cite = (guide: string) => ({ guide, asks: [guide], delegated: true });
const citations = { camera: cite('camera_depth'), timing: cite('post_timing'), composition: cite('post_composition') };
const bad = (why: string) => directionFail('DIRECTION_COMPOSE_SCHEMA', 'direction', why);

test.each(Object.keys(citations))('legacy citation %s must exist and identify the exact guide', key => {
  const copy: JsonObject = { ...citations };
  expect(validateComposeCitations({ citations: copy }, bad)).toBe('legacy');
  delete copy[key];
  for (const guide of [undefined, ...shadow]) {
    if (guide) copy[key] = cite(guide);
    expect(() => validateComposeCitations({ citations: copy }, bad))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_SCHEMA' }));
  }
});

test('current composition cannot be replaced by a prototype key', () => {
  for (const key of shadow) {
    expect(() => validateComposeCitations({ citations: { [key]: citations.composition } }, bad, true))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_CITATION' }));
  }
});

test('matching clocks still require positive finite seconds', () => {
  for (const take of [0, -1, NaN, Infinity]) {
    expect(() => validateComposeDuration('direction', {
      value: { canvas: { width: 1, height: 1 }, character: { offset: [0, 0] }, plates: [], order: [], idle_tracks: [] },
      take, sceneIdle: take, timing: [{ seconds: take, loop: true }],
    })).toThrow(expect.objectContaining({ code: 'DIRECTION_COMPOSE_DURATION' }));
  }
});

const read = (file: string): JsonObject => JSON.parse(readFileSync(file, 'utf8'));
const hero = { name: 'hero', project: 'members/hero/project.json' };
const registrations = {
  renamed: [{ ...hero, name: 'other' }],
  missing: [],
  duplicate: [hero, hero],
  traversal: [{ ...hero, project: 'members/hero/../other/project.json' }],
};
for (const [kind, members] of Object.entries(registrations)) {
  test(`writer refuses ${kind} registration without changing the project`, () => {
    const { collectionFile, memberRoot } = memberFixture();
    const file = join(memberRoot, 'project.json');
    const before = readFileSync(file);
    saveJson(collectionFile, { ...read(collectionFile), members });
    expect(() => writeCollectionBinding(memberRoot, { now: TEST_NOW }))
      .toThrow(expect.objectContaining({ code: 'COLLECTION_BINDING_MEMBER_MISMATCH' }));
    expect(readFileSync(file)).toEqual(before);
  });

  test(`reader rejects ${kind} registration even with matching hashes`, () => {
    const { collectionFile, memberRoot } = memberFixture();
    writeCollectionBinding(memberRoot, { now: TEST_NOW });
    saveJson(collectionFile, { ...read(collectionFile), members });
    const project = read(join(memberRoot, 'project.json'));
    const pointer = obj(project.collection_binding);
    const file = join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH);
    const binding = read(file);
    obj(binding.collection).sha256 = pointer.collection_sha256 = sha256Hex(readFileSync(collectionFile));
    saveJson(file, binding);
    pointer.sha256 = sha256Hex(readFileSync(file));
    expect(verifyCollectionBinding(memberRoot, project).finding)
      .toMatchObject({ code: 'JOB_RECORD_COLLECTION_EXTERNAL', path: 'collection_binding' });
  });
}

test('writer and reader reject symlink and traversal destinations', () => {
  const { memberRoot } = memberFixture();
  writeCollectionBinding(memberRoot, { now: TEST_NOW });
  const project = read(join(memberRoot, 'project.json'));
  symlinkSync(DEFAULT_COLLECTION_BINDING_PATH, join(memberRoot, 'alias.json'));
  for (const out of ['alias.json', 'evidence/../alias.json']) {
    expect(() => writeCollectionBinding(memberRoot, { now: TEST_NOW, out }))
      .toThrow(expect.objectContaining({ code: 'COLLECTION_BINDING_PATH_INVALID' }));
    obj(project.collection_binding).path = out;
    expect(verifyCollectionBinding(memberRoot, project).finding)
      .toMatchObject({ code: 'JOB_RECORD_COLLECTION_EXTERNAL', path: 'collection_binding.path' });
  }
});

test('matching digest cannot rescue truncated or non-object binding JSON', () => {
  const { memberRoot } = memberFixture();
  writeCollectionBinding(memberRoot, { now: TEST_NOW });
  const project = read(join(memberRoot, 'project.json'));
  for (const bytes of ['{"schema":', '[]']) {
    writeFileSync(join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH), bytes);
    obj(project.collection_binding).sha256 = sha256Hex(bytes);
    expect(verifyCollectionBinding(memberRoot, project).finding)
      .toMatchObject({ code: 'JOB_RECORD_COLLECTION_EXTERNAL', path: DEFAULT_COLLECTION_BINDING_PATH });
  }
});

test.each(shadow)('inherited and overridden %s survive JSON as own keys', id => {
  const answer = { value: 'choice' };
  const collection = { name: id, interview: { questions: [{ id, answer }] } };
  const ref = { collection: id, question: id };
  for (const basis of ['inherited', 'overridden']) {
    const project = { collection: id, interview: { framing: [{ id, answer: { basis, from: ref, overrides: ref } }] } };
    const result = extractInheritedAnswers(project, collection);
    if (!result.ok) throw Error(result.reason);
    const map = basis === 'inherited' ? result.answers : result.overridden;
    expect(JSON.stringify(map)).toBe(JSON.stringify({ [id]: answer }));
  }
});

test.each(shadow)('an extra inherited answer named %s cannot hide in the prototype', key => {
  const { memberRoot } = memberFixture();
  writeCollectionBinding(memberRoot, { now: TEST_NOW });
  const project = read(join(memberRoot, 'project.json'));
  const file = join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH);
  const binding = read(file);
  binding.inherited_answers = { ...obj(binding.inherited_answers), [key]: true };
  saveJson(file, binding);
  obj(project.collection_binding).sha256 = sha256Hex(readFileSync(file));
  expect(verifyCollectionBinding(memberRoot, project).finding)
    .toMatchObject({ code: 'JOB_RECORD_COLLECTION_EXTERNAL', path: DEFAULT_COLLECTION_BINDING_PATH });
});

test('writer preserves a dangling destination symlink', () => {
  const { memberRoot } = memberFixture();
  symlinkSync('missing.json', join(memberRoot, 'dangling.json'));
  expect(() => writeCollectionBinding(memberRoot, { now: TEST_NOW, out: 'dangling.json' }))
    .toThrow(expect.objectContaining({ code: 'COLLECTION_BINDING_PATH_INVALID' }));
  expect(readlinkSync(join(memberRoot, 'dangling.json'))).toBe('missing.json');
});
