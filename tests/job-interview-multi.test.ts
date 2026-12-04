import { afterEach, expect, test } from 'bun:test';
import { JOB_COMMENTS_ACT_SCHEMA, parseCommentsAct, type JobOwnerHost } from '@rig-c/review/job-host';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject, collectItems } from '../src/check.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { ingestedJobActs, jobActsText, pendingJobActs, pendingJobAsksForTarget, readHostActsAndAsks } from '../src/job-acts.ts';
import { refusePendingJobAsks } from '../src/job-close.ts';
import { listCreateJobActs, openCreateJob, openRecordPublication, publishPending, reconcileCreateJob } from '../src/job-host.ts';
import { enqueuePublication, failPublication, jobHash, jobHostStateRoot, jobPrivateRoot, pendingPublications, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { fetchReviewAct, appendWithdrawalReceipt, buildDiscardActReceipt, reviewActTransport } from '../src/review-act.ts';
import { nextProject } from '../src/next.ts';
import { seedStoredInterviewPicksAnswer } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';

const questions = ['rig_type', 'reference', 'seethrough'];
const chain = join(import.meta.dir, '../templates/example-chain');
const fixtures: { root: string; host?: JobOwnerHost; now?: number }[] = [];
const bytes = (root: string) => readFileSync(join(root, 'project.json'));
const read = (root: string) => JSON.parse(bytes(root).toString('utf8')) as JsonObject;
const item = (root: string, question: string) => collectItems(read(root), { collection: null }).find(item => item.id === question)!;
const target = (question: string) => ({ kind: 'option-set' as const, questionId: question, setId: `chain-${question}` });

afterEach(() => {
  for (const { root, host } of fixtures.splice(0)) {
    host?.stop();
    rmSync(jobPrivateRoot(root), { recursive: true, force: true });
    rmSync(jobHostStateRoot(root), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

async function open(referenceSetId?: string, publish = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-multi-interview-')));
  const fixture: (typeof fixtures)[number] = { root };
  fixtures.push(fixture);
  cpSync(join(chain, 'checkpoints/0a-interview-options'), root, { recursive: true });
  const now = Math.max(EXAMPLE_NOW, Date.now() + 60_000);
  for (const question of [...questions.slice(1), 'assemble']) {
    const path = `evidence/interview/${question}.json`;
    cpSync(join(chain, path), join(root, path));
    interviewOptionsCommand([question, root, '--file', path], now);
  }
  // Complete the unrelated fourth interview question before this three-set publication.
  const assemble = 'evidence/interview/assemble.json';
  const words = join(root, 'assemble-words.txt');
  writeFileSync(words, 'Use the synthetic assembly choice.\n');
  interviewAnswerCommand(['assemble', root, '--set', assemble, '--sha256', jobHash(readFileSync(join(root, assemble))),
    '--by', 'user', '--owner-chat', words, '--said-at', new Date(now - 1_000).toISOString(), '--relayed-by', 'synthetic-agent',
    ...selections(root, 'assemble').flatMap(pick => ['--pick', `${pick.itemId}=${pick.optionId}`])], now);
  if (referenceSetId) {
    // Plant a pre-existing binding to exercise Review's question/set identity independently of the registration writer.
    const path = 'evidence/interview/reference.json';
    const file = join(root, path);
    const set = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    const setBytes = JSON.stringify({ ...set, id: referenceSetId });
    writeFileSync(file, setBytes);
    const project = read(root);
    const reference = collectItems(project, { collection: null }).find(item => item.id === 'reference')!;
    reference.record.pending_options = { path, sha256: jobHash(Buffer.from(setBytes)) };
    writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
  }
  const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, now, undefined, true);
  fixture.host = host;
  fixture.now = now;
  if (publish) await openRecordPublication(root, host, questions, false, now);
  return { root, host, now };
}

function selections(root: string, question: string) {
  const path = join(root, `evidence/interview/${question}.json`);
  const set = JSON.parse(readFileSync(path, 'utf8')) as { asks: { id: string }[] };
  return set.asks.map(ask => ({ itemId: ask.id, optionId: 'keep', otherText: null }));
}

async function ownerPage(root: string, host: JobOwnerHost) {
  const status = host.session.status();
  const publication = status.publication!;
  const pubSource = publication.source as unknown as {
    projectHash: string;
    selection: { kind: 'option-set'; questionId: string; setId: string; sets?: { questionId: string; setId: string }[] };
    optionSets?: { questionId: string; setId: string; optionSet: { id: string; sha256: string }; optionSetFile: { path: string; sha256: string } }[];
  };
  const sets = pubSource.selection.sets ?? [{ questionId: pubSource.selection.questionId, setId: pubSource.selection.setId }];
  const subjects = sets.map(set => ({ kind: 'interview-picks' as const, questionId: set.questionId, setId: set.setId }));

  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  for (const name of readdirSync(ackDir)) {
    const ackPath = join(ackDir, name);
    const ack = JSON.parse(readFileSync(ackPath, 'utf8')) as JsonObject;
    if (ack.publicationId === publication.publicationId) {
      writeFileSync(ackPath, `${JSON.stringify({ ...ack, subjects }, null, 2)}\n`, { mode: 0o600 });
    }
  }

  const session = host.session as unknown as {
    jobId: string;
    store: {
      update(
        jobId: string,
        rev: null,
        fn: (row: {
          data: {
            generation: number;
            reviewer: { id: string; role: string };
            publications: Record<string, { publication: { source: Record<string, unknown> }; retained: { subjects: unknown[]; source: Record<string, unknown> } }>;
            asks: Record<string, { askId: string; publicationId: string; subject: { kind: string; questionId: string; setId: string }; source: Record<string, unknown>; status: string }>;
            acts: Record<string, unknown>;
          };
        }) => { data: unknown },
      ): unknown;
    };
    event(data: unknown, value: object): unknown;
    notify(): void;
  };

  const askIds = new Map<string, string>();
  session.store.update(session.jobId, null, ({ data }) => {
    const stored = data.publications[publication.publicationId]!;
    for (const subject of subjects) {
      data.generation++;
      const askId = randomUUID();
      askIds.set(subject.questionId, askId);
      const ask = {
        askId,
        publicationId: publication.publicationId,
        subject,
        source: structuredClone(stored.retained.source),
        status: 'pending',
      };
      data.asks[askId] = ask;
      session.event(data, { type: 'pending', ask: structuredClone(ask) });
    }
    return { data };
  });
  session.notify();

  const baseNow = fixtures.find(f => f.root === root)?.now ?? Math.max(EXAMPLE_NOW, Date.now());
  return async (question: string): Promise<{ ok: boolean; value?: { actId: string }; error?: { code: string } }> => {
    if (jobHash(bytes(root)) !== pubSource.projectHash) {
      return { ok: false, error: { code: 'JOB_RECORD_MOVED' } };
    }
    const askId = askIds.get(question)!;
    let actId = '';
    session.store.update(session.jobId, null, ({ data }) => {
      const stored = data.publications[publication.publicationId]!;
      const baseSource = structuredClone(stored.retained.source) as Record<string, unknown> & {
        selection: { kind: 'option-set'; questionId: string; setId: string; sets?: { questionId: string; setId: string }[] };
        optionSets?: { questionId: string; setId: string; optionSet: { id: string; sha256: string }; optionSetFile: { path: string; sha256: string } }[];
      };
      const row = baseSource.optionSets?.find(item => item.questionId === question);
      const actSource = row
        ? {
            ...baseSource,
            selection: { kind: 'option-set' as const, questionId: row.questionId, setId: row.setId, sets: baseSource.selection.sets! },
            optionSet: { id: row.optionSet.id, sha256: row.optionSet.sha256 },
            optionSetFile: { path: row.optionSetFile.path, sha256: row.optionSetFile.sha256 },
          }
        : baseSource;
      data.asks[askId]!.status = 'answered';
      actId = randomUUID();
      const act = parseCommentsAct({
        schema: JOB_COMMENTS_ACT_SCHEMA,
        actId,
        jobId: session.jobId,
        askId,
        publicationId: publication.publicationId,
        authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
        at: new Date(baseNow).toISOString(),
        kind: 'interview-picks',
        source: actSource,
        value: { questionId: question, selections: selections(root, question), note: '', comments: [] },
      });
      data.generation++;
      data.acts[actId] = act;
      session.event(data, { type: 'act', act: structuredClone(act) });
      return { data };
    });
    session.notify();
    return { ok: true, value: { actId } };
  };
}

async function fetchPicks(root: string, actId: string) {
  return (await fetchReviewAct({ ...reviewActTransport(root, actId), kind: 'interview-picks' })).bytes;
}

test('#1422 owner chat cites the exact grouped option set and retains the Review publication clock', async () => {
  const { root, host, now } = await open(undefined, false);
  const [rigType, reference, seethrough] = questions.map(questionId => {
    const path = `evidence/interview/${questionId}.json`;
    const file = readFileSync(join(root, path));
    const set = JSON.parse(file.toString('utf8')) as { id: string; drafted_at: string };
    return { row: { questionId, setId: set.id, path, sha256: jobHash(file) }, draftedAt: set.drafted_at };
  });
  await openRecordPublication(root, host, [rigType.row.questionId, reference.row.questionId], false, now);
  const { publicationId, publishedAt } = host.session.status().publication!;
  const { jobId } = host.session;
  if (!publishedAt) throw new Error('Review did not report the publication commit time');
  expect(readAcknowledgedPublication(root, jobId, publicationId)?.interview).toEqual({
    publishedAt,
    sets: [rigType.row, reference.row],
  });

  const publishedMs = Date.parse(publishedAt);
  const early = publishedMs - 1;
  expect(Date.parse(reference.draftedAt)).toBeLessThan(early);
  // Create's fixture clock can be ahead of Review's wall clock.
  const writerNow = Math.max(now, publishedMs + 1_000);
  const words = join(root, 'owner-words.txt');
  writeFileSync(words, 'Use the displayed synthetic option.\n');
  const answer = ({ questionId, path, sha256 }: typeof reference.row, saidAt: string, citedPublicationId = publicationId) =>
    interviewAnswerCommand([questionId, root, '--set', path, '--sha256', sha256, '--by', 'user',
      '--owner-chat', words, '--said-at', saidAt, '--relayed-by', 'synthetic-agent',
      '--job', jobId, '--publication', citedPublicationId,
      ...selections(root, questionId).flatMap(pick => ['--pick', `${pick.itemId}=${pick.optionId}`])], writerNow);

  const before = bytes(root);
  expect(() => answer(reference.row, new Date(early).toISOString()))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_PICK_PREDATES_PUBLICATION' }));
  expect(bytes(root)).toEqual(before);
  expect(() => answer(reference.row, publishedAt, randomUUID()))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_PUBLICATION_INVALID' }));
  expect(bytes(root)).toEqual(before);
  expect(() => answer(seethrough.row, publishedAt))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_PUBLICATION_INVALID' }));
  expect(bytes(root)).toEqual(before);

  const relays = [
    { row: reference.row, saidAt: publishedAt },
    { row: rigType.row, saidAt: new Date(publishedMs + 1).toISOString() },
  ];
  for (const { row, saidAt } of relays) answer(row, saidAt);
  for (const { row: { questionId, setId, path, sha256 }, saidAt } of relays) {
    const stored = item(root, questionId).raw as JsonObject;
    expect(stored).toMatchObject({ said_at: saidAt, at: new Date(writerNow).toISOString() });
    expect((stored.choice as JsonObject).publication).toEqual({
      job_id: jobId,
      publication_id: publicationId,
      question: questionId,
      set_id: setId,
      option_set: { path, sha256 },
      published_at: publishedAt,
    });
  }
}, 30_000);

test('#558 retires batch/from-review ingestion, seeds historical subset receipts, and republishes the remaining set against fresh project bytes', async () => {
  const sharedSetId = 'chain-rig_type';
  const { root, host, now } = await open(sharedSetId);
  const submit = await ownerPage(root, host);
  // Submit in reverse publication order so the first received act names the second set.
  const actIds = [(await submit('reference')).value!.actId, (await submit('rig_type')).value!.actId];
  const initial = await readHostActsAndAsks(host);
  expect(initial.acts.flatMap(act => act.kind === 'interview-picks' ? [[act.value.questionId, act.source.optionSet.id]] : []))
    .toEqual([['reference', sharedSetId], ['rig_type', sharedSetId]]);
  const args = ['interview-answer', '--batch', root, ...actIds.flatMap(id => ['--from-review', id])];
  const listed = pendingJobActs(read(root), initial.acts, root);
  expect(listed.map(row => [row.command, row.unavailable?.code])).toEqual([
    [null, 'SIGNOFF_FROM_REVIEW_REMOVED'],
    [null, 'SIGNOFF_FROM_REVIEW_REMOVED'],
  ]);
  expect(jobActsText({ acts: listed })).toContain('SIGNOFF_FROM_REVIEW_REMOVED');
  const fetched = new Map(await Promise.all(actIds.map(async id => [id, await fetchPicks(root, id)] as const)));
  const original = bytes(root);
  expect(() => interviewAnswerCommand(args.slice(1), now))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_FROM_REVIEW_REMOVED', exitCode: 2 }));
  expect(bytes(root)).toEqual(original);

  for (const id of actIds) {
    seedStoredInterviewPicksAnswer(root, fetched.get(id)!, { now, checkProjectHash: id === actIds[0] });
  }
  const partial = bytes(root);
  for (const id of actIds) {
    seedStoredInterviewPicksAnswer(root, fetched.get(id)!, { now });
  }
  expect(bytes(root)).toEqual(partial);
  const after = await readHostActsAndAsks(host);
  expect(ingestedJobActs(read(root), after.asks, after.acts, root).map(row => row.question)).toEqual(questions.slice(0, 2));
  expect(pendingJobActs(read(root), after.acts, root)).toEqual([]);
  expect(host.session.status().pending.map(ask => ask.subject)).toEqual([{ kind: 'interview-picks', questionId: 'seethrough', setId: 'chain-seethrough' }]);
  expect((await submit('seethrough')).error?.code).toBe('JOB_RECORD_MOVED');
  await expect(refusePendingJobAsks(root, host.session.jobId, host, { kind: 'plan' })).resolves.toBe(initial.head);
  expect(bytes(root)).toEqual(partial);

  await openRecordPublication(root, host, 'seethrough', false, now);
  const secondPublication = host.session.status().publication!;
  expect(secondPublication.publicationId).not.toBe(initial.head);
  expect(secondPublication.source.projectHash).toBe(jobHash(partial));
  const nextSubmit = await ownerPage(root, host);
  const freshId = (await nextSubmit('seethrough')).value!.actId;
  const freshBytes = await fetchPicks(root, freshId);
  const { acts } = await readHostActsAndAsks(host);
  const [only] = pendingJobActs(read(root), acts, root);
  expect(only).toMatchObject({ actId: freshId, args: null, command: null, unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' } });
  expect(() => interviewAnswerCommand(['seethrough', root, '--from-review', freshId], now))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_FROM_REVIEW_REMOVED', exitCode: 2 }));
  seedStoredInterviewPicksAnswer(root, freshBytes, { now, checkProjectHash: true });
  expect(checkProject(root, undefined, { now }).refusals).toEqual([]);
  for (const question of questions) expect(item(root, question).record.pending_options).toBeUndefined();
  expect((read(root).review_acts as JsonObject[]).map(row => row.actId)).toEqual([...actIds, freshId]);
}, 30_000);

test('#558 owner chat records its own set while a finalized stale act stays visible and blocks refresh', async () => {
  const { root, host, now } = await open();
  const submit = await ownerPage(root, host);
  const finalized = (await submit('rig_type')).value!.actId;
  const finalizeBytes = await fetchPicks(root, finalized);
  const binding = item(root, 'reference').record.pending_options as JsonObject;
  const words = join(root, 'owner-words.txt');
  writeFileSync(words, 'Use the retained synthetic reference choice.\n');
  interviewAnswerCommand(['reference', root, '--set', String(binding.path), '--sha256', String(binding.sha256),
    '--by', 'user', '--pick', 'reference=keep', '--owner-chat', words, '--said-at', new Date(now - 1_000).toISOString(), '--relayed-by', 'synthetic-agent'], now);
  const view = await readHostActsAndAsks(host);
  expect(pendingJobActs(read(root), view.acts, root).map(row => row.actId)).toEqual([finalized]);
  const before = bytes(root);
  expect(() => interviewAnswerCommand(['rig_type', root, '--from-review', finalized], now))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_FROM_REVIEW_REMOVED', exitCode: 2 }));
  expect(() => seedStoredInterviewPicksAnswer(root, finalizeBytes, { now, checkProjectHash: true }))
    .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_SOURCE_STALE' }));
  expect(bytes(root)).toEqual(before);
  await expect(refusePendingJobAsks(root, host.session.jobId, host, target('seethrough')))
    .rejects.toMatchObject({ code: 'JOB_ASK_PENDING' });
  // Only the finalized act can hold a target. The two unanswered asks are historical.
  expect(pendingJobAsksForTarget(read(root), view.asks, view.acts, root, { kind: 'plan' }).map(row => row.label))
    .toEqual(['interview-picks rig_type/chain-rig_type']);
  expect(bytes(root)).toEqual(before);
}, 30_000);

test('#785 staleInterviewAct accepts a withdraw-act discard receipt and still reports a changed record as stale', async () => {
  const { root, host, now } = await open();
  const submit = await ownerPage(root, host);
  const first = (await submit('rig_type')).value!.actId;
  const second = (await submit('reference')).value!.actId;
  const file = join(root, 'project.json');
  const receipt = buildDiscardActReceipt(host.session.jobId, first, {
    by: 'user',
    at: new Date(now).toISOString(),
    source: 'owner chat, relayed',
    owner_words: 'Withdraw the first synthetic interview pick.\n',
    said_at: new Date(now - 1_000).toISOString(),
    relayed_by: 'synthetic-agent',
  });
  const afterWithdraw = Buffer.from(appendWithdrawalReceipt(bytes(root), receipt));
  writeFileSync(file, afterWithdraw);

  const view = await readHostActsAndAsks(host);
  const start = async () => ({ ...host, reused: true, stop: () => {} }) as JobOwnerHost;
  const listed = await listCreateJobActs(root, start);
  expect(listed.acts.map(row => row.actId)).toEqual([second]);
  expect(jobActsText(listed)).not.toContain('--discard-acts');
  expect(JSON.stringify(nextProject(root, now))).not.toContain('--discard-acts');
  expect(pendingJobAsksForTarget(read(root), view.asks, view.acts, root, target('seethrough'), afterWithdraw).some(row => row.staleInterviewActId)).toBe(false);
  await expect(refusePendingJobAsks(root, host.session.jobId, host, target('seethrough'))).rejects.toMatchObject({
    code: 'JOB_ASK_PENDING',
    message: expect.stringContaining('inspect the finalized acts'),
  });
  expect(bytes(root)).toEqual(afterWithdraw);

  // Negative control: a truly changed record is still reported stale.
  const changed = Buffer.concat([afterWithdraw, Buffer.from(' ')]);
  writeFileSync(file, changed);
  const pending = pendingJobAsksForTarget(read(root), view.asks, view.acts, root, target('seethrough'), changed);
  expect(pending.flatMap(row => row.staleInterviewActId ? [row.staleInterviewActId] : [])).toEqual([second]);
  const refusal = refusePendingJobAsks(root, host.session.jobId, host, target('seethrough'));
  await expect(refusal).rejects.toMatchObject({
    code: 'JOB_ASK_PENDING',
    message: expect.stringContaining(`rig-create job withdraw-act ${second} ${root} --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>`),
  });
  await expect(refusal).rejects.toMatchObject({ message: expect.not.stringContaining('job close --discard-acts') });
  expect(bytes(root)).toEqual(changed);
}, 30_000);

test('#807 multiple stale interview acts still name the batch close remedy', async () => {
  const { root, host } = await open();
  const submit = await ownerPage(root, host);
  expect((await submit('rig_type')).ok).toBe(true);
  expect((await submit('reference')).ok).toBe(true);
  writeFileSync(join(root, 'project.json'), Buffer.concat([bytes(root), Buffer.from(' ')]));

  const refusal = refusePendingJobAsks(root, host.session.jobId, host, target('seethrough'));
  await expect(refusal).rejects.toMatchObject({
    code: 'JOB_ASK_PENDING',
    message: expect.stringContaining('job close --discard-acts <reason> --by agent'),
  });
  await expect(refusal).rejects.toMatchObject({ message: expect.not.stringContaining('job withdraw-act') });
}, 30_000);

test('#558 job acts surfaces retired interview-picks acts with SIGNOFF_FROM_REVIEW_REMOVED and owner-chat remedy', async () => {
  const { root, host, now } = await open();
  const submit = await ownerPage(root, host);
  // Reuse the in-process host for the strict attach; the fixture stops it.
  const start = async () => ({ ...host, reused: true, stop: () => {} }) as JobOwnerHost;
  const first = (await submit('rig_type')).value!.actId;
  const partial = await listCreateJobActs(root, start);
  expect(partial.acts.map(row => [row.actId, row.command, row.unavailable?.code])).toEqual([
    [first, null, 'SIGNOFF_FROM_REVIEW_REMOVED'],
  ]);
  expect(jobActsText(partial)).toContain('SIGNOFF_FROM_REVIEW_REMOVED:');
  expect(jobActsText(partial)).toContain('--owner-chat');
  const second = (await submit('reference')).value!.actId;
  const third = (await submit('seethrough')).value!.actId;
  const complete = await listCreateJobActs(root, start);
  expect(complete.acts.map(row => [row.actId, row.args, row.unavailable?.code])).toEqual([
    [first, null, 'SIGNOFF_FROM_REVIEW_REMOVED'],
    [second, null, 'SIGNOFF_FROM_REVIEW_REMOVED'],
    [third, null, 'SIGNOFF_FROM_REVIEW_REMOVED'],
  ]);
  const fetched = new Map(await Promise.all([first, second, third].map(async id => [id, await fetchPicks(root, id)] as const)));
  for (const id of [first, second, third]) {
    seedStoredInterviewPicksAnswer(root, fetched.get(id)!, { now });
  }
  expect(checkProject(root, undefined, { now }).refusals).toEqual([]);
  for (const question of questions) expect(item(root, question).record.pending_options).toBeUndefined();
}, 30_000);

test('#558 JOB_GENERATION_STALE drops the retained generation, and the next reconcile re-scans the asks and publishes', async () => {
  const { root, host } = await open(undefined, false);
  const binding = readWriterBinding(root)!;
  const sets = questions.map(questionId => ({ questionId, setId: `chain-${questionId}` }));
  const pending = enqueuePublication(root, binding, { kind: 'option-set', ...sets[0]!, sets });
  pending.generation = host.session.status().generation;
  failPublication(root, pending, pending.failure);
  const publishes: { expectedGeneration: number }[] = [];
  let stale = true;
  const start = async () => ({ ...host, reused: true, stop: () => {}, ports: { ...host.ports, async handleJobApi(request: Request) {
    const body = await request.clone().json() as { verb: string; schema: string; expectedGeneration: number };
    if (body.verb === 'publish') {
      publishes.push({ expectedGeneration: body.expectedGeneration });
      if (stale) return Response.json({ schema: body.schema, ok: false, error: { code: 'JOB_GENERATION_STALE' } });
    }
    return host.ports.handleJobApi(request);
  } } }) as JobOwnerHost;
  const publish = (entry: Parameters<typeof publishPending>[0]) => publishPending(entry, undefined, undefined, start);
  const before = bytes(root);

  const refused = await reconcileCreateJob(root, publish).then(() => null, (error: unknown) => error);
  expect(refused).toMatchObject({ code: 'JOB_PUBLISH_PENDING' });
  expect((refused as Error).message).toContain('JOB_GENERATION_STALE');
  const [retained] = pendingPublications(root);
  expect(retained!.failure).toMatchObject({ code: 'JOB_GENERATION_STALE' });
  expect(retained!.generation).toBeUndefined();
  expect(bytes(root)).toEqual(before);

  stale = false;
  expect(await reconcileCreateJob(root, publish)).toBe(1);
  expect(pendingPublications(root)).toEqual([]);
  expect(publishes).toHaveLength(2);
  expect(host.session.status().pending).toEqual([]);
  expect(bytes(root)).toEqual(before);
}, 30_000);
