import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../src/cli.ts';
import { collectItems, interpretProjectStage, loadCollection } from '../src/check.ts';
import { stageIndex } from '../src/stages.ts';
import { optionContext } from '../src/choices.ts';
import { type NextMove, type NextReport } from '../src/next.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from '../src/numbered-retirement.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { plantHistoricalAdvance, arr, obj, retainSignoffs } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { partsCheckRecord } from '../src/parts-check.ts';
import type { JsonObject } from '../src/templates.ts';

export const REPO = join(import.meta.dir, '..');

export const CHAIN_DIR = join(REPO, 'templates/example-chain');

export const CHECKPOINTS_DIR = join(CHAIN_DIR, 'checkpoints');

export const REMESH_DIR = join(REPO, 'templates/example-remesh');

export const CHAIN_NOW = EXAMPLE_NOW;

export function historicalAdvance(dir: string, stage: string, now: number, partsRoot = 'derived/drafts/chain/input'): void {
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const from = interpretProjectStage(project, collectItems(project, { collection: loadCollection(dir, project) }));
  if (!from) throw new Error('historical advance fixture has no interpreted source stage');
  project.stage = from;
  const entry = plantHistoricalAdvance(dir, project, stage, now);
  if (entry.parts_check) {
    const receipt = partsCheckRecord(dir, 'evidence/parts-check.json', partsRoot, 'advances[].parts_check');
    if ('refusal' in receipt) throw new Error(receipt.refusal.message);
    entry.parts_check = receipt.record;
  }
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function runMainCapture(argv: string[], now: number): { code: number; stdout: string; stderr: string } {
  let stdout = '';
  let stderr = '';
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  try {
    const code = main(argv, now);
    return { code, stdout, stderr };
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
}

export function printedArgs(command: string): string[] {
  const words: string[] = [];
  let word = '', quote = '', started = false;
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote) {
      if (char === quote) quote = '';
      else word += char;
      started = true;
    } else if (char === "'" || char === '"') { quote = char; started = true; }
    else if (char === '\\') { word += command[++i]!; started = true; }
    else if (/\s/.test(char)) { if (started) { words.push(word); word = ''; started = false; } }
    else { word += char; started = true; }
  }
  expect(quote).toBe('');
  if (started) words.push(word);
  return words;
}

export function isRecordAdoption(command: string | null): boolean {
  return command !== null && command.startsWith('rig-create record ') && printedArgs(command).includes('--adopt');
}

export function expectRetiredVerdict(report: NextReport, awaits: string): void {
  expect(report.awaits).toContain(awaits);
  const moves = report.moves.filter(move => move.awaits === awaits);
  expect(moveTuples(moves)).toEqual([['human', null, null]]);
  expect(moves[0]?.act).toContain('NUMBERED_ACT_RETIRED');
  expect(moves[0]?.act).toContain(`Create ${LAST_NUMBERED_CREATE_RELEASE}`);
}

export function expectNumberedPostReadOnly(report: NextReport): void {
  expect(report.moves).toContainEqual(expect.objectContaining({
    role: 'agent', field: 'versions', awaits: 'versions', command: null,
    act: expect.stringContaining('NUMBERED_ACT_RETIRED: Numbered scenes and posts are read-only.'),
  }));
  expect(report.moves.some(move => move.field.startsWith('current.') || move.review_act?.stage === 'direction-review'
    || /^rig-create (?:direction (?:--adopt|write)|scene write|advance (?:direction|accepted)|signoff direction-review)\b/.test(move.command ?? ''))).toBe(false);
}

export function moveTuples(moves: NextMove[]) {
  return moves.map(move => [move.role, move.command === null ? null : printedArgs(move.command).slice(0, 3).join(' '),
    move.review_act?.kind ?? null]);
}

export function expectOwnerChatSignoff(moves: NextMove[], stage: string, dir: string, selector: string[] = []): void {
  const signoffs = moves.filter(move => move.awaits === `signoffs[stage=${stage}]`);
  expect(moveTuples(signoffs)).toEqual([['human', `rig-create signoff ${stage}`, null]]);
  expect(signoffs[0]!.review_act).toBeUndefined();
  expect(signoffs[0]!.act).toBe('Relay the owner chat signoff with exact words, owner date and relay identity.');
  expect(printedArgs(signoffs[0]!.command!)).toEqual(['rig-create', 'signoff', stage, dir, ...selector,
    '--by', '<owner>', '--owner-chat', '<words file>', '--said-at', '<ISO date>', '--relayed-by', '<operator>']);
}

export function preparePrintedOptions(dir: string, command: string, now: number): string[] {
  const argv = printedArgs(command).slice(1);
  if (argv[0] !== 'interview-options') return argv;
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const question = argv[1]!;
  const set = JSON.parse(readFileSync(join(CHAIN_DIR, `evidence/interview/${question}.json`), 'utf8')) as JsonObject;
  set.id = `printed-${question}`;
  set.drafted_at = new Date(now).toISOString();
  set.context = optionContext(project, String(set.stage), now, dir);
  const file = 'evidence/printed-options.json';
  writeFileSync(join(dir, file), JSON.stringify(set));
  return argv.map(arg => arg === '<option-set.json>' ? file : arg);
}

export function postInterviewPlan(): string {
  const dir = join(tempDir(), "synthetic post plan's folder");
  cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'post-interview';
  retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('post-interview'));
  project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('post-interview'));
  for (const step of arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'post')) {
    step.status = 'pending'; delete step.status_history;
  }
  writeFileSync(file, JSON.stringify(project));
  return dir;
}
