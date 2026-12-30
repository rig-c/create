import { beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { historyCommand } from '../src/history.ts';
import { commitToolWrite } from '../src/project-step-commit.ts';
import type { JsonObject } from '../src/templates.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import {
  type HistoryRow, PROJECT, success, nextTick, resetClock, cli, bytes, put, putJson, makeRepo, head,
  committedPaths, plantUnrelated, fullState, assertCommittedStep, assertRefusedUnchanged,
  assertClonedOwnerChat,
} from './converted-writers-history-fixture.ts';

beforeEach(resetClock);

test('#1357 history admits the structure-snapshot output scope and excludes project changes', () => {
  const repo = makeRepo();
  const output = 'evidence/structure-snapshot.json';
  const subject = `structure-snapshot: write ${output}`;
  putJson(repo, output, { entries: [] });
  commitToolWrite(repo.dir, 'structure-snapshot', [output], new Map([[output, null]]), subject);
  const outputCommit = head(repo);
  expect(committedPaths(repo)).toEqual([output]);

  const original = bytes(repo, PROJECT);
  put(repo, PROJECT, `${original.toString()}\n`);
  commitToolWrite(repo.dir, 'structure-snapshot', [PROJECT], original, 'structure-snapshot: write project.json');
  expect(committedPaths(repo)).toEqual([PROJECT]);

  const history = historyCommand([repo.dir, '--json']);
  expect(history.exit).toBe(0);
  expect(JSON.parse(history.stdout)).toMatchObject([{ sha: outputCommit, command: 'structure-snapshot', subject }]);
}, testTimeoutWithChild(30_000));

test('#1168 group 1: input add, input painting, and owner-language set commit exact paths and preserve refused/no-op invariants', () => {
  const repo = makeRepo();
  const unrelated = plantUnrelated(repo);
  let parent = head(repo);

  // Refused input add leaves HEAD, index and tree unchanged.
  assertRefusedUnchanged(repo, ['input', 'add', 'inputs/missing.png', repo.dir, '--origin', 'missing'], 'INPUT_FILE_UNREADABLE');

  const source = 'inputs/painting.png';
  const paintingBytes = readFileSync(join(import.meta.dir, '..', 'templates', 'example-current', source));
  put(repo, source, paintingBytes);
  success(cli(repo, 'input', 'add', source, repo.dir, '--origin', 'synthetic source'));
  parent = assertCommittedStep(repo, parent, 'input add', [PROJECT, source], unrelated);

  // Refused input painting leaves HEAD, index and tree unchanged.
  assertRefusedUnchanged(repo, ['input', 'painting', 'inputs/unknown.png', repo.dir], 'INPUT_PAINTING_UNREGISTERED');

  success(cli(repo, 'input', 'painting', source, repo.dir));
  parent = assertCommittedStep(repo, parent, 'input painting', [PROJECT], unrelated);

  // Dirty project.json refuses before writing on input painting / owner-language set.
  const cleanProject = bytes(repo, PROJECT);
  put(repo, PROJECT, `${cleanProject.toString().trimEnd()}\n\n`);
  assertRefusedUnchanged(repo, ['owner-language', 'set', 'ko', repo.dir], 'PROJECT_COMMIT_DIRTY');
  put(repo, PROJECT, cleanProject);

  // Invalid language refuses without touching HEAD, index or tree.
  assertRefusedUnchanged(repo, ['owner-language', 'set', 'ko_KR', repo.dir], 'OWNER_LANGUAGE_INVALID');

  success(cli(repo, 'owner-language', 'set', 'ko', repo.dir));
  assertCommittedStep(repo, parent, 'owner-language set', [PROJECT], unrelated);

  // Unchanged retry makes no commit.
  const beforeRetry = fullState(repo);
  success(cli(repo, 'owner-language', 'set', 'ko', repo.dir));
  expect(fullState(repo)).toEqual(beforeRetry);
}, testTimeoutWithChild(30_000));

test('#1168 group 2: interview-answer and interview-decision commit exact paths and leave unrelated/refused states untouched', () => {
  const repo = makeRepo();
  const unrelated = plantUnrelated(repo);
  let parent = head(repo);

  const source = 'inputs/painting.png';
  put(repo, source, readFileSync(join(import.meta.dir, '..', 'templates', 'example-current', source)));
  success(cli(repo, 'input', 'add', source, repo.dir, '--origin', 'synthetic source', '--painting'));
  parent = assertCommittedStep(repo, parent, 'input add', [PROJECT, source], unrelated);

  // Register an option set for rig_type with value + auto options, then answer with auto and record a fragment decision.
  const project = JSON.parse(bytes(repo, PROJECT).toString('utf8')) as JsonObject;
  const setPath = 'evidence/interview/rig-type.json';
  const draftedAt = new Date(nextTick).toISOString();
  const setDoc: JsonObject = {
    schema: OPTIONS_SPEC,
    id: 'set-rig-type',
    question: 'rig_type',
    stage: 'interview',
    drafted_by: 'agent',
    drafted_at: draftedAt,
    context: optionContext(project, 'interview', nextTick, repo.dir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'rig_type',
      prompt: 'Choose the synthetic rig type.',
      options: [
        { id: 'idle', kind: 'value', label: 'Standing idle', effect: 'Use character.idle.', fragment: 'character.idle', recommended: true, reason: 'Synthetic.' },
        { id: 'game', kind: 'value', label: 'Game logic', effect: 'Use fullscreen.game_logic.', fragment: 'fullscreen.game_logic', recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Supply other words.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Let the agent choose.', recommended: false },
      ],
    }],
  };
  putJson(repo, setPath, setDoc);
  const setSha = sha256(bytes(repo, setPath));
  success(cli(repo, 'interview-options', 'rig_type', repo.dir, '--file', setPath));
  parent = assertCommittedStep(repo, parent, 'interview-options', [PROJECT, setPath], unrelated);

  // Refused interview-answer (wrong sha256) leaves HEAD, index and tree unchanged.
  put(repo, 'scratch/words.txt', 'Delegate rig_type to the agent.\n');
  assertRefusedUnchanged(repo, [
    'interview-answer', 'rig_type', repo.dir, '--set', setPath, '--sha256', '0'.repeat(64),
    '--pick', 'rig_type=auto', '--by', 'synthetic-owner', '--owner-chat', 'scratch/words.txt',
    '--said-at', draftedAt, '--relayed-by', 'agent',
  ], 'INTERVIEW_OPTIONS_STALE');

  // Dirty project.json refuses before writing.
  const cleanProject = bytes(repo, PROJECT);
  put(repo, PROJECT, `${cleanProject.toString().trimEnd()}\n\n`);
  assertRefusedUnchanged(repo, [
    'interview-answer', 'rig_type', repo.dir, '--set', setPath, '--sha256', setSha,
    '--pick', 'rig_type=auto', '--by', 'synthetic-owner', '--owner-chat', 'scratch/words.txt',
    '--said-at', draftedAt, '--relayed-by', 'agent',
  ], 'PROJECT_COMMIT_DIRTY');
  put(repo, PROJECT, cleanProject);

  const answerChat = 'evidence/interview/owner words.txt';
  const answerWords = '\uFEFFDelegate rig_type to the agent. \r\n';
  put(repo, answerChat, answerWords);
  const answer = JSON.parse(success(cli(repo,
    'interview-answer', 'rig_type', repo.dir, '--set', setPath, '--sha256', setSha,
    '--pick', 'rig_type=auto', '--by', 'synthetic-owner', '--owner-chat', answerChat,
    '--said-at', draftedAt, '--relayed-by', 'agent',
  )));
  expect(answer.owner_words).toBe(answerWords);
  parent = assertCommittedStep(repo, parent, 'interview-answer', [PROJECT, answerChat], unrelated);
  assertClonedOwnerChat(repo, answerChat);

  // Refused interview-decision (missing step plan for --value-file) leaves HEAD, index and tree unchanged.
  put(repo, 'scratch/reason.txt', 'Synthetic decision.\n');
  put(repo, 'scratch/value.json', '"character.idle"\n');
  put(repo, 'scratch/quote.txt', 'Build a standing idle character.\n');
  assertRefusedUnchanged(repo, [
    'interview-decision', 'assemble', repo.dir, '--by', 'agent', '--reasoning-file', 'scratch/reason.txt',
    '--value-file', 'scratch/value.json', '--plan-quote-file', 'scratch/quote.txt',
  ], 'STEP_PLAN_MISSING');

  // Valid fragment interview-decision commits only project.json.
  success(cli(repo,
    'interview-decision', 'rig_type', repo.dir, '--by', 'agent', '--reasoning-file', 'scratch/reason.txt',
    '--fragment', 'rig_type=scratch/value.json',
  ));
  parent = assertCommittedStep(repo, parent, 'interview-decision', [PROJECT], unrelated);

  // Also verify step-plan interview-decision commits only project.json.
  const planPath = 'plans/parts.md';
  put(repo, planPath, 'Use core projection on a plain ground.\n');
  success(cli(repo, 'plan', 'propose', 'parts', repo.dir, '--file', planPath, '--by', 'agent'));
  parent = assertCommittedStep(repo, parent, 'plan propose', [PROJECT, planPath], unrelated);

  put(repo, 'scratch/assemble-val.json', '{"project":"core"}\n');
  put(repo, 'scratch/assemble-quote.txt', 'Use core projection on a plain ground.\n');
  success(cli(repo,
    'interview-decision', 'assemble', repo.dir, '--by', 'agent', '--reasoning-file', 'scratch/reason.txt',
    '--value-file', 'scratch/assemble-val.json', '--plan-quote-file', 'scratch/assemble-quote.txt',
  ));
  assertCommittedStep(repo, parent, 'interview-decision', [PROJECT], unrelated);
}, testTimeoutWithChild(30_000));

test('#1679 history keeps both equal-time writes and orders a clock rollback by commit time', () => {
  const repo = makeRepo();
  repo.env.GIT_COMMITTER_DATE = '2024-01-02T00:00:00Z';
  success(cli(repo, 'owner-language', 'set', 'ko', repo.dir));
  const first = head(repo);
  success(cli(repo, 'owner-language', 'set', 'en', repo.dir));
  const second = head(repo);
  repo.env.GIT_COMMITTER_DATE = '2024-01-01T00:00:00Z';
  success(cli(repo, 'owner-language', 'set', 'ko', repo.dir));
  const third = head(repo);
  const before = fullState(repo);
  const rows = JSON.parse(success(cli(repo, 'history', repo.dir, '--json'))) as HistoryRow[];
  expect(rows.map(row => row.sha)).toEqual([second, first, third]);
  expect(fullState(repo)).toEqual(before);
});
