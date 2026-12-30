import { readFileSync, writeFileSync } from 'node:fs';
import { readHistoricalRigV1Approval } from './historical-review-fixture.ts';
import { arr, obj } from './fixtures.ts';
import type { JsonObject } from '../src/templates.ts';

export function retainChainRigV1Approval(file: string, { verdict, signoff } = readHistoricalRigV1Approval()): void {
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  arr(obj(arr(project.versions)[0]).verdicts).push(verdict);
  arr(project.signoffs).push(signoff);
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
}
