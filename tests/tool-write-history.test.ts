import { expect, test } from 'bun:test';
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/current.ts';
import { readWriterBinding } from '../src/job-outbox.ts';
import { jobRuntimeCommand } from '../src/job-writer.ts';
import { runningCreateVersion } from '../src/pins.ts';
import { TEST_NOW } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { run, stagedCreateRegistry, treeDigest } from './helpers.ts';
import {
  PROJECT, OPTION, QUESTION, UNRELATED, PLAN, OWNER, OPERATOR, success, git, cli, cliArgv,
  commitFault, interruptedCommit, bytes, json, put, putJson, currentFixture, planFixture, seed, clone,
  head, unrelatedSnapshot, plantUnrelatedChanges, step, postInterview, draftOptions, composition,
  baselineMove, historyEntries, withPublication,
} from './tool-write-history-fixture.ts';

test('#1165 a clean consumer clone records an upgrade, option set and question job as three exact steps', async () => {
  const source = postInterview();
  const legacyCreate = '2.0.0';
  const manifest = json(source, 'package.json');
  obj(manifest.dependencies)['@rig-c/create'] = legacyCreate;
  delete obj(manifest.dependencies)['@rig-c/review'];
  putJson(source, 'package.json', manifest);
  const registry = stagedCreateRegistry();
  const installEnv = runningCreateVersion() === legacyCreate ? { ...source.env, ...registry } : source.env;
  success(run([process.execPath, 'install', '--ignore-scripts'], source.dir, installEnv));
  seed(source);

  const repo = clone(source);
  repo.env = { ...repo.env, ...registry };
  expect(git(repo, 'status', '--porcelain')).toBe('');
  const start = head(repo);
  const unrelated = plantUnrelatedChanges(repo);
  success(cli(repo, 'packages', 'upgrade', repo.dir, '--by', OPERATOR));
  const upgrade = step(repo, start, /^packages upgrade:/, ['bun.lock', 'package.json', PROJECT], unrelated);
  const upgraded = json(repo, PROJECT);
  expect(arr(upgraded.package_upgrades).at(-1)).toMatchObject({ by: OPERATOR, lock_sha256: sha256(bytes(repo, 'bun.lock')) });
  expect(composition(repo, upgraded).pending_options).toBeUndefined();
  expect(upgraded.review_job).toBeUndefined();

  draftOptions(repo);
  success(cli(repo, 'interview-options', QUESTION, repo.dir, '--file', OPTION));
  const options = step(repo, upgrade, /^interview-options:/, [OPTION, PROJECT], unrelated);
  const pending = { path: OPTION, sha256: sha256(bytes(repo, OPTION)) };
  expect(composition(repo).pending_options).toEqual(pending);
  expect(json(repo, PROJECT).review_job).toBeUndefined();

  await withPublication(repo, ['--question', QUESTION], /\njob: option-set post_composition\/history-composition published \(publication [^)]+\)\n/, () => {
    const binding = step(repo, options, /^job open:/, [PROJECT], unrelated);
    expect(json(repo, PROJECT).review_job).toMatchObject({ jobId: readWriterBinding(repo.dir)?.jobId });
    expect(composition(repo).pending_options).toEqual(pending);
    const history = historyEntries(repo);
    expect(history).toHaveLength(3);
    for (const [sha, command] of [[upgrade, 'packages upgrade'], [options, 'interview-options'], [binding, 'job open']]) {
      expect(history.find(entry => entry.sha === sha)).toMatchObject({ command });
      expect(history.find(entry => entry.sha === sha)?.attribution).toBeUndefined();
    }
    expect(git(repo, 'status', '--porcelain')).toBe(`MM ${UNRELATED}\n`);
    git(repo, 'restore', '--staged', '--worktree', '--', UNRELATED);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
}, 45_000);

test('#1165 plan proposal records its literal retained file and leaves unrelated changes and a no-op retry alone', () => {
  const repo = planFixture();
  seed(repo);
  const initial = head(repo);
  const unrelated = plantUnrelatedChanges(repo);
  put(repo, PLAN, 'Cut along the painted outline so the joints stay readable.\n');
  const args = ['plan', 'propose', 'parts', repo.dir, '--file', PLAN, '--by', OPERATOR];
  success(cli(repo, ...args));
  const plan = step(repo, initial, /^plan propose:/, [PLAN, PROJECT], unrelated);
  expect(historyEntries(repo)).toEqual([expect.objectContaining({ sha: plan, command: 'plan propose' })]);
  expect(arr(obj(json(repo, PROJECT).interview).step_plans).at(-1)).toMatchObject({ path: PLAN, sha256: sha256(bytes(repo, PLAN)) });
  success(cli(repo, ...args));
  expect(head(repo)).toBe(plan);
  expect(unrelatedSnapshot(repo)).toEqual(unrelated);
});

test('#1165 P1-1 option commit failure rolls back project.json, keeps the option file untracked, and interrupted save recovers through baseline', () => {
  const repo = postInterview();
  seed(repo);
  const initial = head(repo);
  const unrelated = plantUnrelatedChanges(repo);
  const original = bytes(repo, PROJECT);
  const decoy = 'evidence/interview/history-composition-unused.json';
  draftOptions(repo);
  draftOptions(repo, decoy, 'history-composition-unused');
  const bound = { path: OPTION, sha256: sha256(bytes(repo, OPTION)) };
  const args = ['interview-options', QUESTION, repo.dir, '--file', OPTION];

  const failed = cli(commitFault(repo, 'interview-options'), ...args);
  expect(failed.code).toBe(1);
  expect(failed.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
  expect(failed.stderr).not.toMatch(/WARN PROJECT_COMMIT_FAILED:/);
  expect(bytes(repo, PROJECT)).toEqual(original);
  expect(git(repo, 'ls-files', '--stage', '--', OPTION)).toBe('');
  expect(git(repo, 'status', '--porcelain', '--', OPTION, decoy)).toBe(`?? ${decoy}\n?? ${OPTION}\n`);
  expect(head(repo)).toBe(initial);
  expect(baselineMove(repo)).toBeUndefined();

  interruptedCommit(repo, 'interview-options', cliArgv(args));
  const saved = bytes(repo, PROJECT);
  expect(saved).not.toEqual(original);
  expect(composition(repo).pending_options).toEqual(bound);
  expect(head(repo)).toBe(initial);
  expect(baselineMove(repo)).toBeDefined();

  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  const baseline = step(repo, initial, /baseline/i, [OPTION, PROJECT], unrelated);
  expect(historyEntries(repo)).toEqual([expect.objectContaining({ sha: baseline, command: 'history baseline',
    attribution: 'unverified', operator: OPERATOR, files: [OPTION, PROJECT] })]);
  expect(bytes(repo, PROJECT)).toEqual(saved);
  expect(git(repo, 'status', '--porcelain', '--', OPTION, decoy)).toBe(`?? ${decoy}\n`);
  expect(baselineMove(repo)).toBeUndefined();
});

test('#1165 P1-1 plan commit failure rolls back project.json, keeps the Markdown untracked, and interrupted save recovers through baseline', () => {
  const repo = planFixture();
  seed(repo);
  const initial = head(repo);
  const unrelated = plantUnrelatedChanges(repo);
  const original = bytes(repo, PROJECT);
  const decoy = 'plans/parts v.md';
  put(repo, PLAN, 'Cut along the painted outline so the joints stay readable.\n');
  put(repo, decoy, 'Unused proposal.\n');
  const bound = { path: PLAN, sha256: sha256(bytes(repo, PLAN)) };
  const args = ['plan', 'propose', 'parts', repo.dir, '--file', PLAN, '--by', OPERATOR, '--json'];

  const failed = cli(commitFault(repo, 'plan propose'), ...args);
  expect(failed.code).toBe(1);
  expect(failed.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
  expect(failed.stderr).not.toMatch(/WARN PROJECT_COMMIT_FAILED:/);
  expect(bytes(repo, PROJECT)).toEqual(original);
  expect(git(repo, 'ls-files', '--stage', '--', PLAN)).toBe('');
  expect(head(repo)).toBe(initial);
  expect(baselineMove(repo)).toBeUndefined();

  interruptedCommit(repo, 'plan propose', cliArgv(args));
  const saved = bytes(repo, PROJECT);
  expect(saved).not.toEqual(original);
  expect(arr(obj(json(repo, PROJECT).interview).step_plans)).toEqual([expect.objectContaining(bound)]);
  expect(head(repo)).toBe(initial);
  expect(baselineMove(repo)).toBeDefined();

  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  const baseline = step(repo, initial, /baseline/i, [PLAN, PROJECT], unrelated);
  expect(historyEntries(repo)).toEqual([expect.objectContaining({ sha: baseline, command: 'history baseline',
    attribution: 'unverified', operator: OPERATOR, files: [PLAN, PROJECT] })]);
  expect(bytes(repo, PROJECT)).toEqual(saved);
  expect(git(repo, 'status', '--porcelain', '-z', '--', PLAN, decoy)).toBe(`?? ${decoy}\0`);
  expect(baselineMove(repo)).toBeUndefined();
});

test('#1165 a cloned 2.0.0 record with registration and job edits needs a baseline before another writer', () => {
  const source = postInterview();
  const manifest = json(source, 'package.json');
  obj(manifest.dependencies)['@rig-c/create'] = '2.0.0';
  putJson(source, 'package.json', manifest);
  seed(source);
  const repo = clone(source);
  const initial = head(repo);
  const unrelated = plantUnrelatedChanges(repo);
  draftOptions(repo);
  const legacyOption = bytes(repo, OPTION);
  const changed = json(repo, PROJECT);
  const pending = { path: OPTION, sha256: sha256(bytes(repo, OPTION)) };
  composition(repo, changed).pending_options = pending;
  changed.review_job = { jobId: 'legacy-view', origin: 'http://127.0.0.1:43123' };
  putJson(repo, PROJECT, changed);
  const oldBytes = bytes(repo, PROJECT);
  const revised = 'evidence/interview/history-composition-revised.json';
  draftOptions(repo, revised, 'history-composition-revised');
  const args = ['interview-options', QUESTION, repo.dir, '--file', revised];
  const refused = cli(repo, ...args);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toMatch(/PROJECT_COMMIT_DIRTY:.*project\.json.*history baseline/s);
  expect(head(repo)).toBe(initial);
  expect(bytes(repo, PROJECT)).toEqual(oldBytes);
  expect(git(repo, 'ls-files', '--stage', '--', revised)).toBe('');
  expect(unrelatedSnapshot(repo)).toEqual(unrelated);

  expect(baselineMove(repo)).toMatchObject({ command: expect.stringContaining('rig-create history baseline '),
    act: expect.stringContaining(PROJECT) });
  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  const saved = step(repo, initial, /baseline/i, [OPTION, PROJECT], unrelated);
  expect(historyEntries(repo)).toEqual([expect.objectContaining({ sha: saved, command: 'history baseline',
    attribution: 'unverified', operator: OPERATOR, files: [OPTION, PROJECT] })]);
  expect(bytes(repo, PROJECT)).toEqual(oldBytes);
  expect(bytes(repo, OPTION)).toEqual(legacyOption);
  expect(git(repo, 'status', '--porcelain', '--', OPTION, revised)).toBe(`?? ${revised}\n`);
  expect(composition(repo).pending_options).toEqual(pending);
  expect(json(repo, PROJECT).review_job).toEqual(changed.review_job!);
  expect(baselineMove(repo)).toBeUndefined();

  success(cli(repo, ...args));
  const options = step(repo, saved, /^interview-options:/, [PROJECT, revised], unrelated);
  expect(composition(repo).pending_options).toEqual({ path: revised, sha256: sha256(bytes(repo, revised)) });
  expect(json(repo, PROJECT).review_job).toEqual(changed.review_job!);

  const directionPlan = 'plans/history-direction.md';
  put(repo, directionPlan, 'Keep the camera fixed and loop for four seconds.\n');
  success(cli(repo, 'plan', 'propose', 'direction', repo.dir, '--file', directionPlan, '--by', OPERATOR));
  const plan = step(repo, options, /^plan propose:/, [PROJECT, directionPlan], unrelated);
  expect(historyEntries(repo)).toContainEqual(expect.objectContaining({ sha: plan, command: 'plan propose' }));
  expect(baselineMove(repo)).toBeUndefined();
});

test('#1165 P2-5 plan proposal refuses an unstaged edit to a tracked explicit input', () => {
  const repo = planFixture();
  const input = 'inputs/plan-notes.txt';
  put(repo, input, 'Reviewed reference.\n');
  seed(repo);
  const initial = head(repo);
  const original = bytes(repo, PROJECT);
  put(repo, input, 'Uncommitted reference.\n');
  const edited = bytes(repo, input);
  put(repo, PLAN, 'Keep the joint line along the outline.\n');

  const refused = cli(repo, 'plan', 'propose', 'parts', repo.dir, '--file', PLAN, '--by', OPERATOR, '--input', input);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toMatch(/PROJECT_COMMIT_DIRTY:.*inputs\/plan-notes\.txt/);
  expect(bytes(repo, PROJECT)).toEqual(original);
  expect(bytes(repo, input)).toEqual(edited);
  expect(git(repo, 'status', '--porcelain', '--', input)).toBe(` M ${input}\n`);
  expect(git(repo, 'ls-files', '--stage', '--', PLAN)).toBe('');
  expect(head(repo)).toBe(initial);
});

test('#1165 index-only edits to the shared record refuse before a plan is saved', () => {
  const repo = planFixture();
  seed(repo);
  const initial = head(repo);
  const original = bytes(repo, PROJECT);
  put(repo, PROJECT, Buffer.concat([original, Buffer.from('\n')]));
  git(repo, 'add', '--', PROJECT);
  const staged = git(repo, 'ls-files', '--stage', '--', PROJECT);
  put(repo, PROJECT, original);
  put(repo, PLAN, 'Keep the line closely aligned with the original painting.\n');
  const refused = cli(repo, 'plan', 'propose', 'parts', repo.dir, '--file', PLAN, '--by', OPERATOR);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toMatch(/PROJECT_COMMIT_DIRTY:.*project\.json.*history baseline/s);
  expect(bytes(repo, PROJECT)).toEqual(original);
  expect(git(repo, 'ls-files', '--stage', '--', PROJECT)).toBe(staged);
  expect(git(repo, 'ls-files', '--stage', '--', PLAN)).toBe('');
  expect(head(repo)).toBe(initial);
});

test('#1165 baseline recovers an interrupted job binding and the same job open can publish again', async () => {
  const repo = currentFixture();
  seed(repo);
  const initial = head(repo);
  const original = bytes(repo, PROJECT);
  interruptedCommit(repo, 'job open', jobRuntimeCommand('open'),
    Buffer.from(JSON.stringify({ root: repo.dir, reviewer: OWNER[1], role: 'owner', current: 'rig', now: TEST_NOW })));
  expect(bytes(repo, PROJECT)).not.toEqual(original);
  expect(json(repo, PROJECT).review_job).toMatchObject({ jobId: expect.any(String), origin: expect.stringMatching(/^http:\/\//) });
  expect(head(repo)).toBe(initial);
  expect(baselineMove(repo)).toBeDefined();

  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  const saved = step(repo, initial, /baseline/i, [PROJECT]);
  expect(baselineMove(repo)).toBeUndefined();
  await withPublication(repo, ['--current', 'rig'], /\njob: current rig published \(publication [^)]+\)\n/, () => {
    expect(json(repo, PROJECT).review_job).toMatchObject({ jobId: readWriterBinding(repo.dir)?.jobId });
    expect(git(repo, 'merge-base', '--is-ancestor', saved, 'HEAD')).toBe('');
    expect(git(repo, 'status', '--porcelain', '--', PROJECT)).toBe('');
  });
}, 25_000);

test('#1165 record refuses a dirty shared record before moving producer outputs, then records after baseline', () => {
  const repo = currentFixture();
  seed(repo);
  const initial = head(repo);
  const unrelated = plantUnrelatedChanges(repo);
  const out = 'outputs/motion';
  const from = `${out}.next`;
  cpSync(join(repo.dir, out), join(repo.dir, from), { recursive: true });
  const changed = json(repo, PROJECT);
  changed.review_job = { jobId: 'legacy-view', origin: 'http://127.0.0.1:43123' };
  putJson(repo, PROJECT, changed);
  const before = [bytes(repo, PROJECT), treeDigest(join(repo.dir, from)), treeDigest(join(repo.dir, out))];
  const args = ['record', 'motion', repo.dir, '--from', from];
  const refused = cli(repo, ...args);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toMatch(/PROJECT_COMMIT_DIRTY:.*project\.json.*history baseline/s);
  expect([bytes(repo, PROJECT), treeDigest(join(repo.dir, from)), treeDigest(join(repo.dir, out))]).toEqual(before);
  expect(head(repo)).toBe(initial);
  expect(unrelatedSnapshot(repo)).toEqual(unrelated);

  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  const saved = step(repo, initial, /baseline/i, [PROJECT], unrelated);
  success(cli(repo, ...args));
  step(repo, saved, /^motion:/, [PROJECT], unrelated);
  expect(existsSync(join(repo.dir, from))).toBe(false);
});

test('#1165 P1-1 interrupted record commit leaves the moved producer output installed', () => {
  const repo = currentFixture();
  const out = 'outputs/motion';
  const from = `${out}.next`;
  const receipt = 'render-run.json';
  const trackedOutput = `${out}/${receipt}`;
  put(repo, '.gitignore', `${bytes(repo, '.gitignore').toString().trimEnd()}\n!/${out}/\n/${out}/*\n!/${trackedOutput}\n`);
  seed(repo);
  const initial = head(repo);
  const original = bytes(repo, PROJECT);
  const oldReceipt = bytes(repo, trackedOutput);
  expect(git(repo, 'show', `HEAD:${trackedOutput}`)).toBe(oldReceipt.toString());
  cpSync(join(repo.dir, out), join(repo.dir, from), { recursive: true });
  // A JSON whitespace change preserves the producer's declared file hashes.
  const movedReceipt = Buffer.concat([oldReceipt, Buffer.from('\n')]);
  put(repo, `${from}/${receipt}`, movedReceipt);
  const installed = treeDigest(join(repo.dir, from));
  expect(treeDigest(join(repo.dir, out))).not.toEqual(installed);

  interruptedCommit(repo, 'record motion', cliArgv(['record', 'motion', repo.dir, '--from', from, '--by', OPERATOR]));
  const saved = bytes(repo, PROJECT);
  expect(saved).not.toEqual(original);
  expect(obj(obj(json(repo, PROJECT).current).motion)).toMatchObject({ built_by: OPERATOR,
    files: expect.arrayContaining([{ path: trackedOutput, sha256: sha256(movedReceipt), bytes: movedReceipt.length }]) });
  expect(existsSync(join(repo.dir, from))).toBe(false);
  expect(treeDigest(join(repo.dir, out))).toEqual(installed);
  expect(head(repo)).toBe(initial);
  expect(git(repo, 'show', `HEAD:${trackedOutput}`)).toBe(oldReceipt.toString());
  expect(baselineMove(repo)).toBeDefined();

  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  const baseline = step(repo, initial, /baseline/i, [trackedOutput, PROJECT]);
  expect(historyEntries(repo)).toEqual([expect.objectContaining({ sha: baseline, command: 'history baseline',
    attribution: 'unverified', operator: OPERATOR, files: [trackedOutput, PROJECT] })]);
  expect(git(repo, 'show', `HEAD:${trackedOutput}`)).toBe(movedReceipt.toString());
  expect(bytes(repo, PROJECT)).toEqual(saved);
  expect(treeDigest(join(repo.dir, out))).toEqual(installed);
  expect(baselineMove(repo)).toBeUndefined();
});
