import { describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLLECTION_STAGES, COLLECTION_STAGE_VALUES, LEGACY_COLLECTION_STAGE_VALUES } from '../src/collection.ts';
import { outputSetHash } from '../src/current.ts';
import { checkCollection } from '../src/pins-check.ts';
import { CURRENT_PAUSE_SINCE } from '../src/stage-progress.ts';
import { type JsonObject } from '../src/templates.ts';
import { cli, run } from './helpers.ts';
import { readJson, writeJson, obj, arr, sha, ANSWER, answerAll, build, collectionOutput, collectionFixture } from './collections-fixture.ts';

const { ENV, fixtureCli, initCollection, editCollection } = collectionFixture();

describe('collection pause checks (#1202)', () => {
  const AFTER_SINCE = '2026-11-29T00:00:00Z';
  const BEFORE_SINCE = new Date(Date.parse(CURRENT_PAUSE_SINCE) - 1).toISOString();

  function currentRigNode(label: string): JsonObject {
    const run = { path: 'outputs/rig/build-run.json', sha256: sha(`run ${label}`), bytes: 8 };
    const report = { path: 'outputs/rig/report.json', sha256: sha(`report ${label}`), bytes: 8 };
    const model = { path: 'outputs/rig/skeleton.json', sha256: sha(`model ${label}`), bytes: 8 };
    const files = [run, report, model];
    return {
      at: '2026-11-28T01:00:00.000Z',
      built_by: 'agent',
      built_with: { '@rig-c/parts': '2.69.0' },
      files,
      files_sha256: outputSetHash(files),
      built_from: [],
      run: { path: run.path, sha256: run.sha256 },
      report: { path: report.path, sha256: report.sha256 },
      rebuild: { recorded: false, note: 'Synthetic fixture has no replay.' },
    };
  }

  function currentCollection(pinned = false): string {
    const dir = initCollection();
    editCollection(dir, answerAll);
    expect(fixtureCli(['init', '--member', dir, 'keeper'], dir).code).toBe(0);
    if (pinned) {
      const memberFile = join(dir, 'members', 'keeper', 'project.json');
      const member = readJson(memberFile);
      member.current = { rig: currentRigNode('keeper') };
      writeJson(memberFile, member);
      expect(run(['git', 'commit', '-q', '-m', 'member current rig', '--', 'members/keeper/project.json'], dir, ENV).code).toBe(0);
      collectionOutput(dir, 1);
      expect(cli(['collection', 'pin', dir, '--changed', 'current lineup'], dir, ENV).code).toBe(0);
    }
    return dir;
  }

  test.each([false, true])('admits an unsigned current-path collection pause from CURRENT_PAUSE_SINCE (pinned=%s)', (pinned) => {
    const dir = currentCollection(pinned);
    const file = join(dir, 'collection.json');
    const c = readJson(file);
    c.stage = 'paused';
    c.signoffs = [];
    c.pauses = [{
      from_stage: 'members',
      stage: 'paused',
      by: 'owner',
      at: CURRENT_PAUSE_SINCE,
      verbatim: 'Hold the synthetic collection.\n',
      signoff: null,
    }];
    writeJson(file, c);

    const report = checkCollection(dir);
    expect(report.refusals.map(f => f.code)).toEqual([]);
    expect(report.warnings.map(f => f.code)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.stage).toBe('paused');
    expect(report.effective_stage).toBe('members');
    expect(cli(['collection', '--check', dir], dir, ENV).code).toBe(0);
    expect(cli(['interview', '--check', dir], dir, ENV).code).toBe(0);
    const nextRes = cli(['next', dir, '--json'], dir, ENV);
    expect(nextRes.code).toBe(0);
    expect(JSON.parse(nextRes.stdout).refusals).toEqual([]);

    // collection answer also validates cleanly while the current-path collection is paused unsigned.
    writeFileSync(join(dir, 'answer.json'), JSON.stringify(ANSWER('Updated lineup while paused.')));
    const answered = cli(['collection', 'answer', 'composition', dir, '--by', 'owner', '--value-file', 'answer.json'], dir, ENV);
    expect(answered.stderr).toBe('');
    expect(answered.code).toBe(0);
    expect(checkCollection(dir).refusals).toEqual([]);
  });

  test('refuses unsigned collection pauses before CURRENT_PAUSE_SINCE, without pause history, on numbered collections, or with malformed entries', () => {
    const dir = currentCollection(true);
    const file = join(dir, 'collection.json');
    const base = (): JsonObject => {
      const c = readJson(file);
      c.stage = 'paused';
      c.signoffs = [];
      c.pauses = [{
        from_stage: 'members',
        stage: 'paused',
        by: 'owner',
        at: AFTER_SINCE,
        verbatim: 'Hold the synthetic collection.\n',
        signoff: null,
      }];
      return c;
    };

    const preCutoff = base();
    obj(arr(preCutoff.pauses)[0]).at = BEFORE_SINCE;
    writeJson(file, preCutoff);
    expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['PAUSED_UNSIGNED', 'PAUSE_MALFORMED']);

    const noHistory = base();
    delete noHistory.pauses;
    writeJson(file, noHistory);
    expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['PAUSED_UNSIGNED']);

    for (const mutate of [
      (entry: JsonObject) => { entry.by = 'agent'; },
      (entry: JsonObject) => { entry.from_stage = 'accepted'; },
      (entry: JsonObject) => { entry.from_stage = 'rigging'; },
      (entry: JsonObject) => { delete entry.verbatim; },
      (entry: JsonObject) => { delete entry.signoff; },
    ]) {
      const candidate = base();
      mutate(obj(arr(candidate.pauses)[0]));
      writeJson(file, candidate);
      expect(checkCollection(dir).refusals.map(f => f.code)).toContain('PAUSE_MALFORMED');
    }

    // A numbered collection still requires a human paused sign-off even after CURRENT_PAUSE_SINCE.
    const numbered = initCollection();
    editCollection(numbered, answerAll);
    expect(fixtureCli(['init', '--member', numbered, 'keeper'], numbered).code).toBe(0);
    build(numbered, 'keeper', 1, 'first');
    const unpinnedNumbered = readJson(join(numbered, 'collection.json'));
    unpinnedNumbered.stage = 'paused';
    unpinnedNumbered.pauses = [{
      from_stage: 'members',
      stage: 'paused',
      by: 'owner',
      at: AFTER_SINCE,
      verbatim: 'Hold the numbered collection.\n',
      signoff: null,
    }];
    writeJson(join(numbered, 'collection.json'), unpinnedNumbered);
    expect(checkCollection(numbered).refusals.map(f => f.code)).toEqual(['PAUSED_UNSIGNED', 'PAUSE_MALFORMED']);

    unpinnedNumbered.stage = 'post';
    delete unpinnedNumbered.pauses;
    for (const item of arr(obj(obj(unpinnedNumbered.interview).post).items)) obj(item).guide = ANSWER('post direction');
    writeJson(join(numbered, 'collection.json'), unpinnedNumbered);
    collectionOutput(numbered, 1);
    expect(cli(['collection', 'pin', numbered, '--changed', 'numbered v1'], numbered, ENV).code).toBe(0);
    const pinnedNumbered = readJson(join(numbered, 'collection.json'));
    pinnedNumbered.stage = 'paused';
    pinnedNumbered.pauses = [{
      from_stage: 'post',
      stage: 'paused',
      by: 'owner',
      at: AFTER_SINCE,
      verbatim: 'Hold the pinned numbered collection.\n',
      signoff: null,
    }];
    writeJson(join(numbered, 'collection.json'), pinnedNumbered);
    expect(checkCollection(numbered).refusals.map(f => f.code)).toEqual(['PAUSED_UNSIGNED', 'PAUSE_MALFORMED']);
  });

  test('validates stored signed collection pauses and refuses tampering', () => {
    const dir = currentCollection(true);
    const file = join(dir, 'collection.json');
    const signedAt = '2026-11-29T01:00:00.000Z';
    const validSigned = (): JsonObject => {
      const c = readJson(file);
      c.stage = 'paused';
      c.signoffs = [{
        stage: 'paused',
        checkpoint: null,
        by: 'owner',
        at: signedAt,
        verbatim: 'Park the collection here.\n',
        source: 'owner chat, relayed',
        said_at: '2026-11-29T00:59:00.000Z',
        relayed_by: 'synthetic-operator',
      }];
      c.pauses = [{
        from_stage: 'members',
        stage: 'paused',
        by: 'owner',
        at: '2026-11-29T01:01:00.000Z',
        verbatim: 'Park the collection here.\n',
        signoff: { stage: 'paused', checkpoint: null, at: signedAt },
      }];
      return c;
    };

    writeJson(file, validSigned());
    expect(checkCollection(dir)).toMatchObject({ ok: true, refusals: [], warnings: [] });

    for (const [label, tamper, expectedCode] of [
      ['mismatched pause signoff identity timestamp', (c: JsonObject) => {
        obj(obj(arr(c.pauses)[0]).signoff).at = '2026-11-29T00:00:00.000Z';
      }, 'PAUSE_MALFORMED'],
      ['removed paused signoff behind a signed pause entry', (c: JsonObject) => {
        c.signoffs = [];
      }, 'PAUSED_UNSIGNED'],
      ['agent signer on the paused signoff', (c: JsonObject) => {
        obj(arr(c.signoffs)[0]).by = 'agent';
      }, 'SIGNOFF_NOT_HUMAN'],
      ['non-null checkpoint on a paused signoff', (c: JsonObject) => {
        delete c.pauses;
        obj(arr(c.signoffs)[0]).checkpoint = 'lineup';
      }, 'SIGNOFF_UNKNOWN_CHECKPOINT'],
      ['unreadable timestamp on a signoff-only pause', (c: JsonObject) => {
        delete c.pauses;
        delete obj(arr(c.signoffs)[0]).source;
        delete obj(arr(c.signoffs)[0]).said_at;
        delete obj(arr(c.signoffs)[0]).relayed_by;
        obj(arr(c.signoffs)[0]).at = 'not-a-date';
      }, 'PAUSED_UNSIGNED'],
      ['tampered relayed owner chat on a paused signoff', (c: JsonObject) => {
        delete c.pauses;
        obj(arr(c.signoffs)[0]).said_at = '2026-11-29T02:00:00.000Z';
      }, 'OWNER_CHAT_INVALID'],
    ] as const) {
      const candidate = validSigned();
      tamper(candidate);
      writeJson(file, candidate);
      const report = checkCollection(dir);
      expect(report.ok, label).toBe(false);
      expect(report.refusals.map(f => f.code), label).toContain(expectedCode);
    }
  });

  test('COLLECTION_STAGES carries stage ids only and paused effective_stage matches every historical signoff prefix', () => {
    expect(COLLECTION_STAGES).toEqual(['parts', 'reference', 'members', 'motion', 'direction', 'accepted']);
    expect(COLLECTION_STAGE_VALUES).toEqual([...COLLECTION_STAGES, 'paused']);

    const dir = currentCollection(true);
    const file = join(dir, 'collection.json');
    const c = readJson(file);
    for (const item of arr(obj(obj(c.interview).post).items)) obj(item).guide = ANSWER('post direction');
    c.stage = 'paused';
    c.pauses = [{
      from_stage: 'direction',
      stage: 'paused',
      by: 'owner',
      at: CURRENT_PAUSE_SINCE,
      verbatim: 'Hold the synthetic collection.\n',
      signoff: null,
    }];

    const mkSignoff = (stage: string, checkpoint: string | null = null): JsonObject => ({
      stage,
      checkpoint,
      by: 'owner',
      at: '2026-11-11T00:00:00Z',
      verbatim: 'approved',
    });

    const cases: readonly [readonly JsonObject[], string][] = [
      [[], 'interview'],
      [[mkSignoff('interview', 'step-1'), mkSignoff('members'), mkSignoff('post')], 'interview'],
      [[mkSignoff('interview')], 'plan-approved'],
      [[mkSignoff('interview'), mkSignoff('plan-approved')], 'reference'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference')], 'post-interview'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference'), mkSignoff('members')], 'post-interview'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference'), mkSignoff('post-interview')], 'direction-review'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference'), mkSignoff('post-interview'), mkSignoff('post')], 'direction-review'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference'), mkSignoff('post-interview'), mkSignoff('direction-review')], 'accepted'],
    ];

    for (const [signoffs, expected] of cases) {
      c.signoffs = [...signoffs];
      writeJson(file, c);
      const report = checkCollection(dir);
      expect(report.ok, expected).toBe(true);
      expect(report.refusals, expected).toEqual([]);
      expect(report.effective_stage, expected).toBe('direction');
    }

    // A signed pause with the historical order follows the retained signoff progression.
    const numbered = initCollection();
    editCollection(numbered, answerAll);
    expect(fixtureCli(['init', '--member', numbered, 'keeper'], numbered).code).toBe(0);
    build(numbered, 'keeper', 1, 'first');
    const nc = readJson(join(numbered, 'collection.json'));
    for (const item of arr(obj(obj(nc.interview).post).items)) obj(item).guide = ANSWER('post direction');
    nc.stage = 'paused';
    nc.stage_values = [...LEGACY_COLLECTION_STAGE_VALUES];
    const publicStage: Record<string, string> = {
      interview: 'parts',
      'plan-approved': 'parts',
      reference: 'reference',
      'post-interview': 'motion',
      'direction-review': 'direction',
      accepted: 'accepted',
    };
    const firstQuestion = obj(arr(obj(nc.interview).questions)[0]);
    const answer = firstQuestion.answer!;
    for (const [signoffs, expected] of cases) {
      nc.signoffs = [...signoffs, mkSignoff('paused')];
      writeJson(join(numbered, 'collection.json'), nc);
      const report = checkCollection(numbered);
      expect(report.ok, `numbered ${expected}`).toBe(true);
      expect(report.effective_stage, `numbered ${expected}`).toBe(publicStage[expected]);
      // The read reports a canonical stage while the historical prefix still controls its gate.
      firstQuestion.answer = null;
      writeJson(join(numbered, 'collection.json'), nc);
      expect(checkCollection(numbered).refusals.map(f => f.code)).toContain(
        expected === 'interview' ? 'INTERVIEW_INCOMPLETE' : 'COLLECTION_ITEM_SILENT',
      );
      firstQuestion.answer = answer;
    }
  });
});
