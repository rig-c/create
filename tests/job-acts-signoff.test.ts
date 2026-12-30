import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { retainSignoffs, arr, obj } from './fixtures.ts';
import { stageIndex } from '../src/stages.ts';
import { nextProject } from '../src/next.ts';
import { agentCall } from '../src/job-acts.ts';
import { testClock } from './clock.ts';
import { acknowledgePublication, enqueuePublication, readWriterBinding } from '../src/job-outbox.ts';
import { prepareDraftIntent } from '../src/job-writer.ts';
import { openCreateJob, reconcileCreateJob } from '../src/job-host.ts';
import { assertNoPendingJobAsk } from '../src/job-close.ts';
import { readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { startJobHost } from '@rig-c/review/job-host';
import type { JsonObject } from '../src/templates.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { registerCleanup, WORDS, read, write, copy, cli, open, page, expectExit0, executePrinted } from './helpers/job-acts.ts';

registerCleanup();

function unsignedRiggingInterview(): string {
  return copy('3-rig-review', project => {
    project.stage = 'rigging-interview'; project.versions = [];
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('rigging-interview'));
    for (const step of arr(obj(project.plan).steps).map(obj).filter(step => ['bones', 'meshes', 'constraints', 'motion'].includes(String(step.id)))) {
      step.status = 'pending'; delete step.status_history;
    }
  });
}

test('#711 relayed rigging-interview signoff and draft publication share the host with a retired ask', async () => {
  const root = unsignedRiggingInterview();
  const fixture = read(root);
  const bones = arr(obj(fixture.plan).steps).map(obj).find(step => step.id === 'bones')!;
  bones.checkpoint_proposed = true;
  obj(bones.checkpoint).value = true;
  write(root, fixture);

  // Seed a persisted legacy plan publication carrying a pending signoff ask, then start the live background host on it.
  const legacySubject = { kind: 'signoff' as const, stage: 'rigging-interview' as const };
  let planPublicationId = '';
  let legacyAskId = '';
  const seedHost = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, testClock.now(), options => startJobHost({
    ...options,
    readRecordPublished: ((request: RecordPublicationRequest) => {
      const context = readRecordPublished(request, testClock.now());
      return context.plan === null ? context : { ...context, subjects: [legacySubject] };
    }) as typeof readRecordPublished,
  }), true);
  try {
    enqueuePublication(root, readWriterBinding(root)!, { kind: 'plan' });
    await reconcileCreateJob(root, async entry => {
      const requestId = randomUUID();
      const reply = await agentCall(seedHost, {
        verb: 'publish',
        requestId,
        idempotencyKey: requestId,
        expectedGeneration: 0,
        result: { kind: 'plan' },
        freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } },
      });
      expect(reply.ok).toBe(true);
      const { publication, generation } = seedHost.session.status();
      planPublicationId = publication!.publicationId;
      acknowledgePublication(entry, planPublicationId, generation, requestId, [legacySubject]);
    });
    const session = seedHost.session as unknown as {
      jobId: string;
      store: { update(jobId: string, rev: null, fn: (row: { data: { generation: number; publications: Record<string, { retained: { source: unknown } }>; asks: Record<string, unknown> } }) => { data: unknown }): unknown };
      event(data: unknown, value: object): unknown;
    };
    session.store.update(session.jobId, null, ({ data }) => {
      data.generation++;
      legacyAskId = randomUUID();
      const ask = { askId: legacyAskId, publicationId: planPublicationId, subject: legacySubject, source: data.publications[planPublicationId]!.retained.source, status: 'pending' };
      data.asks[legacyAskId] = ask;
      session.event(data, { type: 'pending', ask });
      return { data };
    });
  } finally {
    seedHost.stop();
  }

  const opening = await open(root);
  const binding = readWriterBinding(root)!;
  const descriptor = join(binding.identity.stateDir, 'job-ui', `${binding.jobId}.json`);
  const pid = () => obj(JSON.parse(readFileSync(descriptor, 'utf8'))).pid;
  const originalPid = pid();
  expect(typeof originalPid).toBe('number');
  const signoff = read(root).signoffs;
  expect(arr(signoff).map(obj).some(row => row.stage === 'plan-approved')).toBe(true);
  const draft = { kind: 'draft', id: 'next' } as const;
  await expect(assertNoPendingJobAsk(root, draft)).resolves.toBe(planPublicationId);

  const words = join(root, 'signoff-words.txt');
  writeFileSync(words, WORDS);
  expectExit0(await cli(root, ['signoff', 'rigging-interview', root, '--by', 'synthetic-owner',
    '--owner-chat', words, '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']));
  const project = read(root);
  const lapsed = structuredClone(project);
  const approval = arr(lapsed.signoffs).map(obj).at(-1)!;
  const hashes = obj(approval.step_hashes);
  hashes[Object.keys(hashes)[0]!] = '0'.repeat(64);
  write(root, lapsed);
  try {
    await expect(assertNoPendingJobAsk(root, draft)).resolves.toBe(planPublicationId);
  } finally {
    write(root, project);
  }

  expectExit0(await cli(root, ['advance', 'rigging', root]));
  const base = 'derived/drafts/next';
  cpSync(join(root, 'derived/drafts/chain'), join(root, base), { recursive: true });
  const recorded = seedRetainedDraft(['next', root, '--config', `${base}/config.json`,
    '--from', `${base}/out`, '--parts', `${base}/input`, '--json']);
  expect(recorded.exit).toBe(0);
  const draftResult = JSON.parse(recorded.stdout) as { id: string };
  expect(draftResult.id).toBe('next');
  const intent = prepareDraftIntent(root, readFileSync(join(root, 'project.json')), 'next');
  expect(intent.intent).toBeNull();
  expect(intent.deferred).toContain('no owner ask is ready');
  expect(arr(read(root).drafts).map(obj)).toContainEqual(expect.objectContaining({ id: 'next' }));
  const openedDraft = await cli(root, ['job', 'open', root, '--draft', 'next', '--reviewer', 'synthetic-owner', '--role', 'owner']);
  expectExit0(openedDraft);
  const next = await page(root, opening.url, 0);
  expect(next.head.publicationId).not.toBe(planPublicationId);
  expect(next.asks).toEqual([]);
  expect(obj(next.head.source).selector).toEqual(draft);
  expect(readWriterBinding(root)).toEqual(binding);
  expect(pid()).toBe(originalPid);
  const db = new Database(join(binding.identity.stateDir, 'jobs.sqlite'), { readonly: true });
  try {
    const row = db.query<{ status: string }, [string, string]>(
      "SELECT value ->> '$.status' AS status FROM jobs, json_each(document, '$.asks') WHERE job_id = ? AND key = ?",
    ).get(binding.jobId, legacyAskId);
    expect(row?.status).toBe('superseded');
  } finally { db.close(); }
}, testTimeoutWithChild(30_000));

test('#502 direction signoff writer is retired and a retained signoff still supports acceptance', async () => {
  testClock.set(Date.now());
  const root = copy('example-chain', project => {
    project.stage = 'direction-review';
    retainSignoffs(project, row => row.stage !== 'direction-review');
    project.advances = arr(project.advances).filter(row => obj(row).stage !== 'accepted');
  });
  const before = nextProject(root, testClock.now());
  expect(before.moves.filter(move => move.command?.includes('--plan'))).toEqual([]);
  expect(before.moves).toContainEqual(expect.objectContaining({
    field: 'versions', command: null, act: expect.stringContaining('Numbered scenes and posts are read-only.'),
  }));
  expect(before.moves.some(move => move.awaits === 'signoffs[stage=direction-review]'
    || move.command?.includes('signoff direction-review'))).toBe(false);
  const directionWords = join(root, 'direction-approval.txt');
  writeFileSync(directionWords, WORDS);
  const removed = await cli(root, ['signoff', 'direction-review', root, '--by', 'synthetic-owner',
    '--owner-chat', directionWords, '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']);
  expect(removed.exit).toBe(2);
  expect(removed.stderr).toContain('NUMBERED_WRITER_REMOVED:');
  const signature = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/historical-review/main/direction-review-v2.json'), 'utf8')) as JsonObject;
  const project = read(root);
  project.signoffs = [...arr(project.signoffs), signature];
  write(root, project);
  const advance = nextProject(root, testClock.now()).moves.find(move => move.command?.startsWith('rig-create advance accepted'))!;
  await executePrinted(root, advance.command!);
  expect(nextProject(root, testClock.now()).accepted).toBe(true);
}, testTimeoutWithChild(30_000));
