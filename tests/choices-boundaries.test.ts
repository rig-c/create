import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ctx, Item } from '../src/check.ts';
import {
  CHOICE_SPEC, OPTIONS_SPEC, assembleFragments, checkChoiceConstraints, checkChoices,
  interviewPickTimeFinding, optionContextFiles, optionFile, postOptionRigWasReplaced,
  refusalBaseline, selection, sha256, validateContext, validateSet,
} from '../src/choices.ts';
import { validateAnsweredContext } from '../src/choices-context.ts';
import type { Json, JsonObject } from '../src/templates.ts';

const roots: string[] = [];
const at = '2026-12-28T12:00:00.000Z';
const now = Date.parse(at);
const shown = { label: 'Keep', effect: 'Keep the current framing' };
const pick = { ask: 'reference', option_id: 'keep', shown };
const item: Item = {
  id: 'reference', kind: 'framing', path: 'interview.framing[reference].answer',
  record: {}, raw: null, state: { state: 'silent' },
};

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'choices-boundaries-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function bind(dir: string, path: string, source: string | Buffer) {
  const bytes = typeof source === 'string' ? Buffer.from(source) : source;
  writeFileSync(join(dir, path), bytes);
  return { path, sha256: sha256(bytes) };
}

function setWith(fragment: Json = 1): JsonObject {
  return {
    schema: OPTIONS_SPEC, id: 'set-1', question: item.id, stage: 'interview',
    drafted_by: 'agent', drafted_at: at, context: {}, assembly: { rule: 'single' },
    asks: [{ id: item.id, prompt: 'What framing?', options: [
      { id: 'keep', kind: 'value', fragment, reason: 'Fits', recommended: true, ...shown },
      { id: 'wide', kind: 'value', fragment: 2, recommended: false, ...shown },
      { id: 'other', kind: 'other', recommended: false, ...shown },
      { id: 'auto', kind: 'auto', recommended: false, ...shown },
    ] }],
  };
}

function pickFrom(set: JsonObject, picks: Json[] = [pick]) {
  return selection(set, { spec: CHOICE_SPEC, picks });
}

test('a waypoint with no applicable asks cannot register an empty delegation', () => {
  for (const id of ['unknown_waypoint', 'constructor', '__proto__']) {
    const set = { ...setWith(), question: id, asks: [], assembly: { rule: 'merge' } };
    const waypoint: Item = { ...item, id, kind: 'waypoint' };
    expect(() => validateSet({}, waypoint, set)).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));
  }
});

test('an empty selection cannot be classified as an all-Auto pick', () => {
  const set = { ...setWith(), asks: [], assembly: { rule: 'concat' } };
  expect(() => pickFrom(set, [])).toThrow(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID' }));
});

test('an exact choice keeps its fragment and rejects blank, repeated or non-scalar selectors', () => {
  const set = setWith();
  expect(pickFrom(set)).toMatchObject({ value: 1, delegated: false });
  for (const picks of [[], [pick, pick], [{ ...pick, option_id: '' }], [{ ...pick, option_id: ['keep'] }]]) {
    expect(() => pickFrom(set, picks)).toThrow(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID' }));
  }
});

test('option files refuse malformed JSON, escaped duplicate keys and invalid UTF-8', () => {
  const dir = scratch();
  const sources = ['{"id":1,"\\u0069d":2}', '{"asks":[', '{"value":NaN}', '{"value":Infinity}',
    Buffer.concat([Buffer.from('{"label":"'), Buffer.from([0xff]), Buffer.from('"}')])];
  for (const source of sources) {
    const binding = bind(dir, 'set.json', source);
    expect(() => optionFile(dir, binding)).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
  }
});

test('retained option integers must not round before selecting a fragment', () => {
  const dir = scratch();
  const template = JSON.stringify(setWith('numeric-token'));
  const binding = bind(dir, 'set.json', template.replace('"numeric-token"', '9007199254740993'));
  expect(() => optionFile(dir, binding)).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
});

test('safe integers and finite scientific floats remain selectable, while overflowing fragments refuse', () => {
  const dir = scratch();
  const source = JSON.stringify({ ...setWith('numeric-token'), note: '9007199254740993' });
  for (const [token, value] of [['9007199254740991', Number.MAX_SAFE_INTEGER], ['1e308', 1e308]] as const) {
    const binding = bind(dir, 'set.json', source.replace('"numeric-token"', token));
    const { set } = optionFile(dir, binding);
    validateSet({}, item, set);
    expect(pickFrom(set).value).toBe(value);
  }
  const overflow = optionFile(dir, bind(dir, 'set.json', source.replace('"numeric-token"', '1e309'))).set;
  expect(() => validateSet({}, item, overflow)).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));
});

test('a retained option file must be regular, literal and bound to its exact bytes', () => {
  const dir = scratch();
  const outside = scratch();
  const source = JSON.stringify(setWith());
  const binding = bind(dir, 'set.json', source);
  bind(outside, 'set.json', source);
  symlinkSync(binding.path, join(dir, 'link.json'));
  symlinkSync(outside, join(dir, 'outside'));
  for (const path of ['link.json', 'outside/set.json', '../set.json', 'set.json\0', String.fromCharCode(0xD800)]) {
    expect(() => optionFile(dir, { ...binding, path })).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
  }
  expect(() => optionFile(dir, { ...binding, sha256: '0'.repeat(64) }))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
});

test('merge treats constructor and __proto__ as own JSON data', () => {
  const fragment = { ['__proto__']: { kept: true }, constructor: 'authored' };
  const merged = assembleFragments('merge', [fragment]);
  expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
  expect(Object.entries(merged as JsonObject)).toEqual([['__proto__', { kept: true }], ['constructor', 'authored']]);
  expect(() => assembleFragments('merge', [fragment, fragment]))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID' }));
});

test('pending post options cannot claim source inputs as their rig context', () => {
  const dir = scratch();
  const binding = bind(dir, 'painting.png', 'immutable source');
  const project = { inputs: [binding] };
  const base = setWith();
  const set: JsonObject = { ...base, question: 'post_composition', stage: 'post-interview',
    drafted_at: '2026-11-28T12:00:00.000Z',
    asks: [{ ...(base.asks as JsonObject[])[0]!, id: 'post_composition' }],
    context: { kind: 'inputs', files: [binding] } };
  const record = { pending_options: bind(dir, 'set.json', JSON.stringify(set)) };
  const ctx: Ctx = { dir, project, items: [{ ...item, id: 'post_composition', kind: 'post',
    path: 'interview.post.items[post_composition].guide', record }],
    refusals: [], warnings: [], signoffs: [], steps: [], stage: 'direction', effectiveStage: 'post-interview',
    collection: null, predatesPartsReview: null };
  checkChoices(ctx);
  expect(ctx.refusals).toContainEqual(expect.objectContaining({
    code: 'INTERVIEW_OPTIONS_STALE', path: 'interview.post.items[post_composition].guide.pending_options',
  }));
});

test('retained input context permits appended declarations but requires a valid draft clock', () => {
  const dir = scratch();
  const first = bind(dir, 'first.png', 'immutable source');
  const later = bind(dir, 'later.png', 'appended source');
  const project = { inputs: [first, later] };
  const set = { ...setWith(), context: { kind: 'inputs', files: [first] } };
  expect(() => validateContext(dir, project, set, now)).not.toThrow();
  expect(() => validateContext(dir, project, { ...set, drafted_at: 'bad clock' }, now))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));
  writeFileSync(join(dir, first.path), 'changed source');
  expect(() => validateContext(dir, project, set, now))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));
});

test('sealed current-rig context keeps astral filenames and refuses unrepresentable paths', () => {
  const dir = scratch();
  const digest = 'a'.repeat(64);
  const set = (path: string) => ({ ...setWith(), stage: 'post-interview', context: {
    kind: 'current-rig', target: { subject: 'current.rig', record_sha256: digest, files_sha256: digest },
    run: { path: 'outputs/rig/run.json', sha256: digest }, config: { path, sha256: digest },
  } });
  expect(() => validateAnsweredContext(dir, {}, set('specs/rig-🪶.json'), now)).not.toThrow();
  for (const char of [String.fromCharCode(0xD800), String.fromCharCode(0xDC00), '\0']) {
    expect(() => validateAnsweredContext(dir, {}, set(`specs/rig-${char}.json`), now))
      .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));
  }
});

test('boundary checks reject missing accepted_parts, sparse arrays, NaN clocks, and missing assembly/option bindings', () => {
  expect(() => optionContextFiles({ kind: 'parts' })).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));

  const sparseBaseline = new Array(1);
  expect(() => refusalBaseline({ refusal_baseline: sparseBaseline as unknown as Json[] }))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID' }));

  const sparseAsks = new Array(2);
  sparseAsks[0] = 'reference';
  expect(() => validateSet({}, item, {
    ...setWith(),
    constraints: [{ asks: sparseAsks as unknown as Json[], allowed: [['keep', 'keep']] }],
  })).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));

  const dir = scratch();
  const first = bind(dir, 'first.png', 'immutable source');
  const sparseFiles = new Array(2);
  sparseFiles[0] = first;
  expect(() => validateContext(dir, { inputs: [first] }, {
    ...setWith(),
    context: { kind: 'inputs', files: sparseFiles as unknown as Json[] },
  }, now)).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));

  expect(postOptionRigWasReplaced(dir, { current: { rig: { at: 'bad' } } }, {
    ...setWith(), stage: 'post-interview', context: { kind: 'rig', rig_version: 1 },
  }, { kind: 'current-rig', target: { subject: 'current.rig' } })).toBe(true);
  expect(postOptionRigWasReplaced(dir, {}, {
    ...setWith(), stage: 'post-interview', context: { kind: 'current-rig', target: 'bad' },
  }, { kind: 'current-rig', target: { subject: 'current.rig' } })).toBe(true);

  expect(interviewPickTimeFinding(
    { source: 'owner chat, relayed', said_at: 'not-a-date' },
    setWith(),
    'interview.framing[reference].answer',
  )).toEqual(expect.objectContaining({ code: 'INTERVIEW_PICK_PREDATES_OPTIONS' }));

  expect(() => selection({ ...setWith(), assembly: null }, { spec: CHOICE_SPEC, picks: [pick] }))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));
  expect(() => checkChoiceConstraints({
    ...setWith(),
    constraints: [{ asks: ['reference', 'other_ask'], allowed: [['keep', 'wide']] }],
  }, { spec: CHOICE_SPEC, picks: [pick] }, new Map([['reference', 1], ['other_ask', 2]])))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_CHOICE_CONSTRAINT' }));
});
