import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { acquireAdvanceJobWrite, commitAdvance } from '../src/job-advance.ts';
import { acquireJobLock } from '../src/job-outbox.ts';
import {
  CURRENT_PARTS_CHECK_ROOT, newPartsCheckDestination, PARTS_CHECK_SPEC, PARTS_CHECK_SPEC_V2, partsCheckFindings,
  partsCheckLines, partsCheckRecord, partsCheckV2Report, readPartsCheckBytes, recordedPartsCheck, retainedPartsInputs,
} from '../src/parts-check.ts';
import { Refusal } from '../src/refusal.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';

const reportPath = 'evidence/parts-check.json';
const recordPath = 'advances[0].parts_check';
const trackedManifest = 'parts.json';
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const json = (value: JsonObject): Buffer => Buffer.from(JSON.stringify(value));
const sandboxes: string[] = [];

afterEach(() => {
  for (const path of sandboxes.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture(partsRoot = CURRENT_PARTS_CHECK_ROOT) {
  const sandbox = mkdtempSync(join(tmpdir(), 'create-parts-audit-'));
  sandboxes.push(sandbox);
  const dir = join(sandbox, 'project');
  const outside = join(sandbox, 'outside');
  mkdirSync(outside);
  const put = (path: string, bytes: Buffer): void => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };
  const manifest = json({ parts: [] });
  put(`${partsRoot}/${trackedManifest}`, manifest);
  const manifestRow = { path: trackedManifest, status: 'read', sha256: sha(manifest) };
  const report: JsonObject = {
    spec: PARTS_CHECK_SPEC, stage: 'parts', inputs: [manifestRow], parts: {},
    refusals: [], reported: [], holes: [], exit_code: 0,
  };
  return { dir, outside, put, partsRoot, manifestRow, report };
}

function receipt(report: JsonObject, bytes = json(report), parts = CURRENT_PARTS_CHECK_ROOT): JsonObject {
  return {
    path: reportPath, sha256: sha(bytes), spec: report.spec!, parts,
    exit_code: report.exit_code!, holes: report.holes!, reported: report.reported!,
  };
}

function coverRow(): JsonObject {
  return { code: 'PARTS_UNPLANNED_SOURCE_COVER', set: null, part: 'shape', source: 'layer', count: 1, spans: [[0, 1, 2]] };
}

function overlapRow(): JsonObject {
  return {
    code: 'PARTS_DRAW_ORDER_INVERTED', set: null, part: 'shape', front: 'trim', source_layers: ['layer'],
    overlap_px: 1, inverted_px: 1, agreeing_px: 0, unordered_px: 0,
    undecided_px: { 'partial-top': 0, 'depth-tie': 0, 'mixed-source-states': 0 }, unrecorded_px: 0,
    native_samples: { overlap_px: 1, inverted_px: 1 },
  };
}

test.each([
  ['duplicate key', (text: string) => Buffer.from(text.replace('"parts":{}', '"parts":{"value":1,"value":2}'))],
  ['escaped duplicate key', (text: string) => Buffer.from(text.replace('"parts":{}', '"parts":{"value":1,"\\u0076alue":2}'))],
  ['non-finite number', (text: string) => Buffer.from(text.replace('"parts":{}', '"parts":{"value":1e400}'))],
  ['nonzero exit code underflowing to zero', (text: string) => Buffer.from(text.replace('"exit_code":0', '"exit_code":1e-400'))],
  ['invalid UTF-8', (text: string) => {
    const [before, after] = text.replace('"parts":{}', '"parts":{"label":"MARKER"}').split('MARKER');
    return Buffer.concat([Buffer.from(before!), Buffer.from([0xc0]), Buffer.from(after!)]);
  }],
] as const)('#1736 refuses raw report with %s even when the SHA-256 matches', (_name, mutate) => {
  const { dir, partsRoot, put, report } = fixture();
  const bytes = mutate(json(report).toString('utf8'));
  put(reportPath, bytes);
  const expected = { code: 'PARTS_CHECK_UNREAD', path: `${recordPath}.path` };
  expect(partsCheckFindings(dir, receipt(report, bytes), recordPath, false)).toEqual([expect.objectContaining(expected)]);
  expect(partsCheckRecord(dir, reportPath, partsRoot, recordPath)).toEqual({ refusal: expect.objectContaining(expected) });
});

test.each([
  ['singleton status list', (r: JsonObject) => { (r.inputs as JsonObject[]).push({ path: 'optional.json', status: ['absent'], sha256: null }); }],
  ['uncoercible status', (r: JsonObject) => { (r.inputs as JsonObject[]).push({ path: 'optional.json', status: { toString: null }, sha256: null }); }],
  ['NUL in an input path', (r: JsonObject) => { (r.inputs as JsonObject[]).push({ path: 'mask\0.png', status: 'absent', sha256: null }); }],
  ['lone surrogate in an input path', (r: JsonObject) => { (r.inputs as JsonObject[]).push({ path: 'mask\ud800.png', status: 'absent', sha256: null }); }],
  ['an unsafe integer count', (r: JsonObject) => { r.reported = [{ ...coverRow(), count: 9007199254740992 }]; }],
  ['a value that cannot be rendered as report text', (r: JsonObject) => { r.reported = [{ ...coverRow(), part: { toString: null } }]; }],
  ['a comma-joined nested key', (r: JsonObject) => { r.reported = [{ ...overlapRow(), native_samples: { 'overlap_px,inverted_px': 1 } }]; }],
] as const)('#1736 refuses a closed report shape with %s', (_name, mutate) => {
  const { dir, put, report } = fixture();
  mutate(report);
  const bytes = json(report);
  put(reportPath, bytes);
  expect(partsCheckFindings(dir, receipt(report, bytes), recordPath, false)).toEqual([
    expect.objectContaining({ code: 'PARTS_CHECK_INVALID', path: recordPath }),
  ]);
});

test('#1736 a receipt cannot inherit a required key while keeping an unrelated own key', () => {
  const { dir, put, report } = fixture();
  const bytes = json(report);
  put(reportPath, bytes);
  const { spec, ...own } = receipt(report, bytes);
  const inherited = Object.assign(Object.create({ spec }) as JsonObject, own, { unrelated: true });
  expect(partsCheckFindings(dir, inherited, recordPath, false)).toEqual([
    expect.objectContaining({ code: 'PARTS_CHECK_INVALID', path: recordPath }),
  ]);
});

test('#1736 a digest-matching empty inventory cannot stand in for the required manifest', () => {
  const { dir, partsRoot, put, report } = fixture();
  rmSync(join(dir, partsRoot, trackedManifest));
  report.inputs = [];
  put(reportPath, json(report));
  expect(partsCheckFindings(dir, receipt(report), recordPath, true)).toEqual([
    expect.objectContaining({ code: 'PARTS_CHECK_STALE', path: recordPath, message: expect.stringContaining('parts.json is gone') }),
  ]);
});

test.each([
  ['incomplete JSON', Buffer.from('[')],
  ['escaped duplicate scene', Buffer.from('{"scene":{},"sc\\u0065ne":{"figure_mask":"figure_rig.png"}}')],
  ['invalid UTF-8', Buffer.concat([Buffer.from('{"part":"'), Buffer.from([0xff]), Buffer.from('"}')])],
] as const)('#1736 a matching digest cannot validate a manifest with %s', (_, corrupt) => {
  const { dir, partsRoot, put, report, manifestRow } = fixture();
  put(`${partsRoot}/${trackedManifest}`, corrupt);
  manifestRow.sha256 = sha(corrupt);
  put(reportPath, json(report));
  expect(partsCheckFindings(dir, receipt(report), recordPath, true)).toEqual([
    expect.objectContaining({ code: 'PARTS_CHECK_STALE', path: recordPath, message: expect.stringContaining('parts.json is not a JSON object') }),
  ]);
});

test('#1736 an assembled root via an outside parent stays stale with matching file hashes', () => {
  const { dir, outside, partsRoot, put, report } = fixture('assembly/rig');
  renameSync(join(dir, partsRoot), join(outside, 'rig'));
  rmSync(join(dir, 'assembly'), { recursive: true });
  symlinkSync(outside, join(dir, 'assembly'), 'dir');
  put(reportPath, json(report));
  expect(partsCheckFindings(dir, receipt(report, json(report), partsRoot), recordPath, true)).toEqual([
    expect.objectContaining({ code: 'PARTS_CHECK_STALE', path: recordPath }),
  ]);
});

test('#1736 a retained path cannot link to an ignored output', () => {
  const { dir, put, report } = fixture();
  put('outputs/report.json', json(report));
  mkdirSync(join(dir, 'evidence'));
  symlinkSync('../outputs/report.json', join(dir, reportPath));
  expect(readPartsCheckBytes(dir, reportPath, recordPath)).toEqual(expect.objectContaining({
    code: 'PARTS_CHECK_UNREAD', path: recordPath, message: expect.stringContaining('under an ignored root'),
  }));
});

test('#1736 a literal retained basename beginning with two dots stays inside the project', () => {
  const { dir, put, report } = fixture();
  const bytes = json(report);
  put('..retained.json', bytes);
  expect(readPartsCheckBytes(dir, '..retained.json', recordPath)).toEqual(bytes);
});

test('#1736 preserves retained bytes, own opaque keys, singleton rows, and verbatim report text', () => {
  const { dir, put, report, partsRoot, manifestRow } = fixture();
  report.parts = JSON.parse('{"__proto__":{"own":"value"},"constructor":1,"escape":"\\\"1e400","number":1.25e100}') as JsonObject;
  report.reported = [overlapRow()];
  report.holes = [{ code: 'PARTS_UNKNOWN_SAMPLE', object: 'shape', reason: 'unmeasured 😀', line: 'HOLE — unmeasured 😀' }];
  const bytes = json(report);
  put('evidence/original.json', bytes);
  symlinkSync('original.json', join(dir, reportPath));
  const expected = receipt(report, bytes);
  const candidate = partsCheckRecord(dir, reportPath, partsRoot, recordPath);
  expect(candidate).toEqual({ record: expected });
  expect(partsCheckFindings(dir, expected, recordPath, true)).toEqual([]);
  expect(partsCheckLines(expected, recordPath)).toContain(
    `  REPORTED PARTS_DRAW_ORDER_INVERTED: part shape behind trim, inverted_px 1 of overlap_px 1, native_samples inverted_px 1 of overlap_px 1 (${recordPath}.reported[0])`,
  );
  const project = { advances: [{ order: PROJECT_STAGE_ORDER, from_stage: 'parts', stage: 'rigging', parts_check: expected }] };
  rmSync(join(dir, partsRoot), { recursive: true });
  expect(retainedPartsInputs(dir, project, manifestRow.sha256)).toEqual(new Map([[trackedManifest, manifestRow.sha256]]));
  expect(retainedPartsInputs(dir, project, '0'.repeat(64))).toBeUndefined();
  put('evidence/original.json', Buffer.concat([bytes, Buffer.from(' ')]));
  expect(partsCheckFindings(dir, expected, recordPath, false)).toEqual([
    expect.objectContaining({ code: 'PARTS_CHECK_CHANGED', path: `${recordPath}.sha256` }),
  ]);
});

test('#1736 preserves /2 declared mask omission and refuses a sparse in-memory HOLE list', () => {
  const { dir, put, report, partsRoot, manifestRow } = fixture();
  const manifest = json({ scene: { figure_mask: 'figure_rig.png' } });
  put(`${partsRoot}/${trackedManifest}`, manifest);
  put(`${partsRoot}/figure_rig.png`, Buffer.from('synthetic omitted mask'));
  manifestRow.sha256 = sha(manifest);
  const v2: JsonObject = {
    spec: PARTS_CHECK_SPEC_V2, stage: report.stage!, inputs: report.inputs!, parts: report.parts!,
    route: { value: 'unknown', source: null }, refusals: [], reported: [], holes: [], not_applicable: [], exit_code: 0,
  };
  put(reportPath, json(v2));
  expect(partsCheckV2Report(v2)).toEqual({ holes: [], notApplicable: [] });
  expect(partsCheckFindings(dir, receipt(v2), recordPath, true)).toEqual([]);
  const holes = new Array<JsonObject>(1);
  expect(partsCheckV2Report({ ...v2, holes })).toBeUndefined();
});

test('#1736 the recorded-current reader binds the standard bytes and refuses a linked replacement', () => {
  const { dir, put, report } = fixture();
  const path = 'outputs/parts/check/parts-check.json';
  const bytes = json(report);
  const project = { current: { parts: { report: { path, sha256: sha(bytes) } } } };
  put(path, bytes);
  expect(recordedPartsCheck(dir, project)).toEqual(bytes);
  put(path, Buffer.from('{}'));
  expect(recordedPartsCheck(dir, project)).toEqual(expect.objectContaining({ code: 'PARTS_CHECK_CHANGED' }));
  const original = join(dir, path);
  renameSync(original, `${original}.copy`);
  symlinkSync('parts-check.json.copy', original);
  expect(recordedPartsCheck(dir, project)).toEqual(expect.objectContaining({ code: 'PARTS_CHECK_UNREAD' }));
});

test.each(['occupied file', 'parent link'] as const)('#1736 a fresh destination replaced by %s under the advance lock refuses without writing', swap => {
  const { dir, outside, put, report } = fixture();
  const relative = 'evidence/parts-check-2/parts-check.json';
  const destination = join(dir, relative);
  const original = json({ stage: 'parts' });
  const marker = Buffer.from('preserve existing bytes');
  put('project.json', original);
  put('evidence/prior.json', marker);
  writeFileSync(join(outside, 'marker.json'), marker);
  expect(newPartsCheckDestination(dir, relative)).toBe(true);

  const release = acquireAdvanceJobWrite(dir, 'rigging');
  try {
    expect(acquireJobLock(dir, false)).toBeNull();
    if (swap === 'occupied file') put(relative, marker);
    else symlinkSync(outside, dirname(destination), 'dir');
    expect(newPartsCheckDestination(dir, relative)).toBe(false);
    const file = join(dir, 'project.json');
    const blockedWrite = (): never => { throw new Error('project writer must not run'); };
    const commit = () => commitAdvance(dir, file, { stage: 'rigging' }, blockedWrite, [], original, {
      path: relative, bytes: json(report),
    });
    try {
      commit();
      throw new Error('expected retention refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(Refusal);
      expect(error).toMatchObject({
        code: 'PARTS_CHECK_UNREAD',
        message: `${relative}: cannot retain the recorded check at a fresh evidence path; preserve existing evidence and run next again`,
      });
    }
    expect(readFileSync(file).equals(original)).toBe(true);
    expect(readFileSync(join(dir, 'evidence/prior.json'))).toEqual(marker);
    expect(readFileSync(join(outside, 'marker.json'))).toEqual(marker);
    expect(existsSync(join(outside, 'parts-check.json'))).toBe(false);
    if (swap === 'occupied file') expect(readFileSync(destination)).toEqual(marker);
    else expect(existsSync(destination)).toBe(false);
  } finally {
    release();
  }
});
