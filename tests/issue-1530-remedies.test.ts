import { expect, test } from 'bun:test';
import { spawn as spawnProcess } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { openCreateJob } from '../src/job-host.ts';
import { jobHostStateRoot, readWriterBinding } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR } from '../src/templates.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import { evaluateVisibleSway, readVisibleSwayRule, VISIBLE_SWAY_SPEC } from '../src/visible-sway.ts';

test('#1530 a bound visible-sway FAIL explains the producer and owner routes', () => {
  const rule = readVisibleSwayRule({
    spec: VISIBLE_SWAY_SPEC, metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px', comparator: 'gte',
    subject: { part: 'lantern', slot: 'lantern', attachment: 'lantern' }, threshold_px: 2,
  })!;
  const path = 'plan.steps[motion].rule';
  const reading = { subject: rule.subject, threshold_px: 2, status: 'FAIL' as const, excursion_px: 0 };
  const failed = evaluateVisibleSway(rule, reading, path);
  expect(failed).toMatchObject({ code: 'VISIBLE_SWAY_FAILED', path });
  expect(failed?.message).toContain('rerun the Parts check with the matching visible_sway requirement, and record the passing output');
  expect(failed?.message).toContain('If the owner changes or withdraws the rule, record their exact words through plan bar-amend with --supersedes naming the active rule. Use --rule-file for replacement or --withdraw for withdrawal.');
  expect(evaluateVisibleSway(rule, { ...reading, status: 'PASS', excursion_px: 2 }, path)).toBeUndefined();
});

const cli = [process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, 'cli-at.ts'), new Date(EXAMPLE_NOW).toISOString()];

function acceptedExample(dir: string) {
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
}

function localShellEnv() {
  const node = Bun.which('node');
  return { ...gitEnv(), PATH: [dirname(process.execPath), ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(':') };
}

async function capture(command: string[], cwd: string, env: Record<string, string>) {
  const child = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe', timeout: 12_000 });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { stdout, stderr, code };
}

function recoveryCommands(message: string): string[] {
  return message.trimEnd().split('\n').slice(-2).map(line => line.trim());
}

async function recoverJob(commands: readonly [string, string], cwd: string, env: Record<string, string>, reopened: () => void) {
  const foreground = spawnProcess('/bin/sh', ['-c', commands[0]], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  let ready: () => void = () => {};
  const readyOutput = new Promise<void>(resolve => { ready = resolve; });
  foreground.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    stdout += chunk;
    if (/^job: no recorded draft to publish\r?\n/m.test(stdout)) ready();
  });
  foreground.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  foreground.once('error', error => { stderr += error.message; });
  const finished = new Promise<number | null>(resolve => { foreground.once('close', resolve); });
  const stop = () => {
    if (foreground.pid === undefined || foreground.exitCode !== null || foreground.signalCode !== null) return;
    try { process.kill(-foreground.pid, 'SIGKILL'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  };
  const shutdown = setTimeout(stop, 15_000);
  try {
    const waiting = await Promise.race([readyOutput.then(() => true), finished.then(() => false)]);
    expect(waiting, stderr).toBe(true);
    reopened();
    const close = await capture(['/bin/sh', '-c', commands[1]], cwd, env);
    expect(close.code, close.stderr).toBe(0);
    expect(close.stdout.trim()).toBe('job: closed');
    expect(await finished, stderr).toBe(0);
  } finally {
    stop();
    clearTimeout(shutdown);
    await finished;
  }
}

test.each(['copy', 'move'] as const)('#1530 %s recovery uses the Review commands printed by check, handoff and close', async (mode) => {
  const original = realpathSync(tempDir());
  const parent = realpathSync(tempDir());
  const target = join(parent, "relocated owner's project");
  const outside = realpathSync(tempDir());
  acceptedExample(original);
  const bin = join(original, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  const env = localShellEnv();
  const reader = { id: "synthetic owner's reviewer", role: mode === 'copy' ? 'owner' : 'delegate' } as const;
  const source = await openCreateJob(original, reader, EXAMPLE_NOW);
  const sourceState = jobHostStateRoot(original);
  let sourceStopped = false;
  let targetState: string | undefined;
  try {
    if (mode === 'copy') cpSync(original, target, { recursive: true });
    else { source.stop(); sourceStopped = true; renameSync(original, target); }
    targetState = jobHostStateRoot(target);
    const old = readWriterBinding(target)!;
    const projectFile = join(target, 'project.json');
    const before = readFileSync(projectFile);
    const checked = await capture([...cli, 'interview', '--check', target, '--json'], outside, env);
    const handedOff = await capture([...cli, 'handoff', target, '--json'], outside, env);
    const directClose = await capture([...cli, 'job', 'close', target], outside, env);
    expect(checked.code, checked.stderr).toBe(1);
    expect(handedOff.code, handedOff.stderr).toBe(1);
    expect(directClose.code, directClose.stderr).toBe(1);
    expect(directClose.stderr).toContain('JOB_HOST_REUSE_MISMATCH');
    const refusal = expect.objectContaining({ code: 'JOB_ACTS_READ_REFUSED', path: 'project.json' });
    const checkRefusals = JSON.parse(checked.stdout).refusals;
    const handoffRefusals = JSON.parse(handedOff.stdout).refusals;
    expect(checkRefusals).toEqual([refusal]);
    expect(handoffRefusals).toEqual(checkRefusals);
    expect(checkRefusals[0].message).toContain('Pending acts stay with the previous job.');
    expect(directClose.stderr).toContain('Pending acts stay with the previous job.');
    expect(readFileSync(projectFile)).toEqual(before);

    const fromCheck = recoveryCommands(checkRefusals[0].message);
    const fromHandoff = recoveryCommands(handoffRefusals[0].message);
    const fromClose = recoveryCommands(directClose.stderr);
    const localPrefix = `(cd ${shellWord(target)} && bun x --no-install rig-create job`;
    expect(fromCheck).toEqual([
      `${localPrefix} open ${shellWord(target)} --reviewer ${shellWord(reader.id)} --role ${reader.role})`,
      `${localPrefix} close ${shellWord(target)})`,
    ]);
    expect(fromHandoff).toEqual(fromCheck);
    expect(fromClose).toEqual(fromCheck);
    const [open, close] = mode === 'copy' ? fromCheck : fromClose;
    if (!open || !close) throw new Error('relocation omitted executable job recovery commands');
    if (mode === 'copy') {
      const next = await capture([...cli, 'next', target, '--json'], outside, env);
      expect(next.code, next.stderr).toBe(0);
      const report = JSON.parse(next.stdout);
      expect(report.warnings).toContainEqual(checkRefusals[0]);
      expect(report.moves.slice(0, 2)).toEqual([
        expect.objectContaining({ field: 'review_comments', runnable_command: open, act: expect.stringContaining('new Review job') }),
        expect.objectContaining({ field: 'review_comments', runnable_command: close, act: expect.stringContaining('After the new job is ready') }),
      ]);
    }
    await recoverJob([open, close], outside, env, () => {
      const fresh = readWriterBinding(target)!;
      expect(fresh.jobId).not.toBe(old.jobId);
      expect(fresh.identity.root).toBe(target);
      expect(fresh.identity.reviewer).toEqual(reader);
    });
    expect(readWriterBinding(target)).toBeNull();
    const { review_job: oldLocator, ...recordedBefore } = JSON.parse(before.toString());
    const { review_job: newLocator, ...recordedAfter } = JSON.parse(readFileSync(projectFile, 'utf8'));
    expect(newLocator).not.toEqual(oldLocator);
    expect(recordedAfter).toEqual(recordedBefore);
    expect((await capture([...cli, 'interview', '--check', target], outside, env)).code).toBe(0);
    expect((await capture([...cli, 'handoff', target], outside, env)).code).toBe(0);
    if (mode === 'copy') {
      expect(source.session.status().status).toBe('active');
      expect(readWriterBinding(original)?.jobId).toBe(old.jobId);
    }
  } finally {
    if (!sourceStopped) source.stop();
    // Host state is external to the fixtures and keyed by the path at open.
    rmSync(sourceState, { recursive: true, force: true });
    if (targetState) rmSync(targetState, { recursive: true, force: true });
  }
}, 30_000);

test('#1530 direction write gives one retained-source remedy for an ignored intent', () => {
  const dir = realpathSync(tempDir());
  acceptedExample(dir);
  const authored = readFileSync(join(dir, 'specs/direction/intent.json'));
  const originalSpec = readFileSync(join(dir, 'specs/direction/direction.json'));
  const ignored = 'scratch/synthetic-intent.json';
  const retained = 'evidence/direction-src/synthetic-intent.json';
  mkdirSync(join(dir, dirname(ignored)), { recursive: true });
  writeFileSync(join(dir, ignored), authored);
  const env = localShellEnv();
  const command = [...cli, 'direction', 'write', dir, '--file'];
  const blocked = run([...command, ignored], dir, env);
  expect(blocked.code).toBe(1);
  const diagnostic = blocked.stderr.trim().split('\n').find(line => line.includes('DIRECTION_FILE'));
  expect(diagnostic).toBe(`rig-create: DIRECTION_FILE: ${ignored}: path is ignored; copy the source to a retained folder such as evidence/direction-src/ and retry with the new project-relative path`);
  expect(readFileSync(join(dir, ignored))).toEqual(authored);
  expect(readFileSync(join(dir, 'specs/direction/direction.json'))).toEqual(originalSpec);

  mkdirSync(join(dir, dirname(retained)), { recursive: true });
  cpSync(join(dir, ignored), join(dir, retained));
  const retry = run([...command, retained], dir, env);
  expect(retry.code, retry.stderr).toBe(0);
  expect(readFileSync(join(dir, retained))).toEqual(authored);
});
