import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Item } from '../src/check.ts';
import { applicableAsks, assembleFragments, compositionModelIdleDuration, optionFile, OPTIONS_SPEC, sha256, validateContext, validateSet } from '../src/choices.ts';
import { nextCollection } from '../src/next.ts';
import { readTemplate, type Json, type JsonObject } from '../src/templates.ts';
import { dispatchCli } from './dispatch-cli.ts';
import { tempDir } from './helpers.ts';

const item: Item = { kind: 'framing', id: 'frame', path: 'frame', record: {}, raw: null, state: { state: 'silent' } };
const shown = { label: 'Wide', effect: 'Show the background', recommended: false };
const value = { ...shown, id: 'wide', kind: 'value', fragment: 1 };
const options = [value, { ...value, id: 'close', fragment: 2, recommended: true, reason: 'Show detail' },
  ...['other', 'auto'].map(kind => ({ ...shown, id: kind, kind }))];
const draft = { schema: OPTIONS_SPEC, id: 'set', question: item.id, stage: 'interview',
  drafted_by: 'author', drafted_at: '2026-12-01T00:00:00Z', context: {}, assembly: { rule: 'single' },
  asks: [{ id: item.id, prompt: 'Frame?', options }] };

function validateOptions(entries: JsonObject[]) {
  validateSet({}, item, { ...draft, asks: [{ ...draft.asks[0], options: entries }] });
}

test('#1725 assembly rules must be strings even when coercion yields a valid rule', () => {
  validateSet({}, item, draft);
  for (const rule of [['single'], { toString: 1 }, null, 0]) {
    expect(() => validateSet({}, item, { ...draft, assembly: { rule } }))
      .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));
  }
});

test('#1725 an extra option cannot hide behind a non-string kind', () => {
  for (const kind of [['other'], { toString: false }, null, 0]) {
    expect(() => validateOptions([...options, { ...shown, id: 'extra', kind }]))
      .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));
  }
});

test('#1725 offered fragments refuse numeric overflow before it can become null', () => {
  const overflow: Json = JSON.parse('{"points":[1e400]}');
  expect(() => validateOptions([{ ...value, fragment: overflow }, ...options.slice(1)]))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));
});

test('#1725 assembling a contribution refuses nested nonfinite numbers', () => {
  for (const number of [NaN, Infinity, -Infinity]) {
    expect(() => assembleFragments('single', [{ points: [number] }]))
      .toThrow(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID' }));
  }
  expect(assembleFragments('single', [{ points: [0, -0, 1] }])).toEqual({ points: [0, -0, 1] });
});

const shadowKeys = ['__proto__', 'constructor', 'toString'];
test('#1725 inherited names do not supply waypoint asks', () => {
  for (const id of shadowKeys) {
    expect(applicableAsks({}, { ...item, kind: 'waypoint', id })).toEqual([]);
  }
});

test('#1725 merge keeps shadowing own fields and refuses repeated ones', () => {
  const fragments = shadowKeys.map(key => ({ [key]: key }));
  const merged = assembleFragments('merge', fragments) as JsonObject;
  expect(Object.entries(merged)).toEqual(shadowKeys.map(key => [key, key]));
  expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
  for (const fragment of fragments) {
    expect(() => assembleFragments('merge', [merged, fragment]))
      .toThrow(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID' }));
  }
});

function retained(bytes: Buffer) {
  const dir = tempDir();
  const path = 'options.json';
  writeFileSync(join(dir, path), bytes);
  return () => optionFile(dir, { path, sha256: sha256(bytes) });
}

test('#1725 malformed option JSON refuses and distinct escaped keys preserve raw bytes', () => {
  for (const text of ['{', '[]', '{"id":NaN}', '{"id":Infinity}']) {
    expect(retained(Buffer.from(text))).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
  }
  const bytes = Buffer.from('{"\\u0069d":"\\u2603","nested":{"id":"a\\\"b"}}');
  expect(retained(bytes)()).toEqual({ set: { id: '☃', nested: { id: 'a"b' } }, bytes });
});

test('#1725 option files refuse duplicate decoded keys in nested objects', () => {
  for (const key of ['id', '\\u0069d']) {
    const text = '{"asks":[{"id":"first","' + key + '":"last"}]}';
    expect(retained(Buffer.from(text))).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
  }
});

test('#1725 invalid UTF-8 in a retained path cannot become a replacement character', () => {
  const bytes = Buffer.concat([Buffer.from('{"path":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  expect(retained(bytes)).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
});

test('#1725 an unpaired surrogate cannot alias a real replacement-character file', () => {
  const dir = tempDir();
  const bytes = Buffer.from('{}');
  writeFileSync(join(dir, '\ufffd'), bytes);
  const read = (path: string) => optionFile(dir, { path, sha256: sha256(bytes) });
  expect(read('\ufffd').bytes).toEqual(bytes);
  expect(() => read('\ud800')).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
});

test('#1725 both option and live context reads reject links even with matching bytes', () => {
  const dir = tempDir();
  const outside = tempDir();
  const bytes = Buffer.from('{}');
  writeFileSync(join(outside, 'file'), bytes);
  symlinkSync(outside, join(dir, 'parent'), 'dir');
  symlinkSync(join(outside, 'file'), join(dir, 'leaf'));
  const at = Date.parse(draft.drafted_at);
  for (const path of ['parent/file', 'leaf', '../file']) {
    const binding = { path, sha256: sha256(bytes) };
    expect(() => optionFile(dir, binding)).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_FILE' }));
    const context = { kind: 'inputs', files: [binding] };
    expect(() => validateContext(dir, { inputs: [binding] }, { ...draft, context }, at, true))
      .toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));
  }
});

test('#1725 idle display requires a finite positive number', () => {
  const idle = (duration: Json) => compositionModelIdleDuration({ animations: [{ name: 'idle', duration }] });
  expect(idle(1)).toBe(1);
  for (const duration of [NaN, Infinity, -1, 0, '1', [1], null]) expect(idle(duration)).toBeUndefined();
});

for (const escape of ['traversal', 'link', 'registration', 'linked root', 'linked file']) {
  test('#1725 next emits no member command through ' + escape, () => {
    const root = tempDir();
    const dir = join(root, 'collection');
    const outside = join(root, 'outside');
    const members = join(dir, 'members');
    mkdirSync(dir);
    mkdirSync(outside);
    const name = escape === 'traversal' ? '../../outside' : 'sample';
    if (escape === 'linked root') {
      symlinkSync(outside, members, 'dir');
      mkdirSync(join(outside, name));
    } else mkdirSync(members);
    const target = join(escape === 'linked root' ? join(outside, name) : outside, 'project.json');
    writeFileSync(target, '{"current":{}}');
    if (escape === 'link') symlinkSync(outside, join(members, name), 'dir');
    if (escape === 'linked file') {
      mkdirSync(join(members, name));
      symlinkSync(target, join(members, name, 'project.json'));
    }
    const entry = escape === 'registration' ? { name, project: '../outside/project.json' } : { name };
    const collection = { ...readTemplate('collection.json'), members: [entry, { name: 'regular' }] };
    writeFileSync(join(dir, 'collection.json'), JSON.stringify(collection));
    const report = nextCollection(dir);
    expect(report.refusals.map(row => row.code)).toContain('MEMBER_MALFORMED');
    expect(report.members.map(member => member.name)).toEqual(escape === 'linked root' ? [] : ['regular']);
    // An outside record must not supply a current rig for the collection pin move.
    expect(report.moves).toBeUndefined();
  });
}

for (const mode of ['project', 'collection', 'member']) {
  test('#1725 empty init folder is missing for ' + mode, () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'keep'), '');
    const args = mode === 'member' ? ['--member', '', 'sample'] :
      [...(mode === 'collection' ? ['--collection'] : []), '', '--no-install'];
    const result = dispatchCli(['init', ...args], dir);
    expect(result.stderr).toContain('INIT_DIR_MISSING');
    expect(result.code).toBe(2);
    expect(readdirSync(dir)).toEqual(['keep']);
  });
}

test('#1725 CLI rejects inherited commands and malformed next input with named exits', () => {
  const dir = tempDir();
  for (const command of shadowKeys) {
    const result = dispatchCli([command, '--help'], dir);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('UNKNOWN_COMMAND');
  }
  writeFileSync(join(dir, 'project.json'), '{');
  const result = dispatchCli(['next', '--json'], dir);
  expect(result.code).toBe(1);
  expect(result.stderr).toContain('PROJECT_JSON_INVALID');
});
