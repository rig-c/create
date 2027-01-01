import { expect } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';

export const CLI = join(import.meta.dir, '../src/cli.ts');

export const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));

export async function cli(root: string, args: string[]): Promise<{ stdout: string; stderr: string; exit: number }> {
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, exit };
}

/** Restore the sealed historical arrival for tests of old Review publication identities. */
export function restorePartsReviewArrival(root: string): void {
  const sealed = read(join(import.meta.dir, '../templates/example-chain'));
  const move = (sealed.advances as JsonObject[]).find(entry => entry.stage === 'parts-review')!;
  const project = read(root);
  project.stage = 'parts-review';
  project.advances = [...(project.advances as JsonObject[]), move];
  writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
}

// Each suite registration owns the roots and subprocesses drained by its cleanup hook.
export function createJobOpenFixture() {
  const roots: string[] = [];
  const opened: { proc: Bun.Subprocess; root: string }[] = [];

  function registeredRig(stage = 'rigging', edit: (project: JsonObject) => void = () => {}): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-rig-selector-')));
    roots.push(root);
    cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), root, { recursive: true });
    const project = read(root);
    project.stage = stage;
    const meshes = ((project.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'meshes')!;
    (meshes.checkpoint as JsonObject).value = true;
    edit(project);
    writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
    return root;
  }

  /** The sealed Parts review arrival with its recorded draft. */
  async function partsReview(prepareMap = true): Promise<string> {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-ask-')));
    roots.push(root);
    cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
    cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(root, 'evidence/diff-components.json'));
    const structure = await cli(root, ['structure-snapshot', root, '--draft', 'chain', '--out', 'evidence/structure-chain.json']);
    expect({ exit: structure.exit, stderr: structure.stderr }).toEqual({ exit: 0, stderr: '' });
    if (prepareMap) {
      const triaged = await cli(root, ['diff-classes', root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent']);
      expect(triaged.exit).toBe(0);
    }
    restorePartsReviewArrival(root);
    return root;
  }

  function spawnJobOpen(root: string, options: string[], projectPath = root) {
    const proc = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, 'job', 'open', projectPath, '--reviewer', 'synthetic-owner', '--role', 'owner', ...options],
      { cwd: root, stdout: 'pipe', stderr: 'pipe' });
    opened.push({ proc, root });
    return proc;
  }

  /** Start `job open` in the background and read its URL line and the summary it prints after publishing. */
  async function open(root: string, options: string[] = [], projectPath = root): Promise<{ url: URL; lines: string[] }> {
    const proc = spawnJobOpen(root, options, projectPath);
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!/\njob: .*\n$/.test(text)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    reader.releaseLock();
    const lines = text.trim().split('\n');
    if (!lines[0]?.startsWith('http://')) {
      const stderr = await new Response(proc.stderr).text();
      expect({ exit: await proc.exited, stderr }).toEqual({ exit: 0, stderr: '' });
    }
    return { url: new URL(lines[0]!), lines: lines.slice(1) };
  }

  return { roots, opened, registeredRig, partsReview, spawnJobOpen, open };
}

export type JobOpenFixture = ReturnType<typeof createJobOpenFixture>;
