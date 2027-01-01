import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadPartsView, verdictSource } from '../node_modules/@rig-c/review/src/parts-view.ts';
import { JOB_COMMENTS_ACT_SCHEMA, PARTS_COMMENTS_VERDICT_SCHEMA, projectComments, type JobComment } from '@rig-c/review/job-host';
import { jobHash } from '../src/job-outbox.ts';
import { checkProject } from '../src/check.ts';
import { diffClassesCommand } from '../src/diff-classes.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { partsActFindings } from '../src/parts-act.ts';
import { partsReadFindings } from '../src/parts-verdict-record.ts';
import { decodeReviewAct, partsActIssues, reviewActFindings } from '../src/review-act.ts';
import { seedStoredPartsSignoff, seedStoredPartsVerdictAct, seedStoredSignoffAct } from './historical-review-fixture.ts';
import { recordPartsReceipt, seedPartsCliReceipt } from './parts-receipt-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { fixture, read, retainPartsReviewArrival, write } from './parts-act-fixture.ts';
import { cli, expectCliRefused } from './parts-act-cli.ts';
import { bound, expectAtomicRefusal, ingestSyntheticFetch, submit } from './parts-act-historical.ts';

function prepareSignoff(root: string, _evidence: string): void {
  structureSnapshotCommand([root, '--draft', 'chain', '--out', 'evidence/structure-chain.json']);
  retainPartsReviewArrival(root, Date.now());
  diffClassesCommand([root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'], Date.now());
}
function sign(root: string, _evidence: string): void {
  seedStoredPartsSignoff(root, 'chain', {
    by: 'user',
    at: Date.now(),
    verbatim: readFileSync(join(root, 'evidence/approval.txt'), 'utf8'),
    structureFile: 'evidence/structure-chain.json',
  });
}

export async function retainsCommentsVerdictEvidence(verdict: 'approved' | 'changes-requested'): Promise<void> {
  const { root, host } = await bound();
  const native = await submit(root, host, verdict, verdict === 'approved' ? 'clean' : 'flagged');
  if (native.schema !== JOB_COMMENTS_ACT_SCHEMA || native.kind !== 'parts-verdict') throw Error('expected native comments parts fixture');
  const comments: JobComment[] = native.value.comments.map(comment => comment.anchor
    ? comment : { text: '  Overall parts feedback.\r\n' });
  const fresh: JsonObject = {
    schema: JOB_COMMENTS_ACT_SCHEMA, kind: 'parts-verdict', jobId: native.jobId, actId: `comments-parts-${verdict}`,
    askId: native.askId, publicationId: native.publicationId, at: native.at,
    authority: native.authority as unknown as JsonObject, source: native.source as unknown as JsonObject,
    value: { verdict, comments: comments as unknown as JsonObject[] },
  };
  (fresh.source as JsonObject).projectHash = jobHash(readFileSync(join(root, 'project.json')));
  expectCliRefused(await cli(root, ['parts-review', '--from-review', String(fresh.actId), '--json']), 'NUMBERED_WRITER_REMOVED', 2);
  const first = seedStoredPartsVerdictAct(root, fresh, { checkProjectHash: true, checkArrival: true });
  expect(first.verbatim).toBe(projectComments(comments));
  const bytes = readFileSync(join(root, 'project.json'));
  const project = read(root);
  const receipt = (project.review_acts as JsonObject[]).at(-1)!;
  expect(receipt.bytes).toBe(JSON.stringify(fresh));
  expect(receipt.sha256).toBe(jobHash(String(receipt.bytes)));
  expect(JSON.parse(String(receipt.bytes)).schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
  expect(partsActFindings(root, project)).toEqual([]);
  expect<unknown>(readFileSync(join(root, String((receipt.evidence as JsonObject).path)), 'utf8')).toBe(receipt.bytes);
  seedStoredPartsVerdictAct(root, fresh, { checkProjectHash: true });
  expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
  const input = join(root, 'derived/drafts/chain/input');
  const view = await loadPartsView(input, { rig: join(root, 'derived/drafts/chain/out/rig.json'),
    meshReport: join(root, 'derived/drafts/chain/out/mesh_report.json'), painting: join(input, 'painting_in_rig.png'),
    verdict: join(root, 'evidence/comments-verdict.json') });
  const source = verdictSource(view);
  const readerPackage = JSON.parse(readFileSync(join(import.meta.dir, '../node_modules/@rig-c/review/package.json'), 'utf8')) as { name: string; version: string };
  const standalone = { schema: PARTS_COMMENTS_VERDICT_SCHEMA, mode: view.mode, tool: { name: readerPackage.name, version: readerPackage.version },
    source, status: verdict, comments: comments.map(comment => comment.anchor && 'schema' in comment.anchor
      ? { text: comment.text, anchor: { ...comment.anchor, sourceHash: source.sha256 } } : comment), updatedAt: native.at };
  const standaloneBytes = Buffer.from(`${JSON.stringify(standalone, null, 2)}\n`);
  const cliReceipt = seedPartsCliReceipt(
    root,
    'chain',
    Date.parse(native.at),
    standalone as unknown as JsonObject,
    ['derived/drafts/chain/input', '--rig', 'derived/drafts/chain/out/rig.json',
      '--mesh-report', 'derived/drafts/chain/out/mesh_report.json', '--painting', 'derived/drafts/chain/input/painting_in_rig.png',
      '--verdict', 'evidence/comments-verdict.json'],
  );
  const standalonePath = String((cliReceipt.evidence as JsonObject).path);
  const expectedNames = comments.flatMap(comment => comment.anchor && 'parts' in comment.anchor
    ? comment.anchor.parts.map(part => part.name) : []);
  expect(cliReceipt.flagged).toEqual(expectedNames); expect(cliReceipt.noted).toEqual(expectedNames);
  expect(JSON.parse(readFileSync(join(root, standalonePath), 'utf8'))).toEqual(JSON.parse(standaloneBytes.toString('utf8')));
  expect(partsReadFindings(root, read(root))).toEqual([]);
}

export async function publishesAndSignsFromOneApproval(): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host);
  const before = read(root);
  const result = JSON.parse(ingestSyntheticFetch(root, act).stdout);
  const project = read(root);
  expect((project.signoffs as JsonObject[]).slice(0, -1)).toEqual(before.signoffs as JsonObject[]); expect(project.stage).toBe(before.stage);
  expect((project.signoffs as JsonObject[]).at(-1)).toMatchObject({ stage: 'parts-review', draft_id: 'chain', checkpoint: null, by: 'user', at: act.at, source: `review act ${act.jobId}/${act.actId}` });
  expect(result.verbatim).toBe('[general]\n  Synthetic parts review.\r\n'); expect(result.by).toBe('user');
  expect(JSON.parse(readFileSync(join(root, result.evidence.path), 'utf8'))).toEqual(act);
  expect(partsActFindings(root, project)).toEqual([]);
  const bytes = readFileSync(join(root, 'project.json'));
  const replay = ingestSyntheticFetch(root, act);
  expect(JSON.parse(replay.stdout)).toMatchObject({ draft_id: 'chain', verdict: 'approved', by: 'user' });
  expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
  expect(checkProject(root, undefined, { now: Date.now() }).refusals.map(finding => finding.code)).toEqual([]);
}

export async function legacyProducerRetainsSignoffGate(): Promise<void> {
  const root = fixture(true);
  const input = join(root, 'derived/drafts/chain/input');
  const pkg = await loadPartsView(input, { rig: join(root, 'derived/drafts/chain/out/rig.json'),
    meshReport: join(root, 'derived/drafts/chain/out/mesh_report.json'), painting: join(input, 'painting_in_rig.png'),
    verdict: join(root, 'evidence/owner-verdict.json') });
  const source = verdictSource(pkg);
  expect(source.files.some(file => file.path.endsWith('rig.json'))).toBe(true);
  recordPartsReceipt(root, 'chain', Date.now(), 'approved');
  prepareSignoff(root, 'evidence/owner-verdict.json');
  sign(root, 'evidence/owner-verdict.json');
  expect(checkProject(root, undefined, { now: Date.now() }).refusals.map(finding => finding.code)).toEqual([]);
}

export async function retainsSemanticVerdict(verdict: 'approved' | 'changes-requested', part: 'clean' | 'flagged', mesh: 'clean' | 'flagged'): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host, verdict, part, mesh);
  const before = read(root);
  const recorded = JSON.parse(ingestSyntheticFetch(root, act).stdout);
  expect(recorded.verdict).toBe(verdict);
  const evidence = decodeReviewAct(readFileSync(join(root, recorded.evidence.path), 'utf8'), 'parts-verdict');
  if (evidence.schema !== JOB_COMMENTS_ACT_SCHEMA || evidence.kind !== 'parts-verdict') throw Error(evidence.schema);
  const pointed = evidence.value.comments.filter(comment => comment.anchor && 'schema' in comment.anchor);
  if (verdict === 'approved') {
    expect(pointed).toEqual([]);
  } else {
    expect(pointed.length).toBe(1);
    expect(pointed[0]?.text).toBe(mesh === 'flagged' ? 'Synthetic mesh finding.' : 'Synthetic edge finding.');
    expect(pointed[0]?.anchor).toMatchObject({ view: { mesh: mesh === 'flagged' } });
  }
  expect(evidence.value.comments.filter(comment => !comment.anchor)).toEqual([{ text: '  Synthetic parts review.\r\n' }]);
  const signatures = read(root).signoffs as JsonObject[];
  expect(signatures.length).toBe((before.signoffs as JsonObject[]).length + (verdict === 'approved' ? 1 : 0));
  expect(read(root).stage).toBe(before.stage);
  if (verdict !== 'approved') {
    expect(() => sign(root, recorded.evidence.path)).toThrow(expect.objectContaining({ code: 'PARTS_VERDICT_LATEST_NOT_APPROVED' }));
  }
}

export async function retainsAssembledVisibleLayers(): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host, 'changes-requested', 'flagged', 'clean', true);
  if (act.schema !== JOB_COMMENTS_ACT_SCHEMA || act.kind !== 'parts-verdict') throw Error('expected a Review comments verdict');
  const firstLayers = host.session.status().publication!.source.parts!.images.filter(img => img.role === 'part').slice(0, 2)
    .map(img => ({ name: img.path.slice('parts/'.length, -'.png'.length), imageHash: img.sha256 }));
  expect(firstLayers).toHaveLength(2);
  const exportedBytes = host.session.readActExport(act.actId, false).toString('utf8');
  const result = seedStoredPartsVerdictAct(root, exportedBytes, { checkProjectHash: true, checkArrival: true });
  const bytes = readFileSync(join(root, result.evidence.path), 'utf8');
  expect(bytes).toBe(exportedBytes);
  const recorded = decodeReviewAct(bytes, 'parts-verdict');
  if (recorded.schema !== JOB_COMMENTS_ACT_SCHEMA) throw Error('expected retained comments verdict');
  expect(recorded.value.comments[0]?.anchor).toMatchObject({ view: { mode: 'assembled', visibleLayers: firstLayers } });
  expect(partsActIssues(recorded)?.[0]?.view).toMatchObject({ visibleLayers: firstLayers });
  expect(reviewActFindings(read(root))).toEqual([]);
}

export async function retainsPreviousDraftComparison(): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host, 'changes-requested', 'flagged');
  if (act.schema !== JOB_COMMENTS_ACT_SCHEMA || act.kind !== 'parts-verdict') throw Error('expected a Review comments verdict');
  const current = 'derived/drafts/chain/input/recomposite_rig.png';
  const previousDraft = { schema: 'rig-review-previous-draft/1' as const, draft: { id: 'synthetic-prior', revision: 'a'.repeat(64) },
    composites: { current: { path: current, sha256: jobHash(readFileSync(join(root, current))) },
      previous: { path: 'derived/drafts/synthetic-prior/input/recomposite_rig.png', sha256: 'b'.repeat(64) } } };
  const comparison = { mode: 'difference' as const, opacity: 0.5, threshold: 0, operand: 'previous-draft' as const };
  const comments = act.value.comments.map(comment => comment.anchor && 'schema' in comment.anchor
    ? { ...comment, anchor: { ...comment.anchor, view: { ...comment.anchor.view, comparison } } } : comment);
  const unbound = { ...act, value: { ...act.value, comments } };
  expectAtomicRefusal(root, 'REVIEW_ACT_INVALID', () => ingestSyntheticFetch(root, unbound));
  const exportWithPrevious = { ...unbound, source: { ...unbound.source, previousDraft } };
  const result = ingestSyntheticFetch(root, exportWithPrevious);
  expect(result.exit).toBe(0);
  const bytes = readFileSync(join(root, JSON.parse(result.stdout).evidence.path), 'utf8');
  expect(bytes).toBe(JSON.stringify(exportWithPrevious));
  const recorded = decodeReviewAct(bytes, 'parts-verdict');
  expect(recorded.source).toMatchObject({ previousDraft });
  expect(partsActIssues(recorded)?.[0]?.view).toMatchObject({ comparison });
  const warnings: Parameters<typeof reviewActFindings>[1] = [];
  expect(reviewActFindings(read(root), warnings)).toEqual([]);
  expect(warnings).toEqual([]);
}

export async function refusesCompetingHumanValueFlags(): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host);
  const before = readFileSync(join(root, 'project.json'));
  const result = expectCliRefused(await cli(root, ['parts-review', '--from-review', act.actId, '--verdict', 'approved']), 'NUMBERED_WRITER_REMOVED', 2);
  expect(result.exit).toBe(2); expect(result.stderr).toContain('NUMBERED_WRITER_REMOVED:');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
}

export async function ordersCliAndActReceipts(): Promise<void> {
  const { latestPartsVerdictFinding } = await import('../src/parts-verdict-record.ts');
  const { root, host } = await bound();
  const rejected = await submit(root, host, 'changes-requested', 'flagged');
  const nextRejected = await submit(root, host, 'changes-requested', 'flagged');
  expect(ingestSyntheticFetch(root, rejected).exit).toBe(0);
  expect(latestPartsVerdictFinding(read(root), 'chain', 'signoffs[0].draft_id')?.code).toBe('PARTS_VERDICT_LATEST_NOT_APPROVED');
  recordPartsReceipt(root, 'chain', Date.now(), 'approved');
  expect(latestPartsVerdictFinding(read(root), 'chain', 'signoffs[0].draft_id')).toBeUndefined();
  expect(ingestSyntheticFetch(root, nextRejected).exit).toBe(0);
  expect(latestPartsVerdictFinding(read(root), 'chain', 'signoffs[0].draft_id')?.code).toBe('PARTS_VERDICT_LATEST_NOT_APPROVED');
  expect(partsActFindings(root, read(root))).toEqual([]);
}

export async function validatesApprovalFoldLedger(): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host);
  expect(ingestSyntheticFetch(root, act).exit).toBe(0);
  const project = read(root);
  expect(reviewActFindings(project)).toEqual([]);
  const receipt = (project.review_acts as JsonObject[]).at(-1)!;
  const index = Number(receipt.signoff);
  const signoff = (project.signoffs as JsonObject[])[index]!;
  expect(signoff.structure).toMatchObject({ path: 'evidence/structure-chain.json' });
  expect(signoff.evidence).toMatchObject({ path: (receipt.evidence as JsonObject).path, sha256: receipt.sha256, spec: act.schema });
  for (const [key, value] of Object.entries({ by: 'agent', at: '2020-01-01T00:00:00Z', stage: 'rig-review', draft_id: 'other', verbatim: 'changed', source: 'copied' })) {
    const changed = structuredClone(project);
    (changed.signoffs as JsonObject[])[index]![key] = value;
    expect(reviewActFindings(changed).map(f => f.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
  }
  for (const change of [
    (p: JsonObject) => { (p.signoffs as JsonObject[]).splice(index, 1); },
    (p: JsonObject) => { (p.signoffs as JsonObject[]).push(structuredClone(signoff)); },
    (p: JsonObject) => { ((p.signoffs as JsonObject[])[index]!.evidence as JsonObject).sha256 = 'a'.repeat(64); },
    (p: JsonObject) => { (p.review_acts as JsonObject[])[0]!.signoff = -1; },
    (p: JsonObject) => { delete (p.review_acts as JsonObject[])[0]!.signoff; },
  ]) {
    const changed = structuredClone(project); change(changed);
    expect(reviewActFindings(changed).map(f => f.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
  }
}

export async function retainsSeparateHistoricalSignoff(): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host);
  expect(ingestSyntheticFetch(root, act).exit).toBe(0);
  // Reconstruct the pre-fold history explicitly, without changing shared receipt fixtures.
  const historical = read(root);
  const receipt = (historical.review_acts as JsonObject[]).at(-1)!;
  (historical.signoffs as JsonObject[]).splice(Number(receipt.signoff), 1);
  delete receipt.signoff;
  write(root, historical);
  const before = readFileSync(join(root, 'project.json'));
  expect(ingestSyntheticFetch(root, act).exit).toBe(0);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  expect(reviewActFindings(read(root))).toEqual([]);
  const separate = {
    ...act, kind: 'signoff', actId: 'historical-separate-signoff', publicationId: 'historical-unretained-publication', at: new Date().toISOString(),
    source: { ...act.source, projectHash: jobHash(before) },
    value: { stage: 'parts-review', decision: 'approved', comments: [{ text: 'Separate synthetic approval.' }] },
  };
  seedStoredSignoffAct(root, 'parts-review', separate as unknown as JsonObject, {
    now: Date.now(),
    draftId: 'chain',
    structureFile: 'evidence/structure-chain.json',
    checkProjectHash: true,
  });
  const project = read(root);
  expect((project.signoffs as JsonObject[]).at(-1)).toMatchObject({ source: `review act ${act.jobId}/${separate.actId}`, stage: 'parts-review' });
  expect(reviewActFindings(project)).toEqual([]);
  expect(checkProject(root, undefined, { now: Date.now() }).refusals.map(f => f.code)).toEqual([]);
}

export async function keepsOwnerHostVerdictRecordBytes(verdict: 'approved' | 'changes-requested'): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host, verdict, verdict === 'approved' ? 'clean' : 'flagged');
  const before = read(root);
  const result = JSON.parse(ingestSyntheticFetch(root, act).stdout);
  expect(result.by).toBe('user');
  const signoffs = read(root).signoffs as JsonObject[];
  if (verdict === 'changes-requested') { expect(signoffs).toEqual(before.signoffs as JsonObject[]); return; }
  const evidence = result.evidence as JsonObject;
  const structure = (signoffs.at(-1)!.structure as JsonObject).sha256;
  expect(JSON.stringify(signoffs.at(-1))).toBe(`{"stage":"parts-review","checkpoint":null,"by":"user","at":"${act.at}","verbatim":${JSON.stringify(result.verbatim)},"source":"review act ${act.jobId}/${act.actId}","evidence":{"kind":"parts-verdict","path":"${String(evidence.path)}","sha256":"${String(evidence.sha256)}","spec":"${act.schema}"},"draft_id":"chain","structure":{"path":"evidence/structure-chain.json","sha256":"${String(structure)}"}}`);
}
