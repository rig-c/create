import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { checkProject as rawCheckProject } from '../src/check.ts';
import { restartCommand } from '../src/restart.ts';
import { freshProjectRecord } from '../src/init.ts';
import { OWNER_CHAT_SOURCE, REOPEN_RESTART_OWNER_CHAT_SINCE } from '../src/owner-chat.ts';
import { Refusal } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, waypoint } from './fixtures.ts';
import { checkProject, inputCommand, testClock } from './clock.ts';
import { gitEnv, ownerChatArgs, run, tempDir } from './helpers.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { sha, load, save, step, words, refused, commit, restartArgs, example, exampleWithCorrection, copyDraft, report, draftArgs, record, addRow } from './fix-ledger-fixture.ts';

afterEach(() => testClock.reset());

test('restart keeps inputs and every ledger row, appends restarts[], and checks clean', () => {
  const dir = example();
  const historical = load(dir);
  delete historical.painting;
  save(dir, historical);
  // Declare the already registered second input through the public writer.
  inputCommand(['painting', 'inputs/painting.png', dir]);
  const declared = load(dir); expect(declared.painting).toBe('inputs/painting.png');
  declared.owner = { language: 'ko' };
  declared.same_artwork = { reason: 'A different synthetic rig kind.', at: testClock.iso(), projects: ['first'] };
  const motionWords = '  호흡을 조금 천천히 해 주세요.\r\n';
  const motion = { by: 'owner', at: testClock.iso(), source: 'polish feedback, v3', review_act: 'review act synthetic-job/synthetic-act' };
  obj(waypoint(declared, 'motion').guide).additions = [{ ...motion, verbatim: motionWords, value: null }];
  save(dir, declared); commit(dir);
  const before = readFileSync(join(dir, 'project.json'));
  const old = load(dir);
  refused(dir, 'SIGNOFF_NOT_HUMAN', () => restartCommand([dir, '--by', 'agent', '--reason-file', words(dir, 'restart')], step()));
  refused(dir, 'OWNER_CHAT_REQUIRED', () => restartCommand([dir, '--by', 'owner'], step()));
  const reason = '\uFEFF  Restart at v1; delete everything before it.\r\n';
  const saidAt = testClock.iso();
  const result = restartCommand(restartArgs(dir, reason), step());
  expect(result.exit).toBe(0);
  expect(result.stdout).toContain('Dropped 3 answer addition(s)');
  expect(result.stdout).toContain('interview.waypoints[motion].guide.additions[0] (source: "polish feedback, v3")');
  expect(result.stdout).not.toContain(motionWords.trim());
  const restarted = load(dir);
  expect(restarted).toMatchObject({ stage: 'parts', signoffs: [], name: old.name!, owner: old.owner!, painting: old.painting!, same_artwork: old.same_artwork!, inputs: old.inputs!, fix_ledger: old.fix_ledger! });
  expect(restarted).not.toHaveProperty('versions');
  for (const key of ['drafts', 'review_acts', 'advances', 'scenes']) expect(restarted[key]).toBeUndefined();
  expect(obj(restarted.plan).steps).toEqual([]);
  // The example also contains two copies of the same addition in distinct historical answers.
  const history = arr(waypoint(old, 'bones').history);
  const dropped = [0, 1].map(index => {
    const { by, at, source, verbatim } = obj(arr(obj(history[index]).additions)[0]);
    return { item: 'bones', path: `interview.waypoints[bones].history[${index}].additions[0]`,
      by, at, source, verbatim_sha256: sha(String(verbatim)) };
  });
  expect(arr(restarted.restarts)).toEqual([{ at: testClock.iso(), by: 'owner', reason, previous_record_sha256: sha(before),
    source: OWNER_CHAT_SOURCE, said_at: saidAt, relayed_by: 'synthetic-relay',
    dropped_additions: [...dropped, { ...motion, item: 'motion', path: 'interview.waypoints[motion].guide.additions[0]', verbatim_sha256: sha(motionWords) }] }]);
  for (const row of dropped) expect(result.stdout).toContain(row.path);
  expect(JSON.stringify(restarted)).not.toContain(motionWords.trim());
  // A restarted record checks the same as a fresh init record: the same codes (its open interview) and 0 warnings.
  const checked = checkProject(dir);
  const fresh = checkProject(dir, { ...freshProjectRecord(String(old.name), testClock.now()), owner: old.owner! });
  expect(checked.refusals.map(f => [f.code, f.path])).toEqual(fresh.refusals.map(f => [f.code, f.path]));
  expect(fresh.refusals.map(f => f.code)).toContain('INTERVIEW_INCOMPLETE');
  expect(rawCheckProject(dir, undefined, { now: testClock.now(), rawStageReport: true }).effective_stage).toBe('interview');
  expect(checked.warnings).toEqual([]);
  expect(fresh.warnings).toEqual([]);
  const open = checked.refusals;
  // The first draft after a restart has no predecessor, but it covers every live row.
  copyDraft(dir, 'r1');
  refused(dir, 'DRAFT_LEDGER_INCOMPLETE', () => seedRetainedDraft(draftArgs(dir, 'r1', '--ledger-report', report(dir, 'r1', {})), step()));
  expect(record(dir, 'r1', '--ledger-report', report(dir, 'r1', { T1: 'fail' }))).toMatchObject({ fixes_against: null, fixes: [] });
  expect(checkProject(dir).refusals).toEqual(open);
});

test('restart JSON reports additions and check refuses malformed inventory rows', () => {
  const dir = example();
  commit(dir);
  const result = restartCommand([...restartArgs(dir), '--json'], step());
  const project = load(dir);
  const entry = obj(arr(project.restarts)[0]);
  expect(JSON.parse(result.stdout)).toEqual(entry);
  const rows = arr(entry.dropped_additions);
  expect(rows).toHaveLength(2);
  const row = obj(rows[0]);
  const path = 'restarts[0].dropped_additions';
  for (const value of [null, {}, [{ ...row, verbatim_sha256: 'invalid' }], [{ ...row, item: 'other' }],
    [{ ...row, review_act: {} }], [{ ...row, verbatim: 'raw text' }]]) {
    entry.dropped_additions = value;
    expect(checkProject(dir, project).refusals).toContainEqual(expect.objectContaining({
      code: 'RESTART_MALFORMED', path: Array.isArray(value) ? `${path}[0]` : path,
    }));
  }
  commit(dir);
  const next = restartCommand([...restartArgs(dir), '--json'], step());
  expect(JSON.parse(next.stdout).dropped_additions).toEqual([]);
  expect(arr(load(dir).restarts)[0]).toEqual(JSON.parse(result.stdout));
});

test('restart refuses an unhashable source addition before replacing the record', () => {
  const dir = example();
  const project = load(dir);
  obj(waypoint(project, 'motion').guide).additions = [{ source: 'polish feedback, v3' }];
  save(dir, project);
  commit(dir);
  refused(dir, 'RESTART_MALFORMED', () => restartCommand(restartArgs(dir), step()));
});

test('restart owner chat authority is dated, refuses agent and malformed relays, and preserves bytes on refusal', () => {
  const dir = example();
  const at = Date.parse(REOPEN_RESTART_OWNER_CHAT_SINCE);
  testClock.set(at);
  const file = words(dir, 'Restart the synthetic project.\r\n');
  refused(dir, 'OWNER_CHAT_REQUIRED', () => restartCommand([dir, '--by', 'owner', '--reason-file', file], at));
  refused(dir, 'SIGNOFF_NOT_HUMAN', () => restartCommand([dir, '--by', 'AGENT', ...ownerChatArgs(file)], at));
  refused(dir, 'OWNER_CHAT_INVALID', () => restartCommand([dir, '--by', 'owner', '--owner-chat', file], at));
  refused(dir, 'OWNER_CHAT_INVALID', () => restartCommand([dir, '--by', 'owner', '--reason-file', file, ...ownerChatArgs(file)], at));
  refused(dir, 'RESTART_USAGE', () => restartCommand([dir, '--from-review', 'synthetic-act'], at));

  testClock.reset();
  const p = load(dir);
  const record: JsonObject = { at: new Date(at - 1).toISOString(), by: 'owner', reason: 'Restart.', previous_record_sha256: '0'.repeat(64) };
  p.restarts = [record];
  const authority = { code: 'OWNER_CHAT_REQUIRED', path: 'restarts[0]' };
  expect(checkProject(dir, p).warnings).toContainEqual(expect.objectContaining(authority));
  expect(checkProject(dir, p).refusals).not.toContainEqual(expect.objectContaining(authority));
  record.at = REOPEN_RESTART_OWNER_CHAT_SINCE;
  expect(checkProject(dir, p).refusals).toContainEqual(expect.objectContaining(authority));
  Object.assign(record, { source: OWNER_CHAT_SOURCE, said_at: new Date(at).toISOString(), relayed_by: 'synthetic-relay' });
  expect(checkProject(dir, p).refusals).toEqual([]);
  record.said_at = new Date(at + 1).toISOString();
  expect(checkProject(dir, p).refusals).toContainEqual(expect.objectContaining({ code: 'OWNER_CHAT_INVALID', path: 'restarts[0]' }));
  record.by = 'AGENT';
  expect(checkProject(dir, p).refusals).toContainEqual(expect.objectContaining({ code: 'SIGNOFF_NOT_HUMAN', path: 'restarts[0].by' }));
});

test('restart refuses before writing: a changed input, a part set without its parts.json or rig, a folder that is not a project', () => {
  const dir = example(); commit(dir);
  writeFileSync(join(dir, 'inputs/painting.png'), 'changed bytes');
  refused(dir, 'RESTART_INPUT_INVALID', () => restartCommand(restartArgs(dir), step()));
  const clean = example();
  const keep = (path: string, bytes = `synthetic ${path}`): void => {
    mkdirSync(dirname(join(clean, path)), { recursive: true }); writeFileSync(join(clean, path), bytes);
    step(); inputCommand(['add', path, clean, '--origin', 'synthetic kept part set']);
    commit(clean);
  };
  keep('inputs/seed/parts/hair.png');
  const refusal = refused(clean, 'RESTART_PART_SET_INCOMPLETE', () => restartCommand(restartArgs(clean), step()));
  expect(refusal.message).toContain('inputs/seed/parts.json');
  keep('inputs/seed/parts.json');
  keep('inputs/seed/rig/rig.json');
  refused(clean, 'RESTART_PART_SET_INCOMPLETE', () => restartCommand(restartArgs(clean), step()));
  keep('inputs/seed/rig/mesh_report.json');
  restartCommand(restartArgs(clean), step());
  expect(checkProject(clean).refusals.map(f => [f.code, f.path])).toEqual(checkProject(clean, freshProjectRecord('project', testClock.now())).refusals.map(f => [f.code, f.path]));
  const empty = tempDir();
  expect(() => restartCommand(restartArgs(empty), step())).toThrow(Refusal);
  expect(existsSync(join(empty, 'project.json'))).toBe(false);
});

test('restart refuses before writing unless project.json is committed: untracked, staged, modified, outside git', () => {
  const outside = example();
  refused(outside, 'RESTART_NOT_IN_GIT', () => restartCommand(restartArgs(outside), step()));
  const env = gitEnv({ name: 'Synthetic Owner', email: 'owner@example.com' });
  const untracked = example();
  expect(run(['git', 'init', '-q'], untracked, env).code).toBe(0);
  expect(refused(untracked, 'RESTART_RECORD_UNCOMMITTED', () => restartCommand(restartArgs(untracked), step())).message).toContain('is untracked');
  expect(run(['git', 'add', '--', 'project.json'], untracked, env).code).toBe(0);
  expect(refused(untracked, 'RESTART_RECORD_UNCOMMITTED', () => restartCommand(restartArgs(untracked), step())).message).toContain('never committed');
  const dirty = exampleWithCorrection(); commit(dirty);
  addRow(dirty, 'T2');
  const committedBytes = readFileSync(join(dirty, 'project.json'));
  writeFileSync(join(dirty, 'project.json'), `${committedBytes.toString('utf8')}\n`);
  const refusal = refused(dirty, 'RESTART_RECORD_UNCOMMITTED', () => restartCommand(restartArgs(dirty), step()));
  expect(refusal.message).toContain(`${join(dirty, 'project.json')}: differs from HEAD:project.json`);
  expect(refusal.message).toContain('commit project.json, then restart');
  // Restoring the committed record makes it clean at HEAD; the restart keeps the ledger row.
  writeFileSync(join(dirty, 'project.json'), committedBytes);
  restartCommand(restartArgs(dirty), step());
  expect(arr(load(dirty).fix_ledger).map(row => obj(row).id)).toEqual(['T1', 'T2']);
});

test('restart resolves project.json at HEAD when the project is a subfolder of the repo', () => {
  const dir = exampleWithCorrection(); const root = dirname(dir);
  commit(dir, root);
  addRow(dir, 'T2');
  expect(refused(dir, 'RESTART_RECORD_UNCOMMITTED', () => restartCommand(restartArgs(dir), step())).message).toContain(`differs from HEAD:${relative(root, dir)}/project.json`);
  commit(dir, root);
  const before = readFileSync(join(dir, 'project.json'));
  restartCommand(restartArgs(dir), step());
  expect(arr(load(dir).restarts)).toEqual([expect.objectContaining({ at: testClock.iso(), by: 'owner', reason: 'restart', previous_record_sha256: sha(before),
    source: OWNER_CHAT_SOURCE, relayed_by: 'synthetic-relay' })]);
});
