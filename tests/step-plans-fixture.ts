import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freshProjectRecord } from '../src/init.ts';
import { Refusal } from '../src/refusal.ts';
import { interviewDecisionCommand } from '../src/choice-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { main } from '../src/cli.ts';
import { planCommand, testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export const REPO = join(import.meta.dir, '..');
export const CHAIN_DIR = join(REPO, 'templates/example-chain');
export const PLAN_TEXT = 'Across the whole figure I will cut the parts along the painted outlines, because the joints read clearly there.\n';

export function quiet<T>(run: () => T): T {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try { return run(); } finally { process.stdout.write = write; }
}

/** A fresh init record with its painting registered, as the agent first meets it. */
export function freshProject(): string {
  const dir = join(tempDir(), 'synthetic-fresh');
  mkdirSync(join(dir, 'inputs'), { recursive: true });
  mkdirSync(join(dir, 'evidence'));
  writeFileSync(join(dir, 'project.json'), JSON.stringify(freshProjectRecord('synthetic-fresh', testClock.now())));
  cpSync(join(CHAIN_DIR, 'inputs/painting.png'), join(dir, 'inputs/painting.png'));
  expect(quiet(() => main(['input', 'add', 'inputs/painting.png', dir, '--origin', 'synthetic source'], testClock.now()))).toBe(0);
  return dir;
}

export function stepPlans(dir: string): JsonObject[] {
  return arr(obj(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).interview).step_plans).map(obj);
}

export function refusalOf(run: () => unknown): Refusal {
  try { run(); } catch (error) { if (error instanceof Refusal) return error; throw error; }
  throw new Error('expected a refusal');
}

export function proposeParts(dir: string, text: string): void {
  mkdirSync(join(dir, 'plans'), { recursive: true });
  writeFileSync(join(dir, 'plans/parts.md'), text);
  expect(planCommand(['propose', 'parts', dir, '--file', 'plans/parts.md', '--by', 'agent']).exit).toBe(0);
}

export function decisionArgs(dir: string, question: string, value: unknown, quote: string): string[] {
  const files = join(tempDir(), 'decision');
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, 'why.md'), 'The plan states this value.\n');
  writeFileSync(join(files, 'value.json'), JSON.stringify(value));
  writeFileSync(join(files, 'quote.txt'), quote);
  return [question, dir, '--by', 'agent', '--reasoning-file', join(files, 'why.md'),
    '--value-file', join(files, 'value.json'), '--plan-quote-file', join(files, 'quote.txt')];
}

export function decide(dir: string, question: string, value: unknown, quote: string): string {
  return interviewDecisionCommand(decisionArgs(dir, question, value, quote), testClock.now());
}

export const PARTS_PLAN = `${PLAN_TEXT}This is a standing character with an idle loop.
The parts are projected from their core masks on a plain ground.
`;

export function cli(argv: string[]): { code: number; stderr: string } {
  let stderr = '';
  const err = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => { stderr += String(chunk); return true; }) as typeof process.stderr.write;
  try { return { code: quiet(() => main(argv, testClock.now())), stderr }; } finally { process.stderr.write = err; }
}

export function preparePartsPlan(dir: string): void {
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  for (const [id, order] of [['seethrough', '1'], ['assemble', '2']] as const) {
    expect(cli(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', order, '--does', 'work', '--produces', 'result',
      '--rests-on', id, '--bar', 'the parts check passes']).code).toBe(0);
  }
}

export function approvePartsPlan(dir: string): void {
  preparePartsPlan(dir);
  const words = join(tempDir(), 'words.txt');
  writeFileSync(words, 'Go ahead with the plan.\n');
  const sign = (stage: string) => {
    testClock.set(testClock.now() + 1000);
    return cli(['signoff', stage, dir, '--by', 'synthetic-owner', '--owner-chat', words,
      '--said-at', new Date(testClock.now() - 500).toISOString(), '--relayed-by', 'agent']);
  };
  expect(sign('interview').code).toBe(0);
  const signed = sign('plan-approved');
  expect(signed.stderr).not.toContain('SIGNOFF_ANSWERS_UNANSWERED');
  expect(signed.code).toBe(0);
}
