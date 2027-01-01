import { expect } from 'bun:test';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reconcileCreateJob } from '../src/job-host.ts';
import { draftPublishedContext, prepareDraftManifest } from '../src/job-publication.ts';
import { pendingPublications } from '../src/job-outbox.ts';
import { prepareDraftIntent, publishCommittedVersion, takePendingNotices } from '../src/job-writer.ts';
import { checkProject } from '../src/check.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import type { JsonObject } from '../src/templates.ts';
import { draftArgs, fixture, read, trackPartsActHost } from './parts-act-fixture.ts';
import { cli, expectCliOk } from './parts-act-cli.ts';
import { bound, ingestSyntheticFetch, openHistoricalPartsJob, publishHistoricalDraft, readyForVerdict, submit } from './parts-act-historical.ts';

export async function reconcilesFailedRebuildPublication(): Promise<void> {
  const { root, host } = await bound();
  const originalVerdict = await submit(root, host);
  expect(ingestSyntheticFetch(root, originalVerdict).exit).toBe(0);
  cpSync(join(root, 'derived/drafts/chain'), join(root, 'derived/drafts/rebuilt'), { recursive: true });
  const snapshot = JSON.parse(readFileSync(join(root, 'evidence/structure-chain.json'), 'utf8')) as JsonObject;
  snapshot.draft_id = 'rebuilt';
  (snapshot.config as JsonObject).path = 'derived/drafts/rebuilt/config.json';
  writeFileSync(join(root, 'evidence/structure-rebuilt.json'), JSON.stringify(snapshot));
  writeFileSync(join(root, 'review-draft-rebuilt.json'), '{}\n');
  // View-only draft registration defers auto-publish; publishCommittedVersion defers into the outbox on manifest conflict (create#844).
  expect(seedRetainedDraft(draftArgs(root, 'rebuilt'), Date.now()).exit).toBe(0);
  expect(prepareDraftIntent(root, readFileSync(join(root, 'project.json')), 'rebuilt')).toMatchObject({
    intent: null,
    deferred: expect.stringContaining('no owner ask is ready'),
  });
  expect((read(root).drafts as JsonObject[]).map(draft => draft.id)).toEqual(['chain', 'rebuilt']);
  publishCommittedVersion(root, 'rebuilt');
  const notices = takePendingNotices();
  expect(notices[0]).toMatch(/^WARN JOB_PUBLISH_PENDING: project\.json: drafts\[rebuilt\] is recorded .*\(JOB_PUBLICATION_INVALID: /);
  const pending = pendingPublications(root);
  expect(pending.length).toBe(1);
  expect(pending[0]!.failure?.code).toBe('JOB_PUBLICATION_INVALID');
  rmSync(join(root, 'review-draft-rebuilt.json'));
  expect(await reconcileCreateJob(root)).toBe(1);
  expect(host.session.status().publication!.source.selector).toEqual({ kind: 'draft', id: 'rebuilt' });
  expectCliOk(await cli(root, ['job', 'close']));
  const current = read(root);
  const duplicateCandidate: JsonObject = {
    ...current,
    drafts: [...(current.drafts as JsonObject[]), (current.drafts as JsonObject[])[1]!],
  };
  expect(checkProject(root, duplicateCandidate, { now: Date.now() }).refusals.map(f => f.code)).toContain('DRAFT_RIG_MALFORMED');
}

export function unboundDraftAllocatesNoOutbox(): void {
  const root = fixture();
  const result = seedRetainedDraft(draftArgs(root), Date.now());
  expect(result.exit).toBe(0);
  expect(existsSync(join(root, '.rig-create-review'))).toBe(false);
  expect(read(root).review_job).toBeUndefined();
}

export async function publishesStandaloneDraftWithoutModel(): Promise<void> {
  const root = fixture();
  rmSync(join(root, 'derived/drafts/chain/out/check'), { recursive: true });
  const host = await openHistoricalPartsJob(root, 'synthetic-owner');
  trackPartsActHost(host);
  expect(seedRetainedDraft(draftArgs(root), Date.now()).exit).toBe(0);
  await publishHistoricalDraft(root, host, 'chain');
  expect(host.session.status().publication!.source.model).toBeNull();
  await readyForVerdict(root, host);
  const act = await submit(root, host);
  expect(ingestSyntheticFetch(root, act).exit).toBe(0);
}

export async function bindsBuildRootDraft(): Promise<void> {
  const root = fixture();
  const draft = join(root, 'derived/drafts/chain');
  cpSync(join(draft, 'input'), join(draft, 'build'), { recursive: true });
  cpSync(join(draft, 'out'), join(draft, 'build/rig'), { recursive: true });
  cpSync(join(draft, 'out/check'), join(draft, 'build/check'), { recursive: true });
  rmSync(join(draft, 'build/rig/check'), { recursive: true });
  const host = await openHistoricalPartsJob(root, 'synthetic-owner');
  trackPartsActHost(host);
  const result = seedRetainedDraft(['chain', root, '--config', 'derived/drafts/chain/config.json', '--from', 'derived/drafts/chain/build'], Date.now());
  expect(result.exit).toBe(0);
  await publishHistoricalDraft(root, host, 'chain');
  expect(host.session.status().publication!.source.parts!.manifest.path).toBe('derived/drafts/chain/build/parts.json');
  expect(host.session.status().publication!.source.model!.path).toBe('derived/drafts/chain/build/check/build/skeleton.model.json');
  await readyForVerdict(root, host);
  const act = await submit(root, host);
  expect(ingestSyntheticFetch(root, act).exit).toBe(0);
}

export function bindsPaintingToDraftPublication(): void {
  const root = fixture(true);
  const manifestPath = join(root, 'review-draft-chain.json');
  rmSync(manifestPath, { force: true });

  // 1. Missing inputs[0] registration is refused before writing review-draft-chain.json
  const missingInputs = read(root);
  missingInputs.inputs = [];
  expect(() => draftPublishedContext(root, missingInputs, 'chain')).toThrow(
    expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }),
  );
  expect(() => prepareDraftManifest(root, missingInputs, 'chain')).toThrow(
    expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }),
  );
  expect(existsSync(manifestPath)).toBe(false);

  // 2. Drifted painting bytes on disk are refused when rehashing inputs[0] at publish time
  const originalPainting = readFileSync(join(root, 'inputs/painting.png'));
  writeFileSync(join(root, 'inputs/painting.png'), Buffer.concat([originalPainting, Buffer.from([0x00])]));
  expect(() => draftPublishedContext(root, read(root), 'chain')).toThrow(
    expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }),
  );
  expect(() => prepareDraftManifest(root, read(root), 'chain')).toThrow(
    expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }),
  );
  expect(existsSync(manifestPath)).toBe(false);

  // 3. Missing painting file on disk is refused before writing review-draft-chain.json
  rmSync(join(root, 'inputs/painting.png'));
  expect(() => prepareDraftManifest(root, read(root), 'chain')).toThrow(
    expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }),
  );
  expect(existsSync(manifestPath)).toBe(false);

  // 4. Restoring exact registered painting bytes succeeds, writes producer.source, and seals inputs/painting.png
  writeFileSync(join(root, 'inputs/painting.png'), originalPainting);
  const project = read(root);
  const context = draftPublishedContext(root, project, 'chain');
  const expectedPainting = (project.inputs as JsonObject[])[0]!;
  expect(context.files).toContainEqual({
    path: String(expectedPainting.path),
    sha256: String(expectedPainting.sha256),
  });
  const writtenManifest = prepareDraftManifest(root, project, 'chain');
  expect(writtenManifest).toBe('review-draft-chain.json');
  const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as JsonObject;
  expect(parsed.producer).toEqual({
    config: 'derived/drafts/chain/config.json',
    parts: 'derived/drafts/chain/input',
    source: 'inputs/painting.png',
  });
}
