import { expect, test } from 'bun:test';
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, type JobOwnerHost } from '@rig-c/review/job-host';
import { FALLBACK_IDENTITY } from '../src/init.ts';
import { closeCreateJob } from '../src/job-close.ts';
import { JOB_BINDING_FILE, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { TEST_NOW } from './clock.ts';
import { gitEnv, run, tempDir, treeDigest } from './helpers.ts';
import {
  PROJECT, PLAN, OPERATOR, type Repo, success, git, cli, commitFault, bytes, json, put, putJson,
  currentFixture, planFixture, seed, head,
} from './tool-write-history-fixture.ts';

test('#1174 init, consecutive writers, and history baseline commit with FALLBACK_IDENTITY when no Git identity exists', () => {
  const scratchHome = tempDir();
  const work = tempDir();
  const noIdEnv: Record<string, string> = {
    ...gitEnv(),
    HOME: scratchHome,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const target = join(work, 'p');
  const workRepo: Repo = { dir: work, env: noIdEnv };

  success(cli(workRepo, 'init', target, '--no-install'));
  const repo: Repo = { dir: target, env: noIdEnv };
  expect(git(repo, 'status', '--porcelain')).toBe('');

  success(cli(repo, 'owner-language', 'set', 'ko', target));
  expect(git(repo, 'status', '--porcelain')).toBe('');

  success(cli(repo, 'owner-language', 'set', 'en', target));
  expect(git(repo, 'status', '--porcelain')).toBe('');

  putJson(repo, PROJECT, { ...json(repo, PROJECT), title: 'Seeded dirty edit' });
  expect(git(repo, 'status', '--porcelain', '--', PROJECT)).toBe(` M ${PROJECT}\n`);

  const baselineJson = JSON.parse(success(cli(repo, 'history', 'baseline', target, '--by', 'owner', '--json'))) as {
    ok: boolean;
    committed: boolean;
    attribution: string;
    operator: string;
    files: string[];
  };
  expect(baselineJson).toEqual({
    ok: true,
    committed: true,
    attribution: 'unverified',
    operator: 'owner',
    files: [PROJECT],
  });
  expect(git(repo, 'status', '--porcelain')).toBe('');

  const authors = git(repo, 'log', '--format=%an <%ae>').trim().split('\n');
  expect(authors).toEqual(Array(4).fill(`${FALLBACK_IDENTITY.name} <${FALLBACK_IDENTITY.email}>`));
  expect(run(['git', 'config', '--local', 'user.name'], target, noIdEnv).code).not.toBe(0);
  expect(run(['git', 'config', '--local', 'user.email'], target, noIdEnv).code).not.toBe(0);
});

test('#1174 configured local Git identity wins over FALLBACK_IDENTITY across writers and baseline', () => {
  const scratchHome = tempDir();
  const work = tempDir();
  const noIdEnv: Record<string, string> = {
    ...gitEnv(),
    HOME: scratchHome,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const target = join(work, 'p-local');
  success(cli({ dir: work, env: noIdEnv }, 'init', target, '--no-install'));
  const repo: Repo = { dir: target, env: noIdEnv };

  git(repo, 'config', '--local', 'user.name', 'Configured Local');
  success(cli(repo, 'owner-language', 'set', 'ko', target));
  expect(git(repo, 'log', '-1', '--format=%an <%ae>').trim()).toBe(`Configured Local <${FALLBACK_IDENTITY.email}>`);

  git(repo, 'config', '--local', 'user.email', 'configured@example.test');
  success(cli(repo, 'owner-language', 'set', 'en', target));
  expect(git(repo, 'log', '-1', '--format=%an <%ae>').trim()).toBe('Configured Local <configured@example.test>');

  putJson(repo, PROJECT, { ...json(repo, PROJECT), title: 'Configured baseline' });
  success(cli(repo, 'history', 'baseline', target, '--by', 'owner'));
  expect(git(repo, 'log', '-1', '--format=%an <%ae>').trim()).toBe('Configured Local <configured@example.test>');
  expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('#1174 pre-commit hook exiting 1 rolls back ordinary writers, keeps host close writes, classifies cause as hook, and recovers', async () => {
  const repo = currentFixture();
  git(repo, 'init', '-q');
  git(repo, 'config', '--local', 'user.name', 'Hook Tester');
  git(repo, 'config', '--local', 'user.email', 'hook@example.test');
  git(repo, 'add', '--', '.');
  git(repo, 'commit', '-qm', 'Seed current repo for hook test');

  const hookPath = join(repo.dir, '.git/hooks/pre-commit');
  mkdirSync(dirname(hookPath), { recursive: true });
  writeFileSync(hookPath, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  chmodSync(hookPath, 0o755);

  // 1. Ordinary tool writer rolls back project.json and leaves new files untracked.
  const newInput = 'inputs/hook-extra.png';
  put(repo, newInput, 'extra input bytes');
  const beforeProject = bytes(repo, PROJECT);
  const inputFailed = cli(repo, 'input', 'add', newInput, repo.dir, '--origin', 'hook test');
  expect(inputFailed.code).toBe(1);
  expect(inputFailed.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*pre-commit/);
  expect(bytes(repo, PROJECT)).toEqual(beforeProject);
  expect(git(repo, 'ls-files', '--stage', '--', newInput)).toBe('');
  expect(git(repo, 'status', '--porcelain', '--', PROJECT, newInput)).toBe(`?? ${newInput}\n`);

  // 2. record parts --from outputs/parts.next rolls back project.json and tracked outputs/parts, keeping outputs/parts.next untracked.
  const partsOut = 'outputs/parts';
  const partsNext = 'outputs/parts.next';
  cpSync(join(repo.dir, partsOut), join(repo.dir, partsNext), { recursive: true });
  const beforePartsDigest = treeDigest(join(repo.dir, partsOut));
  const recordFailed = cli(repo, 'record', 'parts', repo.dir, '--from', partsNext, '--config', 'specs/rig/assemble.json');
  expect(recordFailed.code).toBe(1);
  expect(recordFailed.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*pre-commit/);
  expect(bytes(repo, PROJECT)).toEqual(beforeProject);
  expect(treeDigest(join(repo.dir, partsOut))).toEqual(beforePartsDigest);
  expect(existsSync(join(repo.dir, partsNext))).toBe(true);

  // 3. Keep writer (job close with disposition after host close) keeps its write and warns with cause + baseline command.
  const jobId = 'hook-close-job';
  const origin = 'http://127.0.0.1:43299';
  const mockIdentity = currentJobIdentity({
    root: repo.dir,
    stateDir: join(tempDir(), 'hook-job-state'),
    fingerprint: 'hook-fp',
    reviewer: { id: 'owner', role: 'owner' },
  }, repo.dir);
  writePrivateJson(join(repo.dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1',
    identity: mockIdentity,
    jobId,
    origin,
    fetchCapability: 'cap-hook',
    listenerIncarnation: 'inc-hook',
  }, true);
  const pendingAct = {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    jobId,
    actId: 'act-hook-1',
    publicationId: 'pub-hook-1',
    at: new Date(TEST_NOW).toISOString(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
    kind: 'comments',
    source: {
      sourceHash: 'a'.repeat(64),
      projectHash: 'b'.repeat(64),
      selector: { kind: 'current', output: 'parts' },
      manifest: { path: 'review-live.json', sha256: 'c'.repeat(64) },
    },
    value: { comments: [{ id: 'c1', text: 'Pending comment before close.' }] },
  };
  let closeStderr = '';
  const origStderrWrite = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    closeStderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  try {
    const closed = await closeCreateJob(repo.dir, async () => ({
      reused: true,
      origin,
      stop: () => {},
      session: {
        jobId,
        authorize: () => {},
        status: () => ({ generation: 1 }),
        hostCredentials: () => ({ agent: 'cap-agent', owner: 'cap-owner' }),
      },
      ports: {
        handleJobApi: async (req: Request) => {
          const body = await req.json() as { verb: string; after?: unknown };
          if (body.verb === 'next') {
            return Response.json({
              ok: true,
              value: body.after ? { status: 'timeout', cursor: 'end', events: [] } : { status: 'events', cursor: 'end', events: [{ type: 'act', act: pendingAct }] },
            });
          }
          return Response.json({ ok: true, value: { closed: true } });
        },
      },
    } as unknown as JobOwnerHost), false, { '--discard-acts': 'Superseded in hook test', '--by': 'agent' }, TEST_NOW);
    expect(closed).toEqual({ status: 'closed' });
  } finally {
    process.stderr.write = origStderrWrite;
  }
  expect(closeStderr).toContain('WARN PROJECT_COMMIT_FAILED:');
  expect(closeStderr).toContain('cause: hook');
  expect(closeStderr).toContain('rig-create history baseline');
  expect(bytes(repo, PROJECT)).not.toEqual(beforeProject);

  // 4. history baseline fails with HISTORY_BASELINE_FAILED and cause === 'hook'.
  const baselineFailed = cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR, '--json');
  expect(baselineFailed.code).toBe(1);
  expect(baselineFailed.stderr).toContain('HISTORY_BASELINE_FAILED:');
  expect(baselineFailed.stderr).toContain('cause: hook');
  expect(JSON.parse(baselineFailed.stdout)).toMatchObject({
    ok: false,
    code: 'HISTORY_BASELINE_FAILED',
    cause: 'hook',
    remedy: expect.stringContaining('.git/hooks'),
  });

  // 5. Fix the hook -> history baseline and subsequent writers succeed and leave a clean tree.
  rmSync(hookPath);
  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  expect(git(repo, 'status', '--porcelain', '--', PROJECT)).toBe('');

  success(cli(repo, 'input', 'add', newInput, repo.dir, '--origin', 'hook test'));
  success(cli(repo, 'record', 'parts', repo.dir, '--from', partsNext, '--config', 'specs/rig/assemble.json'));
  expect(existsSync(join(repo.dir, partsNext))).toBe(false);
  expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('#1174 stale .git/index.lock rolls back writers, classifies history baseline cause as lock, and recovers once removed', () => {
  const repo = planFixture();
  seed(repo);
  const initial = head(repo);
  const beforeProject = bytes(repo, PROJECT);
  const lockFile = join(repo.dir, '.git/index.lock');
  writeFileSync(lockFile, 'stale lock\n');

  // 1. Writer touching only project.json and writer adding a new file both roll back cleanly.
  const langFailed = cli(repo, 'owner-language', 'set', 'ko', repo.dir);
  expect(langFailed.code).toBe(1);
  expect(langFailed.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*index\.lock/);
  expect(bytes(repo, PROJECT)).toEqual(beforeProject);

  put(repo, PLAN, 'Cut along the silhouette.\n');
  const planFailed = cli(repo, 'plan', 'propose', 'parts', repo.dir, '--file', PLAN, '--by', OPERATOR);
  expect(planFailed.code).toBe(1);
  expect(planFailed.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*index\.lock/);
  expect(bytes(repo, PROJECT)).toEqual(beforeProject);
  expect(existsSync(join(repo.dir, PLAN))).toBe(true);
  expect(head(repo)).toBe(initial);

  // 2. Seeded dirty edit -> history baseline reports HISTORY_BASELINE_FAILED with cause === 'lock'.
  putJson(repo, PROJECT, { ...json(repo, PROJECT), title: 'Pending edit behind index.lock' });
  const baselineFailed = cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR, '--json');
  expect(baselineFailed.code).toBe(1);
  expect(baselineFailed.stderr).toContain('HISTORY_BASELINE_FAILED:');
  expect(baselineFailed.stderr).toContain('cause: lock');
  expect(JSON.parse(baselineFailed.stdout)).toMatchObject({
    ok: false,
    code: 'HISTORY_BASELINE_FAILED',
    cause: 'lock',
    remedy: expect.stringContaining('.git/index.lock'),
  });

  // 3. Remove stale lock -> history baseline and subsequent writers exit 0 with a clean tree.
  rmSync(lockFile);
  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  expect(git(repo, 'status', '--porcelain', '--', PROJECT)).toBe('');

  success(cli(repo, 'plan', 'propose', 'parts', repo.dir, '--file', PLAN, '--by', OPERATOR));
  success(cli(repo, 'owner-language', 'set', 'ko', repo.dir));
  expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('#1174 history baseline classifies identity and other commit failures in text and --json and recovers when cleared', () => {
  const repo = planFixture();
  seed(repo);
  putJson(repo, PROJECT, { ...json(repo, PROJECT), title: 'Pending baseline edit' });

  const brokenIdentRepo: Repo = {
    dir: repo.dir,
    env: { ...repo.env, GIT_AUTHOR_NAME: '', GIT_AUTHOR_EMAIL: '' },
  };
  const identFailed = cli(brokenIdentRepo, 'history', 'baseline', repo.dir, '--by', OPERATOR, '--json');
  expect(identFailed.code).toBe(1);
  expect(identFailed.stderr).toContain('HISTORY_BASELINE_FAILED:');
  expect(identFailed.stderr).toContain('cause: identity');
  expect(JSON.parse(identFailed.stdout)).toMatchObject({
    ok: false,
    code: 'HISTORY_BASELINE_FAILED',
    cause: 'identity',
    remedy: expect.stringContaining('user.name'),
  });

  const otherFailed = cli(commitFault(repo, 'history baseline'), 'history', 'baseline', repo.dir, '--by', OPERATOR, '--json');
  expect(otherFailed.code).toBe(1);
  expect(otherFailed.stderr).toContain('cause: other');
  expect(JSON.parse(otherFailed.stdout)).toMatchObject({
    ok: false,
    code: 'HISTORY_BASELINE_FAILED',
    cause: 'other',
  });

  success(cli(repo, 'history', 'baseline', repo.dir, '--by', OPERATOR));
  success(cli(repo, 'owner-language', 'set', 'en', repo.dir));
  expect(git(repo, 'status', '--porcelain')).toBe('');
});
