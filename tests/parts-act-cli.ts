import { expect } from 'bun:test';
import { join } from 'node:path';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';

interface CliResult {
  args: string[];
  stdout: string;
  stderr: string;
  exit: number;
  signal: Bun.Subprocess['signalCode'];
  code: string | null;
}

function refusalCode(stderr: string): string | null {
  const match = /^rig-create: ([A-Z][A-Z0-9_]*): /m.exec(stderr);
  return match ? match[1]! : null;
}

export async function cli(root: string, args: string[]): Promise<CliResult> {
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, '../src/cli.ts'), ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { args, stdout, stderr, exit, signal: child.signalCode, code: refusalCode(stderr) };
}

export function expectCliOk(result: CliResult): CliResult {
  expect(result.stderr).toBe('');
  expect(result.code).toBeNull();
  expect(result.signal).toBeNull();
  expect({ args: result.args, exit: result.exit, signal: result.signal, stdout: result.stdout, stderr: result.stderr }).toEqual({
    args: result.args,
    exit: 0,
    signal: null,
    stdout: result.stdout,
    stderr: '',
  });
  expect(result.exit).toBe(0);
  return result;
}

export function expectCliRefused(result: CliResult, code: string, exit = 1): CliResult {
  expect({
    args: result.args,
    exit: result.exit,
    signal: result.signal,
    code: result.code,
    stderr: result.exit === exit && result.code === code ? `${code}:` : result.stderr || result.stdout,
  }).toEqual({
    args: result.args,
    exit,
    signal: null,
    code,
    stderr: `${code}:`,
  });
  expect(result.exit).toBe(exit);
  expect(result.stderr).toContain(`${code}:`);
  return result;
}
