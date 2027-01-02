import { describe, expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderAgentGuide } from '../src/agent-guide.ts';
import { checkProject, formatReport } from '../src/check.ts';
import { feedbackCommand } from '../src/feedback-writers.ts';
import { historyCommand } from '../src/history.ts';
import { optionPublicationStage } from '../src/job-publication.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { resolveAdoptSource } from '../src/record-adopt.ts';
import { recordCommand } from '../src/record.ts';
import type { JsonObject } from '../src/templates.ts';
import { amendCommand, correctionCommand, directionCommand, TEST_NOW, testClock } from './clock.ts';
import { directionPublicationMove, withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { NOW, relayFlags, SAID_AT, seedCurrentDirectionProject } from './feedback-withdraw-fixture.ts';
import { arr, obj } from './fixtures.ts';
import { ownerChatArgs, run, tempDir } from './helpers.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';

describe('#1181 feedback withdraw relays owner withdrawal of an open direction verdict', () => {
  test('withdraws an open verdict, clears check and next, commits with its subject, and appears in history', async () => {
    const { dir, env, wordsFile: scratchWords } = seedCurrentDirectionProject();
    const evidence = 'evidence/owner-withdraw.txt';
    const wordsFile = join(dir, evidence);
    writeFileSync(wordsFile, readFileSync(scratchWords));

    const beforeCheck = checkProject(dir, undefined, { now: NOW });
    expect(beforeCheck.refusals).toEqual([]);
    expect(beforeCheck.warnings.filter(w => w.code === 'FEEDBACK_OPEN').map(w => w.path)).toEqual(['versions[v8].verdicts[0]']);
    expect(beforeCheck.feedback.find(f => f.verdict === 'versions[v8].verdicts[0]')).toMatchObject({
      withdrawn: false,
    });
    const beforeNext = JSON.parse(nextCommand([dir, '--json'], NOW).stdout) as NextReport;
    expect(beforeNext.warnings?.some(w => w.code === 'FEEDBACK_OPEN' && w.path === 'versions[v8].verdicts[0]')).toBe(true);
    expect(beforeNext.moves.some(m => m.act.includes('versions[v8].verdicts[0]'))).toBe(true);
    expect(beforeNext.moves.some(m => m.command?.startsWith('rig-create advance accepted'))).toBe(false);

    const beforeVersions = structuredClone(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).versions);
    const res = feedbackCommand(['withdraw', '8:0', dir, ...relayFlags(wordsFile)], NOW);
    expect(res.exit).toBe(0);
    expect(res.stderr).toBeUndefined();
    expect(res.stdout).toContain('versions[v8].verdicts[0]');

    const saved = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    expect(saved.versions).toEqual(beforeVersions);
    expect(saved.feedback_withdrawals).toEqual([
      {
        version: 8,
        verdict: 0,
        by: 'owner',
        at: new Date(NOW).toISOString(),
        owner_words: 'Ignore the earlier hold request; keep the current direction take as is.\n',
        said_at: SAID_AT,
        relayed_by: 'synthetic-operator',
        source: OWNER_CHAT_SOURCE,
      },
    ]);

    const afterCheck = checkProject(dir, undefined, { now: NOW });
    expect(afterCheck.refusals).toEqual([]);
    expect(afterCheck.warnings.some(w => w.code === 'FEEDBACK_OPEN' && w.path === 'versions[v8].verdicts[0]')).toBe(false);
    expect(afterCheck.feedback.find(f => f.verdict === 'versions[v8].verdicts[0]')).toMatchObject({
      withdrawn: true,
      withdrawn_by_owner: true,
    });
    expect(afterCheck.feedback.find(f => f.verdict === 'versions[v8].verdicts[0]')?.open_direction_comment).toBeUndefined();
    expect(formatReport(afterCheck)).toContain('versions[v8].verdicts[0] (direction-review): 0 user, 0 delegated, 0 not-asked; withdrawn in owner chat');
    expect(optionPublicationStage(saved, 'direction-review', NOW)).toBe('direction-review');
    const adoptAfter = resolveAdoptSource(saved, 'direction');
    expect(adoptAfter.ok && 'bouncedDirectionVerdict' in adoptAfter).toBe(false);

    const afterNext = JSON.parse(nextCommand([dir, '--json'], NOW).stdout) as NextReport;
    expect(afterNext.open_direction_comments).toBeUndefined();
    expect((afterNext.warnings ?? []).some(w => w.path === 'versions[v8].verdicts[0]')).toBe(false);
    expect(afterNext.moves.some(m => m.act.includes('versions[v8].verdicts[0]'))).toBe(false);
    expect(afterNext.moves.some(m => m.command === directionPublicationMove(dir))).toBe(true);

    // Git tree is clean and history shows the withdrawal commit with its exact subject.
    expect(run(['git', 'status', '--porcelain', '--', 'project.json', evidence], dir, env)).toMatchObject({ code: 0, stdout: '' });
    const commit = run(['git', 'show', '--format=', '--name-only', 'HEAD'], dir, env);
    expect(commit.code).toBe(0);
    expect(commit.stdout.trim().split('\n').sort()).toEqual([evidence, 'project.json']);
    const clone = join(tempDir(), 'clone');
    expect(run(['git', 'clone', '-q', '--', dir, clone], dir, env).code).toBe(0);
    expect(readFileSync(join(clone, evidence))).toEqual(readFileSync(wordsFile));
    expect(readFileSync(join(clone, 'project.json'))).toEqual(readFileSync(join(dir, 'project.json')));
    expect(run(['git', 'status', '--porcelain'], clone, env)).toMatchObject({ code: 0, stdout: '' });
    const historyJson = JSON.parse(historyCommand([dir, '--json']).stdout) as Array<{ subject: string; command?: string }>;
    expect(historyJson[0]).toMatchObject({
      command: 'feedback withdraw',
      subject: 'feedback withdraw: v8 verdict 0',
    });
    const cloneHistory = historyCommand([clone, '--json']);
    expect(cloneHistory).toMatchObject({ exit: 0 });
    expect(JSON.parse(cloneHistory.stdout)[0]).toMatchObject({
      sha: run(['git', 'rev-parse', 'HEAD'], dir, env).stdout.trim(),
      command: 'feedback withdraw',
      subject: 'feedback withdraw: v8 verdict 0',
    });
    expect(historyCommand([dir]).stdout).toContain('feedback withdraw: v8 verdict 0');

    await withPublishedCurrentDirection(dir, NOW + 1_000, () => {
      const published = JSON.parse(nextCommand([dir, '--json'], NOW + 1_000).stdout) as NextReport;
      expect(published.moves.some(move => move.command?.startsWith('rig-create advance accepted '))).toBe(true);
    });

    // A withdrawn verdict cannot later be answered again with --answers-feedback.
    cpSync(join(dir, 'outputs/direction'), join(dir, 'outputs/direction.next'), { recursive: true });
    expect(() =>
      recordCommand(['direction', dir, '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json', '--answers-feedback', '8:0'], NOW + 1_000),
    ).toThrow(expect.objectContaining({ code: 'DIRECTION_FEEDBACK_REF_INVALID' }));
  }, 70_000);

  test('also closes an open bounce on an adopted chain project without rebuilding current.direction', () => {
    const dir = join(tempDir('feedback-withdraw-chain-'), 'project');
    cpSync(join(import.meta.dir, '../templates/example-chain'), dir, { recursive: true });
    try {
      testClock.set(TEST_NOW);
      const words = join(dir, 'evidence/revise-direction.txt');
      writeFileSync(words, 'Keep the push-in and make its camera move gentler.\n');
      const input = 'evidence/direction-revision.json';
      const direction = JSON.parse(readFileSync(join(dir, 'evidence/direction-input.json'), 'utf8')) as JsonObject;
      obj(arr(obj(direction.camera).keys)[1]).box = { x: -61, y: 3, width: 122, height: 122 };
      writeFileSync(join(dir, input), `${JSON.stringify(direction, null, 2)}\n`);
      expect(amendCommand(['direction-review', dir, '--kind', 'motion-track', '--target', 'camera', '--change', input,
        '--by', 'user', ...ownerChatArgs(words)]).exit).toBe(0);
      testClock.set(TEST_NOW + 1_000);
      expect(seedRetainedDirectionPost(['write', '3', dir, '--file', input, '--rig', '1'], testClock.now()).exit).toBe(0);
      testClock.set(TEST_NOW + 2_000);
      seedStoredVerdict(dir, 3, { review: 'direction-review', verdict: 'bounced', by: 'user',
        at: testClock.now(), verbatim: 'Hold the wide view longer.\n', source: 'synthetic review' });
      testClock.set(TEST_NOW + 3_000);
      expect(recordCommand(['rig', dir, '--adopt'], testClock.now()).exit).toBe(0);
      expect(directionCommand(['--adopt', dir]).exit).toBe(0);
      expect(correctionCommand(['--adopt', dir]).exit).toBe(0);

      expect(checkProject(dir, undefined, { now: testClock.now() }).warnings).toContainEqual(
        expect.objectContaining({ code: 'FEEDBACK_OPEN', path: 'versions[v3].verdicts[0]' }),
      );
      const beforeNext = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
      expect(beforeNext.moves.some(m => m.act.includes('--answers-feedback 3:0'))).toBe(true);
      const withdrawWords = join(dir, 'evidence/withdraw-bounce.txt');
      writeFileSync(withdrawWords, 'Never mind that wide-view hold.\n');
      testClock.set(TEST_NOW + 4_000);
      expect(
        feedbackCommand(['withdraw', '3:0', dir, '--by', 'owner', ...ownerChatArgs(withdrawWords)], testClock.now()).exit,
      ).toBe(0);
      const closedCheck = checkProject(dir, undefined, { now: testClock.now() });
      expect(closedCheck.warnings.some(w => w.code === 'FEEDBACK_OPEN' && w.path === 'versions[v3].verdicts[0]')).toBe(false);
      const next = JSON.parse(nextCommand([dir, '--json'], testClock.now()).stdout) as NextReport;
      expect(next.moves.some(m => m.act.includes('versions[v3].verdicts[0]'))).toBe(false);
    } finally {
      testClock.reset();
    }
  });


  test('shipped agent guide names feedback withdraw and stays under 10,000 bytes', () => {
    const guide = renderAgentGuide();
    expect(guide).toContain(
      '`rig-create feedback withdraw <N>:<K> --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>`',
    );
    expect(Buffer.byteLength(guide)).toBeLessThan(10_000);
  });
});
