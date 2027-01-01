import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startJobHost } from '@rig-c/review/job-host';
import { openCreateJob, openDraftPublication, openRecordPublication, publishPending, reconcileCreateJob } from '../src/job-host.ts';
import { enqueuePublication, jobHostStateRoot, pendingPublications, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { draftPublicationContext } from '../src/job-publication.ts';
import { draftPublicationResult } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { cli, read, restorePartsReviewArrival, type JobOpenFixture } from './job-open-ask-fixture.ts';
import { page, publishedLine } from './job-open-ask-page.ts';

export function registerReopenTests({ roots, partsReview, open }: JobOpenFixture): void {
  test('a binding copied from another root is replaced: the copy opens its own job and never attaches the original host', async () => {
    const original = await partsReview();
    const first = await open(original);
    const copy = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-copy-')));
    roots.push(copy);
    rmSync(copy, { recursive: true });
    cpSync(original, copy, { recursive: true });
    expect(readWriterBinding(copy)!.identity.root).toBe(original);
    const copied = await open(copy);
    expect(copied.lines).toEqual([publishedLine('draft chain published', copy)]);
    const binding = readWriterBinding(copy)!;
    expect(binding.identity.root).toBe(copy);
    expect(binding.identity.stateDir).toBe(join(jobHostStateRoot(copy), 'host'));
    expect(copied.url.origin === first.url.origin).toBe(false);
    expect((read(copy).review_job as JsonObject).jobId).toBe(binding.jobId);
    // The original job still has its own view-only publication with no asks.
    const person = await page(original, first.url, 0);
    expect(person.asks).toHaveLength(0);
    expect((read(original).review_job as JsonObject).origin).toBe(first.url.origin);
  }, 20_000);

  test('publish and reopen send no ask or ask-batch requests and never emit JOB_ASK_REFUSED or JOB_ASK_INVALID', async () => {
    const root = await partsReview();
    const verbs: string[] = [];
    const wrapHost = async (options: Parameters<typeof startJobHost>[0]) => {
      const started = await startJobHost(options);
      const origHandle = started.ports.handleJobApi.bind(started.ports);
      return {
        ...started,
        ports: {
          ...started.ports,
          handleJobApi: async (request: Request) => {
            const body = await request.clone().json() as { verb?: string };
            verbs.push(String(body.verb ?? ''));
            return origHandle(request);
          },
        },
      };
    };
    const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, Date.now(), wrapHost, true);
    try {
      const binding = readWriterBinding(root)!;
      const draftEntry = enqueuePublication(root, binding, draftPublicationResult('chain'));
      await reconcileCreateJob(root, item => publishPending(item, undefined, undefined, opts => wrapHost(opts)));
      const draftPubId = host.session.status().publication!.publicationId;
      expect(readAcknowledgedPublication(root, binding.jobId, draftPubId)?.subjects).toEqual([]);
      expect(host.session.status().pending).toEqual([]);
      expect(verbs.every(verb => verb === 'next' || verb === 'progress' || verb === 'publish')).toBe(true);
      expect(verbs).toContain('publish');

      verbs.length = 0;
      const draftReopen = await openDraftPublication(root, host, Date.now());
      expect(draftReopen).toEqual([`job: draft chain already published (publication ${draftPubId})`]);
      expect(verbs).toEqual([]);
      expect(draftEntry.id).toBeTruthy();

      verbs.length = 0;
      const planEntry = enqueuePublication(root, binding, { kind: 'plan' });
      await reconcileCreateJob(root, item => publishPending(item, undefined, undefined, opts => wrapHost(opts)));
      const planPubId = host.session.status().publication!.publicationId;
      expect(planEntry.id).toBeTruthy();
      expect(host.session.status().pending).toEqual([]);
      expect(verbs.every(verb => verb === 'next' || verb === 'progress' || verb === 'publish')).toBe(true);
      expect(verbs).toContain('publish');

      verbs.length = 0;
      const planLines = await openRecordPublication(root, host, undefined, true, Date.now());
      expect(planLines).toEqual([`job: plan already published (publication ${planPubId})`]);
      expect(verbs).toEqual([]);
    } finally { host.stop(); }
  }, 20_000);

  test('unready parts-review draft context warns by name and leaves the public map repair writer usable', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-diffmap-')));
    roots.push(root);
    cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
    expect((await cli(root, ['structure-snapshot', root, '--draft', 'chain', '--out', 'evidence/structure-chain.json'])).exit).toBe(0);
    restorePartsReviewArrival(root);
    cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(root, 'evidence/diff-components.json'));
    const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, Date.now());
    const before = readFileSync(join(root, 'project.json'));
    try {
      const warnings: import('../src/check.ts').Finding[] = [];
      expect(draftPublicationContext(root, read(root), 'chain', warnings).subjects).toEqual([]);
      expect(warnings.map(finding => finding.code)).toEqual(['DIFF_MAP_MISSING']);
      expect(host.session.status().publication).toBeNull();
      expect(host.session.status().pending).toEqual([]);
      expect(pendingPublications(root)).toEqual([]);
      expect(readFileSync(join(root, 'project.json'))).toEqual(before);
      const triaged = await cli(root, ['diff-classes', root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent']);
      expect(triaged.exit).toBe(0);
      expect(draftPublicationContext(root, read(root), 'chain').subjects).toEqual([]);
      expect(pendingPublications(root)).toEqual([]);
    } finally { host.stop(); }
  });
}
