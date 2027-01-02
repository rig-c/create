import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHOICE_SPEC, OPTIONS_SPEC } from '../src/choices-specs.ts';
import { gitIdentityArgs } from '../src/git-identity.ts';
import { planCommand } from '../src/plan-writers.ts';
import { baselineWorktreeFile } from '../src/project-step-commit-baseline.ts';
import { cleanToken } from '../src/project-step-commit-subject.ts';
import { retainedCurrentRigActPath, retainedRigActPath } from '../src/review-act-paths.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';

const tempDirs: string[] = [];

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

test('leaf helpers expose exact specs, act paths, and git identity args', () => {
  expect(OPTIONS_SPEC).toBe('rig-create/interview-options@1');
  expect(CHOICE_SPEC).toBe('rig-create/interview-choice@1');
  expect(retainedRigActPath(2, 'a'.repeat(64))).toBe(`evidence/v2/${'a'.repeat(64)}.act.json`);
  expect(retainedCurrentRigActPath('b'.repeat(64))).toBe(`evidence/current-rig/${'b'.repeat(64)}.act.json`);

  const dir = makeTemp('create-git-id-');
  const identity = gitIdentityArgs(dir);
  expect(Array.isArray(identity.args)).toBe(true);
  expect(typeof identity.fallback).toBe('boolean');
});

test('baselineWorktreeFile rejects escaping, absolute, control, backslash, and lone-surrogate paths', () => {
  const dir = makeTemp('create-baseline-path-');
  writeFileSync(join(dir, 'ok.json'), '{}');
  expect(baselineWorktreeFile(dir, 'ok.json')).toBe(join(dir, 'ok.json'));
  for (const bad of ['', '/etc/passwd', '../escape.json', './ok.json', 'a//b.json', 'a\\b.json', 'a\0b.json', 'a\nb.json', '\uD800.json']) {
    expect(baselineWorktreeFile(dir, bad), JSON.stringify(bad)).toBeUndefined();
  }
});

test('cleanToken strips control characters and unpaired surrogates', () => {
  expect(cleanToken('parts:\x01\x1f\x7f\uD800  add\tface\n')).toBe('parts: add face');
});

test('stepStatusEntry and planCommand reject non-finite timestamps and non-canonical --order', () => {
  expect(() => stepStatusEntry({ phase: 'rig', id: 'bones' }, 'in-progress', 'agent', Number.NaN)).toThrow('finite epoch ms');
  expect(() => planCommand(['add', 's1', '--by', 'agent', '--phase', 'rig', '--order', '1', '--does', 'd', '--produces', 'p', '--rests-on', 'a', '--bar', 'b'], Number.POSITIVE_INFINITY))
    .toThrow(expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }));
  for (const badOrder of ['', '   ', '1e5', '-0', '0x10', '01']) {
    expect(() => planCommand(['add', 's1', '--by', 'agent', '--phase', 'rig', '--order', badOrder, '--does', 'd', '--produces', 'p', '--rests-on', 'a', '--bar', 'b'], Date.UTC(2026, 10, 28)), JSON.stringify(badOrder))
      .toThrow(expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }));
  }
});
