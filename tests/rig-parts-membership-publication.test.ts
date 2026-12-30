import { expect, test } from 'bun:test';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { sha256 } from '../src/current.ts';
import { jobHash, publicationVersionHash } from '../src/job-outbox.ts';
import type { NextReport } from '../src/next.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { type JsonObject } from '../src/templates.ts';
import { treeDigest } from './helpers.ts';
import { AT, PUBLISHED_AT, OBSERVED_AT, CODE, REBUILT, REPUBLISHED, RIG_STAGE, read, write, invokeAt, invoke, membership, setPreRenderStage, seedSplitReview, recordRigAt, expectMembershipRefusal, signPartsAt, prepareWords, closePartsComment } from './rig-parts-membership-fixture.ts';

test.each([[0, false], [1, true]] as const)('split rig review with %i changed part images', (_count, changedPixels) => {
  const { dir, built, shown, changedName, publicationId, result, acknowledge, actSha } = seedSplitReview(changedPixels ? 'pixels' : 'manifest');
  // Keep the owner's receipt for the membership comparison and resolve the separate comment obligation.
  closePartsComment(dir, '0', actSha);
  const original = readFileSync(join(dir, 'project.json'));
  const next = invoke<NextReport>(dir, 'next');
  const checked = Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'), AT, 'interview', '--check', dir, '--json'],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const check = JSON.parse(checked.stdout.toString()) as { refusals: Finding[]; warnings: Finding[] };
  expect(checked.exitCode).toBe(changedPixels ? 1 : 0);
  if (changedPixels) {
    expect(next.refusals).toEqual([expect.objectContaining({ code: CODE, field: 'current.rig',
      message: expect.stringContaining(`Added (0): []. Removed (0): []. Changed pixels (1): ${JSON.stringify([changedName])}.`) })]);
    expect(check.refusals.map(finding => finding.code)).toEqual([CODE]);
    expect(next.accepted).toBe(false);
    expectMembershipRefusal(recordRigAt(dir, AT, 'outputs/rig'));
  } else {
    expect(next.refusals).toEqual([]);
    expect(check.refusals).toEqual([]);
    expect(check.warnings).toEqual([expect.objectContaining({ code: REBUILT,
      message: expect.stringContaining(`manifest ${shown} and the recorded rig consumed ${built}`) })]);
    expect(next.warnings?.map(finding => finding.code)).toContain(REBUILT);
    expect(next.accepted).toBe(true);
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(original);

  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-2', 2, publicationVersionHash(original, result), 'published');
  if (changedPixels) {
    prepareWords(dir);
    const signed = signPartsAt(dir, PUBLISHED_AT, 'part-display-2');
    expect(signed.exitCode, signed.stderr.toString()).toBe(0);
  }
  const republished = invoke<NextReport>(dir, 'next');
  expect(republished.refusals).toEqual([]);
  expect(republished.warnings?.map(finding => finding.code) ?? []).not.toContain(REBUILT);
  expect((republished.warnings ?? []).filter(finding => finding.code === REPUBLISHED)).toEqual(changedPixels
    ? [expect.objectContaining({ code: REPUBLISHED, path: 'current.rig',
      message: expect.stringContaining(`Added (0): []. Removed (0): []. Changed pixels (1): ${JSON.stringify([changedName])}.`) })]
    : []);
});

test('next lists added, removed and changed Parts through publication and owner relay on a stored rig', () => {
  const removedName = 'retired_part';
  const { dir, addedName, changedName, publicationId, result, acknowledge, displayParts, actSha } = seedSplitReview('pixels', removedName);
  // Keep the owner's receipt for the membership comparison and resolve the separate comment obligation.
  closePartsComment(dir, '0', actSha);
  const projectPath = join(dir, 'project.json');
  const original = readFileSync(projectPath);
  const version = publicationVersionHash(original, result);
  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-same-generation', 1, version, 'published');
  acknowledge('part-display-wrong-version', 2, sha256('wrong current parts output version'), 'published');
  const unmatched = invoke<NextReport>(dir, 'next');
  expect(unmatched.refusals.map(finding => finding.code)).toEqual([CODE]);
  expect((unmatched.warnings ?? []).map(finding => finding.code)).not.toContain(REPUBLISHED);

  acknowledge('part-display-current', 3, version, 'published');
  const awaitingWords = invoke<NextReport>(dir, 'next');
  const steps = awaitingWords.moves.filter(move => move.field === 'current.parts' || move.field === 'signoffs.parts-review.parts_publication');
  expect(steps[0]).toMatchObject({ field: 'current.parts', command: null, act: expect.stringContaining('part-display-current') });
  expect(steps[1]).toMatchObject({ field: 'signoffs.parts-review.parts_publication', command: expect.stringContaining('--parts-publication part-display-current') });
  const pending = [...awaitingWords.refusals, ...(awaitingWords.warnings ?? [])].find(finding => finding.code === CODE);
  expect(pending?.message).toContain(`Added (1): ${JSON.stringify([addedName])}. Removed (1): ${JSON.stringify([removedName])}. Changed pixels (1): ${JSON.stringify([changedName])}.`);
  expect(readFileSync(projectPath)).toEqual(original);
  const project = read(dir, 'project.json');
  const receipts = project.review_acts as JsonObject[];
  const latest = JSON.parse(String(receipts[0]!.bytes)) as JsonObject;
  const source = latest.source as JsonObject;
  latest.publicationId = 'part-display-current';
  latest.actId = 'comment-2';
  latest.at = OBSERVED_AT;
  source.sourceHash = sha256('part-display-current');
  source.parts = displayParts;
  const latestBytes = JSON.stringify(latest);
  const act = decodeReviewAct(latestBytes, 'comments');
  (project.comments as JsonObject[]).push(commentEntry(act, 'user', null));
  receipts.push({ ...receipts[0]!, actId: act.actId, comment: 1, bytes: latestBytes, sha256: jobHash(latestBytes) });
  write(dir, 'project.json', project);
  closePartsComment(dir, '1', jobHash(latestBytes));
  const afterComment = invoke<NextReport>(dir, 'next');
  expect([...afterComment.refusals, ...(afterComment.warnings ?? [])].map(finding => finding.code)).toContain(CODE);
  expect(afterComment.moves.some(move => move.command?.includes('--parts-publication part-display-current'))).toBe(true);
  prepareWords(dir);
  const unsigned = readFileSync(projectPath);
  const beforePublication = new Date(Date.parse(PUBLISHED_AT) - 1).toISOString();
  const early = signPartsAt(dir, beforePublication, 'part-display-current');
  expect(early.exitCode).toBe(1);
  expect(early.stderr.toString()).toContain(`SIGNOFF_PARTS_PUBLICATION_INVALID: signoffs.parts-review.parts_publication: the owner words at ${beforePublication} predate the Review publication at ${PUBLISHED_AT}`);
  expect(readFileSync(projectPath)).toEqual(unsigned);
  const signed = signPartsAt(dir, PUBLISHED_AT, 'part-display-current');
  expect(signed.exitCode, signed.stderr.toString()).toBe(0);
  const signedBytes = readFileSync(projectPath);
  const republished = invoke<NextReport>(dir, 'next');
  expect(republished.refusals).toEqual([]);
  expect(membership(republished)).toEqual([]);
  expect((republished.warnings ?? []).filter(finding => finding.code === REPUBLISHED)).toEqual([{
    code: REPUBLISHED, path: 'current.rig',
    message: 'current.rig: Review acknowledged current.parts publication part-display-current and the owner words are bound to it. '
      + "Compared with the older retained Parts display, the rig's bound Parts images differ. "
      + `Added (1): ${JSON.stringify([addedName])}. Removed (1): ${JSON.stringify([removedName])}. `
      + `Changed pixels (1): ${JSON.stringify([changedName])}.`,
  }]);
  const checked = invoke<{ warnings: Finding[]; refusals: Finding[] }>(dir, 'interview', '--check');
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(finding => finding.code)).not.toContain(REPUBLISHED);
  expect(readFileSync(projectPath)).toEqual(signedBytes);
});

test('record rig and advance require both the publication and the owner relay', () => {
  const { dir, project, publicationId, result, acknowledge } = seedSplitReview('pixels');
  // Keep the Parts handoff without an advance that could consume the candidate rig.
  setPreRenderStage(project, 'rigging');
  const current = project.current as JsonObject;
  const legacyRig = current.rig as JsonObject;
  delete legacyRig.parts_publication_required;
  delete current.rig;
  write(dir, 'project.json', project);
  const root = join(dir, 'outputs/rig');
  const staged = join(dir, RIG_STAGE);
  const projectPath = join(dir, 'project.json');
  const readCheck = () => invoke<{ warnings: Finding[] }>(dir, 'interview', '--check');
  const stage = () => cpSync(root, staged, { recursive: true });

  stage();
  const stagedNext = invoke<NextReport>(dir, 'next');
  expect(stagedNext.moves.slice(0, 2).map(move => move.field)).toEqual(['current.parts', 'signoffs.parts-review.parts_publication']);
  expect(membership(stagedNext)).toEqual([expect.objectContaining({ path: RIG_STAGE,
    message: expect.stringContaining('the staged rig consumed') })]);
  expect(stagedNext.moves.some(move => move.command?.startsWith('rig-create advance motion '))).toBe(true);
  rmSync(staged, { recursive: true });
  current.rig = legacyRig;
  write(dir, 'project.json', project);
  expect(membership(readCheck())).toEqual([expect.objectContaining({ code: CODE, path: 'current.rig' })]);
  const retainedNext = invoke<NextReport>(dir, 'next');
  expect(retainedNext.refusals).toEqual([]);
  expect(membership(retainedNext)).toHaveLength(1);
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  expect(retainedNext.moves.some(move => move.command?.startsWith('rig-create advance '))).toBe(false);

  stage();
  writeFileSync(join(root, 'retained.txt'), 'Only in the canonical tree.');
  let original = readFileSync(projectPath);
  const outputsBefore = treeDigest(join(dir, 'outputs'));
  const assertUnchanged = () => {
    expect(readFileSync(projectPath)).toEqual(original);
    expect(treeDigest(join(dir, 'outputs'))).toEqual(outputsBefore);
  };
  expectMembershipRefusal(recordRigAt(dir, AT));
  assertUnchanged();

  const beforePublish = invoke<NextReport>(dir, 'next');
  expect(beforePublish.moves.slice(0, 2).map(move => move.field)).toEqual(['current.parts', 'signoffs.parts-review.parts_publication']);
  expect(beforePublish.moves[0]?.command).toContain('--current parts');
  expect(beforePublish.moves[1]?.command).toBeNull();
  prepareWords(dir);
  const noPublication = signPartsAt(dir, PUBLISHED_AT, 'part-display-3');
  expect(noPublication.exitCode).toBe(1);
  expect(noPublication.stderr.toString()).toContain('SIGNOFF_PARTS_PUBLICATION_INVALID');
  assertUnchanged();
  const unbound = signPartsAt(dir, PUBLISHED_AT, undefined, new Date(EXAMPLE_NOW - 1000).toISOString());
  expect(unbound.exitCode, unbound.stderr.toString()).toBe(0);
  original = readFileSync(projectPath);
  expectMembershipRefusal(recordRigAt(dir, AT));
  assertUnchanged();

  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-2', 2, sha256('wrong current parts output version'), 'observed');
  expectMembershipRefusal(recordRigAt(dir, AT));
  assertUnchanged();

  acknowledge('part-display-3', 3, publicationVersionHash(original, result), 'observed');
  expectMembershipRefusal(recordRigAt(dir, AT));
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  const tooEarly = signPartsAt(dir, PUBLISHED_AT, 'part-display-3');
  expect(tooEarly.exitCode).toBe(1);
  expect(tooEarly.stderr.toString()).toContain('SIGNOFF_PARTS_PUBLICATION_INVALID');
  assertUnchanged();

  const signed = signPartsAt(dir, OBSERVED_AT, 'part-display-3');
  expect(signed.exitCode, signed.stderr.toString()).toBe(0);
  expect(JSON.parse(signed.stdout.toString())).toMatchObject({ verbatim: 'I agree with the Parts set in that publication.',
    parts_publication: { job_id: 'synthetic-parts-review', publication_id: 'part-display-3', source_sha256: sha256('part-display-3'), observed_at: OBSERVED_AT } });
  const republished = recordRigAt(dir, AT);
  expect(republished.exitCode, republished.stderr.toString()).toBe(0);
  expect(JSON.parse(republished.stdout.toString())).toMatchObject({ at: AT, parts_publication_required: true });
  expect(membership(readCheck())).toEqual([]);
  expect(read(dir, 'project.json').review_acts).toEqual(project.review_acts);
  rmSync(join(dir, '.rig-create-review/acknowledged-publications'), { recursive: true });
  expect(membership(readCheck())).toEqual([]);
  const advance = invokeAt(dir, AT, 'advance', 'motion');
  expect(advance.exitCode, advance.stderr.toString()).toBe(0);

  const after = read(dir, 'project.json');
  const ownerRelay = (after.signoffs as JsonObject[]).find(row => row.parts_publication !== undefined)!;
  expect(ownerRelay).toBeDefined();
  delete ownerRelay.parts_publication;
  write(dir, 'project.json', after);
  const invalid = invokeAt(dir, AT, 'interview', '--check');
  expect(invalid.exitCode).toBe(1);
  expect(JSON.parse(invalid.stdout.toString()).refusals).toContainEqual(expect.objectContaining({ code: CODE, path: 'current.rig' }));
});
