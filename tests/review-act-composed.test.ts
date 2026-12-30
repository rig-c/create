import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENTS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { jobHash } from '../src/job-outbox.ts';
import { decodeReviewAct, reviewActFindings } from '../src/review-act.ts';
import { USAGE_EXIT } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { advanceCommand, checkProject, signoffCommand, testClock } from './clock.ts';
import { seedStoredVersionSignoff } from './historical-review-fixture.ts';
import { registerCleanup, projectAt, published, command, fetchAdapter, publishedComposed } from './helpers/review-act.ts';

registerCleanup();

test('#618 composed post act@6 with parts: null decodes, ingests, signs direction-review and advances to accepted', async () => {
  const { root, act, n } = await publishedComposed();
  expect(act.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
  expect(act.source.parts).toBeNull();
  expect(act.source.model?.path).toBe('outputs/v5/compose/check/build/skeleton.model.json');
  expect(decodeReviewAct(JSON.stringify(act)) as unknown).toEqual(act);
  const first = await command(root, act.actId, n);
  expect(first.stderr).toBe(''); expect(first.exit).toBe(0);
  const bytes = readFileSync(join(root, 'project.json'));
  const project = projectAt(root);
  const post = (project.versions as JsonObject[]).find(v => v.n === n)!;
  expect((post.verdicts as JsonObject[]).at(-1)).toMatchObject({ review: 'direction-review', verdict: 'accepted', by: 'user' });
  expect(reviewActFindings(project)).toEqual([]);
  expect(checkProject(root, project).refusals).toEqual([]);
  const replay = await command(root, act.actId, n);
  expect(replay.stderr).toBe(''); expect(replay.exit).toBe(0);
  expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
  expect(() => signoffCommand(['direction-review', root, '--version', '5', '--by', 'user', '--verbatim-file', join(root, 'words.txt')]))
    .toThrow(expect.objectContaining({ code: 'NUMBERED_WRITER_REMOVED', exitCode: USAGE_EXIT }));
  seedStoredVersionSignoff(root, 'direction-review', 5, {
    by: 'user',
    at: testClock.now(),
    verbatim: readFileSync(join(root, 'words.txt'), 'utf8'),
  });
  expect(advanceCommand(['accepted', root]).exit).toBe(0);
  expect(checkProject(root, projectAt(root)).refusals).toEqual([]);
}, 30_000);

test('#618 parts: null refuses rig and parts-verdict acts and non-composed post ingestion', async () => {
  const { act } = await publishedComposed();
  expect(() => decodeReviewAct(JSON.stringify({
    ...act,
    source: { ...act.source, selector: { kind: 'rig', version: 2 }, direction: null },
    value: { ...act.value, stage: 'rig-review' },
    still: { path: `${'a'.repeat(64)}.png`, sha256: 'a'.repeat(64), camera: 'fixed', frame: 'setup' },
  }))).toThrow(expect.objectContaining({ code: 'REVIEW_PARTS_ENUMERATOR_UNSUPPORTED' }));
  expect(() => decodeReviewAct(JSON.stringify({
    ...act,
    schema: 'rig-review/act@2',
    source: { ...act.source, selector: { kind: 'rig', version: 2 }, direction: null },
    value: { stage: 'rig-review', verdict: 'approved', words: 'Synthetic' },
  }))).toThrow(expect.objectContaining({ code: 'REVIEW_PARTS_ENUMERATOR_UNSUPPORTED' }));
  expect(() => decodeReviewAct(JSON.stringify(act), 'parts-verdict'))
    .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_KIND_MISMATCH' }));
  expect(() => decodeReviewAct(JSON.stringify({
    ...act,
    kind: 'parts-verdict',
    source: { ...act.source, selector: { kind: 'draft', id: 'd1' } },
    value: { verdict: 'approved', comments: [] },
  }), 'parts-verdict')).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));
  // Reader control: all 27 Review pins for Create 1.0.0–1.27.0 finalize package parts verdicts as act@6; this act@5 issues envelope tests REVIEW_PARTS_ENUMERATOR_UNSUPPORTED.
  expect(() => decodeReviewAct(JSON.stringify({
    ...act,
    schema: 'rig-review/act@5',
    kind: 'parts-verdict',
    source: { ...act.source, selector: { kind: 'draft', id: 'd1' } },
    value: { verdict: 'approved', issues: [], words: 'Synthetic' },
  }), 'parts-verdict')).toThrow(expect.objectContaining({ code: 'REVIEW_PARTS_ENUMERATOR_UNSUPPORTED' }));
  const nonComposed = await published('4-direction-post', 2);
  const withoutParts = { ...nonComposed.act, source: { ...nonComposed.act.source, parts: null } };
  expect(decodeReviewAct(JSON.stringify(withoutParts)).source.parts).toBeNull();
  const server = fetchAdapter(nonComposed.root, nonComposed.act, JSON.stringify(withoutParts));
  try {
    const before = readFileSync(join(nonComposed.root, 'project.json'));
    const result = await command(nonComposed.root, nonComposed.act.actId, 2);
    expect(result.exit).toBe(1); expect(result.stderr).toContain('REVIEW_ACT_SOURCE_STALE:');
    expect(readFileSync(join(nonComposed.root, 'project.json'))).toEqual(before);
  } finally { server.stop(true); }
}, 30_000);

test('#618 composed post act refuses differing model path, model hash or on-disk build bytes with REVIEW_ACT_SOURCE_STALE', async () => {
  const { root, act, n } = await publishedComposed();
  const rigModelPath = 'derived/review/v2/out/check/build/skeleton.model.json';
  const rigModelSha = jobHash(readFileSync(join(root, rigModelPath)));
  for (const model of [
    { path: rigModelPath, sha256: rigModelSha },
    { path: act.source.model!.path, sha256: '0'.repeat(64) },
  ]) {
    const mutated = { ...act, source: { ...act.source, model } };
    const server = fetchAdapter(root, act, JSON.stringify(mutated));
    try {
      const before = readFileSync(join(root, 'project.json'));
      const result = await command(root, act.actId, n);
      expect(result.exit).toBe(1); expect(result.stderr).toContain('REVIEW_ACT_SOURCE_STALE:');
      expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    } finally { server.stop(true); }
  }
  const { root: diskRoot, act: diskAct, n: diskN } = await publishedComposed();
  const beforeDisk = readFileSync(join(diskRoot, 'project.json'));
  writeFileSync(join(diskRoot, diskAct.source.model!.path), '{}\n');
  const staleDisk = await command(diskRoot, diskAct.actId, diskN);
  expect(staleDisk.exit).toBe(1); expect(staleDisk.stderr).toContain('REVIEW_ACT_SOURCE_STALE:');
  expect(readFileSync(join(diskRoot, 'project.json'))).toEqual(beforeDisk);
}, 30_000);
