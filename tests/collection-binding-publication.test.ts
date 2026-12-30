import { afterAll, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkProject, loadCollection } from '../src/check.ts';
import { main } from '../src/cli.ts';
import { COLLECTION_BINDING_SPEC, DEFAULT_COLLECTION_BINDING_PATH, isLiveMemberRoot, writeCollectionBinding } from '../src/collection-binding.ts';
import { jobHash } from '../src/job-outbox.ts';
import { readRecordPublished } from '../src/job-publication.ts';
import { Refusal } from '../src/refusal.ts';
import { type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { installStrictReads, uninstallStrictReads } from './strict-reads.ts';
import { saveJson, snapshot, memberFixture, optionRequest, planRequest, copyRetainedIsolated } from './collection-binding-fixture.ts';

installStrictReads();
afterAll(uninstallStrictReads);

test('unbound member refuses JOB_RECORD_COLLECTION_EXTERNAL without mutating the member tree', () => {
  const { container, memberRoot } = memberFixture('interview');
  const before = snapshot(container);
  expect(() => readRecordPublished(optionRequest(memberRoot), TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'JOB_RECORD_COLLECTION_EXTERNAL' }),
  );
  expect(snapshot(container)).toEqual(before);
});

test('collection-binding writer binds ../../collection.json and publishes option-set and plan in inventory and isolated retained roots', () => {
  for (const stage of ['interview', 'plan-approved'] as const) {
    const { collectionFile, memberRoot } = memberFixture(stage);
    const exit = main(['collection-binding', memberRoot], TEST_NOW);
    expect(exit).toBe(0);

    const project = JSON.parse(readFileSync(join(memberRoot, 'project.json'), 'utf8')) as JsonObject;
    const pointer = obj(project.collection_binding);
    expect(pointer.path).toBe(DEFAULT_COLLECTION_BINDING_PATH);
    expect(pointer.spec).toBe(COLLECTION_BINDING_SPEC);
    expect(pointer.collection_sha256).toBe(jobHash(readFileSync(collectionFile)));
    expect(pointer.sha256).toBe(jobHash(readFileSync(join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH))));

    const bindingDoc = JSON.parse(readFileSync(join(memberRoot, DEFAULT_COLLECTION_BINDING_PATH), 'utf8')) as JsonObject;
    expect(bindingDoc.schema).toBe(COLLECTION_BINDING_SPEC);
    expect(bindingDoc.member).toBe('hero');
    expect(obj(bindingDoc.collection)).toEqual({
      name: 'harbour',
      sha256: jobHash(readFileSync(collectionFile)),
    });
    expect(Object.keys(obj(bindingDoc.inherited_answers)).sort()).toEqual(['rig_type', 'seethrough']);

    const req = stage === 'interview' ? optionRequest(memberRoot) : planRequest(memberRoot);
    const beforeInventory = snapshot(memberRoot);
    const inventory = readRecordPublished(req, TEST_NOW);
    expect(snapshot(memberRoot)).toEqual(beforeInventory);
    expect(inventory.files).toContainEqual({
      path: DEFAULT_COLLECTION_BINDING_PATH,
      sha256: String(pointer.sha256),
    });

    const retainedInput = copyRetainedIsolated(req);
    // Control: the retained root is outside `members/` and has no external `../../collection.json`.
    expect(isLiveMemberRoot(retainedInput.root)).toBe(false);
    expect(existsSync(join(dirname(dirname(retainedInput.root)), 'collection.json'))).toBe(false);

    // The live boundary still validates producer artifacts; a record snapshot validates decisions.
    expect(checkProject(memberRoot, undefined, { now: TEST_NOW, readOnly: true }).refusals).toEqual([]);
    const retainedReport = checkProject(retainedInput.root, undefined, { now: TEST_NOW, readOnly: true, recordPublication: true });
    expect(retainedReport.refusals).toEqual([]);
    const beforeRetained = snapshot(retainedInput.root);
    expect(readRecordPublished(retainedInput, TEST_NOW)).toEqual(inventory);
    expect(snapshot(retainedInput.root)).toEqual(beforeRetained);
  }
});

test('retained collection snapshot preserves inherited guide, history, and override semantics without external collection.json', () => {
  const { memberRoot } = memberFixture('plan-approved');
  writeCollectionBinding(memberRoot, { now: TEST_NOW });
  const retainedInput = copyRetainedIsolated(planRequest(memberRoot));

  expect(isLiveMemberRoot(retainedInput.root)).toBe(false);
  expect(existsSync(join(dirname(dirname(retainedInput.root)), 'collection.json'))).toBe(false);

  const boundCol = loadCollection(retainedInput.root);
  expect(boundCol).not.toBeNull();
  expect(boundCol?.name).toBe('harbour');
  const seethroughRecord = arr(obj(boundCol?.interview).waypoints)
    .map(obj)
    .find((w) => w.id === 'seethrough')!;
  expect(arr(seethroughRecord.history).length).toBe(1);

  // Override semantic check inside retained root: corrupting `overrides.collection_answer_at` in candidate
  // triggers `OVERRIDE_ANSWER_STALE` against the bound snapshot's `assemble` guide.
  const retainedProject = JSON.parse(readFileSync(join(retainedInput.root, 'project.json'), 'utf8')) as JsonObject;
  const badOverrideCandidate = structuredClone(retainedProject);
  const assembleGuide = obj(
    arr(obj(badOverrideCandidate.interview).waypoints)
      .map(obj)
      .find((w) => w.id === 'assemble')!.guide,
  );
  obj(assembleGuide.overrides).collection_answer_at = '2020-01-01T00:00:00.000Z';
  const overrideReport = checkProject(retainedInput.root, badOverrideCandidate, { now: TEST_NOW, readOnly: true, recordPublication: true });
  expect(overrideReport.refusals.map((r) => r.code)).toContain('OVERRIDE_ANSWER_STALE');
});

test('changing ../../collection.json after binding refuses JOB_RECORD_COLLECTION_EXTERNAL in both reader and check', () => {
  const { container, collectionFile, memberRoot } = memberFixture('interview');
  writeCollectionBinding(memberRoot, { now: TEST_NOW });

  // 1. Formatting / byte change in ../../collection.json
  const originalCollectionBytes = readFileSync(collectionFile);
  writeFileSync(collectionFile, Buffer.concat([originalCollectionBytes, Buffer.from('\n')]));
  const beforeMember = snapshot(memberRoot);
  expect(() => readRecordPublished(optionRequest(memberRoot), TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'JOB_RECORD_COLLECTION_EXTERNAL' }),
  );
  expect(snapshot(memberRoot)).toEqual(beforeMember);
  expect(checkProject(memberRoot, undefined, { now: TEST_NOW, readOnly: true }).refusals.map((r) => r.code)).toContain(
    'JOB_RECORD_COLLECTION_EXTERNAL',
  );

  // 2. Semantic answer change in ../../collection.json
  const collection = JSON.parse(originalCollectionBytes.toString('utf8')) as JsonObject;
  const seethrough = arr(obj(collection.interview).waypoints)
    .map(obj)
    .find((w) => w.id === 'seethrough')!;
  obj(seethrough.guide).verbatim = 'Changed collection seethrough instructions after binding.';
  saveJson(collectionFile, collection);
  expect(() => readRecordPublished(optionRequest(memberRoot), TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'JOB_RECORD_COLLECTION_EXTERNAL' }),
  );
  expect(snapshot(memberRoot)).toEqual(beforeMember);
  void container;
});

test('live members root with missing or malformed ../../collection.json does not fall back to bound snapshot', () => {
  const { collectionFile, memberRoot } = memberFixture('interview');
  writeCollectionBinding(memberRoot, { now: TEST_NOW });
  expect(isLiveMemberRoot(memberRoot)).toBe(true);

  const originalCollectionBytes = readFileSync(collectionFile);

  // Malformed external collection.json in live members root
  writeFileSync(collectionFile, '{not-valid-json\n');
  expect(loadCollection(memberRoot)).toBeNull();
  const malformedReport = checkProject(memberRoot, undefined, { now: TEST_NOW, readOnly: true });
  expect(malformedReport.refusals.map((r) => r.code)).toContain('JOB_RECORD_COLLECTION_EXTERNAL');
  expect(malformedReport.refusals.map((r) => r.code)).toContain('INHERITED_UNRESOLVED');
  expect(() => readRecordPublished(optionRequest(memberRoot), TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'JOB_RECORD_COLLECTION_EXTERNAL' }),
  );

  // Deleted external collection.json in live members root
  rmSync(collectionFile);
  expect(loadCollection(memberRoot)).toBeNull();
  const missingReport = checkProject(memberRoot, undefined, { now: TEST_NOW, readOnly: true });
  expect(missingReport.refusals.map((r) => r.code)).toContain('JOB_RECORD_COLLECTION_EXTERNAL');
  expect(missingReport.refusals.map((r) => r.code)).toContain('INHERITED_UNRESOLVED');
  expect(() => readRecordPublished(optionRequest(memberRoot), TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'JOB_RECORD_COLLECTION_EXTERNAL' }),
  );

  // Restore external collection.json -> clean again
  writeFileSync(collectionFile, originalCollectionBytes);
  expect(checkProject(memberRoot, undefined, { now: TEST_NOW, readOnly: true }).refusals).toEqual([]);
});

test('tampered or removed binding file in retained root refuses by code without mutating retained tree', () => {
  const { memberRoot } = memberFixture('interview');
  writeCollectionBinding(memberRoot, { now: TEST_NOW });
  const req = optionRequest(memberRoot);

  // 1. Tampered binding bytes in retained root -> JOB_PUBLICATION_INVALID
  const tamperedRetained = copyRetainedIsolated(req);
  const retainedBindingFile = join(tamperedRetained.root, DEFAULT_COLLECTION_BINDING_PATH);
  writeFileSync(retainedBindingFile, Buffer.concat([readFileSync(retainedBindingFile), Buffer.from(' ')]));
  const beforeTampered = snapshot(tamperedRetained.root);
  expect(() => readRecordPublished(tamperedRetained, TEST_NOW)).toThrow(
    expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }),
  );
  expect(snapshot(tamperedRetained.root)).toEqual(beforeTampered);

  // 2. Removed binding file from retained root -> JOB_RECORD_CLOSURE_INCOMPLETE
  const missingRetained = copyRetainedIsolated(req);
  rmSync(join(missingRetained.root, DEFAULT_COLLECTION_BINDING_PATH));
  const beforeMissing = snapshot(missingRetained.root);
  try {
    readRecordPublished(missingRetained, TEST_NOW);
    throw new Error('retained reader did not refuse');
  } catch (err) {
    expect(err).toBeInstanceOf(Refusal);
    expect(err).toMatchObject({
      code: 'JOB_RECORD_CLOSURE_INCOMPLETE',
      details: expect.arrayContaining([
        { code: 'JOB_RECORD_COLLECTION_EXTERNAL', path: 'collection_binding.path' },
        { code: 'INHERITED_UNRESOLVED', path: 'interview.framing[rig_type].answer' },
      ]),
    });
  }
  expect(snapshot(missingRetained.root)).toEqual(beforeMissing);
});
