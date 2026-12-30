import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordCommand } from '../src/record.ts';
import { decodeReviewAct, decodeReviewResponse, matchesActProjectSource, reviewActFindings, setReviewActFetchTimeoutMs } from '../src/review-act.ts';

const digest = 'a'.repeat(64);
const file = { path: 'model.json', sha256: digest };
const reviewer = { id: 'reader', role: 'owner' };
const authority = { actor: 'human', channel: 'review-ui', reviewer };
const selector = { kind: 'rig', version: 1 };
const source = { selector, model: file, direction: null, plan: null, sourceHash: digest, projectHash: digest,
  package: { id: 'pkg', revision: '1' }, parts: { enumeratorVersion: '2.25.0', manifest: file, images: [] } };
const value = { stage: 'rig-review', verdict: 'approved', words: 'ok' };
const act = { schema: 'rig-review/act@2', kind: 'review-verdict', jobId: 'job', actId: 'act', askId: 'ask',
  publicationId: 'pub', at: '2026-01-01T00:00:00Z', source, authority, value };
const invalid = expect.objectContaining({ code: 'REVIEW_ACT_INVALID' });

test('legacy verdict requires scalar role, verdict and selector kind', () => {
  expect(JSON.stringify(decodeReviewAct(JSON.stringify(act)))).toBe(JSON.stringify(act));
  for (const patch of [
    { authority: { ...authority, reviewer: { ...reviewer, role: ['owner'] } } },
    { value: { ...value, verdict: ['approved'] } },
    { value: { ...value, stage: 'direction-review' }, source: { ...source, selector: { ...selector, kind: ['post'] } } },
  ]) expect(() => decodeReviewAct(JSON.stringify({ ...act, ...patch }))).toThrow(invalid);
});

test('checkpoint and parts outcomes reject arrays that stringify to a valid choice', () => {
  const checkpoint = { ...act, kind: 'checkpoint', source: { ...source, plan: { steps: [{ id: 'step', hash: digest }] } },
    value: { planStepId: 'step', checkpointId: 'check', outcome: ['pass'], words: 'ok' } };
  expect(decodeReviewAct(JSON.stringify({ ...checkpoint, value: { ...checkpoint.value, outcome: 'pass' } }), 'checkpoint').value.outcome).toBe('pass');
  expect(() => decodeReviewAct(JSON.stringify(checkpoint), 'checkpoint')).toThrow(invalid);
  const parts = { ...act, kind: 'parts-verdict', source: { ...source, selector: { kind: 'draft', id: 'draft' } },
    value: { verdict: 'pending', words: '', parts: [{ partId: 'part', part: { outcome: ['clean'], note: '' }, mesh: { outcome: 'clean', note: '' } }] } };
  const row = { partId: 'part', part: { outcome: 'clean', note: '' }, mesh: { outcome: 'clean', note: '' } };
  const rows = (count: number) => JSON.stringify({ ...parts, value: { ...parts.value, parts: Array.from({ length: count }, () => row) } });
  expect(decodeReviewAct(rows(1), 'parts-verdict').value.verdict).toBe('pending');
  expect(() => decodeReviewAct(rows(2), 'parts-verdict')).toThrow(invalid);
  expect(() => decodeReviewAct(JSON.stringify(parts), 'parts-verdict')).toThrow(invalid);
});

test('missing actor, blank reviewer and invalid versions refuse', () => {
  for (const patch of [
    { authority: { reviewer, channel: 'review-ui' } },
    { authority: { ...authority, reviewer: { ...reviewer, id: ' ' } } },
    ...[-0, 1.5, Number.MAX_SAFE_INTEGER + 1].map(version => ({ source: { ...source, selector: { ...selector, version } } })),
  ]) expect(() => decodeReviewAct(JSON.stringify({ ...act, ...patch }))).toThrow(invalid);
});

test('fetch rejects truncated JSON, schema drift and mismatched identities', () => {
  const fetch = (text: string) => decodeReviewResponse(text, 'job', 'act', 'request');
  const response = { schema: 'rig-review/job-api@2', verb: 'fetch-act', jobId: 'job', requestId: 'request', ok: true, value: act };
  expect(fetch(JSON.stringify(response)).bytes).toBe(JSON.stringify(act));
  expect(() => fetch('{')).toThrow(invalid);
  expect(() => fetch(JSON.stringify({ ...response, schema: 'unknown' }))).toThrow(expect.objectContaining({ code: 'REVIEW_API_SCHEMA_UNSUPPORTED' }));
  expect(() => fetch(JSON.stringify({ ...response, requestId: 'other' }))).toThrow(invalid);
  expect(() => fetch(JSON.stringify({ ...response, value: { ...act, actId: 'other' } }))).toThrow(invalid);
});

test('fetch timeout requires a positive safe integer', () => {
  for (const ms of [NaN, Infinity, -Infinity, -0, 0.5]) expect(() => setReviewActFetchTimeoutMs(ms)).toThrow(RangeError);
});

test('source hash binds exact project bytes and partial receipts fail replay', () => {
  const bound = { jobId: 'job', source: { projectHash: createHash('sha256').update('{}').digest('hex') } };
  expect(matchesActProjectSource(bound, '{}')).toBe(true);
  expect(matchesActProjectSource(bound, '{}\n')).toBe(false);
  expect(reviewActFindings({ review_acts: [{ kind: 'review-verdict' }] }).map(row => row.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
});

test('record refuses repeated flags, blank values, incomplete pairs and escaping paths before writing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'record-audit-'));
  try {
    const project = join(dir, 'project.json');
    mkdirSync(join(dir, 'outputs', 'rig'), { recursive: true });
    const output = join(dir, 'outputs', 'rig', 'model.json');
    writeFileSync(project, '{}\n');
    writeFileSync(output, 'original');
    const args = ['rig', dir, '--config', 'config.json', '--from', 'outputs/rig.next'];
    for (const flags of [['--from', 'other'], ['--by', ' '], ['--keypoints', 'points.json'], ['--adopt']]) {
      expect(() => recordCommand([...args, ...flags], 0)).toThrow(expect.objectContaining({ code: 'RECORD_USAGE' }));
    }
    expect(() => recordCommand(['motion', dir, '--from', '../outside'], 0)).toThrow(expect.objectContaining({ code: 'RECORD_FROM_INVALID' }));
    expect(readFileSync(project, 'utf8')).toBe('{}\n');
    expect(readFileSync(output, 'utf8')).toBe('original');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
