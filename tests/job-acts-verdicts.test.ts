import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, retainSignoffs, arr, obj } from './fixtures.ts';
import { stageIndex } from '../src/stages.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from '../src/numbered-retirement.ts';
import { agentCall, pendingJobActs, pendingJobAsksForTarget, shellWord, type PendingJobAct } from '../src/job-acts.ts';
import { amendCommand, testClock } from './clock.ts';
import { acknowledgePublication, enqueuePublication, readWriterBinding } from '../src/job-outbox.ts';
import { openCreateJob, reconcileCreateJob } from '../src/job-host.ts';
import { readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { JOB_COMMENTS_ACT_SCHEMA, JOB_RECORD_ACT_SCHEMA, parseRecordAct, startJobHost, type ActV3, type JobOwnerHost, type PendingAskV3, type RecordPlanSubject } from '@rig-c/review/job-host';
import { seedStoredInterviewPicks } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { registerCleanup, WORDS, read, copy, cli, open, page, rigCapture, expectExit0, snapshot, openRetainedVerdict, openMotionQuestion } from './helpers/job-acts.ts';

registerCleanup();

test('job acts lists a retained rig verdict with adoption guidance and no writer command', async () => {
  const root = copy('3-rig-review');
  const { host, url } = await openRetainedVerdict(root, 'rig');
  try {
    const view = await page(root, url, 1, 'review-verdict');
    const ask = view.asks.find(item => obj(item.subject).kind === 'review-verdict')!;
    const verdict = await view.retainedVerdict(host, { stage: 'rig-review', verdict: 'approved', words: WORDS },
      rigCapture(root, view, String(ask.askId)));
    const before = snapshot(root);
    const listed = await cli(root, ['job', 'acts', root, '--json']);
    expectExit0(listed);
    const result = JSON.parse(listed.stdout) as { acts: PendingJobAct[] };
    expect(result.acts).toHaveLength(1);
    expect(result.acts[0]).toMatchObject({ actId: verdict.actId, publicationId: verdict.publicationId, kind: 'review-verdict',
      subject: 'rig v1 / rig-review', at: verdict.at, value: verdict.value, args: null, command: null,
      unavailable: { code: 'NUMBERED_ACT_RETIRED' } });
    const listedText = await cli(root, ['job', 'acts', root]);
    expectExit0(listedText);
    expect(listedText.stdout).toContain(`  verdict: approved\n  comment: ${WORDS}\n`);
    expect(listedText.stdout).toContain('NUMBERED_ACT_RETIRED');
    expect(listedText.stdout).toContain(`Create ${LAST_NUMBERED_CREATE_RELEASE}`);
    expect(listedText.stdout).toContain('record <kind> --adopt');
    expect(listedText.stdout).toContain('direction --adopt');
    expect(listedText.stdout).toContain('correction --adopt');
    expect(snapshot(root)).toEqual(before);
  } finally { host.stop(); }
}, testTimeoutWithChild(30_000));

test('#756 job acts shows a pending act verdict and comments byte-equal to the host act value after the displayed record changes', async () => {
  // The verdict is asked where it can be asked (rig-review, #754), and the owner acted on it. An owner-chat
  // amendment of a rigging-interview answer then moves the effective stage back, which is how a pilot's
  // pending rig verdict becomes un-ingestable.
  const root = copy('3-rig-review');
  const { host, url } = await openRetainedVerdict(root, 'rig');
  try {
    const view = await page(root, url, 1, 'review-verdict');
    const ask = view.asks.find(item => (item.subject as JsonObject).kind === 'review-verdict')!;
    const verdict = await view.retainedVerdict(host, {
      stage: 'rig-review',
      verdict: 'approved',
      words: 'First synthetic owner comment.',
      general: ['Second synthetic owner comment.'],
    }, rigCapture(root, view, String(ask.askId)));
    const change = join(root, 'amend-bones.json');
    writeFileSync(change, '{"synthetic":"owner changed the bones answer"}');
    const amendWords = join(root, 'amend-words.txt');
    writeFileSync(amendWords, WORDS);
    expectExit0(await cli(root, ['amend', 'rigging-interview', root, '--kind', 'interview-answer', '--target', 'interview.waypoints[bones].guide',
      '--change', 'amend-bones.json', '--by', 'synthetic-owner', '--owner-chat', amendWords, '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']));
    const projectBefore = readFileSync(join(root, 'project.json'));

    const listed = await cli(root, ['job', 'acts', root, '--json']);
    expectExit0(listed);
    const parsed = JSON.parse(listed.stdout) as { acts: PendingJobAct[] };
    expect(parsed.acts).toHaveLength(1);
    expect(parsed.acts[0]!.publicationId).toBe(String(verdict.publicationId));
    expect(JSON.stringify(parsed.acts[0]!.value)).toBe(JSON.stringify(verdict.value));

    const text = await cli(root, ['job', 'acts', root]);
    expectExit0(text);
    expect(text.stdout).toContain([
      `${String(verdict.actId)} review-verdict rig v1 / rig-review at ${String(verdict.at)}`,
      '  verdict: approved',
      '  comment: First synthetic owner comment.',
      '  comment: Second synthetic owner comment.',
    ].join('\n'));
    expect(text.stdout).toContain('NUMBERED_ACT_RETIRED');
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBefore);
  } finally { host.stop(); }
}, testTimeoutWithChild(30_000));

async function serveStoredRecordAct(
  root: string,
  subject: RecordPlanSubject,
  kind: 'checkpoint' | 'signoff',
  value: JsonObject,
): Promise<{ host: JobOwnerHost; act: JsonObject }> {
  const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, testClock.now(), options => startJobHost({
    ...options,
    readRecordPublished: ((request: RecordPublicationRequest) => {
      const context = readRecordPublished(request, testClock.now());
      return context.plan === null ? context : { ...context, subjects: [subject] };
    }) as typeof readRecordPublished,
  }), true);
  try {
    enqueuePublication(root, readWriterBinding(root)!, { kind: 'plan' });
    await reconcileCreateJob(root, async entry => {
      const requestId = randomUUID();
      const reply = await agentCall(host, {
        verb: 'publish',
        requestId,
        idempotencyKey: requestId,
        expectedGeneration: 0,
        result: { kind: 'plan' },
        freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } },
      });
      expect(reply.ok).toBe(true);
      const { publication, generation } = host.session.status();
      acknowledgePublication(entry, publication!.publicationId, generation, requestId, [subject]);
    });
    const session = host.session as unknown as {
      jobId: string;
      store: { update(jobId: string, rev: null, fn: (row: { data: { generation: number; reviewer: { id: string; role: string }; publications: Record<string, { retained: { source: unknown } }>; asks: Record<string, unknown>; acts: Record<string, unknown> } }) => { data: unknown }): unknown };
      event(data: unknown, value: object): unknown;
    };
    const publicationId = host.session.status().publication!.publicationId;
    let act!: JsonObject;
    session.store.update(session.jobId, null, ({ data }) => {
      data.generation++;
      const askId = randomUUID();
      const source = data.publications[publicationId]!.retained.source;
      const ask = { askId, publicationId, subject, source, status: 'answered' };
      data.asks[askId] = ask;
      session.event(data, { type: 'pending', ask: { ...ask, status: 'pending' } });
      const actId = randomUUID();
      act = parseRecordAct({
        schema: JOB_RECORD_ACT_SCHEMA,
        actId,
        jobId: session.jobId,
        askId,
        publicationId,
        authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
        at: testClock.iso(),
        kind,
        source,
        value,
      }) as unknown as JsonObject;
      data.generation++;
      data.acts[actId] = act;
      session.event(data, { type: 'act', act });
      return { data };
    });
    return { host, act };
  } catch (error) {
    host.stop();
    throw error;
  }
}

test('#789 job acts preserves checkpoint and signoff words and interview comments in text and JSON', async () => {
  const root = copy('1-parts-verdict', project => {
    project.stage = 'parts';
    retainSignoffs(project, signature => stageIndex(String(obj(signature).stage)) < stageIndex('parts'));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex('parts'));
    for (const step of arr(obj(project.plan).steps).map(obj)) {
      step.status = step.id === 'assemble' ? 'at-checkpoint' : step.id === 'seethrough' ? 'done' : 'pending';
      delete step.status_history;
    }
    for (const item of arr(obj(project.interview).waypoints).map(obj)) {
      if (['bones', 'meshes', 'constraints', 'turn', 'motion'].includes(String(item.id))) item.guide = null;
    }
  });
  const label = `["rig-review-comment/1","setup","reference","evidence/setup.png","${'a'.repeat(64)}",10,21,8,3]`;
  const words = `[${label}]\nFix this reference region.\n\n[general]\nApprove assemble checkpoint.`;
  const servedCheckpoint = await serveStoredRecordAct(root, { kind: 'checkpoint', checkpointId: 'assemble' }, 'checkpoint', {
    checkpointId: 'assemble',
    planStepId: 'assemble',
    outcome: 'pass',
    words,
  });
  try {
    const checkpoint = servedCheckpoint.act;
    expect(checkpoint.schema).toBe('rig-review/act@4');
    const projectBefore = readFileSync(join(root, 'project.json'));

    const listed = await cli(root, ['job', 'acts', root, '--json']);
    expectExit0(listed);
    const parsed = JSON.parse(listed.stdout) as { acts: PendingJobAct[] };
    expect(parsed.acts).toHaveLength(1);
    expect(parsed.acts[0]!.publicationId).toBe(String(checkpoint.publicationId));
    expect((parsed.acts[0]!.value as { words?: string }).words).toBe(words);
    expect(JSON.stringify(parsed.acts[0]!.value)).toBe(JSON.stringify(checkpoint.value));

    const text = await cli(root, ['job', 'acts', root]);
    expectExit0(text);
    expect(parsed.acts[0]!.command).toBeNull();
    const unavailable = parsed.acts[0]!.unavailable;
    expect(unavailable?.code).toBe('SIGNOFF_FROM_REVIEW_REMOVED');
    expect(unavailable?.message).toContain(
      `; use signoff parts ${shellWord(root)} --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`,
    );
    expect(text.stdout).toContain([
      `${String(checkpoint.actId)} checkpoint checkpoint assemble / parts at ${String(checkpoint.at)}`,
      `  words: ${words}`,
      `  SIGNOFF_FROM_REVIEW_REMOVED: ${parsed.acts[0]!.unavailable!.message}`,
    ].join('\n'));
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBefore);
  } finally {
    servedCheckpoint.host.stop();
  }

  // Record signoff act words also print byte-for-byte in text and JSON.
  const signoffRoot = copy('0b-plan-pending');
  const pointLabel = `["rig-review-comment/1","setup","reference","evidence/setup.png","${'b'.repeat(64)}",32,4,0,0]`;
  const signoffWords = `[${pointLabel}]\nApprove the plan picture point.`;
  const servedSignoff = await serveStoredRecordAct(signoffRoot, { kind: 'signoff', stage: 'plan-approved' }, 'signoff', {
    stage: 'plan-approved',
    decision: 'approved',
    words: signoffWords,
  });
  try {
    const signoff = servedSignoff.act;
    expect(signoff.schema).toBe('rig-review/act@4');
    const signoffJson = await cli(signoffRoot, ['job', 'acts', signoffRoot, '--json']);
    expectExit0(signoffJson);
    const signoffParsed = JSON.parse(signoffJson.stdout) as { acts: PendingJobAct[] };
    expect(signoffParsed.acts).toHaveLength(1);
    expect((signoffParsed.acts[0]!.value as { words?: string }).words).toBe(signoffWords);
    expect(JSON.stringify(signoffParsed.acts[0]!.value)).toBe(JSON.stringify(signoff.value));

    const signoffText = await cli(signoffRoot, ['job', 'acts', signoffRoot]);
    expectExit0(signoffText);
    expect(signoffParsed.acts[0]!.command).toBeNull();
    expect(signoffParsed.acts[0]!.unavailable?.code).toBe('SIGNOFF_FROM_REVIEW_REMOVED');
    expect(signoffText.stdout).toContain([
      `${String(signoff.actId)} signoff stage plan-approved at ${String(signoff.at)}`,
      `  words: ${signoffWords}`,
      `  SIGNOFF_FROM_REVIEW_REMOVED: ${signoffParsed.acts[0]!.unavailable!.message}`,
    ].join('\n'));
  } finally {
    servedSignoff.host.stop();
  }

  // Review wraps legacy submission words in a comment, preserving the text byte-for-byte.
  const { root: picksRoot, view: picksView, value: picksValue } = await openMotionQuestion();
  const picksLabel = `["rig-review-comment/1","setup","reference","evidence/setup.png","${'c'.repeat(64)}",14,28,40,30]`;
  const picksWords = `[${picksLabel}]\nPin on the interview question image.`;
  const picksAct = await picksView.act('interview-picks', 'interview-picks', {
    ...picksValue,
    words: picksWords,
  });
  expect(picksAct.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
  const picksJson = await cli(picksRoot, ['job', 'acts', picksRoot, '--json']);
  expectExit0(picksJson);
  const picksParsed = JSON.parse(picksJson.stdout) as { acts: PendingJobAct[] };
  expect(picksParsed.acts).toHaveLength(1);
  expect(picksParsed.acts[0]!.value).toMatchObject({ comments: [{ text: picksWords }] });
  expect(JSON.stringify(picksParsed.acts[0]!.value)).toBe(JSON.stringify(picksAct.value));

  const picksText = await cli(picksRoot, ['job', 'acts', picksRoot]);
  expectExit0(picksText);
  expect(picksParsed.acts[0]!.command).toBeNull();
  expect(picksParsed.acts[0]!.unavailable?.code).toBe('SIGNOFF_FROM_REVIEW_REMOVED');
  expect(picksText.stdout).toContain([
    `${String(picksAct.actId)} interview-picks question motion at ${String(picksAct.at)}`,
    `  comment: ${picksWords}`,
    `  SIGNOFF_FROM_REVIEW_REMOVED: ${picksParsed.acts[0]!.unavailable!.message}`,
  ].join('\n'));
  seedStoredInterviewPicks(picksRoot, picksAct, { now: testClock.now(), checkProjectHash: true });
}, testTimeoutWithChild(30_000));

test('#760 a rig verdict ask and its un-ingested act on a rig the amendment superseded no longer hold a new ask', () => {
  testClock.set(EXAMPLE_NOW);
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  const rig = { kind: 'rig', version: 2 } as const;
  const ask = { askId: 'ask-rig', publicationId: 'pub-rig', status: 'pending', subject: { kind: 'review-verdict', stage: 'rig-review' }, source: { selector: rig } } as unknown as PendingAskV3;
  const act = { jobId: 'job', actId: 'act-rig', askId: 'ask-rig', publicationId: 'pub-rig', kind: 'review-verdict', source: { selector: rig },
    value: { stage: 'rig-review', verdict: 'approved' }, at: '2026-11-20T00:00:52.000Z' } as unknown as ActV3;
  const signoff = { askId: 'ask-sign', publicationId: 'pub-v1', status: 'pending', subject: { kind: 'signoff', stage: 'rig-review' }, source: { selector: { kind: 'rig', version: 1 } } } as unknown as PendingAskV3;
  const question = { kind: 'option-set', questionId: 'bones', setId: 'synthetic-set' } as const;
  const pending = () => pendingJobAsksForTarget(read(dir), [ask, signoff], [act], dir, question).map(row => row.label);
  const orphan = () => pendingJobAsksForTarget(read(dir), [], [act], dir, question).map(row => row.label);
  // Control: on the live rig the approved verdict holds the job until it is ingested.
  expect(pending()).toEqual(['review-verdict rig-review on rig v2']);
  expect(orphan()).toEqual(['review-verdict (act-rig) on rig v2']);
  writeFileSync(join(dir, 'direction.txt'), 'Synthetic new direction.\n');
  amendCommand(['rigging-interview', dir, '--kind', 'interview-answer', '--target', 'bones', '--change', 'direction.txt', '--by', 'owner', '--verbatim-file', join(dir, 'direction.txt')]);
  expect(pending()).toEqual([]);
  expect(orphan()).toEqual([]);
  // The act stays readable for job acts.
  expect(pendingJobActs(read(dir), [act], dir).map(row => row.actId)).toEqual(['act-rig']);
});

test('missing and stopped hosts refuse without bootstrapping or changing producer files', async () => {
  const root = copy('3-rig-review');
  const before = snapshot(root);
  const missing = await cli(root, ['job', 'acts', root, '--json']);
  expect(missing.exit).toBe(1); expect(missing.stderr).toContain('JOB_HOST_ATTACH_REFUSED'); expect(snapshot(root)).toEqual(before);
  const { proc } = await open(root);
  proc.kill('SIGTERM'); await proc.exited;
  const stopped = snapshot(root);
  const dead = await cli(root, ['job', 'acts', root]);
  expect(dead.exit).toBe(1); expect(dead.stderr).toContain('JOB_HOST_ATTACH_REFUSED'); expect(snapshot(root)).toEqual(stopped);
}, testTimeoutWithChild(20_000));
