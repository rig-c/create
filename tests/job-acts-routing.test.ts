import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { retainSignoffs, arr, obj } from './fixtures.ts';
import { pendingJobActs, pendingJobAsksForTarget, jobActsJson, jobActsText, shellWord, type IngestedJobAct, type PendingJobAct } from '../src/job-acts.ts';
import { testClock } from './clock.ts';
import { JOB_BINDING_FILE, writePrivateJson, jobHash } from '../src/job-outbox.ts';
import { listCreateJobActs } from '../src/job-host.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, JOB_COMMENTS_ACT_SCHEMA, type ActV3, type JobEventV3, type JobOwnerHost, type JobHostOptions } from '@rig-c/review/job-host';
import { decodeReviewAct } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { directionPin, TIME_ONLY_BASIS } from './comment-anchor-shapes.ts';
import { registerCleanup, roots, copy, cli, page, expectExit0, snapshot, openRetainedVerdict } from './helpers/job-acts.ts';

registerCleanup();

test('routing preserves exact replay identities, retires numbered acts and keeps other writer routes', () => {
  const act = (actId: string, kind: string, source: object, value: object) => ({ jobId: 'job', actId, kind, source, value, at: '2026-11-01T00:00:00Z' } as unknown as ActV3);
  const rawStoredImageAct = '{"schema":"rig-review/act@2","jobId":"job","actId":"image","askId":"ask-image","publicationId":"pub-image","at":"2026-11-01T00:00:00Z","authority":{"actor":"human","channel":"review-ui","reviewer":{"id":"synthetic-owner","role":"owner"}},"kind":"review-verdict","source":{"sourceHash":"' + 'a'.repeat(64) + '","projectHash":"' + 'b'.repeat(64) + '","package":{"id":"pkg","revision":"1"},"subject":"image-set","parts":{"enumeratorVersion":"2.45.0","manifest":{"path":"parts.json","sha256":"' + 'c'.repeat(64) + '"},"images":[]}},"value":{"stage":"image-review","verdict":"approved","words":"Synthetic stored image act."}}';
  expect(() => decodeReviewAct(rawStoredImageAct)).toThrow(expect.objectContaining({
    code: 'REVIEW_ACT_KIND_MISMATCH',
    message: expect.stringContaining('has no rig/post writer mapping'),
  }));
  const stageOnlyImageAct = JSON.stringify({
    ...JSON.parse(rawStoredImageAct),
    source: { ...JSON.parse(rawStoredImageAct).source, subject: undefined },
  });
  expect(() => decodeReviewAct(stageOnlyImageAct)).toThrow(expect.objectContaining({
    code: 'REVIEW_ACT_KIND_MISMATCH',
    message: expect.stringContaining('has no rig/post writer mapping'),
  }));
  const root = "synthetic project's root";
  const snapshots = join(import.meta.dir, 'fixtures/historical-review/stills/snapshots');
  const readEdge = (kind: 'pending' | 'act'): JobEventV3 =>
    JSON.parse(readFileSync(join(snapshots, `rig-still-added.${kind}.ndjson`), 'utf8')) as JobEventV3;
  const pending = readEdge('pending');
  const finalized = readEdge('act');
  if (pending.type !== 'pending' || finalized.type !== 'act') throw Error('expected published rig verdict edges');
  const rig = finalized.act;
  expect(rig).toMatchObject({ jobId: pending.jobId, askId: pending.ask.askId, publicationId: pending.ask.publicationId });
  expect(finalized.jobId).toBe(pending.jobId);
  expect(finalized.generation).toBeGreaterThan(pending.generation);
  expect(rig.source).toEqual(pending.ask.source);
  expect(pending.ask.subject).toEqual({ kind: 'review-verdict', stage: 'rig-review' });
  const stored = JSON.parse(readFileSync(join(snapshots, 'rig-still-added.json'), 'utf8')) as {
    receipts: Array<JsonObject & { bytes: string; sha256: string }>;
  };
  const receipt = stored.receipts[0]!;
  expect(jobHash(receipt.bytes)).toBe(receipt.sha256);
  const decoded = decodeReviewAct(receipt.bytes);
  expect(decoded).toEqual(rig as typeof decoded);
  if (!('still' in decoded) || !decoded.still) throw Error('expected rig verdict still');
  expect(jobHash(readFileSync(join(snapshots, 'rig-still-capture.png')))).toBe(decoded.still.sha256);
  const next = { kind: 'draft', id: 'next' } as const;
  expect(pendingJobAsksForTarget({}, [pending.ask], [], root, next)).toEqual([]);
  expect(pendingJobAsksForTarget({}, [pending.ask], [rig], root, next).map(row => row.label))
    .toEqual(['review-verdict rig-review on rig v1']);
  expect(pendingJobAsksForTarget({ review_acts: [receipt] }, [pending.ask], [rig], root, next)).toEqual([]);

  const packages = join(import.meta.dir, 'fixtures/historical-review/package-events/snapshots');
  const packageVerdict = (name: 'direction-approved' | 'parts-approved', label: string) => {
    const read = (suffix: string) => readFileSync(join(packages, `${name}.${suffix}`), 'utf8');
    const pending = JSON.parse(read('pending.ndjson')) as JobEventV3;
    const finalized = JSON.parse(read('act.ndjson')) as JobEventV3;
    if (pending.type !== 'pending' || finalized.type !== 'act') throw Error('expected package verdict edges');
    const accepted = finalized.act;
    const raw = read('export.json');
    expect(JSON.parse(raw)).toEqual(accepted);
    expect(accepted).toMatchObject({ jobId: pending.jobId, askId: pending.ask.askId, publicationId: pending.ask.publicationId });
    expect(finalized.jobId).toBe(pending.jobId);
    expect(finalized.generation).toBeGreaterThan(pending.generation);
    expect(accepted.source).toEqual(pending.ask.source);
    expect(accepted.kind).toBe(pending.ask.subject.kind);
    const parsed = name === 'direction-approved' ? decodeReviewAct(raw) : decodeReviewAct(raw, 'parts-verdict');
    expect(parsed.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
    expect(parsed).not.toHaveProperty('still');
    expect(pendingJobAsksForTarget({}, [pending.ask], [], root, next)).toEqual([]);
    expect(pendingJobAsksForTarget({}, [pending.ask], [accepted], root, next).map(row => row.label)).toEqual([label]);
    return accepted;
  };
  const post = packageVerdict('direction-approved', 'review-verdict direction-review on post v2');
  const parts = packageVerdict('parts-approved', 'parts-verdict chain on draft chain');
  const actors = [
    rig,
    post,
    parts,
    act('pick', 'interview-picks', {}, { questionId: 'motion' }),
    act('checkpoint', 'checkpoint', {}, { planStepId: 'assemble' }),
    act('sign', 'signoff', {}, { stage: 'rig-review' }),
    JSON.parse(rawStoredImageAct) as ActV3,
    act('draft-rig', 'review-verdict', { selector: { kind: 'draft', id: 'draft' } }, { stage: 'rig-review' }),
    act('draft-sign', 'signoff', { selector: { kind: 'draft', id: 'draft' } }, { stage: 'parts-review' }),
    act('unbound-parts-sign', 'signoff', {}, { stage: 'parts-review' }),
    act('current-sign', 'signoff', { selector: { kind: 'current', output: 'rig' } }, { stage: 'rig-review' }),
    act('removed', 'checkpoint', {}, { planStepId: 'gone' }),
  ];
  const rows = pendingJobActs({ plan: { steps: [{ id: 'assemble', phase: 'rig' }] }, review_acts: [{ jobId: 'another-job', actId: rig.actId }] }, [...actors, actors[0]!], root);
  expect(rows).toHaveLength(12);
  for (const id of [rig.actId, post.actId, parts.actId, 'image', 'draft-rig', 'draft-sign']) {
    expect(rows.find(row => row.actId === id)).toMatchObject({
      args: null, command: null, unavailable: { code: 'NUMBERED_ACT_RETIRED' },
    });
  }
  for (const id of ['pick', 'checkpoint', 'sign', 'current-sign']) {
    expect(rows.find(row => row.actId === id)).toMatchObject({
      args: null, command: null, unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' },
    });
  }
  expect(rows.find(row => row.actId === post.actId)?.subject).toBe('post v2 / direction-review');
  expect(rows.find(row => row.actId === parts.actId)?.subject).toBe('draft chain');
  expect(rows.filter(row => row.args !== null)).toEqual([]);
  for (const id of ['unbound-parts-sign', 'removed']) {
    expect(rows.find(row => row.actId === id)).toMatchObject({
      args: null, command: null, unavailable: { code: 'JOB_ACTS_WRITER_UNAVAILABLE' },
    });
  }
  expect(rows.find(row => row.actId === 'sign')?.unavailable?.message)
    .toContain(String.raw`signoff rig-review 'synthetic project'\''s root'`);
  const remaining = pendingJobActs({ review_acts: [receipt], signoffs: [{ source: 'review act job/sign' }] }, actors, root);
  expect(remaining.map(row => row.actId)).not.toContain(rig.actId); expect(remaining.map(row => row.actId)).not.toContain('sign');
});

test.each([false, true])('agent next pagination is shared and read failures remain visible (refused=%s)', async refused => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-acts-pages-')));
  roots.push(root);
  const jobId = 'synthetic-job'; const origin = 'http://127.0.0.1:1';
  writeFileSync(join(root, 'project.json'), JSON.stringify({ review_job: { jobId, origin }, signoffs: [], review_acts: [] }));
  const identity = currentJobIdentity({ root, stateDir: join(tmpdir(), randomUUID()), fingerprint: 'synthetic-paging', reviewer: { id: 'synthetic-owner', role: 'owner' } }, root);
  writePrivateJson(join(root, JOB_BINDING_FILE), { schema: 'rig-create/job-binding@1', identity, jobId, origin, fetchCapability: 'synthetic-fetch', listenerIncarnation: 'synthetic-listener' }, true);
  const before = snapshot(root); const cursors: unknown[] = []; let stopped = false;
  const act = (id: string) => ({ jobId, actId: id, kind: 'signoff', at: '2026-11-01T00:00:00Z', source: {}, value: { stage: 'rig-review' } });
  const host = { reused: true, origin, session: { jobId, hostCredentials: () => ({ agent: 'synthetic-agent' }) }, stop: () => { stopped = true; },
    ports: { handleJobApi: async (request: Request) => {
      const body = await request.json() as { verb: string; after: unknown; waitMs: number };
      expect(body.verb).toBe('next'); expect(body.waitMs).toBe(0); cursors.push(body.after);
      if (refused) return Response.json({ ok: false, error: { code: 'JOB_CLOSED' } });
      const index = cursors.length - 1;
      return Response.json({ ok: true, value: { status: index < 2 ? 'events' : 'timeout', cursor: index === 0 ? 'one' : 'two',
        events: index < 2 ? [{ type: 'act', act: act(`act-${index}`) }] : [] } });
    } },
  } as unknown as JobOwnerHost;
  const start = async (options: JobHostOptions) => {
    expect(options.reuseOnly?.expected.jobId).toBe(jobId);
    return host;
  };
  if (refused) {
    try { await listCreateJobActs(root, start); throw Error('expected refusal'); }
    catch (error) { expect((error as { code?: string }).code).toBe('JOB_ACTS_READ_REFUSED'); }
  } else {
    const result = await listCreateJobActs(root, start);
    expect(result.acts.map(row => row.actId)).toEqual(['act-0', 'act-1']);
    expect(result).toMatchObject({ ingested: [], asked: 0 });
    expect(jobActsText({ ...result, acts: [] })).toBe('job: no un-ingested acts; none asked on the current publication');
    expect(cursors).toEqual([null, 'one', 'two']);
  }
  expect(stopped).toBe(true); expect(snapshot(root)).toEqual(before);
});

test('job acts asks for a working config only in the numbered chest comment command', () => {
  const root = '/synthetic project';
  const base = {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA, jobId: 'synthetic-job', actId: 'synthetic-act', kind: 'comments',
    at: '2026-11-01T00:00:00Z',
    value: { comments: [{ text: 'Move the synthetic landmark.' }], carriers: [{ kind: 'chest-landmarks' }] },
  };
  const [numbered] = pendingJobActs({}, [{ ...base, source: { selector: { kind: 'rig', version: 1 } } } as unknown as ActV3], root);
  const [current] = pendingJobActs({}, [{ ...base, source: { selector: { kind: 'current', output: 'rig' } } } as unknown as ActV3], root);
  const command = `rig-create comment --from-review synthetic-act ${shellWord(root)}`;
  expect(numbered?.args).toEqual(['comment', root, '--from-review', base.actId]);
  expect(numbered?.command).toBe(current?.command);
  expect(numbered?.runnable_command).toBe(`${command} --config '<project-relative editable copy of numbered rig registration.config_source matching its SHA-256 before edits>'`);
  expect(current?.runnable_command).toBe(command);
});

test('#1374 job acts summarizes ingested acts and keeps pending comments and commands', () => {
  const at = '2026-12-03T00:00:00.000Z';
  const ingested: IngestedJobAct[] = [{
    askId: 'recorded-ask', actId: 'recorded-act', kind: 'interview-picks',
    subject: 'question reference', at, recorded: 'interview.framing[reference].answer',
  }];
  const command = 'rig-create comment --from-review pending-act';
  const pending: PendingJobAct = {
    actId: 'pending-act', kind: 'comments', subject: 'record', at,
    value: { comments: [{ text: 'Keep the original frame.' }] }, args: ['comment', '--from-review', 'pending-act'], command,
  };
  expect(jobActsText({ acts: [], ingested, asked: 2 }))
    .toBe('job: no un-ingested acts; 1 already ingested for 2 current ask(s)');
  expect(jobActsText({ acts: [pending], ingested, asked: 2 })).toBe([
    `pending-act comments record at ${at}`, '  comment: Keep the original frame.', `  ${command}`,
    'job: 1 already ingested for 2 current ask(s)',
  ].join('\n'));
});

test('#1515 job acts JSON keeps both PNGs by default and omits only their bodies on request', () => {
  const text = 'The quoted prefix data:image/png;base64, is owner text.';
  const sha256 = 'a'.repeat(64);
  const nativeCrop = { path: `comment-crops/${sha256}.png`, sha256, width: 4, height: 4 };
  const crop = { width: 2, height: 2 };
  const comment = { text, anchor: { name: 'reference.png', nativeCrop } };
  const pending = { actId: 'pending-act', kind: 'comments', subject: 'record', at: '2026-12-03T00:00:00Z',
    args: ['comment', '--from-review', 'pending-act'], command: 'rig-create comment --from-review pending-act' } as const;
  const listing = (value: JsonObject) => ({ acts: [{ ...pending, args: [...pending.args], value: value as PendingJobAct['value'] }], asked: 0 });
  const metadataOnly = listing({ comments: [comment] });
  expect(jobActsJson(metadataOnly, true)).toBe(JSON.stringify(metadataOnly));

  const inlinePng = 'data:image/png;base64,iVBORw0KGgo=';
  const withImage = listing({ comments: [{ ...comment, anchor: {
    ...comment.anchor, crop: { ...crop, png: inlinePng }, nativeCrop: { ...nativeCrop, png: inlinePng },
  } }] });
  expect(jobActsJson(withImage)).toBe(JSON.stringify(withImage));
  expect(jobActsJson(withImage, true)).toBe(JSON.stringify(listing({ comments: [{
    ...comment, anchor: {
      ...comment.anchor, crop: { ...crop, png_omitted: true }, nativeCrop: { ...nativeCrop, png_omitted: true },
    },
  }] })));
});

test('#1374 job acts requires --json with --include-images', async () => {
  const root = copy('0b-plan-pending');
  const result = await cli(root, ['job', 'acts', '--include-images']);
  expect(result.exit).toBe(2);
  expect(result.stderr).toContain('JOB_BINDING_INVALID');
  expect(result.stderr).toContain('--include-images requires job acts --json');
});

test('#1136 job acts --json --include-images preserves a direction pin anchor as Review wrote it', async () => {
  testClock.set(Date.parse('2026-11-08T00:00:00Z'));
  const root = copy('example-chain', project => {
    project.stage = 'direction-review';
    retainSignoffs(project, row => row.stage !== 'direction-review');
    project.advances = arr(project.advances).filter(row => obj(row).stage !== 'accepted');
    arr(project.versions).map(obj).find(version => version.n === 2)!.verdicts = [];
  });
  const { host, url } = await openRetainedVerdict(root, 'post');
  try {
    const view = await page(root, url, 1, 'review-verdict');
    const source = obj(view.head.source);
    const target = String(obj(source.package ?? {}).id ?? 'synthetic-post');
    const comments = [directionPin(String(source.sourceHash), String(obj(source.model).sha256), 1.25, 'Hold the lantern here.', target),
      { text: 'Overall direction note.' }];
    const act = await view.retainedVerdict(host, { stage: 'direction-review', verdict: 'approved', comments });
    expect(act.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
    expect(obj(act.value).comments).toEqual(comments);
    const anchor = obj(arr(obj(act.value).comments)[0]).anchor as JsonObject;
    const pin = obj(obj(anchor.context).comment);
    expect([anchor.frameStart, anchor.frameEnd, pin.frame, pin.time, pin.timeBasis, pin.screen, pin.world]).toEqual(
      [null, null, null, 1.25, TIME_ONLY_BASIS, { x: 40, y: 30, width: 0, height: 0 }, { x: 4, y: 19, width: 0, height: 0 }]);

    const before = readFileSync(join(root, 'project.json'));
    const listed = await cli(root, ['job', 'acts', root, '--json', '--include-images']);
    expectExit0(listed);
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    const row = (JSON.parse(listed.stdout) as { acts: PendingJobAct[] }).acts.find(item => item.actId === act.actId)!;
    expect(JSON.stringify(row.value)).toBe(JSON.stringify(act.value));

    expect(row).toMatchObject({ args: null, command: null, unavailable: { code: 'NUMBERED_ACT_RETIRED' } });
    expect(obj(arr(obj(row.value as unknown as JsonObject).comments)[0]).anchor).toEqual(anchor);
  } finally { host.stop(); }
}, testTimeoutWithChild(30_000));
