import { expect, test } from 'bun:test';
import type { ActV3, PendingAskV3 } from '@rig-c/review/job-host';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ctx } from '../src/check.ts';
import { checkComposeValues, composableOptions, readComposeValue } from '../src/compose-value.ts';
import { ingestedJobActs, partsStructureSnapshot, pendingJobActs } from '../src/job-acts.ts';
import { validateRunRecord } from '../src/run-record.ts';

const names = ['constructor', '__proto__', 'toString'];
const compose = {
  canvas: { width: 8, height: 8 },
  plates: names.map(name => ({ name, image: 'plate.png', at: [0, 0] })),
  order: [...names, 'hero'], character: { offset: [0, 0], scale: 1 }, idle_tracks: [],
};

test('prototype names survive as candidate and plate IDs but cannot extend a closed value', () => {
  const options = names.map(id => ({ id, label: id, kind: 'value', fragment: { compose } }));
  const candidates = composableOptions({ asks: [{ id: 'constructor', options }] });
  expect(candidates.map(row => row.optionId)).toEqual(names);
  for (const row of candidates) {
    expect(readComposeValue(row.compose, 'candidate').order).toEqual(compose.order);
    expect(() => readComposeValue({ ...compose, [row.optionId]: true }, 'candidate')).toThrow(expect.objectContaining({ code: 'COMPOSE_VALUE_INVALID' }));
  }
});

test('duplicate and blank tokens and non-finite dimensions refuse', () => {
  for (const patch of [{ order: ['a', 'a'] }, { order: [' '] }, { canvas: { width: Infinity, height: 8 } }]) {
    expect(() => readComposeValue({ ...compose, ...patch }, 'value')).toThrow(expect.objectContaining({ code: 'COMPOSE_VALUE_INVALID' }));
  }
});

test('no post_composition item contributes no compose finding', () => {
  const ctx = { items: [], refusals: [] } as unknown as Ctx;
  checkComposeValues(ctx);
  expect(ctx.refusals).toEqual([]);
});

const verdict = (actId: string) => ({
  jobId: 'job', actId, publicationId: 'current', askId: 'ask', kind: 'review-verdict',
  source: { selector: { kind: 'draft', id: 'draft' }, sourceHash: 'a'.repeat(64) },
  value: { stage: 'rig-review' },
} as unknown as ActV3);

test('partial receipts, invalid IDs and stale jobs cannot consume prototype IDs or duplicate acts', () => {
  const acts = names.map(verdict);
  const rows = pendingJobActs({ review_acts: [
    { jobId: 'job' }, { jobId: 'job', actId: '' }, { jobId: 'old', actId: names[0]! },
  ] }, [...acts, ...acts], '.');
  expect(rows.map(row => row.actId)).toEqual(names);
  for (const row of rows) expect(row.unavailable?.code).toBe('NUMBERED_ACT_RETIRED');
});

test('draft receipts cannot answer a stale publication or mismatched source digest', () => {
  const act = verdict('constructor');
  const project = { review_acts: [{ jobId: act.jobId, actId: act.actId }] };
  const ask = { askId: 'ask', publicationId: 'current', source: act.source, subject: { kind: 'review-verdict', stage: 'rig-review' } } as unknown as PendingAskV3;
  expect(ingestedJobActs(project, [ask], [act, act], '.')).toHaveLength(1);
  expect(ingestedJobActs(project, [{ ...ask, publicationId: 'old' }], [act], '.')).toEqual([]);
  const changed = { ...ask, source: { ...ask.source, sourceHash: 'b'.repeat(64) } } as PendingAskV3;
  expect(ingestedJobActs(project, [changed], [act], '.')).toEqual([]);
});

for (const dangling of [true, false]) {
  test(`snapshot skips an occupied ${dangling ? 'dangling' : 'escaping'} symlink`, () => {
    const root = mkdtempSync(join(tmpdir(), 'snapshot-'));
    try {
      const project = join(root, 'project');
      mkdirSync(join(project, 'evidence'), { recursive: true });
      const outside = join(root, 'outside');
      if (!dangling) writeFileSync(outside, '{}');
      symlinkSync(outside, join(project, 'evidence/structure-draft.json'));
      expect(partsStructureSnapshot(project, {}, 'draft')).toEqual({ path: 'evidence/structure-draft-1.json', valid: false });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

const run = {
  spec: 'rig-run/1', package: { name: '@rig-c/parts', version: '1' }, command: 'rig',
  started_at: '2026-11-07T00:00:00.000Z', finished_at: '2026-11-07T00:00:01.000Z',
  config: { path: '../config.json', sha256: '1'.repeat(64) },
  outputs: [{ path: 'rig.json', sha256: '2'.repeat(64) }],
};
const raw = JSON.stringify(run);
function malformed(input: string | Buffer) {
  expect(() => validateRunRecord(Buffer.from(input), 'run.json')).toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED' }));
}

test('run shape rejects truncation, missing fields, prototype extras, numeric versions and noncanonical outputs', () => {
  expect(validateRunRecord(Buffer.from(raw), 'run.json').record).toEqual(run);
  malformed(raw.slice(0, -1));
  malformed('{!');
  malformed(JSON.stringify({ ...run, outputs: undefined }));
  for (const name of names) malformed(JSON.stringify({ ...run, [name]: true }));
  malformed(raw.replace('"1"', '9007199254740993'));
  malformed(raw.replace('rig.json', './rig.json'));
});

test('run rejects duplicate keys before a later value can mask the original', () => {
  malformed(raw.replace('"command"', '"command":"bad","command"'));
  malformed(raw.replace('"path"', '"pa\\u0074h":"bad","path"'));
});

test('run rejects malformed UTF-8 inside an otherwise valid string', () => {
  const bytes = Buffer.from(raw);
  bytes[bytes.indexOf('rig.json')] = 0xff;
  malformed(bytes);
});

test('package name must be a string even when a singleton array stringifies identically', () => {
  malformed(raw.replace('"@rig-c/parts"', '["@rig-c/parts"]'));
});
