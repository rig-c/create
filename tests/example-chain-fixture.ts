import { expect } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type ChainStep } from '../scripts/generate-example-chain.ts';
import { type JsonObject } from '../src/templates.ts';
import { sha256 } from '../src/choices.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from '../src/numbered-retirement.ts';

export const hash = 'a'.repeat(64);
export function receipt(): ChainStep[] {
  return [
    { kind: 'seed', step: 'declare plan', command: [], exit: 0, output_sha256: hash, consumes: [], bindings: {},
      seed: { field: 'plan.steps', value: [], citation: 'docs/PROJECT.md:450', first_consumer: 1,
        first_consumer_command: ['rig-create', 'signoff', 'plan-approved'] } },
    { kind: 'writer', step: 'approve plan', command: ['rig-create', 'signoff', 'plan-approved'], exit: 0,
      output_sha256: hash, consumes: ['declare plan'], bindings: { 'plan.steps': hash } },
  ];
}

export const shipped = join(import.meta.dir, '../templates/example-chain');
export function readProject(): JsonObject {
  return JSON.parse(readFileSync(join(shipped, 'project.json'), 'utf8')) as JsonObject;
}

export interface CheckpointDeclaration {
  schema: string;
  stage: number;
  name: string;
  chain_step: number;
  pending: { act: string; commands: string[]; command_roles: string[]; awaits: string[] };
  expected_findings: { refusals: { code: string; path: string }[]; warnings: unknown[] };
  project_sha256: string;
  files: { path: string; sha256: string }[];
}

export const questionSetWarning = expect.objectContaining({ code: 'QUESTION_SET_STALE', path: 'interview.question_set' });
export const numberedPinWarning = expect.objectContaining({
  code: 'CREATE_PIN_MISMATCH',
  path: 'package.json.dependencies[@rig-c/create]',
  message: expect.stringContaining(`(@rig-c/create@${LAST_NUMBERED_CREATE_RELEASE}) to keep writing on the numbered path`),
});

export function fileInventory(dir: string, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(result, fileInventory(join(dir, entry.name), path));
    else result[path] = sha256(readFileSync(join(dir, entry.name)));
  }
  return result;
}
