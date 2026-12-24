import { spawnSync, type SpawnSyncReturns, type StdioOptions } from 'node:child_process';
import { constants } from 'node:os';

/** Single shared output buffer ceiling across synchronous Git and CLI spawns (256 MiB). */
export const SPAWN_MAX_BUFFER = 256 * 1024 * 1024;

export interface GitSpawnOptionsBase {
  readonly cwd: string;
  readonly input?: string | NodeJS.ArrayBufferView;
  readonly env?: NodeJS.ProcessEnv;
  readonly literalPathspecs?: boolean;
  readonly optionalLocks?: boolean;
  readonly replaceObjects?: boolean;
  readonly stdio?: StdioOptions;
  readonly maxBuffer?: number;
}

export interface GitSpawnStringOptions extends GitSpawnOptionsBase {
  readonly encoding: BufferEncoding;
}

export interface GitSpawnBufferOptions extends GitSpawnOptionsBase {
  readonly encoding?: undefined;
}

export function spawnGitSync(args: readonly string[], options: GitSpawnStringOptions): SpawnSyncReturns<string>;
export function spawnGitSync(args: readonly string[], options: GitSpawnBufferOptions): SpawnSyncReturns<Buffer>;
export function spawnGitSync(
  args: readonly string[],
  options: GitSpawnStringOptions | GitSpawnBufferOptions,
): SpawnSyncReturns<string> | SpawnSyncReturns<Buffer> {
  const prefix: string[] = [];
  if (options.replaceObjects === false) prefix.push('--no-replace-objects');
  if (options.optionalLocks === false) prefix.push('--no-optional-locks');
  if (options.literalPathspecs !== false) prefix.push('--literal-pathspecs');
  const common = {
    cwd: options.cwd,
    maxBuffer: options.maxBuffer ?? SPAWN_MAX_BUFFER,
    ...(options.input !== undefined ? { input: options.input } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.stdio ? { stdio: options.stdio } : {}),
  };
  if (options.encoding) {
    return spawnSync('git', [...prefix, ...args], { ...common, encoding: options.encoding });
  }
  return spawnSync('git', [...prefix, ...args], common);
}

/** Describe a spawn-level failure (`error` set or `status === null`), or `undefined` when Git exited with a numeric code. */
export function gitSpawnError(
  result: Pick<SpawnSyncReturns<string | Buffer>, 'status' | 'signal' | 'error' | 'stderr'>,
): string | undefined {
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    return code && !result.error.message.includes(code)
      ? `${result.error.message} (${code})`
      : result.error.message;
  }
  if (result.status === null) {
    const stderr = typeof result.stderr === 'string'
      ? result.stderr.trim()
      : result.stderr?.toString('utf8').trim();
    return stderr || (result.signal ? `git terminated by signal ${result.signal}` : 'git exited without a status');
  }
  return undefined;
}

export interface CommandSpawnOptions {
  readonly cwd?: string;
  readonly stdin?: Buffer;
  readonly env?: Record<string, string | undefined>;
  readonly timeout?: number;
  readonly maxBuffer?: number;
}

/** Sibling helper for non-Git synchronous child commands whose piped output is parsed. */
export function spawnCommandSync(
  cmd: string[],
  options: CommandSpawnOptions = {},
): ReturnType<typeof Bun.spawnSync<'pipe', 'pipe'>> {
  return Bun.spawnSync(cmd, {
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
    stdout: 'pipe',
    stderr: 'pipe',
    maxBuffer: options.maxBuffer ?? SPAWN_MAX_BUFFER,
  });
}

export function commandSpawnError(
  result: Pick<ReturnType<typeof Bun.spawnSync<'pipe', 'pipe'>>, 'exitCode' | 'signalCode' | 'stderr'>,
): string | undefined {
  if (result.exitCode === null) {
    const stderr = result.stderr.toString('utf8').trim();
    return stderr || (result.signalCode ? `process terminated by signal ${result.signalCode}` : 'process exited without a status');
  }
  return undefined;
}

/** The exit code to report for a synchronous child: 128 plus the signal number when a signal ended it, as `Subprocess.exited` gives. */
export function commandExitCode(
  result: { readonly exitCode: number | null; readonly signalCode?: NodeJS.Signals | number },
): number {
  if (result.exitCode !== null) return result.exitCode;
  const signal = result.signalCode;
  if (signal === undefined) return 1;
  return 128 + (typeof signal === 'number' ? signal : constants.signals[signal]);
}
