import { expect } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FALLBACK_IDENTITY } from '../src/init.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { runningCreateVersion } from '../src/pins.ts';
import { BASELINE_PATHS } from '../src/project-step-commit.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { runChildSync, TEST_CLI_CHILD_TIMEOUT_MS } from './child-deadline.ts';

export const CLOCKED_CLI = join(import.meta.dir, 'cli-at.ts');
// Hosted job 144444037599 exhausted 120.825 s with this install pending.
export const STAGED_INSTALL_TIMEOUT_MS = 250_000;

export function run(cmd: string[], cwd: string, env: Record<string, string>) {
  return runChildSync(cmd, { cwd, env, timeoutMs: TEST_CLI_CHILD_TIMEOUT_MS });
}

export type Repo = { dir: string; env: Record<string, string>; repoRoot?: string };

export function git(repo: Repo, ...args: string[]): string {
  const cwd = repo.repoRoot ?? repo.dir;
  const r = run(['git', '--literal-pathspecs', ...args], cwd, repo.env);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed (${r.code}): ${r.stderr}`);
  return r.stdout;
}

function sharedBytes(dir: string): Record<string, string | null> {
  return Object.fromEntries(
    BASELINE_PATHS.map(name => {
      const p = join(dir, name);
      return [name, existsSync(p) ? readFileSync(p, 'utf8') : null];
    }),
  );
}

export function seedCommit(repo: Repo, message: string): void {
  git(repo, '-c', 'user.name=Census Seed', '-c', 'user.email=seed@example.test', 'commit', '-qm', message);
}

export function assertCleanSharedPaths(repo: Repo, label: string, requireSharedChange: boolean, before?: Record<string, string | null>): void {
  if (requireSharedChange && before) {
    const after = sharedBytes(repo.dir);
    const changed = BASELINE_PATHS.filter(name => before[name] !== after[name]);
    expect(changed.length, `${label} must mutate at least one shared path (${BASELINE_PATHS.join(', ')})`).toBeGreaterThan(0);
    expect(git(repo, 'log', '-1', '--format=%an <%ae>').trim()).toBe(`${FALLBACK_IDENTITY.name} <${FALLBACK_IDENTITY.email}>`);
  }
  const cwd = repo.repoRoot ?? repo.dir;
  expect(run(['git', 'config', '--local', 'user.name'], cwd, repo.env).code).not.toBe(0);
  expect(run(['git', 'config', '--local', 'user.email'], cwd, repo.env).code).not.toBe(0);
  const relPrefix = repo.repoRoot ? `${repo.dir.slice(repo.repoRoot.length + 1)}/` : '';
  const targets = BASELINE_PATHS.map(name => `${relPrefix}${name}`);
  const status = git(repo, 'status', '--porcelain', '--', ...targets);
  expect(status, `${label} left a dirty shared tree:\n${status}`).toBe('');
}

// All phases of a single census share one timeline and one coverage set.
export function createCensus() {
  let clockTick = TEST_NOW;
  function nextIso(): string {
    clockTick += 1_000;
    return new Date(clockTick).toISOString();
  }

  function runCli(repo: Repo, ...args: string[]): void {
    const r = run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), ...args], repo.dir, repo.env);
    expect({ cmd: args.slice(0, 2).join(' '), code: r.code, stderr: r.code === 0 ? '' : r.stderr })
      .toEqual({ cmd: args.slice(0, 2).join(' '), code: 0, stderr: '' });
  }

  const exercisedSharedWriters = new Set<string>();
  const exercise = (commandKey: string, repo: Repo, fn: () => void | Promise<void>) => async () => {
    const before = sharedBytes(repo.dir);
    await fn();
    assertCleanSharedPaths(repo, commandKey, true, before);
    exercisedSharedWriters.add(commandKey);
  };

  return { nextIso, now: () => clockTick, nextTick: () => ++clockTick, runCli, exercise, exercisedSharedWriters };
}

export type Census = ReturnType<typeof createCensus>;

function currentProcessEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function wrapSpawnWithProcessEnv<F extends (...args: never[]) => unknown>(original: F, target: object): F {
  const invoke = original as unknown as (...args: unknown[]) => unknown;
  return ((first: unknown, second?: unknown) => {
    if (Array.isArray(first)) {
      const opts = (second && typeof second === 'object' ? second : {}) as Record<string, unknown>;
      return invoke.call(target, first, opts.env !== undefined ? opts : { ...opts, env: currentProcessEnv() });
    }
    if (first && typeof first === 'object') {
      const opts = first as Record<string, unknown>;
      return invoke.call(target, opts.env !== undefined ? opts : { ...opts, env: currentProcessEnv() });
    }
    return invoke.call(target, first, second);
  }) as unknown as F;
}

export async function withProcessEnv<T>(isolated: Record<string, string>, fn: () => T | Promise<T>): Promise<T> {
  const previous = new Map<string, string>();
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) previous.set(key, value);
  }
  const origSpawnSync = Bun.spawnSync;
  const origSpawn = Bun.spawn;
  for (const key of Object.keys(process.env)) {
    if (!Object.hasOwn(isolated, key)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(isolated)) {
    process.env[key] = value;
  }
  // Bun.spawn/spawnSync inherit the startup C environ when options.env is omitted, ignoring JS process.env edits.
  Bun.spawnSync = wrapSpawnWithProcessEnv(origSpawnSync, Bun);
  Bun.spawn = wrapSpawnWithProcessEnv(origSpawn, Bun);
  try {
    return await fn();
  } finally {
    Bun.spawnSync = origSpawnSync;
    Bun.spawn = origSpawn;
    for (const key of Object.keys(process.env)) {
      if (!previous.has(key)) delete process.env[key];
    }
    for (const [key, value] of previous) {
      process.env[key] = value;
    }
  }
}

export function censusPackageManifest(): string {
  const manifest = readTemplate('example-current/package.json');
  (manifest.dependencies as JsonObject)['@rig-c/create'] = runningCreateVersion();
  delete (manifest.dependencies as JsonObject)['@rig-c/review'];
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
