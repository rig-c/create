import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems, isCurrentPathProject, isObject } from '../src/check.ts';
import { sha256 } from '../src/choices.ts';
import { renderAgentGuide } from '../src/agent-guide.ts';
import { PROJECT_STAGE_ORDER, STAGE_VALUES } from '../src/stages.ts';
import { checkpointRequired } from '../src/plan-history.ts';
import { signoffIdentity } from '../src/stage-progress.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { plantHistoricalAdvance, plantLegacyReopen, arr, bindFixtureAnswers, completeSeethroughAsEarlierRelease, fixture, obj, rehashSignoffs, retainSignoffs, retimeFixture, step } from './fixtures.ts';
import { cli, clockedCli, gitEnv, run } from './helpers.ts';
import { withPartsCheck } from './parts-check-fixture.ts';
import { planCommand, advanceCommand, stepStatusCommand, signoffCommand, testClock } from './clock.ts';
import { read, save, codes, words, advance, status, seedLegacyCheckpointCompletion, refused, partsProject, currentPartsProject, entry } from './progress-writers-fixture.ts';

beforeEach(() => testClock.set(new Date('2026-11-20T00:00:00Z')));
afterEach(() => testClock.reset());

test('a reviewed baseline preserves a dirty legacy stage list before step-status reconciles it', () => {
  const dir = partsProject('parts');
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });
  for (const command of [
    ['git', 'init', '-q'], ['git', 'add', 'project.json'], ['git', 'commit', '-qm', 'Seed synthetic record'],
  ]) {
    const git = run(command, dir, env);
    expect(git.code, git.stderr).toBe(0);
  }
  const record = read(dir);
  record.stage_values = ['interview'];
  save(dir, record);
  const file = join(dir, 'project.json');
  const dirty = readFileSync(file, 'utf8');
  const args = ['step-status', 'assemble', 'in-progress', dir, '--by', 'agent'];
  const blocked = cli(args, dir, env);
  expect(blocked.code).toBe(1);
  expect(blocked.stderr).toContain('PROJECT_COMMIT_DIRTY:');
  expect(readFileSync(file, 'utf8')).toBe(dirty);

  const baseline = cli(['history', 'baseline', dir, '--by', 'operator'], dir, env);
  expect(baseline.code, baseline.stderr).toBe(0);
  expect(run(['git', 'show', 'HEAD:project.json'], dir, env).stdout).toBe(dirty);
  const written = cli(args, dir, env);
  expect(written.code, written.stderr).toBe(0);
  expect(read(dir).stage_values).toEqual([...STAGE_VALUES]);
});

test('step-status records the sequence and preserves signed content', () => {
  const dir = partsProject('parts'); const hash = stepHash(step(read(dir), 'assemble'));
  const p = read(dir); delete step(p, 'assemble').status; save(dir, p);
  status(dir, 'assemble', 'in-progress');
  status(dir, 'assemble', 'done');
  const done = step(read(dir), 'assemble');
  expect(stepHash(done)).toBe(hash); expect(codes(dir)).toEqual([]);
  expect(arr(done.status_history)).toEqual([
    { schema: 'rig-create/step-status@2', from_status: 'pending', status: 'in-progress', by: 'agent', at: testClock.iso() },
    { schema: 'rig-create/step-status@2', from_status: 'in-progress', status: 'done', by: 'agent', at: testClock.iso() },
  ]);
});

test('steps complete and then permit the bar-stage exit', () => {
  const dir = partsProject('parts');
  status(dir, 'seethrough', 'in-progress');
  completeSeethroughAsEarlierRelease(dir, testClock.now());
  status(dir, 'assemble', 'in-progress');
  status(dir, 'assemble', 'done');
  advanceCommand(['rigging', dir, ...withPartsCheck(dir)]); expect(codes(dir)).toEqual([]);
  expect(obj(arr(read(dir).advances).at(-1)).signoff).toEqual(signoffIdentity(obj(arr(read(dir).signoffs)[1])));
});

test('status skip, reversal and an unrelated candidate refusal preserve bytes', () => {
  const dir = partsProject('parts');
  refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'assemble', 'done'));
  status(dir, 'assemble', 'in-progress');
  refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'assemble', 'pending'));
  refused(dir, 'STEP_STATUS_TRANSITION', () => status(dir, 'assemble', 'at-checkpoint'));
  const p = read(dir); p.schema = 'invalid'; save(dir, p);
  refused(dir, 'SCHEMA_UNKNOWN', () => status(dir, 'assemble', 'done'));
});

test('#981 after a reopen a checkpointed step completes again and history remains readable', () => {
  const dir = partsProject('parts');
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  const before = arr(step(read(dir), 'assemble').status_history);
  testClock.set(new Date('2026-11-21T00:00:00Z'));
  plantLegacyReopen(dir, 'parts', { by: 'owner', wordsFile: words(dir) });
  expect(codes(dir)).toEqual([]);
  status(dir, 'assemble', 'in-progress');
  status(dir, 'assemble', 'done');
  expect(arr(step(read(dir), 'assemble').status_history).slice(0, -2)).toEqual(before);
  expect(codes(dir)).toEqual([]);
});

test('four-step guide names progress writers and stays under 10000 bytes', () => {
  const guide = renderAgentGuide();
  expect(Buffer.byteLength(guide)).toBeLessThan(10_000);
  expect(guide).toContain('advance <stage>'); expect(guide).toContain('step-status <id>');
});

test('an earlier re-signature leaves the furthest live target unchanged', () => {
  const dir = fixture(p => { p.stage = 'post-interview'; p.signoffs = arr(p.signoffs).filter(s => !['post-interview', 'direction-review'].includes(String(obj(s).stage))); for (const raw of arr(obj(p.plan).steps)) if (obj(raw).phase === 'post') obj(raw).status = 'pending'; });
  expect(codes(dir)).toEqual([]);
  signoffCommand(['plan-approved', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
  expect(read(dir).stage).toBe('post-interview'); expect(codes(dir)).toEqual([]);
});

test('adopted signoff retains its existing candidate refusal without changing bytes', () => {
  const dir = partsProject('plan-approved', true); const p = read(dir); p.signoffs = arr(p.signoffs).slice(0, 1); p.schema = 'invalid'; save(dir, p);
  refused(dir, 'SCHEMA_UNKNOWN', () => signoffCommand(['plan-approved', dir, '--by', 'owner', '--verbatim-file', words(dir)]));
});

test('pre-parts history keeps its rigging checkpoint and bar exit through the writer', () => {
  const dir = fixture(p => {
    Object.assign(p, JSON.parse(JSON.stringify(p).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g,
      value => new Date(Date.parse(value) - 30 * 86_400_000).toISOString())));
    p.stage = 'rigging'; p.versions = [];
    p.signoffs = arr(p.signoffs).filter(s => ['interview', 'plan-approved', 'parts', 'rigging'].includes(String(obj(s).stage)));
    for (const raw of arr(p.signoffs)) {
      const signature = obj(raw); if (signature.stage === 'parts') signature.stage = 'rigging'; delete signature.answer_hashes;
    }
    for (const raw of arr(obj(p.plan).steps)) if (obj(raw).phase === 'post') obj(raw).status = 'pending';
    step(p, 'assemble').status = 'pending'; rehashSignoffs(p); bindFixtureAnswers(p);
  });
  expect(codes(dir)).toEqual([]);
  status(dir, 'assemble', 'in-progress'); status(dir, 'assemble', 'done');
  const project = read(dir);
  const historic = plantHistoricalAdvance(dir, project, 'rig-review', testClock.now());
  save(dir, project);
  expect(codes(dir)).toEqual([]);
  expect(historic).toMatchObject({ order: 'pre-parts', from_stage: 'rigging', stage: 'rig-review' });
  advance(dir, 'motion'); expect(codes(dir)).toEqual([]);
  expect(arr(read(dir).advances).slice(-2)).toEqual([
    historic, expect.objectContaining({ order: PROJECT_STAGE_ORDER, from_stage: 'rigging', stage: 'motion' }),
  ]);
});

test('stable stage and checkpoint identities survive reordering and unrelated signature insertion', () => {
  const dir = partsProject(); advance(dir);
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  const p = read(dir); const advanceIdentity = obj(arr(p.advances).at(-1)).signoff;
  const checkpointIdentity = obj(arr(step(p, 'assemble').status_history)[2]).signoff;
  p.signoffs = [...arr(p.signoffs)].reverse();
  arr(p.signoffs).unshift({ stage: 'interview', checkpoint: null, by: 'owner', at: '2026-11-01T00:00:00Z', verbatim: 'Unrelated history' });
  save(dir, p); expect(codes(dir)).toEqual([]);
  expect(obj(arr(read(dir).advances).at(-1)).signoff).toEqual(advanceIdentity);
  expect(obj(arr(step(read(dir), 'assemble').status_history)[2]).signoff).toEqual(checkpointIdentity);
  p.signoffs = arr(p.signoffs).filter(raw => obj(raw).checkpoint !== 'assemble'); save(dir, p);
  expect(codes(dir)).toContain('STEP_STATUS_SIGNOFF');
  p.signoffs = arr(p.signoffs).filter(raw => obj(raw).at !== obj(advanceIdentity).at); save(dir, p);
  expect(codes(dir)).toContain('ADVANCE_MALFORMED');
});


test('synthetic setup cleanup removes only audit entries dependent on removed signatures', () => {
  const dir = partsProject(); advance(dir);
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  const p = read(dir);
  p.advances = [arr(p.advances).at(-1)!];
  retainSignoffs(p, signature => signature.stage !== 'plan-approved');
  expect(p.advances).toEqual([]);
  expect(arr(step(p, 'assemble').status_history)).toHaveLength(3);
  retainSignoffs(p, signature => signature.checkpoint !== 'assemble');
  expect(arr(step(p, 'assemble').status_history)).toHaveLength(2);
});

test('step-status CLI records the same validated transition and JSON audit', () => {
  testClock.reset();
  const dir = partsProject('parts');
  const p = read(dir); retimeFixture(p, testClock.now()); save(dir, p);
  const started = testClock.now();
  const result = Bun.spawnSync([process.execPath, ...clockedCli(), 'step-status', 'seethrough', 'in-progress', dir, '--by', 'agent', '--json'], { stdout: 'pipe', stderr: 'pipe' });
  const finished = testClock.now();
  expect(result.stderr.toString()).toBe(''); expect(result.exitCode).toBe(0);
  const audit = JSON.parse(result.stdout.toString());
  expect(audit).toEqual({ schema: 'rig-create/step-status@2', from_status: 'pending', status: 'in-progress', by: 'agent', at: audit.at });
  expect(Date.parse(audit.at)).toBeGreaterThanOrEqual(started);
  expect(Date.parse(audit.at)).toBeLessThanOrEqual(finished);
  expect(arr(step(read(dir), 'seethrough').status_history)).toEqual([audit]);
  expect(codes(dir)).toEqual([]);
});

test('#681 a stored checkpoint-required event must still include the historical hop', () => {
  const dir = partsProject('parts');
  seedLegacyCheckpointCompletion(dir, 'assemble', true);
  expect(codes(dir)).toEqual([]);
  const planted = read(dir);
  const assemble = step(planted, 'assemble');
  const [start, , done] = arr(assemble.status_history).map(obj);
  assemble.status_history = [start!, { ...done!, from_status: 'in-progress' }];
  save(dir, planted);
  expect(codes(dir)).toContain('STEP_STATUS_TRANSITION');
});

test.each(['in-progress', 'at-checkpoint'])('a current step with a legacy enabled checkpoint completes from %s', from => {
  testClock.reset();
  const dir = fixture(project => {
    const row = step(project, 'assemble');
    // Carry the old checkpoint on an explicit row in a new current record.
    const historical = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/legacy-current-example/project.json'), 'utf8')) as JsonObject;
    const { does, produces, bar } = step(historical, 'assemble');
    Object.assign(row, { does, produces, bar });
    const at = new Date(Date.parse(String(row.drafted_at)) + 1000).toISOString();
    row.checkpoint_proposed = true;
    row.checkpoint = { delegated: false, by: 'owner', at, value: true, verbatim: 'Inspect the assembled parts.' };
    for (const signoff of arr(project.signoffs).filter(isObject)) {
      if (isObject(signoff.step_hashes) && 'assemble' in signoff.step_hashes) signoff.step_hashes.assemble = stepHash(row);
    }
    row.status = from;
    row.status_history = [{ ...entry('pending', 'in-progress', at), checkpoint_required: true }];
    if (from === 'at-checkpoint') arr(row.status_history).push({ ...entry('in-progress', from, at), checkpoint_required: true });
    project.stage = 'parts';
    project.advances = arr(project.advances).slice(0, arr(project.advances).findIndex(move => obj(move).stage === 'parts') + 1);
  }, 'example-current/project.json');
  const before = read(dir);
  const original = step(before, 'assemble');
  expect(isCurrentPathProject(before, collectItems(before, { collection: null }))).toBe(true);
  expect(checkpointRequired(before, original, testClock.now())).toBe(true);
  expect(codes(dir)).toEqual([]);
  status(dir, 'assemble', 'done');
  const after = read(dir);
  const completed = step(after, 'assemble');
  expect(completed.status).toBe('done');
  expect(stepHash(completed)).toBe(stepHash(original));
  expect(arr(completed.status_history).slice(0, -1)).toEqual(arr(original.status_history));
  expect(after.signoffs).toEqual(before.signoffs);
  expect(obj(after.plan).checkpoint_withdrawals).toEqual(obj(before.plan).checkpoint_withdrawals);
  expect(codes(dir)).toEqual([]);
});

test('the retired withdrawal route refuses before reading policy files or writing', () => {
  const dir = partsProject('parts');
  const reason = join(dir, 'reason.txt'); const quote = join(dir, 'quote.txt');
  const args = ['checkpoint-withdraw', 'assemble', dir, '--by', 'operator', '--reason-file', reason, '--quote-file', quote];
  expect(refused(dir, 'PLAN_OPTION_INVALID', () => planCommand(args))).toContain('continue the step with step-status');
});


test('step-status note round-trips verbatim without changing signed content; old entries omit both keys', () => {
  const dir = currentPartsProject();
  const hash = stepHash(step(read(dir), 'seethrough'));
  const note = '\uFEFF  Synthetic execution note.\n다음 단계에서 확인.\n';
  const path = join(dir, 'note.txt'); writeFileSync(path, note);
  const result = stepStatusCommand(['seethrough', 'in-progress', dir, '--by', 'agent', '--note-file', path, '--json']);
  const entry = obj(arr(step(read(dir), 'seethrough').status_history).at(-1));
  expect(entry.note).toBe(note);
  expect(entry.note_sha256).toBe(sha256(readFileSync(path)));
  expect(JSON.parse(result.stdout)).toEqual(entry);
  expect(stepHash(step(read(dir), 'seethrough'))).toBe(hash);
  expect(codes(dir)).toEqual([]);
  status(dir, 'seethrough', 'done');
  const old = obj(arr(step(read(dir), 'seethrough').status_history).at(-1));
  expect('note' in old).toBe(false); expect('note_sha256' in old).toBe(false);
  expect(codes(dir)).toEqual([]);
});

test('invalid note files refuse before writing any project bytes', () => {
  const dir = partsProject('parts'); const path = join(dir, 'note.txt');
  const run = (): unknown => stepStatusCommand(['seethrough', 'in-progress', dir, '--by', 'agent', '--note-file', path]);
  refused(dir, 'PROGRESS_OPTION_INVALID', run);
  for (const content of ['', 'é'.repeat(501), 'tab\there', 'carriage\rreturn', 'nul\0here', '\u0085', Buffer.from([0xff])]) {
    writeFileSync(path, content); refused(dir, 'PROGRESS_OPTION_INVALID', run);
  }
  writeFileSync(path, 'é'.repeat(500)); run(); expect(codes(dir)).toEqual([]);
});

test('check refuses mismatched or incomplete status-history notes', () => {
  const dir = partsProject('parts'); status(dir, 'seethrough', 'in-progress');
  const original = read(dir);
  for (const note of [{ note: 'synthetic', note_sha256: '0'.repeat(64) }, { note: 'synthetic' },
    { note_sha256: '0'.repeat(64) }, { note: null, note_sha256: null }]) {
    const planted = structuredClone(original);
    Object.assign(obj(arr(step(planted, 'seethrough').status_history)[0]), note); save(dir, planted);
    expect(codes(dir)).toContain('PROGRESS_OPTION_INVALID');
  }
  save(dir, original); expect(codes(dir)).toEqual([]);
});
