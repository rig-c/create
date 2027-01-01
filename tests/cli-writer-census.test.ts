import { beforeAll, expect, test } from 'bun:test';
import { join } from 'node:path';
import { CLI_COMMAND_NAMES, JOB_SUBCOMMANDS } from '../src/cli.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { gitEnv, stagedCreateRegistry, tempDir } from './helpers.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { seedFixtureInstallCache } from './fixture-install-cache.ts';
import {
  CLOCKED_CLI,
  STAGED_INSTALL_TIMEOUT_MS,
  run,
  censusPackageManifest,
  createCensus,
} from './cli-writer-census-fixture.ts';
import { exerciseInterview } from './cli-writer-census-interview.ts';
import {
  exercisePackages,
  exerciseEvidence,
  exerciseProgress,
  exerciseCollection,
} from './cli-writer-census-projects.ts';
import { exerciseReview, exerciseJobs } from './cli-writer-census-review.ts';

// Register suite cleanup at file scope so the cache survives beforeAll.
const packageCacheRoot = tempDir('rig-create-install-cache-', { scope: 'suite' });
const scratchHome = tempDir('rig-create-census-home-', { scope: 'suite' });
const censusEnv = {
  ...gitEnv(undefined, { scope: 'suite' }),
  HOME: scratchHome,
  XDG_CONFIG_HOME: join(scratchHome, '.config'),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
let packageInstallEnv: Record<string, string>;
beforeAll(() => {
  packageInstallEnv = seedFixtureInstallCache(
    packageCacheRoot, '#1168 CLI writer census', censusPackageManifest(), { ...censusEnv, ...stagedCreateRegistry() }, STAGED_INSTALL_TIMEOUT_MS,
  );
}, testTimeoutWithChild(120_000, STAGED_INSTALL_TIMEOUT_MS));

test('#1168 census: every CLI command in COMMANDS and JOB_SUBCOMMANDS is accounted for and every shared-file writer ends with a clean tree', async () => {
  const callerEnv = { ...process.env };
  const env = censusEnv;

  // Non-project-record or read-only commands in COMMANDS / JOB_SUBCOMMANDS:
  // - Read-only inspectors: intake, interview, next, history, handoff, job acts
  // - Auxiliary file / collection writers that do not mutate project.json/package.json/bun.lock:
  //   checkpoint-table, structure-snapshot, scene, split-captions, collection, job reconcile
  // - Initializers tested explicitly for clean initial commit: init
  const NON_SHARED_MUTATION_COMMANDS = new Set([
    'candidate',
    'intake',
    'interview',
    'next',
    'history',
    'handoff',
    'checkpoint-table',
    'structure-snapshot',
    'scene',
    'split-captions',
    'collection',
    'init',
    'job acts',
    'job reconcile',
  ]);

  const SHARED_WRITER_COMMANDS = new Set([
    'packages',
    'input',
    'owner-language',
    'intake-report',
    'interview-options',
    'interview-answer',
    'interview-decision',
    'record',
    'collection-binding',
    'signoff',
    'comment',
    'feedback',
    'diff-classes',
    'plan',
    'checkpoint-evidence',
    'pause',
    'resume',
    'advance',
    'step-status',
    'amend',
    'ledger',
    'restart',
    'correction',
    'direction',
    'derived',
    'job open',
    'job withdraw-act',
    'job close',
  ]);

  const allTableEntries = [
    ...CLI_COMMAND_NAMES,
    ...JOB_SUBCOMMANDS.map(sub => `job ${sub}`),
  ].sort();
  const classifiedEntries = [
    ...NON_SHARED_MUTATION_COMMANDS,
    ...SHARED_WRITER_COMMANDS,
  ].sort();

  // Fails immediately if a new CLI command or job subcommand is added without census coverage.
  expect(allTableEntries).toEqual(classifiedEntries);

  const census = createCensus();
  const { nextIso, exercisedSharedWriters } = census;
  const initRepo = await exerciseInterview(census, env);
  const pkgRepo = await exercisePackages(census, packageInstallEnv);
  const { numRepo, partsStageRepo, cpRepo } = await exerciseEvidence(census, env);
  const curRepo = await exerciseProgress(census, env);
  const fullCurRepo = await exerciseReview(census, env);
  const memberRepo = await exerciseCollection(census, env);
  const jobOpenRepo = await exerciseJobs(census, env);

  // Every single shared-file writer in the CLI command table was exercised and verified clean!
  expect([...exercisedSharedWriters].sort()).toEqual([...SHARED_WRITER_COMMANDS].sort());
  for (const repo of [initRepo, pkgRepo, numRepo, partsStageRepo, cpRepo, curRepo, fullCurRepo, memberRepo, jobOpenRepo]) {
    const out = run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'history', repo.dir, '--json'], repo.dir, repo.env);
    expect(out.code).toBe(0);
    const entries = JSON.parse(out.stdout) as { subject: string }[];
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry.subject).not.toContain('update project.json');
  }
  expect({ ...process.env }).toEqual(callerEnv);
}, testTimeoutWithChild(120_000, STAGED_INSTALL_TIMEOUT_MS));
