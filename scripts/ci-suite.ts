import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { consumerCases, guardConsumerCoverage, skippedTestNames, type ConsumerCase } from './consumer-ci.ts';
import { junitSuiteFiles, readShardPlan, requireExactFiles, type CiMode, type ShardPlan } from './ci-shards.ts';
import { runTmpLeakCheck } from './tmp-leak-check.ts';
import { parsePassedTestNames, validateSourceOnlyList, type SourceOnlyTestEntry } from '../tests/source-only.ts';

type Registration = Pick<ConsumerCase, 'file' | 'name'>;
interface Coverage {
  registered: Registration[];
  passed: string[];
  skipped: string[];
}
export interface ChildCounts {
  fetch: number;
  cli: number;
}
interface ShardRun extends ShardPlan {
  receiptPath: string;
}
interface ShardReceipt extends Coverage {
  id: number;
  mode: CiMode;
  files: string[];
  children?: ChildCounts;
}

export function readCiShard(root: string, mode: CiMode): ShardRun | undefined {
  const { RIG_CREATE_CI_SHARD: id, RIG_CREATE_CI_RECEIPT: receiptPath } = process.env;
  if (id === undefined && receiptPath === undefined) return;
  const plan = readShardPlan(root, mode).find(shard => String(shard.id) === id);
  if (!plan || !receiptPath) throw new Error('CI requires a valid shard ID and receipt path');
  console.log(`${mode} shard ${plan.id}: ${plan.files.length} files, estimate ${(plan.estimatedMs / 1000).toFixed(1)} s`);
  return { ...plan, receiptPath };
}

function verifyConsumerCoverage(mode: CiMode, reports: readonly Coverage[]): void {
  guardConsumerCoverage(
    consumerCases,
    reports.flatMap(report => report.registered),
    new Set(reports.flatMap(report => report.passed)),
    new Set(reports.flatMap(report => report.skipped)),
    mode,
  );
}

export function readRequiredSourceTests(root: string): SourceOnlyTestEntry[] {
  const sourceOnly = JSON.parse(readFileSync(join(root, 'scripts/source-ci-tests.json'), 'utf8')) as SourceOnlyTestEntry[];
  validateSourceOnlyList(sourceOnly);
  if (sourceOnly.length === 0) throw new Error('source-linked CI requires a non-empty coverage list');
  return [{
    file: 'tests/job-publication-draft.test.ts',
    name: '#382 draft publication binds inputs[0] in producer.source, seals it in files, and refuses missing or drifted painting bytes before manifest write',
    reason: 'Required draft publication coverage.',
  }, ...sourceOnly];
}

export function verifySourceCoverage(
  requiredTests: readonly SourceOnlyTestEntry[],
  reports: readonly (Coverage & { files?: readonly string[]; children: ChildCounts })[],
): void {
  for (const entry of requiredTests) {
    const name = entry.displayName ?? entry.name;
    const owningReport = reports.find(report => !report.files || report.files.includes(entry.file));
    if (!owningReport?.passed.includes(name)) {
      throw new Error(`source-linked CI refused: required test did not execute and pass with exact name: ${name}`);
    }
  }
  if (!reports.some(report => report.children.fetch > 0)) {
    throw new Error('source-linked CI refused: no actual review-act-fetch child process observed');
  }
  if (!reports.some(report => report.children.cli > 0)) {
    throw new Error('source-linked CI refused: no actual review-cli child process observed');
  }
}

export function writeCiShardReceipt(mode: CiMode, shard: ShardRun, coverage: Coverage, children?: ChildCounts): void {
  const receipt: ShardReceipt = { id: shard.id, mode, files: shard.files, ...coverage, children };
  writeFileSync(shard.receiptPath, JSON.stringify(receipt) + '\n');
}

export function verifyCiShards(root: string, mode: CiMode, directory: string): void {
  const reports = readShardPlan(root, mode).map(shard => {
    const path = join(directory, `${mode}-ci-shard-${shard.id}`, 'suite.json');
    const receipt = JSON.parse(readFileSync(path, 'utf8')) as ShardReceipt;
    if (receipt.id !== shard.id || receipt.mode !== mode ||
        !Array.isArray(receipt.files) || !Array.isArray(receipt.registered) ||
        !Array.isArray(receipt.passed) || !Array.isArray(receipt.skipped)) {
      throw new Error(`CI shard receipt does not match ${mode} shard ${shard.id}: ${path}`);
    }
    requireExactFiles(shard.files, receipt.files, `CI shard receipt ${path}`);
    return receipt;
  });
  verifyConsumerCoverage(mode, reports);
  if (mode === 'source') {
    verifySourceCoverage(readRequiredSourceTests(root), reports.map(report => {
      const counts = report.children;
      if (!counts || !Number.isSafeInteger(counts.fetch) || counts.fetch < 0 ||
          !Number.isSafeInteger(counts.cli) || counts.cli < 0) {
        throw new Error(`Missing or invalid child observations for source shard ${report.id}`);
      }
      return { ...report, children: counts };
    }));
  }
  const total = reports.reduce((count, report) => count + report.files.length, 0);
  console.log(`${mode}: verified ${total} files across ${reports.length} shards`);
}

/** File-backed output keeps the full suite's coverage evidence beyond pipe buffer limits. */
export function runCiSuite(
  root: string,
  mode: CiMode,
  extraEnv: Record<string, string | undefined> = {},
  shard?: ShardRun,
): { coverage: Coverage; exitCode: 0 } | { coverage?: undefined; exitCode: number } {
  const scratch = mkdtempSync(join(tmpdir(), 'create-ci-suite-'));
  const stdout = join(scratch, 'stdout');
  const stderr = join(scratch, 'stderr');
  const registrations = join(scratch, 'registrations');
  const junit = join(scratch, 'junit.xml');
  try {
    writeFileSync(stdout, '');
    writeFileSync(stderr, '');
    const command = [process.execPath, ...(mode === 'source' ? ['--conditions=@rig-c/source'] : []), 'test', '--timeout', '30000'];
    if (shard) {
      command.push('--reporter=junit', `--reporter-outfile=${junit}`, ...shard.files.map(file => `./${file}`));
    }
    // Only the suite itself should load the source child observer and other Bun preloads.
    const bunOptions = Object.hasOwn(extraEnv, 'BUN_OPTIONS') ? extraEnv.BUN_OPTIONS : process.env.BUN_OPTIONS;
    const tee = [process.execPath, '--no-env-file', join(import.meta.dir, 'ci-suite-tee.ts'), stdout, stderr, ...command];
    const result = runTmpLeakCheck(tee, {
      cwd: root,
      env: { ...extraEnv, RIG_CREATE_CONSUMER_REGISTRATIONS: registrations,
        BUN_OPTIONS: undefined, RIG_CREATE_CI_TEE_BUN_OPTIONS: bunOptions,
        ...(mode === 'source' ? { RIG_CREATE_SOURCE_CI: '1', RIG_CREATE_NETWORK: '1' } : {}) },
    });
    const output = `${readFileSync(stdout, 'utf8')}\n${readFileSync(stderr, 'utf8')}`;
    const skipped = skippedTestNames(output);
    const label = shard ? `shard ${shard.id}` : 'suite';
    const summary = `### ${mode} ${label}\nSkipped cases: ${skipped.size}\n${[...skipped].map(name => {
      const reason = consumerCases.find(entry => entry.displayName === name)?.reason;
      return `- SKIP ${name}${reason ? `: ${reason}` : ''}`;
    }).join('\n')}\n`;
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    if (result.exitCode !== 0) return { exitCode: result.exitCode };
    if (shard) requireExactFiles(shard.files, junitSuiteFiles(readFileSync(junit, 'utf8')), `${mode} shard ${shard.id} file census`);

    const registered = existsSync(registrations) ? readFileSync(registrations, 'utf8').trim().split('\n')
      .filter(Boolean).map(line => JSON.parse(line) as Registration) : [];
    const coverage = { registered, passed: [...parsePassedTestNames(output)], skipped: [...skipped] };
    if (!shard) verifyConsumerCoverage(mode, [coverage]);
    return { coverage, exitCode: 0 };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
