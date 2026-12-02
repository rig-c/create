import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend.ts';
import { checkProject, type Finding } from '../src/check.ts';
import { main } from '../src/cli.ts';
import { acknowledgePublication, JOB_BINDING_FILE, jobHash, pendingPublications, publicationVersionHash, writePrivateJson, type WriterBinding } from '../src/job-outbox.ts';
import { currentJobIdentity, draftPackageIdentity, prepareDraftManifest, readPublished } from '../src/job-publication.ts';
import { prepareDraftIntent } from '../src/job-writer.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { partsActDraftHash } from '../src/parts-act.ts';
import { latestPartsReceipt, recordedPartsActReceipt, recordedPartsVerdict } from '../src/parts-verdict-record.ts';
import { refuse } from '../src/refusal.ts';
import { collectReopens, liveSignoff } from '../src/reopen.ts';
import { decodeReviewAct, partsVerdictSignoff, reviewActFindings } from '../src/review-act.ts';
import { checkReviewPackages } from '../src/review-package.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { signoffCommand } from '../src/signoff.ts';
import { checkStructure, latestPartsApproval, partsApprovalIdentity, rigPartsApproval } from '../src/structure.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import type { JsonObject } from '../src/templates.ts';
import { seedRetainedDraft, seedRetainedRigVersion } from './numbered-seed.ts';

const draft = 'changed';
const draftRoot = `derived/drafts/${draft}`;
const manifest = `${draftRoot}/input/parts.json`;
const structure = `evidence/structure-${draft}.json`;
const builtAt = EXAMPLE_NOW;
const reviewedAt = builtAt + 1000;
const amendedAt = reviewedAt + 1000;
const signedAt = amendedAt + 1000;
const iso = (time: number) => new Date(time).toISOString();
const file = (root: string) => join(root, 'project.json');
const read = (root: string): JsonObject => JSON.parse(readFileSync(file(root), 'utf8'));
const write = (root: string, value: JsonObject) => writeFileSync(file(root), `${JSON.stringify(value, null, 2)}\n`);
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(changed = true, bound = changed) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-amended-parts-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), root, { recursive: true });
  const project = read(root);
  project.stage = 'rigging';
  project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  const binding: WriterBinding = {
    schema: 'rig-create/job-binding@1', jobId: 'synthetic-job', origin: 'http://127.0.0.1:43123',
    fetchCapability: 'synthetic-fetch', listenerIncarnation: 'synthetic-listener',
    identity: currentJobIdentity({ root, stateDir: join(root, 'synthetic-state'), fingerprint: 'rig-create/live-review/1',
      reviewer: { id: 'synthetic-owner', role: 'owner' } }, root),
  };
  if (bound) {
    project.review_job = { jobId: binding.jobId, origin: binding.origin };
    writePrivateJson(join(root, JOB_BINDING_FILE), binding, true);
  }
  write(root, project);
  cpSync(join(root, 'derived/drafts/chain'), join(root, draftRoot), { recursive: true });
  rmSync(join(root, draftRoot, 'out/check'), { recursive: true });
  if (changed) appendFileSync(join(root, manifest), '\n');
  const registration = seedRetainedDraft([draft, root, '--config', `${draftRoot}/config.json`, '--from', `${draftRoot}/out`,
    '--parts', `${draftRoot}/input`, '--json'], builtAt);
  expect(registration.exit).toBe(0);
  const intent = bound ? prepareDraftIntent(root, readFileSync(file(root)), draft) : { intent: null };
  structureSnapshotCommand([root, '--draft', draft]);
  expect(checkProject(root, undefined, { now: builtAt }).refusals).toEqual([]);
  return { root, binding, registration: { ...JSON.parse(registration.stdout) as JsonObject,
    ...(intent.deferred ? { publication: { status: 'deferred', lines: [intent.deferred] } } : {}) } };
}

async function retainVerdict(root: string, binding: WriterBinding, verdict: 'approved' | 'changes-requested' = 'approved', at = reviewedAt) {
  const bytes = readFileSync(file(root));
  const projectHash = jobHash(bytes);
  const identity = draftPackageIdentity(draft, true);
  const result = { selector: { kind: 'draft' as const, id: draft }, path: identity.path };
  const revision = publicationVersionHash(bytes, result)!;
  prepareDraftManifest(root, read(root), draft, identity.path);
  const context = await readPublished({ root, record: { path: 'project.json', sha256: projectHash }, result });
  const subject = { kind: 'parts-verdict' as const, draftId: draft };
  expect(context.subjects).toEqual([]);
  const sourceHash = jobHash('Synthetic acknowledged draft.');
  const publicationId = 'historical-publication';
  acknowledgePublication({ schema: 'rig-create/job-pending@1', root, jobId: binding.jobId, origin: binding.origin,
    id: 'historical-intent', identity: binding.identity, recordHash: projectHash, versionHash: revision, result, failure: null },
  publicationId, 1, 'historical-request', [subject], { projectHash, sourceHash });

  const act = {
    schema: 'rig-review/act@2', kind: 'parts-verdict', actId: 'historical-act', askId: 'historical-ask',
    jobId: binding.jobId, publicationId, at: iso(at),
    authority: { actor: 'human', channel: 'review-ui', reviewer: binding.identity.reviewer },
    source: { package: { id: identity.id, revision }, projectHash, sourceHash, selector: result.selector,
      model: null, direction: null, plan: context.plan, parts: context.parts },
    value: { verdict, words: '  Synthetic owner verdict.\r\n', parts: context.partIds!.map((partId, index) => ({ partId,
      part: verdict === 'changes-requested' && index === 0 ? { outcome: 'flagged', note: 'Synthetic correction.' } : { outcome: 'clean', note: '' },
      mesh: { outcome: 'clean', note: '' },
    })) },
  };
  const actBytes = JSON.stringify(act);
  const ingest = () => {
    const project = read(root);
    const existing = Array.isArray(project.review_acts)
      ? (project.review_acts as JsonObject[]).find(row => row.jobId === act.jobId && row.actId === act.actId)
      : undefined;
    if (existing) return { exit: 0 };
    const decoded = decodeReviewAct(actBytes, 'parts-verdict');
    const evidencePath = `evidence/review-acts/${jobHash(JSON.stringify([act.jobId, act.actId]))}.json`;
    mkdirSync(dirname(join(root, evidencePath)), { recursive: true });
    writeFileSync(join(root, evidencePath), actBytes);
    const receipt: JsonObject = {
      schema: 'rig-create/review-act@1',
      kind: 'parts-verdict',
      jobId: act.jobId,
      actId: act.actId,
      draft_id: draft,
      version_hash: partsActDraftHash(project, decoded),
      bytes: actBytes,
      sha256: jobHash(actBytes),
      evidence: { path: evidencePath, sha256: jobHash(actBytes) },
    };
    project.review_acts = [...(Array.isArray(project.review_acts) ? project.review_acts : []), receipt];
    write(root, project);
    return { exit: 0 };
  };
  expect(ingest().exit).toBe(0);
  return { act, actBytes, ingest };
}

/** Seed the journal and reset statuses written by the former draft amendment command. */
function retainDraftAmendment(root: string, changePath = manifest, target = draft): void {
  const project = read(root);
  project.amendments = [{
    target: { stage: 'parts-review', kind: 'draft', id: target },
    by: 'synthetic-owner', at: iso(amendedAt), verbatim: 'Please amend the parts to the reviewed draft.\n',
    changes: [{ path: changePath, sha256: jobHash(readFileSync(join(root, changePath))) }],
    said_at: iso(amendedAt), relayed_by: 'synthetic-operator', source: OWNER_CHAT_SOURCE,
  }];
  for (const step of (project.plan as { steps: JsonObject[] }).steps) {
    if (['bones', 'meshes', 'constraints', 'motion'].includes(String(step.id))) step.status = 'pending';
  }
  write(root, project);
}

function sign(root: string, actId: string, extra: string[] = [], target = draft): { stdout: string; exit: number } {
  const project = read(root);
  const sourceTag = (jobId: string) => `review act ${jobId}/${actId}`;
  const receipt = recordedPartsActReceipt(project, actId);
  if (!receipt) refuse('PARTS_VERDICT_RECEIPT_REQUIRED', `project.json.review_acts: no retained parts-verdict receipt ${actId}`);
  const already = (project.signoffs as JsonObject[]).find(row => row.source === sourceTag(String(receipt.jobId)));
  if (already) {
    if (already.draft_id !== target) refuse('PARTS_VERDICT_DRAFT_MISMATCH', 'carried signature already targets another draft');
    return { stdout: JSON.stringify(already, null, 2), exit: 0 };
  }
  const structureIndex = extra.indexOf('--structure-file');
  const structurePath = structureIndex >= 0 ? extra[structureIndex + 1]! : `evidence/structure-${target}.json`;
  const verified = recordedPartsVerdict(root, project, target, undefined, { carry: { receipt, now: signedAt } });
  const structureBytes = readFileSync(join(root, structurePath));
  const structureBinding = { path: structurePath, sha256: jobHash(structureBytes) };
  const errors: Finding[] = [];
  checkStructure(root, project, { draft_id: target, structure: structureBinding }, `signoffs[${(project.signoffs as JsonObject[]).length}].structure`, errors);
  if (errors[0]) refuse(errors[0].code, errors[0].message);
  const signature: JsonObject = {
    ...partsVerdictSignoff(verified.carry!.act, iso(signedAt), target),
    evidence: verified.evidence,
    structure: structureBinding,
  };
  const answerHashes = selectAnswerHashes(root, project, signature);
  if (answerHashes !== undefined) signature.answer_hashes = answerHashes;
  const signoffs = project.signoffs as JsonObject[];
  signoffs.push(signature);
  receipt.signoff = signoffs.length - 1;
  receipt.signoff_amendment = { index: verified.carry!.amendment, signed_at: iso(signedAt), draft_id: target };
  write(root, project);
  return { stdout: JSON.stringify(signature, null, 2), exit: 0 };
}

function refuses(root: string, code: string, command: () => unknown) {
  const before = readFileSync(file(root));
  expect(command).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(file(root))).toEqual(before);
}

test.each([['default', []], ['explicit', ['--structure-file', structure]]] as const)('bound draft defers a new ask and carries the acknowledged approval with %s structure', async (_mode, structureArgs) => {
  const { root, binding, registration } = fixture();
  expect(registration.publication).toMatchObject({ status: 'deferred', lines: [expect.stringContaining('RIGGING_DRAFT_PARTS_CHANGED')] });
  expect(pendingPublications(root, true)).toEqual([]);
  expect(existsSync(join(root, draftPackageIdentity(draft, true).path))).toBe(false);
  const { act, actBytes, ingest } = await retainVerdict(root, binding);
  const before = read(root);
  refuses(root, 'AMENDMENT_TARGET_INVALID', () => sign(root, act.actId));
  retainDraftAmendment(root);
  expect(ingest().exit).toBe(0);
  const amended = read(root);
  expect(amended.signoffs).toEqual(before.signoffs);
  expect(amended.review_acts).toEqual(before.review_acts);
  expect(amended.amendments).toEqual([expect.objectContaining({ target: { stage: 'parts-review', kind: 'draft', id: draft },
    changes: [{ path: manifest, sha256: jobHash(readFileSync(join(root, manifest))) }], by: 'synthetic-owner' })]);
  const report = checkProject(root, amended, { now: amendedAt });
  expect(report.refusals).toEqual([]);
  expect(report.effective_stage).toBe('parts-review');
  expect(report.amendments?.[0]?.lapsed.map(row => row.stage)).toEqual(['parts-review', 'rigging-interview']);
  expect(report.amendments?.[0]?.keep_by_binding).toEqual([]);
  expect((amended.plan as { steps: JsonObject[] }).steps.map(step => step.status)).toEqual(['done', 'done', 'pending', 'pending', 'pending', 'pending']);

  const result = sign(root, act.actId, [...structureArgs]);
  expect(result.exit).toBe(0);
  const signature = JSON.parse(result.stdout) as JsonObject;
  const source = `review act ${act.jobId}/${act.actId}`;
  const evidence = { kind: 'parts-verdict', path: `evidence/review-acts/${jobHash(JSON.stringify([act.jobId, act.actId]))}.json`,
    sha256: jobHash(actBytes), spec: act.schema };
  expect(signature).toMatchObject({ stage: 'parts-review', checkpoint: null, draft_id: draft, by: 'user',
    at: iso(signedAt), verbatim: act.value.words, source, evidence, structure: { path: structure } });
  const signed = read(root);
  const previous = before.signoffs as JsonObject[];
  expect(signed.stage).toBe('rigging');
  expect(signed.signoffs).toEqual([...previous, signature]);
  expect(signed.advances).toEqual(before.advances);
  const retained = (signed.review_acts as JsonObject[]).at(-1)!;
  expect(retained).toMatchObject({ ...(before.review_acts as JsonObject[]).at(-1), signoff: previous.length,
    signoff_amendment: { index: 0, signed_at: iso(signedAt), draft_id: draft } });
  const olderMapping = structuredClone(signed);
  delete ((olderMapping.review_acts as JsonObject[]).at(-1)!.signoff_amendment as JsonObject).draft_id;
  expect(reviewActFindings(olderMapping)).toEqual([]);
  expect(readFileSync(join(root, evidence.path), 'utf8')).toBe(actBytes);
  const checked = checkProject(root, signed, { now: signedAt });
  expect(checked.refusals).toEqual([]);
  expect(checked.effective_stage).toBe('rigging-interview');
  expect(liveSignoff(collectReopens(signed, []), 'rigging-interview', Date.parse(String(previous.at(-1)?.at)))).toBe(false);
  expect(latestPartsApproval(signed)).toEqual(signature);
  const approval = rigPartsApproval(signed, { registration: { at: iso(signedAt + 1000) }, accepted_parts: partsApprovalIdentity(signature)! });
  expect(approval).toEqual(signature);
  expect(recordedPartsVerdict(root, signed, approval!.draft_id, approval!.evidence).partsFile).toBe(join(root, manifest));

  // Exercise the downstream package identity gate with a projected registration, before any new rig is built.
  const version = structuredClone((signed.versions as JsonObject[])[0]!);
  const packageRecord = version.review_package as { open: string; files: { path: string; sha256: string }[] };
  Object.assign(version, { n: 2, at: iso(signedAt + 1000), registration: { at: iso(signedAt + 1000) },
    accepted_parts: partsApprovalIdentity(signature) });
  packageRecord.open = "rig-review open 'derived/review/v2/out'";
  const packageManifest = packageRecord.files.find(row => row.path === 'out/parts.json')!;
  const previousSha = packageManifest.sha256;
  packageManifest.sha256 = jobHash(readFileSync(join(root, manifest)));
  const projected = { ...signed, versions: [version] };
  const packageFindings = (project: JsonObject) => {
    const refusals: Finding[] = [];
    checkReviewPackages({ dir: root, project, refusals, warnings: [] }, 2);
    return refusals;
  };
  expect(packageFindings(projected)).toEqual([]);
  // #981: packaged parts are no longer compared with the parts approval.
  packageManifest.sha256 = previousSha;
  expect(packageFindings(projected)).toEqual([]);

  const movedClock = structuredClone(signed);
  (movedClock.signoffs as JsonObject[]).at(-1)!.at = iso(signedAt + 1);
  expect(reviewActFindings(movedClock).map(finding => finding.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID']);

  const committed = readFileSync(file(root));
  rmSync(join(root, JOB_BINDING_FILE));
  rmSync(join(root, draftRoot, 'out/mesh_report.json'));
  expect(recordedPartsVerdict(root, signed, draft, evidence, { requireAvailable: false }).partsFile).toBe(join(root, manifest));
  expect(JSON.parse(sign(root, act.actId).stdout)).toEqual(signature);
  expect(readFileSync(file(root))).toEqual(committed);
});

test('parts-review and signoff --from-review / --draft CLI writers are retired with exit 2', () => {
  const { root } = fixture();
  const before = readFileSync(file(root));
  expect(main(['parts-review', root, '--from-review', 'historical-act'], reviewedAt)).toBe(2);
  refuses(root, 'SIGNOFF_FROM_REVIEW_REMOVED', () => signoffCommand(['parts-review', root, '--from-review', 'historical-act'], signedAt));
  refuses(root, 'NUMBERED_WRITER_REMOVED', () => signoffCommand(['parts-review', root, '--draft', draft, '--by', 'user'], signedAt));
  expect(readFileSync(file(root))).toEqual(before);
});

test('draft amendments refuse with exit 2 before reading owner words or writing a record', () => {
  const { root } = fixture();
  const before = readFileSync(file(root));
  const args = ['parts-review', root, '--kind', 'draft', '--target', draft, '--change', manifest, '--by', 'synthetic-owner'];
  const relay = ['--owner-chat', join(root, 'absent.txt'), '--said-at', iso(amendedAt), '--relayed-by', 'synthetic-operator'];
  for (const flags of [args, [...args, ...relay]]) {
    expect(() => amendCommand(flags, amendedAt)).toThrow(expect.objectContaining({ code: 'NUMBERED_WRITER_REMOVED', exitCode: 2 }));
  }
  expect(readFileSync(file(root))).toEqual(before);
  expect(pendingPublications(root, true)).toEqual([]);
});

test.each([false, true])('carries the retained verdict in check after retirement with replacement job = %s', async replacement => {
  const { root, binding } = fixture();
  const { act, actBytes } = await retainVerdict(root, binding);
  rmSync(join(root, JOB_BINDING_FILE));
  retainDraftAmendment(root);
  if (replacement) writePrivateJson(join(root, JOB_BINDING_FILE), { ...binding, jobId: 'replacement-job' });
  refuses(root, 'PARTS_VERDICT_RECEIPT_REQUIRED', () => sign(root, 'never-ingested'));
  const project = read(root);
  const receipt = (project.review_acts as JsonObject[]).at(-1)!;
  const evidence = receipt.evidence as JsonObject;
  const path = join(root, String(evidence.path));
  writeFileSync(path, actBytes + '\n');
  refuses(root, 'REVIEW_ACT_LEDGER_INVALID', () => sign(root, act.actId));
  writeFileSync(path, actBytes);
  const result = sign(root, act.actId);
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ source: `review act ${act.jobId}/${act.actId}` });
  const saved = readFileSync(file(root));
  expect(sign(root, act.actId).exit).toBe(0);
  expect(readFileSync(file(root))).toEqual(saved);
});

test.each([
  ['changes-requested', reviewedAt, 'PARTS_VERDICT_NOT_APPROVED'],
  ['approved', builtAt - 1, 'REVIEW_ACT_SOURCE_STALE'],
] as const)('refuses %s at %d with %s', async (verdict, at, code) => {
  const { root, binding } = fixture();
  const { act } = await retainVerdict(root, binding, verdict, at);
  retainDraftAmendment(root);
  refuses(root, code, () => sign(root, act.actId, ['--structure-file', structure]));
});

test('refuses a different draft or a mismatched byte in the amendment or in the live parts inventory', async () => {
  const { root, binding } = fixture();
  const { act } = await retainVerdict(root, binding);
  retainDraftAmendment(root);
  refuses(root, 'AMENDMENT_TARGET_INVALID', () => sign(root, act.actId, [], 'chain'));

  // Keep the original act and draft valid so the amendment hash check is the only guard against this plant.
  const project = read(root);
  const change = (project.amendments as { changes: { sha256: string }[] }[])[0]!.changes[0]!;
  const original = change.sha256;
  change.sha256 = jobHash('Different parts.json bytes.');
  write(root, project);
  refuses(root, 'AMENDMENT_CHANGES_INVALID', () => sign(root, act.actId));

  change.sha256 = original;
  write(root, project);
  // A matching manifest and amendment cannot hide drift in a non-manifest part file.
  appendFileSync(join(root, draftRoot, 'input/parts/face.png'), '\n');
  refuses(root, 'REVIEW_ACT_SOURCE_STALE', () => sign(root, act.actId));
});

const targetId = 'carry-target';
const targetRoot = `derived/drafts/${targetId}`;
const targetParts = `${targetRoot}/input`;
const targetManifest = `${targetParts}/parts.json`;

async function crossDraft(differentImage = false) {
  const { root, binding } = fixture();
  const { act } = await retainVerdict(root, binding);
  // Retire the synthetic binding once its act is ingested, retaining the acknowledged evidence.
  rmSync(join(root, JOB_BINDING_FILE));
  cpSync(join(root, draftRoot), join(root, targetRoot), { recursive: true });
  if (differentImage) appendFileSync(join(root, targetParts, 'parts/face.png'), '\n');
  // The owner saw these bytes on the source draft before the target got its own registration.
  expect(seedRetainedDraft([targetId, root, '--config', `${targetRoot}/config.json`, '--from', `${targetRoot}/out`,
    '--parts', targetParts], reviewedAt + 100).exit).toBe(0);
  structureSnapshotCommand([root, '--draft', targetId]);
  retainDraftAmendment(root, targetManifest, targetId);
  expect(checkProject(root, undefined, { now: amendedAt }).refusals).toEqual([]);
  return { root, act };
}

function rigRegistration(root: string) {
  const source = 'registration-source';
  const rig = `${source}/rig`;
  const at = signedAt + 1000;
  cpSync(join(import.meta.dir, 'fixtures/rig-registration'), join(root, source), { recursive: true });
  const put = (name: string, value: unknown) => writeFileSync(join(root, source, name), JSON.stringify(value));
  const hash = (path: string) => jobHash(readFileSync(join(root, source, path)));
  const previous = (read(root).versions as JsonObject[])[0]!;
  put('citations.json', (previous.provenance as JsonObject).sections);
  put('adapter.json', []);
  put('at-source.json', { finished_at: iso(at) });
  put('run.json', { spec: 'rigc-run/1', package: { name: 'rig-c', version: '3.4.1' }, command: 'build',
    started_at: iso(at), finished_at: iso(at), inputs: [
      { role: 'rig', path: '../rig/rig.json', sha256: hash('rig/rig.json') },
      { role: 'motion', path: '../rig/motion.json', sha256: hash('rig/motion.json') },
    ], outputs: [{ path: 'skeleton.model.json', sha256: hash('build/skeleton.model.json') }] });
  put('check.json', { spec: 'rig-parts-check/1', bar_outcomes: { gate: { status: 'PASS' } },
    build: { model_sha256: hash('build/skeleton.model.json') } });
  const inputs = {
    '--build': 'build', '--idle': 'idle', '--path-adapter': 'adapter.json', '--compile-report': 'compile-report.json',
    '--toolchain-lock': 'package-lock.json', '--run-record': 'run.json', '--at-source': 'at-source.json',
    '--check-report': 'check.json', '--citations': 'citations.json',
  };
  return (parts: string) => seedRetainedRigVersion(['2', root, ...Object.entries(inputs).flatMap(([flag, path]) => [flag, `${source}/${path}`]),
    '--rig', rig, '--parts', parts, '--config', `${targetRoot}/config.json`, '--at-pointer', '/finished_at', '--by', 'synthetic-agent', '--json'], at);
}

test('cross-draft identical parts carry approval and pass real rig-version registration', async () => {
  const { root, act } = await crossDraft();
  expect(readFileSync(join(root, targetManifest))).toEqual(readFileSync(join(root, manifest)));
  expect(Date.parse(act.at)).toBeLessThan(Date.parse(String((read(root).drafts as JsonObject[]).at(-1)?.at)));
  const written = sign(root, act.actId, [], targetId);
  expect(written.exit).toBe(0);
  const signature = JSON.parse(written.stdout) as JsonObject;
  const signed = read(root);
  const receipt = latestPartsReceipt(signed, targetId);
  expect(receipt).toMatchObject({ draft_id: draft, signoff_amendment: { index: 0, signed_at: iso(signedAt), draft_id: targetId } });
  expect(latestPartsReceipt(signed, draft)).toBeUndefined();
  expect(signature).toMatchObject({ draft_id: targetId, source: `review act ${act.jobId}/${act.actId}`, structure: { path: `evidence/structure-${targetId}.json` } });
  expect(recordedPartsVerdict(root, signed, targetId).partsFile).toBe(join(root, targetManifest));
  expect(recordedPartsVerdict(root, signed, targetId, signature.evidence).partsFile).toBe(join(root, targetManifest));
  expect(checkProject(root, undefined, { now: signedAt }).refusals).toEqual([]);
  const alteredRecord = structuredClone(signed);
  const target = (alteredRecord.drafts as JsonObject[]).at(-1)!;
  const targetImage = (target.parts as { files: JsonObject[] }).files.find(file => String(file.path).endsWith('/parts/face.png'))!;
  targetImage.sha256 = jobHash('Different registered image.');
  expect(reviewActFindings(alteredRecord).map(finding => finding.code)).toEqual(['PARTS_VERDICT_DRAFT_MISMATCH']);
  const committed = readFileSync(file(root));
  expect(JSON.parse(sign(root, act.actId, [], targetId).stdout)).toEqual(signature);
  expect(readFileSync(file(root))).toEqual(committed);
  refuses(root, 'PARTS_VERDICT_DRAFT_MISMATCH', () => sign(root, act.actId));

  const register = rigRegistration(root);
  const result = register(targetParts);
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout).accepted_parts).toBeUndefined();
  expect(JSON.parse(result.stdout)).toMatchObject({ n: 2,
    registration: { check_report: { path: 'evidence/v2/registration/check.json', spec: 'rig-parts-check/1' } } });
  expect(readFileSync(join(root, 'outputs/v2/out/parts.json'))).toEqual(readFileSync(join(root, targetManifest)));
  expect(checkProject(root, undefined, { now: signedAt + 1000 }).refusals).toEqual([]);

  rmSync(join(root, draftRoot, 'out/mesh_report.json'));
  expect(recordedPartsVerdict(root, read(root), targetId, signature.evidence, { requireAvailable: false }).partsFile).toBe(join(root, targetManifest));
});

test('cross-draft same manifest with a different registered image refuses carry', async () => {
  const { root, act } = await crossDraft(true);
  expect(readFileSync(join(root, targetManifest))).toEqual(readFileSync(join(root, manifest)));
  const registered = (read(root).drafts as JsonObject[]).slice(-2);
  const imageHash = (draft: JsonObject) => (draft.parts as { files: { path: string; sha256: string }[] }).files.find(file => file.path.endsWith('/parts/face.png'))!.sha256;
  expect(imageHash(registered[0]!)).not.toBe(imageHash(registered[1]!));
  refuses(root, 'PARTS_VERDICT_DRAFT_MISMATCH', () => sign(root, act.actId, [], targetId));
});
