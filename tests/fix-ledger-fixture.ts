import { expect } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { FIX_LEDGER_REPORT_SPEC, ledgerCommand } from '../src/fix-ledger.ts';
import { Refusal } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { fixture } from './fixtures.ts';
import { testClock, TEST_NOW } from './clock.ts';
import { gitEnv, ownerChatArgs, run } from './helpers.ts';
import { seedRetainedDraft } from './numbered-seed.ts';

export const sha = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const load = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
export const save = (dir: string, project: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
let tick = 0;
export const step = (): number => { testClock.set(TEST_NOW + 1000 * ++tick); return testClock.now(); };
export function words(dir: string, text: string): string { const file = join(dir, `words-${++tick}.txt`); writeFileSync(file, text); return file; }
export function refused(dir: string, code: string, action: () => unknown): Refusal {
  const before = readFileSync(join(dir, 'project.json'));
  try { action(); } catch (error) {
    writeFileSync(join(dir, 'project.json'), before);
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Refusal).code).toBe(code);
    return error as Refusal;
  }
  throw new Error(`expected ${code}`);
}

/** Commit `<dir>/project.json` in the repo at `root` (created when absent): restart needs the record clean at HEAD. */
export function commit(dir: string, root = dir): void {
  const identity = gitEnv({ name: 'Synthetic Owner', email: 'owner@example.com' });
  const git = (...args: string[]): void => { const r = run(['git', ...args], root, identity); if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`); };
  if (!existsSync(join(root, '.git'))) {
    git('init', '-q');
    git('config', 'user.name', 'Synthetic Owner');
    git('config', 'user.email', 'owner@example.com');
  }
  git('add', '--', relative(root, join(dir, 'project.json')));
  if (run(['git', 'diff', '--cached', '--quiet'], root, identity).code !== 0) {
    git('commit', '-q', '-m', 'record');
  }
}
export const restartArgs = (dir: string, reason = 'restart'): string[] => [dir, '--by', 'owner', ...ownerChatArgs(words(dir, reason))];

/** The filled example: ledger row T1, the draft `example` (parts receipt, no report) and `lantern` (T1 pass). */
export const example = (): string => fixture(() => {}, 'example-numbered/example-project.json');
export const noteRef = 'corrections[response]';
export const noteQuote = 'Keep the precise words.';
export const exampleWithCorrection = (): string => {
  const root = join(import.meta.dir, 'fixtures/correction-api-path/parts');
  const stored = load(root);
  const dir = fixture(project => { project.corrections = stored.corrections; }, 'example-numbered/example-project.json');
  for (const arm of ['source', 'outcome']) {
    cpSync(join(root, 'evidence', arm), join(dir, 'evidence', arm), { recursive: true, force: false, errorOnExist: true });
  }
  return dir;
};
export const manifest = (dir: string, id: string): string => sha(readFileSync(join(dir, `derived/drafts/${id}/input/parts.json`)));

/** A labelled draft with the example's producer bytes under derived/drafts/<id>/. */
export function copyDraft(dir: string, id: string): void { cpSync(join(dir, 'derived/drafts/example'), join(dir, `derived/drafts/${id}`), { recursive: true }); }
export function report(dir: string, id: string, rows: Record<string, string> | JsonObject[], build = manifest(dir, id)): string {
  const path = `evidence/fix-ledger/${id}.json`;
  mkdirSync(join(dir, 'evidence/fix-ledger'), { recursive: true });
  writeFileSync(join(dir, path), `${JSON.stringify({ schema: FIX_LEDGER_REPORT_SPEC, build: { dir: `derived/drafts/${id}/out`, manifest_sha256: build }, script_sha256: sha('synthetic'),
    rows: Array.isArray(rows) ? rows : Object.entries(rows).map(([row, result]) => ({ id: row, result, measured: 1, bar: 'synthetic bar', reason: null, extra: true })) })}\n`);
  return path;
}
export const draftArgs = (dir: string, id: string, ...extra: string[]): string[] => [id, dir, '--config', `derived/drafts/${id}/config.json`, '--from', `derived/drafts/${id}/out`, '--parts', `derived/drafts/${id}/input`, '--json', ...extra];
export const record = (dir: string, id: string, ...extra: string[]): JsonObject => { step(); return JSON.parse(seedRetainedDraft(draftArgs(dir, id, ...extra), testClock.now()).stdout) as JsonObject; };
export const addRow = (dir: string, id: string, note = noteRef, quote = noteQuote): void => {
  const file = words(dir, quote); step();
  ledgerCommand(['add', id, dir, '--by', 'agent', '--check', `${id}-check`, '--bar', 'synthetic bar', '--note', note, '--verbatim-file', file], testClock.now());
};
