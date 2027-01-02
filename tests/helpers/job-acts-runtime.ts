import { afterEach, expect } from 'bun:test';
import { appendFileSync, cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jobHash, jobHostStateRoot, jobPrivateRoot, pendingPublications, readWriterBinding } from '../../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../../src/job-writer.ts';
import type { JsonObject } from '../../src/templates.ts';
import { runChild, TEST_CLI_CHILD_TIMEOUT_MS, testTimeoutWithChild } from '../child-deadline.ts';
import { testClock } from '../clock.ts';
import { dispatchCli } from '../dispatch-cli.ts';
import { clockedCli } from '../helpers.ts';

export const receipt = (row: object) => { if (process.env.JOB_ACTS_RECEIPT) appendFileSync(process.env.JOB_ACTS_RECEIPT, JSON.stringify(row) + '\n'); };

const scrub = (text: string, root: string) => text.replaceAll(root, '<synthetic>').replaceAll(join(import.meta.dir, '../..'), '<create-checkout>').replace(/http:\/\/127\.0\.0\.1:\d+[^\s]*/g, '<owner-url>');

export const WORDS = '  Synthetic owner review words.\r\n';

const OUTPUT_TAIL_LENGTH = 4_096;

export const roots: string[] = [];

const opened: { proc?: Bun.Subprocess; root: string }[] = [];

const printedBins: string[] = [];

export function registerCleanup(): void {
  afterEach(async () => {
    for (const { proc, root } of opened.splice(0)) {
      try {
        if (existsSync(root) && readWriterBinding(root) && pendingPublications(root).length === 0) {
          await cli(root, ['job', 'close', root]);
        }
      } finally {
        if (proc?.exitCode === null) proc.kill();
        await proc?.exited;
      }
    }
    for (const root of roots.splice(0)) {
      if (existsSync(root)) {
        rmSync(jobPrivateRoot(root), { recursive: true, force: true });
        rmSync(jobHostStateRoot(root), { recursive: true, force: true });
        rmSync(root, { recursive: true, force: true });
      }
    }
    for (const bin of printedBins.splice(0)) rmSync(bin, { recursive: true, force: true });
    testClock.reset();
  }, testTimeoutWithChild(60_000));
}

export const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;

export const write = (root: string, project: JsonObject): void => writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

export function copy(checkpoint: string, edit?: (project: JsonObject) => void): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "create-job-acts O'Brien-")));
  roots.push(root);
  const src = checkpoint === 'example-chain'
    ? join(import.meta.dir, '../../templates/example-chain')
    : join(import.meta.dir, '../../templates/example-chain/checkpoints', checkpoint);
  cpSync(src, root, { recursive: true });
  if (edit) {
    const project = read(root);
    edit(project);
    write(root, project);
  }
  return root;
}

export async function cli(root: string, args: string[], timeoutMs = TEST_CLI_CHILD_TIMEOUT_MS, setupOnly = false): Promise<{ stdout: string; stderr: string; exit: number }> {
  const before = jobHash(readFileSync(join(root, 'project.json')));
  const { code: exit, stdout, stderr } = setupOnly ? dispatchCli(args, root)
    : await runChild([process.execPath, ...jobRuntimeExecArgv(), ...clockedCli(), ...args], { cwd: root, timeoutMs });
  receipt({ command: ['rig-create', ...args.map(arg => scrub(arg, root))], exit, before, after: jobHash(readFileSync(join(root, 'project.json'))), stdout: scrub(stdout, root), stderr: scrub(stderr, root) });
  return { stdout, stderr, exit };
}

export async function open(root: string, options: string[] = [], printed?: string) {
  let env = process.env;
  if (printed) {
    const bin = realpathSync(mkdtempSync(join(tmpdir(), 'create-next-host-bin-')));
    printedBins.push(bin);
    writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec ' + [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli()].map(quote).join(' ') + ' "$@"\n', { mode: 0o700 });
    env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  }
  const cmd = printed ? ['sh', '-c', printed]
    : [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli(), 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...options];
  const started = performance.now();
  const proc = Bun.spawn(cmd, {
    env,
    cwd: root,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const opening: (typeof opened)[number] = { proc, root };
  opened.push(opening);
  const stderrAbort = new AbortController();
  let stderrTail = '';
  const stderrDone = proc.stderr.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream<string>({
    write(chunk) { stderrTail = (stderrTail + chunk).slice(-OUTPUT_TAIL_LENGTH); },
  }), { signal: stderrAbort.signal });
  // The stderr drain also runs after startup and can outlive this call.
  void stderrDone.catch(() => {});
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  const ready = /\njob: .*\n$/;
  let text = '';
  let missing: { exit: string | number; reaped: boolean } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        while (!ready.test(text)) {
          const chunk = await reader.read();
          if (chunk.done) {
            await Promise.all([proc.exited, stderrDone]);
            return;
          }
          text += decoder.decode(chunk.value, { stream: true });
        }
      })(),
      new Promise<void>(resolve => { timer = setTimeout(resolve, TEST_CLI_CHILD_TIMEOUT_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
    if (!ready.test(text)) {
      const exit = proc.exitCode ?? proc.signalCode;
      proc.kill('SIGKILL');
      // Descendants can hold the pipes open after the direct child exits.
      void reader.cancel().catch(() => {}).finally(() => reader.releaseLock());
      stderrAbort.abort();
      const grace = Promise.withResolvers<boolean>();
      const reapTimer = setTimeout(() => grace.resolve(false), 1_000);
      const reaped = await Promise.race([proc.exited.then(() => true, () => false), grace.promise]);
      clearTimeout(reapTimer);
      if (!reaped) proc.unref();
      opening.proc = undefined;
      missing = { exit: exit ?? proc.exitCode ?? proc.signalCode ?? 'pending', reaped };
    }
  }
  if (missing) {
    const reap = missing.reaped ? 'reaped' : 'reap grace expired after SIGKILL';
    throw new Error(`job open readiness missing after ${Math.round(performance.now() - started)}ms (exit=${missing.exit}, direct child=${reap}, stdin=ignore)\n`
      + `argv=${JSON.stringify(cmd)}\ncwd=${root}\nstdout tail:\n${text.slice(-OUTPUT_TAIL_LENGTH)}\nstderr tail:\n${stderrTail}`);
  }
  // Continue with the same reader: Response cannot wrap a disturbed stream.
  const remainingOutput = (async () => {
    let rest = '';
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) return rest + decoder.decode();
        rest += decoder.decode(chunk.value, { stream: true });
      }
    } finally { reader.releaseLock(); }
  })();
  const lines = text.trim().split('\n');
  receipt({ command: printed ? scrub(printed, root) : ['rig-create', 'job', 'open', '<synthetic>', '--reviewer', 'synthetic-owner', '--role', 'owner', ...options], serving: true, lines: lines.slice(1) });
  return { url: new URL(lines[0]!), lines: lines.slice(1), proc, remainingOutput };
}


export function expectExit0(result: { stdout: string; stderr: string; exit: number }): void {
  expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
}

export function snapshot(root: string): unknown {
  return readdirSync(root).sort().map(name => {
    const path = join(root, name); const stat = lstatSync(path);
    return [name, stat.mode, stat.mtimeMs, stat.isDirectory() ? snapshot(path) : jobHash(readFileSync(path))];
  });
}

export const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export async function executePrinted(root: string, command: string) {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-acts-bin-')));
  try {
    writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec ' + [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli()].map(quote).join(' ') + ' "$@"\n', { mode: 0o700 });
    const before = jobHash(readFileSync(join(root, 'project.json')));
    const { code: exit, stdout, stderr } = await runChild(['sh', '-c', command], {
      cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, timeoutMs: TEST_CLI_CHILD_TIMEOUT_MS,
    });
    receipt({ command: scrub(command, root), exit, before, after: jobHash(readFileSync(join(root, 'project.json'))), stdout: scrub(stdout, root), stderr: scrub(stderr, root) });
    expectExit0({ exit, stderr, stdout });
    return { stdout, stderr, exit };
  } finally { rmSync(bin, { recursive: true, force: true }); }
}

