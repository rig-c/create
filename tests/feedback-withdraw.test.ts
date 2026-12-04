import { describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { renderAgentGuide } from '../src/agent-guide.ts';
import { checkProject, formatReport } from '../src/check.ts';
import { treeFiles } from '../src/current.ts';
import { feedbackCommand } from '../src/feedback-writers.ts';
import { historyCommand } from '../src/history.ts';
import { optionPublicationStage } from '../src/job-publication.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { resolveAdoptSource } from '../src/record-adopt.ts';
import { writeRecord } from '../src/record-input.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import type { JsonObject } from '../src/templates.ts';
import { directionPublicationMove, withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { amendCommand, correctionCommand, directionCommand, TEST_NOW, testClock } from './clock.ts';
import { copyWithRunningCreatePin } from './copied-create-pin.ts';
import { arr, obj } from './fixtures.ts';
import { cli, gitEnv, ownerChatArgs, run, tempDir, treeDigest } from './helpers.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';

const IMPORTED_AT = '2026-11-01T00:00:00.000Z';
const BOUNCE_AT = '2026-11-01T00:05:00.000Z';
const SAID_AT = new Date(EXAMPLE_ANCHOR + 110_000).toISOString();
const NOW = EXAMPLE_ANCHOR + 120_000;

function relayFlags(wordsFile: string, by = 'owner'): string[] {
  return ['--by', by, '--owner-chat', wordsFile, '--said-at', SAID_AT, '--relayed-by', 'synthetic-operator'];
}

/**
 * Build a clean 0-refusal current-path project at `direction-review` with retained numbered
 * verdicts on v7 (rig) and v8 (post) so every open / answered / non-open case is tested cleanly.
 */
function seedCurrentDirectionProject(
  mutate?: (project: JsonObject, dir: string) => void,
  withGit = true,
): { dir: string; env: Record<string, string>; wordsFile: string } {
  const dir = join(tempDir('feedback-withdraw-'), 'project');
  copyWithRunningCreatePin(join(import.meta.dir, '../templates/example-current'), dir);
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });
  const recordFile = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(recordFile, 'utf8')) as JsonObject;
  project.stage = 'direction-review';
  project.signoffs = arr(project.signoffs).filter(s => String(obj(s).stage) !== 'direction-review');
  project.advances = arr(project.advances).filter(a => String(obj(a).stage) !== 'accepted');
  delete project.corrections_contract;

  const postOut = 'outputs/v8/compose';
  mkdirSync(join(dir, 'outputs/v8'), { recursive: true });
  cpSync(join(dir, 'outputs/direction'), join(dir, postOut), { recursive: true });
  const postFiles = treeFiles(dir, postOut);
  const preVerdict = (verdict: 'accepted' | 'bounced', by = 'owner', text = 'Note.') => ({
    verdict,
    by,
    at: BOUNCE_AT,
    verbatim: text,
    source: 'synthetic import',
  });
  project.versions = [
    {
      n: 7,
      kind: 'rig',
      pre_interview: true,
      original_n: 7,
      rig_version: null,
      at: IMPORTED_AT,
      built_by: 'agent',
      built_with: { ...PINNED_PACKAGES },
      review_origin: null,
      answers_feedback: [],
      changed: 'Initial imported rig.',
      outputs: [],
      outputs_lost: { note: 'Synthetic imported rig without surviving outputs.', source: 'synthetic import' },
      config_lost: { note: 'Synthetic imported rig without surviving config.', source: 'synthetic import' },
      evidence: [],
      provenance: { config: null, sections: {} },
      original_verdicts: [preVerdict('accepted', 'owner', 'Rig approved.'), preVerdict('bounced', 'owner', 'Adjust shoulder pivot.')],
      verdicts: [
        {
          by: 'owner',
          at: BOUNCE_AT,
          review: 'rig-review',
          verdict: 'accepted',
          verbatim: 'Rig approved.',
          source: 'synthetic import',
          on_items: [],
          as_recorded: preVerdict('accepted', 'owner', 'Rig approved.'),
        },
        {
          by: 'owner',
          at: BOUNCE_AT,
          review: 'rig-review',
          verdict: 'bounced',
          verbatim: 'Adjust shoulder pivot.',
          source: 'synthetic import',
          on_items: [],
          as_recorded: preVerdict('bounced', 'owner', 'Adjust shoulder pivot.'),
        },
      ],
    },
    {
      n: 8,
      kind: 'post',
      pre_interview: true,
      original_n: 8,
      rig_version: 7,
      at: '2026-11-01T00:02:00.000Z',
      built_by: 'agent',
      built_with: { ...PINNED_PACKAGES },
      review_origin: null,
      answers_feedback: [{ version: 7, verdict: 1 }],
      changed: 'Imported post take.',
      outputs: postFiles,
      config_lost: { note: 'Synthetic imported post without surviving config.', source: 'synthetic import' },
      evidence: [],
      provenance: { config: null, sections: {} },
      original_verdicts: [
        preVerdict('bounced', 'owner', 'Hold the camera frame longer before settling.\n'),
        preVerdict('bounced', 'agent', 'Agent note.'),
      ],
      verdicts: [
        {
          by: 'owner',
          at: BOUNCE_AT,
          review: 'direction-review',
          verdict: 'bounced',
          verbatim: 'Hold the camera frame longer before settling.\n',
          source: 'synthetic import',
          on_items: [],
          as_recorded: preVerdict('bounced', 'owner', 'Hold the camera frame longer before settling.\n'),
        },
        {
          by: 'agent',
          at: BOUNCE_AT,
          review: 'direction-review',
          verdict: 'bounced',
          verbatim: 'Agent note.',
          source: 'synthetic import',
          on_items: [],
          as_recorded: preVerdict('bounced', 'agent', 'Agent note.'),
        },
        {
          by: 'owner',
          at: BOUNCE_AT,
          review: 'direction-review',
          verdict: 'provisional',
          verbatim: 'Checking loop.',
          source: 'synthetic review',
          on_items: [],
        },
      ],
    },
  ];
  mutate?.(project, dir);
  writeFileSync(recordFile, `${JSON.stringify(project, null, 2)}\n`);
  mkdirSync(join(dir, 'scratch'), { recursive: true });
  const wordsFile = join(dir, 'scratch/owner-withdraw.txt');
  writeFileSync(wordsFile, 'Ignore the earlier hold request; keep the current direction take as is.\n');
  if (withGit) {
    expect(run(['git', 'init', '-q'], dir, env).code).toBe(0);
    expect(run(['git', 'config', '--local', 'user.name', 'Synthetic Operator'], dir, env).code).toBe(0);
    expect(run(['git', 'config', '--local', 'user.email', 'operator@example.test'], dir, env).code).toBe(0);
    expect(run(['git', 'add', '--', '.'], dir, env).code).toBe(0);
    expect(run(['git', 'commit', '-qm', 'Seed synthetic direction project'], dir, env).code).toBe(0);
  }
  return { dir, env, wordsFile };
}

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

  test('shipped agent guide names feedback withdraw and stays under 10,000 bytes', () => {
    const guide = renderAgentGuide();
    expect(guide).toContain(
      '`rig-create feedback withdraw <N>:<K> --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>`',
    );
    expect(Buffer.byteLength(guide)).toBeLessThan(10_000);
  });
});
