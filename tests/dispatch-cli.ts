import { main } from '../src/cli.ts';
import { testClock } from './clock.ts';
import type { Run } from './helpers.ts';

/** Run a synchronous CLI probe with captured streams and an isolated working directory. */
export function dispatchCli(args: string[], dir: string, now = testClock.now(), env?: Record<string, string>): Run {
  const previousDir = process.cwd();
  const writeStdout = process.stdout.write;
  const writeStderr = process.stderr.write;
  const previousEnv = env === undefined ? undefined : { ...process.env };
  const spawnSync = Bun.spawnSync;
  let stdout = '';
  let stderr = '';
  process.chdir(dir);
  try {
    if (env !== undefined) {
      for (const key of Object.keys(process.env)) {
        if (!Object.hasOwn(env, key)) delete process.env[key];
      }
      Object.assign(process.env, env);
      // Bun's native spawn inherits the startup environment when no env is passed.
      const call = spawnSync as (...options: unknown[]) => unknown;
      Bun.spawnSync = ((command: string[] | Record<string, unknown>, options?: Record<string, unknown>) => {
        if (Array.isArray(command)) {
          return call.call(Bun, command, { ...options, env: options?.env ?? process.env });
        }
        return call.call(Bun, { ...command, env: command.env ?? process.env });
      }) as typeof Bun.spawnSync;
    }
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
    if (previousEnv !== undefined) {
      Bun.spawnSync = spawnSync;
      for (const key of Object.keys(process.env)) {
        if (!Object.hasOwn(previousEnv, key)) delete process.env[key];
      }
      Object.assign(process.env, previousEnv);
    }
    process.chdir(previousDir);
  }
}
