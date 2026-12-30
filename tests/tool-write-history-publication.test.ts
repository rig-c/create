import { expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/current.ts';
import { jobPrivateRoot, type AcknowledgedPublication } from '../src/job-outbox.ts';
import { CURRENT_LIVE_MANIFEST } from '../src/job-publication.ts';
import type { NextReport } from '../src/next.ts';
import { arr, obj } from './fixtures.ts';
import {
  PROJECT, PLAN, MODEL, OPERATOR, success, git, cli, gitWrapper, probeFailures, gitProbeFault, bytes,
  json, put, currentFixture, planFixture, seed, head, plantUnrelatedChanges, step, historyEntries,
  withPublication, expectUncommittedCurrentPublication,
} from './tool-write-history-fixture.ts';

for (const [failure, diagnostic] of probeFailures) {
  test(`#1165 P1-2 next warns and keeps its workflow when Git probe fails: ${failure}`, () => {
    const repo = planFixture();
    seed(repo);
    const initial = head(repo);
    const original = bytes(repo, PROJECT);
    const args = ['next', repo.dir, '--json'];
    const healthy = JSON.parse(success(cli(repo, ...args))) as NextReport;
    expect(healthy.moves.length).toBeGreaterThan(0);

    const faulty = gitProbeFault(repo, diagnostic);
    const result = cli(faulty, ...args);
    const next = JSON.parse(success(result)) as NextReport;
    expect(next.warnings).toContainEqual(expect.objectContaining({ code: 'PROJECT_COMMIT_FAILED' }));
    expect(result.stderr).toMatch(/WARN PROJECT_COMMIT_FAILED:/);
    expect(next.moves).toEqual(healthy.moves);
    expect(next.refusals).toEqual(healthy.refusals);
    expect(bytes(repo, PROJECT)).toEqual(original);
    expect(head(repo)).toBe(initial);
  });

  test(`#1165 P1-2 job open publishes with a warning and no commit when Git probe fails: ${failure}`, async () => {
    const repo = currentFixture();
    seed(repo);
    await expectUncommittedCurrentPublication(repo, gitProbeFault(repo, diagnostic), diagnostic);
  }, 20_000);

  test(`#1165 P1-2 plan writer refuses before saving when Git probe fails: ${failure}`, () => {
    const repo = planFixture();
    seed(repo);
    const initial = head(repo);
    const original = bytes(repo, PROJECT);
    put(repo, PLAN, 'Keep the joint line along the outline.\n');
    const refused = cli(gitProbeFault(repo, diagnostic), 'plan', 'propose', 'parts', repo.dir, '--file', PLAN, '--by', OPERATOR);

    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/PROJECT_COMMIT_FAILED:/);
    expect(refused.stderr).not.toMatch(/WARN PROJECT_COMMIT_FAILED:/);
    expect(bytes(repo, PROJECT)).toEqual(original);
    expect(git(repo, 'ls-files', '--stage', '--', PLAN)).toBe('');
    expect(head(repo)).toBe(initial);
  });
}

test('#1165 P1-2 job open skips both commits when only manifest inspection fails', async () => {
  const repo = currentFixture();
  seed(repo);
  const faulty = gitWrapper(repo, `ls_files=false
manifest=false
for arg do
  case "$arg" in
    ls-files) ls_files=true ;;
    "$RIG_TEST_MANIFEST") manifest=true ;;
  esac
done
if "$ls_files" && "$manifest"; then
  printf '%s\\n' 'fatal: synthetic manifest inspection failure' >&2
  exit 128
fi`, { RIG_TEST_MANIFEST: CURRENT_LIVE_MANIFEST });
  expect(head(faulty)).toBe(head(repo));
  await expectUncommittedCurrentPublication(repo, faulty, 'synthetic manifest inspection failure');
}, 20_000);

test('#1165 P1-2 job open skips both commits when private Git excludes cannot be inspected', async () => {
  const repo = currentFixture();
  seed(repo);
  const exclude = '.git/info/exclude';
  const before = bytes(repo, exclude);
  const faulty = gitWrapper(repo, `for arg do
  if [ "$arg" = --git-path ]; then
    printf '%s\\n' 'fatal: synthetic excludes inspection failure' >&2
    exit 128
  fi
done`);
  await expectUncommittedCurrentPublication(repo, faulty, 'synthetic excludes inspection failure');
  expect(bytes(repo, exclude)).toEqual(before);
}, 20_000);

test('#1165 current publication leaves a live closure edit unstaged and lists the old publish as legacy', async () => {
  const repo = currentFixture();
  const liveModel = bytes(repo, MODEL);
  put(repo, MODEL, `${liveModel.toString().trimEnd()}\n\n`);
  const subject = `publish: current rig ${sha256(bytes(repo, PROJECT)).slice(0, 12)}`;
  seed(repo, subject, [MODEL]);
  const legacy = head(repo);
  const oldModel = git(repo, 'show', `HEAD:${MODEL}`);
  expect(oldModel).not.toBe(liveModel.toString());
  put(repo, MODEL, liveModel);
  const unrelated = plantUnrelatedChanges(repo);

  await withPublication(repo, ['--current', 'rig'], /\njob: current rig published \(publication [^)]+\)\n/, stdout => {
    step(repo, legacy, /^job open:/, [PROJECT], unrelated);
    expect(stdout).toMatch(/WARN PROJECT_COMMIT_FAILED:.*skeleton\.model\.json differs from the publication input at HEAD/);
    expect(git(repo, 'show', `HEAD:${MODEL}`)).toBe(oldModel);
    expect(bytes(repo, MODEL)).toEqual(liveModel);
    expect(git(repo, 'status', '--porcelain', '--', MODEL)).toBe(` M ${MODEL}\n`);
    expect(bytes(repo, CURRENT_LIVE_MANIFEST).length).toBeGreaterThan(0);

    const acknowledgments = join(jobPrivateRoot(repo.dir), 'acknowledged-publications');
    const [receiptFile] = readdirSync(acknowledgments);
    const receipt = JSON.parse(readFileSync(join(acknowledgments, receiptFile!), 'utf8')) as AcknowledgedPublication;
    expect(receipt.result.selector).toMatchObject({ kind: 'current', output: 'rig' });
    expect(historyEntries(repo)).toContainEqual(expect.objectContaining({ sha: legacy, subject, attribution: 'unverified' }));
    const history = success(cli(repo, 'history', repo.dir));
    expect(history.split('\n').find(line => line.includes(subject))).toMatch(/legacy.*unverified/i);
  });
}, 20_000);

test('#1165 plan proposal preserves its output contract outside Git', () => {
  const repo = planFixture();
  put(repo, PLAN, 'Keep the joint line along the outline.\n');
  const result = cli(repo, 'plan', 'propose', 'parts', repo.dir, '--file', PLAN, '--by', OPERATOR);
  success(result);
  expect(result.stderr).toBe('');
  expect(arr(obj(json(repo, PROJECT).interview).step_plans).at(-1)).toMatchObject({ path: PLAN });
  expect(existsSync(join(repo.dir, '.git'))).toBe(false);
});
