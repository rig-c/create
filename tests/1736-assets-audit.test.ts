import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  bytesAt, checkPortable, collectRequirementsAssetRefs, isValidAdaptedTarget, literal,
  parsePathAdapter, pointerValue, setPointerValue, sha,
} from '../src/rig-version-assets.ts';
import { rigRegistrationFindings } from '../src/rig-version.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { registerCleanup, seedRig, setup } from './helpers/rig-version.ts';

registerCleanup();

const mapping = { doc: 'config', pointer: '/requirements', before: 'requirements.json', after: 'inputs/requirements.json' };
const invalidMapping = 'supply doc ("config"|"requirements"), RFC 6901 pointer, relative before and literal in-package after';

function arrayWithInheritedSlot(value: Json): Json[] {
  const array = new Array<Json>(1);
  const prototype = Object.assign(Object.create(Array.prototype) as object, { 0: value });
  Object.setPrototypeOf(array, prototype);
  return array;
}

test('resolves escaped tokens and own shadowing members without inheriting object keys', () => {
  const source = JSON.parse('{"a/b":{"~1":[{"__proto__":"old","constructor":"own"}]},"01":"object key"}') as JsonObject;
  expect(pointerValue(source, '/a~1b/~01/0/constructor')).toBe('own');
  expect(pointerValue(source, '/a~1b/~01/0/__proto__')).toBe('old');
  expect(pointerValue(source, '/constructor')).toBeUndefined();
  expect(pointerValue(source, '/01')).toBe('object key');
  expect(pointerValue(source, '/a~1b/~01/0/__proto__/length')).toBeUndefined();
  setPointerValue(source, '/a~1b/~01/0/__proto__', 'new');
  expect(pointerValue(source, '/a~1b/~01/0/__proto__')).toBe('new');
  expect(Object.getPrototypeOf(pointerValue(source, '/a~1b/~01/0'))).toBe(Object.prototype);
  expect(() => setPointerValue(source, '/constructor/prototype', 'new')).toThrow('pointer /constructor/prototype not found');
  expect(() => pointerValue(source, '/a~2b')).toThrow('supply a nonempty RFC 6901 JSON pointer');
  expect(() => pointerValue(source, '/a~1b//0')).toThrow('supply a nonempty RFC 6901 JSON pointer without empty segments');
  expect(() => pointerValue(source, ['a/b'])).toThrow('supply a nonempty RFC 6901 JSON pointer');
});

test('reads and writes only canonical occupied array indexes', () => {
  const source: Json[] = ['first'];
  Object.defineProperties(source, {
    '01': { value: 'leading zero' },
    '1e0': { value: 'exponent' },
    '4294967295': { value: 'outside array index range' },
  });
  for (const token of ['length', '01', '1e0', '-', '4294967295', '9007199254740993', '9'.repeat(400)]) {
    expect(pointerValue(source, '/' + token)).toBeUndefined();
    expect(() => setPointerValue(source, '/' + token, 'new')).toThrow('does not select a string');
  }
  expect(pointerValue(source, '/0')).toBe('first');
  setPointerValue(source, '/0', 'new');
  expect(source[0]).toBe('new');
});

test('refuses to write inherited array slots and objects behind holes', () => {
  const inherited = { path: 'original.png' };
  const parent = arrayWithInheritedSlot(inherited);
  expect(pointerValue(parent, '/0/path')).toBeUndefined();
  expect(() => setPointerValue(parent, '/0/path', 'different.png')).toThrow('pointer /0/path not found');
  expect(inherited.path).toBe('original.png');
  const leaf = arrayWithInheritedSlot('original.png');
  expect(() => setPointerValue(leaf, '/0', 'different.png')).toThrow('pointer /0 does not select a string');
  expect(Object.hasOwn(leaf, 0)).toBe(false);
});

test('accepts singleton mappings, escaped row keys and shared targets across documents', () => {
  const rows = JSON.parse(String.raw`[{"doc":"config","po\u0069nter":"/a~1b/~0name","before":"../source.png","after":"inputs/가.png"}]`) as Json;
  const [row] = parsePathAdapter(rows);
  expect(row).toMatchObject({ pointer: '/a~1b/~0name', originalString: '../source.png', adaptedString: 'inputs/가.png' });
  expect(parsePathAdapter([mapping, { ...mapping, doc: 'requirements' }])).toHaveLength(2);
  const duplicate = JSON.parse(String.raw`{"doc":"config","pointer":"\u002frequirements","before":"second.png","after":"second.png"}`) as Json;
  expect(() => parsePathAdapter([mapping, duplicate])).toThrow('duplicate path adapter target config:/requirements');
  const legacy = { at: '.requirements', before: '/source/requirements.json', after: '/earlier/requirements.json', note: 'retained metadata' };
  expect(parsePathAdapter([legacy])[0]).toMatchObject({ kind: 'legacy-abs', pointer: '/requirements', raw: legacy });
});

test('refuses non-array adapters, scalar rows, holes and inherited row bindings', () => {
  for (const raw of [null, true, 1, mapping]) {
    expect(() => parsePathAdapter(raw)).toThrow('supply an array of path adapter mappings');
  }
  for (const raw of [[null], [['config']], new Array<Json>(1), arrayWithInheritedSlot(mapping)]) {
    expect(() => parsePathAdapter(raw)).toThrow('supply object path adapter mappings');
  }
  const row = Object.create({ at: '.requirements', before: '/source/req.json', after: '/earlier/req.json' }) as JsonObject;
  expect(() => parsePathAdapter([row])).toThrow('supply distinct at/before/after mappings');
  expect(() => parsePathAdapter([{ ...mapping, constructor: 'unexpected' }]))
    .toThrow('supply distinct at/before/after or doc/pointer/before/after mappings');
});

test('refuses unsafe targets while preserving literal target spelling', () => {
  for (const after of ['../input.png', './input.png', 'inputs//asset.png', 'C:\\input.png', '\\\\host\\input.png',
    'inputs/a:b', 'out/a.png', 'config.json', 'rig-run-2.json', 'inputs/a\0b.png', 'inputs/\ud800.png']) {
    expect(isValidAdaptedTarget(after)).toBe(false);
    expect(() => parsePathAdapter([{ ...mapping, after }])).toThrow(invalidMapping);
  }
  for (const before of ['source/a\0b.png', 'source/\udc00.png']) {
    expect(literal(before)).toBe(false);
    expect(() => parsePathAdapter([{ ...mapping, before }])).toThrow(invalidMapping);
  }
  expect(isValidAdaptedTarget('inputs/config.json')).toBe(true);
  expect(isValidAdaptedTarget('inputs/🌱.png')).toBe(true);
});

test('keeps requirements compatibility and checks declared asset scalars', () => {
  const figure_mask = { path: 'mask.png', sha256: 'a'.repeat(64) };
  const setup_painting = { figure_mask, backdrop: [figure_mask] };
  expect(collectRequirementsAssetRefs({ setup_painting }, 'nested/req.json', false)).toEqual([
    { doc: 'requirements', pointer: '/setup_painting/figure_mask/path', dotPath: 'setup_painting.figure_mask.path',
      value: 'mask.png', kind: 'file', autoRelocate: false, pre394: true, declaredSha256: figure_mask.sha256 },
  ]);
  expect(() => collectRequirementsAssetRefs({ setup_painting }, 'nested/req.json'))
    .toThrow('requirements.setup_painting.backdrop must declare a nonempty path and 64-character lowercase hex sha256');
  expect(() => collectRequirementsAssetRefs({ setup_painting: { figure_mask: { ...figure_mask, sha256: 1 } } }, 'req.json', false))
    .toThrow('requirements.setup_painting.figure_mask must declare a nonempty path and 64-character lowercase hex sha256');
});

test('portable JSON accepts finite values and provenance pointers and refuses non-finite values and holes', () => {
  expect(() => checkPortable({ nums: [1, 2.5, Number.MAX_VALUE], 'x-source': { json_pointer: '/a//b~1c' } }, 'req.json', true))
    .not.toThrow();
  for (const overflow of [NaN, Infinity, -Infinity]) {
    expect(() => checkPortable({ 'a/b': [overflow] }, 'config.json')).toThrow('config.json#/a~1b/0: expected a finite JSON number');
  }
  expect(() => checkPortable({ list: new Array<Json>(1) }, 'config.json')).toThrow('config.json#/list/0: expected a JSON array entry');
  expect(() => checkPortable({ list: arrayWithInheritedSlot('unowned') }, 'config.json')).toThrow('config.json#/list/0: expected a JSON array entry');
  expect(() => checkPortable({ json_pointer: '/metrics/path' }, 'req.json', true)).toThrow('req.json#/json_pointer: contains an unresolved absolute path');
});

test('verifies only owned literal evidence bindings and rejects missing, changed and linked files', () => {
  const workspace = tempDir();
  const dir = join(workspace, 'project');
  mkdirSync(dir);
  const bytes = Buffer.from([0x61, 0xff, 0x00]);
  const binding = { path: 'asset.bin', sha256: sha(bytes) };
  writeFileSync(join(dir, binding.path), bytes);
  writeFileSync(join(workspace, 'outside.bin'), bytes);
  symlinkSync(join(workspace, 'outside.bin'), join(dir, 'linked.bin'));
  symlinkSync(workspace, join(dir, 'linked-dir'), 'dir');

  expect(bytesAt(dir, binding)).toEqual(bytes);
  expect(() => bytesAt(dir, Object.create(binding) as JsonObject)).toThrow('expected literal retained path and sha256');
  expect(() => bytesAt(dir, { ...binding, path: '../outside.bin' })).toThrow('expected literal retained path and sha256');
  for (const path of ['linked.bin', 'linked-dir/outside.bin']) {
    expect(() => bytesAt(dir, { ...binding, path })).toThrow('symlinks and nonregular files are not supported');
  }
  expect(() => bytesAt(dir, { ...binding, path: 'missing.bin' })).toThrow('ENOENT');
  writeFileSync(join(dir, binding.path), Buffer.from([0x61, 0xfe, 0x00]));
  expect(() => bytesAt(dir, binding)).toThrow('asset.bin bytes changed');
});

function cleanRegistration() {
  const { dir, args, load } = setup();
  expect(seedRig(args).exit).toBe(0);
  const project = load();
  expect(rigRegistrationFindings(dir, project)).toEqual([]);
  const version = (project.versions as JsonObject[])[0]!;
  return { dir, project, version, registration: obj(version.registration) };
}

function rebind(dir: string, registration: JsonObject, binding: JsonObject, text: string): void {
  const bytes = Buffer.from(text);
  writeFileSync(join(dir, String(binding.path)), bytes);
  const row = (registration.files as JsonObject[]).find(file => file.path === binding.path)!;
  for (const entry of [binding, row]) Object.assign(entry, { sha256: sha(bytes), bytes: bytes.length });
}

test('registration reports its existing adapter code for a rehashed target containing NUL', () => {
  const { dir, project, registration } = cleanRegistration();
  rebind(dir, registration, obj(registration.path_adapter), JSON.stringify([{ ...mapping, after: 'inputs/req\0.json' }]));
  const finding = rigRegistrationFindings(dir, project).find(row => row.code === 'RIG_PATH_ADAPTER_INVALID');
  expect(finding?.path).toBe('versions[v1].registration.path_adapter');
  expect(finding?.message).toContain(invalidMapping);
});

test('registration refuses distinct rehashed overflow numbers that would compare equal', () => {
  const { dir, project, version, registration } = cleanRegistration();
  for (const [binding, number] of [[obj(registration.config_source), '1e400'], [obj(obj(version.provenance).config), '2e400']] as const) {
    const config = readFileSync(join(dir, String(binding.path)), 'utf8').trimEnd();
    rebind(dir, registration, binding, config.slice(0, -1) + ',"x-audit":' + number + '}\n');
  }
  const finding = rigRegistrationFindings(dir, project).find(row => row.code === 'RIG_REGISTRATION_FILE_INVALID');
  expect(finding?.path).toBe('versions[v1].registration.files');
  expect(finding?.message).toContain('evidence/v1/registration/config.json#/x-audit: expected a finite JSON number');
});
