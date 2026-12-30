import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { asArray, checkProject } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { sha256, treeFiles } from '../src/current.ts';
import { feedbackCommand } from '../src/feedback-writers.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { decodeReviewAct, reviewActBy } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { advanceCommand, testClock } from './clock.ts';
import { clockedCli, gitEnv, ownerChatArgs, run } from './helpers.ts';
import { directionFrom, write, raw, binding, recordDirection, check, stagedDirectionAfterBounce } from './record-motion-direction-fixture.ts';

afterEach(() => testClock.reset());

test('a current direction explicitly answers both numbered bounces and carries the answers into later recordings', () => {
  const f = stagedDirectionAfterBounce();
  const versions = f.load().versions;
  const result = recordDirection(f.dir, '--answers-feedback', '2:0', '--answers-feedback', '2:1');
  expect(result.exit).toBe(0);
  const answers = [{ version: 2, verdict: 0 }, { version: 2, verdict: 1 }];
  expect(JSON.parse(result.stdout).answers_feedback).toEqual(answers);
  expect(f.load().versions).toEqual(versions);
  const checked = check(f.dir);
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');
  expect(checked.feedback.map(row => row.answered_by_current_direction)).toEqual([true, true]);
  expect(nextProject(f.dir, testClock.now()).open_direction_comments).toBeUndefined();

  const original = raw(f.dir, 'project.json');
  const recordInPlace = (...flags: string[]) => recordCommand(['direction', f.dir, '--from', 'outputs/direction',
    '--direction', CURRENT_DIRECTION_PATH, '--json', ...flags], testClock.now());
  expect(() => recordInPlace('--answers-feedback', '2:0')).toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_REF_INVALID' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(JSON.parse(recordInPlace().stdout).answers_feedback).toEqual(answers);
  expect(check(f.dir).warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');

  const laterAcceptance = f.load();
  const post = (laterAcceptance.versions as JsonObject[]).find(version => version.n === 2)!;
  post.verdicts = [...asArray(post.verdicts), {
    review: 'direction-review', verdict: 'accepted', by: 'user', verbatim: 'The old take is accepted.',
    source: 'synthetic chat', at: new Date(testClock.now() + 1000).toISOString(), on_items: [],
  }];
  const afterAcceptance = checkProject(f.dir, laterAcceptance, { now: testClock.now() + 1000 });
  expect(afterAcceptance.refusals).toEqual([]);
  expect(afterAcceptance.feedback.every(row => row.withdrawn && row.answered_by_current_direction)).toBe(true);
});

test('#1178 next supplies all required bounce answers and omission preserves the staged direction', () => {
  const f = stagedDirectionAfterBounce();
  const next = () => nextProject(f.dir, testClock.now()).moves.filter(move => move.field === 'current.direction');
  const flags = ['--answers-feedback', '2:0', '--answers-feedback', '2:1'];
  expect(next()[0]?.command).toEndWith(flags.join(' '));
  const original = raw(f.dir, 'project.json');
  const staged = treeFiles(f.dir, directionFrom);
  expect(() => recordDirection(f.dir)).toThrow(expect.objectContaining({
    code: 'DIRECTION_FEEDBACK_REQUIRED', message: expect.stringMatching(/"Keep the whole actor in frame\.".*--answers-feedback 2:0 or --leaves-feedback '2:0=<owner\|agent>:<reason>'\s+.*"Keep the background in view\.".*--answers-feedback 2:1 or --leaves-feedback '2:1=<owner\|agent>:<reason>'/),
  }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
  expect(() => recordDirection(f.dir, ...flags.slice(0, 2))).toThrow(expect.objectContaining({
    code: 'DIRECTION_FEEDBACK_REQUIRED', message: expect.stringContaining('add --answers-feedback 2:1'),
  }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
  expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);

  expect(recordDirection(f.dir, ...flags).exit).toBe(0);
  expect(check(f.dir).warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');
  expect(next().some(move => /rig-parts compose|--answers-feedback/.test(`${move.command} ${move.act}`))).toBe(false);

  const legacy = f.load();
  delete ((legacy.current as JsonObject).direction as JsonObject).answers_feedback;
  const legacyCheck = checkProject(f.dir, legacy, { now: testClock.now() });
  expect(legacyCheck.refusals).toEqual([]);
  expect(legacyCheck.warnings.filter(finding => finding.code === 'FEEDBACK_OPEN')).toHaveLength(2);
});

test.each(['owner', 'agent'] as const)('#1178 a verdict left for %s stays open without restarting compose', async actor => {
  const f = stagedDirectionAfterBounce();
  const reason = 'Framing is fixed: the open question is background=visible.';
  const before = raw(f.dir, 'project.json');
  expect(() => advanceCommand(['accepted', f.dir])).toThrow(expect.objectContaining({ code: 'ADVANCE_DIRECTION_FEEDBACK_OPEN' }));
  expect(raw(f.dir, 'project.json')).toEqual(before);
  const result = recordDirection(f.dir, '--answers-feedback', '2:0', '--leaves-feedback', `2:1=${actor}:${reason}`);
  expect(result.exit).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ answers_feedback: [{ version: 2, verdict: 0 }],
    leaves_feedback: [{ version: 2, verdict: 1, next: actor, reason }] });
  const report = check(f.dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.filter(finding => finding.code === 'FEEDBACK_OPEN').map(finding => finding.path)).toEqual(['versions[v2].verdicts[1]']);
  const next = nextProject(f.dir, testClock.now());
  expect(next).toMatchObject({ accepted: false, refusals: [] });
  expect(next.moves.some(move => /rig-parts compose|advance accepted/.test(move.command ?? ''))).toBe(false);
  const deferred = next.moves.find(move => move.field === 'versions[v2].verdicts[1]');
  expect(deferred?.role).toBe(actor === 'owner' ? 'human' : 'agent');
  expect(deferred?.command).toBeNull();
  expect(deferred?.act).toContain(`Agent's reason: ${JSON.stringify(reason)}`);
  expect(nextCommand([f.dir], testClock.now()).stdout).toContain(
    `[${deferred?.role}] (versions[v2].verdicts[1] -> versions[v2].verdicts[1]) ${deferred?.act}`,
  );
  if (actor === 'owner') {
    expect(deferred?.act).toContain('reply in chat so the agent can redo');
    expect(deferred?.act).toContain(`rig-create feedback withdraw 2:1 ${f.dir} --by owner --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`);
  }
  const saved = raw(f.dir, 'project.json');
  expect(() => advanceCommand(['accepted', f.dir])).toThrow(expect.objectContaining({ code: 'ADVANCE_DIRECTION_FEEDBACK_OPEN' }));
  expect(raw(f.dir, 'project.json')).toEqual(saved);

  expect(recordCommand(['direction', f.dir, '--from', 'outputs/direction', '--direction', CURRENT_DIRECTION_PATH,
    '--answers-feedback', '2:1'], testClock.now()).exit).toBe(0);
  expect(check(f.dir).warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');
  await withPublishedCurrentDirection(f.dir, testClock.now(), () => {
    expect(advanceCommand(['accepted', f.dir]).exit).toBe(0);
  });

  // Emulate a pre-guard record that already reached accepted with a bounce still open.
  const legacy = f.load();
  ((legacy.current as JsonObject).direction as JsonObject).answers_feedback = [{ version: 2, verdict: 0 }];
  write(f.dir, 'project.json', legacy);
  expect(check(f.dir)).toMatchObject({ ok: true, stage: 'accepted', effective_stage: 'accepted', refusals: [] });
  const acceptedNext = nextProject(f.dir, testClock.now());
  expect(acceptedNext).toMatchObject({ stage: 'accepted', accepted: false, refusals: [] });
  for (const warnings of [check(f.dir).warnings, acceptedNext.warnings]) {
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_OPEN_AT_ACCEPTED', path: 'versions[v2].verdicts[1]',
      message: expect.stringMatching(/--answers-feedback 2:1.*rig-create feedback withdraw 2:1/) }));
  }
}, 70_000);

test('#1178 an owner withdrawal closes a left verdict for next, record and advance', async () => {
  const f = stagedDirectionAfterBounce();
  expect(recordDirection(f.dir, '--answers-feedback', '2:0', '--leaves-feedback', '2:1=owner:Confirm the background.').exit).toBe(0);
  testClock.set(testClock.now() + 1000);
  const wordsFile = join(f.dir, 'withdrawal.txt');
  writeFileSync(wordsFile, 'Keep the background as it is. I withdraw that request.\n');
  expect(feedbackCommand(['withdraw', '2:1', f.dir, '--by', 'owner', ...ownerChatArgs(wordsFile)], testClock.now()).exit).toBe(0);

  const checked = check(f.dir);
  const verdict = checked.feedback.find(row => row.verdict === 'versions[v2].verdicts[1]');
  expect(verdict).toMatchObject({ withdrawn: true, withdrawn_by_owner: true });
  expect(verdict?.left_open_by_current_direction).toBeUndefined();
  expect(checked.warnings.map(finding => finding.code)).not.toContain('FEEDBACK_OPEN');
  const next = nextProject(f.dir, testClock.now());
  expect(next.moves.some(move => move.field === 'versions[v2].verdicts[1]')).toBe(false);

  await withPublishedCurrentDirection(f.dir, testClock.now(), () => {
    expect(nextProject(f.dir, testClock.now()).moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(true);
    const args = ['direction', f.dir, '--from', 'outputs/direction', '--direction', CURRENT_DIRECTION_PATH];
    const before = raw(f.dir, 'project.json');
    expect(() => recordCommand([...args, '--leaves-feedback', '2:1=owner:Confirm the background.'], testClock.now()))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_LEAVE_INVALID' }));
    expect(() => recordCommand([...args, '--answers-feedback', '2:1'], testClock.now()))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_REF_INVALID' }));
    expect(raw(f.dir, 'project.json')).toEqual(before);
    expect(recordCommand(args, testClock.now()).exit).toBe(0);
    expect(advanceCommand(['accepted', f.dir]).exit).toBe(0);
  });
}, 70_000);

test('#1178 malformed and conflicting dispositions preserve both record and staged output', () => {
  const f = stagedDirectionAfterBounce();
  const original = raw(f.dir, 'project.json');
  const staged = treeFiles(f.dir, directionFrom);
  for (const value of ['', '2:1=owner:', '2:1=owner:  ', `2:1=owner:${'x'.repeat(301)}`, '2:1=other:why', '2:9=agent:why']) {
    expect(() => recordDirection(f.dir, '--leaves-feedback', value))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_LEAVE_INVALID' }));
    expect(raw(f.dir, 'project.json')).toEqual(original);
    expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
  }
  expect(() => recordDirection(f.dir, '--answers-feedback', '2:1', '--leaves-feedback', '2:1=agent:why'))
    .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_DISPOSITION_CONFLICT' }));
  expect(raw(f.dir, 'project.json')).toEqual(original);
  expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
  expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);
});

test.each(['Review comment', 'new verdict'])('#1182 next records a replacement after a %s and carries the prior leave', trigger => {
  const f = stagedDirectionAfterBounce();
  const reason = "Keep the owner's question open: compare 'wide'=$wide.";
  expect(recordDirection(f.dir, '--answers-feedback', '2:0', '--leaves-feedback', `2:1=owner:${reason}`).exit).toBe(0);
  testClock.set(testClock.now() + 1000);
  if (trigger === 'Review comment') {
    const record = f.load();
    const act = {
      schema: JOB_COMMENT_ONLY_ACT_SCHEMA, actId: 'comment-direction', jobId: 'synthetic-job',
      publicationId: 'synthetic-publication', kind: 'comments', at: testClock.iso(),
      authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
      source: {
        sourceHash: '1'.repeat(64), projectHash: sha256(raw(f.dir, 'project.json')),
        package: { id: 'synthetic-package', revision: 'one' }, selector: null,
        direction: binding(f.dir, CURRENT_DIRECTION_PATH), model: null, optionSet: null, appliedResult: null, plan: null, parts: null,
      },
      value: { comments: [{ text: 'Hold the opening shot.' }] },
    } as const;
    const bytes = JSON.stringify(act);
    const decoded = decodeReviewAct(bytes, 'comments');
    record.comments = [commentEntry(decoded, reviewActBy(decoded), null)];
    record.review_acts = [{ schema: 'rig-create/review-act@1', kind: 'comments', actId: act.actId, jobId: act.jobId,
      bytes, sha256: sha256(bytes), comment: 0 }];
    write(f.dir, 'project.json', record);
  } else {
    seedStoredVerdict(f.dir, 2, { review: 'direction-review', verdict: 'bounced', at: testClock.now(),
      verbatim: 'Hold the opening shot.' });
  }
  cpSync(join(f.dir, 'outputs/direction'), join(f.dir, directionFrom), { recursive: true });
  const next = nextProject(f.dir, testClock.now());
  expect(next.refusals).toEqual([]);
  const move = next.moves.find(move => move.command?.startsWith('rig-create record direction '));
  expect(move).toBeDefined();
  const result = run(['bash', '-c', `function rig-create { "$exe" "$cli" "$instant" "$@"; }
    exe=$1
    cli=$2
    instant=$3
    ${move!.command}`, 'test', process.execPath, ...clockedCli()], f.dir, gitEnv());
  expect(result.code, result.stderr).toBe(0);
  expect(move?.act).toContain('If this take answers 2:1, replace its --leaves-feedback flag with --answers-feedback 2:1.');
  const recorded = (f.load().current as JsonObject).direction as JsonObject;
  expect(recorded.leaves_feedback).toEqual([{ version: 2, verdict: 1, next: 'owner', reason }]);
  expect(recorded.answers_feedback).toEqual(trigger === 'new verdict'
    ? [{ version: 2, verdict: 0 }, { version: 2, verdict: 2 }] : [{ version: 2, verdict: 0 }]);
});

test('a malformed or non-open feedback pair refuses before changing the direction record or output', () => {
  const f = stagedDirectionAfterBounce();
  const original = raw(f.dir, 'project.json');
  const staged = treeFiles(f.dir, directionFrom);
  for (const pair of ['2:not-an-index', '99:0', '1:0', '2:9']) {
    expect(() => recordDirection(f.dir, '--answers-feedback', pair))
      .toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_REF_INVALID' }));
    expect(raw(f.dir, 'project.json')).toEqual(original);
    expect(treeFiles(f.dir, directionFrom)).toEqual(staged);
    expect(existsSync(join(f.dir, 'outputs/direction'))).toBe(false);
  }
});
