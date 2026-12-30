import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { readRecordPublished } from '../src/job-publication.ts';
import { jobHash } from '../src/job-outbox.ts';
import { signoffCommand } from '../src/signoff.ts';
import { fixture, retainSignoffs, supersede, obj, arr } from './fixtures.ts';
import { TEST_NOW } from './clock.ts';
import { type JsonObject } from '../src/templates.ts';
import { save, pending, request, snapshot, rejectsUnchanged, approvalFixture } from './record-publication-fixture.ts';

test.each(['rigging-interview', 'post-interview'])('%s plan seals the current writer evidence', stage => {
  const root = approvalFixture(stage);
  const before = snapshot(root);
  const input = { ...request(root), result: { kind: 'plan' as const }, phase: 'inventory' as const };
  const context = readRecordPublished(input, TEST_NOW);
  expect(context.subjects).toEqual([]);
  if (stage === 'rigging-interview') {
    const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
    const approval = project.signoffs.find((signature: JsonObject) => signature.stage === 'parts-review' && signature.checkpoint === null);
    expect(context.files).toContainEqual(approval.structure);
    expect(context.files).toContainEqual({ path: approval.evidence.path, sha256: approval.evidence.sha256 });
  }
  expect(snapshot(root)).toEqual(before);
});

test.each(['plan-approved', 'rigging-interview', 'post-interview', 'direction-review'])(
  '#475 unchanged %s record publication is repeatable and byte-identical', stage => {
    const root = stage === 'plan-approved' ? pending(stage).root
      : stage === 'direction-review' ? realpathSync(fixture(project => {
        project.stage = stage;
        retainSignoffs(project, signature => obj(signature).stage !== stage);
        project.advances = arr(project.advances).filter(value => obj(value).stage !== 'accepted');
      }, 'example-numbered/example-project.json')) : approvalFixture(stage);
    const input = { ...request(root), result: { kind: 'plan' as const } };
    const before = snapshot(root);
    const first = readRecordPublished(input, TEST_NOW);
    expect(first.subjects).toEqual([]);
    expect(readRecordPublished(input, TEST_NOW)).toEqual(first);
    expect(snapshot(root)).toEqual(before);
  },
);


test.each(['rigging-interview', 'post-interview'])('%s pending options seal retained context evidence', stage => {
  const root = approvalFixture(stage);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  const questionId = stage === 'rigging-interview' ? 'motion' : 'camera_depth';
  const item = collectItems(project, { collection: null }).find(item => item.id === questionId)!;
  const original = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(original.path)), 'utf8'));
  set.id = 'pending-context';
  set.drafted_at = new Date(TEST_NOW - 1000).toISOString();
  set.context = optionContext(project, stage, TEST_NOW - 1000, root);
  const path = 'evidence/interview/pending-context.json';
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  interviewOptionsCommand([questionId, root, '--file', path], TEST_NOW);
  const input = { ...request(root), phase: 'inventory' as const,
    result: { kind: 'option-set' as const, questionId, setId: set.id } };
  const before = snapshot(root);
  const context = readRecordPublished(input, TEST_NOW);
  expect(context.subjects).toEqual([]);
  expect(context.files).toContainEqual({ path, sha256: jobHash(readFileSync(join(root, path))) });
  expect(snapshot(root)).toEqual(before);
  const evidence = stage === 'rigging-interview' ? set.context.structure : set.context.scene ?? set.context.config;
  writeFileSync(join(root, evidence.path), Buffer.concat([readFileSync(join(root, evidence.path)), Buffer.from(' ')]));
  rejectsUnchanged(input);
});


test('an explicitly inapplicable empty post plan stays eligible under the writer predicate', () => {
  const root = realpathSync(fixture(project => {
    project.stage = 'post-interview';
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) {
      supersede(item, 'guide', { not_applicable: true, because: 'No post work applies.', by: 'user', at: new Date(TEST_NOW - 1000).toISOString() });
    }
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(step => obj(step).phase === 'rig');
    project.signoffs = arr(project.signoffs).filter(signature => !['direction-review', 'post-interview'].includes(String(obj(signature).stage)));
  }));
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  const painting = Buffer.from('Synthetic immutable painting input');
  mkdirSync(join(root, 'inputs'), { recursive: true });
  writeFileSync(join(root, 'inputs/painting.png'), painting);
  project.inputs = [{ ...project.inputs[0], path: 'inputs/painting.png', sha256: jobHash(painting) }];
  save(root, project);
  const words = join(root, 'approval.txt');
  writeFileSync(words, 'Approve the inapplicable post answers.');
  signoffCommand(['interview', root, '--by', 'user', '--verbatim-file', words], TEST_NOW);
  const before = snapshot(root);
  const context = readRecordPublished({ ...request(root), result: { kind: 'plan' }, phase: 'inventory' }, TEST_NOW);
  expect(context.subjects).toEqual([]);
  expect(snapshot(root)).toEqual(before);
});
