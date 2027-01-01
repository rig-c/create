import { expect } from 'bun:test';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject as checkProjectRaw, type Finding } from '../src/check.ts';
import { DIRECTION_PATCH_SINCE, directionPostIdentity, objects } from '../src/direction.ts';
import type { JsonObject } from '../src/templates.ts';
import {
  TEST_NOW,
  correctionCommand,
  checkCorrections,
  assertCorrectionApproval,
  checkDirections,
  directionCommand,
  signoffCommand,
  testClock,
} from './clock.ts';
import { setup, write, refuses, checked } from './direction-retained-fixture.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDirectionPost } from './numbered-seed.ts';
import { retainedCorrectionCommand } from './retained-correction-writer.ts';

const frozenDirection = join(import.meta.dir, '../templates/example-numbered/example-direction');

function recordDescribed(f: ReturnType<typeof setup>) { testClock.set(new Date('2026-11-04T09:10:00Z')); retainedCorrectionCommand(['record', f.dir, '--id', 'frame', '--path', 'described', '--stage', 'direction-review', '--version', '2', '--by', 'user', '--verbatim-file', join(f.dir, 'words.txt')]); }

export function replayDescribedClosure() {
  const dir = join(tempDir(), 'direction-probe');
  cpSync(frozenDirection, dir, { recursive: true });
  const projectPath = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(projectPath, 'utf8')) as JsonObject;
  project.versions = objects(project.versions).filter(version => version.kind === 'rig');
  project.corrections = [];
  writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
  rmSync(join(dir, 'evidence/direction'), { recursive: true });

  testClock.set('2026-11-04T09:10:00Z');
  expect(write(dir).exit).toBe(0);
  testClock.set('2026-11-04T09:20:00Z');
  expect(retainedCorrectionCommand(['record', dir, '--id', 'frame', '--stage', 'direction-review', '--path', 'described',
    '--version', '2', '--by', 'user', '--verbatim-file', join(dir, 'words.txt')]).exit).toBe(0);
  testClock.set('2026-11-04T09:30:00Z');
  expect(seedRetainedDirectionPost(['write', '3', dir, '--file', 'evidence/revised-input.json', '--rig', '1'], testClock.now()).exit).toBe(0);
  testClock.set('2026-11-04T09:40:00Z');
  expect(retainedCorrectionCommand(['resolve', 'frame', dir, '--version', '3', '--by', 'agent',
    '--reasoning-file', join(dir, 'reasoning.txt')]).exit).toBe(0);

  for (const path of ['evidence/direction/v2.json', 'evidence/direction/v3.json']) {
    expect(readFileSync(join(dir, path))).toEqual(readFileSync(join(frozenDirection, path)));
  }
  expect(checked(dir)).toEqual([]);
  const corrCtx = { dir, project: JSON.parse(readFileSync(projectPath, 'utf8')) as JsonObject, refusals: [] as Finding[], warnings: [] as Finding[] };
  checkCorrections(corrCtx);
  expect(corrCtx.refusals).toEqual([]);
  const result = corrCtx.project;
  const correction = objects(result.corrections)[0]!;
  expect(correction.schema).toBe('rig-create/correction@2');
  expect((correction.artifact as JsonObject).kind).toBe('description');
  const on = correction.on as JsonObject;
  const outcome = correction.outcome as JsonObject;
  expect(on.model).toEqual(outcome.model);
  expect((on.direction as JsonObject).sha256).not.toBe((outcome.direction as JsonObject).sha256);
}

export function blockPendingApproval() {
  const f = setup();
  write(f.dir);
  recordDescribed(f);
  const p = f.load();
  const ctx = { dir: f.dir, project: p, refusals: [] as Finding[], warnings: [] as Finding[] };
  checkCorrections(ctx);
  expect(ctx.refusals).toEqual([]);
  expect(ctx.warnings.map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);
  refuses('CORRECTION_PENDING', () => assertCorrectionApproval(f.dir, p, 'direction-review'));
  refuses('NUMBERED_WRITER_REMOVED', () => signoffCommand(['direction-review', f.dir, '--by', 'user', '--verbatim-file', join(f.dir, 'words.txt')]));
}

export function refuseRemovedPatchFlags() {
  const f = setup();
  write(f.dir);
  const before = readFileSync(join(f.dir, 'project.json'));
  expect(() => correctionCommand(['record', f.dir, '--id', 'frame', '--path', 'made', '--stage', 'direction-review', '--direction-patch-file', 'evidence/patch.json', '--by', 'user', '--verbatim-file', join(f.dir, 'words.txt')]))
    .toThrow(expect.objectContaining({ code: 'CORRECTION_DIRECTION_PATCH_FILE_REMOVED', exitCode: 2 }));
  expect(() => directionCommand(['patch', '3', f.dir, '--patch-file', 'evidence/patch.json']))
    .toThrow(expect.objectContaining({ code: 'NUMBERED_WRITER_REMOVED', exitCode: 2 }));
  expect(() => directionCommand(['write', '3', f.dir, '--file', 'evidence/input.json', '--rig', '1', '--patch-file', 'evidence/patch.json']))
    .toThrow(expect.objectContaining({ code: 'NUMBERED_WRITER_REMOVED', exitCode: 2 }));
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  expect(existsSync(join(f.dir, 'evidence/direction/v3.json'))).toBe(false);
}

export function checkLegacyPatchWarnings() {
  const f = setup();
  write(f.dir);
  const identity = directionPostIdentity(f.dir, f.load(), 2);
  const baseline = checkProjectRaw(f.dir, undefined, { now: TEST_NOW, readOnly: true }).refusals;
  const p = f.load();
  objects(p.versions).find(v => v.n === 2)!.direction_origin = { source_post: 1, patch: { path: 'evidence/missing-patch.json', sha256: 'a'.repeat(64) }, result: identity.direction! };
  p.corrections = [{ schema: 'rig-create/correction@2', id: 'frame', path: 'made', by: 'user', at: '2026-11-04T09:10:00Z', verbatim: 'Tighten framing', stage: 'direction-review', on: identity, artifact: { kind: 'direction-patch', patch: { path: 'evidence/missing-patch.json', sha256: 'a'.repeat(64) }, state: 'preview/pending', result: null }, outcome: null, resolves: null }];
  f.save(p);
  const before = readFileSync(join(f.dir, 'project.json'));
  expect(() => correctionCommand(['resolve', 'frame', f.dir, '--by', 'agent', '--reasoning-file', join(f.dir, 'reasoning.txt')]))
    .toThrow(expect.objectContaining({ code: 'CORRECTION_DIRECTION_PATCH_FILE_REMOVED', exitCode: 2 }));
  expect(readFileSync(join(f.dir, 'project.json'))).toEqual(before);
  const dirCtx = { dir: f.dir, project: p, refusals: [] as Finding[], warnings: [] as Finding[] };
  checkDirections(dirCtx);
  checkCorrections(dirCtx);
  expect(dirCtx.refusals).toEqual([]);
  const report = checkProjectRaw(f.dir, undefined, { now: TEST_NOW, readOnly: true, recordReads: true });
  expect(report.refusals).toEqual(baseline);
  const patchWarnings = report.warnings.filter(w => w.code === 'DIRECTION_PATCH_LEGACY');
  expect(patchWarnings.map(w => w.path)).toEqual(['corrections[0].artifact.patch', 'versions[v2].direction_origin.patch']);
  for (const w of patchWarnings) expect(w.message).toContain(DIRECTION_PATCH_SINCE);
  expect(report.reads!.some(r => r.path.includes('missing-patch.json'))).toBe(false);
}

export function refuseNonPostOutcomes() {
  const dir = join(tempDir(), 'direction-probe');
  cpSync(frozenDirection, dir, { recursive: true });
  const record = readFileSync(join(dir, 'project.json'), 'utf8');
  for (const kind of ['rig', 'draft', 'parts']) {
    const project = JSON.parse(record) as JsonObject;
    const correction = objects(project.corrections)[0]!;
    (correction.outcome as JsonObject).kind = kind;
    const ctx = { dir, project, refusals: [] as Finding[], warnings: [] as Finding[] };
    checkCorrections(ctx);
    expect(ctx.refusals.map(f => f.code)).toContain('DIRECTION_CORRECTION_OUTCOME');
  }
}

export async function reproduceCorrectionBytes() {
  const { generateCorrectionFixture } = await import('../scripts/generate-correction-fixture.ts');
  const files = generateCorrectionFixture(join(tempDir(), 'legacy'));
  for (const [path, bytes] of Object.entries(files)) {
    expect(readFileSync(join(import.meta.dir, 'fixtures/correction-api-path', path)).equals(bytes)).toBe(true);
  }
}
