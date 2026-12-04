import { main } from '../src/cli.ts';
import { testClock } from './clock.ts';
import type { Run } from './helpers.ts';

/** Run a synchronous CLI probe with captured streams and an isolated working directory. */
export function dispatchCli(args: string[], dir: string, now = testClock.now()): Run {
  const previousDir = process.cwd();
  const writeStdout = process.stdout.write;
  const writeStderr = process.stderr.write;
  let stdout = '';
  let stderr = '';
  process.chdir(dir);
  try {
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof writeStdout;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    }) as typeof writeStderr;
    return { code: main(args, now), stdout, stderr };
  } finally {
    process.stdout.write = writeStdout;
    process.stderr.write = writeStderr;
    process.chdir(previousDir);
  }
}
