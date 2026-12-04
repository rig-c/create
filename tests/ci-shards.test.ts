import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  CONTROL_FILES, CONTROL_SHARD, discoverTestFiles, junitSuiteFiles, planShards, readShardPlan,
  requireExactFiles, SHARD_COUNT, type CiMode,
} from '../scripts/ci-shards.ts';
import { readRequiredSourceTests, verifyCiShards } from '../scripts/ci-suite.ts';
import { consumerCases } from '../scripts/consumer-ci.ts';

const root = resolve(import.meta.dir, '..');

function withScratch(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'create-shard-control-'));
  try {
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function write(root: string, file: string, contents: string): void {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

test('weighted plans partition the current Bun file inventory deterministically and pin both controls', () => {
  const files = discoverTestFiles(root);
  for (const mode of ['source', 'registry'] as const) {
    const plan = readShardPlan(root, mode);
    expect(plan.flatMap(shard => shard.files).sort()).toEqual(files);
    expect(plan[CONTROL_SHARD - 1]?.files).toEqual(expect.arrayContaining([...CONTROL_FILES]));
    expect(plan).toHaveLength(SHARD_COUNT);
  }

  const newFiles = ['z.test.ts', 'a.test.ts', 'nested/b_spec.js', 'c.test.ts', 'd.test.ts'];
  const inventory = [...CONTROL_FILES, ...newFiles];
  const weights = { 'a.test.ts': 3000, 'z.test.ts': 5000 };
  const plan = planShards(inventory, weights);
  expect(planShards([...inventory].reverse(), weights)).toEqual(plan);
  expect(plan.flatMap(shard => shard.files).sort()).toEqual(inventory.sort());
  expect(plan.some(shard => shard.estimatedMs === 5000 && shard.files.includes('z.test.ts'))).toBe(true);
  expect(() => planShards([...CONTROL_FILES, ...newFiles.slice(0, -1)], weights)).toThrow('CI shard 6 is empty');
  expect(() => planShards([...inventory, 'a.test.ts'], weights)).toThrow('duplicate files');
  expect(() => planShards(newFiles, weights)).toThrow('CI control file missing');
});

test('the Bun JUnit census counts repeated describe file paths once and still requires exact files', () => {
  const runRecord = 'tests/run-record.test.ts';
  const signoff = 'tests/signoff.test.ts';
  // Bun 1.4.5 gives both file-level and nested describe suites a file attribute.
  // Place a second file's suite between observations of the first path.
  const report = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" assertions="3" failures="0" skipped="0" time="0.03">
  <testsuite name="${runRecord}" file="${runRecord}" tests="1" assertions="1" failures="0" skipped="0" time="0.01" hostname="ci">
    <testsuite name="assembly records" file="${runRecord}" line="3" tests="1" assertions="1" failures="0" skipped="0" time="0.01" hostname="ci">
      <testcase name="records an input" classname="assembly records" file="${runRecord}" line="4" assertions="1" />
    </testsuite>
  </testsuite>
  <testsuite name="${signoff}" file="${signoff}" tests="1" assertions="1" failures="0" skipped="0" time="0.01" hostname="ci">
    <testcase name="records a signoff" classname="" file="${signoff}" line="9" assertions="1" />
  </testsuite>
  <testsuite name="${runRecord}" file="${runRecord}" tests="1" assertions="1" failures="0" skipped="0" time="0.01" hostname="ci">
    <testsuite name="record verification" file="${runRecord}" line="12" tests="1" assertions="1" failures="0" skipped="0" time="0.01" hostname="ci">
      <testcase name="verifies a record" classname="record verification" file="${runRecord}" line="13" assertions="1" />
    </testsuite>
  </testsuite>
</testsuites>`;
  const observed = junitSuiteFiles(report);
  expect(observed).toEqual([runRecord, signoff]);
  expect(() => requireExactFiles([runRecord, signoff], observed, 'file census')).not.toThrow();
  expect(() => requireExactFiles(['tests/missing.test.ts', runRecord, signoff], observed, 'file census')).toThrow('file census');
  expect(() => requireExactFiles([runRecord], observed, 'file census')).toThrow('file census');
});

test('Bun receives exact paths, reports a skipped-only file and runs inside the existing TMP leak guard', () => withScratch(dir => {
  const shard = {
    id: 1, files: ['nested/assigned.test.ts', 'nested/skipped_spec.ts'], estimatedMs: 0,
    receiptPath: join(dir, 'suite.json'),
  };
  write(dir, shard.files[0]!, 'import {test} from "bun:test"; test("assigned", () => {});');
  write(dir, shard.files[1]!, 'import {test} from "bun:test"; test.skip("deliberately skipped", () => {});');
  for (const file of ['copy/nested/assigned.test.ts', '.hidden/nested/ignored.test.ts', 'node_modules/x/ignored.test.ts']) {
    write(dir, file, 'throw new Error("unassigned file ran");');
  }
  write(dir, '.visible.test.ts', 'throw new Error("unassigned dotfile ran");');
  expect(discoverTestFiles(dir)).toEqual(['.visible.test.ts', 'copy/nested/assigned.test.ts', ...shard.files]);

  // Capture nested Bun output so the outer source suite's skip census only
  // sees its own skipped cases.
  const resultPath = join(dir, 'result.json');
  const run = (files = shard.files) => Bun.spawnSync([process.execPath, '-e', `
    import {runCiSuite} from ${JSON.stringify(join(root, 'scripts/ci-suite.ts'))};
    const result = runCiSuite(${JSON.stringify(dir)}, 'registry', {}, ${JSON.stringify({ ...shard, files })});
    await Bun.write(${JSON.stringify(resultPath)}, JSON.stringify(result));
    process.exitCode = result.exitCode;
  `], { cwd: dir, env: { ...process.env, GITHUB_STEP_SUMMARY: undefined }, stdout: 'pipe', stderr: 'pipe' });
  const clean = run();
  expect(clean.exitCode).toBe(0);
  expect(JSON.parse(readFileSync(resultPath, 'utf8'))).toEqual({
    exitCode: 0, coverage: { registered: [], passed: ['assigned'], skipped: ['deliberately skipped'] },
  });
  const duplicate = run([shard.files[0]!, shard.files[0]!]);
  expect(duplicate.exitCode).toBe(1);
  expect(duplicate.stderr.toString()).toContain('file census');

  write(dir, shard.files[0]!, `
    import {test} from 'bun:test';
    import {mkdirSync} from 'node:fs';
    import {tmpdir} from 'node:os';
    import {join} from 'node:path';
    test('planted leak on a shard', () => mkdirSync(join(tmpdir(), 'rig-create-planted-leak')));
  `);
  const leak = run();
  expect(leak.exitCode).toBe(1);
  expect(leak.stderr.toString()).toContain('TMP_LEAK_CHECK');
  expect(JSON.parse(readFileSync(resultPath, 'utf8'))).toEqual({ exitCode: 1 });
}));

test('receipt verification joins consumer and child coverage and rejects incomplete or misplaced evidence', () => withScratch(dir => {
  const required = readRequiredSourceTests(root).filter(entry => CONTROL_FILES.some(file => file === entry.file));
  write(dir, 'scripts/source-ci-tests.json', JSON.stringify(required));
  const entries = readRequiredSourceTests(dir);
  const files = new Set([
    ...CONTROL_FILES, ...entries.map(entry => entry.file), ...consumerCases.map(entry => entry.file),
    'tests/receipt-other-a.test.ts', 'tests/receipt-other-b.test.ts',
  ]);
  for (const file of files) write(dir, file, '');
  write(dir, 'scripts/ci-shard-timings.json', '{}');

  for (const mode of ['source', 'registry'] as const satisfies readonly CiMode[]) {
    const reports = readShardPlan(dir, mode).map((shard, index) => {
      const registered = consumerCases.filter(entry => shard.files.includes(entry.file));
      const passed = registered.map(entry => entry.displayName);
      return {
        ...shard, mode, registered,
        passed: mode === 'source'
          ? entries.filter(entry => shard.files.includes(entry.file)).map(entry => entry.displayName ?? entry.name)
          : passed,
        skipped: mode === 'source' ? passed : [],
        children: { fetch: Number(index === 0), cli: Number(index === 1) },
      };
    });
    const receipt = (id: number) => `${mode}-ci-shard-${id}/suite.json`;
    const save = (report: (typeof reports)[number]) => write(dir, receipt(report.id), JSON.stringify(report));

    reports.slice(1).forEach(save);
    expect(() => verifyCiShards(dir, mode, dir)).toThrow(receipt(1));
    const first = reports[0]!;
    save({ ...first, files: first.files.slice(1) });
    expect(() => verifyCiShards(dir, mode, dir)).toThrow('CI shard receipt');
    save({ ...first, files: [...first.files, first.files[0]!] });
    expect(() => verifyCiShards(dir, mode, dir)).toThrow('CI shard receipt');
    save(first);
    expect(() => verifyCiShards(dir, mode, dir)).not.toThrow();

    if (mode === 'source') {
      const exact = required[0]!.displayName ?? required[0]!.name;
      save({ ...first, passed: first.passed.filter(name => name !== exact) });
      save({ ...reports[1]!, passed: [...reports[1]!.passed, exact] });
      expect(() => verifyCiShards(dir, mode, dir)).toThrow(`exact name: ${exact}`);
      save(first);
      save({ ...reports[1]!, children: { fetch: 0, cli: 0 } });
      expect(() => verifyCiShards(dir, mode, dir)).toThrow('no actual review-cli child process');
    } else {
      const producer = reports.find(report => report.registered.length > 0)!;
      save({ ...producer, passed: [] });
      expect(() => verifyCiShards(dir, mode, dir)).toThrow('registry check did not execute and pass');
    }
  }
}));

test('the two workflow matrices match the planner and the single source-linked check fails on non-success', () => {
  type WorkflowJob = {
    name: string;
    needs: string;
    if: string;
    steps: { if?: string; run?: string }[];
    strategy: { matrix: { shard: number[] }; 'fail-fast': boolean };
  };
  expect(SHARD_COUNT).toBe(6);
  for (const [file, mode, gate] of [
    ['ci.yml', 'source', 'source-linked'],
    ['registry-check.yml', 'registry', 'check'],
  ]) {
    const yaml = readFileSync(join(root, '.github', 'workflows', file!), 'utf8');
    const { jobs } = Bun.YAML.parse(yaml) as { jobs: Record<string, WorkflowJob> };
    const shardJob = `${mode}-shards`;
    expect(jobs[shardJob]!.strategy).toEqual({
      'fail-fast': false, matrix: { shard: Array.from({ length: SHARD_COUNT }, (_, index) => index + 1) },
    });
    const verdict = jobs[gate!]!;
    expect(verdict.name).toBe(gate);
    expect(verdict.needs).toBe(shardJob);
    expect(verdict.if).toContain('always()');
    expect(verdict.steps[0]?.if).toBe(`\${{ always() && (cancelled() || needs.${shardJob}.result != 'success') }}`);
    expect(verdict.steps[0]?.run).toContain('exit 1');
  }
});
