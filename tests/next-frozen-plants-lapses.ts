import { expect } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { stepStatusCommand, amendCommand, signoffCommand, testClock } from './clock.ts';
import { plantLegacyReopen, arr, fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedStoredCheckpointSignoff } from './historical-checkpoint-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { CHECKPOINTS_DIR, REMESH_DIR, CHAIN_NOW, expectRetiredVerdict } from './next-test-helpers.ts';

export function checkLapsedApprovals(): void {
  const dir = join(tempDir(), 'reopened');
  cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), dir, { recursive: true });
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Reopen the synthetic project to parts.\n');
  const reopenAt = Date.parse('2026-11-06T02:00:00Z');
  testClock.set(new Date(reopenAt));
  plantLegacyReopen(dir, 'parts', { by: 'owner', wordsFile: words });

  const report = nextProject(dir, reopenAt);
  expect(report.refusals).toEqual([]);
  const lapseMoves = report.moves.filter(m => m.lapse !== undefined);
  expect(lapseMoves.map(m => [m.role, m.field, m.lapse?.code, m.lapse?.target_field])).toEqual([
    ['human', 'reopens[0]', 'REOPEN_SIGNOFF_LAPSED', 'signoffs[2]'],
    ['human', 'reopens[0]', 'REOPEN_SIGNOFF_LAPSED', 'signoffs[3]'],
    ['human', 'reopens[0]', 'REOPEN_SIGNOFF_LAPSED', 'signoffs[4]'],
    ['human', 'reopens[0]', 'REOPEN_SIGNOFF_LAPSED', 'signoffs[6]'],
  ]);
  for (const move of lapseMoves) {
    expect(move.act).toContain('reopens[0]');
    expect(move.act).toContain(move.lapse!.code);
  }
  const [checkpointLapse, ...stageLapses] = lapseMoves;
  expect(checkpointLapse?.awaits).toBe('signoffs[checkpoint=assemble]');
  expect(checkpointLapse?.review_act).toBeUndefined();
  expect(checkpointLapse?.command).toBeNull();
  expect(checkpointLapse).toMatchObject({
    lapse: { code: 'REOPEN_SIGNOFF_LAPSED' },
    act: expect.stringContaining('retain the lapsed signature and use step-status to continue progress'),
  });
  for (const move of stageLapses) expect(move.command).toBeNull();
  expectRetiredVerdict(report, 'signoffs[stage=parts-review]');

  // The remesh example retains its accepted stage while resuming at parts-review.
  const remeshReport = nextProject(REMESH_DIR, CHAIN_NOW);
  expect(remeshReport).toMatchObject({ refusals: [], stage: 'accepted', effective_stage: 'parts' });
  const remeshLapses = remeshReport.moves.filter(m => m.lapse?.code === 'AMENDED_STEP');
  expect(remeshLapses.length).toBeGreaterThan(0);
  for (const move of remeshLapses) {
    expect(move.role).toBe('human');
    expect(move.field).toBe('amendments[0]');
    expect(move.command).toBeNull();
  }

  // Also verify an amendment lapse plant.
  const amendDir = fixture();
  const amendAt = Date.parse('2026-11-20T00:00:00Z');
  testClock.set(new Date(amendAt));
  writeFileSync(join(amendDir, 'replacement.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  writeFileSync(join(amendDir, 'words.txt'), 'Amend synthetic part.\n');
  amendCommand([
    'parts',
    amendDir,
    '--kind',
    'part',
    '--target',
    'panel',
    '--change',
    'replacement.svg',
    '--by',
    'owner',
    '--verbatim-file',
    join(amendDir, 'words.txt'),
  ]);
  const amendReport = nextProject(amendDir, amendAt);
  const amendLapses = amendReport.moves.filter(m => m.lapse?.code === 'AMENDED_STEP');
  expect(amendLapses.length).toBeGreaterThan(0);
  expect(amendLapses[0]?.role).toBe('human');
  expect(amendLapses[0]?.field).toBe('amendments[0]');
  expect(amendLapses[0]?.awaits).toBe('signoffs[checkpoint=assemble]');
  expect(amendLapses[0]?.command).toBeNull();
  expect(amendLapses[0]?.act).toContain('Create 2.8.0');
}

export function checkRenewedSignoffs(): void {
  const dir = fixture();
  const words = join(dir, 'words.txt');
  writeFileSync(join(dir, 'replacement.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  writeFileSync(words, 'Re-approve the synthetic stage after the amendment.\n');

  const beforeAmendAt = Date.parse('2026-11-19T00:00:00Z');
  testClock.set(new Date(beforeAmendAt));
  signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words]);

  const amendAt = Date.parse('2026-11-20T00:00:00Z');
  testClock.set(new Date(amendAt));
  amendCommand([
    'rigging',
    dir,
    '--kind',
    'part',
    '--target',
    'panel',
    '--change',
    'replacement.svg',
    '--by',
    'owner',
    '--verbatim-file',
    words,
  ]);
  expect(nextProject(dir, amendAt).moves.filter(m => m.lapse?.code === 'AMENDED_STEP').map(m => [m.awaits, m.command === null])).toEqual([
    ['signoffs[checkpoint=constraints]', true],
    ['signoffs[stage=post-interview]', true],
  ]);

  testClock.set(new Date(amendAt + 60_000));
  signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words]);
  testClock.set(new Date(amendAt + 120_000));
  signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words]);
  const remainingLapses = nextProject(dir, amendAt + 120_000).moves.filter(m => m.lapse?.code === 'AMENDED_STEP');
  expect(remainingLapses.map(m => m.awaits)).toEqual([
    'signoffs[checkpoint=constraints]',
  ]);
  const checkpointLapse = remainingLapses[0]!;
  expect(checkpointLapse).toMatchObject({ role: 'human', field: 'amendments[0]' });
  expect(checkpointLapse.review_act).toBeUndefined();
  expect(checkpointLapse.command).toBeNull();
  expect(checkpointLapse.act).toContain('Create 2.8.0');

  const recordPath = join(dir, 'project.json');
  const retained = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const first = seedStoredCheckpointSignoff(retained, 'rigging', 'constraints', {
    by: 'owner', at: amendAt + 180_000, verbatim: readFileSync(words, 'utf8'),
  });
  Object.assign(first, { source: OWNER_CHAT_SOURCE, said_at: first.at, relayed_by: 'synthetic-relay' });
  seedStoredCheckpointSignoff(retained, 'rigging', 'constraints', {
    by: 'owner', at: amendAt + 240_000, verbatim: readFileSync(words, 'utf8'),
  });
  writeFileSync(recordPath, JSON.stringify(retained));
  expect(nextProject(dir, amendAt + 240_000).moves.filter(m => m.lapse?.code === 'AMENDED_STEP')).toEqual([]);

  const checked = checkProject(dir, undefined, { now: amendAt + 240_000 });
  expect(checked.refusals).toEqual([]);
  expect(checked.amendments?.[0]?.lapsed.filter(a => a.stage === 'post-interview')).toHaveLength(2);
  expect(checked.amendments?.[0]?.lapsed.filter(a => a.checkpoint === 'constraints')).toHaveLength(2);

  const healed = nextProject(dir, amendAt + 240_000);
  expect(healed.refusals).toEqual([]);
  expect(healed.moves.filter(m => m.lapse !== undefined)).toEqual([]);
  expect(healed.moves.some(m => m.act.startsWith('re-approve '))).toBe(false);
}

export function checkMotionAmendment(): void {
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  const replacement = 'replacement.json';
  const words = join(dir, 'words.txt');
  writeFileSync(join(dir, replacement), '{}\n');
  writeFileSync(words, 'Update the synthetic rig and approve the revised constraints.\n');
  const signoffAwait = 'signoffs[checkpoint=constraints]';
  const owner = ['--by', 'owner', '--verbatim-file', words];

  testClock.set(EXAMPLE_NOW);
  expect(amendCommand(['rigging', dir, '--kind', 'config-field', '--target', '/constraints', '--change', replacement, ...owner]).exit).toBe(0);
  const lapsed = nextProject(dir, testClock.now());
  expect(lapsed.awaits).toContain(signoffAwait);
  expect(lapsed.moves).toContainEqual(expect.objectContaining({
    awaits: signoffAwait, lapse: expect.objectContaining({ code: 'AMENDED_STEP', source_field: 'amendments[0]' }),
  }));
  testClock.set(EXAMPLE_NOW + 60_000);
  expect(stepStatusCommand(['constraints', 'in-progress', dir, '--by', 'agent']).exit).toBe(0);
  const path = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
  const constraints = arr(obj(project.plan).steps).map(obj).find(step => step.id === 'constraints')!;
  const at = testClock.iso();
  constraints.status = 'at-checkpoint';
  constraints.status_history = [...arr(constraints.status_history), { from_status: 'in-progress',
    status: 'at-checkpoint', by: 'agent', at, checkpoint_required: true, signoff: null }];
  project.signoffs = [...arr(project.signoffs), { stage: 'rigging', checkpoint: 'constraints', by: 'owner',
    at, verbatim: readFileSync(words, 'utf8') }];
  writeFileSync(path, JSON.stringify(project));
  const replacementSignoff = `signoffs[${arr(project.signoffs).length - 1}]`;
  expect(nextProject(dir, testClock.now()).awaits).not.toContain(signoffAwait);

  testClock.set(EXAMPLE_NOW + 120_000);
  expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'idle', '--change', replacement, ...owner]).exit).toBe(0);
  const checked = checkProject(dir, undefined, { now: testClock.now() });
  expect(checked.refusals).toEqual([]);
  expect(checked.amendments?.[1]?.keep_by_binding).toEqual([expect.objectContaining({
    path: replacementSignoff, stage: 'rigging', checkpoint: 'constraints',
  })]);
  const next = nextProject(dir, testClock.now());
  expect(next.refusals).toEqual([]);
  expect(next.awaits).not.toContain(signoffAwait);
  expect(next.moves.some(move => move.awaits === signoffAwait)).toBe(false);
  expect(next.moves).toContainEqual(expect.objectContaining({
    field: 'plan.steps[constraints].status', command: `rig-create step-status constraints done ${dir} --by agent`,
  }));
}
