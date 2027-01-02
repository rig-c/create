import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENTS_ACT_SCHEMA, JOB_RECORD_ACT_SCHEMA, parseCommentsAct, parseRecordAct, startJobHost } from '@rig-c/review/job-host';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { agentCall } from '../src/job-acts.ts';
import { openCreateJob, reconcileCreateJob } from '../src/job-host.ts';
import { acknowledgePublication, enqueuePublication, jobHash, readWriterBinding } from '../src/job-outbox.ts';
import { prepareLiveManifest, readPublished, readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { decodeReviewAct, fetchReviewAct, reviewActFindings, reviewActSignoff, signoffActIdentity } from '../src/review-act.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { selectSignoffTarget } from '../src/signoff-target.ts';
import { signoffCommand } from '../src/signoff.ts';
import { stageIndex, stepCoveredByApproval } from '../src/stages.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { copyCheckpoint, hosts, read, registerAsksRetiredCleanup, reviewer, save } from './asks-retired-fixture.ts';
import { arr, obj, retainSignoffs } from './fixtures.ts';

registerAsksRetiredCleanup();

test('a stored sign-off act from before still ingests', async () => {
  const now = Math.max(EXAMPLE_NOW, Date.now());
  const words = 'Approve the synthetic stage from a stored act.\n';

  // 1. Stored record sign-off act@4 ingests and replays byte-identically.
  const planRoot = copyCheckpoint('0b-plan-pending');
  const legacyPlanSubject = { kind: 'signoff' as const, stage: 'plan-approved' as const };
  const planHost = await openCreateJob(planRoot, reviewer, now, options => startJobHost({
    ...options,
    readRecordPublished: ((request: RecordPublicationRequest) => {
      const context = readRecordPublished(request, now);
      return context.plan === null ? context : { ...context, subjects: [legacyPlanSubject] };
    }) as typeof readRecordPublished,
  }), true);
  hosts.push(planHost);
  enqueuePublication(planRoot, readWriterBinding(planRoot)!, { kind: 'plan' });
  await reconcileCreateJob(planRoot, async entry => {
    const requestId = randomUUID();
    const reply = await agentCall(planHost, {
      verb: 'publish',
      requestId,
      idempotencyKey: requestId,
      expectedGeneration: 0,
      result: { kind: 'plan' },
      freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } },
    });
    expect(reply.ok).toBe(true);
    const { publication, generation } = planHost.session.status();
    acknowledgePublication(entry, publication!.publicationId, generation, requestId, [legacyPlanSubject]);
  });

  const planSession = planHost.session as unknown as {
    jobId: string;
    store: { update(jobId: string, rev: null, fn: (row: { data: { generation: number; reviewer: { id: string; role: string }; publications: Record<string, { retained: { source: unknown } }>; asks: Record<string, unknown>; acts: Record<string, unknown> } }) => { data: unknown }): unknown };
    event(data: unknown, value: object): unknown;
  };
  const planPubId = planHost.session.status().publication!.publicationId;
  let recordActId = '';
  planSession.store.update(planSession.jobId, null, ({ data }) => {
    data.generation++;
    const askId = randomUUID();
    const source = data.publications[planPubId]!.retained.source;
    const ask = { askId, publicationId: planPubId, subject: legacyPlanSubject, source, status: 'answered' };
    data.asks[askId] = ask;
    planSession.event(data, { type: 'pending', ask: { ...ask, status: 'pending' } });
    recordActId = randomUUID();
    const act = parseRecordAct({
      schema: JOB_RECORD_ACT_SCHEMA,
      actId: recordActId,
      jobId: planSession.jobId,
      askId,
      publicationId: planPubId,
      authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
      at: new Date(now).toISOString(),
      kind: 'signoff',
      source,
      value: { stage: 'plan-approved', decision: 'approved', words },
    });
    data.generation++;
    data.acts[recordActId] = act;
    planSession.event(data, { type: 'act', act });
    return { data };
  });

  const planBinding = readWriterBinding(planRoot)!;
  const fetchedRecord = await fetchReviewAct({
    origin: planBinding.origin,
    jobId: planBinding.jobId,
    actId: recordActId,
    fetchCapability: planBinding.fetchCapability,
    kind: 'signoff',
  });
  expect(JSON.parse(fetchedRecord.bytes)).toMatchObject({ schema: JOB_RECORD_ACT_SCHEMA, kind: 'signoff', actId: recordActId });
  const beforePlanBytes = readFileSync(join(planRoot, 'project.json'));
  expect(() => signoffCommand(['plan-approved', planRoot, '--from-review', recordActId], now + 1000))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_FROM_REVIEW_REMOVED', exitCode: 2 }));
  expect(readFileSync(join(planRoot, 'project.json'))).toEqual(beforePlanBytes);

  const decodedPlanAct = decodeReviewAct(fetchedRecord.bytes, 'signoff');
  const planProject = read(planRoot);
  const coveredSteps = arr(obj(planProject.plan).steps).map(obj).filter(step => stepCoveredByApproval(planProject, step, 'plan-approved'));
  for (const step of coveredSteps) {
    if (step.checkpoint === null || step.checkpoint === undefined) {
      step.checkpoint = { delegated: false, by: 'user', at: decodedPlanAct.at, verbatim: words, value: step.checkpoint_proposed };
    }
  }
  const planSig: JsonObject = {
    ...reviewActSignoff(decodedPlanAct),
    steps: coveredSteps.map(step => step.id!),
    step_hashes: Object.fromEntries(coveredSteps.map(step => [String(step.id), stepHash(step)])),
  };
  const planAnswers = selectAnswerHashes(planRoot, planProject, planSig);
  if (planAnswers !== undefined) planSig.answer_hashes = planAnswers;
  planProject.signoffs = [...arr(planProject.signoffs), planSig];
  planProject.review_acts = [...(Array.isArray(planProject.review_acts) ? planProject.review_acts : []), {
    schema: 'rig-create/review-act@1', kind: 'signoff', jobId: decodedPlanAct.jobId, actId: decodedPlanAct.actId,
    stage: 'plan-approved', bytes: fetchedRecord.bytes, sha256: jobHash(fetchedRecord.bytes),
    version_hash: jobHash(JSON.stringify(signoffActIdentity(decodedPlanAct))),
  }];
  save(planRoot, planProject);
  expect(reviewActFindings(read(planRoot))).toEqual([]);
  expect(checkProject(planRoot, undefined, { now: now + 2000 }).refusals).toEqual([]);

  // 2. Stored package sign-off act@6 ingests against an accepted version and replays byte-identically.
  const rigRoot = copyCheckpoint('example-chain', project => {
    project.stage = 'rig-review';
    project.scenes = [];
    delete project.direction_contract;
    project.versions = arr(project.versions).filter(v => obj(v).kind === 'rig');
    retainSignoffs(project, s => stageIndex(String(s.stage)) < stageIndex('rig-review'));
    project.advances = arr(project.advances).filter(a => stageIndex(String(obj(a).stage)) <= stageIndex('rig-review'));
    for (const step of arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'post')) {
      step.status = 'pending';
      delete step.status_history;
    }
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
  });
  const legacyRigSubject = { kind: 'signoff' as const, stage: 'rig-review' as const };
  const rigHost = await openCreateJob(rigRoot, reviewer, now, options => startJobHost({
    ...options,
    readPublished: async input => ({ ...await readPublished(input), subjects: [legacyRigSubject] }),
  }));
  hosts.push(rigHost);
  const rigManifest = prepareLiveManifest(rigRoot, read(rigRoot), 1);
  const rigResult = { path: rigManifest, selector: { kind: 'rig' as const, version: 1 } };
  enqueuePublication(rigRoot, readWriterBinding(rigRoot)!, rigResult);
  await reconcileCreateJob(rigRoot, async entry => {
    const requestId = randomUUID();
    const response = await rigHost.ports.handleJobApi(new Request(`${rigHost.origin}/jobs/${rigHost.session.jobId}/api`, {
      method: 'POST',
      headers: { authorization: `Bearer ${rigHost.session.hostCredentials().agent}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: 'rig-review/job-api@2',
        verb: 'publish',
        jobId: rigHost.session.jobId,
        requestId,
        idempotencyKey: requestId,
        expectedGeneration: 0,
        result: rigResult,
        freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } },
      }),
    }));
    const reply = await response.json() as { ok: boolean };
    expect(reply.ok).toBe(true);
    const { publication, generation } = rigHost.session.status();
    acknowledgePublication(entry, publication!.publicationId, generation, requestId, [legacyRigSubject]);
  });

  const rigSession = rigHost.session as unknown as typeof planSession;
  const rigPubId = rigHost.session.status().publication!.publicationId;
  let pkgActId = '';
  rigSession.store.update(rigSession.jobId, null, ({ data }) => {
    data.generation++;
    const askId = randomUUID();
    const source = data.publications[rigPubId]!.retained.source;
    const ask = { askId, publicationId: rigPubId, subject: legacyRigSubject, source, status: 'answered' };
    data.asks[askId] = ask;
    rigSession.event(data, { type: 'pending', ask: { ...ask, status: 'pending' } });
    pkgActId = randomUUID();
    const act = parseCommentsAct({
      schema: JOB_COMMENTS_ACT_SCHEMA,
      actId: pkgActId,
      jobId: rigSession.jobId,
      askId,
      publicationId: rigPubId,
      authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
      at: new Date(now).toISOString(),
      kind: 'signoff',
      source,
      value: { stage: 'rig-review', decision: 'approved', comments: [{ text: words }] },
    });
    data.generation++;
    data.acts[pkgActId] = act;
    rigSession.event(data, { type: 'act', act });
    return { data };
  });

  const rigBinding = readWriterBinding(rigRoot)!;
  const fetchedPkg = await fetchReviewAct({
    origin: rigBinding.origin,
    jobId: rigBinding.jobId,
    actId: pkgActId,
    fetchCapability: rigBinding.fetchCapability,
    kind: 'signoff',
  });
  expect(JSON.parse(fetchedPkg.bytes)).toMatchObject({ schema: JOB_COMMENTS_ACT_SCHEMA, kind: 'signoff', actId: pkgActId });
  const beforeRigBytes = readFileSync(join(rigRoot, 'project.json'));
  expect(() => signoffCommand(['rig-review', rigRoot, '--from-review', pkgActId], now + 1000))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_FROM_REVIEW_REMOVED', exitCode: 2 }));
  expect(readFileSync(join(rigRoot, 'project.json'))).toEqual(beforeRigBytes);

  const decodedRigAct = decodeReviewAct(fetchedPkg.bytes, 'signoff');
  const rigProject = read(rigRoot);
  const rigSig: JsonObject = {
    ...reviewActSignoff(decodedRigAct),
    target: selectSignoffTarget(rigRoot, rigProject, 'rig-review', '1')!,
  };
  rigProject.signoffs = [...arr(rigProject.signoffs), rigSig];
  rigProject.review_acts = [...arr(rigProject.review_acts), {
    schema: 'rig-create/review-act@1', kind: 'signoff', jobId: decodedRigAct.jobId, actId: decodedRigAct.actId,
    stage: 'rig-review', bytes: fetchedPkg.bytes, sha256: jobHash(fetchedPkg.bytes),
    version_hash: jobHash(JSON.stringify(signoffActIdentity(decodedRigAct))),
  }];
  save(rigRoot, rigProject);
  expect(reviewActFindings(read(rigRoot))).toEqual([]);
  expect(checkProject(rigRoot, undefined, { now: now + 2000 }).refusals).toEqual([]);
}, 30_000);

