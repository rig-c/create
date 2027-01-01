import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { currentPartsAdvanceMove, partsDraftEvidenceMoves } from '../src/next-parts-evidence.ts';
import { depthBindingFindings, registeredDepthPartsMatch, turnExtraGroup } from '../src/rig-version-depth.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';

const at = '2026-12-01T00:00:00Z';
const output = 'outputs/v1/out';
const depthPath = 'versions[v1].registration.depth';
const partsCheckPath = 'evidence/parts-check.json';
const partsRoot = 'outputs/parts/rig';
const producerAct = 'Retain a passing check of the recorded parts in evidence, then run next for the advance to rigging.';

function write(dir: string, path: string, bytes: string | Buffer): { path: string; sha256: string } {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), bytes);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function invalidDepth(reason: string) {
  return { code: 'RIG_DEPTH_BINDING_INVALID', path: depthPath,
    message: `${depthPath}: Error: ${reason}; numbered rig registrations are read-only — restore the exact producer files, or record current rig outputs with rig-create record rig --from <dir> --config <file>` };
}

function depthFixture(perPart = false, crop: Json[] = [0, 0, 3, 5]) {
  const dir = tempDir();
  const config = { turn: { roles: { part: 'surface' } } };
  const configSource = write(dir, 'evidence/config.json', JSON.stringify(config));
  const mapSha256 = 'a'.repeat(64);
  const inputSha256 = 'b'.repeat(64);
  const from = 'full:layer';
  const reference = { image: 'part_depth.png', near: 'white', zScale: 4,
    sources: [{ from, image: 'map.json', sha256: mapSha256, crop,
      reading: { orderingMedian: null, sheetMedian: 128, relation: 'indeterminate' } }] };
  const sheetsDoc = { spec: 'rig-parts-depth-sheets/1', parts: [{ part: 'part', size: [3, 5], depth: reference }] };
  const partsDoc = { parts: [{ name: 'part', from, depth: reference }] };
  const sheets = write(dir, `${output}/rig/depth_sheets.json`, JSON.stringify(sheetsDoc));
  const parts = write(dir, `${output}/parts.json`, JSON.stringify(partsDoc));
  const rigSheet = write(dir, `${output}/rig/images/part_depth.png`, 'rig sheet bytes');
  const outputs: JsonObject[] = [parts, sheets, rigSheet];
  const files: JsonObject[] = [configSource];
  const depth: JsonObject = { route: perPart ? 'per-part' : 'per-layer', sheets };
  if (perPart) {
    const source = write(dir, 'evidence/source-parts.json', JSON.stringify(partsDoc));
    const art = write(dir, `${output}/parts/part.png`, 'art bytes');
    const sheet = write(dir, `${output}/parts/part_depth.png`, 'part sheet bytes');
    const row = { part: 'part', sourceSha256: art.sha256, inputSha256 };
    const common = { partsSha256: source.sha256, recipeSha256: 'c'.repeat(64) };
    const manifest = write(dir, 'evidence/manifest.json', JSON.stringify({
      spec: 'rig-parts-depth-inputs/1', ...common, parts: [row],
    }));
    const report = write(dir, 'evidence/depth-report.json', JSON.stringify({
      spec: 'rig-parts-depth-report/1', ...common, manifestSha256: manifest.sha256, rigConfigSha256: configSource.sha256,
      parts: [{ ...row, mapSha256, sheetSha256: sheet.sha256, near: 'white', zScale: 4 }],
    }));
    const receipt = { part: 'part', spec: 'rig-parts-depth-map-binding/1', mapSha256, inputSha256 };
    const mapBinding = { ...write(dir, 'evidence/map.binding.json', JSON.stringify(receipt)), part: receipt.part, spec: receipt.spec };
    files.push(source, manifest, report, mapBinding);
    outputs.push(art, sheet);
    Object.assign(depth, { manifest, report, map_bindings: [mapBinding], source_parts: source, source_parts_applied: true });
  }
  const registration = { config_source: configSource, files, depth, at };
  const version = { kind: 'rig', n: 1, at, outputs, registration };
  return { dir, config, configSource, depth, sheets, sheetsDoc, parts, partsDoc, rigSheet, version, registration,
    find: () => depthBindingFindings(dir, version, config, registration, []) };
}

function reseal(dir: string, binding: { path: string; sha256: string }, bytes: string | Buffer): void {
  binding.sha256 = write(dir, binding.path, bytes).sha256;
}

test('depth sheets refuse an escaped duplicate producer key with matching bytes', () => {
  const fixture = depthFixture();
  expect(fixture.find()).toEqual([]);
  const raw = JSON.stringify(fixture.sheetsDoc);
  reseal(fixture.dir, fixture.sheets, '{"sp\\u0065c":"wrong-spec",' + raw.slice(1));
  expect(fixture.find()).toEqual([invalidDepth('retained JSON contains duplicate keys')]);
});

test('depth sheets refuse malformed UTF-8 with matching bytes', () => {
  const fixture = depthFixture();
  const raw = JSON.stringify(fixture.sheetsDoc);
  reseal(fixture.dir, fixture.sheets, Buffer.concat([
    Buffer.from('{"label":"'), Buffer.from([0xff]), Buffer.from('",' + raw.slice(1)),
  ]));
  expect(fixture.find()).toEqual([invalidDepth('retained JSON is not UTF-8')]);
});

test.each([['an unpaired surrogate', 0xd800], ['a NUL', 0]] as const)('depth sheets refuse %s with matching bytes', (_name, codeUnit) => {
  const fixture = depthFixture();
  const label = JSON.stringify({ label: String.fromCharCode(codeUnit) });
  reseal(fixture.dir, fixture.sheets, label.slice(0, -1) + ',' + JSON.stringify(fixture.sheetsDoc).slice(1));
  expect(fixture.find()).toEqual([invalidDepth('retained JSON contains a NUL or an unpaired surrogate')]);
});

test('depth sheets refuse numeric overflow with matching bytes', () => {
  const fixture = depthFixture();
  const raw = JSON.stringify(fixture.sheetsDoc);
  reseal(fixture.dir, fixture.sheets, '{"measurement":1e999,' + raw.slice(1));
  expect(fixture.find()).toEqual([invalidDepth('retained JSON contains a non-finite number')]);
});

test.each([
  ['fractional', [0, 0, 1.5, 4]],
  ['unsafe integer', [0, 0, Number.MAX_SAFE_INTEGER + 1, 4]],
  ['empty', [0, 0, 0, 4]],
] as const)('depth sheets refuse %s source crops even when assembled provenance agrees', (_name, crop) => {
  const fixture = depthFixture(false, [...crop]);
  expect(fixture.find()).toEqual([invalidDepth('rig sheet sources: invalid declared depth source')]);
});

test('depth reads unique own keys and leaves producer singleton lists usable', () => {
  const fixture = depthFixture(true);
  const raw = JSON.stringify(fixture.sheetsDoc);
  reseal(fixture.dir, fixture.sheets, '{"__proto__":{"spec":"ignored"},"constructor":0,"label":"🐟",' + raw.slice(1));
  expect(fixture.find()).toEqual([]);
  expect(registeredDepthPartsMatch(fixture.dir, fixture.version, fixture.parts.sha256, fixture.parts.sha256)).toBe(true);
});

test('depth refuses a repeated assembled part identity with agreeing sheet provenance', () => {
  const fixture = depthFixture();
  const part = fixture.partsDoc.parts[0];
  reseal(fixture.dir, fixture.parts, JSON.stringify({ parts: [part, { ...part, from: 'head:other' }] }));
  expect(fixture.find()).toEqual([invalidDepth('retained assembled parts.json has invalid or duplicate part rows')]);
});

test('depth refuses a null assembled part slot beside a valid retained part', () => {
  const fixture = depthFixture();
  reseal(fixture.dir, fixture.parts, JSON.stringify({ parts: [...fixture.partsDoc.parts, null] }));
  expect(fixture.find()).toEqual([invalidDepth('retained assembled parts.json has invalid or duplicate part rows')]);
});

test('depth refuses per-part receipts filed under the per-layer route', () => {
  const fixture = depthFixture();
  fixture.depth.map_bindings = [{ part: 'part' }];
  expect(fixture.find()).toEqual([invalidDepth('per-part reports require the per-part route')]);
});

test('depth refuses a sparse map receipt list as malformed', () => {
  const fixture = depthFixture(true);
  const sparse: Json[] = [];
  sparse.length = 1;
  fixture.depth.map_bindings = sparse;
  expect(fixture.find()).toEqual([invalidDepth('expected unique map bindings for applied parts')]);
});

test('depth refuses a non-boolean applied-source marker on an otherwise bound report', () => {
  const fixture = depthFixture(true);
  expect(fixture.find()).toEqual([]);
  fixture.depth.source_parts_applied = 'true';
  expect(fixture.find()).toEqual([invalidDepth('prepare manifest does not bind the retained source parts')]);
});

test('malformed body roles cannot disappear from the depth binding check', () => {
  const config = { turn: { body: { roles: ['surface'] } } };
  expect(depthBindingFindings(tempDir(), { n: 1, at }, config, undefined, []))
    .toEqual([invalidDepth('config.turn.body.roles: expected an object')]);
});

test('depth equivalence refuses an ambiguous retained working config', () => {
  const fixture = depthFixture(true);
  const raw = JSON.stringify(fixture.config);
  expect(registeredDepthPartsMatch(fixture.dir, fixture.version, fixture.parts.sha256, fixture.parts.sha256)).toBe(true);
  reseal(fixture.dir, fixture.configSource, '{"tu\\u0072n":null,' + raw.slice(1));
  expect(registeredDepthPartsMatch(fixture.dir, fixture.version, fixture.parts.sha256, fixture.parts.sha256)).toBe(false);
  expect(fixture.find()).toEqual([invalidDepth('retained JSON contains duplicate keys')]);
});

test('turn review refuses to clear the body dial from a malformed exclusion list', () => {
  const fixture = depthFixture();
  const config = { turn: { body: { roles: { torso: 'surface' } } } };
  reseal(fixture.dir, fixture.configSource, JSON.stringify(config));
  const report = { spec: 'rig-parts-depth-report/1', selection: { groups: ['head'], leftOut: ['torso'] }, parts: [] };
  const binding = write(fixture.dir, 'evidence/depth-report.json', JSON.stringify(report));
  fixture.depth.report = binding;
  fixture.registration.files.push(binding);
  const project = { versions: [fixture.version], interview: { waypoints: [
    { id: 'turn', guide: { delegated: false, value: { mode: 'depth' }, by: 'user', at, verbatim: 'Head turn.' } },
  ] } };
  expect(turnExtraGroup(fixture.dir, project)).toEqual({ version: 1, dial: 'body_yaw_dial', recorded: true });
  reseal(fixture.dir, binding, JSON.stringify({ ...report, selection: { ...report.selection, leftOut: ['torso', null] } }));
  expect(turnExtraGroup(fixture.dir, project)).toEqual({ version: 1, dial: 'body_yaw_dial', recorded: false });
});

test('depth sheet evidence reads only retained regular files', () => {
  const fixture = depthFixture();
  expect(fixture.find()).toEqual([]);
  const outside = tempDir();
  const image = join(fixture.dir, fixture.rigSheet.path);
  write(outside, 'sheet.png', readFileSync(image));
  unlinkSync(image);
  symlinkSync(join(outside, 'sheet.png'), image);
  expect(fixture.find()).toEqual([invalidDepth('symlinks and nonregular files are not supported')]);
});

test('current Parts check skips occupied suffix parents and preserves their links', () => {
  const dir = tempDir();
  const outside = tempDir();
  write(dir, partsCheckPath, '{}');
  symlinkSync('missing', join(dir, 'evidence/parts-check-1'));
  symlinkSync(outside, join(dir, 'evidence/parts-check-2'));
  write(dir, 'evidence/parts-check-3', 'occupied by a file');
  mkdirSync(join(dir, 'evidence/parts-check-4'));
  const move = currentPartsAdvanceMove(dir, {}, 0);
  expect(move).toMatchObject({ role: 'producer', field: 'advances[].parts_check', act: producerAct });
  expect(move?.command).toEndWith('test ! -L evidence/parts-check-4 && rig-parts check-parts --parts outputs/parts/rig --out evidence/parts-check-4)');
  expect(readlinkSync(join(dir, 'evidence/parts-check-1'))).toBe('missing');
  expect(readlinkSync(join(dir, 'evidence/parts-check-2'))).toBe(outside);
  expect(readFileSync(join(dir, partsCheckPath), 'utf8')).toBe('{}');
});

test('ambiguous retained Parts checks do not suppress a fresh producer route', () => {
  const dir = tempDir();
  const manifest = write(dir, `${partsRoot}/parts.json`, '{"parts":[]}');
  const raw = JSON.stringify({
    spec: 'rig-parts-parts-check/1', stage: 'parts',
    inputs: [{ path: 'parts.json', status: 'read', sha256: manifest.sha256 }],
    parts: {}, refusals: [], reported: [], holes: [], exit_code: 0,
  });
  write(dir, partsCheckPath, raw);
  // The valid retained check is already available. This minimal project has no stage to advance.
  expect(currentPartsAdvanceMove(dir, {}, 0)).toBeUndefined();
  // Keep the first exit_code in the producer key order so only its ambiguity changes the verdict.
  write(dir, partsCheckPath, raw.slice(0, -2) + '1,"ex\\u0069t_code":0}');
  const move = currentPartsAdvanceMove(dir, {}, 0);
  expect(move).toMatchObject({ role: 'producer', field: 'advances[].parts_check', act: producerAct });
  expect(move?.command).toEndWith('--out evidence/parts-check-1)');
});

test('draft evidence refuses malformed identities before encoding a snapshot path', () => {
  for (const codeUnit of [0xD800, 0]) {
    const id = 'draft' + String.fromCharCode(codeUnit);
    const { moves } = partsDraftEvidenceMoves(tempDir(), { drafts: [{ id }] }, 'parts', 0);
    expect(moves).toEqual([{
      role: 'agent', field: 'drafts', awaits: 'drafts', command: null,
      act: 'DRAFT_RIG_MALFORMED: Restore the original draft identity before preparing evidence.',
    }]);
  }
});

test('draft evidence never offers producer commands through a linked evidence directory', () => {
  const dir = tempDir();
  const outside = tempDir();
  symlinkSync(outside, join(dir, 'evidence'));
  const draft = { id: 'sample', parts: { path: 'derived/sample' } };
  const { moves } = partsDraftEvidenceMoves(dir, { drafts: [draft] }, 'parts', 0);
  expect(moves).toEqual([{
    role: 'agent', field: 'drafts', awaits: 'evidence', command: null,
    act: 'PARTS_CHECK_UNREAD: Restore evidence as a project directory before preparing draft evidence.',
  }]);
  expect(readlinkSync(join(dir, 'evidence'))).toBe(outside);
});

test('draft evidence does not classify a directory as a diff report', () => {
  const dir = tempDir();
  const diff = 'evidence/diff-components.json';
  mkdirSync(join(dir, diff), { recursive: true });
  const { moves } = partsDraftEvidenceMoves(dir, {}, 'parts', 0);
  expect(moves.find(move => move.field === 'diff_map')).toEqual({
    role: 'agent', field: 'diff_map', awaits: diff, command: null,
    act: `DIFF_MAP_REPORT: Preserve the occupied path at ${diff} and restore a readable report or clear the destination before rerunning next.`,
  });
});
