import { expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems, checkProject } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { loadedPartsIdentity, readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { obj } from './fixtures.ts';
import { TEST_NOW } from './clock.ts';
import { save, pending, request, snapshot, rejectsUnchanged, retained } from './record-publication-fixture.ts';

test('the measured #277 case: the retained phase equals the inventory phase with 0 refusals', () => {
  const { root } = pending();
  const inventory = readRecordPublished(request(root), TEST_NOW);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  const paths = inventory.files.map(file => file.path);
  // Historical choices are decision evidence; the producer receipt is not part of this ask.
  for (const item of collectItems(project, { collection: null })) {
    if (item.state.state === 'user' || item.state.state === 'delegated') {
      const choice = item.state.answer.choice;
      if (choice && typeof choice === 'object' && !Array.isArray(choice)) expect(paths).toContain(String(obj(choice.set).path));
    }
  }
  const input = retained(request(root));
  expect(checkProject(input.root, undefined, { now: TEST_NOW, readOnly: true, recordPublication: true }).refusals).toEqual([]);
  const before = snapshot(input.root);
  expect(readRecordPublished(input, TEST_NOW)).toEqual(inventory);
  expect(snapshot(input.root)).toEqual(before);
});

test('a sealed-closure file removed from the retained root refuses JOB_RECORD_CLOSURE_INCOMPLETE by code and path', () => {
  const { root } = pending();
  const input = retained(request(root));
  const project = JSON.parse(readFileSync(join(input.root, 'project.json'), 'utf8'));
  const historical = collectItems(project, { collection: null }).find(item => item.id === 'rig_type')!;
  rmSync(join(input.root, String(obj(obj(obj(historical.raw).choice).set).path)));
  const before = snapshot(input.root);
  rejectsUnchanged(input, 'JOB_RECORD_CLOSURE_INCOMPLETE');
  try {
    readRecordPublished(input, TEST_NOW);
    throw Error('retained reader did not refuse');
  } catch (error) {
    expect(error).toMatchObject({ code: 'JOB_RECORD_CLOSURE_INCOMPLETE',
      details: [{ code: 'INTERVIEW_OPTIONS_FILE', path: 'interview.framing[rig_type].answer' }] });
  }
  expect(snapshot(input.root)).toEqual(before);
});

test.each(['inventory', 'retained'] as const)('%s: a question whose pick is recorded refuses JOB_RECORD_SUBJECT_INVALID', phase => {
  const { root } = pending();
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  delete collectItems(project, { collection: null }).find(item => item.id === 'reference')!.record.pending_options;
  save(root, project);
  rejectsUnchanged({ ...request(root), phase, ...(phase === 'retained' ? { parts: loadedPartsIdentity(root, 'host') } : {}) }, 'JOB_RECORD_SUBJECT_INVALID');
});

test('tampered retained seals fail mechanically before the incomplete retained check', () => {
  const { root } = pending();
  const input = retained(request(root));
  const inventory = readRecordPublished(request(root), TEST_NOW);
  const file = join(input.root, inventory.inputs[0]!.path);
  writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from(' ')]));
  const before = snapshot(input.root);
  rejectsUnchanged(input, 'JOB_PUBLICATION_INVALID');
  expect(snapshot(input.root)).toEqual(before);
});

test('inventory and retained contexts agree when all check dependencies are sealed', () => {
  const { root, set } = pending();
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  for (const item of collectItems(project, { collection: null })) {
    if (item.state.state !== 'user' && item.state.state !== 'delegated') continue;
    const choice = item.state.answer.choice;
    if (!choice || typeof choice !== 'object' || Array.isArray(choice)) continue;
    const binding = obj(choice.set);
    project.inputs.push({ ...project.inputs[0], path: binding.path, sha256: binding.sha256, bytes: readFileSync(join(root, String(binding.path))).length });
  }
  for (const receipt of project.review_acts ?? []) {
    if (receipt.schema !== 'rig-create/parts-verdict-cli@1') continue;
    const binding = obj(receipt.evidence);
    project.inputs.push({ ...project.inputs[0], path: binding.path, sha256: binding.sha256, bytes: readFileSync(join(root, String(binding.path))).length });
  }
  save(root, project);
  set.id = 'complete-pending';
  set.context = optionContext(project, 'interview', TEST_NOW - 1000, root);
  const path = 'evidence/interview/complete-pending.json';
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  interviewOptionsCommand(['reference', root, '--file', path], TEST_NOW);
  const input: RecordPublicationRequest = { ...request(root), result: { kind: 'option-set', questionId: 'reference', setId: String(set.id) } };
  const inventory = readRecordPublished(input, TEST_NOW);
  expect(inventory.plan).toBeNull();
  const copy = retained(input);
  const before = snapshot(copy.root);
  expect(readRecordPublished(copy, TEST_NOW)).toEqual(inventory);
  expect(snapshot(copy.root)).toEqual(before);
});

test('input order stays in project order while unique file rows remain sorted', () => {
  const { root, set } = pending();
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  project.inputs.reverse();
  save(root, project);
  set.context = optionContext(project, 'interview', TEST_NOW - 1000, root);
  set.id = 'input-order';
  const orderedPath = 'evidence/interview/input-order.json';
  writeFileSync(join(root, orderedPath), JSON.stringify(set, null, 2) + '\n');
  interviewOptionsCommand(['reference', root, '--file', orderedPath], TEST_NOW);
  const context = readRecordPublished({ ...request(root), result: { kind: 'option-set', questionId: 'reference', setId: set.id as string } }, TEST_NOW);
  expect(context.inputs).toEqual(project.inputs.map(({ path, sha256 }: { path: string; sha256: string }) => ({ path, sha256 })));
  expect(context.files.map(file => file.path)).toEqual(context.files.map(file => file.path).sort());
  expect(new Set(context.files.map(file => file.path)).size).toBe(context.files.length);
  expect(context.subjects).toEqual([]);
});
