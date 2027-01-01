import { expect, test } from 'bun:test';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { jobHostStateRoot, pendingPublications, readWriterBinding } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { hostPortRefuses } from '../src/job-host-state.ts';
import { OWN_NODE_MODULES, PARTS_PACKAGE } from '../src/parts-sections.ts';
import { cli, type JobOpenFixture } from './job-open-ask-fixture.ts';
import { publishedLine } from './job-open-ask-page.ts';

export function registerHostDiagnostics({ roots, opened }: JobOpenFixture): void {
  test('#532 job open prints the retained producer code and full lockfile refusal in its host terminal', async () => {
    const container = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-reader-output-')));
    const root = join(container, 'project');
    roots.push(root, container);
    const host = join(container, 'host');
    cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/0a-interview-options'), root, { recursive: true });
    mkdirSync(host);
    cpSync(join(import.meta.dir, '../src'), join(host, 'src'), { recursive: true });
    cpSync(join(import.meta.dir, '../scripts'), join(host, 'scripts'), { recursive: true });
    writeFileSync(join(host, 'package.json'), '{"type":"module"}\n');
    // Inventory uses the project's valid lock. Only the host's fallback install has
    // the planted npm entry: no shared install or checkout lockfile is changed.
    for (const base of [root, host]) {
      symlinkSync(OWN_NODE_MODULES, join(base, 'node_modules'));
      cpSync(join(OWN_NODE_MODULES, '..', 'bun.lock'), join(base, 'bun.lock'));
    }
    const version = JSON.parse(readFileSync(join(OWN_NODE_MODULES, PARTS_PACKAGE, 'package.json'), 'utf8')).version as string;
    writeFileSync(join(host, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3,
      packages: { [`node_modules/${PARTS_PACKAGE}`]: { version } } }));
    const proc = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), join(host, 'src/cli.ts'),
      'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'rig_type'],
    { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    opened.push({ proc, root });
    let stderr = '';
    const errors = (async () => {
      const reader = proc.stderr.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          stderr += decoder.decode(chunk.value, { stream: true });
        }
        stderr += decoder.decode();
      } finally { reader.releaseLock(); }
    })();
    const reader = proc.stdout.getReader();
    const first = await reader.read();
    reader.releaseLock();
    expect(new TextDecoder().decode(first.value)).toStartWith('http://');
    const expected = `JOB_RECORD_PARTS_LOCK_MISSING: project.json: the host's @rig-c/parts ${version} has no matching package-lock.json entry with an integrity; install it from a lockfile that records its integrity and publish again`;
    try {
      for (let i = 0; i < 200 && !stderr.includes('JOB_PUBLISH_PENDING:'); i++) await Bun.sleep(25);
      expect(stderr).toContain(`${expected}\n`);
      expect(stderr).toContain('(JOB_RECORD_INCOMPLETE): JOB_RECORD_PARTS_LOCK_MISSING;');
      // The full detail stays in the host terminal, outside Review's safe API reply.
      expect(pendingPublications(root)[0]?.failure?.message).not.toContain('has no matching package-lock.json');
    } finally {
      proc.kill('SIGTERM');
      expect(await proc.exited).toBe(1);
      await errors;
    }
  }, 15000);
}

/** Allocate while the original inode is still live: rm/copy alone can reuse it on Linux. */
function replaceProjectRoot(root: string, source: string, scenario: string): void {
  const replacement = mkdtempSync(join(dirname(root), `${basename(root)}-replacement-`));
  const identity = (path: string) => { const info = lstatSync(path); return { dev: info.dev, ino: info.ino }; };
  try {
    cpSync(source, replacement, { recursive: true });
    const previous = identity(root), allocated = identity(replacement);
    console.log('#523 replacement precondition', { scenario, previous, allocated });
    expect(allocated.dev).toBe(previous.dev);
    expect(allocated.ino).not.toBe(previous.ino);
    rmSync(root, { recursive: true });
    renameSync(replacement, root);
    const installed = identity(root);
    console.log('#523 replacement installed', { scenario, previous, installed });
    expect(installed).toEqual(allocated);
  } finally { rmSync(replacement, { recursive: true, force: true }); }
}

export function registerHostRecovery({ roots, opened, open }: JobOpenFixture): void {
  test('#523 a killed host permits a pristine same-path redo and retains the old state bytes', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-redo-'))); roots.push(root);
    const source = join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict');
    cpSync(source, root, { recursive: true });
    await open(root);
    // Kill the recorded host, not an arbitrary process matching a command or port.
    const state = jobHostStateRoot(root), binding = readWriterBinding(root)!;
    const descriptor = join(state, 'host/job-ui', `${binding.jobId}.json`);
    const record = JSON.parse(readFileSync(descriptor, 'utf8')) as { pid: number };
    process.kill(record.pid, 'SIGKILL');
    expect(await opened.at(-1)!.proc.exited).toBe(137);
    const retainedDb = readFileSync(join(state, 'host/jobs.sqlite'));
    const retainedDescriptor = readFileSync(descriptor);
    replaceProjectRoot(root, source, 'killed-host');
    const second = await open(root);
    expect(second.lines).toEqual([publishedLine('draft chain published', root)]);
    expect(readWriterBinding(root)!.jobId).not.toBe(binding.jobId);
    const archives = readdirSync(dirname(state)).filter(name => name.startsWith(`${basename(state)}.replaced-`));
    expect(archives).toHaveLength(1);
    const archived = join(dirname(state), archives[0]!, 'host');
    expect(readFileSync(join(archived, 'jobs.sqlite'))).toEqual(retainedDb);
    expect(readFileSync(join(archived, 'job-ui', `${binding.jobId}.json`))).toEqual(retainedDescriptor);
  }, 20_000);

  test('#523 reconcile recovers a dead same-path host before job open, and live replaced-root refuses before writes', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-redo-reconcile-'))); roots.push(root);
    const source = join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict');
    cpSync(source, root, { recursive: true });
    await open(root);
    const binding = readWriterBinding(root)!;
    const descriptor = join(jobHostStateRoot(root), 'host/job-ui', `${binding.jobId}.json`);
    const { pid } = JSON.parse(readFileSync(descriptor, 'utf8')) as { pid: number };
    // Keep the old host live while replacing only this synthetic project directory.
    replaceProjectRoot(root, source, 'live-host');
    const pristine = readFileSync(join(root, 'project.json'));
    for (const action of ['open', 'reconcile']) {
      const result = await cli(root, ['job', action, root, ...(action === 'open' ? ['--reviewer', 'synthetic-owner', '--role', 'owner'] : [])]);
      expect(result.exit).toBe(1);
      expect(result.stderr).toStartWith('JOB_ROOT_REPLACED: ');
      expect(result.stderr).toContain(`recorded PID ${pid}`);
      expect(readFileSync(join(root, 'project.json'))).toEqual(pristine);
      expect(readWriterBinding(root)).toBeNull();
      expect(existsSync(descriptor)).toBe(true);
    }
    // The live listener was preserved even though requests against replaced sources may refuse.
    expect(await hostPortRefuses(Number(new URL(binding.origin).port))).toBe(false);
    process.kill(pid, 'SIGKILL');
    expect(await opened.at(-1)!.proc.exited).toBe(137);
    const reconciled = await cli(root, ['job', 'reconcile', root]);
    expect({ exit: reconciled.exit, stderr: reconciled.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(reconciled.stdout).toContain('reconciled 0 publication(s)');
    expect(existsSync(jobHostStateRoot(root))).toBe(false);
    expect((await open(root)).lines[0]).toBe(publishedLine('draft chain published', root));
  }, 20_000);
}
