import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countMatchingTmpEntries, runTmpLeakCheck } from '../scripts/tmp-leak-check.ts';
import { KEEP_TMP_ENV, tempDir } from './helpers.ts';

test('tempDir removes folders after each test, including after failure, unless KEEP_TMP_ENV is set', () => {
  const isolatedTmp = realpathSync(mkdtempSync(join(tmpdir(), 'tmp-leak-control-')));
  try {
    const childFile = join(isolatedTmp, 'sample.test.ts');
    writeFileSync(
      childFile,
      [
        "import { describe, expect, test } from 'bun:test';",
        "import { existsSync } from 'node:fs';",
        `import { tempDir } from ${JSON.stringify(join(import.meta.dir, 'helpers.ts'))};`,
        "describe('suite scope', () => {",
        "  const suiteDir = tempDir('rig-create-test-', { scope: 'suite' });",
        "  test('passing test creates tempDir', () => {",
        '    const dir = tempDir();',
        '    expect(dir.length).toBeGreaterThan(0);',
        '    expect(existsSync(suiteDir)).toBe(true);',
        '  });',
        "  test('failing test creates tempDir and still sees suite-scoped tempDir', () => {",
        '    const dir = tempDir();',
        '    expect(dir.length).toBeGreaterThan(0);',
        '    expect(existsSync(suiteDir)).toBe(true);',
        '    if (process.env.PLANT_TEST_FAILURE === "1") throw new Error("planted failure");',
        '  });',
        '});',
      ].join('\n'),
    );

    const clean = runTmpLeakCheck([process.execPath, 'test', childFile], {
      tmpParent: isolatedTmp,
      env: { [KEEP_TMP_ENV]: undefined, PLANT_TEST_FAILURE: undefined },
    });
    expect(clean.exitCode).toBe(0);
    expect(clean.before).toBe(1);
    expect(clean.after).toBe(clean.before);
    expect(clean.leaked).toEqual([]);

    const failed = runTmpLeakCheck([process.execPath, 'test', childFile], {
      tmpParent: isolatedTmp,
      env: { [KEEP_TMP_ENV]: undefined, PLANT_TEST_FAILURE: '1' },
    });
    expect(failed.exitCode).not.toBe(0);
    expect(failed.after).toBe(failed.before);
    expect(failed.leaked).toEqual([]);
    expect(countMatchingTmpEntries(isolatedTmp)).toBe(0);

    const cleanEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && key !== KEEP_TMP_ENV && key !== 'PLANT_TEST_FAILURE') cleanEnv[key] = value;
    }
    const keptProc = Bun.spawnSync([process.execPath, 'test', childFile], {
      env: { ...cleanEnv, TMPDIR: isolatedTmp, TMP: isolatedTmp, TEMP: isolatedTmp, [KEEP_TMP_ENV]: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(keptProc.exitCode).toBe(0);
    const stdout = keptProc.stdout.toString();
    expect(stdout).toContain(`${KEEP_TMP_ENV}: keeping `);
    expect(countMatchingTmpEntries(isolatedTmp)).toBe(3);

    // Planted leak: runTmpLeakCheck exits 1 even if the command exits 0.
    const leakCheck = runTmpLeakCheck(
      [process.execPath, '-e', 'import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; mkdtempSync(join(tmpdir(), "rig-create-test-"));'],
      { tmpParent: isolatedTmp, env: { [KEEP_TMP_ENV]: undefined } },
    );
    expect(leakCheck.exitCode).toBe(1);
    expect(leakCheck.after).toBe(leakCheck.before + 1);
  } finally {
    rmSync(isolatedTmp, { recursive: true, force: true });
  }
}, 20_000);

test('tempDir tracks current test folder for cleanup', () => {
  const dir = tempDir();
  expect(existsSync(dir)).toBe(true);
});

test('tmp leak check finds non-test prefixes and preserves a failing child exit', () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'tmp-leak-control-')));
  try {
    const external = join(parent, 'rig-create-external');
    mkdirSync(external);
    const child = [
      'import assert from "node:assert/strict";',
      'import { mkdirSync, realpathSync } from "node:fs";',
      'import { tmpdir } from "node:os";',
      'import { dirname, join } from "node:path";',
      'const dir = tmpdir();',
      'assert.equal(dir, realpathSync(dir));',
      'assert.equal(dirname(dir), process.env.TEST_TMP_PARENT);',
      'assert.notEqual(dir, process.env.EXTERNAL_TMP);',
      'for (const key of ["TMPDIR", "TMP", "TEMP"]) assert.equal(process.env[key], dir);',
      'mkdirSync(join(dir, "rig-create-package-leak"));',
      'process.exit(Number(process.env.PLANT_EXIT));',
    ].join('\n');
    for (const childExit of [0, 23]) {
      const result = runTmpLeakCheck([process.execPath, '-e', child], {
        tmpParent: parent,
        env: {
          TMPDIR: external, TMP: external, TEMP: external, [KEEP_TMP_ENV]: undefined,
          TEST_TMP_PARENT: parent, EXTERNAL_TMP: external, PLANT_EXIT: String(childExit),
        },
      });
      expect(result.exitCode).toBe(childExit || 1);
      expect(result.after).toBe(result.before + 1);
      expect(result.leaked).toEqual(['rig-create-package-leak']);
      expect(readdirSync(parent)).toEqual(['rig-create-external']);
    }
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test('tmp leak check catches an equal-count swap against the managed Review namespace', () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'tmp-leak-control-')));
  try {
    const child = [
      'import assert from "node:assert/strict";',
      'import { rmdirSync, statSync, writeFileSync } from "node:fs";',
      'import { tmpdir } from "node:os";',
      'import { dirname, join } from "node:path";',
      `import { jobHostStateRoot } from ${JSON.stringify(join(import.meta.dir, '../src/job-outbox.ts'))};`,
      'const namespace = dirname(jobHostStateRoot(tmpdir()));',
      'if (process.getuid) assert.equal(statSync(namespace).mode & 0o777, 0o700);',
      'rmdirSync(namespace);',
      'writeFileSync(join(tmpdir(), "rig-create-swapped"), "");',
    ].join('\n');
    const result = runTmpLeakCheck([process.execPath, '-e', child], {
      tmpParent: parent,
      env: { [KEEP_TMP_ENV]: 'true' },
    });
    expect(result.before).toBe(1);
    expect(result.after).toBe(result.before);
    expect(result.leaked).toEqual(['rig-create-swapped']);
    expect(result.exitCode).toBe(1);
    const [kept] = readdirSync(parent);
    expect(readdirSync(parent)).toHaveLength(1);
    expect(readdirSync(join(parent, kept!))).toEqual(['rig-create-swapped']);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
