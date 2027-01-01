import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startJobHost } from '@rig-c/review/job-host';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { inputCommand } from '../src/inputs.ts';
import { openCreateJob, openDraftPublication, reconcileCreateJob } from '../src/job-host.ts';
import { acknowledgePublication, enqueuePublication, failPublication, jobHash, pendingPublications, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { prepareLiveManifest, readPublished } from '../src/job-publication.ts';
import { plantHistoricalAdvance } from './fixtures.ts';
import type { JsonObject } from '../src/templates.ts';
import { seedHistoricalPendingAsk } from './historical-review-fixture.ts';
import { seedRetainedDirectionPost, seedRetainedScene } from './numbered-seed.ts';
import { cli, read, type JobOpenFixture } from './job-open-ask-fixture.ts';
import { latestReceipt, page, publication, publishedLine, WORDS } from './job-open-ask-page.ts';

export function registerRetainedPublicationTests({ roots, registeredRig, open }: JobOpenFixture): void {
  function registeredPost(advance = true): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-post-')));
    roots.push(root);
    cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/4-direction-post'), root, { recursive: true });
    mkdirSync(join(root, 'inputs'), { recursive: true });
    for (const path of ['inputs/background.png', 'evidence/scene-citations.json', 'evidence/direction-input.json']) {
      cpSync(join(import.meta.dir, '../templates/example-chain', path), join(root, path));
    }
    inputCommand(['add', 'inputs/background.png', root, '--origin', 'synthetic plate'], EXAMPLE_NOW);
    seedRetainedScene(['write', '--rig', '1', '--background', 'inputs/background.png', '--citations-file', 'evidence/scene-citations.json', root], EXAMPLE_NOW);
    seedRetainedDirectionPost(['write', '2', root, '--file', 'evidence/direction-input.json', '--rig', '1'], EXAMPLE_NOW);
    if (advance) {
      const project = read(root);
      plantHistoricalAdvance(root, project, 'direction-review', EXAMPLE_NOW);
      writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
    }
    return root;
  }

  test.each(['rig', 'post'] as const)('current project publishes retained %s for viewing and comments without asks', async kind => {
    const root = kind === 'rig' ? registeredRig() : registeredPost(false);
    const file = join(root, 'project.json');
    writeFileSync(file, `${JSON.stringify({ ...read(root), current: {} }, null, 2)}\n`);
    const version = kind === 'rig' ? 1 : 2;
    const opening = await open(root, ['--rig', String(version)]);
    expect(opening.lines).toEqual([publishedLine(`${kind} v${version} published`, root)]);
    expect(latestReceipt(root).subjects).toEqual([]);
    const person = await page(root, opening.url, 0);
    expect(person.asks).toEqual([]);
    expect(await person.inspect()).toMatchObject({ capabilities: { playback: true, preRig: false } });
    expect(await person.comment(WORDS)).toMatchObject({ kind: 'comments', publicationId: person.head.publicationId,
      source: { selector: { kind, version } }, value: { comments: [{ text: WORDS }] } });
    const before = readFileSync(file);
    const again = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']);
    expect(again).toEqual({ exit: 0, stderr: '', stdout: `${opening.url.href}\n${publishedLine(`${kind} v${version} already published`, root)}\n` });
    expect(latestReceipt(root).publicationId).toBe(person.head.publicationId as string);
    expect(readFileSync(file)).toEqual(before);
    if (kind === 'post') {
      const receipt = latestReceipt(root);
      const writer = seedRetainedDirectionPost(['write', '3', root, '--file', 'evidence/direction-input.json', '--rig', '1'], EXAMPLE_NOW);
      expect(writer).toMatchObject({ exit: 0 });
      expect(writer.stdout).toContain('direction: v3 committed without publishing');
      expect((read(root).versions as JsonObject[]).at(-1)).toMatchObject({ n: 3, kind: 'post', rig_version: 1 });
      expect(latestReceipt(root)).toEqual(receipt);
      const after = await publication(root, opening.url, 0);
      expect(after.head.publicationId).toBe(person.head.publicationId);
      expect(after.asks).toEqual([]);
      expect(pendingPublications(root)).toEqual([]);
    }
  }, 30_000);

  test('current numbered open and old outbox replay keep immutable verdict subjects without reissuing an ask', async () => {
    const root = registeredRig('rig-review', project => { project.current = {}; });
    const subjects = [{ kind: 'review-verdict', stage: 'rig-review' }] as const;
    const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, EXAMPLE_NOW, options => startJobHost({
      ...options, readPublished: async input => ({ ...await readPublished(input), subjects }),
    }));
    try {
      const binding = readWriterBinding(root)!;
      const result = { path: prepareLiveManifest(root, read(root), 1), selector: { kind: 'rig' as const, version: 1 } };
      const entry = enqueuePublication(root, binding, result);
      entry.generation = host.session.status().generation;
      failPublication(root, entry, null);
      const attempt = jobHash(JSON.stringify([entry.id, entry.recordHash]));
      const response = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${host.session.jobId}/api`, {
        method: 'POST', headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
        body: JSON.stringify({ schema: binding.identity.apiSchema, verb: 'publish', jobId: binding.jobId,
          requestId: attempt, idempotencyKey: attempt, expectedGeneration: entry.generation, result,
          freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } } }),
      }));
      const reply = await response.json() as { ok: boolean; error?: unknown; value: { publicationId: string; generation: number } };
      expect(reply.error).toBeUndefined();
      expect(reply.ok).toBe(true);
      const { publicationId, generation } = reply.value;
      acknowledgePublication(entry, publicationId, generation, attempt, subjects);
      const prior = latestReceipt(root);
      const before = readFileSync(join(root, 'project.json'));
      expect(await openDraftPublication(root, host, EXAMPLE_NOW)).toEqual([publishedLine('rig v1 already published', root)]);
      expect(host.session.status().pending).toEqual([]);
      expect(await reconcileCreateJob(root)).toBe(1);
      expect(host.session.status()).toMatchObject({ generation, publication: { publicationId }, pending: [] });
      expect(latestReceipt(root)).toEqual(prior);
      expect(pendingPublications(root)).toEqual([]);
      expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    } finally { host.stop(); }
  }, 20_000);

  test.each(['signoff', 'checkpoint', 'both'] as const)('#467 replaces an unchanged persisted legacy post head carrying %s asks', async extra => {
    const root = registeredPost();
    const subjects: import('@rig-c/review/job-host').JobSubject[] = [
      { kind: 'review-verdict', stage: 'direction-review' },
      ...(extra !== 'checkpoint' ? [{ kind: 'signoff' as const, stage: 'direction-review' }] : []),
      ...(extra !== 'signoff' ? [{ kind: 'checkpoint' as const, checkpointId: 'camera' }] : []),
    ];
    // Seed an authentic persisted package head through the public producer reader
    // and host API. Only the old declared subjects differ; no act is invented.
    const legacy = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, Date.now(), options => startJobHost({
      ...options, readPublished: async input => ({ ...await readPublished(input), subjects }),
    }));
    let previousId: string;
    const saved = readFileSync(join(root, 'project.json'));
    try {
      const binding = readWriterBinding(root)!;
      const result = { path: prepareLiveManifest(root, read(root), 2), selector: { kind: 'post' as const, version: 2, rigVersion: 1 } };
      const entry = enqueuePublication(root, binding, result);
      const requestId = randomUUID();
      const response = await legacy.ports.handleJobApi(new Request(`${legacy.origin}/jobs/${legacy.session.jobId}/api`, {
        method: 'POST', headers: { authorization: `Bearer ${legacy.session.hostCredentials().agent}`, 'content-type': 'application/json' },
        body: JSON.stringify({ schema: binding.identity.apiSchema, verb: 'publish', jobId: legacy.session.jobId,
          requestId, idempotencyKey: requestId, expectedGeneration: legacy.session.status().generation, result,
          freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: jobHash(saved) } } }),
      }));
      const reply = await response.json() as { ok: boolean; error?: unknown; value: { publicationId: string; generation: number } };
      expect(reply.error).toBeUndefined();
      expect(reply.ok).toBe(true);
      previousId = reply.value.publicationId;
      acknowledgePublication(entry, previousId, reply.value.generation, requestId, subjects);
      for (const subject of subjects) {
        seedHistoricalPendingAsk(legacy, previousId, subject);
      }
      expect(legacy.session.status().pending.map(ask => ask.subject)).toEqual(expect.arrayContaining(subjects));
      expect(legacy.session.status().pending).toHaveLength(subjects.length);
      expect(readAcknowledgedPublication(root, binding.jobId, previousId)!.subjects).toEqual(subjects);
      expect(readFileSync(join(root, 'project.json'))).toEqual(saved);
    } finally { legacy.stop(); }

    const reopened = await open(root, ['--rig', '2']);
    expect(reopened.lines).toEqual([publishedLine('post v2 published', root)]);
    const current = await publication(root, reopened.url, 0);
    expect(current.head.publicationId).not.toBe(previousId!);
    expect(current.asks).toEqual([]);
    expect((current.head.source as JsonObject).projectHash).toBe(jobHash(saved));
    expect(readFileSync(join(root, 'project.json'))).toEqual(saved);
    expect(pendingPublications(root)).toEqual([]);
  }, 20_000);

  test.each([false, true])('a numbered post page opens without asks and reopens idempotently (advanced=%s)', async advanced => {
    const root = registeredPost(advanced);
    const opening = await open(root, ['--rig', '2']);
    expect(opening.lines).toEqual([publishedLine('post v2 published', root)]);
    const current = await publication(root, opening.url, 0);
    expect((current.head.source as JsonObject).selector).toEqual({ kind: 'post', version: 2, rigVersion: 1 });
    expect(current.asks).toEqual([]);
    const refreshedId = latestReceipt(root).publicationId;
    const saved = readFileSync(join(root, 'project.json'));
    const again = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', '2']);
    expect({ exit: again.exit, stderr: again.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(again.stdout.trim().split('\n').slice(1)).toEqual([`job: post v2 already published (publication ${refreshedId})`]);
    expect((await publication(root, opening.url, 0)).head.publicationId).toBe(current.head.publicationId);
    expect(readFileSync(join(root, 'project.json'))).toEqual(saved);
    expect(pendingPublications(root)).toEqual([]);
  }, 20_000);
}
