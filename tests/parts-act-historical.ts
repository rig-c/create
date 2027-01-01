import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JobAct, JobPartOutcome, JobVerdict } from '../node_modules/@rig-c/review/src/job-contract.ts';
import { startJobHost, type JobOwnerHost } from '@rig-c/review/job-host';
import { openCreateJob } from '../src/job-host.ts';
import { agentCall } from '../src/job-acts.ts';
import { partsEnumerator, prepareDraftManifest, readPublished } from '../src/job-publication.ts';
import { acknowledgePublication, enqueuePublication, jobHash, readWriterBinding, reconcilePublication } from '../src/job-outbox.ts';
import { diffClassesCommand } from '../src/diff-classes.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { seedHistoricalVerdictAct, seedHistoricalPendingAsk, seedStoredPartsVerdictAct } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { draftArgs, fixture, read, retainPartsReviewArrival, trackPartsActHost } from './parts-act-fixture.ts';

export async function openHistoricalPartsJob(root: string, reviewer = 'synthetic-owner') {
  return openCreateJob(root, { id: reviewer, role: 'owner' }, Date.now(), options => startJobHost({
    ...options,
    readPublished: async input => {
      const context = await readPublished(input);
      const sel = input.result.selector;
      return sel?.kind === 'draft' && 'id' in sel
        ? { ...context, subjects: [{ kind: 'parts-verdict', draftId: sel.id }] }
        : context;
    },
  }));
}
export async function publishHistoricalDraft(root: string, host: JobOwnerHost, draftId = 'chain'): Promise<void> {
  const project = read(root);
  const result = { path: prepareDraftManifest(root, project, draftId), selector: { kind: 'draft' as const, id: draftId } };
  const binding = readWriterBinding(root)!;
  const entry = enqueuePublication(root, binding, result);
  const requestId = randomUUID();
  await reconcilePublication(root, entry, async pending => {
    const reply = await agentCall(host, {
      schema: binding.identity.apiSchema,
      verb: 'publish',
      requestId,
      idempotencyKey: requestId,
      expectedGeneration: host.session.status().generation,
      result,
      freeze: { kind: 'producer-held', holdId: pending.id, record: { path: 'project.json', sha256: pending.recordHash } },
    });
    expect(reply.error).toBeUndefined();
    expect(reply.ok).toBe(true);
    const pub = host.session.status().publication!;
    acknowledgePublication(pending, pub.publicationId, pub.generation, requestId, [{ kind: 'parts-verdict', draftId }]);
  });
}
export async function bound(ready = true, reviewer = 'synthetic-owner') {
  const root = fixture();
  const host = await openHistoricalPartsJob(root, reviewer);
  trackPartsActHost(host);
  const result = seedRetainedDraft(draftArgs(root), Date.now());
  expect(result.exit).toBe(0);
  await publishHistoricalDraft(root, host, 'chain');
  expect(host.session.status().publication?.source.selector).toEqual({ kind: 'draft', id: 'chain' });
  expect(host.session.status().publication!.source.parts!.images.map(({ path, role }) => ({ path, role })))
    .toEqual(partsEnumerator.enumerate(join(root, 'derived/drafts/chain/input')));
  if (ready) await readyForVerdict(root, host);
  return { root, host };
}

function prepTime(project: JsonObject): number {
  // Exclude runtime-registered drafts: Review stamps acts on the wall clock, so setup anchors to retained checkpoint dates and *_SINCE.
  const records = [
    ...(Array.isArray(project.inputs) ? project.inputs : []),
    ...(Array.isArray(project.advances) ? project.advances : []),
    ...(Array.isArray(project.signoffs) ? project.signoffs : []),
  ];
  const times = records
    .map(entry => (entry && typeof entry === 'object' && !Array.isArray(entry) ? Date.parse(String((entry as JsonObject).at)) : NaN))
    .filter(Number.isFinite);
  return Math.max(EXAMPLE_ANCHOR, ...times) + 1_000;
}

export async function readyForVerdict(root: string, host: JobOwnerHost): Promise<void> {
  const prepNow = prepTime(read(root));
  structureSnapshotCommand([root, '--draft', 'chain', '--out', 'evidence/structure-chain.json']);
  diffClassesCommand([root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'], prepNow);
  retainPartsReviewArrival(root, prepNow);
  await publishHistoricalDraft(root, host, 'chain');
}
export async function submit(
  root: string,
  host: JobOwnerHost,
  verdict: Extract<JobVerdict, 'approved' | 'changes-requested'> = 'approved',
  outcome: JobPartOutcome = 'clean',
  mesh: JobPartOutcome = outcome,
  showLayers = false,
): Promise<JobAct> {
  const publication = host.session.status().publication!;
  const asked = seedHistoricalPendingAsk(host, publication.publicationId, { kind: 'parts-verdict', draftId: 'chain' });
  const pageId = randomUUID();
  const ui = (route: string, body: object) => new Request(`${host.origin}/jobs/${host.session.jobId}/ui/${route}`, { method: 'POST',
    headers: { origin: host.origin, 'X-Review-Capability': host.session.hostCredentials().ui, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const displayed = await host.ports.ackDisplayed(host.session.jobId, ui('displayed', { publicationId: publication.publicationId, pageId, sourceHash: publication.source.sourceHash }));
  expect(displayed.ok ? undefined : displayed.error.code).toBeUndefined();
  expect(displayed.ok).toBe(true); if (!displayed.ok) throw Error(displayed.error.code);
  let issues: Record<string, unknown>[] = [];
  if (verdict === 'changes-requested') {
    const firstPart = publication.source.parts!.images.find(img => img.role === 'part')!;
    const partName = firstPart.path.slice('parts/'.length, -'.png'.length);
    const partsDir = dirname(join(root, publication.source.parts!.manifest.path));
    const partBytes = readFileSync(join(partsDir, firstPart.path));
    const width = partBytes.readUInt32BE(16), height = partBytes.readUInt32BE(20);
    const cropSha = jobHash(partBytes);
    const entryBase = host.session.displayPublication(publication.publicationId).routes.entry;
    const rawIssue = {
      schema: 'rig-review-parts-comment/2',
      id: 'issue-1',
      summary: mesh === 'flagged' ? 'Synthetic mesh finding.' : outcome === 'flagged' ? 'Synthetic edge finding.' : 'Synthetic part finding.',
      parts: [{ name: partName, imageHash: firstPart.sha256 }],
      sourceHash: publication.source.sourceHash,
      rigRegion: { x: 0, y: 0, width, height },
      imageRegion: null,
      view: {
        mode: 'assembled',
        camera: { zoom: 1, center: { x: 0, y: 0 }, viewport: { width: 800, height: 600 } },
        cameraSync: true,
        referenceCamera: null,
        background: 'checker',
        alpha: false,
        footprints: true,
        mesh: mesh === 'flagged',
        ...(showLayers ? { visibleLayers: [
          { name: partName, imageHash: firstPart.sha256 },
          ...publication.source.parts!.images.filter(img => img.role === 'part' && img !== firstPart).slice(0, 1)
            .map(img => ({ name: img.path.slice('parts/'.length, -'.png'.length), imageHash: img.sha256 })),
        ] } : {}),
      },
      crop: {
        path: `comment-crops/${cropSha}.png`,
        sha256: cropSha,
        png: `data:image/png;base64,${partBytes.toString('base64')}`,
        width,
        height,
      },
      nativeCrop: null,
    };
    const cropRes = await fetch(`${host.origin}${entryBase}api/stage-parts/comment`, {
      method: 'POST',
      headers: {
        origin: host.origin,
        'X-Review-Capability': host.session.hostCredentials().ui,
        'content-type': 'application/json',
      },
      body: JSON.stringify(rawIssue),
    });
    expect(cropRes.status).toBe(200);
    const prepared = await cropRes.json() as { comment: Record<string, unknown> };
    issues = [prepared.comment];
  }
  return seedHistoricalVerdictAct(host, asked.askId, { verdict, issues, words: '  Synthetic parts review.\r\n' });
}

export function expectAtomicRefusal(root: string, code: string, action: () => unknown): void {
  const before = readFileSync(join(root, 'project.json'));
  expect(action).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  expect(readdirSync(root).filter(name => name.startsWith('.parts-review-'))).toEqual([]);
}

export function ingestSyntheticFetch(root: string, act: JobAct) {
  const seeded = seedStoredPartsVerdictAct(root, act as unknown as JsonObject, {
    now: Date.now(),
    checkProjectHash: true,
    checkAck: true,
    checkArrival: true,
  });
  return { exit: 0, stdout: JSON.stringify(seeded) };
}
