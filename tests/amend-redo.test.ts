import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject as checkProjectAt, collectSignoffs } from '../src/check.ts';
import { liveRecordedSignoff } from '../src/amend.ts';
import { collectReopens } from '../src/reopen.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { seedStoredVersionSignoff } from './historical-review-fixture.ts';
import { seedStoredCheckpointSignoff } from './historical-checkpoint-fixture.ts';
import { amendCommand, checkProject, signoffCommand, stepStatusCommand, testClock } from './clock.ts';

const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
function words(dir: string): string {
  const file = join(dir, 'words.txt');
  writeFileSync(file, '﻿Redo the synthetic post work.\r\n');
  return file;
}
function amend(dir: string, stage: string, kind = 'motion-track'): void {
  writeFileSync(join(dir, 'replacement.json'), '{}\n');
  amendCommand([stage, dir, '--kind', kind, '--target', 'camera', '--change', 'replacement.json', '--by', 'owner', '--verbatim-file', words(dir)]);
}
const stepsOf = (dir: string, phase: string): string[] =>
  arr(obj(read(dir).plan).steps).map(obj).filter(s => s.phase === phase).map(s => String(s.id));
const rawEffectiveStage = (dir: string): string | null =>
  checkProjectAt(dir, undefined, { now: testClock.now(), rawStageReport: true }).effective_stage;

function redo(dir: string, id: string): void {
  for (const status of ['in-progress', 'done']) stepStatusCommand([id, status, dir, '--by', 'agent']);
}

// Amend retains project.stage; step-status follows the check's effective stage, so the cycle closes on writers alone.
describe('redoing the steps an amendment reset', () => {
  beforeEach(() => testClock.set(EXAMPLE_NOW));
  afterEach(() => testClock.reset());

  test.each(['example-numbered/example-project.json', 'legacy-example-project.json'])('%s: amend post, redo the reset steps, sign again, check exits 0', template => {
    const dir = fixture(() => {}, template);
    expect(checkProject(dir).refusals).toEqual([]);
    amend(dir, 'post');
    expect(read(dir).stage).toBe('accepted');
    expect(checkProject(dir).effective_stage).toBe('motion');
    expect(rawEffectiveStage(dir)).toBe('post');
    const post = stepsOf(dir, 'post');
    expect(post.length).toBeGreaterThan(0);
    for (const id of post) expect(obj(arr(obj(read(dir).plan).steps).map(obj).find(s => s.id === id)).status).toBe('pending');
    testClock.set(EXAMPLE_NOW + 86_400_000);
    for (const id of post) redo(dir, id);
    expect(checkProject(dir).refusals).toEqual([]);
    expect(checkProject(dir).effective_stage).toBe('direction');
    expect(rawEffectiveStage(dir)).toBe('direction-review');
    expect(() => signoffCommand(['direction-review', dir, '--by', 'owner', '--verbatim-file', words(dir)]))
      .toThrow(expect.objectContaining({ code: 'NUMBERED_WRITER_REMOVED' }));
    const postVersion = Math.max(...arr(read(dir).versions).map(obj).filter(v => v.kind === 'post').map(v => Number(v.n)));
    seedStoredVersionSignoff(dir, 'direction-review', postVersion, {
      by: 'owner',
      at: testClock.now(),
      verbatim: readFileSync(words(dir), 'utf8'),
    });
    const report = checkProject(dir);
    expect(report.refusals).toEqual([]);
    expect([report.stage, report.effective_stage]).toEqual(['accepted', 'accepted']);
    expect(read(dir).advances).toEqual(fixtureAdvances(template));
  });

  test('the resumed stage completes after its approval is signed again', () => {
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    amend(dir, 'post-interview');
    expect(checkProject(dir).effective_stage).toBe('motion');
    expect(rawEffectiveStage(dir)).toBe('post-interview');
    testClock.set(EXAMPLE_NOW + 86_400_000);
    signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
    expect(checkProject(dir).effective_stage).toBe('motion');
    expect(rawEffectiveStage(dir)).toBe('post');
    for (const id of stepsOf(dir, 'post')) redo(dir, id);
    const postVersion = Math.max(...arr(read(dir).versions).map(obj).filter(v => v.kind === 'post').map(v => Number(v.n)));
    seedStoredVersionSignoff(dir, 'direction-review', postVersion, {
      by: 'owner',
      at: testClock.now(),
      verbatim: readFileSync(words(dir), 'utf8'),
    });
    const report = checkProject(dir);
    expect(report.refusals).toEqual([]);
    expect([report.stage, report.effective_stage]).toEqual(['accepted', 'accepted']);
  });

  test('a rigging config-field amendment resets the suffix and a stored later checkpoint stays live', () => {
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    amend(dir, 'rigging', 'config-field');
    testClock.set(EXAMPLE_NOW + 86_400_000);
    const pending = arr(obj(read(dir).plan).steps).map(obj).filter(s => s.status === 'pending').map(s => String(s.id));
    expect(pending).toEqual(['bones', 'meshes', 'constraints', 'motion', 'camera', 'timing', 'composition']);
    expect(checkProject(dir).amendments![0]!.lapsed.filter(a => a.checkpoint !== undefined).map(a => a.checkpoint)).toEqual(['constraints', 'constraints']);
    const historical = read(dir);
    seedStoredCheckpointSignoff(historical, 'rigging', 'constraints', { by: 'owner', at: testClock.now(), verbatim: readFileSync(words(dir), 'utf8') });
    writeFileSync(join(dir, 'project.json'), JSON.stringify(historical));
    for (const id of pending.slice(0, 4)) redo(dir, id);
    const report = checkProject(dir);
    expect(report.refusals).toEqual([]);
    expect([report.stage, report.effective_stage]).toEqual(['accepted', 'rigging']);
    expect(rawEffectiveStage(dir)).toBe('rig-review');
    const after = read(dir);
    const live = collectSignoffs(after, []).filter(s => s.checkpoint === 'constraints' && liveRecordedSignoff(collectReopens(after, []), s));
    expect(live.map(s => s.at)).toEqual([testClock.now()]);
  });

});

function fixtureAdvances(template: string): JsonObject['advances'] {
  return read(fixture(() => {}, template)).advances;
}
