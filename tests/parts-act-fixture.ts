import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { JobOwnerHost } from '@rig-c/review/job-host';
import { jobHostStateRoot } from '../src/job-outbox.ts';
import type { JsonObject } from '../src/templates.ts';

const roots: string[] = [];
const hosts: JobOwnerHost[] = [];

export function trackPartsActHost(host: JobOwnerHost): void {
  hosts.push(host);
}

export function cleanupPartsActFixtures(): void {
  for (const host of hosts.splice(0)) host.stop();
  for (const root of roots.splice(0)) {
    rmSync(jobHostStateRoot(root), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

export function read(root: string): JsonObject { return JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')); }
export function write(root: string, project: JsonObject): void { writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`); }
export function fixture(recorded = false): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-parts-act-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(root, 'evidence/diff-components.json'));
  if (!recorded) { const project = read(root); project.drafts = []; write(root, project); }
  return root;
}

export const draftArgs = (root: string, id = 'chain') => [id, root, '--config', `derived/drafts/${id}/config.json`, '--from', `derived/drafts/${id}/out`, '--parts', `derived/drafts/${id}/input`, '--json'];

export function retainPartsReviewArrival(root: string, at: number): void {
  const sealed = read(join(import.meta.dir, '../templates/example-chain'));
  const arrival = (sealed.advances as JsonObject[]).find(move => move.stage === 'parts-review')!;
  const project = read(root);
  project.stage = 'parts-review';
  project.advances = [...(project.advances as JsonObject[]), { ...arrival, at: new Date(at).toISOString() }];
  write(root, project);
}
