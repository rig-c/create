import { open } from 'node:fs/promises';
import { constants } from 'node:os';

/** Copy bytes with backpressure from both the capture file and the live destination. */
async function tee(stream: ReadableStream<Uint8Array>, path: string, live: NodeJS.WriteStream): Promise<void> {
  const file = await open(path, 'w');
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let offset = 0;
      while (offset < value.byteLength) {
        const { bytesWritten } = await file.write(value, offset, value.byteLength - offset, null);
        if (bytesWritten === 0) throw new Error(`CI suite output capture stopped writing: ${path}`);
        offset += bytesWritten;
      }
      await new Promise<void>((resolve, reject) => {
        live.write(value, error => error ? reject(error) : resolve());
      });
    }
  } finally {
    reader.releaseLock();
    await file.close();
  }
}

const [stdoutPath, stderrPath, ...command] = process.argv.slice(2);
if (!stdoutPath || !stderrPath || !command.length) throw new Error('Usage: ci-suite-tee.ts <stdout> <stderr> <command> [args...]');

const { RIG_CREATE_CI_TEE_BUN_OPTIONS, ...env } = process.env;
const child = Bun.spawn(command, {
  stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  env: { ...env, BUN_OPTIONS: RIG_CREATE_CI_TEE_BUN_OPTIONS },
});
const isRunning = () => child.exitCode === null && child.signalCode === null;
const forward = (signal: NodeJS.Signals) => { if (isRunning()) child.kill(signal); };
const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const;
for (const signal of signals) process.on(signal, forward);

// Writable errors also emit an event. The write callback carries that error
// to the pump so a broken destination cannot interrupt the other stream's drain.
for (const output of [process.stdout, process.stderr]) output.on('error', () => {});
const stopOnWriteError = (error: unknown): never => {
  if (isRunning()) child.kill('SIGKILL');
  throw error;
};
try {
  const results = await Promise.allSettled([
    tee(child.stdout, stdoutPath, process.stdout).catch(stopOnWriteError),
    tee(child.stderr, stderrPath, process.stderr).catch(stopOnWriteError),
    child.exited,
  ]);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
} finally {
  for (const signal of signals) process.off(signal, forward);
}

const signal = child.signalCode;
if (signal === null) {
  process.exitCode = child.exitCode ?? 1;
} else {
  // Keep the signal visible to the synchronous leak guard after both streams drain.
  process.exitCode = 128 + (typeof signal === 'number' ? signal : constants.signals[signal]);
  process.kill(process.pid, signal);
}
