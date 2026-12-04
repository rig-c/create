import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const teeRunner = join(import.meta.dir, '../scripts/ci-suite-tee.ts');
const suiteRunner = join(import.meta.dir, '../scripts/ci-suite.ts');

async function readStream(stream: ReadableStream<Uint8Array>, marker: Buffer, ready: () => void): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      chunks.push(value);
      if (size < marker.length && size + value.byteLength >= marker.length) {
        expect(Buffer.concat(chunks).subarray(0, marker.length).equals(marker)).toBe(true);
        ready();
      }
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

test.each(['exit', 'signal'] as const)('the tee delivers both streams before a failing child can %s and preserves every byte', async ending => {
  const dir = mkdtempSync(join(tmpdir(), 'create-ci-tee-control-'));
  const stdoutPath = join(dir, 'stdout');
  const stderrPath = join(dir, 'stderr');
  const ack = join(dir, 'continue');
  const stdoutMarker = Buffer.from('stdout ready\n');
  const stderrMarker = Buffer.from('stderr ready\n');
  const tail = Buffer.concat([Buffer.alloc(256 * 1024, 255), Buffer.from([0, 128, 13, 10])]);
  const child = Bun.spawn([process.execPath, '--no-env-file', teeRunner, stdoutPath, stderrPath, process.execPath, '-e', `
    import { existsSync, writeSync } from 'node:fs';
    const data = Buffer.concat([Buffer.alloc(256 * 1024, 255), Buffer.from([0, 128, 13, 10])]);
    writeSync(1, 'stdout ready\\n');
    writeSync(2, 'stderr ready\\n');
    const deadline = performance.now() + 6000;
    while (!existsSync(${JSON.stringify(ack)})) {
      if (performance.now() >= deadline) throw new Error('parent did not acknowledge both live streams');
      await Bun.sleep(10);
    }
    const write = (stream) => new Promise((resolve, reject) => {
      stream.write(data, error => error ? reject(error) : resolve());
    });
    await Promise.all([write(process.stdout), write(process.stderr)]);
    if (${JSON.stringify(ending)} === 'signal') process.kill(process.pid, 'SIGKILL');
    else process.exitCode = 23;
  `], {
    cwd: dir,
    env: { ...process.env, BUN_OPTIONS: undefined, RIG_CREATE_CI_TEE_BUN_OPTIONS: undefined },
    stdout: 'pipe', stderr: 'pipe', timeout: 12_000,
  });

  let ready = 0;
  const acknowledge = () => {
    if (++ready !== 2) return;
    writeFileSync(ack, 'continue\n');
  };
  try {
    const [stdout, stderr, exit] = await Promise.all([
      readStream(child.stdout, stdoutMarker, acknowledge), readStream(child.stderr, stderrMarker, acknowledge), child.exited,
    ]);
    expect(stdout).toEqual(Buffer.concat([stdoutMarker, tail]));
    expect(stderr).toEqual(Buffer.concat([stderrMarker, tail]));
    expect(readFileSync(stdoutPath).equals(stdout)).toBe(true);
    expect(readFileSync(stderrPath).equals(stderr)).toBe(true);
    if (ending === 'exit') expect(exit).toBe(23);
    else expect(child.signalCode === 'SIGKILL' || child.signalCode === 9).toBe(true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await child.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);

test('the suite parses streamed coverage after JUnit and preloads finish, and returns test failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-ci-tee-suite-'));
  try {
    const testFile = 'probe.test.ts';
    const preload = join(dir, 'child-preload.ts');
    const trace = join(dir, 'preload-trace');
    const resultPath = join(dir, 'result.json');
    writeFileSync(preload, `
      import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(trace)}, 'preload\\n');
      process.env.RIG_CREATE_TEST_TEE_PRELOADED = '1';
    `);
    writeFileSync(join(dir, testFile), `
      import { expect, test } from 'bun:test';
      console.log('suite stdout marker');
      console.error('suite stderr marker');
      test('census probe', () => {
        expect(process.env.RIG_CREATE_SOURCE_CI).toBe('1');
        expect(process.env.RIG_CREATE_NETWORK).toBe('1');
        expect(process.env.RIG_CREATE_TEST_TEE_PRELOADED).toBe('1');
        expect(process.env.RIG_CREATE_TEST_TEE_FAIL).toBe('0');
      });
      test.skip('deliberate inner skip', () => {});
    `);
    const shard = { id: 1, files: [testFile], estimatedMs: 0, receiptPath: join(dir, 'suite.json') };
    const run = (fail: boolean) => Bun.spawnSync([process.execPath, '--no-env-file', '-e', `
      import { runCiSuite } from ${JSON.stringify(suiteRunner)};
      const result = runCiSuite(${JSON.stringify(dir)}, 'source', {
        BUN_OPTIONS: ${JSON.stringify(`--preload=${preload}`)}, RIG_CREATE_TEST_TEE_FAIL: ${fail ? "'1'" : "'0'"},
      }, ${JSON.stringify(shard)});
      await Bun.write(${JSON.stringify(resultPath)}, JSON.stringify(result));
      process.exitCode = result.exitCode;
    `], {
      cwd: dir, stdout: 'pipe', stderr: 'pipe', timeout: 10_000,
      env: { ...process.env, BUN_OPTIONS: undefined, GITHUB_STEP_SUMMARY: undefined, NO_COLOR: '1', FORCE_COLOR: undefined },
    });

    // Keep nested output (including its skip line) out of the outer suite's coverage parser.
    const clean = run(false);
    expect(clean.exitCode).toBe(0);
    expect(clean.stdout.toString().match(/^suite stdout marker$/gm)).toEqual(['suite stdout marker']);
    expect(clean.stderr.toString().match(/^suite stderr marker$/gm)).toEqual(['suite stderr marker']);
    expect(clean.stdout.toString()).not.toContain('suite stderr marker');
    expect(clean.stderr.toString()).not.toContain('suite stdout marker');
    expect(readFileSync(trace, 'utf8')).toBe('preload\n');
    expect(JSON.parse(readFileSync(resultPath, 'utf8'))).toEqual({
      exitCode: 0, coverage: { registered: [], passed: ['census probe'], skipped: ['deliberate inner skip'] },
    });

    const failed = run(true);
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr.toString()).toContain('(fail) census probe');
    expect(JSON.parse(readFileSync(resultPath, 'utf8'))).toEqual({ exitCode: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 25_000);
