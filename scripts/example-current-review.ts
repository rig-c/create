import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { startJobHost, type JobHostOptions } from '@rig-c/review/job-host';
import { standingReviewSeed } from '../src/check-review-comments.ts';
import { main } from '../src/cli.ts';
import { closeCreateJob } from '../src/job-close.ts';
import { openCreateJob, openCurrentPublication, type JobOpenGitState } from '../src/job-host.ts';
import { JOB_BINDING_FILE, jobHostStateRoot, jobPrivateRoot, readAcknowledgedPublication } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';

type Publish = (output: 'rig' | 'direction', now: number) => Promise<void>;
const commandTimeout = 30_000;
const shutdownGrace = 2_000;
const directionSeed = (now: number) => ({ seed: 'rig-create.example-current.direction.v1', at: new Date(now).toISOString() });

function waitFor<T>(result: Promise<T>, timeout: number, signal?: AbortSignal): Promise<T | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  const { promise: deadline, resolve } = Promise.withResolvers<undefined>();
  const interrupt = () => resolve(undefined);
  const timer = setTimeout(interrupt, timeout);
  signal?.addEventListener('abort', interrupt, { once: true });
  return Promise.race([result, deadline]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', interrupt);
  });
}

function startJob(dir: string, now: number, args: string[], success: RegExp, closeOnEof = false) {
  const argv = [...jobRuntimeExecArgv(), import.meta.path, String(now), ...args];
  const options = { cwd: dir, detached: process.platform !== 'win32' };
  const child = closeOnEof
    ? spawn(process.execPath, argv, { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(process.execPath, argv, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
  let refusal: string | undefined;
  const { promise: ready, resolve: settleReady } = Promise.withResolvers<boolean>();
  // job open prints an owner URL with a capability. Consume both pipes, forwarding only fixed status or codes.
  createInterface({ input: child.stdout }).on('line', line => {
    if (success.test(line)) settleReady(true);
  });
  createInterface({ input: child.stderr }).on('line', line => {
    const code = /^(?:rig-create: )?([A-Z][A-Z0-9_]+):/.exec(line)?.[1];
    if (code !== undefined) {
      refusal = code;
      settleReady(false);
    }
  });
  child.once('error', () => { refusal = 'SUBPROCESS_START_FAILED'; });
  const exited = new Promise<number | null>(resolve => child.once('close', code => {
    settleReady(false);
    resolve(code);
  }));
  const send = (signal: 'SIGTERM' | 'SIGKILL') => {
    if (child.pid === undefined) return;
    try {
      // The CLI launches its own job runtime. Signal the group so the runtime is reaped even if the CLI is stuck.
      if (process.platform === 'win32') child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  };
  return {
    ready, exited,
    detail: () => refusal ? ` (${refusal})` : '',
    async stop() {
      child.stdin?.end();
      if (await waitFor(exited, shutdownGrace) !== undefined) return;
      send('SIGTERM');
      if (await waitFor(exited, shutdownGrace) !== undefined) return;
      send('SIGKILL');
      await exited;
    },
  };
}

export async function withExampleReviewJob(dir: string, run: (publish: Publish) => Promise<void>): Promise<void> {
  const commands: ReturnType<typeof startJob>[] = [];
  const interrupt = new AbortController();
  const onSignal = () => interrupt.abort(new Error('live current example interrupted'));
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  let lastClock: number | undefined;
  const publish: Publish = async (output, now) => {
    interrupt.signal.throwIfAborted();
    lastClock = now;
    const job = startJob(dir, now, ['job', 'open', dir, '--current', output, '--reviewer', 'owner', '--role', 'owner'],
      new RegExp(`^job: current ${output} published \\(publication [A-Za-z0-9._-]+\\)$`));
    commands.push(job);
    const ready = await waitFor(job.ready, commandTimeout, interrupt.signal);
    interrupt.signal.throwIfAborted();
    if (!ready) throw new Error(`job open --current ${output} ${ready === undefined ? 'timed out' : 'failed before acknowledgment'}${job.detail()}`);
  };
  const close = async () => {
    try {
      if (lastClock === undefined || !existsSync(join(dir, JOB_BINDING_FILE))) return;
      const job = startJob(dir, lastClock, ['job', 'close', dir, '--retire-refused'], /^job: closed$/);
      commands.push(job);
      const code = await waitFor(job.exited, commandTimeout);
      if (code !== 0 || !(await job.ready)) {
        throw new Error(`job close ${code === undefined ? 'timed out' : 'did not close the Review job'}${job.detail()}`);
      }
    } finally {
      await Promise.all(commands.map(job => job.stop()));
    }
  };
  try {
    try {
      await run(publish);
    } catch (error) {
      try { await close(); }
      catch (closeError) { throw new AggregateError([error, closeError], 'live current example and Review cleanup failed'); }
      throw error;
    }
    await close();
    interrupt.signal.throwIfAborted();
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

/** Publish from the generator's clock while keeping the listener and receipts private. */
export async function withSeededExampleDirection(dir: string, now: number, accept: () => void | Promise<void>): Promise<void> {
  // The acceptance writer synchronously reads Review. Serve the seeded publication
  // in a child so the listener can answer while the generator advances.
  const job = startJob(dir, now, ['--serve-seeded-direction', dir], /^seeded direction ready$/, true);
  const ready = await waitFor(job.ready, commandTimeout);
  try {
    if (ready !== true) throw new Error(`seeded direction publication failed${job.detail()}`);
    await standingReviewSeed.run(directionSeed(now), accept);
  } finally {
    await job.stop();
  }
  if (await job.exited !== 0) throw new Error(`seeded direction host did not close cleanly${job.detail()}`);
}

async function serveSeededExampleDirection(dir: string, now: number): Promise<void> {
  const bindingPath = join(dir, JOB_BINDING_FILE);
  const privateRoot = jobPrivateRoot(dir);
  const stateRoot = jobHostStateRoot(dir);
  if ([bindingPath, privateRoot, stateRoot].some(path => existsSync(path))) {
    throw new Error('seeded example publication requires a fresh job');
  }
  const seeded = directionSeed(now);
  const startHost = (options: JobHostOptions) => startJobHost({ ...options, seeded });
  const git: JobOpenGitState = { current: 'direction', privateBindingOnly: true };
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  try {
    host = await openCreateJob(dir, { id: 'owner', role: 'owner' }, now, startHost, false, git);
    await openCurrentPublication(dir, host, 'direction', now, git, startHost);
    const publication = host.session.status().publication;
    if (publication?.seeded !== true || publication.publishedAt !== seeded.at
      || readAcknowledgedPublication(dir, host.session.jobId, publication.publicationId)?.seeded !== true) {
      throw new Error('the example direction did not retain Review’s seeded acknowledgment');
    }
    console.log('seeded direction ready');
    for await (const _chunk of process.stdin) { /* Wait for the parent to close its pipe. */ }
    await closeCreateJob(dir, startHost, false, undefined, now);
  } finally {
    host?.stop();
    rmSync(bindingPath, { force: true });
    rmSync(privateRoot, { recursive: true, force: true });
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  // Use the public CLI dispatcher with the same clock as the generator's other writers.
  const now = Number(process.argv[2]);
  if (process.argv[3] === '--serve-seeded-direction') await serveSeededExampleDirection(process.argv[4]!, now);
  else process.exitCode = main(process.argv.slice(3), now);
}
