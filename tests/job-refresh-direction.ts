import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_RECORD_ACT_SCHEMA, parseRecordAct, startJobHost } from '@rig-c/review/job-host';
import { agentCall } from '../src/job-acts.ts';
import { openCreateJob, reconcileCreateJob } from '../src/job-host.ts';
import { acknowledgePublication, enqueuePublication, jobHash, readWriterBinding } from '../src/job-outbox.ts';
import { readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { reviewActFindings } from '../src/review-act.ts';
import { USAGE_EXIT } from '../src/refusal.ts';
import { seedStoredReviewVerdictAct, seedStoredSignoffAct } from './historical-review-fixture.ts';
import { runRetainedPlan } from './retained-plan-runtime.ts';
import { shellWord } from '../src/shell-word.ts';
import { checkProject, cli, expectExit0, read, WORDS, write, type RefreshFixture } from './job-refresh-fixture.ts';

export function registerDirectionSignoff(test: typeof import('bun:test').test, fixture: RefreshFixture): void {
  const { copy, openLegacyNumberedVerdict, page, legacyPackageHosts } = fixture;

  test('#467 source-linked direction verdict then record sign-off ingests and advances accepted', async () => {
    const historyWords = `Synthetic direction history. ${'retained review words. '.repeat(400)}`;
    const root = copy('example-chain', project => {
      project.stage = 'direction-review';
      project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'accepted');
      project.signoffs = (project.signoffs as JsonObject[]).filter(entry => entry.stage !== 'direction-review');
      const postVersion = (project.versions as JsonObject[]).find(v => v.n === 2)!;
      postVersion.verdicts = Array.from({ length: 64 }, (_, index) => ({ by: 'user', at: postVersion.at!,
        review: 'direction-review', verdict: 'provisional', verbatim: `${index}: ${historyWords}`, source: 'synthetic history', on_items: [] }));
    });
    const opening = await openLegacyNumberedVerdict(root, 2, 'direction-review');
    const printedOwnerUrl = new URL(opening.url);
    printedOwnerUrl.search = '?lang=en';

    const firstView = await page(root, opening.url, 1);
    expect((firstView.head.source as JsonObject).selector).toEqual({ kind: 'post', version: 2, rigVersion: 1 });
    expect(firstView.asks.map(ask => ask.subject)).toEqual([{ kind: 'review-verdict', stage: 'direction-review' }]);
    const verdict = await firstView.retainedVerdict('review-verdict', { stage: 'direction-review', verdict: 'approved', words: WORDS });

    seedStoredReviewVerdictAct(root, 2, JSON.stringify(verdict), { now: testClock.now(), checkProjectHash: true });

    // Refresh the post page after ingest; its verdict is already recorded, so no subject is declared.
    const refreshed = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', 'v2']);
    expectExit0(refreshed);
    const refreshedView = await page(root, opening.url, 0);
    expect(refreshed.stdout.trim().split('\n')).toEqual([
      printedOwnerUrl.href,
      `job: post v2 published (publication ${refreshedView.head.publicationId})`,
    ]);
    expect(refreshedView.asks.map(ask => ask.subject)).toEqual([]);
    expect(refreshedView.head.publicationId).not.toBe(firstView.head.publicationId);
    expect((refreshedView.head.source as JsonObject).selector).toEqual({ kind: 'post', version: 2, rigVersion: 1 });
    expect((refreshedView.head.source as JsonObject).projectHash).toBe(jobHash(readFileSync(join(root, 'project.json'))));

    const reused = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', '2']);
    expectExit0(reused);
    expect(reused.stdout.trimEnd().split('\n')).toContain(`job: post v2 already published (publication ${refreshedView.head.publicationId})`);
    expect((await page(root, opening.url, 0)).head.publicationId).toBe(refreshedView.head.publicationId);

    const record = await runRetainedPlan(root, 'synthetic-owner', testClock.now());
    expectExit0(record);
    const recordView = await page(root, opening.url, 0);
    expect(record.stdout.trim().split('\n')).toEqual([printedOwnerUrl.href, `job: plan published (publication ${recordView.head.publicationId})`]);
    expect((recordView.head.source as JsonObject).subject).toBe('plan');
    expect((recordView.head.source as JsonObject).selector).toBeUndefined();
    expect((recordView.head.source as JsonObject).subjects).toEqual([]);
    expect(recordView.asks).toEqual([]);

    // Close the numbered job before serving the historical act@4 from a new record host.
    expectExit0(await cli(root, ['job', 'close', root]));
    opening.host.stop();
    legacyPackageHosts.delete(opening.host);
    expect(readWriterBinding(root)).toBeNull();
    const legacySubjects = [{ kind: 'signoff' as const, stage: 'direction-review' as const }];
    const legacyHost = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, testClock.now(), options => startJobHost({
      ...options,
      readRecordPublished: ((request: RecordPublicationRequest) => {
        const context = readRecordPublished(request, testClock.now());
        return context.plan === null ? context : { ...context, subjects: legacySubjects };
      }) as typeof readRecordPublished,
    }), true);
    try {
      const result = { kind: 'plan' as const };
      enqueuePublication(root, readWriterBinding(root)!, result);
      await reconcileCreateJob(root, async entry => {
        const requestId = randomUUID();
        const reply = await agentCall(legacyHost, { verb: 'publish', requestId, idempotencyKey: requestId,
          expectedGeneration: 0, result,
          freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } } });
        expect(reply.ok, JSON.stringify(reply.error)).toBe(true);
        const { publication, generation } = legacyHost.session.status();
        acknowledgePublication(entry, publication!.publicationId, generation, requestId, legacySubjects);
      });
      const session = legacyHost.session as unknown as {
        jobId: string;
        store: { update(jobId: string, rev: null, fn: (row: { data: { generation: number; reviewer: { id: string; role: string }; publications: Record<string, { retained: { source: unknown } }>; asks: Record<string, unknown>; acts: Record<string, unknown> } }) => { data: unknown }): unknown };
        event(data: unknown, value: object): unknown;
      };
      const publicationId = legacyHost.session.status().publication!.publicationId;
      let signed!: JsonObject;
      session.store.update(session.jobId, null, ({ data }) => {
        data.generation++;
        const askId = randomUUID();
        const source = data.publications[publicationId]!.retained.source;
        const ask = { askId, publicationId, subject: legacySubjects[0], source, status: 'answered' };
        data.asks[askId] = ask;
        session.event(data, { type: 'pending', ask: { ...ask, status: 'pending' } });
        const actId = randomUUID();
        const act = parseRecordAct({
          schema: JOB_RECORD_ACT_SCHEMA, actId, jobId: session.jobId, askId, publicationId,
          authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
          at: testClock.iso(), kind: 'signoff', source,
          value: { stage: 'direction-review', decision: 'approved', words: WORDS },
        }) as unknown as JsonObject;
        data.generation++;
        data.acts[actId] = act;
        session.event(data, { type: 'act', act });
        signed = act;
        return { data };
      });
      expect(signed.schema).toBe('rig-review/act@4');
      expect((signed.source as JsonObject).selector).toBeUndefined();
      const original = readFileSync(join(root, 'project.json'));
      expect(original.length).toBeGreaterThan(512_000);
      writeFileSync(join(root, 'project.json'), Buffer.concat([original, Buffer.from(' ')]));
      const staleBytes = readFileSync(join(root, 'project.json'));
      const retiredCli = await cli(root, ['signoff', 'direction-review', root, '--from-review', String(signed.actId)]);
      expect(retiredCli.exit).toBe(USAGE_EXIT);
      expect(retiredCli.stderr).toContain('SIGNOFF_FROM_REVIEW_REMOVED:');
      expect(() => seedStoredSignoffAct(root, 'direction-review', signed, { now: testClock.now(), checkProjectHash: true }))
        .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_SOURCE_STALE' }));
      expect(readFileSync(join(root, 'project.json'))).toEqual(staleBytes);
      writeFileSync(join(root, 'project.json'), original);
      expect(() => seedStoredSignoffAct(root, 'direction-review', signed, { now: testClock.now(), checkProjectHash: true, version: '1' }))
        .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_TARGET_MISMATCH' }));
      expect(readFileSync(join(root, 'project.json'))).toEqual(original);
      seedStoredSignoffAct(root, 'direction-review', signed, { now: testClock.now(), checkProjectHash: true });
      const saved = read(root);
      const target = (saved.signoffs as JsonObject[]).at(-1)!.target as JsonObject;
      expect(target.version).toBe(2);
      const signedBytes = readFileSync(join(root, 'project.json'));
      const growth = signedBytes.length - original.length;
      expect(growth).toBeGreaterThan(0);
      expect(growth).toBeLessThan(32_768);
      expect(growth).toBeLessThan(original.length / 10);
      const receipt = (saved.review_acts as JsonObject[]).find(entry => entry.actId === signed.actId)!;
      expect(receipt.record_bytes).toBeUndefined();
      expect(JSON.stringify(receipt)).not.toContain(historyWords);
      expect(receipt.record_sha256).toBe(jobHash(original));
      expect(receipt.record_sha256).toBe((signed.source as JsonObject).projectHash);
      expect(receipt.target_version).toBe(target.version);
      expect(receipt.verdict).toBe(target.verdict);
      console.log(JSON.stringify({ evidence: '#467 compact direction receipt growth', before_bytes: original.length,
        after_bytes: signedBytes.length, delta_bytes: growth }));
      expect(reviewActFindings(saved)).toEqual([]);
      const later = structuredClone(saved);
      (later.versions as JsonObject[]).push({ ...(later.versions as JsonObject[]).find(version => version.n === 2)!, n: 99 });
      expect(reviewActFindings(later)).toEqual([]);
      // Accepting on the bound job names the job close before handoff.
      const acceptedRun = await cli(root, ['advance', 'accepted', root, '--json']);
      expect({ exit: acceptedRun.exit, stderr: acceptedRun.stderr }).toEqual({ exit: 0,
        stderr: `next: rig-create job close ${shellWord(root)} ends the Review job; the acceptance's direction publication citation stays valid. Then run rig-create handoff ${shellWord(root)}.\n` });
      const accepted = readFileSync(join(root, 'project.json'));
      seedStoredSignoffAct(root, 'direction-review', signed, { now: testClock.now(), checkProjectHash: true });
      expect(readFileSync(join(root, 'project.json'))).toEqual(accepted);
      for (const [key, value] of Object.entries({ record_sha256: '0'.repeat(64), target_version: 99, verdict: 'versions[1].verdicts[0]' })) {
        const tampered = JSON.parse(accepted.toString('utf8')) as JsonObject;
        (tampered.review_acts as JsonObject[]).find(entry => entry.actId === signed.actId)![key] = value;
        write(root, tampered);
        expect(reviewActFindings(tampered).map(finding => finding.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
        const beforeRetry = readFileSync(join(root, 'project.json'));
        expect(() => seedStoredSignoffAct(root, 'direction-review', signed, { now: testClock.now(), checkProjectHash: true }))
          .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_LEDGER_INVALID' }));
        expect(readFileSync(join(root, 'project.json'))).toEqual(beforeRetry);
      }
      writeFileSync(join(root, 'project.json'), accepted);
      const report = checkProject(root, undefined, { now: Date.now() });
      expect(report.refusals).toEqual([]);
      expect(report.warnings).toEqual([]);
      expect(report.holes ?? []).toEqual([]);
    } finally {
      legacyHost.stop();
    }
  }, 30_000);
}
