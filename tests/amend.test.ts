import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { AMENDMENT_APPROVAL_GAPS, keepByBinding, liveRecordedSignoff } from '../src/amend.ts';
import { collectSignoffs, formatReport } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { collectReopens, liveSignoff } from '../src/reopen.ts';
import { latestAccepted, readVersions } from '../src/review.ts';
import { signoffIdentity } from '../src/stage-progress.ts';
import { STAGES, stageIndex, stageOfStep } from '../src/stages.ts';
import { amend, amendMotion, nonLive, read, refusal, save, words } from './amend-fixture.ts';
import { advanceCommand, checkProject, handoff, stepStatusCommand, testClock } from './clock.ts';
import { arr, fixture, obj, plantLegacyReopen, step } from './fixtures.ts';
import { seedStoredCheckpointProgress, seedStoredCheckpointSignoff } from './historical-checkpoint-fixture.ts';

describe('forward human amendments', () => {
  beforeEach(() => testClock.set(EXAMPLE_NOW));
  afterEach(() => testClock.reset());

  test('writer-built synthetic example names every lapsed approval and the live upstream list', () => {
    // The retained example and its assets are generated through the public writers.
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    expect(checkProject(dir).refusals).toEqual([]);
    expect(checkProject(dir).warnings).toEqual([]);
    const before = read(dir);
    amend(dir, 'parts', ['--source', 'synthetic relay']);
    const after = read(dir);
    expect(after.stage).toBe(before.stage);
    expect(after.signoffs).toEqual(before.signoffs);
    expect(after.versions).toEqual(before.versions);
    const record = obj(arr(after.amendments)[0]);
    expect(record).toEqual({ target: { stage: 'parts', kind: 'part', id: 'panel' }, by: 'owner', at: new Date(EXAMPLE_NOW).toISOString(), verbatim: '\uFEFFReplace the synthetic panel.\r\n', source: 'synthetic relay', changes: [{ path: 'replacement.svg', sha256: createHash('sha256').update(readFileSync(join(dir, 'replacement.svg'))).digest('hex') }] });
    const report = checkProject(dir);
    expect(report.refusals).toEqual([]);
    expect(report.effective_stage).toBe('parts');
    const summary = report.amendments![0]!;
    expect(summary.lapsed.filter(a => a.path.startsWith('signoffs')).map(a => a.path)).toEqual(nonLive(after).map(i => `signoffs[${i}]`));
    expect(summary.lapsed.some(a => a.stage === 'parts-review')).toBe(true);
    expect(summary.lapsed.some(a => a.stage === 'rigging-interview')).toBe(true);
    expect(summary.lapsed.some(a => a.stage === 'post-interview')).toBe(true);
    expect(summary.lapsed.some(a => a.stage === 'direction-review')).toBe(true);
    expect(summary.lapsed.some(a => a.path.includes('.verdicts['))).toBe(true);
    expect(summary.upstream.map(a => a.stage)).toEqual(['interview', 'plan-approved']);
    for (const approval of summary.lapsed) {
      expect(approval.reason).toBe('no binding proves independence');
      expect(approval.gap).toBe(AMENDMENT_APPROVAL_GAPS[approval.stage]);
    }
    expect(summary.keep_by_binding).toEqual([]);
    expect(keepByBinding(after, obj(record.target), { stage: 'rigging', checkpoint: 'constraints' })).toBe(false);
    const printed = formatReport(report);
    for (const approval of [...summary.lapsed, ...summary.upstream]) expect(printed).toContain(approval.path);
    expect(printed).toContain('keep-by-binding (0)');
    expect(printed).toContain('no binding proves independence (G7)');
    refusal(() => handoff(dir, null), 'RIG_VERSION_UNACCEPTED');
  });

  test.each(STAGES.filter(s => s.id !== 'accepted').flatMap(s => ['legacy-example-project.json', 'example-numbered/example-project.json'].map(template => [s.id, template] as const))
    .filter(([stage, template]) => stage !== 'rigging-interview' || template !== 'legacy-example-project.json'))('amend %s and reopen have equal liveness in %s', (stage, template) => {
    const amendmentDir = fixture(() => {}, template);
    const reopenDir = fixture(() => {}, template);
    amend(amendmentDir, stage);
    plantLegacyReopen(reopenDir, stage, { by: 'owner', wordsFile: words(reopenDir) });
    const amended = read(amendmentDir);
    const reopened = read(reopenDir);
    expect(nonLive(amended)).toEqual(nonLive(reopened));
    expect(readVersions(amended)).toEqual(readVersions(reopened));
    const history = collectSignoffs(amended, []);
    expect(nonLive(amended)).toEqual(history.filter(s => stageIndex(s.stage) >= stageIndex(stage)).map(s => s.index));
    const report = checkProject(amendmentDir);
    const summary = report.amendments![0]!;
    const reopenedEvents = collectReopens(reopened, []);
    const expectedLapsed = nonLive(reopened).map(index => `signoffs[${index}]`);
    for (const [vi, raw] of arr(reopened.versions).entries()) {
      for (const [di, verdict] of arr(obj(raw).verdicts).entries()) {
        const approval = obj(verdict);
        if (approval.verdict === 'accepted' && !liveSignoff(reopenedEvents, String(approval.review), Date.parse(String(approval.at)))) {
          expectedLapsed.push(`versions[${vi}].verdicts[${di}]`);
        }
      }
    }
    expect(summary.lapsed.map(a => a.path).sort()).toEqual(expectedLapsed.sort());
    expect(summary.keep_by_binding).toEqual([]);
    const printedLapsed = formatReport(report).split('    lapsed (')[1]!.split('    upstream live (')[0]!;
    expect(printedLapsed.split('\n').filter(line => line.startsWith('      ')).map(line => line.trim().split(' ')[0]).sort()).toEqual(expectedLapsed);
    expect(formatReport(report)).toContain('keep-by-binding (0)');
    expect(amended.stage).toBe('accepted');
    expect(reopened.stage).toBe(stage);
    expect(report.refusals).toEqual([]);
  });

  test('a later-stage amendment preserves every preceding plan-step state and rig handoff', () => {
    const dir = fixture();
    const before = read(dir);
    amend(dir, 'post');
    const after = read(dir);
    for (const raw of arr(obj(after.plan).steps)) {
      const s = obj(raw);
      if (stageIndex(stageOfStep(s.phase as 'rig' | 'post', String(s.id))) < stageIndex('post')) expect(s).toEqual(step(before, String(s.id)));
      else expect(s.status).toBe('pending');
    }
    expect(handoff(dir, null).rig_version).toBe(2);
  });

  test.each(['example-current/project.json', 'example-numbered/example-project.json'])('%s: a rigging motion-track amendment resets motion and post and preserves independent work', template => {
    const current = template === 'example-current/project.json';
    const dir = fixture(p => {
      if (current) {
        // Exercise both stored forms regardless of which example bytes are installed.
        step(p, 'motion').status = 'pending';
        delete step(p, 'composition').status;
      } else {
        // Add a distinct motion checkpoint so the paired constraints checkpoint controls the cutoff.
        const signature = arr(p.signoffs).map(obj).find(s => s.stage === 'rigging' && s.checkpoint === 'constraints')!;
        p.signoffs = [...arr(p.signoffs), { ...signature, checkpoint: 'motion' }];
      }
    }, template);
    const before = read(dir);
    expect(checkProject(dir).refusals).toEqual([]);

    amendMotion(dir);

    const after = read(dir);
    const reset = current ? ['motion', 'composition'] : ['motion', 'camera', 'timing', 'composition'];
    const acceptance = obj(arr(before.advances).at(-1));
    for (const id of reset) {
      if (current) {
        expect(acceptance.steps_before).toContainEqual(expect.objectContaining({ id, status: 'done' }));
      } else {
        expect(step(before, id).status).toBe('done');
        expect(arr(step(before, id).status_history).length).toBeGreaterThan(0);
      }
    }
    // Compare whole steps to verify retained history and unchanged independent work.
    const expectedPlan = structuredClone(obj(before.plan));
    for (const prior of arr(expectedPlan.steps).map(obj)) {
      if (!reset.includes(String(prior.id))) continue;
      if (current) delete prior.status;
      else prior.status = 'pending';
    }
    expect(after.plan).toEqual(expectedPlan);
    expect(after.stage).toBe(before.stage);
    expect(after.advances).toEqual(before.advances);
    expect(after.signoffs).toEqual(before.signoffs);
    expect(after.versions).toEqual(before.versions);
    expect(after.current).toEqual(before.current);
    const report = checkProject(dir);
    expect(report.refusals).toEqual([]);
    expect(report.effective_stage).toBe(current ? before.stage as string : 'rigging');
    const next = nextProject(dir, EXAMPLE_NOW);
    expect(next.refusals).toEqual([]);
    if (current) {
      expect(next.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.motion' }));
      expect(next.moves).toContainEqual(expect.objectContaining({ role: 'producer', field: 'current.motion',
        command: expect.stringMatching(/rig-create record motion .+ --from outputs\/motion\.next$/) }));
    } else {
      expect(next.awaits.filter(path => path.startsWith('plan.steps['))).toEqual(['plan.steps[motion].status']);
    }
    expect(next.awaits).not.toContain('signoffs[checkpoint=constraints]');
    const summary = report.amendments![0]!;
    expect(summary.target).toEqual({ stage: 'rigging', kind: 'motion-track', id: 'idle' });
    const signatures = collectSignoffs(after, []);
    const independent = signatures.filter(s => s.stage === 'rigging' && s.checkpoint === 'constraints');
    expect(summary.keep_by_binding.map(a => [a.path, a.checkpoint])).toEqual(independent.map(s => [`signoffs[${s.index}]`, s.checkpoint!]));
    const events = collectReopens(after, []);
    expect(independent.every(s => liveRecordedSignoff(events, s))).toBe(true);
    const dependent = signatures.filter(s => stageIndex(s.stage) >= stageIndex('rigging') && s.checkpoint !== 'constraints');
    expect(summary.lapsed.filter(a => a.path.startsWith('signoffs')).map(a => a.path)).toEqual(dependent.map(s => `signoffs[${s.index}]`));
    expect(dependent.every(s => !liveRecordedSignoff(events, s))).toBe(true);
    if (template === 'example-numbered/example-project.json') {
      expect(independent).toHaveLength(2);
      expect(summary.lapsed.filter(a => a.checkpoint !== undefined).map(a => a.checkpoint)).toEqual(['motion']);
      expect(summary.lapsed.filter(a => a.path.includes('.verdicts[')).map(a => [a.path, a.stage])).toEqual([
        ['versions[1].verdicts[0]', 'rig-review'],
        ['versions[3].verdicts[0]', 'direction-review'],
      ]);
      const versions = readVersions(after);
      expect(versions.rigs.find(v => v.n === 2)).toMatchObject({ live: false, accepted: { verdict: 0 } });
      expect(versions.posts.find(v => v.n === 4)).toMatchObject({ live: false });
      expect(latestAccepted(versions)).toBeNull();
      expect(next.moves.filter(move => move.lapse?.target_field.includes('.verdicts['))).toEqual([]);
      refusal(() => handoff(dir, null), 'RIG_VERSION_UNACCEPTED');
    }

    testClock.set(EXAMPLE_NOW + 86_400_000);
    if (current) {
      cpSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'), { recursive: true });
      expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], testClock.now()).exit).toBe(0);
      expect(advanceCommand(['motion', dir]).exit).toBe(0);
    } else {
      for (const status of ['in-progress', 'done']) {
        expect(stepStatusCommand(['motion', status, dir, '--by', 'agent']).exit).toBe(0);
      }
    }
    const redone = read(dir);
    expect(step(redone, 'constraints')).toEqual(step(before, 'constraints'));
    if (current) {
      expect(obj(arr(redone.advances).at(-1)).steps_before).toContainEqual(expect.objectContaining({ id: 'motion', status: 'done' }));
    } else {
      expect(step(redone, 'motion').status).toBe('done');
    }
    const resumed = checkProject(dir);
    expect(resumed.refusals).toEqual([]);
    expect(resumed.effective_stage).toBe(current ? 'motion' : 'rigging');
  });

  test('an older rigging motion-track amendment with a full reset still checks', () => {
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    amendMotion(dir);
    const older = read(dir);
    const reset = ['bones', 'meshes', 'constraints', 'motion', 'camera', 'timing', 'composition'];
    for (const id of reset) step(older, id).status = 'pending';
    save(dir, older);
    expect(checkProject(dir).refusals).toEqual([]);
    expect(checkProject(dir).effective_stage).toBe('rigging');
    expect(read(dir)).toEqual(older);
    testClock.set(EXAMPLE_NOW + 86_400_000);
    expect(stepStatusCommand(['bones', 'in-progress', dir, '--by', 'agent']).exit).toBe(0);
    expect(checkProject(dir).refusals).toEqual([]);
  });

  test('a motion-track amendment does not revive checkpoints lapsed by a broader amendment', () => {
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    amend(dir, 'rigging');
    testClock.set(EXAMPLE_NOW + 86_400_000);
    amendMotion(dir);
    const after = read(dir);
    const signoffs = collectSignoffs(after, []).filter(s => s.stage === 'rigging' && s.checkpoint === 'constraints');
    expect(signoffs).toHaveLength(2);
    expect(signoffs.every(s => !liveRecordedSignoff(collectReopens(after, []), s))).toBe(true);
    expect(checkProject(dir).amendments![1]!.keep_by_binding).toEqual([]);
  });

  test.each(['legacy-example-project.json', 'example-numbered/example-project.json'])('%s: historic checkpoint completion links the retained constraints approval after a motion amendment', template => {
    const dir = fixture(() => {}, template);
    const before = read(dir);
    const checkpoint = arr(before.signoffs).map(obj).findLast(s => s.stage === 'rigging' && s.checkpoint === 'constraints')!;
    const expected = signoffIdentity(checkpoint);
    expect(Date.parse(String(expected.at))).toBeLessThan(EXAMPLE_NOW);
    const history = arr(step(before, 'constraints').status_history ?? []);
    amendMotion(dir);

    testClock.set(EXAMPLE_NOW + 86_400_000);
    const after = read(dir);
    seedStoredCheckpointProgress(after, 'constraints', testClock.now(), checkpoint);
    save(dir, after);
    const recorded = arr(step(after, 'constraints').status_history);
    expect(recorded.slice(0, history.length)).toEqual(history);
    expect(recorded.at(-1)).toMatchObject({ from_status: 'at-checkpoint', status: 'done', checkpoint_required: true, signoff: expected });
    expect(after.signoffs).toEqual(before.signoffs);
    expect(checkProject(dir).refusals).toEqual([]);
    const broken = structuredClone(after);
    const completion = obj(arr(step(broken, 'constraints').status_history).at(-1));
    obj(completion.signoff).at = testClock.iso();
    expect(checkProject(dir, broken).refusals).toContainEqual(expect.objectContaining({ code: 'STEP_STATUS_SIGNOFF' }));
  });

  test('an independent checkpoint restored after a reopen stays live through a motion amendment', () => {
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    const original = collectSignoffs(read(dir), []).filter(s => s.stage === 'rigging' && s.checkpoint === 'constraints');
    const lapsedPath = `signoffs[${original.at(-1)!.index}]`;
    const warning = () => checkProject(dir).warnings.find(w => w.code === 'REOPEN_SIGNOFF_LAPSED' && w.path === lapsedPath);
    plantLegacyReopen(dir, 'rigging', { wordsFile: words(dir) });
    expect(warning()).toMatchObject({ code: 'REOPEN_SIGNOFF_LAPSED', path: lapsedPath });

    testClock.set(EXAMPLE_NOW + 86_400_000);
    const reopened = read(dir);
    seedStoredCheckpointSignoff(reopened, 'rigging', 'constraints', { by: 'owner', at: testClock.now(), verbatim: readFileSync(words(dir), 'utf8') });
    save(dir, reopened);
    const restored = `signoffs[${arr(read(dir).signoffs).length - 1}]`;
    expect(warning()).toBeUndefined();

    testClock.set(EXAMPLE_NOW + 2 * 86_400_000);
    amendMotion(dir);
    expect(warning()).toBeUndefined();
    const report = checkProject(dir);
    expect(report.refusals).toEqual([]);
    expect(report.amendments![0]!.keep_by_binding.map(a => a.path)).toEqual([restored]);
    const next = nextProject(dir, testClock.now());
    expect(next.refusals).toEqual([]);
    expect(next.awaits).not.toContain('signoffs[checkpoint=constraints]');
    expect(next.moves.filter(move => move.lapse?.target_field === lapsedPath)).toEqual([]);
  });
});
