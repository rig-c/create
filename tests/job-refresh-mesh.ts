import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { jobHash, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { readPublished } from '../src/job-publication.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { USAGE_EXIT } from '../src/refusal.ts';
import { seedStoredPartsSignoff, seedStoredPartsVerdictAct } from './historical-review-fixture.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { checkProject, cli, expectExit0, partsIssue, read, REFRESH_FLOW_TIMEOUT_MS, write, type RefreshFixture } from './job-refresh-fixture.ts';

const MESH_DRAFT = 'mesh-preview';
const MESH_WORDS = '  Keep the silhouette.\r\nAdjust the synthetic mesh edge.  \r\n';

async function recordMeshPreview(root: string, id: string, model: boolean): Promise<void> {
  const path = `derived/drafts/${id}`;
  cpSync(join(root, 'derived/drafts/chain'), join(root, path), { recursive: true });
  if (!model) rmSync(join(root, path, 'out/check'), { recursive: true });
  expect(seedRetainedDraft([id, root, '--config', `${path}/config.json`, '--from', `${path}/out`, '--parts', `${path}/input`], testClock.now()).exit).toBe(0);
}

export function registerMeshPreviews(test: typeof import('bun:test').test, fixture: RefreshFixture): void {
  const { copy, open, openLegacyDraftVerdict, page } = fixture;

  async function riggingPreview(model = false) {
    const root = copy('3-rig-review', project => {
      project.stage = 'rigging';
      project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
    });
    await recordMeshPreview(root, MESH_DRAFT, model);
    expect(checkProject(root).effective_stage).toBe('rigging');
    const opening = await open(root, ['--draft', MESH_DRAFT]);
    return { root, opening };
  }

  test('#712B model-backed rigging draft publishes the model without a verdict ask', async () => {
    const { root, opening } = await riggingPreview(true);
    const view = await page(root, opening.url, 0);
    expect(opening.lines).toEqual([`job: draft ${MESH_DRAFT} published (publication ${view.head.publicationId})`]);
    expect(view.asks).toEqual([]);
    expect(view.head.source).toMatchObject({ selector: { kind: 'draft', id: MESH_DRAFT }, model: {
      path: `derived/drafts/${MESH_DRAFT}/out/check/build/skeleton.model.json`,
    } });
    expect(readAcknowledgedPublication(root, readWriterBinding(root)!.jobId, String(view.head.publicationId))?.subjects).toEqual([]);
  }, REFRESH_FLOW_TIMEOUT_MS);

  async function riggingLegacyVerdictPreview() {
    const root = copy('3-rig-review', project => {
      project.stage = 'rigging';
      project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
    });
    await recordMeshPreview(root, MESH_DRAFT, false);
    expect(checkProject(root).effective_stage).toBe('rigging');
    const opening = await openLegacyDraftVerdict(root, MESH_DRAFT);
    return { root, opening };
  }

  async function reviewedMeshPreview(verdict: 'approved' | 'changes-requested') {
    const { root, opening } = await riggingLegacyVerdictPreview();
    const subject = { kind: 'parts-verdict', draftId: MESH_DRAFT } as const;
    const view = await page(root, opening.url, 1);
    expect(view.asks.map(ask => ask.subject)).toEqual([subject]);
    const source = view.head.source as JsonObject;
    const { sourceHash } = source;
    if (typeof sourceHash !== 'string') throw new Error('Review did not publish a source hash');
    const record = { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) };
    const selector = { kind: 'draft', id: MESH_DRAFT } as const;
    expect(source).toMatchObject({ selector, model: null, projectHash: record.sha256 });
    const jobId = readWriterBinding(root)!.jobId;
    const publication = readAcknowledgedPublication(root, jobId, String(view.head.publicationId));
    const manifestPath = `review-rigging-draft-${MESH_DRAFT}.json`;
    expect(publication?.subjects).toEqual([subject]);
    expect(publication?.result.path).toBe(manifestPath);
    const manifest = JSON.parse(readFileSync(join(root, manifestPath), 'utf8')) as JsonObject;
    expect(manifest.id).toBe(`create-rigging-draft-${MESH_DRAFT}`);
    expect(source.package).toEqual({ id: manifest.id, revision: manifest.revision });
    expect(manifest.model).toBeUndefined();
    expect(publication?.draftSource).toEqual({ sourceHash, projectHash: record.sha256 });
    const closure = await readPublished({ root, record, result: { path: manifestPath, selector } });
    for (const file of ['rig.json', 'mesh_report.json']) {
      const path = `derived/drafts/${MESH_DRAFT}/out/${file}`;
      expect(closure.files).toContainEqual({ path, sha256: jobHash(readFileSync(join(root, path))) });
    }

    const before = read(root);
    const issue = verdict === 'changes-requested' ? await partsIssue(root, opening.url, view.head) : undefined;
    const act = await view.retainedVerdict('parts-verdict', { verdict, issues: issue ? [issue] : [], words: MESH_WORDS });
    const seeded = seedStoredPartsVerdictAct(root, act, { now: testClock.now(), checkAck: true, checkProjectHash: true });
    expect(seeded).toMatchObject({ draft_id: MESH_DRAFT, verdict });
    const after = read(root);
    expect(after.stage).toBe('rigging');
    expect(after.advances).toEqual(before.advances);
    expect(after.signoffs).toEqual(before.signoffs);
    expect(after.versions).toEqual(before.versions);
    const receipts = after.review_acts as JsonObject[];
    expect<Json>(receipts.slice(0, -1)).toEqual(before.review_acts);
    const receipt = receipts.at(-1)!;
    expect(receipt).toMatchObject({ schema: 'rig-create/review-act@1', kind: 'parts-verdict', actId: act.actId, jobId, draft_id: MESH_DRAFT });
    expect(receipt.signoff).toBeUndefined();
    const evidence = receipt.evidence as JsonObject;
    const bytes = readFileSync(join(root, String(evidence.path)), 'utf8');
    expect(receipt.bytes).toBe(bytes);
    expect(evidence.sha256).toBe(jobHash(bytes));
    expect(JSON.parse(bytes)).toEqual(act);
    const decoded = decodeReviewAct(bytes, 'parts-verdict');
    expect(decoded.source.sourceHash).toBe(sourceHash);
    expect(decoded.source.selector).toEqual(selector);
    if (!('comments' in decoded.value)) throw new Error('Review did not retain a comments act');
    expect(decoded.value.comments).toContainEqual({ text: MESH_WORDS });
    if (issue) expect(decoded.value.comments.map(comment => comment.text)).toContain('Synthetic edge needs correction.');
    expect(checkProject(root).effective_stage).toBe('rigging');
    return { root, opening, act, evidence, manifestPath };
  }

  test('#712A model-less rigging changes-requested feeds the next draft', async () => {
    const { root, opening, act, evidence, manifestPath } = await reviewedMeshPreview('changes-requested');
    const next = nextProject(root, testClock.now());
    const feedback = next.moves.find(move => move.field === `drafts[${MESH_DRAFT}]` && move.role === 'agent');
    expect(feedback?.command).toBeNull();
    expect(feedback?.act).toContain(String(evidence.path));
    expect(feedback?.act).toContain(String(evidence.sha256));

    // Mutate only the retained view manifest, not the draft record or the saved act.
    const file = join(root, manifestPath);
    const manifest = readFileSync(file);
    const record = readFileSync(join(root, 'project.json'));
    writeFileSync(file, Buffer.concat([manifest, Buffer.from(' ')]));
    try {
      const result = await cli(root, ['next', root, '--json']);
      expectExit0(result);
      const stale = (JSON.parse(result.stdout) as NextReport).moves.find(move => move.field === `drafts[${MESH_DRAFT}]`);
      expect(stale).toMatchObject({ role: 'agent', awaits: `drafts[${MESH_DRAFT}]`, command: null });
      expect(stale?.act).toContain('REVIEW_ACT_SOURCE_STALE');
      expect(stale?.act).toContain('normally outputs/parts.next');
      expect(stale?.act).toContain('assembly config named by its run.json');
      expect(readFileSync(join(root, 'project.json'))).toEqual(record);
    } finally {
      writeFileSync(file, manifest);
    }

    const id = 'mesh-revision';
    const before = read(root);
    await recordMeshPreview(root, id, false);
    expect(read(root)).toMatchObject({ stage: 'rigging', signoffs: before.signoffs, review_acts: before.review_acts });
    expect(nextProject(root, testClock.now()).moves.some(move => move.act.includes(String(act.actId))
      || move.act.includes(String(evidence.path)))).toBe(false);
    await openLegacyDraftVerdict(root, id, opening.host);
    const revised = await page(root, opening.url, 1);
    expect(revised.asks.map(ask => ask.subject)).toEqual([{ kind: 'parts-verdict', draftId: id }]);
  }, REFRESH_FLOW_TIMEOUT_MS);

  test('#712A rigging approval preserves draft evidence and the numbered rig view opens askless', async () => {
    const { root, opening } = await reviewedMeshPreview('approved');
    const draftPath = `derived/drafts/${MESH_DRAFT}`;
    for (const file of ['rig.json', 'mesh_report.json', 'motion.json']) {
      expect(readFileSync(join(root, `outputs/v1/out/rig/${file}`)))
        .toEqual(readFileSync(join(root, draftPath, 'out', file)));
    }
    expect(readFileSync(join(root, 'evidence/v1/config.json'))).toEqual(readFileSync(join(root, draftPath, 'config.json')));
    const draft = (read(root).drafts as JsonObject[]).find(row => row.id === MESH_DRAFT)!;
    for (const file of (draft.parts as JsonObject).files as JsonObject[]) {
      const part = String(file.path).slice(`${draftPath}/input/`.length);
      expect<Json>(jobHash(readFileSync(join(root, 'outputs/v1/out', part)))).toBe(file.sha256);
    }
    expectExit0(await cli(root, ['advance', 'motion', root, '--json']));
    expect((await page(root, opening.url, 0)).head.source).toMatchObject({ selector: { kind: 'draft', id: MESH_DRAFT } });
    expectExit0(await cli(root, ['job', 'open', root, '--rig', '1', '--reviewer', 'synthetic-owner', '--role', 'owner']));
    const view = await page(root, opening.url, 0);
    expect(view.head.source).toMatchObject({ selector: { kind: 'rig', version: 1 } });
    expect(view.asks).toEqual([]);
    expect((read(root).versions as JsonObject[])[0]!.verdicts).toEqual([]);
  }, REFRESH_FLOW_TIMEOUT_MS);

  test('#712A cloned rigging approval cannot sign or authorize a parts-review advance', async () => {
    const { root, act, evidence, manifestPath } = await reviewedMeshPreview('approved');
    const recorded = (read(root).review_acts as JsonObject[]).at(-1)!;
    const clone = copy('1-parts-verdict', project => {
      const draft = (read(root).drafts as JsonObject[]).find(row => row.id === MESH_DRAFT)!;
      project.drafts = [...(project.drafts as JsonObject[]), draft];
      project.review_acts = [recorded];
    });
    const draftPath = `derived/drafts/${MESH_DRAFT}`;
    cpSync(join(root, draftPath), join(clone, draftPath), { recursive: true });
    cpSync(join(root, manifestPath), join(clone, manifestPath));
    mkdirSync(join(clone, dirname(String(evidence.path))), { recursive: true });
    cpSync(join(root, String(evidence.path)), join(clone, String(evidence.path)));

    const advance = ['advance', 'rigging', clone, '--parts-check', 'evidence/parts-check.json', '--parts', 'derived/drafts/chain/input'];
    const recordPath = join(clone, 'project.json');
    async function refuses(args: string[], code: string): Promise<void> {
      const before = readFileSync(recordPath);
      const result = await cli(clone, args);
      expect(result.exit).toBe(1);
      expect(result.stderr).toStartWith(`rig-create: ${code}:`);
      expect(readFileSync(recordPath)).toEqual(before);
    }
    // A copied rigging receipt cannot replace the parts-stage report needed to enter rigging.
    await refuses(advance.slice(0, 3), 'PARTS_CHECK_MISSING');
    const beforeAdvance = readFileSync(recordPath);
    expectExit0(await cli(clone, advance));
    const words = join(clone, 'parts-signoff-words.txt');
    writeFileSync(words, 'Approve the synthetic parts.\n');
    const retiredSignoff = await cli(clone, ['signoff', 'parts-review', clone, '--draft', MESH_DRAFT, '--by', 'user', '--verbatim-file', words]);
    expect(retiredSignoff.exit).toBe(USAGE_EXIT);
    expect(retiredSignoff.stderr).toStartWith('rig-create: NUMBERED_WRITER_REMOVED:');
    expect(() => seedStoredPartsSignoff(clone, MESH_DRAFT, {
      by: 'user',
      at: testClock.now(),
      verbatim: 'Approve the synthetic parts.\n',
    })).toThrow(expect.objectContaining({ code: 'PARTS_VERDICT_RECEIPT_REQUIRED' }));

    // A copied record can also point explicitly at the wrong receipt. The public
    // advance must verify the evidence even when the ledger contains a signoff row.
    const structure = `evidence/structure-${MESH_DRAFT}.json`;
    expectExit0(await cli(clone, ['structure-snapshot', clone, '--draft', MESH_DRAFT, '--out', structure]));
    const forged = JSON.parse(beforeAdvance.toString('utf8')) as JsonObject;
    forged.signoffs = [...(forged.signoffs as JsonObject[]), {
      stage: 'parts-review', checkpoint: null, by: 'user', at: act.at, verbatim: MESH_WORDS,
      draft_id: MESH_DRAFT, evidence: { ...evidence, kind: 'parts-verdict', spec: act.schema },
      structure: { path: structure, sha256: jobHash(readFileSync(join(clone, structure))) },
    }];
    write(clone, forged);
    // A clone may have dropped regenerable rig artifacts. Exercise the explicit
    // evidence lookup before the fallback that cannot reopen the full closure.
    rmSync(join(clone, draftPath, 'out/mesh_report.json'));
    await refuses(advance, 'PARTS_VERDICT_RECEIPT_INVALID');
  }, REFRESH_FLOW_TIMEOUT_MS);
}
