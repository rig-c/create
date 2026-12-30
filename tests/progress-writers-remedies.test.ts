import { afterEach, beforeEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { derivedStatusReader } from '../src/derived-plan.ts';
import { recordCommand } from '../src/record.ts';
import { plantLegacyReopen, arr, fixture, obj, step } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { copyWithRunningCreatePin } from './copied-create-pin.ts';
import { checkProject, planCommand, handoff, stepStatusCommand, signoffCommand, testClock } from './clock.ts';
import { read, save, codes, words, status, refused, currentPartsProject } from './progress-writers-fixture.ts';

beforeEach(() => testClock.set(new Date('2026-11-20T00:00:00Z')));
afterEach(() => testClock.reset());

// #221: each refusal names the code of its cause and the writer that clears it.

test('a rig acceptance lapsed by a reopen is named with the reopen, not reported as missing', () => {
  const dir = join(tempDir(), 'project');
  copyWithRunningCreatePin(join(import.meta.dir, '../templates/example-chain'), dir);
  plantLegacyReopen(dir, 'rig-review', { by: 'owner', wordsFile: words(dir) });
  testClock.set(new Date('2026-11-20T00:01:00Z'));
  refused(dir, 'NUMBERED_WRITER_REMOVED', () => signoffCommand(['rig-review', dir, '--by', 'owner', '--verbatim-file', words(dir)]));
  // A signature recorded before #243 is not refused at rig-review; handoff still stops on it (#981: advance does not).
  const reviewed = read(dir);
  const earlier = arr(reviewed.signoffs).map(obj).find(s => s.stage === 'rig-review')!;
  const carried = codes(dir);
  arr(reviewed.signoffs).push({ ...earlier, by: 'owner', at: '2026-11-20T00:01:00.000Z', verbatim: 'Sign the synthetic rig.' });
  save(dir, reviewed);
  // No rig refusal at rig-review (#981: nor a lagging-stage finding).
  expect(codes(dir)).toEqual(carried);
  expect(checkProject(dir).warnings.map(f => f.code)).not.toContain('RIG_VERSION_UNACCEPTED');
  const message = refused(dir, 'RIG_VERSION_UNACCEPTED', () => handoff(dir, null));
  expect(message).toContain('versions[v1].verdicts[0]');
  expect(message).toContain('(reopens[0])');
  expect(message).toContain('numbered rig versions and verdicts are read-only, so handoff has no live accepted numbered rig');
});

test('a skipped or finished step status names the next writer call', () => {
  const dir = currentPartsProject();
  expect(refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'seethrough', 'done'))).toContain('use step-status to record in-progress');
  status(dir, 'assemble', 'in-progress');
  expect(refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'assemble', 'at-checkpoint'))).toContain('use step-status to record done');
  status(dir, 'seethrough', 'in-progress'); status(dir, 'seethrough', 'done');
  // #981: a done step runs again through in-progress, with no amendment.
  expect(refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'seethrough', 'done'))).toContain('use step-status to record in-progress');
});

test('#1450 a derived Parts step directs the operator to record the output', () => {
  testClock.reset();
  const dir = fixture(project => {
    project.stage = 'parts';
    project.current = {};
    project.advances = [];
    project.signoffs = [];
    obj(project.plan).steps = [step(project, 'seethrough'), step(project, 'assemble')];
  }, 'example-current/project.json');
  const before = read(dir);
  const row = step(before, 'seethrough');
  expect(derivedStatusReader(dir, before, testClock.now())(row)).toBe('pending');

  const message = refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'seethrough', 'in-progress'));
  expect(message).toContain('plan.steps[seethrough]');
  expect(message).toContain('rig-create record parts');
  expect(message).not.toContain('step-status turn');

  expect(recordCommand(['parts', dir, '--from', 'outputs/parts', '--config', 'specs/rig/assemble.json'], testClock.now()).exit).toBe(0);
  const after = read(dir);
  expect(step(after, 'seethrough')).toEqual(row);
  expect(derivedStatusReader(dir, after, testClock.now())(step(after, 'seethrough'))).toBe('done');
});

test('#1450 a derived turn step offers the note-based exception and accepts it', () => {
  testClock.reset();
  const dir = fixture(project => {
    project.stage = 'rigging';
    project.current = { parts: obj(project.current).parts };
    project.advances = arr(project.advances).slice(0, 1);
    project.signoffs = [];
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(row => obj(row).phase === 'rig');
  }, 'example-current/project.json');
  expect(planCommand(['add', 'turn', dir, '--by', 'agent', '--phase', 'rig', '--order', '8',
    '--does', 'Inspect the synthetic turn.', '--produces', 'A turn note.', '--rests-on', 'turn', '--bar', 'Record the exception.']).exit).toBe(0);

  const message = refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'turn', 'in-progress'));
  expect(message).toContain('rig-create record rig');
  expect(message).toContain('rig-create step-status turn <next status> --by <operator> --note-file <file>');
  const note = join(dir, 'turn-note.txt');
  writeFileSync(note, 'Inspect the synthetic turn separately.');
  expect(stepStatusCommand(['turn', 'in-progress', dir, '--by', 'agent', '--note-file', note]).exit).toBe(0);
  expect(step(read(dir), 'turn')).toMatchObject({ status: 'in-progress', status_history: [
    expect.objectContaining({ note: 'Inspect the synthetic turn separately.' }),
  ] });
});
