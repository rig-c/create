import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { correctionApprovalFindings, currentDirectionIdentity } from '../src/corrections.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { sha256 } from '../src/current.ts';
import { DIRECTION_CORRECTION_SPEC } from '../src/direction.ts';
import { recordCommand } from '../src/record.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, correctionCommand, signoffCommand, testClock } from './clock.ts';
import { cloneFixture, findings, refusesByteIdentical, restageAndRecordDirection } from './current-direction-correction-fixture.ts';

export function checkCorrectionLifecycle(): void {
  const f = cloneFixture('2026-11-26T09:10:00Z');
  const openingExpected = currentDirectionIdentity(f.load());
  const recorded = correctionCommand([
    'record', f.dir, '--id', 'second-pass', '--path', 'described', '--stage', 'direction-review',
    '--by', 'owner', '--verbatim-file', join(f.dir, 'words.txt'), '--json',
  ]);
  expect(recorded.exit).toBe(0);
  const openRecord = JSON.parse(recorded.stdout) as JsonObject;
  expect(openRecord.schema).toBe(DIRECTION_CORRECTION_SPEC);
  expect(openRecord.on).toEqual(openingExpected);
  expect(openRecord.outcome).toBeNull();
  expect(findings(f.dir).refusals).toEqual([]);
  expect(findings(f.dir).warnings.map(w => w.code)).toEqual(['CORRECTION_OPEN']);
  expect(correctionApprovalFindings(f.load(), 'direction-review').map(x => x.code)).toEqual(['CORRECTION_PENDING']);

  // Relaying a direction-review signoff while the correction is open refuses byte-identically.
  writeFileSync(join(f.dir, 'approve.txt'), 'Approve the current direction.\n');
  testClock.set(new Date('2026-11-26T09:11:00Z'));
  refusesByteIdentical(f.dir, 'CORRECTION_PENDING', 1, () => signoffCommand([
    'direction-review', f.dir, '--by', 'owner', '--owner-chat', join(f.dir, 'approve.txt'),
    '--said-at', '2026-11-26T09:10:30Z', '--relayed-by', 'operator',
  ]));

  // Resolving before current.direction changes refuses with CORRECTION_OUTCOME and leaves project.json byte-identical.
  testClock.set(new Date('2026-11-26T09:12:00Z'));
  refusesByteIdentical(f.dir, 'CORRECTION_OUTCOME', 1, () => correctionCommand([
    'resolve', 'second-pass', f.dir, '--by', 'agent', '--reasoning-file', join(f.dir, 'reasoning.txt'),
  ]));

  // Re-recording the exact same direction spec without changing its sha256 also cannot resolve the correction.
  expect(recordCommand(['direction', f.dir, '--from', 'outputs/direction', '--direction', CURRENT_DIRECTION_PATH], Date.parse('2026-11-26T09:13:00Z')).exit).toBe(0);
  testClock.set(new Date('2026-11-26T09:14:00Z'));
  refusesByteIdentical(f.dir, 'CORRECTION_OUTCOME', 1, () => correctionCommand([
    'resolve', 'second-pass', f.dir, '--by', 'agent', '--reasoning-file', join(f.dir, 'reasoning.txt'),
  ]));

  // Updating current.direction with a changed direction spec allows resolve without --version, and a further rebuild keeps earlier records valid.
  restageAndRecordDirection(f.dir, 'evidence/intent-initial.json', 3, '2026-11-26T09:15:00Z', '2026-11-26T09:16:00Z');
  const closingExpected = currentDirectionIdentity(f.load());
  testClock.set(new Date('2026-11-26T09:17:00Z'));
  const resolved = correctionCommand([
    'resolve', 'second-pass', f.dir, '--by', 'agent', '--reasoning-file', join(f.dir, 'reasoning.txt'), '--json',
  ]);
  expect(resolved.exit).toBe(0);
  const closedRecord = JSON.parse(resolved.stdout) as JsonObject;
  expect(closedRecord.outcome).toEqual(closingExpected);
  expect(findings(f.dir).refusals).toEqual([]);
  expect(findings(f.dir).warnings).toEqual([]);

  // A subsequent rebuild of current.direction preserves both earlier closed corrections without refusal.
  restageAndRecordDirection(f.dir, 'evidence/intent-revised.json', 4, '2026-11-26T09:18:00Z', '2026-11-26T09:19:00Z');
  expect(findings(f.dir).refusals).toEqual([]);
  expect(findings(f.dir).warnings).toEqual([]);

  // Owner chat signoff now succeeds.
  testClock.set(new Date('2026-11-26T09:20:00Z'));
  expect(signoffCommand([
    'direction-review', f.dir, '--by', 'owner', '--owner-chat', join(f.dir, 'approve.txt'),
    '--said-at', '2026-11-26T09:19:30Z', '--relayed-by', 'operator',
  ]).exit).toBe(0);
  expect(findings(f.dir).refusals).toEqual([]);
}

export function checkAdoptedDirection(): void {
  // Adopt direction in place on a synthetic composed post, record a correction without --version, then rebuild canonical current.direction and resolve.
  const f = cloneFixture('2026-11-26T09:10:00Z');
  const project = f.load();
  const canonicalDirection = structuredClone((project.current as JsonObject).direction as JsonObject);
  const v4DocPath = 'evidence/direction/v4.json';
  mkdirSync(dirname(join(f.dir, v4DocPath)), { recursive: true });
  writeFileSync(join(f.dir, v4DocPath), '{"synthetic":"legacy direction v4"}\n');
  const v4Sha = sha256(readFileSync(join(f.dir, v4DocPath)));
  const composeFilePath = 'outputs/v4/compose/scene.json';
  mkdirSync(dirname(join(f.dir, composeFilePath)), { recursive: true });
  const composeBytes = Buffer.from('{"spec":"spine-parts-scene-report/1"}\n');
  writeFileSync(join(f.dir, composeFilePath), composeBytes);
  const composeSha = sha256(composeBytes);
  project.versions = [{
    n: 4,
    kind: 'post',
    rig_version: 1,
    at: '2026-11-26T08:30:00.000Z',
    built_by: 'agent',
    built_with: { create: 'direction@3' },
    outputs: [
      { path: v4DocPath, sha256: v4Sha },
      { path: composeFilePath, sha256: composeSha, bytes: composeBytes.length },
    ],
    provenance: { config: { path: v4DocPath, sha256: v4Sha }, direction: { path: v4DocPath, sha256: v4Sha }, sections: {} },
  }];
  project.corrections = [];
  delete (project.current as JsonObject).direction;
  f.save(project);

  expect(recordCommand(['direction', f.dir, '--adopt'], Date.parse('2026-11-26T09:11:00Z')).exit).toBe(0);
  testClock.set(new Date('2026-11-26T09:12:00Z'));
  const adoptedRecord = correctionCommand([
    'record', f.dir, '--id', 'from-adopted', '--path', 'described', '--stage', 'direction-review',
    '--by', 'owner', '--verbatim-file', join(f.dir, 'words.txt'), '--json',
  ]);
  expect(adoptedRecord.exit).toBe(0);
  expect((JSON.parse(adoptedRecord.stdout) as JsonObject).on).toMatchObject({
    kind: 'current.direction',
    direction: { path: v4DocPath, sha256: v4Sha },
  });

  // Replace adopted current.direction with a fresh canonical current.direction and resolve without --version.
  const afterAdopt = f.load();
  afterAdopt.versions = [];
  (afterAdopt.current as JsonObject).direction = { ...canonicalDirection, at: '2026-11-26T09:15:00.000Z' };
  f.save(afterAdopt);
  testClock.set(new Date('2026-11-26T09:16:00Z'));
  expect(correctionCommand([
    'resolve', 'from-adopted', f.dir, '--by', 'agent', '--reasoning-file', join(f.dir, 'reasoning.txt'),
  ]).exit).toBe(0);
  expect(findings(f.dir).refusals).toEqual([]);
  expect(findings(f.dir).warnings).toEqual([]);
  expect(checkProject(f.dir).refusals.filter(r => r.path.startsWith('corrections') || r.path.startsWith('current') || r.path.startsWith('signoffs'))).toEqual([]);
}
