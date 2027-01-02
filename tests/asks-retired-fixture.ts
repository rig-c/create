import { afterEach } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobOwnerHost } from '@rig-c/review/job-host';
import { jobHostStateRoot, jobPrivateRoot } from '../src/job-outbox.ts';
import type { JsonObject } from '../src/templates.ts';

export const reviewer = { id: 'synthetic-owner', role: 'owner' as const };
const roots: string[] = [];
export const hosts: JobOwnerHost[] = [];

export function registerAsksRetiredCleanup(): void {
  afterEach(() => {
    for (const host of hosts.splice(0)) host.stop();
    for (const root of roots.splice(0)) {
      rmSync(jobPrivateRoot(root), { recursive: true, force: true });
      rmSync(jobHostStateRoot(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
}

export const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
export const save = (root: string, project: JsonObject): void => writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

export function copyCheckpoint(checkpoint: string, edit?: (project: JsonObject) => void): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-asks-retired-')));
  roots.push(root);
  const src = checkpoint === 'example-chain'
    ? join(import.meta.dir, '../templates/example-chain')
    : join(import.meta.dir, '../templates/example-chain/checkpoints', checkpoint);
  cpSync(src, root, { recursive: true });
  if (edit) {
    const project = read(root);
    edit(project);
    save(root, project);
  }
  return root;
}
