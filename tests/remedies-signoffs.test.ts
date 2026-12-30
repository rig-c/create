import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR, EXAMPLE_NOW } from '../scripts/example-time.ts';
import { type Finding } from '../src/check.ts';
import { sha256 } from '../src/choices.ts';
import { main } from '../src/cli.ts';
import { interviewCommand } from '../src/interview.ts';
import { jobHash } from '../src/job-outbox.ts';
import { checkPartsActEvidence, partsCarryAmendment } from '../src/parts-act.ts';
import { decodePartsRead, PARTS_CLI_RECEIPT, recordedPartsFinding } from '../src/parts-verdict-record.ts';
import { Refusal } from '../src/refusal.ts';
import { type PartsVerdictAct } from '../src/review-act.ts';
import { storeReviewRead } from '../src/review-read.ts';
import { SIGNOFF_PAIR_SINCE, signoffPairFinding } from '../src/signoff-pair.ts';
import { checkStructure } from '../src/structure.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import type { JsonObject } from '../src/templates.ts';
import { root, cleanup, expectNoRetiredReview5Control } from './remedies-fixture.ts';

afterEach(cleanup);

test('#1157 SIGNOFF_PAIR_MISMATCH and _LEGACY remedies name historical status and check exits 0', () => {
  const dir = realpathSync(root());
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/4-direction-post'), dir, { recursive: true });
  const projectPath = join(dir, 'project.json');
  const cleanBytes = readFileSync(projectPath);

  // Build pre-cutoff legacy pair mismatch: signoff predates verdict without same-publication pair.
  const legacyProject = JSON.parse(cleanBytes.toString('utf8')) as JsonObject;
  const rigSignoff = (legacyProject.signoffs as JsonObject[]).find(s => s.stage === 'rig-review')!;
  const targetVerdict = /^versions\[(\d+)\]\.verdicts\[(\d+)\]$/.exec(String((rigSignoff.target as JsonObject).verdict))!;
  const version = (legacyProject.versions as JsonObject[])[Number(targetVerdict[1])]!;
  const verdict = (version.verdicts as JsonObject[])[Number(targetVerdict[2])]!;
  rigSignoff.at = '2026-11-12T00:00:00Z';
  rigSignoff.source = 'owner chat, relayed';
  verdict.at = '2026-11-12T00:05:00Z';

  const legacyFinding = signoffPairFinding(legacyProject, rigSignoff, 'signoffs[0]');
  expect(legacyFinding).toMatchObject({
    code: 'SIGNOFF_PAIR_MISMATCH_LEGACY',
    path: 'signoffs[0].target.verdict',
  });
  expect(legacyFinding!.message).toContain('this is a historical record; nothing to do');
  expectNoRetiredReview5Control(legacyFinding!.message);

  // Post-cutoff pair mismatch refuses until original matching records are restored.
  rigSignoff.at = SIGNOFF_PAIR_SINCE;
  verdict.at = '2026-11-13T00:05:00Z';
  writeFileSync(projectPath, `${JSON.stringify(legacyProject, null, 2)}\n`);
  const failedCheck = interviewCommand(['--check', dir, '--json'], EXAMPLE_NOW + 60_000);
  expect(failedCheck.exit).toBe(1);
  const failedReport = JSON.parse(failedCheck.stdout) as { refusals: Finding[] };
  const mismatch = failedReport.refusals.find(f => f.code === 'SIGNOFF_PAIR_MISMATCH')!;
  expect(mismatch).toBeDefined();
  expect(mismatch.message).toContain('numbered verdicts and signoffs are historical — restore the original matching signoff and verdict records');
  expectNoRetiredReview5Control(mismatch.message);

  // Remedy action: restore the original matching signoff and verdict records, then check exits 0.
  writeFileSync(projectPath, cleanBytes);
  const restoredCheck = interviewCommand(['--check', dir, '--json'], EXAMPLE_NOW + 60_000);
  expect(restoredCheck.exit).toBe(0);
});

test('#1157 PARTS_VERDICT_NOT_APPROVED, PARTS_REVIEW_CLI_INVALID, and STRUCTURE_DECISIONS_INVALID remedies work without retired Review controls', () => {
  const dir = realpathSync(root());
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/4-direction-post'), dir, { recursive: true });
  const projectPath = join(dir, 'project.json');
  const cleanBytes = readFileSync(projectPath);
  const cleanProject = JSON.parse(cleanBytes.toString('utf8')) as JsonObject;

  const unapprovedAct = {
    schema: 'rig-review/act@2',
    kind: 'parts-verdict',
    jobId: 'synthetic-job',
    actId: 'synthetic-parts-act',
    askId: 'synthetic-ask',
    publicationId: 'synthetic-pub',
    at: '2026-11-10T00:00:00Z',
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
    source: {
      sourceHash: '1'.repeat(64),
      projectHash: '2'.repeat(64),
      package: { id: 'create-draft-chain', revision: 'rev' },
      selector: { kind: 'draft', id: 'chain' },
      model: null,
      direction: null,
      optionSet: null,
      appliedResult: null,
      plan: null,
      parts: { enumeratorVersion: '2.34.0', manifest: { path: 'derived/drafts/chain/input/parts.json', sha256: '3'.repeat(64) }, images: [] },
    },
    value: { verdict: 'changes-requested', words: 'Adjust part edge.', parts: [{ partId: 'body', outcome: 'flagged', note: 'fix' }] },
  } as unknown as PartsVerdictAct;
  let carryErr: Refusal | undefined;
  try {
    partsCarryAmendment(cleanProject, 'chain', unapprovedAct, {}, Date.now());
  } catch (error) {
    carryErr = error as Refusal;
  }
  expect(carryErr?.code).toBe('PARTS_VERDICT_NOT_APPROVED');
  expect(carryErr?.message).toContain('numbered parts verdicts are historical — restore the approved parts-verdict receipt on the historical signoff, or record current parts with rig-create record parts and relay any owner chat sign-off');
  expectNoRetiredReview5Control(carryErr!.message);

  let checkPartsUnapprovedErr: Refusal | undefined;
  try {
    checkPartsActEvidence(dir, Buffer.from('not-json'), jobHash('not-json'), cleanProject);
  } catch (error) {
    checkPartsUnapprovedErr = error as Refusal;
  }
  expect(checkPartsUnapprovedErr?.code).toBe('REVIEW_ACT_INVALID');
  expect(checkPartsUnapprovedErr?.message).toContain('restore the stored act');
  expect(checkPartsUnapprovedErr?.message).not.toContain('submit a new comment');
  expectNoRetiredReview5Control(checkPartsUnapprovedErr!.message);

  // Prove the current-parts alternative named by PARTS_VERDICT_NOT_APPROVED: record current.parts, snapshot, and relay owner chat signoff -> all exit 0.
  const currentAltDir = realpathSync(root());
  cpSync(join(import.meta.dir, '../templates/example-current'), currentAltDir, { recursive: true });
  const altNow = EXAMPLE_ANCHOR + 20_000;
  const altProj = JSON.parse(readFileSync(join(currentAltDir, 'project.json'), 'utf8')) as JsonObject;
  const partsCfg = (((altProj.current as JsonObject).parts as JsonObject).built_from as JsonObject[])
    .map(entry => String(entry.path))
    .find(path => path.startsWith('specs/') && path.endsWith('.json'))!;
  renameSync(join(currentAltDir, 'outputs/parts'), join(currentAltDir, 'outputs/parts.next'));
  expect(main(['record', 'parts', currentAltDir, '--from', 'outputs/parts.next', '--config', partsCfg], altNow)).toBe(0);
  expect(structureSnapshotCommand([currentAltDir]).exit).toBe(0);
  const altWords = join(currentAltDir, 'parts-chat.txt');
  writeFileSync(altWords, 'Parts look clean in chat.\n');
  expect(main([
    'signoff', 'parts-review', currentAltDir, '--by', 'owner', '--owner-chat', altWords,
    '--said-at', new Date(altNow + 1000).toISOString(), '--relayed-by', 'example-agent',
  ], altNow + 2000)).toBe(0);

  // Retained parts-verdict receipt with status=changes-requested raises PARTS_VERDICT_NOT_APPROVED; restoring approved receipt exits 0.
  const tamperedCliProj = JSON.parse(cleanBytes.toString('utf8')) as JsonObject;
  const partFiles = (((tamperedCliProj.drafts as JsonObject[])[0]!.parts as JsonObject).files as JsonObject[]).map(f => ({
    path: 'opaque/frame',
    sha256: String(f.sha256),
  }));
  const unapprovedCliPayload = Buffer.from(JSON.stringify({
    schema: 'rig-review-parts-verdict/2',
    status: 'changes-requested',
    tool: { name: '@rig-c/review', version: '4.24.0' },
    source: { sha256: 'a'.repeat(64), files: partFiles },
    parts: { 'synthetic part': { outcome: 'flagged', note: 'fix' } },
  }));
  const storedRead = storeReviewRead(dir, unapprovedCliPayload);
  (tamperedCliProj.review_acts as JsonObject[]).push({
    schema: PARTS_CLI_RECEIPT,
    kind: 'parts-verdict',
    route: 'cli',
    draft_id: 'chain',
    argv: ['opaque/input', '--verdict', 'never-created.json'],
    evidence: { path: storedRead.file.path, sha256: storedRead.file.sha256 },
    tool: { name: '@rig-c/review', version: '4.24.0' },
    status: 'changes-requested',
    flagged: ['synthetic part'],
    noted: ['synthetic part'],
    by: 'user',
    at: new Date(EXAMPLE_NOW).toISOString(),
  });
  const unapprovedFinding = recordedPartsFinding(dir, tamperedCliProj, {
    stage: 'parts-review',
    draft_id: 'chain',
    at: new Date(EXAMPLE_NOW).toISOString(),
    evidence: { kind: 'parts-verdict', path: storedRead.file.path, sha256: storedRead.file.sha256, spec: PARTS_CLI_RECEIPT },
  }, 'signoffs[0]');
  expect(unapprovedFinding?.code).toBe('PARTS_VERDICT_NOT_APPROVED');
  expect(unapprovedFinding?.message).toContain('numbered parts verdicts are historical — restore the retained parts-verdict receipt and response');
  expectNoRetiredReview5Control(unapprovedFinding!.message);
  rmSync(join(dir, storedRead.file.path), { force: true });

  let cliErr: Refusal | undefined;
  try { decodePartsRead(Buffer.from('not-json')); }
  catch (error) { cliErr = error as Refusal; }
  expect(cliErr?.code).toBe('PARTS_REVIEW_CLI_INVALID');
  expect(cliErr?.message).toContain('numbered parts verdicts are historical — restore the retained parts-verdict receipt and response');
  expectNoRetiredReview5Control(cliErr!.message);

  let actInvalidErr: Refusal | undefined;
  try { checkPartsActEvidence(dir, Buffer.from(JSON.stringify(unapprovedAct)), jobHash(JSON.stringify(unapprovedAct)), cleanProject); }
  catch (error) { actInvalidErr = error as Refusal; }
  expect(actInvalidErr?.code).toBe('REVIEW_ACT_INVALID');
  expect(actInvalidErr?.message).toContain('restore the stored act');
  expect(actInvalidErr?.message).not.toContain('submit a new comment');
  expectNoRetiredReview5Control(actInvalidErr!.message);

  // Structure snapshot invalid on historical draft -> remedy points to restore or current.parts; restoring checks at exit 0.
  const structErrors: Finding[] = [];
  const badSignoff = { stage: 'parts-review', draft_id: 'chain', structure: { path: 'project.json', sha256: jobHash(cleanBytes) } };
  checkStructure(dir, cleanProject, badSignoff, 'signoffs[0]', structErrors);
  expect(structErrors[0]?.code).toBe('STRUCTURE_DECISIONS_INVALID');
  expect(structErrors[0]?.message).toContain('numbered draft structure snapshots are historical');
  expectNoRetiredReview5Control(structErrors[0]!.message);

  const draftCfgPath = join(dir, String(((cleanProject.drafts as JsonObject[])[0]!.config as JsonObject).path));
  const cleanDraftCfg = readFileSync(draftCfgPath);
  const badCfg = { ...(JSON.parse(cleanDraftCfg.toString('utf8')) as JsonObject), meshes: 'invalid' };
  writeFileSync(draftCfgPath, `${JSON.stringify(badCfg, null, 2)}\n`);
  const tamperedProj = JSON.parse(cleanBytes.toString('utf8')) as JsonObject;
  ((tamperedProj.drafts as JsonObject[])[0]!.config as JsonObject).sha256 = sha256(readFileSync(draftCfgPath));
  writeFileSync(projectPath, `${JSON.stringify(tamperedProj, null, 2)}\n`);
  let snapErr: Refusal | undefined;
  try { structureSnapshotCommand([dir, '--draft', 'chain', '--out', 'evidence/structure-chain-1.json']); }
  catch (error) { snapErr = error as Refusal; }
  expect(snapErr?.code).toBe('STRUCTURE_DECISIONS_INVALID');
  expectNoRetiredReview5Control(snapErr!.message);

  writeFileSync(draftCfgPath, cleanDraftCfg);
  writeFileSync(projectPath, cleanBytes);
  expect(interviewCommand(['--check', dir, '--json'], EXAMPLE_NOW + 60_000).exit).toBe(0);
});
