import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { jobHostStateRoot, jobPrivateRoot, readWriterBinding, type AcknowledgedPublication } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { run } from './helpers.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';

export const CLI = join(import.meta.dir, '../src/cli.ts');
const EXAMPLE_CURRENT = join(import.meta.dir, '../templates/example-current');
export const NOW = EXAMPLE_NOW;
export const roots: string[] = [];
export const opened: { proc: Bun.Subprocess; root: string }[] = [];

export function isolatedGitEnv(): Record<string, string> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-current-git-')));
  roots.push(dir);
  const config = join(dir, 'gitconfig');
  writeFileSync(config, '[init]\n\tdefaultBranch = main\n');
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith('GIT_')) env[key] = value;
  }
  return { ...env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
}

export async function cleanCurrentJobs() {
  for (const { proc, root } of opened.splice(0)) {
    if (readWriterBinding(root)) await runCli(root, ['job', 'close', root]);
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
  for (const root of roots.splice(0)) {
    if (existsSync(root)) {
      const state = jobHostStateRoot(root);
      rmSync(state, { recursive: true, force: true });
      if (existsSync(dirname(state))) {
        for (const name of readdirSync(dirname(state))) {
          if (name.startsWith(`${basename(state)}.replaced-`)) {
            rmSync(join(dirname(state), name), { recursive: true, force: true });
          }
        }
      }
      rmSync(jobPrivateRoot(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  }
}

export function cloneExampleCurrent(options: { git?: boolean } = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-current-')));
  rmSync(root, { recursive: true, force: true });
  cpSync(EXAMPLE_CURRENT, root, { recursive: true });
  roots.push(root);
  if (options.git) {
    const env = isolatedGitEnv();
    expect(run(['git', 'init', '-q'], root, env).code).toBe(0);
    expect(run(['git', 'config', 'user.name', 'Synthetic Test'], root, env).code).toBe(0);
    expect(run(['git', 'config', 'user.email', 'synthetic@example.invalid'], root, env).code).toBe(0);
    expect(run(['git', 'add', '--', 'project.json', '.gitignore', 'inputs', 'specs', 'outputs/parts'], root, env).code).toBe(0);
    expect(run(['git', 'commit', '-q', '-m', 'init synthetic current fixture'], root, env).code).toBe(0);
  }
  return root;
}

export async function runCli(
  root: string,
  args: string[],
  extraEnv: Record<string, string> = {},
  timeout?: number,
): Promise<{ stdout: string; stderr: string; exit: number }> {
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, ...args], {
    cwd: root,
    env: { ...process.env, ...isolatedGitEnv(), ...extraEnv },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout,
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exit };
}

export async function openBackground(root: string, options: string[]): Promise<{ url: URL; lines: string[] }> {
  const proc = Bun.spawn(
    [process.execPath, ...jobRuntimeExecArgv(), CLI, 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...options],
    { cwd: root, env: { ...process.env, ...isolatedGitEnv() }, stdout: 'pipe', stderr: 'pipe' },
  );
  opened.push({ proc, root });
  let stderr = '';
  let failedStderr = false;
  let cancelStdout: (() => void) | undefined;
  void (async () => {
    const errReader = proc.stderr.getReader();
    const errDecoder = new TextDecoder();
    try {
      for (;;) {
        const chunk = await errReader.read();
        if (chunk.done) break;
        stderr += errDecoder.decode(chunk.value, { stream: true });
        if (/(?:^|\n)[A-Z][A-Z0-9_]+: /.test(stderr)) {
          failedStderr = true;
          cancelStdout?.();
          break;
        }
      }
    } catch { /* Closed on teardown. */ }
    finally { errReader.releaseLock(); }
  })();
  const reader = proc.stdout.getReader();
  cancelStdout = () => { void reader.cancel(); };
  const decoder = new TextDecoder();
  let text = '';
  while (!/\njob: .*\n$/.test(text) && !failedStderr) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value);
  }
  reader.releaseLock();
  const lines = text.trim().split('\n');
  if (failedStderr || !lines[0]?.startsWith('http://') || !lines.some(line => line.startsWith('job: '))) {
    proc.kill('SIGTERM');
    const code = await proc.exited;
    throw new Error(`job open failed (exit ${code}):\nstdout: ${text}\nstderr: ${stderr}`);
  }
  return { url: new URL(lines[0]!), lines: lines.slice(1) };
}

export function latestReceipt(root: string): AcknowledgedPublication {
  const jobId = readWriterBinding(root)!.jobId;
  const receipts = join(jobPrivateRoot(root), 'acknowledged-publications');
  return readdirSync(receipts)
    .map(file => JSON.parse(readFileSync(join(receipts, file), 'utf8')) as AcknowledgedPublication)
    .filter(receipt => receipt.jobId === jobId)
    .sort((a, b) => b.generation - a.generation)[0]!;
}

export function readJson(root: string, path: string): JsonObject {
  return JSON.parse(readFileSync(join(root, path), 'utf8')) as JsonObject;
}

export async function openOwnerPage(root: string, url: URL) {
  const jobId = /\/jobs\/([^/]+)\//.exec(url.pathname)![1]!;
  const expected = latestReceipt(root);
  const capability = url.hash.replace('#cap=', '');
  const base = `${url.origin}/jobs/${jobId}/`;
  const headers = { origin: url.origin, 'X-Review-Capability': capability, 'content-type': 'application/json' };
  const abort = new AbortController();
  const response = await fetch(base + 'events', { headers, signal: abort.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const events: JsonObject[] = [];
  const currentHead = () => events.filter(e => e.type === 'published').at(-1)?.publication as JsonObject | undefined;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && currentHead()?.publicationId !== expected.publicationId) {
    const next = await reader.read();
    if (next.done) break;
    buffered += decoder.decode(next.value, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      events.push(JSON.parse(buffered.slice(0, newline)) as JsonObject);
      buffered = buffered.slice(newline + 1);
      if (currentHead()?.publicationId === expected.publicationId) break;
    }
  }
  abort.abort();
  const head = currentHead()!;
  expect(head.publicationId).toBe(expected.publicationId);
  const asks = events.filter(e => e.type === 'pending' && (e.ask as JsonObject).publicationId === head.publicationId);
  const post = async (route: string, body: object) =>
    (await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) })).json() as Promise<JsonObject>;
  const pageId = randomUUID();
  const displayed = await post('ui/displayed', {
    publicationId: head.publicationId,
    pageId,
    sourceHash: (head.source as JsonObject).sourceHash,
  });
  expect(displayed.ok).toBe(true);
  let expectedGeneration = Number(events.at(-1)!.generation);
  return {
    head,
    asks,
    submitComment: async (text: string, carriers?: JsonObject[]): Promise<JsonObject> => {
      const reply = await post('ui/acts', {
        publicationId: head.publicationId,
        pageId,
        displayedNonce: (displayed.value as JsonObject).displayedNonce,
        expectedGeneration,
        submissionId: randomUUID(),
        kind: 'comments',
        value: { comments: [{ text }], ...(carriers ? { carriers } : {}) },
      });
      if (reply.ok) expectedGeneration++;
      return reply;
    },
  };
}
