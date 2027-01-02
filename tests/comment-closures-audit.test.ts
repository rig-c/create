import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type JsonObject } from '../src/templates.ts';
import { agentCommentClosureLines, checkCommentClosures, parseAfterFlag, prepareCommentClosure } from '../src/comment-closures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { commentEntry } from '../src/comment-record.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { buildCommentAct } from './comment-closures-fixture.ts';

const closureNow = Date.parse('2026-12-01T12:00:00Z');
const closureFile = 'outputs/rig/skeleton.model.json';
const closureHash = jobHash('changed');
const closureSpec = `${closureFile}=${closureHash}`;
const closureInvalid = expect.objectContaining({ code: 'COMMENT_CLOSURE_INVALID' });
const closureBytes = JSON.stringify({
  ...buildCommentAct(join(import.meta.dir, '../templates'), {
    modelPath: closureFile, modelSha: jobHash('before'), manifestPath: 'outputs/parts/parts.json',
    manifestSha: jobHash('manifest'), partSha: jobHash('image'),
  }),
  at: new Date(closureNow - 1000).toISOString(),
});

function closureCase(bytes = closureBytes) {
  const act = decodeReviewAct(closureBytes, 'comments');
  const sha256 = jobHash(bytes);
  const entry = commentEntry(act, 'user', null);
  const receipt = { schema: 'rig-create/review-act@1', kind: 'comments', comment: 0, bytes, sha256, jobId: act.jobId, actId: act.actId };
  const project = { comments: [entry], review_acts: [receipt] };
  const row = { comment: 0, act_sha256: sha256, by: 'agent', at: new Date(closureNow).toISOString(),
    after: [], no_change: true as const, reason: 'Keep this view.' };
  const input = { comment: 0, actSha256: sha256, by: 'agent', ownerOptions: {}, afterSpecs: [], noChange: true, reason: row.reason };
  return { project, row, input };
}

function expectInvalidClosure(project: JsonObject, dir = '.', verify?: number, now = closureNow) {
  const result = checkCommentClosures(dir, project, now, verify);
  expect(result.findings.map(({ code, path }) => ({ code, path }))).toEqual([
    { code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[0]' },
  ]);
  expect(result.closed.size).toBe(0);
}

for (const [label, bytes] of [
  ['malformed JSON', closureBytes.slice(0, -1)],
  ['non-object JSON', '[]'],
  ['duplicate key', closureBytes.replace('"text":', '"text":"hidden","text":')],
  ['escaped duplicate key', closureBytes.replace('"text":', '"te\\u0078t":"hidden","text":')],
  ['unpaired surrogate', closureBytes.replace('"text":"', '"text":"\ud800')],
] as const) {
  test(`comment closure – stored closure rejects hash-matched ${label}`, () => {
    const { project, row } = closureCase(bytes);
    expectInvalidClosure({ ...project, comment_closures: [row] });
  });
}

test('comment closure – new closure rejects ambiguous retained words before projection', () => {
  const { project, input } = closureCase(closureBytes.replace('"text":', '"te\\u0078t":"hidden","text":'));
  expect(() => prepareCommentClosure('.', project, closureNow, input)).toThrow(closureInvalid);
});

test('comment closure – non-string after flag has a named refusal', () => {
  for (const value of [null, NaN, Infinity, { toString: 0 }]) {
    expect(() => parseAfterFlag(value as unknown as string)).toThrow(closureInvalid);
  }
});

test('comment closure – sparse and non-array after arguments have a named refusal', () => {
  const { project, input } = closureCase();
  for (const afterSpecs of [new Array<string>(2), null, closureSpec, [null]]) {
    expect(() => prepareCommentClosure('.', project, closureNow,
      { ...input, noChange: false, afterSpecs: afterSpecs as string[] })).toThrow(closureInvalid);
  }
});

test('comment closure – no-change cannot be selected by truthy coercion', () => {
  const { project, input } = closureCase();
  for (const noChange of [[false], 'false', 1]) {
    expect(() => prepareCommentClosure('.', project, closureNow, { ...input, noChange: noChange as unknown as boolean }))
      .toThrow(closureInvalid);
  }
});

test('comment closure – malformed owner option containers cannot stand for absent flags', () => {
  const { project, input } = closureCase();
  for (const ownerOptions of [[], null, 0]) {
    expect(() => prepareCommentClosure('.', project, closureNow, { ...input, ownerOptions: ownerOptions as unknown as Record<string, string> }))
      .toThrow(closureInvalid);
  }
});

test('comment closure – invalid writer clock has a named refusal', () => {
  const { project, input } = closureCase();
  for (const now of [NaN, Infinity, -Infinity, Number.MAX_VALUE]) {
    expect(() => prepareCommentClosure('.', project, now, input)).toThrow(closureInvalid);
  }
});

test('comment closure – non-finite check clock cannot admit a stored closure', () => {
  const { project, row } = closureCase();
  expectInvalidClosure({ ...project, comment_closures: [row] }, '.', undefined, Infinity);
});

test('comment closure – invalid reasons cannot impersonate agent explanations', () => {
  const { project, row } = closureCase();
  for (const reason of [[row.reason], { toString: null }]) {
    const stored = { ...project, comment_closures: [{ ...row, reason }] };
    expectInvalidClosure(stored);
    expect(agentCommentClosureLines(stored)).toEqual([]);
  }
});

test('comment closure – unambiguous escaped words close and replay', () => {
  const { project, input, row } = closureCase(closureBytes.replace('"text":', '"te\\u0078t":'));
  expect(prepareCommentClosure('.', project, closureNow, input)).toEqual({ row, index: 0, replay: false });
  const stored = { ...project, comment_closures: [row] };
  expect(prepareCommentClosure('.', stored, closureNow + 1, input)).toEqual({ row, index: 0, replay: true });
  expect(agentCommentClosureLines(stored)).toHaveLength(1);
});

test('comment closure – sparse rows, shadow keys and non-scalar identities refuse', () => {
  const { project, row } = closureCase();
  expectInvalidClosure({ ...project, comment_closures: new Array<JsonObject>(1) });
  for (const key of ['__proto__', 'constructor', 'toString']) {
    expectInvalidClosure({ ...project, comment_closures: [{ ...row, [key]: true }] });
  }
  for (const comment of [NaN, Infinity, [0], '0']) expectInvalidClosure({ ...project, comment_closures: [{ ...row, comment }] });
  for (const act_sha256 of [[row.act_sha256], { toString: 0 }]) {
    expectInvalidClosure({ ...project, comment_closures: [{ ...row, act_sha256 }] });
  }
  for (const after of [new Array<JsonObject>(1), [{ path: [closureFile], sha256: closureHash }]]) {
    const changed = { comment: 0, act_sha256: row.act_sha256, by: row.by, at: row.at, after };
    expectInvalidClosure({ ...project, comment_closures: [changed] });
  }
});

test('comment closure – after rejects malformed paths and duplicate bindings but accepts literal names', () => {
  for (const path of ['../outside', 'bad\ud800', 'a\0b']) {
    expect(() => parseAfterFlag(`${path}=${closureHash}`)).toThrow(closureInvalid);
  }
  for (const path of ['__proto__', 'constructor', 'toString', 'a=b/🌱']) {
    expect(parseAfterFlag(`${path}=${closureHash}`)).toEqual({ path, sha256: closureHash });
  }
  const { project, input } = closureCase();
  expect(() => prepareCommentClosure('.', project, closureNow, { ...input, noChange: false, afterSpecs: [closureSpec, closureSpec] }))
    .toThrow(closureInvalid);
});

test('comment closure – file and ancestor symlink escapes fail even with matching bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'closure-links-'));
  try {
    const { project, row } = closureCase();
    const changed = { comment: 0, act_sha256: row.act_sha256, by: row.by, at: row.at, after: [{ path: closureFile, sha256: closureHash }] };
    const stored = { ...project, comment_closures: [changed] };
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'skeleton.model.json'), 'changed');
    for (const kind of ['file', 'ancestor', 'regular']) {
      const dir = join(root, kind);
      mkdirSync(join(dir, 'outputs'), { recursive: true });
      if (kind === 'ancestor') symlinkSync(outside, join(dir, 'outputs/rig'));
      else {
        mkdirSync(join(dir, 'outputs/rig'));
        if (kind === 'file') symlinkSync(join(outside, 'skeleton.model.json'), join(dir, closureFile));
        else writeFileSync(join(dir, closureFile), 'changed');
      }
      if (kind === 'regular') expect(checkCommentClosures(dir, stored, closureNow, 0).findings).toEqual([]);
      else expectInvalidClosure(stored, dir, 0);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('comment closure – anchored agent closure warns and a claimed incomplete reply refuses', () => {
  const { project, row } = closureCase();
  const anchored = { ...project, comments: [{ ...project.comments[0], comments: [{ anchor: { id: 'pin' } }] }] };
  const legacy = checkCommentClosures('.', { ...anchored, comment_closures: [row] }, closureNow);
  expect(legacy.warnings.map(f => f.code)).toEqual(['COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED']);
  expect([...legacy.closed]).toEqual([0]);
  const claimed = checkCommentClosures('.', { ...anchored, comment_closures: [{ ...row, by: 'owner' }] }, closureNow);
  expect(claimed.findings.map(f => f.code)).toEqual(['COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED']);
  expect(claimed.closed.size).toBe(0);
});
