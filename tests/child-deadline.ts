import { constants } from 'node:os';

// The hosted mesh comment test completed in 28.67 s in the slowest green
// sample. Its 20 s child deadline cut off a later run under load.
export const TEST_CLI_CHILD_TIMEOUT_MS = 60_000;

/** Preserve the test's ordinary work allowance before a slow child and reap. */
export function testTimeoutWithChild(existingMs: number, childMs = TEST_CLI_CHILD_TIMEOUT_MS): number {
  return existingMs + childMs + 5_000;
}

type ChildOptions = {
  cwd: string;
  env?: Record<string, string | undefined>;
  timeoutMs: number;
};

type AsyncChildOptions = ChildOptions & {
  // Receives cumulative UTF-8 stdout until it requests a graceful stop.
  stopOnStdout?: (stdout: string) => boolean;
};

type ChildResult<T = string> = { code: number; stdout: T; stderr: T };

const stdio = { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' } as const;
const tailBytes = 4096;
const reapGraceMs = 1000;

function validateTimeout(timeoutMs: number) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError('timeoutMs must be an integer in [1, 2147483647]');
  }
}

function outputTail(chunks: Buffer[]): string {
  const tail: Buffer[] = [];
  let remaining = tailBytes;
  for (let i = chunks.length - 1; i >= 0 && remaining > 0; i--) {
    const chunk = chunks[i];
    const part = chunk.subarray(Math.max(0, chunk.length - remaining));
    tail.push(part);
    remaining -= part.length;
  }
  return Buffer.concat(tail.reverse()).toString('utf8');
}

function deadlineError(
  cmd: string[], { cwd, timeoutMs }: ChildOptions, started: number,
  stdout: Buffer[], stderr: Buffer[], reaped: boolean, pending?: readonly string[],
): Error {
  return new Error([
    `CHILD_DEADLINE_EXCEEDED after ${Math.round(performance.now() - started)} ms (deadline ${timeoutMs} ms)`,
    `argv=${JSON.stringify(cmd)}`,
    `cwd=${JSON.stringify(cwd)}`,
    'stdin=ignore (parent pipe open=false)',
    ...(pending ? [`pending at deadline=${pending.join(', ')}`] : []),
    `direct child=${reaped ? 'reaped' : 'reap grace expired after SIGKILL'}`,
    `stdout tail (up to ${tailBytes} bytes):\n${outputTail(stdout)}`,
    `stderr tail (up to ${tailBytes} bytes):\n${outputTail(stderr)}`,
  ].join('\n'));
}

export function runChildSyncBytes(cmd: string[], options: ChildOptions): ChildResult<Buffer> {
  const { cwd, env, timeoutMs } = options;
  validateTimeout(timeoutMs);
  const started = performance.now();
  const result = Bun.spawnSync(cmd, { cwd, env, ...stdio, timeout: timeoutMs, killSignal: 'SIGKILL' });
  if (result.exitedDueToTimeout) {
    throw deadlineError(cmd, options, started, [result.stdout], [result.stderr], true);
  }
  const signal = result.signalCode;
  const code = signal === undefined
    ? result.exitCode
    : 128 + (typeof signal === 'number' ? signal : constants.signals[signal]);
  return { code, stdout: result.stdout, stderr: result.stderr };
}

export function runChildSync(cmd: string[], options: ChildOptions): ChildResult {
  const { code, stdout, stderr } = runChildSyncBytes(cmd, options);
  return { code, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8') };
}

async function drain(
  reader: ReadableStreamDefaultReader<Uint8Array>, chunks: Buffer[], onText?: (text: string) => void,
): Promise<void> {
  const decoder = onText && new TextDecoder('utf-8', { ignoreBOM: true });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    if (decoder) onText(decoder.decode(value, { stream: true }));
  }
  if (decoder) onText(decoder.decode());
}

async function reap(child: Bun.Subprocess): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => resolve(false), reapGraceMs);
  try {
    const reaped = await Promise.race([child.exited.then(() => true, () => false), promise]);
    if (!reaped) child.unref();
    return reaped;
  } finally {
    clearTimeout(timer);
  }
}

export async function runChild(cmd: string[], options: AsyncChildOptions): Promise<ChildResult> {
  const { cwd, env, timeoutMs, stopOnStdout } = options;
  validateTimeout(timeoutMs);
  const started = performance.now();
  const child = Bun.spawn(cmd, { cwd, env, ...stdio });
  const stdout = child.stdout.getReader();
  const stderr = child.stderr.getReader();
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let observedStdout = '';
  let stopRequested = false;
  const observeStdout = stopOnStdout && ((text: string) => {
    if (stopRequested || text.length === 0) return;
    observedStdout += text;
    if (stopOnStdout(observedStdout)) {
      stopRequested = true;
      observedStdout = '';
      child.kill('SIGTERM');
    }
  });

  const { promise: deadline, resolve } = Promise.withResolvers<undefined>();
  const timer = setTimeout(resolve, timeoutMs - (performance.now() - started));
  const pending = new Set(['child exit', 'stdout EOF', 'stderr EOF']);
  const track = <T>(promise: Promise<T>, name: string) => promise.finally(() => { pending.delete(name); });
  let code: number | undefined;
  let reaped = false;
  let pendingAtDeadline: string[] = [];
  try {
    const completion = Promise.all([
      track(child.exited, 'child exit'),
      track(drain(stdout, stdoutChunks, observeStdout), 'stdout EOF'),
      track(drain(stderr, stderrChunks), 'stderr EOF'),
    ]).then(([exitCode]) => exitCode);
    code = await Promise.race([completion, deadline]);
  } finally {
    clearTimeout(timer);
    if (code === undefined) {
      pendingAtDeadline = [...pending];
      child.kill('SIGKILL');
      // A descendant can still own either writer after the direct child exits.
      // Cancel the reads without making pipe closure part of the reap wait.
      void stdout.cancel().catch(() => {});
      void stderr.cancel().catch(() => {});
      reaped = await reap(child);
    }
  }

  if (code === undefined) throw deadlineError(cmd, options, started, stdoutChunks, stderrChunks, reaped, pendingAtDeadline);
  return { code, stdout: Buffer.concat(stdoutChunks).toString('utf8'), stderr: Buffer.concat(stderrChunks).toString('utf8') };
}
