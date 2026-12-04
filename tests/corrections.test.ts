import { syntheticReviewRunner } from './review-read-fixture.ts';
import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';
import { tmpdir } from 'node:os';
import { CORRECTION_LEGACY_VIEW_SINCE, CORRECTION_SPEC, CORRECTION_VIEW_STAMP, CorrectionError, correctionBinding, correctionApplied, checkUnrecordedPartRepaints, correctionApprovalFindings, correctionHash, currentDirectionIdentity, isLegacyCorrectionIdentity, validateCorrectionPatch } from '../src/corrections.ts';
import { arr, obj, plantHistoricalAdvance, plantLegacyReopen, fixture as projectFixture } from './fixtures.ts';
import { recordPartsReceipt, seedPartsCliReceipt } from './parts-receipt-fixture.ts';
import { seedStoredPartsSignoff } from './historical-review-fixture.ts';
import { PARTS_CHECK_ROOT, withPartsCheck } from './parts-check-fixture.ts';
import { partsCheckRecord } from '../src/parts-check.ts';
import { readReview, selectedReviewFeedback } from '../src/review-read.ts';
import { Refusal, formatRefusal } from '../src/refusal.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { hasStageOrder, LEGACY_STAGE_VALUES, PROJECT_STAGE_ORDER } from '../src/stages.ts';
import { stepHash } from '../src/step-hash.ts';
import { locateParts } from '../src/parts-sections.ts';
import type { JsonObject } from '../src/templates.ts';
import { correctionFixture, correctionCommentsFixture, commentsReviewRunner, COMMENTS_APPLY_ID } from './correction-fixture.ts';
import { advanceCommand, checkCorrections, checkProject, assertCorrectionApproval, correctionCommand, derivedCommand, diffClassesCommand, signoffCommand, testClock } from './clock.ts';
import { clockedCli } from './helpers.ts';
import { copyWithRunningPins } from './copied-create-pin.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { retainedCorrectionCommand } from './retained-correction-writer.ts';
import { nextProject } from '../src/next.ts';
import { handoff } from '../src/review.ts';

const requireCore = createRequire(import.meta.url);
const { encodePng } = requireCore('@rig-c/core/plate') as { encodePng: (width: number, height: number, data: Uint8Array) => Buffer };
const legacyViewSince = Date.parse(CORRECTION_LEGACY_VIEW_SINCE);
const roots:string[]=[];
afterEach(()=>{testClock.reset();for(const d of roots.splice(0))rmSync(d,{recursive:true,force:true});});
function fixture(kind:'post'|'rig'|'parts'='post'){const dir=mkdtempSync(join(tmpdir(),'correction-'));roots.push(dir);return{dir,...correctionFixture(dir,kind)};}
const load=(d:string):JsonObject=>JSON.parse(readFileSync(join(d,'project.json'),'utf8'));
function check(d:string,p=load(d)){const ctx={dir:d,project:p,refusals:[] as {code:string}[],warnings:[] as {code:string}[]};checkCorrections(ctx as Parameters<typeof checkCorrections>[0]);return ctx;}
function rejected(d:string,code:string,run:()=>unknown){const before=readFileSync(join(d,'project.json'));let caught='';try{run();}catch(e){if(!(e instanceof Refusal))throw e;caught=e.code;}expect(caught).toBe(code);expect(readFileSync(join(d,'project.json'))).toEqual(before);}
function recordPartsCorrection(dir: string, args: string[], id = 'fix', extras: string[] = []) {
  return correctionCommand(['record', dir, '--id', id, '--path', 'described', '--stage', 'parts-review',
    '--by', 'reviewer', '--verbatim-file', join(dir, 'words.txt'), ...args, ...extras]);
}

function closePartsCorrection(dir: string, args: string[], id = 'fix') {
  return correctionCommand(['resolve', id, dir, '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt'), ...args]);
}

function retainedCorrection(kind: 'post' | 'rig') {
  const dir = mkdtempSync(join(tmpdir(), 'retained-correction-'));
  roots.push(dir);
  cpSync(join(import.meta.dir, 'fixtures/correction-api-path', kind), dir, { recursive: true });
  testClock.set(new Date('2026-11-04T11:00:00Z'));
  const project = load(dir);
  return { dir, project, correction: (project.corrections as JsonObject[])[0]! };
}

function openCorrection(row: JsonObject): JsonObject {
  const open: JsonObject = { ...row, outcome: null };
  delete open.closure;
  return open;
}

test('stored described post correction preserves exact words and resolves the historical obligation', () => {
  const f = retainedCorrection('post');
  expect(f.correction.verbatim).toBe('Keep the precise words.  \r\n');
  expect(check(f.dir)).toMatchObject({ refusals: [], warnings: [] });
  expect(f.correction.closure).toMatchObject({ by: 'agent' });
  const pending = { ...f.project, corrections: [openCorrection(f.correction)] };
  expect(check(f.dir, pending).warnings.map(warning => warning.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);
  expect(correctionApprovalFindings(pending, 'direction-review').map(finding => finding.code)).toEqual(['CORRECTION_PENDING']);
  rejected(f.dir, 'CORRECTION_OUTCOME', () => correctionCommand([
    'resolve', 'response', f.dir, '--by', 'agent', '--reasoning-file', join(f.dir, 'reasoning.txt'),
  ]));
});

test('retired-view cutoff preserves normally validated stored closures on both sides', () => {
  const f = retainedCorrection('post');
  const file = join(f.dir, 'project.json');
  const before = readFileSync(file);
  testClock.set(legacyViewSince);
  expect(check(f.dir)).toMatchObject({ refusals: [], warnings: [] });

  // Stored evidence can represent work finalized on either side of the write cutoff.
  const closure = obj(f.correction.closure);
  closure.at = CORRECTION_LEGACY_VIEW_SINCE;
  expect(check(f.dir, f.project)).toMatchObject({ refusals: [], warnings: [] });
  f.correction.at = CORRECTION_LEGACY_VIEW_SINCE;
  obj(arr(f.project.versions)[1]).at = CORRECTION_LEGACY_VIEW_SINCE;
  expect(check(f.dir, f.project)).toMatchObject({ refusals: [], warnings: [] });

  writeFileSync(join(f.dir, 'evidence/outcome.model.json'), 'tampered retained output');
  expect(check(f.dir, f.project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_HASH']);
  expect(readFileSync(file)).toEqual(before);
});

test('retired correction identity classifier selects the three historical kinds', () => {
  for (const kind of ['draft', 'rig', 'post']) expect(isLegacyCorrectionIdentity({ kind })).toBe(true);
  for (const value of [undefined, null, [], {}, { kind: 'parts' }, { kind: 'current.direction' }, { kind: 'mesh-delta' }]) {
    expect(isLegacyCorrectionIdentity(value)).toBe(false);
  }
});

test('a finalized mesh receipt keeps its validated evidence across the retired-view cutoff', () => {
  const f = fixture('rig');
  const versions = arr(f.project.versions).map(obj);
  f.project.versions = versions.slice(0, 1);
  const revision = 'derived/mesh-revision';
  const path = join(f.dir, revision);
  mkdirSync(path, { recursive: true });
  const outputs = ['rig.json', 'motion.json'].map(name => {
    const bytes = Buffer.from('{}\n');
    writeFileSync(join(path, name), bytes);
    return { path: name, sha256: correctionHash(bytes), bytes: bytes.length };
  });
  const actId = 'synthetic-act';
  const sourceHash = 'a'.repeat(64);
  const payloadSha256 = 'b'.repeat(64);
  const edit = { skin: 'default', slot: 'torso', attachment: 'torso' };
  const provenance = { spec: 'rig-parts-remesh/1', request: {
    act_id: actId, act_source_hash: sourceHash, payload_sha256: payloadSha256, part: 'torso', edit,
  }, revision: outputs };
  writeFileSync(join(path, 'remesh.json'), JSON.stringify(provenance));
  const closure = { by: 'agent', at: new Date(legacyViewSince - 1).toISOString(), reasoning: 'Retained synthetic Parts result.' };
  f.project.corrections = [{
    schema: CORRECTION_SPEC, id: 'mesh', path: 'made', by: 'user', at: '2026-11-04T09:10:00Z',
    verbatim: null, stage: 'rig-review', resolves: null, closure,
    on: { kind: 'rig', n: 1, config: obj(versions[0]!.provenance).config!,
      model: correctionBinding(f.dir, 'derived/review/v1/out/check/build/skeleton.model.json') },
    artifact: { kind: 'mesh-delta', actId, sourceHash, payloadSha256, ...edit },
    outcome: { kind: 'mesh-delta', revision, code: null, object: null, provenance,
      written: ['rig.json', 'motion.json', 'remesh.json'].map(name => correctionBinding(f.dir, `${revision}/${name}`)) },
  }];
  testClock.set(legacyViewSince);
  expect(check(f.dir, f.project)).toMatchObject({ refusals: [], warnings: [] });
  closure.at = CORRECTION_LEGACY_VIEW_SINCE;
  expect(check(f.dir, f.project)).toMatchObject({ refusals: [], warnings: [] });
  expect(correctionApprovalFindings(f.project, 'rig-review').map(finding => finding.code)).toEqual(['CORRECTION_PENDING']);

  writeFileSync(join(path, 'rig.json'), '{}');
  expect(check(f.dir, f.project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_HASH']);
});

test('an open authored numbered direction correction still needs an explicit current outcome', () => {
  const dir = mkdtempSync(join(tmpdir(), 'correction-direction-migration-'));
  roots.push(dir);
  cpSync(join(import.meta.dir, '../templates/example-numbered/example-direction'), dir, { recursive: true });
  const project = load(dir);
  const stored = obj(arr(project.corrections)[0]);
  const open = openCorrection(stored);
  project.corrections = [open];
  const current = load(join(import.meta.dir, 'fixtures/correction-current-direction'));
  project.current = current.current!;
  const direction = obj(obj(project.current).direction);
  direction.at = new Date(legacyViewSince).toISOString();
  const outcome = currentDirectionIdentity(project);
  expect(obj(outcome.direction).sha256).not.toBe(obj(obj(open.on).direction).sha256);

  testClock.set(legacyViewSince);
  const pending = check(dir, project);
  expect(pending.refusals).toEqual([]);
  expect(pending.warnings).toContainEqual(expect.objectContaining({
    code: 'CORRECTION_LEGACY_PENDING', path: 'corrections[0]',
    message: expect.stringContaining('rig-create correction resolve frame --by agent --reasoning-file <file>'),
  }));
  expect(correctionApprovalFindings(project, 'direction-review').map(finding => finding.code)).toEqual(['CORRECTION_PENDING']);
  expect(open.outcome).toBeNull();

  open.outcome = outcome;
  open.closure = { ...obj(stored.closure), at: CORRECTION_LEGACY_VIEW_SINCE };
  expect(check(dir, project)).toMatchObject({ refusals: [], warnings: [] });
  expect(correctionApprovalFindings(project, 'direction-review')).toEqual([]);

  const currentRequest = { ...openCorrection(open), id: 'current-frame', at: CORRECTION_LEGACY_VIEW_SINCE, on: outcome };
  expect(check(dir, { ...project, corrections: [currentRequest] })).toMatchObject({
    refusals: [], warnings: [expect.objectContaining({ code: 'CORRECTION_OPEN' })],
  });
});

test('#1319 a retained described rig correction is readable in motion and blocks the move to direction while open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'correction-motion-'));
  roots.push(dir);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), dir, { recursive: true });

  testClock.set(legacyViewSince - 1000);
  const historical = load(dir);
  expect(historical.stage).toBe('rig-review');
  expect(checkProject(dir).refusals).toEqual([]);
  expect(advanceCommand(['motion', dir]).exit).toBe(0);
  const inMotion = load(dir);
  expect(inMotion.stage).toBe('motion');
  const advances = arr(inMotion.advances);
  expect(advances.slice(0, -1)).toEqual(arr(historical.advances));
  expect(advances.at(-1)).toMatchObject({ stage: 'motion', from_stage: 'rigging', order: PROJECT_STAGE_ORDER });

  testClock.set(legacyViewSince - 1);
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Adjust the synthetic rig before continuing.\n');
  rejected(dir, 'CORRECTION_USAGE', () => correctionCommand(['record', dir, '--id', 'rig-fix', '--path', 'described',
    '--stage', 'rig-review', '--version', '1', '--by', 'owner', '--verbatim-file', words]));
  const rig = arr(inMotion.versions).map(obj).find(version => version.kind === 'rig' && version.n === 1)!;
  const config = obj(obj(rig.provenance).config);
  const corrections = arr(inMotion.corrections);
  corrections.push({
    schema: CORRECTION_SPEC, id: 'rig-fix', stage: 'rig-review', by: 'owner', path: 'described',
    at: new Date(testClock.now()).toISOString(), verbatim: readFileSync(words, 'utf8'),
    on: { kind: 'rig', n: 1, config: { path: config.path!, sha256: config.sha256! },
      model: correctionBinding(dir, 'derived/review/v1/out/check/build/skeleton.model.json') },
    artifact: { kind: 'description' }, outcome: null, resolves: null,
  });
  inMotion.corrections = corrections;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(inMotion));
  const recorded = load(dir);
  expect(recorded.stage).toBe('motion');
  expect(recorded.advances).toEqual(advances);
  expect((recorded.corrections as JsonObject[]).at(-1)).toMatchObject({
    id: 'rig-fix', stage: 'rig-review', outcome: null, on: { kind: 'rig', n: 1 },
  });
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const beforeCutoff = checkProject(dir);
  expect(beforeCutoff.refusals).toEqual([]);
  expect(beforeCutoff.warnings.filter(w => w.path === 'corrections[0]').map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);
  rejected(dir, 'CORRECTION_PENDING', () => advanceCommand(['direction', dir]));

  testClock.set(legacyViewSince);
  const atCutoff = checkProject(dir);
  expect(atCutoff.refusals).toEqual([]);
  expect(atCutoff.warnings.filter(w => w.code === 'CORRECTION_LEGACY_PENDING')).toEqual([
    expect.objectContaining({ path: 'corrections[0]', message: expect.stringMatching(/rig-fix.*Preserve its evidence and owner's words.*rig-create next.*actual owner amendment/) }),
  ]);
  expect(nextProject(dir, testClock.now()).moves.some(move => /^rig-create advance direction\b/.test(move.command ?? ''))).toBe(false);
  rejected(dir, 'CORRECTION_PENDING', () => advanceCommand(['direction', dir]));

  // An unstamped capture dated after the retired-view instant was still written by an earlier release: it only warns.
  const lateUnstamped = { ...recorded, corrections: [{ ...obj(corrections[0]), at: CORRECTION_LEGACY_VIEW_SINCE }] };
  const lateReport = checkProject(dir, lateUnstamped);
  expect(lateReport.refusals.filter(f => f.path === 'corrections[0]')).toEqual([]);
  expect(lateReport.warnings.filter(w => w.path === 'corrections[0]').map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);

  // A capture carrying this release's stamp on a retired view is refused, whatever its date.
  const fresh = { ...recorded, corrections: [{ ...obj(corrections[0]), [CORRECTION_VIEW_STAMP]: true }] };
  const freshReport = checkProject(dir, fresh);
  expect(freshReport.refusals).toContainEqual(expect.objectContaining({ code: 'CORRECTION_LEGACY_VIEW_READ_ONLY', path: 'corrections[0]' }));
  expect(freshReport.warnings.some(w => w.code === 'CORRECTION_LEGACY_PENDING')).toBe(false);
  // Handoff reads the same rule: the unstamped request holds only as an open obligation, the stamped one as read-only.
  const handoffCode = (project: JsonObject): string | null => {
    writeFileSync(file, JSON.stringify(project));
    try { handoff(dir, null, testClock.now()); return null; }
    catch (error) { if (!(error instanceof Refusal)) throw error; return error.code; }
    finally { writeFileSync(file, before); }
  };
  expect(handoffCode(lateUnstamped)).toBe('CORRECTION_PENDING');
  expect(handoffCode(fresh)).toBe('CORRECTION_LEGACY_VIEW_READ_ONLY');
  expect(readFileSync(file)).toEqual(before);

  const crossed = { ...recorded, stage: 'direction', advances: [...advances, {
    ...obj(advances.at(-1)), stage: 'direction', from_stage: 'motion', at: CORRECTION_LEGACY_VIEW_SINCE,
  }] };
  writeFileSync(file, JSON.stringify(crossed));
  const crossedBytes = readFileSync(file);
  expect(checkProject(dir).refusals).toContainEqual(expect.objectContaining({ code: 'CORRECTION_PENDING', path: 'corrections[rig-fix]' }));
  expect(nextProject(dir, testClock.now()).refusals).toContainEqual(expect.objectContaining({ code: 'CORRECTION_PENDING', field: 'corrections[rig-fix]' }));
  expect(readFileSync(file)).toEqual(crossedBytes);
});


test('explicit adoption is idempotent and malformed contracts cannot become legacy',()=>{const f=fixture();const bytes=readFileSync(join(f.dir,'project.json'));correctionCommand(['--adopt',f.dir]);expect(readFileSync(join(f.dir,'project.json'))).toEqual(bytes);const p=load(f.dir);p.corrections_contract={schema:'unknown',adopted_at:'bad'};expect(check(f.dir,p).refusals.map(f=>f.code)).toContain('CORRECTION_CONTRACT_INVALID');delete p.corrections_contract;expect(check(f.dir,p).warnings.map(f=>f.code)).toEqual(['CORRECTION_PATH_LEGACY']);});

test('stage-1 parts corrections exist before a version and approved parts must match outcome', () => {
  const f = fixture('parts');
  testClock.set(new Date('2026-11-04T09:10:00Z'));
  expect(recordPartsCorrection(f.dir, f.args).exit).toBe(0);
  testClock.set(new Date('2026-11-04T10:00:00Z'));
  expect(closePartsCorrection(f.dir, f.outcome).exit).toBe(0);
  expect(load(f.dir).versions).toEqual([]);
  expect(check(f.dir).refusals).toEqual([]);
  expect(correctionApprovalFindings(load(f.dir), 'parts-review', { draft_id: 'wrong' }).map(finding => finding.code)).toEqual(['CORRECTION_OUTCOME']);
  rejected(f.dir, 'CORRECTION_OUTCOME', () => closePartsCorrection(f.dir, f.outcome));
});

test('stored checked Apply binds the synthetic session, patch claim and outcome', () => {
  const f = retainedCorrection('rig');
  const { applied } = correctionApplied(f.dir, f.correction.artifact as JsonObject);
  const origin = (f.project.versions as JsonObject[])[1]!.review_origin as JsonObject;
  expect(applied.patchSha256).toBe((origin.applied as JsonObject).patchSha256 as string);
  expect(check(f.dir)).toMatchObject({ refusals: [], warnings: [] });
});

test('session/2 Apply with different patch bytes cannot substantiate the retained outcome', () => {
  const example = retainedCorrection('rig');
  const dir = mkdtempSync(join(tmpdir(), 'correction-comments-patch-'));
  roots.push(dir);
  const f = correctionCommentsFixture(dir);
  testClock.set(new Date('2026-11-04T11:00:00Z'));
  const row = example.correction;
  const original = readFileSync(join(dir, String(f.read.file.path)));
  const artifact = row.artifact as JsonObject;
  row.verbatim = selectedReviewFeedback(f.read.value, COMMENTS_APPLY_ID)[0]!.summary as string;
  artifact.feedback = { file: f.read.file, item_id: COMMENTS_APPLY_ID };
  artifact.review_read = f.read.receipt;
  const project = { ...f.project, corrections: [row] };
  expect(check(dir, project)).toMatchObject({ refusals: [], warnings: [] });

  const changed = structuredClone(f.session);
  const entry = (changed.comments as JsonObject[]).find(comment => (comment.anchor as JsonObject | undefined)?.id === COMMENTS_APPLY_ID)!;
  const applied = ((entry.anchor as JsonObject).context as JsonObject).applied as JsonObject;
  ((applied.patch as JsonObject).ops as JsonObject[])[0]!.value = 'different';
  // Keep the producer claim independent of Create and retain the original read.
  applied.patchSha256 = 'c'.repeat(64);
  writeFileSync(join(dir, 'evidence/feedback.json'), JSON.stringify(changed, null, 3) + '\n');
  const reread = readReview(dir, 'evidence/feedback.json', commentsReviewRunner);
  artifact.feedback = { file: reread.file, item_id: COMMENTS_APPLY_ID };
  artifact.review_read = reread.receipt;
  expect(check(dir, project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_OUTCOME']);
  expect(readFileSync(join(dir, String(f.read.file.path)))).toEqual(original);
  expect(original).toEqual(f.stdout);
});

test.each(['pass', 'gate', 'exitCode'])('a stored Apply with failed %s cannot claim checked completion', field => {
  const f = retainedCorrection('rig');
  const path = join(f.dir, 'evidence/feedback.json');
  const feedback = JSON.parse(readFileSync(path, 'utf8'));
  feedback.feedback[0].context.applied.check[field] = field === 'exitCode' ? 1 : false;
  writeFileSync(path, JSON.stringify(feedback));
  const read = readReview(f.dir, 'evidence/feedback.json', syntheticReviewRunner);
  const artifact = f.correction.artifact as JsonObject;
  artifact.feedback = { file: read.file, item_id: 'synthetic-apply' };
  artifact.review_read = read.receipt;
  expect(check(f.dir, f.project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_APPLIED_INVALID']);
});

test('a stored unsupported mesh delta warns and cannot claim a checked outcome', () => {
  const f = retainedCorrection('rig');
  const path = join(f.dir, 'evidence/feedback.json');
  const feedback = JSON.parse(readFileSync(path, 'utf8'));
  feedback.feedback[0].context.applied.schema = 'rig-review-applied/3';
  writeFileSync(path, JSON.stringify(feedback));
  const read = readReview(f.dir, 'evidence/feedback.json', syntheticReviewRunner);
  const open = openCorrection(f.correction);
  open.artifact = {
    kind: 'unsupported', operation: 'mesh-delta', reason: 'Synthetic retained unsupported producer operation',
    files: [read.file], producer_schema: 'rig-review-applied/3', review_read: read.receipt,
  };
  expect(check(f.dir, { ...f.project, corrections: [open] }).warnings.map(finding => finding.code)).toEqual(['CORRECTION_UNSUPPORTED', 'CORRECTION_LEGACY_PENDING']);
  f.correction.artifact = open.artifact;
  expect(check(f.dir, f.project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_UNSUPPORTED_OUTCOME']);
});

test('changed retained source bytes refuse without altering the project', () => {
  const f = retainedCorrection('post');
  const bytes = readFileSync(join(f.dir, 'project.json'));
  writeFileSync(join(f.dir, 'evidence/source.model.json'), 'changed');
  expect(check(f.dir).refusals.map(finding => finding.code)).toEqual(['CORRECTION_HASH']);
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(bytes);
});

test('unchanged retained post output is not a response', () => {
  const f = retainedCorrection('post');
  const versions = f.project.versions as JsonObject[];
  versions[1]!.outputs = versions[0]!.outputs;
  (f.correction.outcome as JsonObject).model = (f.correction.on as JsonObject).model!;
  expect(check(f.dir, f.project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_OUTCOME']);
});

test('patch grammar is closed and refuses path flags, unknown keys and malformed pointers',()=>{const f=fixture('rig');const p=JSON.parse(readFileSync(join(f.dir,'evidence/preview.json'),'utf8'));for(const change of [(x:JsonObject)=>{x.extra=true},(x:JsonObject)=>{(x.op as JsonObject).args=['--out','secret']},(x:JsonObject)=>{(x.ops as JsonObject[])[0]!.path='/bad~2'}]){const v=structuredClone(p);change(v);let code='';try{validateCorrectionPatch(v);}catch(e){if(!(e instanceof CorrectionError))throw e;code=e.code;}expect(code).toBe('CORRECTION_PATCH_INVALID');}});

test('valid reopen supersedes pending corrections; a narrower later reopen never resurrects them', () => {
  const f = retainedCorrection('post');
  const p: JsonObject = { ...f.project, corrections: [openCorrection(f.correction)] };
  p.reopens = [
    { stage: 'rig-review', from_stage: 'direction-review', by: 'reviewer', at: '2026-11-04T09:20:00Z', verbatim: 'Review again', steps_before: [] },
    { stage: 'direction-review', from_stage: 'direction-review', by: 'reviewer', at: '2026-11-04T09:21:00Z', verbatim: 'Review the post too', steps_before: [] },
  ];
  expect(check(f.dir, p).warnings).toEqual([]);
  expect(correctionApprovalFindings(p, 'direction-review')).toEqual([]);
  writeFileSync(join(f.dir, 'project.json'), JSON.stringify(p));
  rejected(f.dir, 'CORRECTION_SOURCE', () => correctionCommand(['resolve', 'response', f.dir]));
  testClock.set(legacyViewSince);
  expect(check(f.dir, p)).toMatchObject({ refusals: [], warnings: [] });
});

test('malformed reopen supersedes nothing and does not clear a pending correction', () => {
  const f = retainedCorrection('post');
  const project: JsonObject = { ...f.project, corrections: [openCorrection(f.correction)] };
  project.reopens = [{ stage: 'direction-review', from_stage: 'direction-review', by: 'agent',
    at: '2026-11-04T09:20:00Z', verbatim: 'bad', steps_before: [] }];
  expect(correctionApprovalFindings(project, 'direction-review').map(finding => finding.code)).toEqual(['CORRECTION_PENDING']);
  testClock.set(legacyViewSince);
  expect(check(f.dir, project).warnings.map(finding => finding.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);
});

test('a live approval blocks new capture until the human reopens it', () => {
  const f = fixture('parts');
  testClock.set(new Date('2026-11-04T09:10:00Z'));
  const project = load(f.dir);
  project.signoffs = [{ stage: 'parts-review', checkpoint: null, by: 'reviewer', at: '2026-11-04T09:05:00Z', verbatim: 'approved' }];
  writeFileSync(join(f.dir, 'project.json'), JSON.stringify(project));
  rejected(f.dir, 'CORRECTION_SOURCE', () => recordPartsCorrection(f.dir, f.args));
});

test('pending and preclosure approvals remain invalid for a stored post correction', () => {
  const f = retainedCorrection('post');
  f.project.signoffs = [{ stage: 'direction-review', checkpoint: null, by: 'reviewer', at: '2026-11-04T09:15:00Z',
    verbatim: 'approved too early' }];
  const open = { ...f.project, corrections: [openCorrection(f.correction)] };
  for (const project of [open, f.project]) {
    expect(check(f.dir, project).refusals.map(finding => finding.code)).toContain('CORRECTION_PENDING');
  }
});

test('replacement appends history and cannot erase an obligation while itself pending', () => {
  const f = fixture('parts');
  testClock.set(new Date('2026-11-04T09:10:00Z'));
  recordPartsCorrection(f.dir, f.args);
  testClock.set(new Date('2026-11-04T09:11:00Z'));
  recordPartsCorrection(f.dir, f.args, 'replacement', ['--resolves', 'fix']);
  expect((load(f.dir).corrections as JsonObject[]).map(row => row.id)).toEqual(['fix', 'replacement']);
  expect(correctionApprovalFindings(load(f.dir), 'parts-review').map(finding => finding.code)).toEqual(['CORRECTION_PENDING', 'CORRECTION_PENDING']);
  testClock.set(new Date('2026-11-04T10:00:00Z'));
  closePartsCorrection(f.dir, f.outcome, 'replacement');
  expect(correctionApprovalFindings(load(f.dir), 'parts-review')).toEqual([]);
});

test('a stored capture cannot predate the version the person names', () => {
  const f = retainedCorrection('post');
  f.correction.at = '2026-11-04T08:00:00Z';
  expect(check(f.dir, f.project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_SOURCE']);
});

test('missing source, duplicate ids and unknown flags refuse before writing', () => {
  const f = fixture('parts');
  testClock.set(new Date('2026-11-04T09:10:00Z'));
  rejected(f.dir, 'CORRECTION_USAGE', () => recordPartsCorrection(f.dir, []));
  rejected(f.dir, 'CORRECTION_USAGE', () => recordPartsCorrection(f.dir, f.args, 'fix', ['--correction-file', 'evidence/feedback.json']));
  recordPartsCorrection(f.dir, f.args);
  rejected(f.dir, 'CORRECTION_MALFORMED', () => recordPartsCorrection(f.dir, f.args));
});

test('stored Apply checks response hashes, selected item and outcome model independently', () => {
  const f = retainedCorrection('rig');
  const codes = (edit: (row: JsonObject) => void): string[] => {
    const row = structuredClone(f.correction);
    edit(row);
    return check(f.dir, { ...f.project, corrections: [row] }).refusals.map(finding => finding.code);
  };
  expect(codes(row => { (((row.artifact as JsonObject).feedback as JsonObject).file as JsonObject).sha256 = '0'.repeat(64); })).toEqual(['REVIEW_READ_INVALID']);
  expect(codes(row => { ((row.artifact as JsonObject).feedback as JsonObject).item_id = 'missing'; })).toEqual(['CORRECTION_APPLIED_INVALID']);
  expect(codes(row => { (row.outcome as JsonObject).model = (row.on as JsonObject).model!; })).toEqual(['CORRECTION_OUTCOME']);
});

test('a parts manifest inventory cannot omit a retained part',()=>{const f=fixture('parts');const path=join(f.dir,'evidence/source/inventory.json');const inv=JSON.parse(readFileSync(path,'utf8'));inv.files.pop();writeFileSync(path,JSON.stringify(inv));rejected(f.dir,'CORRECTION_SOURCE',()=>recordPartsCorrection(f.dir,f.args));});

test('contained symlinks and traversal are refused before capture', () => {
  const f = fixture('parts');
  symlinkSync(join(f.dir, 'evidence/source/inventory.json'), join(f.dir, 'evidence/link.json'));
  for (const path of ['evidence/link.json', 'evidence/../evidence/source/inventory.json']) {
    rejected(f.dir, 'CORRECTION_FILE', () => recordPartsCorrection(f.dir, ['--parts-file', path]));
  }
});

test('retired draft and part-image flags refuse byte-identically on the current command', () => {
  const f = fixture('parts');
  const before = readFileSync(join(f.dir, 'project.json'));
  for (const flag of ['--draft', '--part-image-file', '--part', '--mask-file', '--tool', '--before-file']) {
    const result = { code: 'CORRECTION_USAGE', exitCode: 2, message: expect.stringContaining(`unknown ${flag}`) };
    expect(() => recordPartsCorrection(f.dir, f.args, 'fix', [flag, 'synthetic'])).toThrow(expect.objectContaining(result));
    expect(() => correctionCommand(['resolve', 'fix', f.dir, flag, 'synthetic'])).toThrow(expect.objectContaining(result));
    expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  }
});

test('stored stage-1 draft descriptions bind the corrected approval draft',()=>{
 const dir=projectFixture();roots.push(join(dir,'..'));testClock.set(new Date('2026-12-01T07:00:00Z'));writeFileSync(join(dir,'words.txt'),'Refine the draft mesh.');writeFileSync(join(dir,'reasoning.txt'),'Declared corrected draft, not a measured build.');plantLegacyReopen(dir, 'parts-review', { by: 'reviewer', wordsFile: join(dir,'words.txt') });correctionCommand(['--adopt',dir]);
 const draft=(id:string,hour:string)=>{const root=`derived/drafts/${id}`;mkdirSync(join(dir,root,'input/parts'),{recursive:true});mkdirSync(join(dir,root,'out'),{recursive:true});for(const[path,bytes]of Object.entries({'config.json':'{}','input/parts.json':'{}','input/recomposite_rig.png':'synthetic stack bytes','input/parts/piece.png':'synthetic bytes','out/rig.json':'{}','out/motion.json':'{}','out/mesh_report.json':'{}','out/skeleton.model.json':JSON.stringify({synthetic:id})}))writeFileSync(join(dir,root,path),bytes);testClock.set(new Date(`2026-12-01T${hour}:00:00Z`));seedRetainedDraft([id,dir,'--config',`${root}/config.json`,'--from',`${root}/out`,'--parts',`${root}/input`],testClock.now());};
 draft('before','08');testClock.set(new Date('2026-12-01T09:00:00Z'));retainedCorrectionCommand(['record',dir,'--id','draft-fix','--path','described','--stage','parts-review','--draft','before','--by','reviewer','--verbatim-file',join(dir,'words.txt')]);draft('after','10');testClock.set(new Date('2026-12-01T11:00:00Z'));retainedCorrectionCommand(['resolve','draft-fix',dir,'--draft','after','--by','agent','--reasoning-file',join(dir,'reasoning.txt')]);const p=load(dir);expect(check(dir).refusals).toEqual([]);expect(correctionApprovalFindings(p,'parts-review',{draft_id:'before',at:'2026-12-01T12:00:00Z'}).map(f=>f.code)).toEqual(['CORRECTION_OUTCOME']);expect(correctionApprovalFindings(p,'parts-review',{draft_id:'after',at:'2026-12-01T12:00:00Z'})).toEqual([]);
 const draftIdentity = (p.corrections as JsonObject[])[0]!.on;
 writeFileSync(join(dir, 'evidence/draft-identity.json'), JSON.stringify(draftIdentity));
 rejected(dir, 'CORRECTION_SOURCE', () => recordPartsCorrection(dir, ['--parts-file', 'evidence/draft-identity.json']));
});

test('a stored ordinary correction may name the historical version actually inspected', () => {
  const f = retainedCorrection('post');
  const open = { ...openCorrection(f.correction), at: '2026-11-04T10:00:00Z' };
  expect(check(f.dir, { ...f.project, corrections: [open] }).refusals).toEqual([]);
});

test('a stored replacement must cite the latest source at capture', () => {
  const f = retainedCorrection('post');
  const replacement: JsonObject = { ...openCorrection(f.correction), id: 'new', resolves: 'response',
    at: '2026-11-04T10:05:00Z' };
  const project = { ...f.project, corrections: [f.correction, replacement] };
  expect(check(f.dir, project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_SOURCE']);
  replacement.on = f.correction.outcome!;
  expect(check(f.dir, project).refusals).toEqual([]);
});

/** Synthetic retained draft/parts bytes, recorded through the public writers; no producer is run. */
function mixedStageOne(source:'parts'|'draft', target:'parts'|'draft', partsChanged:boolean, modelChanged:boolean) {
  const dir=projectFixture();roots.push(join(dir,'..'));
  testClock.set(new Date('2026-12-01T07:00:00Z'));
  writeFileSync(join(dir,'words.txt'),'Correct the reviewed parts or mesh.');
  writeFileSync(join(dir,'reasoning.txt'),'Declare the corrected output.');
  plantLegacyReopen(dir, 'parts-review', { by: 'reviewer', wordsFile: join(dir,'words.txt') });
  correctionCommand(['--adopt',dir]);
  const draft=(id:string,hour:string,part:string,model:string)=>{
    const root=`derived/drafts/${id}`;
    mkdirSync(join(dir,root,'input/parts'),{recursive:true});mkdirSync(join(dir,root,'out'),{recursive:true});
    const files={'config.json':'{}','input/parts.json':'{}','input/recomposite_rig.png':'synthetic stack bytes','input/parts/piece.png':part,'out/rig.json':'{}','out/motion.json':'{}','out/mesh_report.json':'{}','out/skeleton.model.json':model};
    for(const[path,bytes]of Object.entries(files))writeFileSync(join(dir,root,path),bytes);
    testClock.set(new Date(`2026-12-01T${hour}:00:00Z`));
    seedRetainedDraft([id,dir,'--config',`${root}/config.json`,'--from',`${root}/out`,'--parts',`${root}/input`],testClock.now());
    const entry=(load(dir).drafts as JsonObject[]).find(d=>d.id===id)!;
    const parts=entry.parts as JsonObject;
    const inventory=(parts.files as JsonObject[]).slice();
    const manifest=inventory.find(f=>String(f.path).endsWith('/parts.json'))!;
    // Writer validation requires codepoint order, independent of locale.
    inventory.sort((a,b)=>String(a.path)<String(b.path)?-1:1);
    const path=`evidence/${id}-inventory.json`;
    writeFileSync(join(dir,path),JSON.stringify({kind:'parts',manifest,files:inventory}));
    return path;
  };
  const before=draft('before','08','synthetic original part','{"synthetic":"original model"}');
  testClock.set(new Date('2026-12-01T09:00:00Z'));
  retainedCorrectionCommand(['record',dir,'--id','mixed-fix','--path','described','--stage','parts-review','--by','reviewer','--verbatim-file',join(dir,'words.txt'),...(source==='parts'?['--parts-file',before]:['--draft','before'])]);
  const after=draft('after','10',partsChanged?'synthetic changed part':'synthetic original part',modelChanged?'{}':'{"synthetic":"original model"}');
  const resolve=()=>{testClock.set(new Date('2026-12-01T11:00:00Z'));return retainedCorrectionCommand(['resolve','mixed-fix',dir,'--by','agent','--reasoning-file',join(dir,'reasoning.txt'),...(target==='parts'?['--parts-file',after]:['--draft','after'])]);};
  return { dir, resolve, afterInventory: after };
}

test.each([['parts','draft'],['draft','parts']] as const)('%s → %s with identical inventories refuses closure and leaves approval pending',(source,target)=>{
  const f=mixedStageOne(source,target,false,true);
  rejected(f.dir,'CORRECTION_OUTCOME',f.resolve);
  rejected(f.dir,'CORRECTION_PENDING',()=>assertCorrectionApproval(f.dir,load(f.dir),'parts-review',{draft_id:'after',at:'2026-12-01T12:00:00Z'}));
});
test.each([['parts','draft'],['draft','parts']] as const)('%s → %s with a changed part closes',(source,target)=>{
  const f=mixedStageOne(source,target,true,false);f.resolve();expect(check(f.dir).refusals).toEqual([]);
});
test('public draft correction closure and Parts replacement refuse at the retired-view cutoff', () => {
  const { dir, afterInventory } = mixedStageOne('draft', 'parts', true, false);
  const parts = ['--parts-file', afterInventory];
  // Only a retired-view capture stamped by this release's writer is held read-only.
  const project = load(dir);
  (project.corrections as JsonObject[])[0]![CORRECTION_VIEW_STAMP] = true;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  testClock.set(legacyViewSince);

  rejected(dir, 'CORRECTION_LEGACY_VIEW_READ_ONLY', () => closePartsCorrection(dir, parts, 'mixed-fix'));
  rejected(dir, 'CORRECTION_LEGACY_VIEW_READ_ONLY', () => recordPartsCorrection(dir, parts, 'current-fix', ['--resolves', 'mixed-fix']));
});

test('an earlier release\'s open draft correction dated after the retired-view instant warns and resolves onto Parts', () => {
  const { dir, afterInventory } = mixedStageOne('draft', 'parts', true, false);
  // The 2.8.0 writer stored the capture without the stamp; move its time past the instant a still-pinned project could reach.
  const project = load(dir);
  const stored = (project.corrections as JsonObject[])[0]!;
  expect(Object.hasOwn(stored, CORRECTION_VIEW_STAMP)).toBe(false);
  stored.at = CORRECTION_LEGACY_VIEW_SINCE;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  testClock.set(legacyViewSince + 60_000);

  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.filter(w => w.path === 'corrections[0]')).toEqual([expect.objectContaining({ code: 'CORRECTION_OPEN', path: 'corrections[0]' }),
    expect.objectContaining({ code: 'CORRECTION_LEGACY_PENDING', path: 'corrections[0]',
      message: expect.stringContaining('captured by an earlier release') })]);
  expect(nextProject(dir, testClock.now()).refusals.filter(f => /^corrections/.test(String(f.field)))).toEqual([]);

  expect(closePartsCorrection(dir, ['--parts-file', afterInventory], 'mixed-fix').exit).toBe(0);
  expect(load(dir).corrections).toEqual([expect.objectContaining({
    id: 'mixed-fix', on: expect.objectContaining({ kind: 'draft' }), outcome: expect.objectContaining({ kind: 'parts' }),
    closure: expect.objectContaining({ at: testClock.iso() }),
  })]);
  const closed = checkProject(dir);
  expect(closed.refusals).toEqual([]);
  expect(closed.warnings.filter(w => String(w.path).startsWith('corrections'))).toEqual([]);
});

test('an earlier release\'s open draft correction is replaced by a current Parts capture after the retired-view instant', () => {
  const { dir, afterInventory } = mixedStageOne('draft', 'parts', true, false);
  testClock.set(legacyViewSince + 60_000);
  expect(recordPartsCorrection(dir, ['--parts-file', afterInventory], 'current-fix', ['--resolves', 'mixed-fix']).exit).toBe(0);
  const replacement = (load(dir).corrections as JsonObject[]).find(row => row.id === 'current-fix')!;
  expect(replacement).toMatchObject({ resolves: 'mixed-fix', on: { kind: 'parts' }, [CORRECTION_VIEW_STAMP]: true });
  expect(checkProject(dir).refusals).toEqual([]);
});

test('public draft correction can close onto standalone Parts before the retired-view cutoff', () => {
  const { dir, afterInventory } = mixedStageOne('draft', 'parts', true, false);
  testClock.set(legacyViewSince - 1);

  expect(closePartsCorrection(dir, ['--parts-file', afterInventory], 'mixed-fix').exit).toBe(0);
  expect(load(dir).corrections).toEqual([expect.objectContaining({
    id: 'mixed-fix', on: expect.objectContaining({ kind: 'draft' }), outcome: expect.objectContaining({ kind: 'parts' }),
    closure: expect.objectContaining({ at: testClock.iso() }),
  })]);
});
test('draft → draft with identical model and parts refuses closure',()=>{const f=mixedStageOne('draft','draft',false,false);rejected(f.dir,'CORRECTION_OUTCOME',f.resolve);});
test('draft → draft with a different model closes',()=>{const f=mixedStageOne('draft','draft',false,true);f.resolve();expect(check(f.dir).refusals).toEqual([]);});
test('draft → draft with unchanged model but changed parts closes',()=>{const f=mixedStageOne('draft','draft',true,false);f.resolve();expect(check(f.dir).refusals).toEqual([]);});
test('capture is refused on a record whose stage check stopped early',()=>{const f=fixture('parts');const p=load(f.dir);p.stage='no-such-stage';writeFileSync(join(f.dir,'project.json'),JSON.stringify(p));const before=readFileSync(join(f.dir,'project.json'));let caught:unknown;try{recordPartsCorrection(f.dir,f.args);}catch(e){caught=e;}expect(caught).toBeInstanceOf(Refusal);expect((caught as Refusal).code).toBe('STAGE_UNKNOWN');expect(readFileSync(join(f.dir,'project.json'))).toEqual(before);});

function syntheticPartPngs() {
  const w = 4, h = 4;
  const beforeData = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (y < 2 && x < 2) { beforeData[i] = 200; beforeData[i + 1] = 100; beforeData[i + 2] = 80; beforeData[i + 3] = 255; }
      else if (y < 2) { beforeData[i] = 120; beforeData[i + 1] = 60; beforeData[i + 2] = 40; beforeData[i + 3] = 128; }
    }
  }
  beforeData[12 + 3] = 0;
  const maskData = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) maskData[i * 4 + 3] = 255;
  for (const x of [0, 1, 2]) {
    const i = x * 4;
    maskData[i] = 255; maskData[i + 1] = 255; maskData[i + 2] = 255; maskData[i + 3] = 255;
  }
  const afterData = new Uint8Array(beforeData);
  afterData[0] = 90; afterData[1] = 110; afterData[2] = 140; afterData[3] = 255;
  afterData[4] = 95; afterData[5] = 115; afterData[6] = 145; afterData[7] = 255;
  afterData[8 + 3] = 100; // decreased alpha inside mask is permitted
  const outsideData = new Uint8Array(afterData);
  const outIdx = (1 * w + 0) * 4; // (0,1) is outside the mask
  outsideData[outIdx] = 50;
  const addedAlphaData = new Uint8Array(afterData);
  addedAlphaData[8 + 3] = 200; // (2,0) inside mask had alpha 128 -> 200 (added alpha)
  // Restore both an antialiased fringe and entirely transparent coverage.
  const restoredData = new Uint8Array(addedAlphaData);
  restoredData[12 + 3] = 255; // (3,0), alpha 0 -> 255
  const restoredMask = new Uint8Array(maskData);
  restoredMask[12] = 255;
  const outsideAlphaData = new Uint8Array(addedAlphaData);
  outsideAlphaData[outIdx + 3] = 255; // 255 initially; use two transparent texels instead
  outsideAlphaData[(2 * w) * 4 + 3] = 255;
  outsideAlphaData[(2 * w + 1) * 4 + 3] = 1;
  const wrongBeforeData = new Uint8Array(beforeData);
  wrongBeforeData[0] = 10;
  return {
    before: encodePng(w, h, beforeData),
    mask: encodePng(w, h, maskData),
    after: encodePng(w, h, afterData),
    outside: encodePng(w, h, outsideData),
    addedAlpha: encodePng(w, h, addedAlphaData),
    restored: encodePng(w, h, restoredData),
    restoredMask: encodePng(w, h, restoredMask),
    outsideAlpha: encodePng(w, h, outsideAlphaData),
    wrongBefore: encodePng(w, h, wrongBeforeData),
    wrongSizeMask: encodePng(3, 4, new Uint8Array(3 * 4 * 4)),
  };
}

function partImageFixture(opts: { modelless?: boolean; legacyOrder?: boolean; edited?: boolean; depth?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'part-image-')));
  roots.push(root);
  const dir = join(root, 'project');
  copyWithRunningPins(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), dir);
  const pristine = load(dir);
  if (opts.legacyOrder) {
    const interview = pristine.interview as JsonObject;
    delete interview.order;
    pristine.stage_values = [...LEGACY_STAGE_VALUES];
    for (const raw of interview.waypoints as JsonObject[]) {
      if (raw.guide === null) raw.guide = { not_applicable: true, because: 'synthetic legacy-order fixture' };
    }
    const signoffs = pristine.signoffs as JsonObject[];
    const stepHashes = signoffs[1]!.step_hashes as JsonObject;
    for (const step of (pristine.plan as JsonObject).steps as JsonObject[]) {
      if (step.phase !== 'rig') continue;
      if (step.checkpoint === null) step.checkpoint = { delegated: false, by: 'user', at: signoffs[1]!.at, verbatim: signoffs[1]!.verbatim, value: step.checkpoint_proposed };
      stepHashes[String(step.id)] = stepHash(step);
    }
    delete signoffs[1]!.steps;
    signoffs[0]!.answer_hashes = selectAnswerHashes(dir, pristine, signoffs[0]!)!;
    signoffs[1]!.answer_hashes = selectAnswerHashes(dir, pristine, signoffs[1]!)!;
  }
  const partsRoot = 'derived/drafts/chain/input';
  // The parts-check fixture copies its input tree over the scratch checkpoint before any writer runs.
  withPartsCheck(dir, partsRoot);
  withPartsCheck(dir);
  const stackPath = `${partsRoot}/recomposite_rig.png`;
  const stackHash = correctionHash(readFileSync(join(dir, stackPath)));
  const chain = (pristine.drafts as JsonObject[]).find(draft => draft.id === 'chain')!;
  const stackBinding = (chain.files as JsonObject[]).find(file => file.path === stackPath)!;
  stackBinding.sha256 = stackHash;
  testClock.set(new Date('2026-11-06T01:02:05Z'));
  const move = plantHistoricalAdvance(dir, pristine, 'parts-review', testClock.now());
  // The helper uses the numbered layout. Bind the report to this fixture's actual chain root.
  rmSync(join(dir, PARTS_CHECK_ROOT), { recursive: true });
  const binding = partsCheckRecord(dir, 'evidence/parts-check.json', partsRoot, 'advances[].parts_check');
  if ('refusal' in binding) throw new Refusal(binding.refusal.code, binding.refusal.message);
  move.parts_check = binding.record;
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(pristine, null, 2)}\n`);
  const diffReport = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), 'utf8')) as JsonObject;
  (diffReport.stack as JsonObject).sha256 = stackHash;
  writeFileSync(join(dir, 'evidence/diff-components.json'), `${JSON.stringify(diffReport, null, 2)}\n`);
  const initial = load(dir);
  initial.drafts = [];
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(initial, null, 2)}\n`);
  const pngs = syntheticPartPngs();
  if (opts.edited) {
    // Synthetic report/loader contract, as in edited-part-inputs.test.ts;
    // no producer is run and no create-owned pixel measurements are claimed.
    const parts = locateParts(dir)!;
    const source = join(parts, 'src/config.ts');
    const version = (JSON.parse(readFileSync(join(parts, 'package.json'), 'utf8')) as { version: string }).version;
    mkdirSync(join(dir, 'node_modules/@rig-c/parts/src'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/@rig-c/parts/package.json'), JSON.stringify({ name: '@rig-c/parts', version, type: 'module' }));
    writeFileSync(join(dir, 'node_modules/@rig-c/parts/src/config.ts'), `export * from ${JSON.stringify(source)};
import { configFileReferences as original } from ${JSON.stringify(source)};
export function configFileReferences(config) {
  const refs = original(config).filter(ref => !ref.at.startsWith('assemble.edited_parts.'));
  return config?.assemble?.edited_parts ? [...refs, { at: 'assemble.edited_parts.receipts[0].file', value: 'input/parts/torso.png' }] : refs;
}`);
  }
  mkdirSync(join(dir, 'evidence/repaint'), { recursive: true });
  writeFileSync(join(dir, 'evidence/repaint/after.png'), pngs.after);
  writeFileSync(join(dir, 'evidence/repaint/mask.png'), pngs.mask);
  writeFileSync(join(dir, 'evidence/repaint/outside.png'), pngs.outside);
  writeFileSync(join(dir, 'evidence/repaint/added-alpha.png'), pngs.addedAlpha);
  writeFileSync(join(dir, 'evidence/repaint/restored.png'), pngs.restored);
  writeFileSync(join(dir, 'evidence/repaint/restored-mask.png'), pngs.restoredMask);
  writeFileSync(join(dir, 'evidence/repaint/outside-alpha.png'), pngs.outsideAlpha);
  writeFileSync(join(dir, 'evidence/repaint/wrong-before.png'), pngs.wrongBefore);
  writeFileSync(join(dir, 'evidence/repaint/wrong-size-mask.png'), pngs.wrongSizeMask);
  // A modelless draft is shaped like `parts rig` output: rig, motion, mesh_report, images and run.json, and no check/build compiled model.
  const stageDraft = (id: string, hour: string, topwearBytes: Uint8Array): string[] => {
    const draftRoot = `derived/drafts/${id}`;
    cpSync(join(dir, 'derived/drafts/chain'), join(dir, draftRoot), { recursive: true });
    if (opts.modelless) rmSync(join(dir, draftRoot, 'out/check'), { recursive: true, force: true });
    writeFileSync(join(dir, draftRoot, 'input/parts/torso.png'), topwearBytes);
    if (opts.depth) writeFileSync(join(dir, draftRoot, 'input/parts/torso_depth.png'), topwearBytes);
    if (opts.edited && id !== 'parent') {
      const receipt = { part: 'torso', file: 'torso.png', from_sha256: correctionHash(pngs.before), sha256: correctionHash(topwearBytes), editor: 'synthetic masked edit' };
      const configFile = join(dir, draftRoot, 'config.json');
      const config = JSON.parse(readFileSync(configFile, 'utf8')) as JsonObject;
      (config.assemble as JsonObject).edited_parts = { dir: 'input/parts', receipts: [receipt] };
      writeFileSync(configFile, JSON.stringify(config));
      const manifestFile = join(dir, draftRoot, 'input/parts.json');
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as JsonObject;
      // This hand-authored legacy manifest models a correction without an assembly reading.
      delete manifest.assembly_config;
      const torso = (manifest.parts as JsonObject[]).find(part => part.name === 'torso')!;
      torso.provenance = { ...(torso.provenance as JsonObject), edited_part: { edit: 'edited_parts[0]', dir: 'input/parts', receipt, changed_px: 1 } };
      writeFileSync(manifestFile, JSON.stringify(manifest));
    }
    testClock.set(new Date(`2026-11-06T${hour}:00:00Z`));
    return [id, dir, '--config', `${draftRoot}/config.json`, '--from', `${draftRoot}/out`, '--parts', `${draftRoot}/input`];
  };
  const writeDraft = (id: string, hour: string, topwearBytes: Uint8Array) => seedRetainedDraft(stageDraft(id, hour, topwearBytes), testClock.now());
  writeDraft('parent', '02', pngs.before);
  return { dir, pngs, writeDraft, stageDraft };
}

test('part-image positive control and round trip: masked repaint records, resolves via the new draft, and checks clean (0 refusals, 0 warnings)', () => {
  const { dir, pngs, writeDraft } = partImageFixture();
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  const res = retainedCorrectionCommand([
    'record', dir, '--id', 'repaint-torso', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso',
    '--part-image-file', 'evidence/repaint/after.png',
    '--mask-file', 'evidence/repaint/mask.png',
    '--tool', 'gemini-image-probe r5 + mask composite with tone match',
    '--json',
  ]);
  expect(res.exit).toBe(0);
  const recorded = JSON.parse(res.stdout) as JsonObject;
  expect(recorded).toMatchObject({
    schema: 'rig-create/correction@1',
    id: 'repaint-torso',
    path: 'made',
    by: 'agent',
    verbatim: null,
    stage: 'parts-review',
    artifact: {
      kind: 'part-image',
      draft: 'parent',
      part: 'torso',
      before: { path: 'derived/drafts/parent/input/parts/torso.png', sha256: correctionHash(pngs.before) },
      after: { path: 'evidence/repaint/after.png', sha256: correctionHash(pngs.after) },
      mask: { path: 'evidence/repaint/mask.png', sha256: correctionHash(pngs.mask) },
      tool: 'gemini-image-probe r5 + mask composite with tone match',
      added_alpha_texels: 0,
    },
  });
  // The writer binds no model; a record captured before that, binding the parent draft's own model, is still read.
  expect((recorded.on as JsonObject).model).toBeNull();
  const withModel = load(dir);
  delete ((withModel.corrections as JsonObject[])[0]!.artifact as JsonObject).added_alpha_texels;
  const parentModel = ((withModel.drafts as JsonObject[])[0]!.files as JsonObject[]).find(f => String(f.path).endsWith('/skeleton.model.json'))!;
  ((withModel.corrections as JsonObject[])[0]!.on as JsonObject).model = structuredClone(parentModel);
  expect(check(dir, withModel).refusals).toEqual([]);
  // Before the new draft is registered, the correction is open (WARN) and blocks approval of the parent draft.
  expect(checkProject(dir).refusals).toEqual([]);
  expect(checkProject(dir).warnings.map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);
  expect(correctionApprovalFindings(load(dir), 'parts-review', { draft_id: 'parent', at: '2026-11-06T02:45:00Z' }).map(f => f.code)).toEqual(['CORRECTION_PENDING']);
  // A later draft that does not bind the repainted after bytes refuses check as CORRECTION_PENDING.
  const beforeUnfixed = readFileSync(join(dir, 'project.json'));
  writeDraft('unfixed', '03', pngs.before);
  expect(checkProject(dir).refusals.map(f => f.code)).toContain('CORRECTION_PENDING');
  testClock.set(legacyViewSince);
  const unfixed = checkProject(dir);
  expect(unfixed.refusals.map(f => f.code)).toContain('CORRECTION_PENDING');
  expect(unfixed.warnings.filter(w => w.code === 'CORRECTION_LEGACY_PENDING')).toHaveLength(1);
  writeFileSync(join(dir, 'project.json'), beforeUnfixed);

  // Registering the new draft with the repainted part resolves the correction and makes check clean (0 refusals, 0 warnings).
  writeDraft('repainted', '03', pngs.after);
  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toEqual([]);
  expect(correctionApprovalFindings(load(dir), 'parts-review', { draft_id: 'parent', at: '2026-11-06T03:30:00Z' }).map(f => f.code)).toEqual(['CORRECTION_OUTCOME']);
  expect(correctionApprovalFindings(load(dir), 'parts-review', { draft_id: 'repainted', at: '2026-11-06T03:30:00Z' })).toEqual([]);
  testClock.set(legacyViewSince);
  expect(check(dir).warnings.some(w => w.code === 'CORRECTION_LEGACY_PENDING')).toBe(false);

  // The release writer resolves to the matching draft and refuses the parent.
  writeFileSync(join(dir, 'reasoning.txt'), 'Applied masked repaint to torso and rebuilt draft.');
  rejected(dir, 'CORRECTION_OUTCOME', () => correctionCommand(['resolve', 'repaint-torso', dir, '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]));
  rejected(dir, 'CORRECTION_OUTCOME', () => {
    testClock.set(new Date('2026-11-06T03:10:00Z'));
    retainedCorrectionCommand(['resolve', 'repaint-torso', dir, '--draft', 'parent', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]);
  });
  testClock.set(new Date('2026-11-06T03:10:00Z'));
  expect(retainedCorrectionCommand(['resolve', 'repaint-torso', dir, '--draft', 'repainted', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
});

test('a post-checkpoint part edit stays uncovered until a later verdict binds the same part bytes', () => {
  const { dir, pngs, writeDraft } = partImageFixture();
  const projectFile = join(dir, 'project.json');
  const recordVerdict = (id: string, updatedAt: string, status = 'approved') => {
    const draft = (load(dir).drafts as JsonObject[]).find(d => d.id === id)!;
    const parts = draft.parts as JsonObject;
    const files = (parts.files as JsonObject[]).map(file => ({ ...file, path: posix.relative('evidence', String(file.path)) }));
    const response: JsonObject = { schema: 'rig-review-parts-verdict/4', mode: 'parts', updatedAt, status,
      tool: { name: '@rig-c/review', version: '0.0.0-synthetic' }, source: { sha256: 'a'.repeat(64), files },
      issues: status === 'approved' ? [] : [{ id: 'edge', summary: 'Review the edge.', parts: [{ name: 'torso', imageHash: correctionHash(pngs.before) }] }] };
    const receipt = seedPartsCliReceipt(dir, id, testClock.now(), response, [String(parts.path), '--verdict', 'evidence/review.json']);
    return { exit: 0, stdout: JSON.stringify(receipt) };
  };
  testClock.set('2026-11-06T02:15:00Z');
  expect(recordVerdict('parent', testClock.iso(), 'changes-requested').exit).toBe(0);

  testClock.set('2026-11-06T02:30:00Z');
  const source = 'derived/drafts/parent/input/parts/torso.png';
  const output = 'evidence/repaint/after.png';
  expect(retainedCorrectionCommand(['record', dir, '--id', 'repaint-coverage', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso', '--part-image-file', output, '--mask-file', 'evidence/repaint/mask.png', '--tool', 'synthetic repaint']).exit).toBe(0);
  expect(derivedCommand(['add', dir, '--source', source, '--file', output, '--operation', 'synthetic repaint']).exit).toBe(0);
  const uncovered = () => (checkProject(dir).holes ?? []).filter(finding => finding.code === 'PART_EDIT_UNCOVERED');
  const holes = uncovered();
  expect(holes).toEqual([expect.objectContaining({ path: 'derived[0]', message: expect.stringContaining('part torso') })]);
  expect(holes[0]?.message).toContain('rig-create record parts');
  const next = nextProject(dir, testClock.now());
  expect(next.refusals.map(finding => finding.code)).toContain('PART_EDIT_UNCOVERED');
  expect(next.moves.some(move => move.command?.includes('draft-rig'))).toBe(false);

  const legacy = load(dir);
  delete (legacy.derived as JsonObject[])[0]!.at;
  const { refusals, warnings } = checkProject(dir);
  expect(checkProject(dir, legacy)).toMatchObject({ refusals, warnings, ok: true });
  expect(checkProject(dir, legacy).holes).toBeUndefined();

  writeDraft('repainted', '03', pngs.after);
  expect(uncovered()).toEqual(holes);
  const prepared = nextProject(dir, testClock.now());
  expect(prepared.moves.some(move => move.command?.includes('structure-snapshot'))).toBe(true);

  testClock.set('2026-11-06T03:20:00Z');
  expect(recordVerdict('repainted', '2026-11-06T02:30:00Z').exit).toBe(0);
  expect(uncovered()).toEqual(holes); // A later CLI read of an equal-time verdict does not move its clock.
  const latest = recordVerdict('repainted', '2026-11-06T03:19:00Z');
  expect(latest.exit).toBe(0);
  expect(uncovered()).toEqual([]);
  expect(checkProject(dir)).toMatchObject({ ok: true, refusals: [], warnings: [] });

  const evidence = (JSON.parse(latest.stdout) as { evidence: { path: string } }).evidence;
  writeFileSync(join(dir, evidence.path), '{}');
  expect(uncovered()).toEqual(holes);
  expect(checkProject(dir).refusals.map(finding => finding.code)).toContain('PARTS_VERDICT_RECEIPT_INVALID');
  expect(readFileSync(projectFile, 'utf8')).toContain(testClock.iso());
});

const cli = (dir: string, args: string[]) => {
  const r = Bun.spawnSync([process.execPath, ...clockedCli(), ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  return { exit: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
};

function retainedCli(args: string[]) {
  try { return { stderr: '', ...retainedCorrectionCommand(args) }; }
  catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { exit: error.exitCode, stdout: '', stderr: formatRefusal(error) };
  }
}

test('a stored model-null part-image correction resolves on rebuild and still checks clean', () => {
  const { dir, pngs, stageDraft } = partImageFixture({ modelless: true });
  const parent = (load(dir).drafts as JsonObject[])[0]!;
  expect((parent.files as JsonObject[]).some(f => String(f.path).endsWith('/skeleton.model.json'))).toBe(false);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });

  testClock.set(new Date('2026-11-06T02:30:00Z'));
  const recorded = retainedCli(['record', dir, '--id', 'repaint-torso', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso', '--part-image-file', 'evidence/repaint/after.png',
    '--mask-file', 'evidence/repaint/mask.png', '--tool', 'hand pass', '--json']);
  expect(recorded.stderr).toBe('');
  expect(recorded.exit).toBe(0);
  const on = (JSON.parse(recorded.stdout) as JsonObject).on as JsonObject;
  expect(on).toMatchObject({ kind: 'draft', id: 'parent', model: null });
  expect(((on.parts as JsonObject).manifest as JsonObject).path).toBe('derived/drafts/parent/input/parts.json');
  expect(checkProject(dir).refusals).toEqual([]);
  expect(checkProject(dir).warnings.map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);

  // A described correction on the same model-less draft is refused as before: it binds the draft's compiled model.
  writeFileSync(join(dir, 'words.txt'), 'Smooth the torso edge.');
  rejected(dir, 'CORRECTION_SOURCE', () => retainedCorrectionCommand(['record', dir, '--id', 'described-torso', '--path', 'described', '--stage', 'parts-review', '--draft', 'parent', '--by', 'reviewer', '--verbatim-file', join(dir, 'words.txt')]));
  // A described record carrying that model-null identity is refused by check, which shares the writer's validator.
  const planted = load(dir);
  planted.corrections = [...(planted.corrections as JsonObject[]), { schema: 'rig-create/correction@1', id: 'described-planted', path: 'described', by: 'reviewer', at: '2026-11-06T02:30:00Z', verbatim: 'Smooth the torso edge.', stage: 'parts-review', on: structuredClone(on), artifact: { kind: 'description' }, outcome: null, resolves: null }];
  expect(check(dir, planted).refusals.map(f => f.code)).toEqual(['CORRECTION_MALFORMED']);

  // The rebuilt draft binds the after bytes and resolves the correction.
  const drafted = seedRetainedDraft(stageDraft('repainted', '03', pngs.after), testClock.now());
  expect(drafted.exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  const checked = cli(dir, ['interview', '--check', dir]);
  expect(checked.exit).toBe(0);
  expect(correctionApprovalFindings(load(dir), 'parts-review', { draft_id: 'repainted', at: '2026-11-06T03:30:00Z' })).toEqual([]);

  // An explicit resolve writes a model-null outcome; check still reads it as changed and stays 0/0.
  writeFileSync(join(dir, 'reasoning.txt'), 'Rebuilt draft binds the masked repaint.');
  testClock.set(new Date('2026-11-06T03:10:00Z'));
  rejected(dir, 'CORRECTION_OUTCOME', () => retainedCorrectionCommand(['resolve', 'repaint-torso', dir, '--draft', 'parent', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]));
  const resolved = retainedCli(['resolve', 'repaint-torso', dir, '--draft', 'repainted', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]);
  expect(resolved.stderr).toBe('');
  expect(resolved.exit).toBe(0);
  expect(((load(dir).corrections as JsonObject[])[0]!.outcome as JsonObject)).toMatchObject({ kind: 'draft', id: 'repainted', model: null });
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
});

for (const [file, mask, count] of [
  ['added-alpha.png', 'mask.png', 1],
  ['restored.png', 'restored-mask.png', 2],
] as const) test(`part-image accepts masked alpha restoration ${file}, retains and reports ${count} texels`, () => {
  const { dir, pngs, writeDraft } = partImageFixture({ modelless: true });
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  const result = retainedCli(['record', dir, '--id', 'restore', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso', '--part-image-file', `evidence/repaint/${file}`,
    '--before-file', 'derived/drafts/parent/input/parts/torso.png', '--mask-file', `evidence/repaint/${mask}`, '--tool', 'masked restoration', '--json']);
  expect(result.exit).toBe(0);
  const record = JSON.parse(result.stdout) as JsonObject;
  expect((record.artifact as JsonObject).added_alpha_texels).toBe(count);
  expect((load(dir).corrections as JsonObject[])[0]).toEqual(record);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [{ code: 'CORRECTION_OPEN' }, { code: 'CORRECTION_LEGACY_PENDING' }] });
  writeDraft('restored', '03', file === 'restored.png' ? pngs.restored : pngs.addedAlpha);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  writeFileSync(join(dir, 'reasoning.txt'), 'Restored masked alpha.');
  testClock.set(new Date('2026-11-06T03:10:00Z'));
  const resolved = retainedCli(['resolve', 'restore', dir, '--draft', 'restored', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]);
  expect(resolved.exit).toBe(0);
  expect(resolved.stdout).toContain(`added-alpha texels: ${count}`);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  for (const invalid of [0, -1, 1.5, '2']) {
    const project = load(dir);
    (((project.corrections as JsonObject[])[0]!.artifact) as JsonObject).added_alpha_texels = invalid;
    expect(check(dir, project).refusals.map(f => f.code)).toEqual(['CORRECTION_PART_IMAGE_ALPHA_COUNT']);
  }
});

test('the released part-image writer reports the full outside alpha count and preserves project bytes', () => {
  const { dir } = partImageFixture();
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  const before = readFileSync(join(dir, 'project.json'));
  const result = retainedCli(['record', dir, '--id', 'outside-alpha', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso', '--part-image-file', 'evidence/repaint/outside-alpha.png',
    '--mask-file', 'evidence/repaint/mask.png', '--tool', 'synthetic outside alpha']);
  expect(result.exit).toBe(1);
  expect(result.stderr).toContain('CORRECTION_PART_IMAGE_ADDED_ALPHA');
  expect(result.stderr).toContain('2 texel(s) outside mask');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

test('part-image plants: edit outside mask, outside alpha, wrong before, wrong mask size, and human --by refuse and preserve project.json', () => {
  const { dir } = partImageFixture();
  const baseArgs = ['record', dir, '--id', 'bad-repaint', '--path', 'made', '--stage', 'parts-review', '--draft', 'parent', '--part', 'torso', '--mask-file', 'evidence/repaint/mask.png', '--tool', 'hand pass'];
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  // Plant 1: edit outside the mask refuses
  rejected(dir, 'CORRECTION_PART_IMAGE_OUTSIDE_MASK', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'evidence/repaint/outside.png']));
  // Plant 2: outside-mask alpha refuses, even with a valid masked increase.
  rejected(dir, 'CORRECTION_PART_IMAGE_ADDED_ALPHA', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'evidence/repaint/outside-alpha.png']));
  // Plant 3: wrong before refuses (via --before-file, unknown part, or identical after)
  rejected(dir, 'CORRECTION_PART_IMAGE_BEFORE', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'evidence/repaint/after.png', '--before-file', 'evidence/repaint/wrong-before.png']));
  rejected(dir, 'CORRECTION_PART_IMAGE_BEFORE', () => retainedCorrectionCommand(['record', dir, '--id', 'bad-part', '--path', 'made', '--stage', 'parts-review', '--draft', 'parent', '--part', 'no_such_part', '--part-image-file', 'evidence/repaint/after.png', '--mask-file', 'evidence/repaint/mask.png', '--tool', 'hand pass']));
  rejected(dir, 'CORRECTION_PART_IMAGE_BEFORE', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'derived/drafts/parent/input/parts/torso.png']));
  // Mask size mismatch refuses
  rejected(dir, 'CORRECTION_PART_IMAGE_MASK_SIZE', () => retainedCorrectionCommand(['record', dir, '--id', 'bad-mask', '--path', 'made', '--stage', 'parts-review', '--draft', 'parent', '--part', 'torso', '--part-image-file', 'evidence/repaint/after.png', '--mask-file', 'evidence/repaint/wrong-size-mask.png', '--tool', 'hand pass']));
  // Routing a human act (--by user) through part-image refuses
  rejected(dir, 'CORRECTION_MALFORMED', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'evidence/repaint/after.png', '--by', 'user']));
});

test('part-image unrecorded changes WARN; known withdrawn/superseded/post-dated repaint bytes still refuse', () => {
  // The producer explicitly declares the edit, even though no correction was recorded.
  const { dir, pngs, writeDraft } = partImageFixture({ edited: true });
  expect(writeDraft('rebuilt-by-parts', '03', pngs.after).exit).toBe(0);
  const unrecorded = checkProject(dir);
  expect(unrecorded.refusals).toEqual([]);
  expect(unrecorded.warnings.map(f => [f.code, f.path])).toEqual([['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[1].parts.files']]);
  expect(unrecorded.warnings[0]!.message).toContain(correctionHash(pngs.before));
  expect(unrecorded.warnings[0]!.message).toContain(correctionHash(pngs.after));
  expect(unrecorded.warnings[0]!.message).toContain('parent');
  expect(unrecorded.warnings[0]!.message).toContain('warning remains the record of the historical gap');
  expect(unrecorded.warnings[0]!.message).toContain('postdated correction records refuse');
  expect(unrecorded.warnings[0]!.message).toContain('through assemble.edited_parts with rig-create record parts');

  // Plant: a draft binding the after bytes of a withdrawn, superseded, or post-dated part-image correction -> refuses DRAFT_PART_REPAINT_UNRECORDED.
  const { dir: dir2, pngs: pngs2, writeDraft: writeDraft2 } = partImageFixture();
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  expect(retainedCorrectionCommand([
    'record', dir2, '--id', 'repaint-torso', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso',
    '--part-image-file', 'evidence/repaint/after.png',
    '--mask-file', 'evidence/repaint/mask.png',
    '--tool', 'hand pass',
  ]).exit).toBe(0);
  const withdrawnProject = load(dir2);
  ((withdrawnProject.corrections as JsonObject[])[0] as JsonObject).verdict = 'withdrawn';
  writeFileSync(join(dir2, 'project.json'), `${JSON.stringify(withdrawnProject, null, 2)}\n`);
  // Check refuses a draft that still binds the withdrawn correction's after bytes.
  const beforeWithdrawnAfter = readFileSync(join(dir2, 'project.json'));
  writeDraft2('uses-withdrawn-after', '03', pngs2.after);
  expect(checkProject(dir2).refusals.map(f => f.code)).toContain('DRAFT_PART_REPAINT_UNRECORDED');
  writeFileSync(join(dir2, 'project.json'), beforeWithdrawnAfter);

  // And if a draft was recorded before the correction was withdrawn or before the correction timestamp, checkProject refuses by name.
  const restoredProject = load(dir2);
  delete ((restoredProject.corrections as JsonObject[])[0] as JsonObject).verdict;
  writeFileSync(join(dir2, 'project.json'), `${JSON.stringify(restoredProject, null, 2)}\n`);
  expect(writeDraft2('repainted', '03', pngs2.after).exit).toBe(0);
  expect(checkProject(dir2).refusals).toEqual([]);

  // Reopening parts-review after a repaint is resolved does not retroactively uncover the resolving draft or refuse the reopen.
  writeFileSync(join(dir2, 'reopen-words.txt'), 'Revisit parts-review after repaint.\n');
  testClock.set(new Date('2026-11-06T04:00:00Z'));
  plantLegacyReopen(dir2, 'parts-review', { by: 'reviewer', wordsFile: join(dir2, 'reopen-words.txt') });
  expect(checkProject(dir2).refusals).toEqual([]);

  // And if a correction was withdrawn, checkProject still refuses by name.
  const postWithdrawn = load(dir2);
  ((postWithdrawn.corrections as JsonObject[])[0] as JsonObject).verdict = 'withdrawn';
  writeFileSync(join(dir2, 'project.json'), `${JSON.stringify(postWithdrawn, null, 2)}\n`);
  expect(checkProject(dir2).refusals.map(f => [f.code, f.path])).toEqual([['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[1].parts.files']]);
});

test('fresh producer split with changed named colour parts and no edited_part declaration does not WARN', () => {
  const { dir, pngs, writeDraft } = partImageFixture();
  expect(writeDraft('fresh-split', '03', pngs.after).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
});

test('changed auxiliary depth maps never become parts, including on a producer-declared edited draft', () => {
  const { dir, pngs, writeDraft, stageDraft } = partImageFixture({ edited: true, depth: true });
  const args = stageDraft('depth-only', '03', pngs.before);
  writeFileSync(join(dir, 'derived/drafts/depth-only/input/parts/torso_depth.png'), pngs.after);
  expect(seedRetainedDraft(args, testClock.now()).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  expect(writeDraft('edited-colour-and-depth', '04', pngs.after).exit).toBe(0);
  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.map(f => [f.code, f.path])).toEqual([['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[2].parts.files']]);
  expect(report.warnings[0]!.message).toContain('part torso ');
  expect(report.warnings[0]!.message).not.toContain('torso_depth');
});

test('unrecorded comparison uses exact immediate-parent A/B coverage, not a matching after hash from another pair', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'declared-repaint-')));
  roots.push(dir);
  const hash = (letter: string) => letter.repeat(64);
  const draft = (id: string, hour: string, letter: string): JsonObject => {
    const root = `derived/drafts/${id}/input`;
    const manifest = JSON.stringify({ parts: [{ name: 'torso', provenance: { edited_part: { receipt: { file: 'torso.png', sha256: hash(letter) } } } }] });
    mkdirSync(join(dir, root), { recursive: true });
    writeFileSync(join(dir, root, 'parts.json'), manifest);
    return {
      id, at: `2026-11-06T${hour}:00:00Z`,
      parts: { path: root, files: [{ path: `${root}/parts/torso.png`, sha256: hash(letter) }, { path: `${root}/parts.json`, sha256: correctionHash(Buffer.from(manifest)) }] },
    };
  };
  const parent = draft('parent', '02', 'a');
  const child = draft('child', '03', 'b');
  const correction: JsonObject = {
    id: 'pair', path: 'made', stage: 'parts-review', at: '2026-11-06T02:30:00Z',
    artifact: { kind: 'part-image', draft: 'parent', part: 'torso', before: structuredClone(((parent.parts as JsonObject).files as JsonObject[])[0]!), after: { path: 'evidence/after.png', sha256: hash('b') } },
  };
  const findings = (drafts: JsonObject[], corrections?: JsonObject[]) => {
    const project: JsonObject = { drafts };
    if (corrections !== undefined) project.corrections = corrections;
    const refusals: { code: string; path: string; message: string }[] = [];
    const warnings: typeof refusals = [];
    checkUnrecordedPartRepaints(dir, project, refusals, warnings);
    return { refusals, warnings };
  };
  expect(findings([parent])).toEqual({ refusals: [], warnings: [] });
  expect(findings([parent, draft('unchanged', '03', 'a')])).toEqual({ refusals: [], warnings: [] });
  expect(findings([parent, child], [correction])).toEqual({ refusals: [], warnings: [] });
  for (const records of [undefined, []]) {
    const result = findings([parent, child], records);
    expect(result.refusals).toEqual([]);
    expect(result.warnings.map(f => f.code)).toEqual(['DRAFT_PART_REPAINT_UNRECORDED']);
  }
  const middle = draft('middle', '02', 'c');
  middle.at = '2026-11-06T02:45:00Z';
  const wrongPair = findings([parent, middle, child], [correction]);
  expect(wrongPair.refusals).toEqual([]);
  expect(wrongPair.warnings.map(f => [f.code, f.path])).toEqual([
    ['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[1].parts.files'],
    ['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[2].parts.files'],
  ]);
  expect(wrongPair.warnings[1]!.message).toContain(hash('c'));
  expect(wrongPair.warnings[1]!.message).toContain(hash('b'));
  // Matching after alone cannot cover another part, source draft, before hash or time.
  for (const mutate of [
    (c: JsonObject) => { (c.artifact as JsonObject).part = 'other'; },
    (c: JsonObject) => { (c.artifact as JsonObject).draft = 'absent'; },
    (c: JsonObject) => { ((c.artifact as JsonObject).before as JsonObject).sha256 = hash('c'); },
    (c: JsonObject) => { c.at = '2026-11-06T04:00:00Z'; },
    (c: JsonObject) => { c.verdict = 'withdrawn'; },
  ]) {
    const record = structuredClone(correction);
    mutate(record);
    const result = findings([parent, child], [record]);
    expect(result.refusals.map(f => f.code)).toEqual(['DRAFT_PART_REPAINT_UNRECORDED']);
    expect(result.warnings).toEqual([]);
  }
  const replacement = structuredClone(correction);
  replacement.id = 'replacement';
  replacement.resolves = 'pair';
  replacement.at = '2026-11-06T02:40:00Z';
  (replacement.artifact as JsonObject).after = { path: 'evidence/other.png', sha256: hash('c') };
  expect(findings([parent, child], [correction, replacement]).refusals.map(f => f.code)).toEqual(['DRAFT_PART_REPAINT_UNRECORDED']);
  // An unrelated withdrawn correction must not hide a no-record transition.
  const unrelated = structuredClone(replacement);
  unrelated.verdict = 'withdrawn';
  const result = findings([parent, child], [unrelated]);
  expect(result.refusals).toEqual([]);
  expect(result.warnings.map(f => f.code)).toEqual(['DRAFT_PART_REPAINT_UNRECORDED']);
  writeFileSync(join(dir, 'derived/drafts/child/input/parts.json'), JSON.stringify({ parts: [{ name: 'torso', provenance: { edited_part: {} } }] }));
  expect(findings([parent, child])).toEqual({ refusals: [], warnings: [] });
});

test('legacy-order project with a resolved part-image correction on a model-less draft signs parts-review with --draft alone and passes check', () => {
  const { dir, pngs, stageDraft } = partImageFixture({ modelless: true, legacyOrder: true });
  expect(hasStageOrder(load(dir))).toBe(false);
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  expect(retainedCorrectionCommand([
    'record', dir, '--id', 'repaint-torso', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso',
    '--part-image-file', 'evidence/repaint/after.png',
    '--mask-file', 'evidence/repaint/mask.png',
    '--tool', 'hand pass',
  ]).exit).toBe(0);
  expect(seedRetainedDraft(stageDraft('repainted', '03', pngs.after), testClock.now()).exit).toBe(0);
  recordPartsReceipt(dir, 'parent', Date.parse('2026-11-06T02:15:00Z'));
  recordPartsReceipt(dir, 'repainted', Date.parse('2026-11-06T03:15:00Z'));
  writeFileSync(join(dir, 'words.txt'), 'Approve the repainted parts.\n');
  testClock.set(new Date('2026-11-06T03:30:00Z'));
  diffClassesCommand([dir, '--diff-report', 'evidence/diff-components.json', '--by', 'agent']);
  // Plant: signing the unfixed parent draft without --structure-file refuses CORRECTION_OUTCOME and preserves project.json.
  rejected(dir, 'NUMBERED_WRITER_REMOVED', () => signoffCommand([
    'parts-review', dir, '--by', 'user', '--draft', 'parent',
    '--verbatim-file', join(dir, 'words.txt'),
  ]));
  rejected(dir, 'CORRECTION_OUTCOME', () => seedStoredPartsSignoff(dir, 'parent', {
    by: 'user',
    at: testClock.now(),
    verbatim: readFileSync(join(dir, 'words.txt'), 'utf8'),
    explicitStructure: true,
  }));
  // Signing the resolving draft without --structure-file records draft_id and passes check.
  const record = seedStoredPartsSignoff(dir, 'repainted', {
    by: 'user',
    at: testClock.now(),
    verbatim: readFileSync(join(dir, 'words.txt'), 'utf8'),
    explicitStructure: true,
  });
  expect(record.draft_id).toBe('repainted');
  expect(record.structure).toBeUndefined();
  expect(checkProject(dir).refusals).toEqual([]);
});
