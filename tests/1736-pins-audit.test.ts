import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { COLLECTION_STAGE_VALUES } from '../src/collection.ts';
import {
  assertPartsCliArgs, assertPartsReadDraft, decodePartsRead, PARTS_CLI_RECEIPT,
  partsReadFindings, partsVerdictNames,
} from '../src/parts-verdict-record.ts';
import { checkCollection } from '../src/pins-check.ts';
import type { JsonObject } from '../src/templates.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const sha = (content: string | Buffer): string => createHash('sha256').update(content).digest('hex');
const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'create-pin-audit-'));
  roots.push(root);
  return root;
}

function collection(name = 'member') {
  const root = tempRoot();
  const member = join(root, 'members', name);
  mkdirSync(member, { recursive: true });
  const memberFile = join(member, 'project.json');
  writeFileSync(memberFile, '{}');
  const file = { role: 'model', path: 'model.json', sha256: sha('model') };
  writeFileSync(join(member, file.path), 'model');
  const pin = { member: name, version: null, rigs: [{ variant: 'default', files: [file] }] };
  const version = { n: 1, pins: [pin], outputs: [{ path: 'missing-from-archive.png', sha256: sha('output') }] };
  const record = { schema: 'rig-create/collection@0', stage: 'parts', members: [{ name }], versions: [version] };
  const recordFile = join(root, 'collection.json');
  const check = (bytes = json(record)) => {
    writeFileSync(recordFile, bytes);
    const report = checkCollection(root);
    expect(readFileSync(recordFile).equals(bytes)).toBe(true);
    return report;
  };
  return { root, member, memberFile, file, pin, version, record, check };
}

test('one legacy pin for constructor verifies with archived output and an ordinary singleton', () => {
  const { check, member, file } = collection('constructor');
  expect(check()).toMatchObject({ ok: true, pins_checked: 1, refusals: [] });
  rmSync(join(member, file.path));
  expect(check()).toMatchObject({ ok: true, pins_checked: 1, refusals: [] });
});

test('the first numbered pin determines whether the member is stale', () => {
  const { file, pin, memberFile, record, version, check } = collection();
  writeFileSync(memberFile, json({ versions: [{ n: 1, outputs: [file] }] }));
  const pins = [{ ...pin, version: 1 }, { ...pin, version: 2 }];
  const bytes = () => json({ ...record, stage_values: COLLECTION_STAGE_VALUES, versions: [{ ...version, pins }] });
  expect(check(bytes())).toMatchObject({ ok: true, refusals: [], warnings: [] });
  pins.reverse();
  expect(check(bytes()).refusals).toEqual([expect.objectContaining({ code: 'PIN_STALE', path: 'members[member]' })]);
});

test('a checked collection version cannot share its number with another entry', () => {
  const { version, record, check } = collection();
  record.versions = [version, { ...version, outputs: [] }];
  expect(check().refusals).toEqual([expect.objectContaining({ code: 'PIN_MALFORMED', path: 'versions[n=1]' })]);
});

for (const token of ['1e309', '9007199254740993', '1.5', '0']) {
  test(`an output-bearing collection cannot select numeric identity ${token}`, () => {
    const { record, check } = collection();
    const bytes = Buffer.from(JSON.stringify(record).replace('"n":1', `"n":${token}`));
    expect(check(bytes)).toMatchObject({
      ok: false, pins_checked: null, refusals: [expect.objectContaining({ code: 'PIN_MALFORMED', path: 'versions[0].n' })],
    });
  });
}

test('rounded numbered member and pin versions cannot verify each other', () => {
  const { file, pin, memberFile, record, check } = collection();
  const n = '9007199254740993';
  writeFileSync(memberFile, `{"versions":[{"n":${n},"outputs":[${JSON.stringify(file)}]}]}`);
  const bytes = Buffer.from(JSON.stringify(record).replace('"version":null', `"version":${n}`));
  expect(check(bytes).refusals).toContainEqual(expect.objectContaining({ code: 'PIN_MALFORMED', path: 'versions[1].pins[0]' }));
  expect(pin.version).toBeNull();
});

test('a numbered pin refuses ambiguous member versions without confusing the version number with its array index', () => {
  const { file, pin, memberFile, record, version, check } = collection();
  const rig = { n: 1, outputs: [file] };
  const bytes = json({ ...record, versions: [{ ...version, pins: [{ ...pin, version: 1 }] }] });
  writeFileSync(memberFile, json({ versions: [rig, { ...rig, kind: 'direction' }] }));
  expect(check(bytes).refusals).toEqual([]);
  writeFileSync(memberFile, json({ versions: [rig, { ...rig, outputs: [] }] }));
  expect(check(bytes).refusals).toEqual([expect.objectContaining({ code: 'PIN_STALE', path: 'members[member]' })]);
});

test('NUL-separated tuples cannot alias distinct variant and role bindings', () => {
  const { memberFile, file, pin, record, version, check } = collection();
  writeFileSync(memberFile, json({ versions: [{ n: 1, outputs: [{ ...file, variant: 'a', role: 'b\0model' }] }] }));
  const bytes = json({ ...record, versions: [{ ...version, pins: [{ ...pin, version: 1, rigs: [{ variant: 'a\0b', files: [file] }] }] }] });
  expect(check(bytes).refusals.map(finding => finding.code)).toEqual(['PIN_STALE', 'PIN_STALE']);
});

test('colliding numbered source bindings cannot hide a conflicting recorded hash', () => {
  const { file, pin, memberFile, record, version, check } = collection();
  writeFileSync(memberFile, json({ versions: [{ n: 1, outputs: [{ ...file, sha256: sha('other') }, file] }] }));
  const bytes = json({ ...record, versions: [{ ...version, pins: [{ ...pin, version: 1 }] }] });
  expect(check(bytes).refusals).toEqual([expect.objectContaining({ code: 'PIN_STALE', path: 'members[member]' })]);
});

test('duplicate escaped keys in the stored pin set are refused before reading members', () => {
  const { record, check } = collection();
  const bytes = Buffer.from(JSON.stringify(record).replace('"pins":[', '"pins":null,"p\\u0069ns":['));
  expect(check(bytes).refusals).toEqual([expect.objectContaining({ code: 'COLLECTION_JSON_INVALID' })]);
});

test('collection bytes with invalid UTF-8 cannot be verified through replacement decoding', () => {
  const { record, check } = collection();
  const bytes = Buffer.concat([Buffer.from('{"label":"'), Buffer.from([0xff]), Buffer.from(`",${JSON.stringify(record).slice(1)}`)]);
  expect(check(bytes).refusals).toEqual([expect.objectContaining({ code: 'COLLECTION_JSON_INVALID' })]);
});

test('a legacy pin refuses malformed inventory and hashes even when the archival file is absent', () => {
  const { file, version, record, pin, member, check } = collection();
  rmSync(join(member, file.path));
  const withRigs = (rigs: unknown) => json({ ...record, versions: [{ ...version, pins: [{ ...pin, rigs }] }] });
  for (const rigs of [null, [], { files: [file] }, [{ files: [null] }], [{ files: [{ ...file, sha256: 'invalid' }] }]]) {
    expect(check(withRigs(rigs)).refusals).toContainEqual(expect.objectContaining({ code: 'PIN_MALFORMED' }));
  }
});

for (const path of ['../outside.json', 'outside.json', 'model\0.json', '\ud800.json']) {
  test(`a legacy pin cannot verify a path outside the member or without a filesystem identity ${JSON.stringify(path)}`, () => {
    const { root, member, file, version, record, pin, check } = collection();
    const outside = join(root, 'members', 'outside.json');
    writeFileSync(outside, 'model');
    symlinkSync(outside, join(member, 'outside.json'));
    symlinkSync(file.path, join(member, 'inside.json'));
    const bytes = (path: string) => json({
      ...record, versions: [{ ...version, pins: [{ ...pin, rigs: [{ files: [{ ...file, path }] }] }] }],
    });
    expect(check(bytes('inside.json')).refusals).toEqual([]);
    expect(check(bytes(path)).refusals).toEqual([expect.objectContaining({ code: 'PIN_STALE', path: 'members[member]' })]);
  });
}

const tool = { name: '@rig-c/review', version: '1.0.0' };
const response = (...hashes: string[]) => ({
  schema: 'rig-review-parts-verdict/2', status: 'approved', tool,
  source: { sha256: sha('source'), files: hashes.map(sha256 => ({ sha256 })) },
  parts: { piece: { outcome: 'clean', note: '' } },
});
const cliInvalid = expect.objectContaining({ code: 'PARTS_REVIEW_CLI_INVALID' });

test('legacy verdict keeps ordinary and own constructor and __proto__ part names', () => {
  const value = response(sha('input'));
  const namedParts = '{"__proto__":{"outcome":"flagged","note":"one"},"constructor":{"outcome":"clean","note":"two"},"part 🧩":{"outcome":"flagged","note":""}}';
  const verdict = decodePartsRead(Buffer.from(JSON.stringify(value).replace(JSON.stringify(value.parts), namedParts)));
  expect(partsVerdictNames(verdict)).toEqual({ flagged: ['__proto__', 'part 🧩'], noted: ['__proto__', 'constructor'] });
  expect(Object.hasOwn(verdict.parts as JsonObject, '__proto__')).toBe(true);
});

test('a verdict cannot use escaped duplicate keys to replace its status or nested outcome', () => {
  const text = JSON.stringify(response(sha('input')));
  for (const bad of [
    text.replace('"status":"approved"', '"status":"changes-requested","st\\u0061tus":"approved"'),
    text.replace('"outcome":"clean"', '"outcome":"flagged","outc\\u006fme":"clean"'),
  ]) {
    expect(() => decodePartsRead(Buffer.from(bad))).toThrow(cliInvalid);
  }
});

for (const [field, value] of [
  ['schema', ['rig-review-parts-verdict/2']], ['status', ['approved']], ['status', { toString: null }],
] as const) {
  test(`a verdict's ${field} cannot be coerced from ${JSON.stringify(value)}`, () => {
    expect(() => decodePartsRead(json({ ...response(sha('input')), [field]: value }))).toThrow(cliInvalid);
  });
}

test('a legacy outcome must be a scalar even when a singleton array spells a valid outcome', () => {
  const value = response(sha('input'));
  expect(() => decodePartsRead(json({ ...value, parts: { piece: { outcome: ['flagged'], note: '' } } }))).toThrow(cliInvalid);
});

test('verdict identities refuse lone surrogates and NUL while raw invalid UTF-8 stays refused', () => {
  const value = response(sha('input'));
  const badUtf8 = Buffer.concat([Buffer.from('{"invalid":"'), Buffer.from([0xff]), Buffer.from(`",${JSON.stringify(value).slice(1)}`)]);
  expect(() => decodePartsRead(badUtf8)).toThrow(cliInvalid);
  for (const name of ['piece\0cut', '\ud800']) {
    expect(() => decodePartsRead(json({ ...value, parts: { [name]: value.parts.piece } }))).toThrow(cliInvalid);
  }
});

test('retained Review arguments reject sparse entries, NUL and lone surrogates by the argument code', () => {
  expect(() => assertPartsCliArgs(['--verdict=./evidence/file.json'])).not.toThrow();
  for (const args of [new Array<string>(1), ['evidence/file\0.json'], ['\ud800'], ['--verdict=../outside']]) {
    expect(() => assertPartsCliArgs(args)).toThrow(expect.objectContaining({ code: 'PARTS_REVIEW_CLI_ARGUMENT_INVALID' }));
  }
});

function draft(manifest = '{"painting_in_rig":{"path":"painting.png"}}') {
  const root = tempRoot();
  const path = 'derived/drafts/shape/input/rig';
  mkdirSync(join(root, path), { recursive: true });
  const put = (name: string, bytes: string) => {
    const file = `${path}/${name}`;
    writeFileSync(join(root, file), bytes);
    return { path: file, sha256: sha(bytes) };
  };
  const binding = put('parts.json', manifest);
  const painting = put('painting.png', 'raster');
  const part = put('piece.png', 'raster');
  const files = [binding, painting, part];
  const project: JsonObject = { drafts: [{ id: 'shape', parts: { path, files } }] };
  const verify = (hashes: string[], options?: { requireAvailable?: boolean }) =>
    assertPartsReadDraft(root, project, decodePartsRead(json(response(...hashes))), 'shape', options);
  return { root, binding, part, files, project, verify };
}

test('a painting exemption leaves a required part with the same digest in the reviewed inventory', () => {
  const { binding, part, verify } = draft();
  expect(() => verify([binding.sha256, part.sha256])).not.toThrow();
  expect(() => verify([binding.sha256, part.sha256, part.sha256, part.sha256])).not.toThrow();
  expect(() => verify([binding.sha256])).toThrow(expect.objectContaining({ code: 'PARTS_VERDICT_DRAFT_MISMATCH' }));
});

test('a retained draft cannot repeat an inventory path to satisfy the verdict twice', () => {
  const { binding, part, files, verify } = draft('{}');
  files.push(part);
  expect(() => verify([binding.sha256, part.sha256, part.sha256, part.sha256]))
    .toThrow(expect.objectContaining({ code: 'PARTS_VERDICT_RECEIPT_INVALID' }));
});

test('an archived manifest still permits retained evidence and refuses an unbound source hash', () => {
  const { root, binding, part, verify } = draft();
  rmSync(join(root, binding.path));
  expect(() => verify([binding.sha256, part.sha256], { requireAvailable: false })).not.toThrow();
  expect(() => verify([binding.sha256, sha('unbound')], { requireAvailable: false }))
    .toThrow(expect.objectContaining({ code: 'PARTS_VERDICT_DRAFT_MISMATCH' }));
});

function retain(root: string, project: JsonObject, bytes: Buffer) {
  const digest = sha(bytes);
  const path = `evidence/review-reads/${digest}.json`;
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  project.review_acts = [{
    schema: PARTS_CLI_RECEIPT, route: 'cli', kind: 'parts-verdict', draft_id: 'shape',
    by: 'operator', at: '2026-12-01T00:00:00Z', argv: ['input'],
    tool, status: 'approved', flagged: [], noted: [], evidence: { path, sha256: digest },
  }];
  return file;
}

test('a hash-matching manifest with an escaped duplicate painting declaration cannot exempt a file', () => {
  const { root, binding, part, project } = draft('{"painting_in_rig":{"path":"piece.png"},"painting_\\u0069n_rig":{"path":"painting.png"}}');
  retain(root, project, json(response(binding.sha256, part.sha256)));
  expect(partsReadFindings(root, project)).toEqual([{
    code: 'PARTS_VERDICT_RECEIPT_INVALID', path: 'review_acts[0]',
    message: 'review_acts[0]: retained CLI response is unavailable; restore its exact bytes',
  }]);
});

test('retained stdout accepts matching bytes and holds distinct changed, missing and symlink refusals', () => {
  const { root, binding, part, project } = draft();
  const bytes = json(response(binding.sha256, part.sha256));
  const file = retain(root, project, bytes);
  expect(partsReadFindings(root, project)).toEqual([]);
  writeFileSync(file, '{}');
  expect(partsReadFindings(root, project)).toEqual([expect.objectContaining({ code: 'PARTS_VERDICT_RECEIPT_INVALID' })]);
  rmSync(file);
  expect(partsReadFindings(root, project)).toEqual([expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' })]);
  const target = join(root, 'response.json');
  writeFileSync(target, bytes);
  symlinkSync(target, file);
  expect(partsReadFindings(root, project)).toEqual([expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' })]);
});
