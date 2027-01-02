import { expect, test } from 'bun:test';
import { cpSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Finding } from '../src/check.ts';
import { type JsonObject } from '../src/templates.ts';
import { correctionCommand, recordMeshDeltaCorrections, type MeshDeltaCorrectionAct } from '../src/correction-writers.ts';
import { checkCorrections, correctionApplied, correctionBytes, correctionHash, feedbackPackageInput } from '../src/corrections.ts';
import { type MeshEditEntry, type MeshEditResult } from '../src/mesh-edit.ts';
import { tempDir } from './helpers.ts';

const correctionNow = Date.parse('2026-12-01T00:00:00Z');
const adoptedBytes = '{"corrections_contract":{"schema":"rig-create/corrections@1","adopted_at":"2026-11-01T00:00:00Z"},"corrections":[]}';

function refuseCorrectionInput(bytes: Buffer, code: string, args: string[] = [], now = correctionNow) {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  writeFileSync(file, bytes);
  expect(() => correctionCommand(['--adopt', dir, ...args], now)).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(file).equals(bytes)).toBe(true);
}

test('correction – adoption rejects duplicate keys before idempotence', () => {
  refuseCorrectionInput(Buffer.from('{"corrections":[null],' + adoptedBytes.slice(1)), 'PROJECT_JSON_INVALID');
});

test('correction – adoption rejects escaped duplicate keys in nested objects', () => {
  refuseCorrectionInput(Buffer.from('{"extra":[{"id":1,"\\u0069d":2}],' + adoptedBytes.slice(1)), 'PROJECT_JSON_INVALID');
});

test('correction – adoption rejects invalid UTF-8 in a retained path', () => {
  refuseCorrectionInput(Buffer.concat([Buffer.from('{"path":"'), Buffer.from([255]), Buffer.from('",' + adoptedBytes.slice(1))]), 'PROJECT_JSON_INVALID');
});

test('correction – adoption rejects an overflowing project number', () => {
  refuseCorrectionInput(Buffer.from('{"values":[1e999],' + adoptedBytes.slice(1)), 'PROJECT_JSON_INVALID');
});

test('correction – CLI requires an argument list', () => {
  expect(() => correctionCommand(null as unknown as string[], correctionNow))
    .toThrow(expect.objectContaining({ code: 'CORRECTION_USAGE' }));
});

test('correction – malformed project JSON keeps its project refusal', () => {
  refuseCorrectionInput(Buffer.from('{"corrections":'), 'PROJECT_JSON_INVALID');
});

test('correction – literal escaped text and shadowing keys survive idempotent adoption', () => {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  const bytes = Buffer.from('{"__proto__":1,"constructor":2,"toString":"\\u0061",' + adoptedBytes.slice(1));
  writeFileSync(file, bytes);
  expect(correctionCommand(['--adopt', dir], correctionNow).exit).toBe(0);
  expect(readFileSync(file).equals(bytes)).toBe(true);
});

test('correction – project symlinks and escaping ancestors are refused', () => {
  const dir = tempDir();
  const other = tempDir();
  const file = join(other, 'project.json');
  writeFileSync(file, adoptedBytes);
  symlinkSync(file, join(dir, 'project.json'));
  symlinkSync(other, join(dir, 'linked'));
  const refused = expect.objectContaining({ code: 'CORRECTION_FILE' });
  expect(() => correctionCommand(['--adopt', dir], correctionNow)).toThrow(refused);
  expect(() => correctionBytes(dir, 'linked/project.json')).toThrow(refused);
  expect(readFileSync(file, 'utf8')).toBe(adoptedBytes);
});

test('correction – sparse CLI arguments receive a usage refusal', () => {
  refuseCorrectionInput(Buffer.from(adoptedBytes), 'CORRECTION_USAGE', new Array<string>(1));
});

test('correction – invalid command times are named refusals', () => {
  for (const now of [NaN, Infinity]) refuseCorrectionInput(Buffer.from(adoptedBytes), 'CORRECTION_USAGE', [], now);
});

test('correction – feedback package paths require strings', () => {
  expect(() => feedbackPackageInput('.', ['package'] as unknown as string, true))
    .toThrow(expect.objectContaining({ code: 'CORRECTION_APPLIED_INVALID' }));
});

function correctionCase(kind: 'rig' | 'parts') {
  const dir = tempDir();
  cpSync(join(import.meta.dir, 'fixtures/correction-api-path', kind), dir, { recursive: true });
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const row = (project.corrections as JsonObject[])[0]!;
  const codes = () => {
    const refusals: Finding[] = [];
    checkCorrections({ dir, project, refusals, warnings: [], items: [] }, correctionNow);
    return refusals.map(f => [f.path, f.code]);
  };
  expect(codes()).toEqual([]);
  return { dir, project, row, codes };
}

test('correction – a replacement must reference a string id', () => {
  const { project, row, codes } = correctionCase('parts');
  const next = { ...row, id: 'second', at: '2026-11-04T09:11:00Z', resolves: row.id };
  project.corrections = [row, next];
  expect(codes()).toEqual([]);
  next.resolves = [row.id];
  expect(codes()).toEqual([['corrections[1]', 'CORRECTION_MALFORMED']]);
});

test('correction – sparse correction rows and own extra fields fail the closed shape', () => {
  const { project, row, codes } = correctionCase('parts');
  for (const key of ['__proto__', 'constructor', 'toString']) {
    project.corrections = [{ ...row, [key]: 'extra' }];
    expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
  }
  project.corrections = new Array<JsonObject>(1);
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

function pendingApiCorrection(legacy: boolean) {
  const sample = correctionCase('rig');
  const { row } = sample;
  row.outcome = null;
  delete row.closure;
  const art = row.artifact as JsonObject;
  art.state = 'preview/pending';
  if (legacy) delete art.review_read;
  sample.project.stage = 'rig-review';
  expect(sample.codes()).toEqual([]);
  return { ...sample, art };
}

test('correction – historical config patch states cannot be singleton arrays', () => {
  const { art, codes } = pendingApiCorrection(true);
  art.state = [art.state];
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

test('correction – receipt-backed config patch states cannot be singleton arrays', () => {
  const { art, codes } = pendingApiCorrection(false);
  art.state = [art.state];
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

function unsupportedCorrection(legacy: boolean) {
  const { row, art, codes } = pendingApiCorrection(legacy);
  const unsupported: JsonObject = {
    kind: 'unsupported', operation: 'other', reason: 'No adapter', producer_schema: 'example/1',
    files: [(art.feedback as JsonObject).file], ...(legacy ? {} : { review_read: art.review_read }),
  };
  row.artifact = unsupported;
  expect(codes()).toEqual([]);
  return { unsupported, codes };
}

test('correction – historical unsupported operations require strings', () => {
  const { unsupported, codes } = unsupportedCorrection(true);
  unsupported.operation = ['other'];
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

test('correction – receipt-backed unsupported operations require strings', () => {
  const { unsupported, codes } = unsupportedCorrection(false);
  unsupported.operation = ['other'];
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

test('correction – sparse files cannot omit the CLI receipt binding', () => {
  const { unsupported, codes } = unsupportedCorrection(false);
  unsupported.files = new Array<JsonObject>(1);
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_MALFORMED']]);
});

function checkAlteredApply(change: (summary: JsonObject, file: JsonObject) => void) {
  const { dir, project, row, codes } = correctionCase('rig');
  const art = row.artifact as JsonObject;
  const { feedback, applied } = correctionApplied(dir, art);
  const handoff = (feedback.reviewedSource as JsonObject).handoff as JsonObject;
  change(applied.check as JsonObject, (handoff.files as JsonObject[])[0]!);
  const bytes = Buffer.from(JSON.stringify(feedback));
  const sha256 = correctionHash(bytes);
  const file = { path: `evidence/review-reads/${sha256}.json`, sha256 };
  writeFileSync(join(dir, file.path), bytes);
  (art.feedback as JsonObject).file = file;
  (art.review_read as JsonObject).stdout = file;
  const origin = (project.versions as JsonObject[])[1]!.review_origin as JsonObject;
  origin.applied = applied;
  origin.feedback = file;
  origin.review_read = art.review_read;
  expect(codes()).toEqual([['corrections[0]', 'CORRECTION_APPLIED_INVALID']]);
}

test('correction – checked Apply source must be a string', () => {
  checkAlteredApply(summary => { summary.source = ['check']; });
});

test('correction – rig handoff path cannot be coerced from an array', () => {
  checkAlteredApply((_summary, file) => { file.path = [file.path]; });
});

test('correction – a shadowing check bar cannot hide a failure', () => {
  checkAlteredApply(summary => { summary.bars = { constructor: 'PASS', toString: 'FAIL' }; });
});

function meshCorrectionCase() {
  const { dir, row } = correctionCase('rig');
  const entry: MeshEditEntry = {
    sha256: 'a'.repeat(64),
    edit: {
      skin: 'default', slot: 'piece', attachment: 'piece', basis: 'setup',
      source: { vertexCount: 3, triangleCount: 1, hullLength: 3, hash: 'b'.repeat(64),
        frame: { width: 8, height: 8 }, positions: [[0, 0], [0, 4], [4, 4]] },
      ops: [{ op: 'move', v: 0, from: [0, 0], to: [1, 0] }],
    },
  };
  const model = (row.on as JsonObject).model as MeshDeltaCorrectionAct['source']['model'];
  const act: MeshDeltaCorrectionAct = {
    schema: 'rig-review/act@8', kind: 'review-verdict', actId: 'edit', at: String(row.at),
    source: { sourceHash: 'c'.repeat(64), selector: { kind: 'rig', version: 1 }, model },
    value: { stage: 'rig-review', verdict: 'changes-requested', meshEdits: [entry] },
  };
  const result: MeshEditResult = {
    status: 'superseded',
    problem: { code: 'REMESH_DELTA_ACT_SUPERSEDED', object: 'piece', detail: 'already superseded' },
    input: { actId: act.actId, actSourceHash: act.source.sourceHash, part: entry.edit.attachment,
      payloadSha256: entry.sha256, edit: entry.edit, rig: dir, config: 'config', parts: 'parts', out: 'out' },
  };
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const record = (value: MeshDeltaCorrectionAct, results: MeshEditResult[], now = correctionNow) =>
    recordMeshDeltaCorrections(dir, value, results, now);
  expect(record(act, [result])).toEqual([{ status: 'superseded', ...result.problem }]);
  const invalid = (value: MeshDeltaCorrectionAct, results: MeshEditResult[], now = correctionNow) => {
    expect(() => record(value, results, now)).toThrow(expect.objectContaining({ code: 'CORRECTION_MESH_DELTA_INVALID' }));
    expect(readFileSync(file)).toEqual(before);
  };
  return { act, result, invalid };
}

test('correction – a mesh selector cannot impersonate a rig with an array', () => {
  const { act, result, invalid } = meshCorrectionCase();
  invalid({ ...act, source: { ...act.source, selector: { kind: ['rig'] as unknown as 'rig', version: 1 } } }, [result]);
});

test('correction – a mesh act time must be a string', () => {
  const { act, result, invalid } = meshCorrectionCase();
  invalid({ ...act, at: [act.at] as unknown as string }, [result]);
});

test('correction – nonfinite clocks cannot bypass the mesh time guard', () => {
  const { act, result, invalid } = meshCorrectionCase();
  for (const now of [NaN, Infinity]) invalid(act, [result], now);
});

test('correction – sparse mesh edits receive a named refusal', () => {
  const { act, result, invalid } = meshCorrectionCase();
  invalid({ ...act, value: { ...act.value, meshEdits: new Array<MeshEditEntry>(1) } }, [result]);
});

test('correction – sparse Parts results receive a named refusal', () => {
  const { act, invalid } = meshCorrectionCase();
  invalid(act, new Array<MeshEditResult>(1));
});

test('correction – missing or mismatched Parts results cannot complete a mesh act', () => {
  const { act, result, invalid } = meshCorrectionCase();
  invalid(act, []);
  invalid(act, [{ ...result, input: { ...result.input, actId: 'different' } }]);
});
