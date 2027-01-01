import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobHash } from '../src/job-outbox.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock, interviewOptionsCommand, interviewAnswerCommand } from './clock.ts';
import { optionContext } from '../src/choices.ts';
import { plantHistoricalAdvance, registerChainBackground } from './fixtures.ts';
import { nextProject } from '../src/next.ts';
import { reviewActFindings } from '../src/review-act.ts';
import { seedStoredReviewVerdictAct } from './historical-review-fixture.ts';
import { checkProject, cli, expectExit0, read, REFRESH_FLOW_TIMEOUT_MS, WORDS, write, type RefreshFixture } from './job-refresh-fixture.ts';

export function registerRigVerdicts(test: typeof import('bun:test').test, fixture: RefreshFixture): void {
  const { copy, openLegacyNumberedVerdict, page } = fixture;

  async function retainedRigVerdict(verdict: 'approved' | 'changes-requested' | 'pending' = 'approved') {
    const root = copy('3-rig-review');
    const opening = await openLegacyNumberedVerdict(root, 1, 'rig-review');
    const view = await page(root, opening.url, 1);
    expect(view.asks.map(ask => ask.subject)).toEqual([{ kind: 'review-verdict', stage: 'rig-review' }]);
    const ask = view.asks[0]!;
    const act = await view.retainedVerdict('review-verdict', { stage: 'rig-review', verdict, words: WORDS },
      rigCapture(root, view, String(ask.askId)));
    return { root, opening, view, act };
  }

  function rigCapture(root: string, view: Awaited<ReturnType<typeof page>>, askId: string): object {
    const png = readFileSync(join(root, 'evidence/setup.png'));
    return {
      capture: {
        png: `data:image/png;base64,${png.toString('base64')}`,
        width: png.readUInt32BE(16),
        height: png.readUInt32BE(20),
        camera: 'fixed',
        framing: 'default',
        view: 'whole-rig',
        frame: 'setup',
        playing: false,
        binding: {
          publicationId: view.head.publicationId,
          instanceKey: view.head.instanceKey,
          sourceHash: (view.head.source as JsonObject).sourceHash,
          pageId: view.pageId,
          askId,
          drawGeneration: 1,
          playerGeneration: 0,
        },
      },
    };
  }

  // Recreate the historical verdict-only publication to exercise the retained fold path.
  test('#574 retained rig approval binds one signature, preserves words, replays bytes and advances at check0', async () => {
    const { root, act } = await retainedRigVerdict();
    const before = read(root);
    expect(nextProject(root, testClock.now()).moves.some(move => move.review_act?.kind === 'review-verdict')).toBe(false);
    seedStoredReviewVerdictAct(root, 1, JSON.stringify(act), { now: testClock.now(), foldSignoff: true, checkProjectHash: true });
    const saved = read(root);
    const signature = (saved.signoffs as JsonObject[]).at(-1)!;
    expect(saved.stage).toBe('rig-review');
    expect((saved.signoffs as JsonObject[]).slice(0, -1)).toEqual(before.signoffs as JsonObject[]);
    expect(signature).toMatchObject({ stage: 'rig-review', checkpoint: null, by: 'user', at: act.at,
      verbatim: `[general]\n${WORDS}`, source: `review act ${String(act.jobId)}/${String(act.actId)}`, target: { version: 1 } });
    expect((saved.review_acts as JsonObject[]).at(-1)!.signoff).toBe((saved.signoffs as JsonObject[]).length - 1);
    expect(reviewActFindings(saved)).toEqual([]);
    expect(checkProject(root).refusals.map(f => f.code)).toEqual([]);
    expect(nextProject(root, testClock.now()).moves.some(move => move.review_act?.kind === 'signoff' && move.review_act.stage === 'rig-review')).toBe(false);
    const bytes = readFileSync(join(root, 'project.json'));
    seedStoredReviewVerdictAct(root, 1, JSON.stringify(act), { now: testClock.now(), foldSignoff: true, checkProjectHash: true });
    expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
    const historicalInterview = read(root);
    plantHistoricalAdvance(root, historicalInterview, 'post-interview', testClock.now());
    write(root, historicalInterview);
    expect(read(root).stage).toBe('post-interview');
    // Complete the newly entered interview through its writers, rather than hiding its three real holes.
    registerChainBackground(root, testClock.now());
    writeFileSync(join(root, 'owner-post.txt'), 'Keep each displayed synthetic post choice.\r\n');
    for (const question of ['camera_depth', 'post_timing', 'post_composition']) {
      const set = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/checkpoints/4-direction-post/evidence/interview', `${question}.json`), 'utf8')) as JsonObject;
      set.id = `folded-${question}`;
      set.drafted_at = testClock.iso();
      set.context = optionContext(read(root), 'post-interview', testClock.now());
      const path = `evidence/interview/folded-${question}.json`;
      const bytes = `${JSON.stringify(set, null, 2)}\n`;
      writeFileSync(join(root, path), bytes);
      interviewOptionsCommand([question, root, '--file', path]);
      interviewAnswerCommand([question, root, '--set', path, '--sha256', jobHash(bytes), '--by', 'user',
        ...(set.asks as JsonObject[]).flatMap(ask => ['--pick', `${String(ask.id)}=keep`]),
        '--owner-chat', join(root, 'owner-post.txt'), '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']);
    }
    expect(checkProject(root).refusals).toEqual([]);
    expect(checkProject(root).warnings).toEqual([]);
    expectExit0(await cli(root, ['interview', '--check', root, '--json']));
  }, REFRESH_FLOW_TIMEOUT_MS);

  for (const verdict of ['changes-requested', 'pending'] as const) test(`#574 retained rig ${verdict} stays unsigned`, async () => {
    const { root, act } = await retainedRigVerdict(verdict);
    const before = read(root);
    seedStoredReviewVerdictAct(root, 1, JSON.stringify(act), { now: testClock.now(), foldSignoff: true, checkProjectHash: true });
    const saved = read(root);
    expect(saved.signoffs).toEqual(before.signoffs);
    expect((saved.review_acts as JsonObject[]).at(-1)!.signoff).toBeUndefined();
    expect(saved.stage).toBe('rig-review');
    expect(reviewActFindings(saved)).toEqual([]);
  }, REFRESH_FLOW_TIMEOUT_MS);

  test('#574 folded rig ledger and replay reject changed authority, target, mapping and duplicate signatures', async () => {
    const { root, act } = await retainedRigVerdict();
    seedStoredReviewVerdictAct(root, 1, JSON.stringify(act), { now: testClock.now(), foldSignoff: true, checkProjectHash: true });
    const original = read(root);
    const changes: ((p: JsonObject) => void)[] = [
      p => { (p.signoffs as JsonObject[]).at(-1)!.by = 'delegate'; },
      p => { (p.signoffs as JsonObject[]).at(-1)!.verbatim = 'Replacement words'; },
      p => { (p.signoffs as JsonObject[]).at(-1)!.at = '2020-01-01T00:00:00Z'; },
      p => { ((p.signoffs as JsonObject[]).at(-1)!.target as JsonObject).version = 2; },
      p => { ((p.signoffs as JsonObject[]).at(-1)!.target as JsonObject).verdict = 'versions[0].verdicts[99]'; },
      p => { (((p.signoffs as JsonObject[]).at(-1)!.target as JsonObject).review_package as JsonObject).sha256 = '0'.repeat(64); },
      p => { delete (p.review_acts as JsonObject[]).at(-1)!.signoff; },
      p => { (p.review_acts as JsonObject[]).at(-1)!.signoff = 0; },
      p => { (p.signoffs as JsonObject[]).push(structuredClone((p.signoffs as JsonObject[]).at(-1)!)); },
    ];
    for (const change of changes) {
      const candidate = structuredClone(original);
      change(candidate);
      expect(reviewActFindings(candidate).map(f => f.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
      write(root, candidate);
      const bytes = readFileSync(join(root, 'project.json'));
      expect(() => seedStoredReviewVerdictAct(root, 1, JSON.stringify(act), { now: testClock.now(), foldSignoff: true, checkProjectHash: true }))
        .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_LEDGER_INVALID' }));
      expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
    }
    write(root, original);
  }, 30_000);
}
