import { stepHash } from '../src/step-hash.ts';
import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { startJobHost } from '@rig-c/review/job-host';
import { openCreateJob, openRecordPublication, publishPending, requestedRecordResult } from '../src/job-host.ts';
import { enqueuePublication, jobHash, pendingPublications, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { loadedPartsIdentity, partsEnumerator, readPublished, readRecordPublished } from '../src/job-publication.ts';
import { checkProject, collectItems } from '../src/check.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { registerCleanup, roots, hosts, bound } from './helpers/job-publication.ts';

registerCleanup();

function stageQuestions(extra: readonly string[] = []) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-stage-questions-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/0a-interview-options'), root, { recursive: true });
  const first = 'evidence/interview/rig_type.json';
  const template = JSON.parse(readFileSync(join(root, first), 'utf8'));
  const paths = [first];
  for (const question of extra) {
    const path = `evidence/interview/${question}.json`;
    const ids = question === 'seethrough' ? ['layers', 'resolution', 'head_crop', 'seed'] : [question];
    const bundled = ids.length > 1;
    const set = { ...template, id: `chain-${question}`, question,
      assembly: { rule: bundled ? 'concat' : 'single' },
      asks: ids.map(id => ({ ...template.asks[0], id,
        options: template.asks[0].options.map((option: JsonObject) => bundled && option.kind === 'value'
          ? { ...option, fragment: [option.fragment] }
          : option) })) };
    writeFileSync(join(root, path), JSON.stringify(set));
    interviewOptionsCommand([question, root, '--file', path], EXAMPLE_NOW);
    paths.push(path);
  }
  return { root, paths, file: join(root, 'project.json') };
}

test('public job open rejects --plan before reading the project', () => {
  const root = mkdtempSync(join(tmpdir(), 'create-job-retired-plan-'));
  roots.push(root);
  const cli = join(import.meta.dir, '../src/cli.ts');
  const result = Bun.spawnSync([process.execPath, ...jobRuntimeExecArgv(), cli,
    'job', 'open', root, '--reviewer', 'reviewer', '--role', 'owner', '--plan'], { stdout: 'pipe', stderr: 'pipe' });
  expect(result.exitCode).toBe(2);
  expect(result.stdout.toString()).toBe('');
  expect(result.stderr.toString()).toContain('JOB_BINDING_INVALID:');
  expect(result.stderr.toString()).toContain('job open --plan was removed');
  expect(readdirSync(root)).toEqual([]);
});

test('retained plan publication still resolves its sealed step bindings', () => {
  const root = join(import.meta.dir, '../templates/example-current');
  const bytes = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(bytes.toString('utf8')) as { plan: { steps: JsonObject[] } };
  const request = { root, record: { path: 'project.json' as const, sha256: jobHash(bytes) }, result: { kind: 'plan' as const } };
  const inventory = readRecordPublished({ ...request, phase: 'inventory' }, EXAMPLE_NOW);
  const retained = readRecordPublished({ ...request, phase: 'retained', parts: inventory.parts }, EXAMPLE_NOW);
  expect(retained).toEqual(inventory);
  expect(retained.plan.steps).toEqual(project.plan.steps.map(step => ({ id: String(step.id), hash: stepHash(step) })));
  expect(retained.subjects).toEqual([]);
});

test('#558 a single pending set keeps the singular result and reader bytes', () => {
  const { root, file, paths } = stageQuestions();
  const bytes = readFileSync(file);
  const result = requestedRecordResult(root, true, false, EXAMPLE_NOW);
  const singular = '{"kind":"option-set","questionId":"rig_type","setId":"chain-rig_type"}';
  expect(JSON.stringify(result)).toBe(singular);
  expect(JSON.stringify(requestedRecordResult(root, 'rig_type', false, EXAMPLE_NOW))).toBe(singular);
  if (!result || result.kind !== 'option-set') throw Error('missing option-set result');
  const record = { path: 'project.json' as const, sha256: jobHash(bytes) };
  const inputs = [{ path: 'inputs/painting.png', sha256: jobHash(readFileSync(join(root, 'inputs/painting.png'))) }];
  const expected = { label: 'option-set rig_type / chain-rig_type', parts: loadedPartsIdentity(root, 'project'),
    inputs, files: [{ path: paths[0]!, sha256: jobHash(readFileSync(join(root, paths[0]!))) }, ...inputs, record], plan: null,
    subjects: [] };
  expect(JSON.stringify(readRecordPublished({ root, record, result, phase: 'inventory' }, EXAMPLE_NOW))).toBe(JSON.stringify(expected));
  expect(readFileSync(file)).toEqual(bytes);
});

test('#558 selects by effective stage or explicit order and rejects repetition before writing', () => {
  const { root, file } = stageQuestions(['reference']);
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'paused';
  project.signoffs = [...(project.signoffs as JsonObject[]),
    { stage: 'paused', checkpoint: null, by: 'reviewer', at: new Date(EXAMPLE_NOW).toISOString(), verbatim: 'Pause the synthetic interview.' }];
  writeFileSync(file, JSON.stringify(project));
  const bytes = readFileSync(file);
  expect(checkProject(root, project, { now: EXAMPLE_NOW, readOnly: true, rawStageReport: true }).effective_stage).toBe('interview');
  const rigType = { questionId: 'rig_type', setId: 'chain-rig_type' };
  const reference = { questionId: 'reference', setId: 'chain-reference' };
  expect(requestedRecordResult(root, true, false, EXAMPLE_NOW))
    .toEqual({ kind: 'option-set', ...rigType, sets: [rigType, reference] });
  expect(requestedRecordResult(root, ['reference', 'rig_type'], false, EXAMPLE_NOW))
    .toEqual({ kind: 'option-set', ...reference, sets: [reference, rigType] });
  const outcome = Bun.spawnSync([process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, '../src/cli.ts'),
    'job', 'open', root, '--reviewer', 'reviewer', '--role', 'owner', '--question', 'rig_type', '--question', 'rig_type'],
  { stdout: 'pipe', stderr: 'pipe' });
  expect(outcome.exitCode).toBe(1);
  expect(outcome.stderr.toString().split(':')[0]).toBe('JOB_OPTION_SET_DUPLICATE');
  expect(readWriterBinding(root)).toBeNull();
  expect(readFileSync(file)).toEqual(bytes);
}, 15_000);

test('#558 a three-set publication seals each binding and refreshes the remaining ask', async () => {
  const { root, file, paths } = stageQuestions(['reference', 'seethrough']);
  const host = await openCreateJob(root, { id: 'reviewer', role: 'owner' }, EXAMPLE_NOW, undefined, true);
  hosts.push(host);
  const bytes = readFileSync(file);
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  const sets = ['rig_type', 'reference', 'seethrough'].map(questionId => ({ questionId, setId: `chain-${questionId}` }));
  const items = collectItems(project, { collection: null });
  const files = sets.map(({ questionId }, index) => {
    const path = paths[index]!;
    const binding = { path, sha256: jobHash(readFileSync(join(root, path))) };
    expect(items.find(item => item.id === questionId)?.record.pending_options).toEqual(binding);
    return binding;
  });
  await openRecordPublication(root, host, true, false, EXAMPLE_NOW);
  const status = host.session.status();
  const publication = status.publication!;
  expect(status.pending).toEqual([]);
  expect(publication.source).toMatchObject({
    projectHash: jobHash(bytes),
    selection: { kind: 'option-set', ...sets[0], sets },
    subjects: [],
    optionSets: sets.map(({ questionId, setId }, index) => ({
      questionId, setId, optionSet: { id: setId, sha256: files[index]!.sha256 }, optionSetFile: files[index],
    })),
  });
  const source = publication.source;
  if (!('files' in source)) throw Error('expected a record publication with sealed files');
  for (const file of files) expect(source.files).toContainEqual(file);
  expect(pendingPublications(root)).toEqual([]);
  expect(readFileSync(file)).toEqual(bytes);
  await openRecordPublication(root, host, ['rig_type', 'reference', 'seethrough'], false, EXAMPLE_NOW);
  expect(host.session.status()).toEqual(status);

  const words = join(root, 'owner-answer.txt');
  writeFileSync(words, 'Use the kept choices for the rig type and reference.');
  for (const [index, { questionId }] of sets.slice(0, 2).entries()) {
    interviewAnswerCommand([questionId, root, '--set', files[index]!.path, '--sha256', files[index]!.sha256,
      '--pick', `${questionId}=keep`, '--by', 'reviewer', '--owner-chat', words,
      '--said-at', new Date(EXAMPLE_NOW).toISOString(), '--relayed-by', 'agent'], EXAMPLE_NOW);
  }
  const partiallyAnswered = readFileSync(file);
  await openRecordPublication(root, host, true, false, EXAMPLE_NOW);
  const refreshed = host.session.status();
  expect(refreshed.publication?.publicationId).not.toBe(publication.publicationId);
  expect(refreshed.publication?.source.projectHash).toBe(jobHash(partiallyAnswered));
  expect(refreshed.pending).toEqual([]);
  expect(JSON.stringify(readAcknowledgedPublication(root, host.session.jobId, refreshed.publication!.publicationId)!.result))
    .toBe('{"kind":"option-set","questionId":"seethrough","setId":"chain-seethrough"}');
  expect(readFileSync(file)).toEqual(partiallyAnswered);
}, 15_000);

test('Review carries completed scene-answer diagnostics on publication and refuses invalid editable pending_options with JOB_RECORD_INCOMPLETE', async () => {
  const { root, host } = await bound();
  const options = { schema: 'rig-create/interview-options@1', id: 'scene-options', question: 'post_timing', stage: 'post-interview',
    drafted_by: 'agent', drafted_at: '2026-11-06T00:00:00Z', context: { kind: 'scene' }, assembly: { rule: 'single' },
    asks: [{ id: 'timing', prompt: 'Choose timing', options: [
      { id: 'first', kind: 'value', label: 'First', effect: 'First timing', recommended: true, reason: 'Simple', fragment: 1 },
      { id: 'second', kind: 'value', label: 'Second', effect: 'Second timing', recommended: false, fragment: 2 },
      { id: 'other', kind: 'other', label: 'Other', effect: 'Describe timing', recommended: false },
      { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Delegate timing', recommended: false },
    ] }] };
  const optionBytes = Buffer.from(JSON.stringify(options));
  const setRef = { path: 'scene-options.json', sha256: jobHash(optionBytes) };
  writeFileSync(join(root, 'scene-options.json'), optionBytes);
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  project.interview = { post: { items: [{ id: 'post_timing', guide: { at: '2026-11-07T00:00:00Z',
    choice: { spec: 'rig-create/interview-choice@1', set: setRef } } }] } };
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const entry = enqueuePublication(root, readWriterBinding(root)!, { path: 'review-live-v1.json', selector: { kind: 'rig', version: 1 } });
  await publishPending(entry);
  const status = host.session.status();
  const acknowledged = readAcknowledgedPublication(root, host.session.jobId, status.publication!.publicationId)!;
  expect(status.publication?.generation).toBe(1);
  expect(status.generation).toBe(1 + acknowledged.subjects!.length);
  expect(status.publication?.source).toMatchObject({
    projectHash: entry.recordHash,
    selector: { kind: 'rig', version: 1 },
  });
  expect(status.publication?.interview).toMatchObject({
    schema: 'rig-review/job-interview@1',
    project: { path: 'project.json', sha256: entry.recordHash },
    records: [{
      questionId: 'post_timing',
      record: 'interview.post.items[0].guide',
      setId: 'scene-options',
      ref: setRef,
      observedSet: setRef,
      timeKind: 'answer',
      at: '2026-11-07T00:00:00Z',
    }],
    diagnostics: [{
      record: 'interview.post.items[0].guide',
      at: '2026-11-07T00:00:00Z',
      code: 'INTERVIEW_OPTIONS_STALE',
      severity: 'error',
    }],
  });

  const generationBeforeInvalid = status.generation;
  project.interview = { post: { items: [{ id: 'post_timing', pending_options: setRef }] } };
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  writeFileSync(join(root, setRef.path), Buffer.concat([optionBytes, Buffer.from('\n')]));
  const invalidEntry = enqueuePublication(root, readWriterBinding(root)!, { path: 'review-live-v1.json', selector: { kind: 'rig', version: 1 } });
  await expect(publishPending(invalidEntry)).rejects.toMatchObject({ code: 'JOB_RECORD_INCOMPLETE' });
  expect(host.session.status().generation).toBe(generationBeforeInvalid);
});

test.each(['drop', 'reorder', 'version'])('review refuses the C4 %s control', async control => {
  const { entry, host } = await bound();
  // The valid two-row fixture makes positional reordering observable.
  const corrupt: typeof readPublished = async input => {
    const context = await readPublished(input);
    const identity = context.parts!;
    const images = [...identity.images];
    if (control === 'drop') images.pop();
    if (control === 'reorder') images.reverse();
    return { ...context, parts: { ...identity, images, enumeratorVersion: control === 'version' ? '4.0.0' : identity.enumeratorVersion } };
  };
  host.stop();
  const corruptedHost = await startJobHost({ ...entry.identity, readPublished: corrupt, readRecordPublished, partsEnumerator,
    installWriterBinding: () => {} });
  hosts.push(corruptedHost);
  const response = await corruptedHost.ports.handleJobApi(new Request(`${corruptedHost.origin}/jobs/${entry.jobId}/api`, {
    method: 'POST', headers: { authorization: `Bearer ${corruptedHost.session.hostCredentials().agent}`, 'content-type': 'application/json' },
    body: JSON.stringify({ schema: entry.identity.apiSchema, verb: 'publish', jobId: entry.jobId, requestId: entry.id,
      idempotencyKey: entry.id, expectedGeneration: 0, result: entry.result,
      freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } } }),
  }));
  const result = await response.json() as { ok: boolean; error: { code: string; detail: string } };
  expect(result.ok).toBe(false);
  expect(result.error.code).toBe(control === 'version' ? 'JOB_SOURCE_UNRETAINABLE' : 'JOB_SOURCE_MISMATCH');
  expect(corruptedHost.session.status().generation).toBe(0);
});
