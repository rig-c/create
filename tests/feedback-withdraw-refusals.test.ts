import { describe, expect, test } from 'bun:test';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { feedbackCommand } from '../src/feedback-writers.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { writeRecord } from '../src/record-input.ts';
import type { JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { NOW, relayFlags, seedCurrentDirectionProject } from './feedback-withdraw-fixture.ts';
import { arr, obj } from './fixtures.ts';
import { cli, tempDir, treeDigest } from './helpers.ts';

describe('#1181 feedback withdraw refusals and guards', () => {
  test('refuses an answered verdict by name (FEEDBACK_ALREADY_ANSWERED) and leaves files byte-identical', () => {
    // 1) Answered by current.direction.answers_feedback
    const currentAnswered = seedCurrentDirectionProject(project => {
      obj(obj(project.current).direction).answers_feedback = [{ version: 8, verdict: 0 }];
    });
    const digest1 = treeDigest(currentAnswered.dir);
    expect(() =>
      feedbackCommand(['withdraw', '8:0', currentAnswered.dir, ...relayFlags(currentAnswered.wordsFile)], NOW),
    ).toThrow(expect.objectContaining({ code: 'FEEDBACK_ALREADY_ANSWERED' }));
    expect(treeDigest(currentAnswered.dir)).toEqual(digest1);

    // 2) Answered by a later version's answers_feedback
    const versionAnswered = seedCurrentDirectionProject(project => {
      arr(project.versions).push({
        ...structuredClone(arr(project.versions).map(obj)[1]!),
        n: 9,
        original_n: 9,
        at: new Date(EXAMPLE_ANCHOR + 10_000).toISOString(),
        answers_feedback: [{ version: 8, verdict: 0 }],
        original_verdicts: [],
        verdicts: [],
      });
    });
    const digest2 = treeDigest(versionAnswered.dir);
    expect(() =>
      feedbackCommand(['withdraw', '8:0', versionAnswered.dir, ...relayFlags(versionAnswered.wordsFile)], NOW),
    ).toThrow(expect.objectContaining({ code: 'FEEDBACK_ALREADY_ANSWERED' }));
    expect(treeDigest(versionAnswered.dir)).toEqual(digest2);
  });

  test('refuses verdicts that are not open by name (FEEDBACK_NOT_OPEN) and leaves files byte-identical', () => {
    const { dir, wordsFile } = seedCurrentDirectionProject(project => {
      // Leave v7:1 unanswered by removing v8's answer only on a copy? Keep v7:0 accepted and add an open rig bounce on v9-free v7?
      // Here v7:0 is accepted rig-review, v8:1 is agent bounce, v8:2 is provisional.
      void project;
    });
    const before = treeDigest(dir);

    // Missing version / missing verdict index / rig-review verdict (out of scope) / agent bounce / provisional
    for (const pair of ['99:0', '8:9', '7:0', '7:1', '8:1', '8:2']) {
      expect(() =>
        feedbackCommand(['withdraw', pair, dir, ...relayFlags(wordsFile)], NOW),
      ).toThrow(expect.objectContaining({ code: pair === '7:1' ? 'FEEDBACK_NOT_OPEN' : 'FEEDBACK_NOT_OPEN' }));
      expect(treeDigest(dir)).toEqual(before);
    }

    // Withdraw 8:0 once, then verify a second withdrawal is refused as FEEDBACK_NOT_OPEN.
    expect(feedbackCommand(['withdraw', '8:0', dir, ...relayFlags(wordsFile, 'owner')], NOW).exit).toBe(0);
    const afterFirst = treeDigest(dir);
    expect(() =>
      feedbackCommand(['withdraw', '8:0', dir, ...relayFlags(wordsFile, 'owner')], NOW + 1_000),
    ).toThrow(expect.objectContaining({ code: 'FEEDBACK_NOT_OPEN' }));
    expect(treeDigest(dir)).toEqual(afterFirst);

    // Already withdrawn by a later acceptance on the same version
    const acceptedLater = seedCurrentDirectionProject(project => {
      const v8 = arr(project.versions).map(obj).find(v => v.n === 8)!;
      arr(v8.verdicts).push({
        by: 'owner',
        at: new Date(EXAMPLE_ANCHOR + 8_000).toISOString(),
        review: 'direction-review',
        verdict: 'accepted',
        verbatim: 'Accepted after another look.',
        source: 'synthetic review',
        on_items: [],
      });
    });
    const digestAccepted = treeDigest(acceptedLater.dir);
    expect(() =>
      feedbackCommand(['withdraw', '8:0', acceptedLater.dir, ...relayFlags(acceptedLater.wordsFile)], NOW),
    ).toThrow(expect.objectContaining({ code: 'FEEDBACK_NOT_OPEN' }));
    expect(treeDigest(acceptedLater.dir)).toEqual(digestAccepted);

    // Superseded by a later unanswered numbered version (FEEDBACK_UNANSWERED, not open)
    const laterUnanswered = seedCurrentDirectionProject(project => {
      arr(project.versions).push({
        ...structuredClone(arr(project.versions).map(obj)[1]!),
        n: 9,
        original_n: 9,
        at: new Date(EXAMPLE_ANCHOR + 10_000).toISOString(),
        answers_feedback: [],
        original_verdicts: [],
        verdicts: [],
      });
    });
    const digestLater = treeDigest(laterUnanswered.dir);
    expect(() =>
      feedbackCommand(['withdraw', '8:0', laterUnanswered.dir, ...relayFlags(laterUnanswered.wordsFile)], NOW),
    ).toThrow(expect.objectContaining({ code: 'FEEDBACK_NOT_OPEN' }));
    expect(treeDigest(laterUnanswered.dir)).toEqual(digestLater);
  });

  test('enforces current-path scope, usage, relay validation, PROJECT_COMMIT_DIRTY, journal validation and source-change guard', async () => {
    const { dir, env, wordsFile } = seedCurrentDirectionProject();
    const initial = treeDigest(dir);

    // Usage errors (FEEDBACK_WITHDRAW_USAGE, exit 2)
    for (const badArgs of [
      ['feedback'],
      ['feedback', 'close', '8:0', dir],
      ['feedback', 'withdraw'],
      ['feedback', 'withdraw', 'v8:0', dir, ...relayFlags(wordsFile)],
      ['feedback', 'withdraw', '0:0', dir, ...relayFlags(wordsFile)],
      ['feedback', 'withdraw', '8:0', dir, 'extra', ...relayFlags(wordsFile)],
      ['feedback', 'withdraw', '8:0', dir, '--unknown', ...relayFlags(wordsFile)],
    ]) {
      const res = cli(badArgs, dir, env);
      expect(res.code).toBe(2);
      expect(res.stderr).toContain('FEEDBACK_WITHDRAW_USAGE');
      expect(treeDigest(dir)).toEqual(initial);
    }

    // Reuses readOwnerChat directly (OWNER_CHAT_REQUIRED / OWNER_CHAT_INVALID)
    expect(() => feedbackCommand(['withdraw', '8:0', dir, '--by', 'owner'], NOW)).toThrow(
      expect.objectContaining({ code: 'OWNER_CHAT_REQUIRED' }),
    );
    expect(() => feedbackCommand(['withdraw', '8:0', dir, ...relayFlags(wordsFile, 'agent')], NOW)).toThrow(
      expect.objectContaining({ code: 'OWNER_CHAT_INVALID' }),
    );
    expect(() =>
      feedbackCommand(['withdraw', '8:0', dir, ...relayFlags(wordsFile), '--verbatim-file', wordsFile], NOW),
    ).toThrow(expect.objectContaining({ code: 'OWNER_CHAT_INVALID' }));
    expect(treeDigest(dir)).toEqual(initial);

    // PROJECT_COMMIT_DIRTY refuses before writing when project.json has pending edits
    const recordFile = join(dir, 'project.json');
    const cleanBytes = readFileSync(recordFile);
    writeFileSync(recordFile, `${cleanBytes.toString('utf8').trimEnd()}\n\n`);
    const dirtyBytes = readFileSync(recordFile);
    expect(() => feedbackCommand(['withdraw', '8:0', dir, ...relayFlags(wordsFile)], NOW)).toThrow(
      expect.objectContaining({ code: 'PROJECT_COMMIT_DIRTY' }),
    );
    expect(readFileSync(recordFile)).toEqual(dirtyBytes);
    writeFileSync(recordFile, cleanBytes);

    // PROJECT_COMMIT_FAILED rolls back project.json to pre-write bytes when the Git commit fails
    const lockFile = join(dir, '.git/index.lock');
    writeFileSync(lockFile, 'stale lock\n');
    try {
      expect(() => feedbackCommand(['withdraw', '8:0', dir, ...relayFlags(wordsFile)], NOW)).toThrow(
        expect.objectContaining({ code: 'PROJECT_COMMIT_FAILED' }),
      );
      expect(readFileSync(recordFile)).toEqual(cleanBytes);
    } finally {
      rmSync(lockFile, { force: true });
    }

    // Numbered-only project refuses with FEEDBACK_WITHDRAW_NOT_CURRENT
    const numberedDir = join(tempDir('feedback-withdraw-numbered-'), 'project');
    cpSync(join(import.meta.dir, '../templates/example-numbered'), numberedDir, { recursive: true });
    writeFileSync(join(numberedDir, 'project.json'), readFileSync(join(numberedDir, 'example-project.json')));
    const numWords = join(numberedDir, 'words.txt');
    writeFileSync(numWords, 'Withdraw numbered verdict.\n');
    const numProjectBefore = readFileSync(join(numberedDir, 'project.json'));
    expect(() => feedbackCommand(['withdraw', '3:0', numberedDir, ...relayFlags(numWords)], NOW)).toThrow(
      expect.objectContaining({ code: 'FEEDBACK_WITHDRAW_NOT_CURRENT' }),
    );
    expect(readFileSync(join(numberedDir, 'project.json'))).toEqual(numProjectBefore);

    // Check validates tampered feedback_withdrawals entries (FEEDBACK_WITHDRAWAL_INVALID / OWNER_CHAT_REQUIRED)
    const base = JSON.parse(cleanBytes.toString('utf8')) as JsonObject;
    expect(
      checkProject(dir, { ...base, feedback_withdrawals: 'bad' }, { now: NOW }).refusals.map(r => r.code),
    ).toContain('FEEDBACK_WITHDRAWAL_INVALID');
    expect(
      checkProject(
        dir,
        {
          ...base,
          feedback_withdrawals: [
            {
              version: 8,
              verdict: 0,
              by: 'owner',
              at: '2026-11-01T00:01:00.000Z', // precedes BOUNCE_AT
              owner_words: 'Early.',
              said_at: '2026-11-01T00:01:00Z',
              relayed_by: 'op',
              source: OWNER_CHAT_SOURCE,
            },
          ],
        },
        { now: NOW },
      ).refusals.map(r => r.code),
    ).toContain('FEEDBACK_WITHDRAWAL_INVALID');
    expect(
      checkProject(
        dir,
        { ...base, feedback_withdrawals: [{ version: 8, verdict: 0, by: 'owner', at: new Date(NOW).toISOString() }] },
        { now: NOW },
      ).refusals.map(r => r.code),
    ).toContain('OWNER_CHAT_REQUIRED');

    // FEEDBACK_WITHDRAW_SOURCE_CHANGED when original bytes drift before atomic rename
    const drifted = Buffer.from(`${cleanBytes.toString('utf8').trimEnd()} `);
    expect(() =>
      writeRecord(recordFile, drifted, base, 'rig-create-feedback-withdraw', 'FEEDBACK_WITHDRAW_SOURCE_CHANGED'),
    ).toThrow(expect.objectContaining({ code: 'FEEDBACK_WITHDRAW_SOURCE_CHANGED' }));
    expect(readFileSync(recordFile)).toEqual(cleanBytes);

    // After withdrawing 8:0, advance accepted succeeds cleanly.
    expect(feedbackCommand(['withdraw', '8:0', dir, ...relayFlags(wordsFile)], NOW).exit).toBe(0);
    await withPublishedCurrentDirection(dir, NOW + 1_000, () => {
      expect(advanceCommand(['accepted', dir], NOW + 1_000).exit).toBe(0);
    });
    expect(checkProject(dir, undefined, { now: NOW + 1_000 }).refusals).toEqual([]);
  }, 70_000);

});
