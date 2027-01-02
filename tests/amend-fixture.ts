import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectSignoffs } from '../src/check.ts';
import { Refusal } from '../src/refusal.ts';
import { collectReopens, liveSignoff } from '../src/reopen.ts';
import type { JsonObject } from '../src/templates.ts';
import { amendCommand } from './clock.ts';

export const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
export const save = (dir: string, p: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);

export function words(dir: string): string {
  const file = join(dir, 'words.txt');
  writeFileSync(file, '\uFEFFReplace the synthetic panel.\r\n');
  return file;
}

export function amend(dir: string, stage = 'parts', extra: string[] = []): void {
  writeFileSync(join(dir, 'replacement.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  amendCommand([stage, dir, '--kind', 'part', '--target', 'panel', '--change', 'replacement.svg', '--by', 'owner', '--verbatim-file', words(dir), ...extra]);
}

export function amendMotion(dir: string): void {
  writeFileSync(join(dir, 'replacement.json'), '{}\n');
  amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'idle', '--change', 'replacement.json', '--by', 'owner', '--verbatim-file', words(dir)]);
}

export function refusal(fn: () => unknown, code: string, exitCode?: number): void {
  try { fn(); throw new Error('expected refusal'); } catch (error) {
    expect(error).toBeInstanceOf(Refusal);
    expect((error as Refusal).code).toBe(code);
    if (exitCode !== undefined) expect((error as Refusal).exitCode).toBe(exitCode);
  }
}

export const nonLive = (p: JsonObject): number[] => {
  const events = collectReopens(p, []);
  return collectSignoffs(p, []).filter(s => !liveSignoff(events, s.stage, s.at)).map(s => s.index);
};
