import { expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jobPrivateRoot } from '../src/job-outbox.ts';

const roots: string[] = [];
export function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'create-remedies-'));
  roots.push(dir);
  return dir;
}
export function cleanup() {
  for (const dir of roots.splice(0)) {
    rmSync(jobPrivateRoot(dir), { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

const retiredReview5Phrases = [
  'sign it again in Review',
  'accept and sign the intended version in Review',
  'record an approval of the corrected draft in Review',
  'publish and sign the current stage in Review',
  'ask for it in Review',
  'in the Review tool',
  'select it through the Review',
  'have the owner pick from the registered set',
  'query the labelled draft with rig-review parts',
  'review the labelled draft',
  'record a separate approval',
  'review a new draft id',
  'review the amended draft',
];

export function expectNoRetiredReview5Control(message: string): void {
  for (const phrase of retiredReview5Phrases) {
    expect(message).not.toContain(phrase);
  }
}
