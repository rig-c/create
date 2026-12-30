import { expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_CHEST_LANDMARKS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { objects } from '../src/direction.ts';
import { jobHash } from '../src/job-outbox.ts';
import { decodeReviewAct, reviewActFindings } from '../src/review-act.ts';
import { USAGE_EXIT } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { readHistoricalRigV1Approval, seedStoredReviewVerdictAct } from './historical-review-fixture.ts';
import { materializeHistoricalReviewStillCheckpoint } from '../scripts/historical-review-still-fixtures.ts';
import { HISTORICAL_REVIEW_BUST_AT, materializeHistoricalReviewBustCheckpoint } from '../scripts/historical-review-bust-fixtures.ts';
import { dispatchCli } from './dispatch-cli.ts';
import { registerCleanup, temporary, projectAt, putProject, published, treeSnapshot } from './helpers/review-act.ts';

registerCleanup();

test('reads a stored manual rig acceptance without a still', async () => {
  const { root } = await published();
  const project = projectAt(root);
  const version = (project.versions as JsonObject[])[0]!;
  version.evidence = (version.evidence as JsonObject[]).filter(e => e.kind !== 'still');
  version.verdicts = [readHistoricalRigV1Approval().verdict];
  putProject(root, project);
  expect((projectAt(root).versions as JsonObject[])[0]?.verdicts).toEqual([
    expect.objectContaining({ verdict: 'accepted', review: 'rig-review' }),
  ]);
  expect(checkProject(root, projectAt(root)).refusals).toEqual([]);
});

test.each(['added', 'deduplicated'] as const)('historical numbered verdict replays with its %s still', mode => {
  const root = temporary('create-act-historical-still-');
  materializeHistoricalReviewStillCheckpoint(root);
  const snapshots = join(import.meta.dir, 'fixtures/historical-review/stills/snapshots');
  const snapshot = JSON.parse(readFileSync(join(snapshots, `rig-still-${mode}.json`), 'utf8')) as {
    checkpoint_sha256: string;
    evidence: Array<JsonObject & { path: string; sha256: string }>;
    verdicts: JsonObject[];
    receipts: Array<JsonObject & { bytes: string; sha256: string; verdict: number }>;
  };
  expect(jobHash(readFileSync(join(root, 'project.json')))).toBe(snapshot.checkpoint_sha256);
  const project = projectAt(root);
  const version = objects(project.versions)[0]!;
  const ledger = objects(project.review_acts);
  version.evidence = snapshot.evidence;
  version.verdicts = snapshot.verdicts;
  project.review_acts = [...ledger, ...snapshot.receipts];
  putProject(root, project);
  cpSync(join(snapshots, 'rig-still-publication.json'), join(root, 'review-live-v1.json'));
  const still = snapshot.evidence[0]!;
  const png = readFileSync(join(snapshots, 'rig-still-capture.png'));
  expect(jobHash(png)).toBe(still.sha256);
  writeFileSync(join(root, still.path), png);
  expect(snapshot.receipts.map(row => row.added_evidence)).toEqual(mode === 'added' ? [[still]] : [[still], []]);
  for (const row of snapshot.receipts) {
    expect(jobHash(row.bytes)).toBe(row.sha256);
    writeFileSync(join(root, 'evidence/v1', `${row.sha256}.act.json`), row.bytes);
  }
  expect(reviewActFindings(project)).toEqual([]);
  const before = treeSnapshot(root);
  const receipt = snapshot.receipts.at(-1)!;
  expect(seedStoredReviewVerdictAct(root, 1, receipt.bytes)).toEqual({
    receipt, verdict: snapshot.verdicts[receipt.verdict],
  });
  expect(treeSnapshot(root)).toEqual(before);
  version.evidence = [];
  expect(reviewActFindings(project).map(({ code, path }) => ({ code, path }))).toEqual(
    (mode === 'added' ? [1] : [1, 2]).map(index => ({ code: 'REVIEW_ACT_LEDGER_INVALID', path: `review_acts[${index}]` })),
  );
});

test.each(['bust', 'bust-mesh'] as const)('#1211 reads the published 1.19.0 %s receipt and replays it byte-for-byte', name => {
  testClock.set(HISTORICAL_REVIEW_BUST_AT);
  const root = temporary('create-act-historical-bust-');
  materializeHistoricalReviewBustCheckpoint(root);
  const fixture = join(import.meta.dir, 'fixtures/historical-review/bust');
  const snapshots = join(fixture, 'snapshots');
  const snapshot = JSON.parse(readFileSync(join(snapshots, `${name}.json`), 'utf8')) as {
    checkpoint_sha256: string;
    evidence: Array<JsonObject & { path: string; sha256: string }>;
    verdict: JsonObject;
    receipt: JsonObject & { bytes: string; sha256: string };
    bust_landmark_commands: [string, string];
    correction?: JsonObject;
  };
  expect(jobHash(readFileSync(join(root, 'project.json')))).toBe(snapshot.checkpoint_sha256);
  const project = projectAt(root);
  const rig = objects(project.versions)[0]!;
  expect(rig.registration).toMatchObject({ kind: 'frozen-rig/1' });
  rig.evidence = snapshot.evidence;
  rig.verdicts = [snapshot.verdict];
  project.review_acts = [...objects(project.review_acts), snapshot.receipt];
  if (snapshot.correction) {
    project.corrections = [...objects(project.corrections), snapshot.correction];
    cpSync(join(snapshots, `${name}-files`), root, { recursive: true });
  }
  putProject(root, project);
  cpSync(join(snapshots, `${name}-publication.json`), join(root, 'review-live-v1.json'));
  const act = readFileSync(join(snapshots, `${name}.act.json`));
  expect(act.toString('utf8')).toBe(snapshot.receipt.bytes);
  expect(jobHash(act)).toBe(snapshot.receipt.sha256);
  writeFileSync(join(root, 'evidence/v1', `${snapshot.receipt.sha256}.act.json`), act);
  expect(snapshot.evidence).toHaveLength(1);
  const still = snapshot.evidence[0]!;
  const png = readFileSync(join(fixture, 'setup.png'));
  expect(jobHash(png)).toBe(still.sha256);
  writeFileSync(join(root, still.path), png);

  const decoded = decodeReviewAct(act.toString('utf8'));
  expect(decoded.schema).toBe(JOB_CHEST_LANDMARKS_ACT_SCHEMA);
  expect(decoded.value).toMatchObject({ chestLandmarks: [expect.any(Object)] });
  if (name === 'bust-mesh') {
    expect(decoded.value).toMatchObject({ meshEdits: [expect.any(Object)] });
    expect(snapshot.correction?.artifact).toMatchObject({ kind: 'mesh-delta', actId: decoded.actId });
  } else {
    expect(decoded.value).not.toHaveProperty('meshEdits');
    expect(snapshot.correction).toBeUndefined();
  }
  expect(reviewActFindings(project)).toEqual([]);
  expect(checkProject(root, project).refusals.map(({ code, path }) => ({ code, path }))).toEqual([
    { code: 'RIGGING_INTERVIEW_PAINTING_REQUIRED', path: 'painting' },
  ]);
  const before = treeSnapshot(root);
  expect(seedStoredReviewVerdictAct(root, 1, act.toString('utf8'))).toEqual({
    receipt: snapshot.receipt,
    verdict: snapshot.verdict,
    bust_landmark_commands: snapshot.bust_landmark_commands,
  });
  expect(treeSnapshot(root)).toEqual(before);
});

test('removed file route refuses by name before opening a file and preserves project bytes', async () => {
  const { root } = await published();
  const before = readFileSync(join(root, 'project.json'));
  for (const flags of [['--from-review-file', join(root, 'missing-act.json')], ['--from-review-file'], ['--from-review-file=missing-act.json']]) {
    const { stderr, code: exit } = dispatchCli(['review', '1', root, ...flags], root);
    expect(exit).toBe(USAGE_EXIT);
    expect(stderr).toContain('NUMBERED_WRITER_REMOVED:');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  }
}, 30_000);
