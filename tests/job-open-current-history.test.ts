import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jobHash } from '../src/job-outbox.ts';
import { CURRENT_LIVE_MANIFEST, prepareCurrentManifest, readPublished } from '../src/job-publication.ts';
import { gitSpawnError, SPAWN_MAX_BUFFER, spawnGitSync } from '../src/git-spawn.ts';
import { commitCurrentPublication, resolvePublishedRecordCommit } from '../src/project-step-commit.ts';
import type { JsonObject } from '../src/templates.ts';
import { run } from './helpers.ts';
import {
  cleanCurrentJobs,
  cloneExampleCurrent,
  isolatedGitEnv,
  latestReceipt,
  openBackground,
  openOwnerPage,
  roots,
  runCli,
} from './job-open-current-fixture.ts';

afterEach(cleanCurrentJobs);

test(
  '#1176 >2 MiB project.json succeeds through history baseline, an ordinary writer, and job open --current with a manifest-only commit',
  async () => {
    const root = cloneExampleCurrent({ git: true });
    const env = isolatedGitEnv();
    expect(run(['git', 'add', '--', '.'], root, env).code).toBe(0);
    expect(run(['git', 'commit', '-q', '-m', 'track remaining example-current files'], root, env).code).toBe(0);
    const recordPath = join(root, 'project.json');
    const twoMiB = 2 * 1024 * 1024;

    // Pad project.json past 2 MiB through an ignored field.
    const baseProject = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    baseProject.synthetic_padding = 'x'.repeat(twoMiB + 131_072);
    writeFileSync(recordPath, `${JSON.stringify(baseProject, null, 2)}\n`);
    expect(statSync(recordPath).size).toBeGreaterThan(twoMiB);

    // 1. Run `history baseline` twice so both the working record and the parent HEAD blob exceed 2 MiB.
    const firstBaseline = await runCli(root, ['history', 'baseline', root, '--by', 'synthetic-operator', '--json']);
    expect({ exit: firstBaseline.exit, stderr: firstBaseline.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(firstBaseline.stdout)).toMatchObject({
      ok: true,
      committed: true,
      operator: 'synthetic-operator',
      files: ['project.json'],
    });

    baseProject.synthetic_padding = `${String(baseProject.synthetic_padding)}y`;
    writeFileSync(recordPath, `${JSON.stringify(baseProject, null, 2)}\n`);
    expect(statSync(recordPath).size).toBeGreaterThan(twoMiB);

    const secondBaseline = await runCli(root, ['history', 'baseline', root, '--by', 'synthetic-operator', '--json']);
    expect({ exit: secondBaseline.exit, stderr: secondBaseline.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(secondBaseline.stdout)).toMatchObject({
      ok: true,
      committed: true,
      operator: 'synthetic-operator',
      files: ['project.json'],
    });

    const historyRead = await runCli(root, ['history', root, '--json']);
    expect({ exit: historyRead.exit, stderr: historyRead.stderr }).toEqual({ exit: 0, stderr: '' });
    expect((JSON.parse(historyRead.stdout) as JsonObject[]).length).toBeGreaterThanOrEqual(2);

    // 2. Run an ordinary writer (`owner-language set`) against the >2 MiB record.
    const writerResult = await runCli(root, ['owner-language', 'set', 'en-US', root]);
    expect({ exit: writerResult.exit, stderr: writerResult.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(statSync(recordPath).size).toBeGreaterThan(twoMiB);

    const checkAfterWriter = await runCli(root, ['interview', '--check', root, '--json']);
    expect(checkAfterWriter.exit).toBe(0);
    expect(JSON.parse(checkAfterWriter.stdout)).toMatchObject({ refusals: [], warnings: [] });

    const writerHead = run(['git', 'rev-parse', 'HEAD'], root, env).stdout.trim();
    expect(run(['git', 'diff-tree', '--no-commit-id', '--name-only', '-r', writerHead], root, env).stdout.trim().split('\n'))
      .toEqual(['project.json']);
    expect(run(['git', 'status', '--porcelain'], root, env).stdout.trim()).toBe('');

    // Verify the shared helper reads the >2 MiB blob cleanly while a tiny cap triggers ENOBUFS.
    expect(SPAWN_MAX_BUFFER).toBe(256 * 1024 * 1024);
    const fullShow = spawnGitSync(['show', 'HEAD:./project.json'], { cwd: root });
    expect(gitSpawnError(fullShow)).toBeUndefined();
    expect(fullShow.status).toBe(0);
    expect(fullShow.stdout.byteLength).toBeGreaterThan(twoMiB);

    const cappedShow = spawnGitSync(['show', 'HEAD:./project.json'], { cwd: root, maxBuffer: 1024 });
    expect(cappedShow.status).toBeNull();
    expect(gitSpawnError(cappedShow)).toContain('ENOBUFS');

    // 3. Run `job open --current direction` and assert the manifest commit lands holding only `review-live.json`.
    const openedDirection = await openBackground(root, ['--current', 'direction']);
    const receipt = latestReceipt(root);
    expect(openedDirection.lines).toEqual([`job: current direction published (publication ${receipt.publicationId})`]);

    const publishedRecordHash = jobHash(readFileSync(recordPath));
    expect(statSync(recordPath).size).toBeGreaterThan(twoMiB);
    const publishHead = run(['git', 'rev-parse', 'HEAD'], root, env).stdout.trim();
    const jobBindingCommit = run(['git', 'rev-parse', 'HEAD~1'], root, env).stdout.trim();
    expect(jobBindingCommit).not.toBe(writerHead);
    expect(run(['git', 'diff-tree', '--no-commit-id', '--name-only', '-r', jobBindingCommit], root, env).stdout.trim().split('\n'))
      .toEqual(['project.json']);
    expect(run(['git', 'log', '-1', '--format=%s', publishHead], root, env).stdout.trim())
      .toBe(`publish: current direction ${publishedRecordHash.slice(0, 12)}`);
    expect(run(['git', 'diff-tree', '--no-commit-id', '--name-only', '-r', publishHead], root, env).stdout.trim().split('\n'))
      .toEqual([CURRENT_LIVE_MANIFEST]);
    expect(run(['git', 'status', '--porcelain'], root, env).stdout.trim()).toBe('');

    // Also verify comment ingestion (`git show <commit>:./project.json` on >2 MiB) binds commit with 0 warnings.
    const page = await openOwnerPage(root, openedDirection.url);
    expect((page.head.source as JsonObject).commit).toBe(publishHead);
    const commentReply = await page.submitComment('Large >2 MiB record published cleanly.');
    expect(commentReply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
    const actId = String((commentReply.value as JsonObject).actId);
    const ingested = await runCli(root, ['comment', root, '--from-review', actId, '--json']);
    expect({ exit: ingested.exit, stderr: ingested.stderr }).toEqual({ exit: 0, stderr: '' });
    const ingestedJson = JSON.parse(ingested.stdout) as JsonObject;
    expect(ingestedJson.warnings).toBeUndefined();
    expect((ingestedJson.entry as JsonObject).record).toEqual({
      sha256: publishedRecordHash,
      commit: publishHead,
    });
  },
  35_000,
);

test('#1176 spawn errors (error set or status === null) quote the failure and never report record not held', async () => {
  const gitRoot = cloneExampleCurrent({ git: true });
  const recordBytes = readFileSync(join(gitRoot, 'project.json'));
  const recordHash = jobHash(recordBytes);
  const project = JSON.parse(recordBytes.toString('utf8')) as JsonObject;
  const prepared = prepareCurrentManifest(gitRoot, project, 'direction', recordHash);

  const realGitRes = spawnGitSync(['--exec-path'], { cwd: gitRoot, encoding: 'utf8' });
  expect(realGitRes.status).toBe(0);
  const whichGit = Bun.which('git')!;
  expect(whichGit).toBeTruthy();

  const savedPath = process.env.PATH;
  const emptyBin = realpathSync(mkdtempSync(join(tmpdir(), 'create-empty-bin-')));
  const signalBin = realpathSync(mkdtempSync(join(tmpdir(), 'create-signal-bin-')));
  roots.push(emptyBin, signalBin);

  const wrapperGit = join(signalBin, 'git');
  writeFileSync(
    wrapperGit,
    `#!/bin/sh\nfor arg in "$@"; do\n  case "$arg" in\n    show) kill -TERM $$ ;;\n  esac\ndone\nexec "${whichGit}" "$@"\n`,
  );
  chmodSync(wrapperGit, 0o755);

  try {
    // 1. Spawn error with `error` set (ENOENT).
    process.env.PATH = emptyBin;
    expect(() => resolvePublishedRecordCommit(gitRoot, recordHash)).toThrow(/ENOENT/);
    const enoentCommit = commitCurrentPublication(gitRoot, 'direction', recordHash, prepared.closurePaths);
    expect(enoentCommit.commit).toBeUndefined();
    expect(enoentCommit.warning?.code).toBe('PROJECT_COMMIT_FAILED');
    expect(enoentCommit.warning?.message).toContain('ENOENT');
    expect(enoentCommit.warning?.message).not.toContain('HEAD does not hold');

    await expect(
      readPublished({
        root: gitRoot,
        record: { path: 'project.json', sha256: recordHash },
        result: { path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output: 'direction', record: recordHash } as never },
      }),
    ).rejects.toMatchObject({
      code: 'PROJECT_COMMIT_FAILED',
      message: expect.stringContaining('ENOENT'),
    });

    // 2. Spawn error with `status === null` (signal termination during `git show`).
    process.env.PATH = `${signalBin}:${savedPath ?? ''}`;
    expect(() => resolvePublishedRecordCommit(gitRoot, recordHash)).toThrow(/SIGTERM/);
    const signalCommit = commitCurrentPublication(gitRoot, 'direction', recordHash, prepared.closurePaths);
    expect(signalCommit.commit).toBeUndefined();
    expect(signalCommit.warning?.code).toBe('PROJECT_COMMIT_FAILED');
    expect(signalCommit.warning?.message).toContain('git terminated by signal SIGTERM');
    expect(signalCommit.warning?.message).not.toContain('HEAD does not hold');
    expect(signalCommit.warning?.message).not.toContain('changed while saving');
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  }
});
