/** A child that a signal ended has `exitCode: null`; create must report it as a failure, never as exit 0 (#1656). */
import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commandExitCode } from '../src/git-spawn.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { readReview } from '../src/review-read.ts';
import { clockedCli, tempDir } from './helpers.ts';

const spawn = (script: string) => Bun.spawnSync(['/bin/sh', '-c', script], { stdout: 'pipe', stderr: 'pipe' });

test('commandExitCode keeps numeric codes and maps a signal to 128 plus its number', () => {
  expect(commandExitCode(spawn('exit 0'))).toBe(0);
  expect(commandExitCode(spawn('exit 7'))).toBe(7);
  const killed = spawn('kill -TERM $$');
  expect(killed.exitCode).toBeNull();
  expect(killed.signalCode).toBe('SIGTERM');
  expect(commandExitCode(killed)).toBe(143);
  expect(commandExitCode({ exitCode: null, signalCode: 9 })).toBe(137);
  expect(commandExitCode({ exitCode: null })).toBe(1);
});

for (const [runtime, args] of [
  ['job-runtime.ts', ['job', 'close']],
  ['candidate-runtime.ts', ['candidate', 'close', '--question', 'q']],
] as const) {
  test(`${args.slice(0, 2).join(' ')} exits 143 when SIGTERM ends its runtime child`, () => {
    const dir = tempDir();
    const preload = join(dir, 'preload.ts');
    // Only the runtime child kills itself; the CLI process loads this file too.
    writeFileSync(preload, `if (process.argv[1]?.endsWith(${JSON.stringify(`/${runtime}`)})) process.kill(process.pid, 'SIGTERM');\n`);
    const result = Bun.spawnSync([process.execPath, ...jobRuntimeExecArgv(), ...clockedCli(), ...args], {
      cwd: dir, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, BUN_OPTIONS: `${process.env.BUN_OPTIONS ?? ''} --preload=${preload}` },
    });
    expect({ exit: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() })
      .toEqual({ exit: 143, stdout: '', stderr: '' });
  });
}

test('a Review CLI that a signal ended is refused and named', () => {
  const dir = tempDir();
  const review = join(dir, 'node_modules/@rig-c/review');
  mkdirSync(review, { recursive: true });
  writeFileSync(join(review, 'package.json'), JSON.stringify({ name: '@rig-c/review', version: '0.0.0', bin: { 'rig-review': 'cli.ts' } }));
  writeFileSync(join(review, 'cli.ts'), "process.kill(process.pid, 'SIGTERM');\n");
  expect(() => readReview(dir, 'manifest.json')).toThrow(expect.objectContaining({
    code: 'REVIEW_READ_INVALID',
    message: expect.stringContaining('could not run: process terminated by signal SIGTERM'),
  }));
});
