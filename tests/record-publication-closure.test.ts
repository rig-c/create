import { expect, test } from 'bun:test';
import { startJobHost } from '@rig-c/review/job-host';
import { mkdirSync, readFileSync, lstatSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectItems, checkProject } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { currentJobIdentity, partsEnumerator, readPublished, readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { jobHash } from '../src/job-outbox.ts';
import { outputsHash } from '../src/signoff-target.ts';
import { obj, arr } from './fixtures.ts';
import { TEST_NOW } from './clock.ts';
import { tempDir } from './helpers.ts';
import { checkpointWorkspace } from './checkpoint-evidence-fixture.ts';
import { type JsonObject } from '../src/templates.ts';
import { save, pending, request, rejectsUnchanged, approvalFixture, retained, stageOptions } from './record-publication-fixture.ts';

test.each([true, false])('legacy-shaped post option set with package=%s publishes in both phases', packaged => {
  const input = stageOptions('post-interview', 'camera_depth', project => {
    project.scenes = [];
    if (packaged) return;
    for (const signoff of arr(project.signoffs).map(obj).filter(row => row.stage === 'rig-review')) {
      const target = obj(signoff.target);
      const index = arr(project.versions).findIndex(row => obj(row).n === target.version);
      const version = obj(arr(project.versions)[index]);
      version.pre_interview = true;
      delete version.review_package;
      delete target.review_package;
      target.outputs = { path: `versions[${index}].outputs`, sha256: outputsHash(arr(version.outputs)) };
    }
  });
  const project = JSON.parse(readFileSync(join(input.root, 'project.json'), 'utf8'));
  const set = JSON.parse(readFileSync(join(input.root, 'evidence/interview/pending-camera_depth.json'), 'utf8'));
  expect(Object.keys(set.context).sort()).toEqual(['config', 'kind', 'parts', 'rig_version', 'signoff_at']);
  const rig = project.versions.find((version: JsonObject) => version.n === set.context.rig_version);
  const prefix = `derived/review/v${rig.n}/`;
  const inventory = readRecordPublished(input, TEST_NOW);
  const copy = retained(input);
  const rows = inventory.files.filter(row => row.path.startsWith(prefix));
  expect(readRecordPublished(copy, TEST_NOW)).toEqual(inventory);
  if (!packaged) {
    expect(rig.review_package).toBeUndefined();
    expect(rows).toEqual([]);
    return;
  }
  expect(rows.map(row => row.path.slice(prefix.length))).toEqual([
    'out/check/build/run.json', 'out/check/build/skeleton.atlas', 'out/check/build/skeleton.json',
    'out/check/build/skeleton.model.json', 'out/check/build/skeleton.png',
    'out/rig/motion.json',
  ]);
  for (const row of rows) {
    expect(row.sha256).toBe(rig.review_package.files.find((file: JsonObject) => prefix + file.path === row.path).sha256);
  }
  for (const phase of [input, copy]) {
    writeFileSync(join(phase.root, rows[0]!.path), 'changed playback input');
    rejectsUnchanged(phase, phase.phase === 'inventory' ? 'JOB_RECORD_INCOMPLETE' : 'JOB_PUBLICATION_INVALID');
  }
});

// Preserve the reader's option/plan overloads while fixing its test clock.
const clockedRecordReader = ((request: RecordPublicationRequest) => readRecordPublished(request, TEST_NOW)) as typeof readRecordPublished;

const recordAsks: [string, () => RecordPublicationRequest][] = [
  ['interview question', () => request(pending().root)],
  ['plan checkpoint', () => { const fixture = checkpointWorkspace(); fixture.attach(); return { ...request(fixture.root), result: { kind: 'plan' } }; }],
  ['rigging question', () => stageOptions('rigging-interview', 'motion')],
  ...['camera_depth', 'post_timing', 'post_composition'].map(id => [id, () => stageOptions('post-interview', id)] as [string, () => RecordPublicationRequest]),
  ['initial plan signoff', () => ({ ...request(pending('plan-approved').root), result: { kind: 'plan' } })],
  ...['rigging-interview', 'post-interview'].map(stage => [stage + ' signoff', () => ({ ...request(approvalFixture(stage)), result: { kind: 'plan' as const } })] as [string, () => RecordPublicationRequest]),
];

test.each(recordAsks)('%s: every retained input refuses on tamper; excluded draft output does not affect the ask', async (_label, make) => {
  const input = make();
  const context = readRecordPublished(input, TEST_NOW);
  const copy = retained(input);
  expect(readRecordPublished(copy, TEST_NOW)).toEqual(context);
  const identity = currentJobIdentity({ root: input.root, stateDir: tempDir(), fingerprint: 'synthetic-record-closure',
    reviewer: { id: 'synthetic-owner', role: 'owner' } }, input.root);
  const host = await startJobHost({ root: input.root, stateDir: identity.stateDir, fingerprint: identity.fingerprint,
    reviewer: identity.reviewer, readerId: identity.readerId, recordReaderId: identity.readerId,
    readPublished, publicationMode: 'record-and-package',
    readRecordPublished: clockedRecordReader,
    partsEnumeratorId: identity.partsEnumeratorId, partsEnumerator });
  try {
    let sequence = 0;
    const api = async (verb: string, fields: object) => {
      const response = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${host.session.jobId}/api`, {
        method: 'POST', headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
        body: JSON.stringify({ schema: 'rig-review/job-api@3', verb, jobId: host.session.jobId,
          requestId: `request-${++sequence}`, idempotencyKey: `operation-${sequence}`,
          expectedGeneration: host.session.status().generation, ...fields }),
      }));
      return await response.json() as { ok: boolean; error?: { code: string }; value?: { publicationId: string } };
    };
    const published = await api('publish', { result: input.result,
      freeze: { kind: 'producer-held', holdId: 'synthetic-record-hold', record: input.record } });
    expect(published.ok).toBe(true);
    const publicationId = published.value!.publicationId;
    const snapshot = host.session.retainedSourceV3(publicationId);
    expect(snapshot.subjects).toEqual([]);
    expect(['plan', 'option-set']).toContain(input.result.kind);
    expect(context.subjects).toEqual([]);
  } finally { host.stop(); rmSync(identity.stateDir, { recursive: true, force: true }); }
  const project = JSON.parse(readFileSync(join(input.root, 'project.json'), 'utf8'));
  const output = obj(arr(obj(arr(project.drafts)[0]).files).find(file => String(obj(file).path).endsWith('/motion.json')));
  expect(context.files.some(file => file.path === output.path)).toBe(false);
  const path = join(input.root, String(output.path));
  const original = readFileSync(path);
  const before = checkProject(input.root, project, { now: TEST_NOW, readOnly: true, recordPublication: true });
  try {
    writeFileSync(path, Buffer.from('tampered excluded producer output'));
    expect(readRecordPublished(input, TEST_NOW)).toEqual(context);
    expect(checkProject(input.root, project, { now: TEST_NOW, readOnly: true, recordPublication: true })).toEqual(before);
    // The ordinary project boundary still detects the producer artifact's corruption.
    expect(checkProject(input.root, project, { now: TEST_NOW, readOnly: true }).refusals.some(finding => finding.code === 'DRAFT_RIG_FILE')).toBe(true);
  } finally { writeFileSync(path, original); }
}, 30000);

test('synthetic mature version outputs exceed the old retain cap but all post asks retain only decision evidence', async () => {
  const input = stageOptions('post-interview', 'camera_depth');
  const root = input.root;
  for (const questionId of ['post_timing', 'post_composition']) {
    const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
    const item = collectItems(project, { collection: null }).find(item => item.id === questionId)!;
    const set = JSON.parse(readFileSync(join(root, String(obj(obj(obj(item.raw).choice).set).path)), 'utf8'));
    set.id = `pending-${questionId}`;
    set.drafted_at = new Date(TEST_NOW - 1000).toISOString();
    set.context = optionContext(project, 'post-interview', TEST_NOW - 1000, root);
    const path = `evidence/interview/${set.id}.json`;
    writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
    interviewOptionsCommand([questionId, root, '--file', path], TEST_NOW);
  }
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  const draft = project.drafts[0];
  // Six 48 MiB frozen draft-version outputs: ordinary files, not mock byte counts.
  const large = Buffer.alloc(48 * 1024 * 1024);
  const digest = jobHash(large);
  const added: string[] = [];
  try {
    for (let version = 1; version <= 3; version++) {
      for (const name of ['demo.mp4', 'idle.png']) {
        const path = `derived/drafts/${draft.id}/out/versions/v${version}/${name}`;
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), large);
        draft.files.push({ path, sha256: digest });
        added.push(path);
      }
    }
    save(root, project);
    const whole = checkProject(root, project, { now: TEST_NOW, readOnly: true, recordReads: true });
    expect(whole.refusals).toEqual([]);
    const before = new Map(whole.reads!.map(file => [file.path, file.sha256]));
    before.set('project.json', jobHash(readFileSync(join(root, 'project.json'))));
    const size = (paths: Iterable<string>) => [...paths].reduce((sum, path) => sum + lstatSync(join(root, path)).size, 0);
    const beforeBytes = size(before.keys());
    expect(beforeBytes).toBeGreaterThan(256 * 1024 * 1024);
    const stateDir = tempDir();
    const identity = currentJobIdentity({ root, stateDir, fingerprint: 'synthetic-mature', reviewer: { id: 'synthetic-owner', role: 'owner' } }, root);
    const host = await startJobHost({ root, stateDir, fingerprint: identity.fingerprint, reviewer: identity.reviewer,
      readerId: identity.readerId, readPublished, publicationMode: 'record-and-package', recordReaderId: identity.readerId,
      readRecordPublished: clockedRecordReader, partsEnumeratorId: identity.partsEnumeratorId, partsEnumerator });
    try {
      for (const result of [
        ...['camera_depth', 'post_timing', 'post_composition'].map(questionId => ({ kind: 'option-set' as const, questionId, setId: `pending-${questionId}` })),
        { kind: 'plan' as const },
      ]) {
        const current = { ...request(root), result };
        const context = readRecordPublished(current, TEST_NOW);
        const afterBytes = size(context.files.map(file => file.path));
        expect(afterBytes).toBeLessThan(256 * 1024 * 1024);
        expect(context.files.some(file => added.includes(file.path))).toBe(false);
        expect(readRecordPublished(retained(current), TEST_NOW)).toEqual(context);
        const sequence = host.session.status().generation;
        const response = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${host.session.jobId}/api`, {
          method: 'POST', headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
          body: JSON.stringify({ schema: 'rig-review/job-api@3', verb: 'publish', jobId: host.session.jobId,
            requestId: `request-${sequence}`, idempotencyKey: `operation-${sequence}`, expectedGeneration: sequence, result,
            freeze: { kind: 'producer-held', holdId: 'synthetic-mature-hold', record: current.record } }),
        }));
        expect(await response.json()).toMatchObject({ ok: true });
        console.log(JSON.stringify({ fixture: 'synthetic-mature', ask: result.kind === 'plan' ? 'plan' : result.questionId,
          before: { files: before.size, bytes: beforeBytes }, after: { files: context.files.length, bytes: afterBytes } }));
      }
    } finally { host.stop(); rmSync(stateDir, { recursive: true, force: true }); }
  } finally { for (const path of added) rmSync(join(root, path)); }
}, 30000);

test.each([
  ['rig_type', 'RIG_TYPE_UNKNOWN', 'unknown-type'],
  ['meshes', 'BUST_EXCLUSION_UNREASONED', { bust: { excluded: true } }],
  ['turn', 'TURN_BODY_VALUE_INVALID', { mode: 'fixed', body: true }],
] as const)('record checks retain the %s answer-domain refusal %s', (id, code, value) => {
  const root = approvalFixture('post-interview');
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));
  const item = collectItems(project, { collection: null }).find(item => item.id === id)!;
  expect(item.state.state).toBe('user');
  if (item.state.state !== 'user') throw Error('synthetic answer must be user-provided');
  item.state.answer.value = value as JsonObject | string;
  save(root, project);
  const record = checkProject(root, project, { now: TEST_NOW, readOnly: true, recordPublication: true });
  const full = checkProject(root, project, { now: TEST_NOW, readOnly: true });
  expect(record.refusals.find(finding => finding.code === code)).toEqual(full.refusals.find(finding => finding.code === code));
  expect(record.refusals.map(finding => finding.code)).toContain(code);
  expect(() => readRecordPublished({ ...request(root), result: { kind: 'plan' } }, TEST_NOW))
    .toThrow(expect.objectContaining({ code: 'JOB_RECORD_INCOMPLETE' }));
});
