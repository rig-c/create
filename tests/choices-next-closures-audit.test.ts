import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_NOW as now } from '../scripts/example-time.ts';
import type { Item } from '../src/check.ts';
import { assembleFragments, CHOICE_SPEC, OPTIONS_SPEC, selection, validateSet } from '../src/choices.ts';
import { checkCommentClosures, prepareCommentClosure } from '../src/comment-closures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { nextProject } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';

const roots: string[] = [];
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'closure-audit-'));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function refuses(code: string, action: () => unknown): void {
  let failure: unknown;
  try { action(); } catch (error) { failure = error; }
  expect(failure).toMatchObject({ code });
}

const shown = { label: 'Centered', effect: 'Keep framing' };
const pick = { ask: 'frame', option_id: 'center', shown };
const option = { id: 'center', kind: 'value', fragment: 1, recommended: true, reason: 'Fits', ...shown };
const options = [option, { ...option, id: 'wide', recommended: false },
  ...['other', 'auto'].map(kind => ({ id: kind, kind, recommended: false, ...shown }))];
const ask = { id: 'frame', prompt: 'Frame?', options };
const set = { schema: OPTIONS_SPEC, id: 'set', question: 'frame', stage: 'interview',
  drafted_by: 'agent', drafted_at: '2026-12-05T00:00:00Z', context: {}, asks: [ask], assembly: { rule: 'single' } };

test('ambiguous IDs and unknown option kinds cannot enter a retained set', () => {
  const item: Item = { id: 'frame', kind: 'framing', path: 'frame', record: {}, raw: null, state: { state: 'silent' } };
  validateSet({}, item, set);
  for (const patch of [{ id: 'wide' }, { kind: 'unknown' }, { recommended: 'yes' }]) {
    refuses('INTERVIEW_OPTIONS_INVALID', () => validateSet({}, item,
      { ...set, asks: [{ ...ask, options: [{ ...option, ...patch }, ...options.slice(1)] }] }));
  }
});

test('empty, repeated, non-scalar and blank Other picks cannot select a value', () => {
  expect(selection(set, { spec: CHOICE_SPEC, picks: [pick] }).value).toBe(1);
  for (const picks of [[], [pick, pick], [{ ...pick, option_id: ['center'] }],
    [{ ...pick, option_id: 'other', other_text: '  ' }]]) {
    refuses('INTERVIEW_CHOICE_INVALID', () => selection(set, { spec: CHOICE_SPEC, picks }));
  }
});

test('prototype keys stay own data and collisions refuse', () => {
  const fragment = { ['__proto__']: { injected: true } };
  const merged = assembleFragments('merge', [fragment]);
  expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
  expect(Object.entries(merged as JsonObject)).toEqual([['__proto__', { injected: true }]]);
  refuses('INTERVIEW_CHOICE_INVALID', () => assembleFragments('merge', [fragment, fragment]));
});

test('next refuses missing and malformed project bytes', () => {
  const dir = scratch();
  refuses('PROJECT_JSON_MISSING', () => nextProject(dir, now));
  writeFileSync(join(dir, 'project.json'), '{');
  refuses('PROJECT_JSON_INVALID', () => nextProject(dir, now));
});

for (const [path, code] of [
  ['evidence/interview/post_composition.json', 'INTERVIEW_OPTIONS_FILE'],
  ['outputs/rig/images/face.png', 'CURRENT_RIG_FILES_CHANGED'],
] as const) {
  test(`next withdraws acceptance when the recorded file disappears: ${path}`, () => {
    const dir = scratch();
    cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
    expect(nextProject(dir, now).accepted).toBe(true);
    rmSync(join(dir, path));
    const report = nextProject(dir, now);
    expect(report.accepted).toBe(false);
    expect(report.refusals.map(row => row.code)).toContain(code);
  });
}

const bytes = '{}';
const actSha256 = jobHash(bytes);
const input = { comment: 0, by: 'agent', actSha256, ownerOptions: {}, afterSpecs: [] };
test('closure writer refuses traversal, duplicates, absent bindings, unknown comments and missing relay', () => {
  const dir = scratch();
  const spec = `a=${actSha256}`;
  refuses('COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED', () => prepareCommentClosure(dir, {}, now,
    { ...input, noChange: true, by: 'owner', reason: 'Keep it' }));
  for (const afterSpecs of [[], [spec, spec], [`../${spec}`], [spec]]) {
    refuses('COMMENT_CLOSURE_INVALID', () => prepareCommentClosure(dir, {}, now, { ...input, afterSpecs }));
  }
  refuses('COMMENT_CLOSURE_INVALID', () => prepareCommentClosure(dir, {}, now,
    { ...input, noChange: true, reason: '  ' }));
});

test('closure verification checks the actual file and rejects malformed markers', () => {
  const dir = scratch();
  const row = { comment: 0, by: 'agent', act_sha256: actSha256, at: new Date(now).toISOString(),
    after: [{ path: 'a', sha256: jobHash('changed') }] };
  const findings = (closure: JsonObject) => checkCommentClosures(dir, {
    comments: [{ at: row.at, saw: [{ path: 'a', sha256: jobHash('before') }] }],
    review_acts: [{ kind: 'comments', comment: 0, bytes, sha256: actSha256 }],
    comment_closures: [closure],
  }, now, 0).findings;
  const invalid = [{ code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[0]' }];
  expect(findings(row)).toMatchObject(invalid);
  writeFileSync(join(dir, 'a'), 'different');
  expect(findings(row)).toMatchObject(invalid);
  writeFileSync(join(dir, 'a'), 'changed');
  expect(findings(row)).toEqual([]);
  expect(findings({ ...row, no_change: false })).toMatchObject(invalid);
  expect(findings({ ...row, response_scope_required: false })).toMatchObject(invalid);
});
