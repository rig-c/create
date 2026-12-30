import { syntheticReviewRunner } from './review-read-fixture.ts';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CorrectionError, correctionApplied, correctionApprovalFindings, validateCorrectionPatch } from '../src/corrections.ts';
import { readReview, selectedReviewFeedback } from '../src/review-read.ts';
import type { JsonObject } from '../src/templates.ts';
import { correctionCommentsFixture, commentsReviewRunner, COMMENTS_APPLY_ID } from './correction-fixture.ts';
import { correctionCommand, testClock } from './clock.ts';
import { legacyViewSince, roots, fixture, load, check, rejected, recordPartsCorrection, closePartsCorrection, retainedCorrection, openCorrection, resetCorrections } from './corrections-fixture.ts';

afterEach(resetCorrections);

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
