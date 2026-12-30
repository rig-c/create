import { describe, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startJobHost } from '@rig-c/review/job-host';
import { checkProject, testClock } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, waypoint } from './fixtures.ts';
import { clockedCli } from './helpers.ts';
import { seedHistoricalVerdictAct, seedHistoricalPendingAsk, seedStoredReviewVerdictAct } from './historical-review-fixture.ts';
import { framedRigPin } from './comment-anchor-shapes.ts';
import { openCreateJob } from '../src/job-host.ts';
import { acknowledgePublication, enqueuePublication, jobHash, readWriterBinding, reconcilePublication } from '../src/job-outbox.ts';
import { prepareLiveManifest, readPublished } from '../src/job-publication.ts';
import { registerCleanup, put, seedRig, setup, approveFrozenParts } from './helpers/rig-version.ts';

registerCleanup();

describe('#812/#929 historical live rig feedback and citation check', () => {
  test.each(['no route', 'routed', 'pinned comment'] as const)('%s', async mode => {
    const { dir: fixtureDir, args, load } = setup(true);
    const dir = realpathSync(fixtureDir);
    const words = '  Add a keyed wind motion.\r\n';
    const painting = readFileSync(join(dir, 'source/rig/images/rectangle.png'));
    writeFileSync(join(dir, 'inputs/painting.png'), painting);
    const project = load();
    project.inputs = [{
      path: 'inputs/painting.png', sha256: jobHash(painting),
      bytes: painting.length, origin: 'synthetic original painting', at: testClock.iso(),
    }];
    const signoffs = arr(project.signoffs);
    for (const signoff of signoffs.map(obj).filter(row => row.stage === 'interview')) delete obj(signoff.answer_hashes).motion;
    approveFrozenParts(dir, project, args);
    project.signoffs = [...signoffs, ...arr(project.signoffs)];
    const draft = obj(arr(project.drafts)[0]);
    const partsPath = String(obj(draft.parts).path);
    const draftRig = 'derived/drafts/synthetic-frozen/rig';
    cpSync(join(dir, 'source/rig'), join(dir, draftRig), { recursive: true });
    cpSync(join(import.meta.dir, '../templates/example-numbered/example-diff/recomposite_rig.png'), join(dir, partsPath, 'recomposite_rig.png'));
    const artifacts = [`${partsPath}/recomposite_rig.png`, ...['rig.json', 'motion.json', 'mesh_report.json'].map(name => `${draftRig}/${name}`)];
    Object.assign(draft, {
      kind: 'draft-rig', at: '2026-11-07T00:00:00Z', producer: { name: '@rig-c/parts', version: '2.52.0' },
      files: artifacts.map(path => ({ path, sha256: jobHash(readFileSync(join(dir, path))) })),
    });
    const partsSignoff = signoffs.map(obj).find(row => row.stage === 'parts-review')!;
    project.diff_map = { ...obj(partsSignoff.diff_map), by: 'agent', at: testClock.iso() };
    put(dir, 'project.json', project);
    expect(checkProject(dir).refusals).toEqual([]);
    const subjects = [{ kind: 'review-verdict', stage: 'rig-review' }] as const;
    const host = await openCreateJob(dir, { id: 'synthetic-owner', role: 'owner' }, testClock.now(), options => startJobHost({
      ...options, readPublished: async input => ({ ...await readPublished(input), subjects }),
    }));
    try {
      const runCli = async (...argv: string[]) => {
        const child = Bun.spawn([process.execPath, ...clockedCli(), ...argv], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
        const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        return { exit, stdout, stderr };
      };
      const cli = async (...argv: string[]): Promise<JsonObject> => {
        const { exit, stderr, stdout } = await runCli(...argv);
        expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' });
        return JSON.parse(stdout) as JsonObject;
      };
      expect(seedRig(args).exit).toBe(0);
      const binding = readWriterBinding(dir)!;
      const path = prepareLiveManifest(dir, load(), 1);
      const result = { path, selector: { kind: 'rig', version: 1 } } as const;
      const entry = enqueuePublication(dir, binding, result);
      const requestId = crypto.randomUUID();
      await reconcilePublication(dir, entry, async pending => {
        const response = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${binding.jobId}/api`, {
          method: 'POST', headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            schema: binding.identity.apiSchema, verb: 'publish', jobId: binding.jobId,
            requestId, idempotencyKey: requestId, expectedGeneration: host.session.status().generation, result,
            freeze: { kind: 'producer-held', holdId: pending.id, record: { path: 'project.json', sha256: pending.recordHash } },
          }),
        }));
        expect(await response.json()).toMatchObject({ ok: true });
        const published = host.session.status().publication!;
        acknowledgePublication(pending, published.publicationId, published.generation, requestId, subjects);
      });
      const publication = host.session.status().publication!;
      const pinnedWords = 'Adjust the wind pose here.';
      const pin = mode === 'pinned comment'
        ? framedRigPin(pinnedWords, {
            sourceHash: publication.source.sourceHash,
            modelHash: publication.source.model!.sha256, target: publication.source.package!.id,
          })
        : undefined;
      const general = mode === 'pinned comment' ? [] : [words];
      const ask = seedHistoricalPendingAsk(host, publication.publicationId, { kind: 'review-verdict', stage: 'rig-review' });
      const pageId = 'synthetic-page';
      const act = seedHistoricalVerdictAct(host, ask.askId, {
        stage: 'rig-review', verdict: 'changes-requested', words: '',
        general, ...(pin ? { feedback: [{ ...obj(pin.anchor), summary: pin.text }] } : {}),
      }, {
        capture: { png: `data:image/png;base64,${painting.toString('base64')}`, frame: 'setup',
          binding: { publicationId: publication.publicationId, instanceKey: publication.instanceKey,
            sourceHash: publication.source.sourceHash, pageId, askId: ask.askId, drawGeneration: 1, playerGeneration: 0 } },
      });
      testClock.set(act.at);
      const projectFile = join(dir, 'project.json');
      const beforeRetired = readFileSync(projectFile);
      const retiredCli = await runCli('review', '1', dir, '--from-review', act.actId, '--json');
      expect(retiredCli.exit).toBe(2);
      expect(retiredCli.stderr).toContain('NUMBERED_WRITER_REMOVED:');
      expect(readFileSync(projectFile)).toEqual(beforeRetired);

      const exported = host.session.readActExport(act.actId, false).toString('utf8');
      const seeded = seedStoredReviewVerdictAct(dir, 1, exported, { now: testClock.now() });
      const receipt = () => arr(load().review_acts).map(obj).find(row => row.actId === act.actId)!;
      if (mode === 'pinned comment') {
        expect(seeded.verdict).toMatchObject({ verdict: 'bounced', on_items: [] });
        expect(String(seeded.verdict.verbatim)).toContain(pinnedWords);
        expect(receipt()).not.toHaveProperty('feedback_route');
        expect(checkProject(dir).refusals).toEqual([]);
        return;
      }
      put(dir, 'source/config-next.json', { key: 'synthetic', requirements: 'requirements.json', motion: { animations_from: 'animations.json' } });
      put(dir, 'source/animations.json', { wind: { duration: 1, tracks: [] } });
      put(dir, 'source/citations.json', { motion: [{ entry: 'animations_from', guide: 'motion', quote: words }] });
      const second = ['2', dir, ...args.slice(2), '--answers', '1:0', '--citations', 'source/citations.json'];
      second[second.indexOf('--config') + 1] = 'source/config-next.json';
      if (mode === 'no route') {
        const snapshotBefore = readFileSync(projectFile);
        expect(seedRig(second).exit).toBe(0);
        const finding = checkProject(dir).refusals.find(f => f.code === 'QUOTE_NOT_FOUND')!;
        expect(finding).toBeDefined();
        expect(finding.message).toContain('interview.waypoints[motion].guide');
        for (const p of ['outputs/v2', 'evidence/v2', 'derived/review/v2']) rmSync(join(dir, p), { recursive: true, force: true });
        writeFileSync(projectFile, snapshotBefore);
        expect(seedRig(['2', dir, ...args.slice(2), '--answers', '1:0']).exit).toBe(0);
        expect(checkProject(dir).refusals).toEqual([]);
        return;
      }

      testClock.set(testClock.now() + 1000);
      const routedAt = testClock.iso();
      const route = { by: 'agent', at: routedAt, item: 'motion', comment_index: 0, verbatim: words };
      const currentRecord = load();
      arr(currentRecord.review_acts).map(obj).find(row => row.actId === act.actId)!.feedback_route = route;
      const motionGuide = obj(waypoint(currentRecord, 'motion').guide);
      motionGuide.additions = [...arr(motionGuide.additions ?? []), {
        by: 'user', at: routedAt, verbatim: words, value: null,
        source: 'polish feedback, v1', review_act: seeded.verdict.source!,
      }];
      put(dir, 'project.json', currentRecord);

      expect(checkProject(dir).feedback).toMatchObject([{ items: { user: 0, delegated: 0, not_asked: 1 } }]);
      const changedRoute = load();
      obj(arr(changedRoute.review_acts).map(obj).find(row => row.actId === act.actId)!.feedback_route).verbatim = 'Edited owner words';
      expect(checkProject(dir, changedRoute).refusals.map(f => f.code)).toContain('REVIEW_FEEDBACK_ROUTE_INVALID');
      const changedGuide = load();
      arr(obj(waypoint(changedGuide, 'motion').guide).additions).pop();
      expect(checkProject(dir, changedGuide).refusals.map(f => f.code)).toContain('FEEDBACK_NOT_ADDED');

      const next = await cli('next', dir, '--json');
      expect(arr(next.refusals).map(row => obj(row).code)).toContain('SIGNOFF_ANSWERS_STALE');
      put(dir, 'owner-sign.txt', 'Approve the current motion guide.');
      await cli('signoff', 'plan-approved', dir, '--by', 'user', '--owner-chat', join(dir, 'owner-sign.txt'),
        '--said-at', testClock.iso(), '--relayed-by', 'agent', '--json');
      expect(arr((await cli('next', dir, '--json')).refusals)).toEqual([]);

      put(dir, 'source/citations.json', { motion: [{ entry: 'animations_from', guide: 'motion', quote: `「${words}」` }] });
      const before = readFileSync(projectFile);
      expect(seedRig(second).exit).toBe(0);
      const badQuote = checkProject(dir).refusals.find(f => f.code === 'QUOTE_NOT_FOUND')!;
      expect(badQuote).toBeDefined();
      expect(badQuote.message.split('\n')).toContain('  Removing the outer marks 「」 would match interview.waypoints[motion].guide.additions[0].verbatim exactly. Quote that field verbatim.');
      for (const p of ['outputs/v2', 'evidence/v2', 'derived/review/v2']) rmSync(join(dir, p), { recursive: true, force: true });
      writeFileSync(projectFile, before);
      put(dir, 'source/citations.json', { motion: [{ entry: 'animations_from', guide: 'motion', quote: words }] });

      const version = JSON.parse(seedRig(second).stdout) as JsonObject;
      expect(version.answers_feedback).toEqual([{ version: 1, verdict: 0 }]);
      expect(obj(obj(version.provenance).sections).motion).toEqual([{ entry: 'animations_from', guide: 'motion', quote: words }]);
      expect(checkProject(dir).refusals).toEqual([]);
    } finally {
      host.stop();
    }
  }, 30_000);
});
