import { expect, test } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectItems, checkProject } from '../src/check.ts';
import { INTERVIEW_PAINTING_FIRST_SINCE, optionContext, sha256 } from '../src/choices.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { freshProjectRecord } from '../src/init.ts';
import { inputCommand } from '../src/inputs.ts';
import { readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { jobHash } from '../src/job-outbox.ts';
import { obj, arr } from './fixtures.ts';
import { TEST_NOW } from './clock.ts';
import { tempDir } from './helpers.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { save, pending, request, snapshot, rejectsUnchanged, retained } from './record-publication-fixture.ts';

test('pending option-set publishes exact inputs and merges identical references in code-unit order', () => {
  const { root, path } = pending();
  expect(checkProject(root, undefined, { now: TEST_NOW, readOnly: true }).refusals).toEqual([]);
  const before = snapshot(root);
  const context = readRecordPublished(request(root), TEST_NOW);
  expect(context.subjects).toEqual([]);
  expect(Object.keys(context).sort()).toEqual(['files', 'inputs', 'label', 'parts', 'plan', 'subjects']);
  expect(context.files.map(file => file.path)).toEqual(context.files.map(file => file.path).sort());
  expect(new Set(context.files.map(file => file.path)).size).toBe(context.files.length);
  expect(context.files.map(file => file.path)).toContain(path);
  expect(context.files.map(file => file.path)).toContain('project.json');
  for (const input of context.inputs) {
    expect(context.files.filter(file => file.path === input.path)).toEqual([input]);
    expect(input.sha256).toBe(jobHash(readFileSync(join(root, input.path))));
  }
  expect(snapshot(root)).toEqual(before);
});

test.each([[-1, false], [0, true]] as const)(
  '#949: source option drafted %d ms from the cutoff uses its draft-time order through publication',
  (offset, paintingFirst) => {
    const root = realpathSync(tempDir());
    const cutoff = Date.parse(INTERVIEW_PAINTING_FIRST_SINCE);
    const drafted = cutoff + offset;
    save(root, { ...freshProjectRecord('synthetic', cutoff - 3000), owner: { language: 'en' } });
    mkdirSync(join(root, 'inputs'));
    const plate = 'inputs/plate.png';
    const painting = 'inputs/painting.png';
    for (const path of [plate, painting]) {
      writeFileSync(join(root, path), path === painting ? encodePng(1, 1, Uint8Array.of(220, 220, 220, 255)) : `synthetic ${path}`);
      inputCommand(['add', path, root, '--origin', 'synthetic', ...(path === painting ? ['--painting', '--projects-root', root] : [])], cutoff - 2000);
    }
    const bind = (path: string) => ({ path, sha256: jobHash(readFileSync(join(root, path))) });
    const expected = (paintingFirst ? [painting, plate] : [plate, painting]).map(bind);
    const set = readTemplate('example-interview-options/example-reference.json');
    set.id = 'pending-reference';
    set.drafted_at = new Date(drafted).toISOString();
    const path = 'evidence/interview/pending-reference.json';
    mkdirSync(join(root, dirname(path)), { recursive: true });
    const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
    expect(optionContext(project, 'interview', drafted, root)).toEqual({ kind: 'inputs', files: expected });

    const now = cutoff + 1000;
    set.context = { kind: 'inputs', files: [...expected].reverse() };
    writeFileSync(join(root, path), JSON.stringify(set));
    const before = readFileSync(join(root, 'project.json'));
    expect(() => interviewOptionsCommand(['reference', root, '--file', path], now))
      .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);

    set.context = { kind: 'inputs', files: expected };
    writeFileSync(join(root, path), JSON.stringify(set));
    interviewOptionsCommand(['reference', root, '--file', path], now);
    const report = checkProject(root, undefined, { now, readOnly: true, recordPublication: true });
    expect(report).toMatchObject({ stage: 'parts', effective_stage: 'parts' });
    expect(checkProject(root, undefined, { now, readOnly: true, recordPublication: true, rawStageReport: true }).effective_stage).toBe('interview');
    expect(report.refusals.map(finding => finding.code)).not.toContain('INTERVIEW_OPTIONS_STALE');
    expect(report.refusals).toContainEqual(expect.objectContaining({ code: 'INTERVIEW_INCOMPLETE', path: 'interview.framing[reference].answer' }));
    expect(report.warnings).toEqual([]);
    const publication = readRecordPublished(request(root), now);
    expect(publication.subjects).toEqual([]);
    expect(publication.files).toContainEqual(bind(path));
  },
);

test('option-set publication leaves silent questions open in the initial interview', () => {
  const { root } = pending();
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const item = collectItems(project, { collection: null }).find(item => item.id === 'assemble')!;
  item.record.guide = null;
  save(root, project);
  const report = checkProject(root, undefined, { now: TEST_NOW, readOnly: true, recordPublication: true });
  expect(report.effective_stage).toBe('parts');
  expect(report.refusals.map(({ code, path }) => ({ code, path })))
    .toContainEqual({ code: 'INTERVIEW_INCOMPLETE', path: item.path });
  expect(readRecordPublished(request(root), TEST_NOW).subjects).toEqual([]);
});

test.each(['record', 'input', 'options'])('changed %s bytes refuse without writing the record', source => {
  const { root, path } = pending();
  const input = request(root);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  const file = source === 'record' ? 'project.json' : source === 'options' ? path : project.inputs[0].path;
  writeFileSync(join(root, file), Buffer.concat([readFileSync(join(root, file)), Buffer.from(' ')]));
  rejectsUnchanged(input);
});

test.each(['question', 'set', 'phase', 'stage'])('explicit %s mismatch never infers a subject', field => {
  const { root, path } = pending(field === 'stage' ? 'plan-approved' : 'interview');
  if (field === 'stage') {
    const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
    collectItems(project, { collection: null }).find(item => item.id === 'reference')!.record.pending_options = { path, sha256: jobHash(readFileSync(join(root, path))) };
    save(root, project);
  }
  let input = request(root);
  if (field === 'question') input = { ...input, result: { kind: 'option-set', questionId: 'absent', setId: 'pending-reference' } };
  if (field === 'set') input = { ...input, result: { kind: 'option-set', questionId: 'reference', setId: 'absent' } };
  if (field === 'phase') input = { ...input, phase: 'invalid' as RecordPublicationRequest['phase'] };
  rejectsUnchanged(input, field === 'question' || field === 'phase' ? 'JOB_RECORD_INCOMPLETE' : 'JOB_RECORD_SUBJECT_INVALID');
});

test.each(['duplicate', 'conflict'])('%s input declarations refuse with unchanged record bytes', control => {
  const { root } = pending();
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  project.inputs.push({ ...project.inputs[0], ...(control === 'conflict' ? { sha256: '0'.repeat(64) } : {}) });
  save(root, project);
  rejectsUnchanged(request(root));
});

test('duplicate context declarations refuse even when the official context accepts repeated references', () => {
  const { root, path, set } = pending();
  const context = obj(set.context);
  arr(context.files).push(arr(context.files)[0]!);
  const bytes = JSON.stringify(set, null, 2) + '\n';
  writeFileSync(join(root, path), bytes);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  collectItems(project, { collection: null }).find(item => item.id === 'reference')!.record.pending_options = { path, sha256: sha256(Buffer.from(bytes)) };
  save(root, project);
  rejectsUnchanged(request(root));
});

test.each(['inventory', 'retained'] as const)('#1692 %s rejects a stale requested digest without changing the tree', phase => {
  const original = request(pending().root);
  const input = phase === 'inventory' ? original : retained(original);
  const before = snapshot(input.root);
  const code = phase === 'retained' ? 'JOB_PUBLICATION_INVALID' : 'JOB_RECORD_INCOMPLETE';
  rejectsUnchanged({ ...input, record: { ...input.record, sha256: '0'.repeat(64) } }, code);
  expect(snapshot(input.root)).toEqual(before);
});
