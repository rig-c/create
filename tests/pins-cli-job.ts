import { expect } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { jobHostStateRoot, jobPrivateRoot, readWriterBinding } from '../src/job-outbox.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { plantHistoricalAdvance } from './fixtures.ts';
import type { JsonObject } from '../src/templates.ts';
import { linkSourcePackages, REPO } from './pins-linked-workspace.ts';

const CLI = join(REPO, 'src/cli.ts');

export async function checkCliJob(label: 'linked source condition' | 'default dist mode', execFlags: readonly string[]): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-cond-')));
  const ws = label === 'linked source condition' ? linkSourcePackages(root) : null;
  const activeCli = ws ? ws.cliPath : CLI;
  const projectRoot = join(root, 'project');
  const run = (args: string[]) => Bun.spawnSync([process.execPath, ...execFlags, activeCli, ...args], {
    cwd: projectRoot, stdout: 'pipe', stderr: 'pipe',
  });
  let proc: Bun.Subprocess | null = null;
  try {
    cpSync(join(REPO, 'templates/example-chain/checkpoints/1-parts-verdict'), projectRoot, { recursive: true });
    cpSync(join(projectRoot, 'derived/drafts/chain'), join(projectRoot, 'derived/drafts/chain-2'), { recursive: true });
    cpSync(join(REPO, 'templates/example-chain/evidence/diff-components.json'), join(projectRoot, 'evidence/diff-components.json'));
    for (const args of [
      ['structure-snapshot', projectRoot, '--draft', 'chain', '--out', 'evidence/structure-chain.json'],
      ['diff-classes', projectRoot, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'],
    ]) {
      const result = run(args);
      expect({ exit: result.exitCode, stderr: result.stderr.toString('utf8') }).toEqual({ exit: 0, stderr: '' });
    }
    const projectFile = join(projectRoot, 'project.json');
    const project = JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
    plantHistoricalAdvance(projectRoot, project, 'parts-review', Date.now());
    writeFileSync(projectFile, `${JSON.stringify(project, null, 2)}\n`);
    const snapshotPath = join(projectRoot, 'evidence/structure-chain.json');
    const originalSnapshot = readFileSync(snapshotPath);
    const snapshot = JSON.parse(originalSnapshot.toString('utf8')) as { draft_id: string; config: { path: string } };
    snapshot.draft_id = 'chain-2';
    snapshot.config.path = 'derived/drafts/chain-2/config.json';
    writeFileSync(join(projectRoot, 'evidence/structure-chain-2.json'), JSON.stringify(snapshot));
    // With its snapshot temporarily absent, the initial draft opens for inspection without an ask.
    rmSync(snapshotPath);
    const spawned = Bun.spawn([process.execPath, ...execFlags, activeCli, 'job', 'open', projectRoot, '--reviewer', 'synthetic-owner', '--role', 'owner'], {
      cwd: projectRoot,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    proc = spawned;
    const reader = spawned.stdout.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!/\njob: .*\n$/.test(text)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    reader.releaseLock();
    const lines = text.trim().split('\n');
    expect(lines[0]).toStartWith('http://127.0.0.1:');
    expect(lines.at(-1)).toMatch(/^job: draft chain published \(publication [A-Za-z0-9][A-Za-z0-9._-]{0,127}\)$/);
    writeFileSync(snapshotPath, originalSnapshot);

    seedRetainedDraft([
      'chain-2',
      projectRoot,
      '--config',
      'derived/drafts/chain-2/config.json',
      '--from',
      'derived/drafts/chain-2/out',
      '--parts',
      'derived/drafts/chain-2/input',
    ]);
    const republished = Bun.spawnSync(
      [
        process.execPath,
        ...execFlags,
        activeCli,
        'job',
        'open',
        projectRoot,
        '--draft',
        'chain-2',
        '--reviewer',
        'synthetic-owner',
        '--role',
        'owner',
      ],
      { cwd: projectRoot, stdout: 'pipe', stderr: 'pipe' },
    );
    expect({ exit: republished.exitCode, stderr: republished.stderr.toString('utf8') }).toEqual({ exit: 0, stderr: '' });
    const draftLines = republished.stdout.toString('utf8').trim().split('\n');
    expect(draftLines[0]).toStartWith('http://127.0.0.1:');
    expect(draftLines.at(-1)).toMatch(/^job: draft chain-2 published \(publication [A-Za-z0-9][A-Za-z0-9._-]{0,127}\)$/);

    const reconciled = Bun.spawnSync([process.execPath, ...execFlags, activeCli, 'job', 'reconcile', projectRoot], {
      cwd: projectRoot,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect({ exit: reconciled.exitCode, stdout: reconciled.stdout.toString('utf8').trim(), stderr: reconciled.stderr.toString('utf8') }).toEqual({
      exit: 0,
      stdout: 'job: reconciled 0 publication(s)',
      stderr: '',
    });

    const closed = Bun.spawnSync([process.execPath, ...execFlags, activeCli, 'job', 'close', projectRoot], {
      cwd: projectRoot,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect({ exit: closed.exitCode, stdout: closed.stdout.toString('utf8').trim(), stderr: closed.stderr.toString('utf8') }).toEqual({
      exit: 0,
      stdout: 'job: closed',
      stderr: '',
    });
    expect(await proc.exited).toBe(0);
    expect(readWriterBinding(projectRoot)).toBeNull();
  } finally {
    if (proc && proc.exitCode === null) {
      proc.kill();
      await proc.exited;
    }
    rmSync(jobPrivateRoot(projectRoot), { recursive: true, force: true });
    rmSync(jobHostStateRoot(projectRoot), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}
