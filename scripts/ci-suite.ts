import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { consumerCases, guardConsumerCoverage, skippedTestNames } from './consumer-ci.ts';
import { runTmpLeakCheck } from './tmp-leak-check.ts';
import { parsePassedTestNames } from '../tests/source-only.ts';

/** File-backed output keeps the full suite's coverage evidence beyond pipe buffer limits. */
export function runCiSuite(root: string, mode: 'source' | 'registry', extraEnv: Record<string,string | undefined> = {}): { output: string; exitCode: number } {
  const scratch = mkdtempSync(join(tmpdir(), 'create-ci-suite-'));
  const stdout = join(scratch,'stdout');
  const stderr = join(scratch,'stderr');
  const registrations = join(scratch,'registrations');
  try {
    writeFileSync(stdout, '');
    writeFileSync(stderr, '');
    const result = runTmpLeakCheck([process.execPath, ...(mode === 'source' ? ['--conditions=@rig-c/source'] : []), 'test', '--timeout', '30000'], {
      cwd: root,
      env: { ...extraEnv, RIG_CREATE_CONSUMER_REGISTRATIONS: registrations,
        ...(mode === 'source' ? { RIG_CREATE_SOURCE_CI: '1', RIG_CREATE_NETWORK: '1' } : {}) },
      stdout: Bun.file(stdout), stderr: Bun.file(stderr),
    });
    const output = `${readFileSync(stdout,'utf8')}\n${readFileSync(stderr,'utf8')}`;
    writeSync(1, output);
    const skipped = skippedTestNames(output);
    const summary = `### ${mode} suite\nSkipped cases: ${skipped.size}\n${[...skipped].map(name => `- SKIP ${name}${consumerCases.find(e=>e.displayName===name)?.reason ? `: ${consumerCases.find(e=>e.displayName===name)!.reason}` : ''}`).join('\n')}\n`;
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary);
    if (result.exitCode !== 0) return { output, exitCode: result.exitCode };
    const registered = existsSync(registrations) ? readFileSync(registrations,'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as {file:string;name:string}) : [];
    guardConsumerCoverage(consumerCases,registered,parsePassedTestNames(output),skipped,mode);
    return { output, exitCode: 0 };
  } finally { rmSync(scratch,{recursive:true,force:true}); }
}
