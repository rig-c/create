import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { literalFile } from '../src/choices-files.ts';
import { intakeCommand, intakeReportCommand, readIntakeReport } from '../src/intake.ts';
import { checkInterviewCommentClosures } from '../src/interview-comment-closures.ts';
import { isInterviewPublication } from '../src/interview-publication.ts';
import { isStrictUtcInstant, parseStrictIsoClock } from '../src/iso-clock.ts';
import type { JsonObject } from '../src/templates.ts';

const tempDirs: string[] = [];
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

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

test('iso-clock rejects calendar rollover and out-of-range clock fields', () => {
  expect(Number.isFinite(parseStrictIsoClock('2026-11-28T12:34:56Z'))).toBe(true);
  expect(Number.isFinite(parseStrictIsoClock('2026-11-28T12:34:56+09:00'))).toBe(true);
  expect(Number.isNaN(parseStrictIsoClock('2026-02-29T00:00:00Z'))).toBe(true);
  expect(Number.isNaN(parseStrictIsoClock('2026-02-31T00:00:00Z'))).toBe(true);
  expect(Number.isNaN(parseStrictIsoClock('2026-04-31T00:00:00Z'))).toBe(true);
  expect(Number.isNaN(parseStrictIsoClock('2026-11-28T24:00:00Z'))).toBe(true);
  expect(Number.isNaN(parseStrictIsoClock('2026-11-28T12:60:00Z'))).toBe(true);
  expect(Number.isNaN(parseStrictIsoClock('2026-11-28T12:00:00+25:00'))).toBe(true);
  expect(Number.isNaN(parseStrictIsoClock('2026-11-28'))).toBe(true);
  expect(Number.isNaN(parseStrictIsoClock('1'))).toBe(true);

  expect(isStrictUtcInstant('2026-11-28T12:34:56Z')).toBe(true);
  expect(isStrictUtcInstant('2026-11-28T12:34:56+09:00')).toBe(false);
  expect(isStrictUtcInstant('2026-02-29T00:00:00Z')).toBe(false);
});

test('readIntakeReport rejects invalid UTF-8, duplicate keys, and rounded integers', () => {
  const dir = makeTemp('create-intake-json-');
  const dup = Buffer.from('{"spec":"rig-parts/head-crop-preflight/1","spec":"rig-parts/head-crop-preflight/1"}');
  writeFileSync(join(dir, 'dup.json'), dup);
  expect(() => readIntakeReport(dir, { path: 'dup.json', sha256: sha(dup) })).toThrow();

  const badUtf8 = Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]);
  writeFileSync(join(dir, 'bad.json'), badUtf8);
  expect(() => readIntakeReport(dir, { path: 'bad.json', sha256: sha(badUtf8) })).toThrow();

  const rounded = Buffer.from('{"spec":"rig-parts/head-crop-preflight/1","drawn_alpha_above":8,"pixel_grid":"full-run","head_box":[0,0,9007199254740993,10],"source_canvas":{"w":10,"h":10},"run_canvas":{"w":10,"h":10},"registration":{"scale_source_per_run":1,"pad_left":0,"pad_top":0},"layers":[]}');
  writeFileSync(join(dir, 'rounded.json'), rounded);
  expect(() => readIntakeReport(dir, { path: 'rounded.json', sha256: sha(rounded) })).toThrow('loses precision');
});

test('intakeReportCommand rejects NUL and lone surrogates in --parts-version and --by', () => {
  const dir = makeTemp('create-intake-cli-');
  expect(() => intakeReportCommand([
    dir, '--id', 'r1', '--report', 'r.json', '--sha256', 'a'.repeat(64),
    '--parts-version', '1.0\0', '--by', 'agent',
  ], Date.UTC(2026, 10, 28))).toThrow(expect.objectContaining({ code: 'INTAKE_REPORT_INVALID' }));
  expect(() => intakeReportCommand([
    dir, '--id', 'r1', '--report', 'r.json', '--sha256', 'a'.repeat(64),
    '--parts-version', '1.0', '--by', '\uD800agent',
  ], Date.UTC(2026, 10, 28))).toThrow(expect.objectContaining({ code: 'INTAKE_REPORT_INVALID' }));
  expect(() => intakeCommand([dir, '--unknown'])).toThrow(expect.objectContaining({ code: 'INTAKE_REPORT_INVALID' }));
});

test('isInterviewPublication rejects rollover clocks, sparse sets, and non-literal paths', () => {
  const digest = 'a'.repeat(64);
  const goodSet = { questionId: 'q1', setId: 's1', path: 'evidence/q1.json', sha256: digest };
  expect(isInterviewPublication({ publishedAt: '2026-11-28T00:00:00Z', sets: [goodSet] })).toBe(true);
  expect(isInterviewPublication({ publishedAt: '2026-02-29T00:00:00Z', sets: [goodSet] })).toBe(false);

  const sparse = [] as unknown as typeof goodSet[];
  sparse[1] = goodSet;
  expect(isInterviewPublication({ sets: sparse })).toBe(false);

  for (const badPath of ['../q.json', '/abs.json', 'a\\b.json', 'a\0b.json', '\uD800.json', ' a.json', 'a//b.json']) {
    expect(isInterviewPublication({ sets: [{ ...goodSet, path: badPath }] }), badPath).toBe(false);
  }
});

test('checkInterviewCommentClosures rejects rollover clocks and NUL/lone-surrogate fields', () => {
  const dir = makeTemp('create-closure-');
  const project: JsonObject = {
    interview_comment_closures: [{
      jobId: 'j1',
      actId: 'a1',
      question: 'q1',
      order: 1,
      by: 'agent',
      at: '2026-02-29T00:00:00Z',
      reason: 'ok\0',
      resolution: { kind: 'no-change' },
    }],
  };
  const result = checkInterviewCommentClosures(dir, project, [], Date.UTC(2026, 10, 28));
  expect(result.findings.some(f => f.code === 'INTERVIEW_COMMENT_CLOSURE_INVALID')).toBe(true);
});

test('literalFile explicitly refuses NUL and backslash paths', () => {
  const dir = makeTemp('create-literal-');
  expect(() => literalFile(dir, 'a\0b.json')).toThrow('expected literal project-relative file path');
  expect(() => literalFile(dir, 'a\\b.json')).toThrow('expected literal project-relative file path');
});
