import { afterEach, expect, test } from 'bun:test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { sha256 } from '../src/current.ts';
import { shellWord } from '../src/shell-word.ts';
import { checkProject, testClock } from './clock.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { arr, copyLegacyCurrentExample, fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import {
  JOB,
  ORIGIN,
  bindCurrentExampleCommentJob,
  buildCurrentExampleComment,
  buildRecordedRigComment,
  ingestComment,
  load,
  noChangeReply,
  openCommentCode,
  outputCommentFinding,
  runCommentCli,
  save,
} from './comment-closures-fixture.ts';

afterEach(() => testClock.reset());

const dispositionCutoff = Date.parse('2026-12-04T04:00:00Z');

function readyForAcceptance(): string {
  return realpathSync(fixture(project => {
    project.stage = 'direction';
    project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
  }, 'example-current/project.json'));
}

function expectOutputCommentRefusal(dir: string, args: string[], index: number, actSha: string): void {
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const result = runCommentCli(args);
  expect(result.code, result.stderr || result.stdout).toBe(1);
  expect(result.stderr).toContain(`${openCommentCode}:`);
  expect(result.stderr).toContain(`project.json.comments[${index}]:`);
  const close = `rig-create comment --close ${index} ${shellWord(dir)} --act-sha256 ${actSha}`;
  expect(result.stderr).toContain(`${close} --after '<path>=<sha256>'`);
  expect(result.stderr).toContain(`${close} --no-change --reason '<reason>' --answers-comment ${actSha} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`);
  expect(readFileSync(file)).toEqual(before);
}

function expectAcceptedOutputCommentWarning(dir: string, index: number): void {
  const finding = outputCommentFinding(index);
  const check = checkProject(dir);
  expect(check).toMatchObject({ stage: 'accepted', ok: true, refusals: [] });
  expect(check.warnings.filter(warning => warning.code === openCommentCode)).toEqual([finding]);

  const handoffJson = runCommentCli(['handoff', dir, '--json']);
  expect(handoffJson.code, handoffJson.stderr).toBe(0);
  expect(JSON.parse(handoffJson.stdout)).toMatchObject({
    ok: true, record: 'current.rig', warnings: expect.arrayContaining([finding]),
  });
  const handoffText = runCommentCli(['handoff', dir]);
  expect(handoffText.code, handoffText.stderr).toBe(0);
  expect(handoffText.stdout).toContain('handoff: post work is on current.rig');
  expect(handoffText.stdout + handoffText.stderr).toContain(`${openCommentCode}:`);
  expect(handoffText.stdout + handoffText.stderr).toContain(`project.json.comments[${index}]:`);

  const checkText = runCommentCli(['interview', '--check', dir]);
  expect(checkText.code, checkText.stderr).toBe(0);
  expect(checkText.stdout).toMatch(/^open output comments: /m);
  expect(checkText.stdout).not.toMatch(/^clean: /m);
}

function expectAcceptedOutputCommentRefusal(dir: string, index: number, actSha: string): void {
  const check = runCommentCli(['interview', '--check', dir, '--json']);
  expect(check.code, check.stderr || check.stdout).toBe(1);
  expect(JSON.parse(check.stdout)).toMatchObject({ stage: 'accepted', ok: false, refusals: [outputCommentFinding(index)] });
  for (const args of [['handoff', dir], ['handoff', dir, '--json']]) {
    expectOutputCommentRefusal(dir, args, index, actSha);
  }
}

test('#1446 direction-stage handoff warns and a new acceptance refuses open recorded feedback', async () => {
  const dir = readyForAcceptance();
  await withPublishedCurrentDirection(dir, EXAMPLE_NOW - 1_000, () => {
    const advance = ['advance', 'accepted', dir];
    const handoff = ['handoff', dir, '--json'];
    testClock.set(EXAMPLE_NOW - 1_000);
    const actSha = ingestComment(dir, buildRecordedRigComment(dir, 'rig-change', 'Please clarify the planned face adjustment.'));
    expect(checkProject(dir)).toMatchObject({ stage: 'direction', refusals: [], warnings: [outputCommentFinding(0)],
      comments: [expect.objectContaining({ comment: 0, status: 'current', closed: false })] });

    testClock.set(EXAMPLE_NOW);
    expectOutputCommentRefusal(dir, advance, 0, actSha);
    const warned = runCommentCli(handoff);
    expect(warned.code, warned.stderr).toBe(0);
    expect(JSON.parse(warned.stdout).warnings).toContainEqual(outputCommentFinding(0));

    const closed = runCommentCli(['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change',
      '--reason', 'The owner confirmed the existing face position.', ...noChangeReply(dir, actSha, 'Keep the face where it is.')]);
    expect(closed.code, closed.stderr).toBe(0);
    const accepted = runCommentCli(advance);
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(obj(arr(load(dir).advances).at(-1)).comment_dispositions).toEqual([
      { comment: 0, act_sha256: actSha, closure: 0, disposition: 'no-change' },
    ]);
    expect(checkProject(dir)).toMatchObject({ stage: 'accepted', refusals: [], warnings: [],
      comments: [expect.objectContaining({ comment: 0, closed: true })] });
    const handedOff = runCommentCli(handoff);
    expect(handedOff.code, handedOff.stderr).toBe(0);
    expect(JSON.parse(handedOff.stdout)).toMatchObject({ ok: true, record: 'current.rig' });
  });
}, 70_000);

test('#1446 informational feedback needs a no-change disposition and candidate feedback can remain open', async () => {
  const dir = readyForAcceptance();
  await withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => {
    const advance = ['advance', 'accepted', dir];
    testClock.set(EXAMPLE_NOW);
    const candidate = buildCurrentExampleComment(dir, 'candidate-comment', 'Try this angle in another candidate.');
    const source = obj(candidate.source);
    source.selector = { kind: 'candidate', setSha256: 'a'.repeat(64), askId: 'camera', optionId: 'baseline',
      receipt: { path: 'candidate.json', sha256: 'b'.repeat(64) } };
    source.parts = null;
    obj(source.model).path = 'skeleton.model.json';
    ingestComment(dir, candidate);
    const actSha = ingestComment(dir, buildRecordedRigComment(dir, 'informational-comment', 'The face alignment looks good.'));
    expectOutputCommentRefusal(dir, advance, 1, actSha);

    testClock.set(EXAMPLE_NOW + 1_000);
    const closed = runCommentCli(['comment', '--close', '1', dir, '--act-sha256', actSha, '--no-change',
      '--reason', 'The remark confirms the existing face alignment.']);
    expect(closed.code, closed.stderr).toBe(0);
    expect(load(dir).comment_closures).toEqual([expect.objectContaining({ comment: 1, no_change: true, after: [] })]);
    const accepted = runCommentCli(advance);
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(accepted.stdout).toContain('comments[1] closed by agent: "The face alignment looks good."');
    expect(obj(arr(load(dir).advances).at(-1)).comment_dispositions).toEqual([
      { comment: 1, act_sha256: actSha, closure: 0, disposition: 'no-change' },
    ]);
    expect(checkProject(dir)).toMatchObject({ stage: 'accepted', refusals: [], warnings: [], comments: [
      expect.objectContaining({ comment: 0, subject: expect.objectContaining({ kind: 'candidate' }), closed: false }),
      expect.objectContaining({ comment: 1, closed: true }),
    ] });
    const handedOff = runCommentCli(['handoff', dir, '--json']);
    expect(handedOff.code, handedOff.stderr).toBe(0);
  });
}, 70_000);

test('#1446 a pre-cutoff acceptance warns on open recorded feedback whether it predates or follows acceptance', () => {
  const dir = join(realpathSync(tempDir()), 'project');
  copyLegacyCurrentExample(dir);
  const historical = load(dir);
  historical.review_job = { jobId: JOB, origin: ORIGIN };
  save(dir, historical);
  bindCurrentExampleCommentJob(dir);

  const advance = ['advance', 'accepted', dir, '--json'];
  const acceptance = obj(arr(historical.advances).at(-1));
  expect(acceptance.stage).toBe('accepted');
  const acceptedAt = Date.parse(String(acceptance.at));
  const rebuiltAt = Date.parse(String(obj(obj(historical.current).rig).at));
  expect(rebuiltAt).toBeLessThan(acceptedAt);
  expect(acceptedAt).toBeLessThan(dispositionCutoff);
  testClock.set(acceptedAt);
  const priorView = buildRecordedRigComment(dir, 'prior-rig-comment', 'Please adjust the head placement.');
  const model = obj(obj(priorView.source).model);
  const rebuiltModel = `${String(model.path)}=${String(model.sha256)}`;
  // The fixture keeps the recorded rebuild. The Review receipt describes the rig shown before it.
  priorView.at = new Date(rebuiltAt - 1).toISOString();
  model.sha256 = sha256('Synthetic model bytes from the previous rig publication.\n');
  const earlierSha = ingestComment(dir, priorView);
  expect(checkProject(dir).comments).toEqual([expect.objectContaining({ comment: 0, status: 'earlier', closed: false })]);

  testClock.set(dispositionCutoff - 1);
  expectAcceptedOutputCommentWarning(dir, 0);

  testClock.set(dispositionCutoff);
  expectAcceptedOutputCommentWarning(dir, 0);
  expectOutputCommentRefusal(dir, advance, 0, earlierSha);

  // A 3.0.0 acceptance keeps warning even when recorded after the old cutoff.
  const beforeCutoff = load(dir);
  const atCutoff = load(dir);
  obj(arr(atCutoff.advances).at(-1)).at = new Date(dispositionCutoff + 1).toISOString();
  testClock.set(dispositionCutoff + 1);
  save(dir, atCutoff);
  expectAcceptedOutputCommentWarning(dir, 0);
  save(dir, beforeCutoff);

  testClock.set(EXAMPLE_NOW);
  const closedEarlier = runCommentCli(['comment', '--close', '0', dir, '--act-sha256', earlierSha, '--after', rebuiltModel]);
  expect(closedEarlier.code, closedEarlier.stderr).toBe(0);
  const laterSha = ingestComment(dir, buildRecordedRigComment(dir, 'after-acceptance', 'The head now looks right.'));
  expect(checkProject(dir).comments).toEqual([
    expect.objectContaining({ comment: 0, status: 'earlier', closed: true }),
    expect.objectContaining({ comment: 1, closed: false }),
  ]);
  expectAcceptedOutputCommentWarning(dir, 1);
  expectOutputCommentRefusal(dir, advance, 1, laterSha);

  testClock.set(EXAMPLE_NOW + 1_000);
  const closedLater = runCommentCli(['comment', '--close', '1', dir, '--act-sha256', laterSha, '--no-change',
    '--reason', 'The owner confirmed the rebuilt head placement.', ...noChangeReply(dir, laterSha, 'Keep the rebuilt placement.')]);
  expect(closedLater.code, closedLater.stderr).toBe(0);
  const cleared = checkProject(dir);
  expect(cleared).toMatchObject({ stage: 'accepted', ok: true, refusals: [] });
  expect(cleared.warnings.some(warning => warning.code === openCommentCode)).toBe(false);
  const handedOff = runCommentCli(['handoff', dir, '--json']);
  expect(handedOff.code, handedOff.stderr).toBe(0);
  expect(handedOff.stdout).not.toContain(openCommentCode);
});

test('#1446 the Review comment writer can ingest after post-cutoff acceptance; each open comment still blocks check and handoff', async () => {
  const dir = readyForAcceptance();
  await withPublishedCurrentDirection(dir, EXAMPLE_NOW, () => {
    testClock.set(EXAMPLE_NOW);
    expect(testClock.now()).toBeGreaterThan(dispositionCutoff);
    const advance = ['advance', 'accepted', dir, '--json'];
    const accepted = runCommentCli(advance);
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(JSON.parse(accepted.stdout)).toMatchObject({ from_stage: 'direction', stage: 'accepted', at: testClock.iso(), comment_dispositions: [] });

    testClock.set(EXAMPLE_NOW + 1_000);
    const firstSha = ingestComment(dir, buildRecordedRigComment(dir, 'first-late-comment', 'Please check the face alignment.'));
    expectAcceptedOutputCommentRefusal(dir, 0, firstSha);
    testClock.set(EXAMPLE_NOW + 2_000);
    const secondSha = ingestComment(dir, buildRecordedRigComment(dir, 'second-late-comment', 'Please check the head placement.'));
    expectAcceptedOutputCommentRefusal(dir, 0, firstSha);

    testClock.set(EXAMPLE_NOW + 3_000);
    const close = (index: number, actSha: string, reason: string) => {
      const result = runCommentCli(['comment', '--close', String(index), dir, '--act-sha256', actSha,
        '--no-change', '--reason', reason, ...noChangeReply(dir, actSha, reason)]);
      expect(result.code, result.stderr).toBe(0);
    };
    close(0, firstSha, 'The face already aligns with the painting.');
    expectAcceptedOutputCommentRefusal(dir, 1, secondSha);
    expectOutputCommentRefusal(dir, advance, 1, secondSha);

    close(1, secondSha, 'The head already matches the requested placement.');
    expect(checkProject(dir)).toMatchObject({ stage: 'accepted', ok: true, refusals: [], warnings: [], comments: [
      expect.objectContaining({ comment: 0, closed: true }),
      expect.objectContaining({ comment: 1, closed: true }),
    ] });
    const handoffJson = runCommentCli(['handoff', dir, '--json']);
    expect(handoffJson.code, handoffJson.stderr).toBe(0);
    expect(JSON.parse(handoffJson.stdout)).toMatchObject({ ok: true, record: 'current.rig' });
    expect(handoffJson.stdout).not.toContain(openCommentCode);
    const handoffText = runCommentCli(['handoff', dir]);
    expect(handoffText.code, handoffText.stderr).toBe(0);
    expect(handoffText.stdout + handoffText.stderr).not.toContain(openCommentCode);
  });
}, 70_000);
