import { expect } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { objects } from '../src/direction.ts';
import { recordCommand } from '../src/record.ts';
import type { JsonObject } from '../src/templates.ts';
import { correctionCommand, testClock } from './clock.ts';
import { cloneFixture, findings, refusesByteIdentical } from './current-direction-correction-fixture.ts';
import { tempDir } from './helpers.ts';

export function checkMigrationFeedback(): void {
  const { dir } = cloneFixture();
  refusesByteIdentical(dir, 'DIRECTION_FEEDBACK_REF_INVALID', 1, () => recordCommand([
    'direction', dir, '--from', 'outputs/direction', '--direction', CURRENT_DIRECTION_PATH, '--answers-feedback', '2:0',
  ], testClock.now()));
}

export function checkInvalidCorrectionInputs(): void {
  const f = cloneFixture('2026-11-26T09:10:00Z');

  // --model-file without --version is a usage refusal (exit 2).
  refusesByteIdentical(f.dir, 'CORRECTION_USAGE', 2, () => correctionCommand([
    'record', f.dir, '--id', 'bad-flag', '--path', 'described', '--stage', 'direction-review',
    '--model-file', 'outputs/direction/check/build/skeleton.model.json', '--by', 'owner', '--verbatim-file', join(f.dir, 'words.txt'),
  ]));

  // Omitting selector flags on rig-review or made path remains a usage refusal (exit 2).
  refusesByteIdentical(f.dir, 'CORRECTION_USAGE', 2, () => correctionCommand([
    'record', f.dir, '--id', 'rig-missing-selector', '--path', 'described', '--stage', 'rig-review',
    '--by', 'owner', '--verbatim-file', join(f.dir, 'words.txt'),
  ]));

  // Passing --version or --model-file when resolving a current.direction correction is a usage refusal (exit 2).
  correctionCommand([
    'record', f.dir, '--id', 'open-current', '--path', 'described', '--stage', 'direction-review',
    '--by', 'owner', '--verbatim-file', join(f.dir, 'words.txt'),
  ]);
  for (const extra of [['--version', '1'], ['--model-file', 'outputs/direction/check/build/skeleton.model.json'], ['--draft', 'd1']]) {
    refusesByteIdentical(f.dir, 'CORRECTION_USAGE', 2, () => correctionCommand([
      'resolve', 'open-current', f.dir, ...extra, '--by', 'agent', '--reasoning-file', join(f.dir, 'reasoning.txt'),
    ]));
  }

  // Missing current.direction refuses record with CORRECTION_SOURCE and resolve with CORRECTION_OUTCOME.
  const withoutDirection = f.load();
  withoutDirection.corrections = [];
  delete (withoutDirection.current as JsonObject).direction;
  f.save(withoutDirection);
  refusesByteIdentical(f.dir, 'CORRECTION_SOURCE', 1, () => correctionCommand([
    'record', f.dir, '--id', 'no-current', '--path', 'described', '--stage', 'direction-review',
    '--by', 'owner', '--verbatim-file', join(f.dir, 'words.txt'),
  ]));

  // Unbound specs/direction/direction.json in current.direction.built_from refuses before writing.
  const restored = cloneFixture('2026-11-26T09:10:00Z');
  const missingSpec = restored.load();
  missingSpec.corrections = [];
  const dirNode = (missingSpec.current as JsonObject).direction as JsonObject;
  dirNode.built_from = (dirNode.built_from as JsonObject[]).filter(row => row.path !== CURRENT_DIRECTION_PATH);
  restored.save(missingSpec);
  refusesByteIdentical(restored.dir, 'CORRECTION_SOURCE', 1, () => correctionCommand([
    'record', restored.dir, '--id', 'unbound-spec', '--path', 'described', '--stage', 'direction-review',
    '--by', 'owner', '--verbatim-file', join(restored.dir, 'words.txt'),
  ]));
}

export function checkTamperedCorrections(): void {
  const f = cloneFixture('2026-11-26T09:10:00Z');
  correctionCommand([
    'record', f.dir, '--id', 'tamper-open', '--path', 'described', '--stage', 'direction-review',
    '--by', 'owner', '--verbatim-file', join(f.dir, 'words.txt'),
  ]);

  // One-byte edits to open record_sha256 or direction.sha256 refuse with DIRECTION_CORRECTION_OUTCOME.
  for (const mutate of [
    (on: JsonObject) => { const h = String(on.record_sha256); on.record_sha256 = (h[0] === '0' ? '1' : '0') + h.slice(1); },
    (on: JsonObject) => { const d = on.direction as JsonObject; const h = String(d.sha256); d.sha256 = (h[0] === '0' ? '1' : '0') + h.slice(1); },
    (on: JsonObject) => { (on.direction as JsonObject).path = 'specs/direction/other.json'; },
  ]) {
    const candidate = f.load();
    mutate((candidate.corrections as JsonObject[]).at(-1)!.on as JsonObject);
    expect(findings(f.dir, candidate).refusals.map(r => r.code)).toContain('DIRECTION_CORRECTION_OUTCOME');
  }

  // One-byte edits to closed outcome record_sha256 or direction.sha256 also refuse with DIRECTION_CORRECTION_OUTCOME.
  for (const mutate of [
    (outcome: JsonObject) => { const h = String(outcome.record_sha256); outcome.record_sha256 = (h[0] === '0' ? '1' : '0') + h.slice(1); },
    (outcome: JsonObject) => { const d = outcome.direction as JsonObject; const h = String(d.sha256); d.sha256 = (h[0] === '0' ? '1' : '0') + h.slice(1); },
  ]) {
    const candidate = f.load();
    mutate((candidate.corrections as JsonObject[])[0]!.outcome as JsonObject);
    expect(findings(f.dir, candidate).refusals.map(r => r.code)).toContain('DIRECTION_CORRECTION_OUTCOME');
  }

  // Downgrading a current.direction correction to @1 refuses with CORRECTION_MALFORMED.
  const downgraded = f.load();
  (downgraded.corrections as JsonObject[]).at(-1)!.schema = 'rig-create/correction@1';
  expect(findings(f.dir, downgraded).refusals.map(r => r.code)).toContain('CORRECTION_MALFORMED');
}

export function checkNumberedSelectors(): void {
  const dir = join(tempDir(), 'numbered-correction');
  cpSync(join(import.meta.dir, 'fixtures/correction-api-path/post'), dir, { recursive: true });
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  expect(findings(dir, project).refusals).toEqual([]);
  const record = ['record', dir, '--id', 'numbered', '--path', 'described', '--stage', 'direction-review',
    '--by', 'user', '--verbatim-file', join(dir, 'words.txt')];
  const resolve = ['resolve', 'response', dir, '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')];
  for (const flag of [['--version', '1'], ['--model-file', 'evidence/source.model.json']]) {
    refusesByteIdentical(dir, 'CORRECTION_USAGE', 2, () => correctionCommand([...record, ...flag]));
    refusesByteIdentical(dir, 'CORRECTION_USAGE', 2, () => correctionCommand([...resolve, ...flag]));
  }

  const stored = objects(project.corrections)[0]!;
  writeFileSync(join(dir, 'evidence/numbered-identity.json'), JSON.stringify(stored.on));
  const withInventory = [...record];
  withInventory[withInventory.indexOf('direction-review')] = 'parts-review';
  refusesByteIdentical(dir, 'CORRECTION_SOURCE', 1, () => correctionCommand([
    ...withInventory, '--parts-file', 'evidence/numbered-identity.json',
  ]));
  stored.outcome = null;
  delete stored.closure;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  refusesByteIdentical(dir, 'CORRECTION_OUTCOME', 1, () => correctionCommand(resolve));
}
