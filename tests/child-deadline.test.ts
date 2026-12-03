import { expect, test } from 'bun:test';
import { realpathSync } from 'node:fs';
import { runChild, runChildSync, runChildSyncBytes } from './child-deadline.ts';

const cwd = realpathSync(import.meta.dir);
const timeoutMs = 1000;
const testTimeoutMs = 12_000;
const options = { cwd, timeoutMs };
const shell = (script: string) => ['/bin/sh', '-c', script];

const tailPlant = [
  'if IFS= read -r line; then exit 91; fi',
  'printf "old stdout\\n"; printf "old stderr\\n" >&2',
  'head -c 131072 /dev/zero | tr "\\000" x',
  'head -c 131072 /dev/zero | tr "\\000" y >&2',
  'printf "\\nstdout tail pid=%s\\n" "$$"; printf "\\nstderr tail\\n" >&2',
];

function checkDeadline(error: unknown, cmd: string[], elapsed: number): string {
  expect(error).toBeInstanceOf(Error);
  const message = (error as Error).message;
  const [diagnostic] = message.split('\n');
  expect(diagnostic).toMatch(/CHILD_DEADLINE_EXCEEDED after \d+ ms/);
  expect(message).toContain(`argv=${JSON.stringify(cmd)}`);
  expect(message).toContain(`cwd=${JSON.stringify(cwd)}`);
  expect(message).toContain('stdin=ignore (parent pipe open=false)');
  expect(message).toContain('direct child=reaped');
  expect(elapsed).toBeGreaterThanOrEqual(timeoutMs - 50);
  expect(elapsed).toBeLessThan(5000);
  return message;
}

async function captureFailure(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('The planted child should have exceeded its deadline');
}

for (const [name, run] of [['sync', runChildSync], ['async', runChild]] as const) {
  test(`${name} preserves exit codes, cwd, env, and both outputs with stdin at EOF`, async () => {
    const env = { ...process.env, CHILD_DEADLINE_MARKER: 'synthetic marker' };
    const cmd = shell(`if IFS= read -r line; then exit 91; fi
      printf '%s\\n' "$PWD"; printf '%s\\n' "$CHILD_DEADLINE_MARKER" >&2; exit 23`);
    expect(await run(cmd, { ...options, env })).toEqual({
      code: 23, stdout: `${cwd}\n`, stderr: 'synthetic marker\n',
    });
    expect(await run(shell('exit 0'), options)).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(await run(shell('kill -KILL "$$"'), options)).toEqual({ code: 137, stdout: '', stderr: '' });
  });

  test(`${name} kills and reaps a stalled child and reports both bounded output tails`, async () => {
    const cmd = shell([...tailPlant, "trap '' TERM; exec /bin/sleep 8"].join('\n'));
    const started = performance.now();
    const error = await captureFailure(() => run(cmd, options));
    const message = checkDeadline(error, cmd, performance.now() - started);
    const [, stdout, stderr] = message.split(/\n(?:stdout|stderr) tail \(up to 4096 bytes\):\n/);
    expect(stdout).toMatch(/^x+\nstdout tail pid=\d+\n$/);
    expect(stderr).toMatch(/^y+\nstderr tail\n$/);
    expect(stdout.length).toBe(4096);
    expect(stderr.length).toBe(4096);
    const pid = Number(/pid=(\d+)/.exec(stdout)?.[1]);
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
  }, testTimeoutMs);
}

test('sync byte API preserves NUL, invalid UTF-8, and BOM bytes', () => {
  const cmd = shell(`printf '\\357\\273\\277\\000\\377'; printf '\\200\\000' >&2; exit 17`);
  const stdout = Buffer.from([0xef, 0xbb, 0xbf, 0x00, 0xff]);
  const stderr = Buffer.from([0x80, 0x00]);
  expect(runChildSyncBytes(cmd, options)).toEqual({ code: 17, stdout, stderr });
  expect(runChildSync(cmd, options)).toEqual({
    code: 17, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8'),
  });
});

test('async deadline survives inherited pipes remaining open after the direct child exits', async () => {
  const cmd = shell('/bin/sleep 8 & printf "descendant=%s\\n" "$!"; printf "stderr pending\\n" >&2; exit 0');
  const started = performance.now();
  const error = await captureFailure(() => runChild(cmd, options));
  const pid = Number(/\ndescendant=(\d+)/.exec(String(error))?.[1]);
  try {
    const message = checkDeadline(error, cmd, performance.now() - started);
    expect(pid).toBeGreaterThan(0);
    expect(message).toContain('pending at deadline=stdout EOF, stderr EOF\n');
    expect(message).toContain('\nstderr pending\n');
  } finally {
    // This synthetic descendant holds the pipes open and has its own natural exit.
    if (pid > 0) process.kill(pid, 'SIGKILL');
  }
}, testTimeoutMs);

test('async readiness sends SIGTERM once and drains shutdown output', async () => {
  const cmd = [process.execPath, '-e', `
    process.on('SIGTERM', () => {
      process.stdout.write('ready again\\n');
      process.stderr.write('shutdown\\n');
      setTimeout(() => process.exit(17), 100);
    });
    process.stdout.write(Buffer.from([0xea]));
    setTimeout(() => process.stdout.write(Buffer.from([0xb0, 0x80, 0x0a])), 25);
    setTimeout(() => process.exit(90), 8000);
  `];
  const result = await runChild(cmd, { ...options, stopOnStdout: stdout => stdout.includes('가\n') });
  expect(result).toEqual({ code: 17, stdout: '가\nready again\n', stderr: 'shutdown\n' });
}, testTimeoutMs);

test('async readiness leaves the SIGKILL deadline active when SIGTERM is ignored', async () => {
  const cmd = [process.execPath, '-e', `
    process.on('SIGTERM', () => process.stderr.write('SIGTERM received\\n'));
    process.stdout.write('ready\\n');
    setTimeout(() => process.exit(90), 8000);
  `];
  const started = performance.now();
  const error = await captureFailure(() => runChild(cmd, {
    ...options, stopOnStdout: stdout => stdout.includes('ready\n'),
  }));
  const message = checkDeadline(error, cmd, performance.now() - started);
  expect(message).toContain('\nready\n');
  expect(message).toContain('\nSIGTERM received\n');
}, testTimeoutMs);
