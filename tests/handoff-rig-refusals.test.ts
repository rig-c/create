import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { repinNumberedCopy } from '../scripts/check-example-numbered.ts';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { amendmentLapsedSteps } from '../src/amend.ts';
import type { CheckReport, Finding } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import type { NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, fixture, obj, retainSignoffs } from './fixtures.ts';
import { run, tempDir } from './helpers.ts';
import {
  CHANGED_RIG_FILES,
  COMMAND_NOW,
  NOW,
  OPEN_COMMENT,
  PICK_CHRONOLOGY,
  POST_PICK_PATH,
  RIG_CONFIG,
  RIG_FILES_CUTOFF,
  RIG_MODEL,
  binding,
  check,
  checkedWithoutRefusals,
  cli,
  cliAt,
  currentProject,
  expectClean,
  expectHandoffOnlyRefusal,
  expectParity,
  findingKeys,
  load,
  retainComment,
  retainMotionBoundary,
  save,
} from './handoff-refusal-parity-fixture.ts';

test('the retired numbered handoff keeps its result when the project check refuses', () => {
  const dir = join(tempDir(), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-numbered'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  renameSync(join(dir, 'example-project.json'), file);
  repinNumberedCopy(dir);
  const rigArgs = ['--rig', '2'];
  expectClean(dir, { rig_version: 2 }, rigArgs);
  const cleanHandoff = cli(dir, 'handoff', '--json', ...rigArgs);
  const project = load(file);
  const acts = arr(project.review_acts);
  const path = `review_acts[${acts.length}]`;
  acts.push(null);
  save(file, project);
  const checked = check(dir);
  expect(checked.code).toBe(1);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(findingKeys(report.refusals)).toEqual(findingKeys([
    { code: 'REVIEW_ACT_LEDGER_INVALID', path },
    { code: 'REVIEW_ACT_LEDGER_INVALID', path: 'signoffs[3].evidence' },
  ]));
  expect(cli(dir, 'handoff', '--json', ...rigArgs)).toEqual(cleanHandoff);
}, 15_000);

test('#1489 substituted rig files warn before the rig cutoff and refuse check and JSON handoff at the cutoff', () => {
  const dir = fixture(project => {
    retainMotionBoundary(project);
    retainSignoffs(project, signoff => signoff.stage !== 'rig-review');
    const current = obj(project.current);
    delete current.motion;
    obj(current.rig).at = new Date(RIG_FILES_CUTOFF - 1).toISOString();
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) {
      item.guide = null;
      item.history = [];
    }
  }, 'example-current/project.json');
  expectClean(dir, { record: 'current.rig' });

  // Substitute two real producer files while leaving the recorded rig inventory intact.
  const checkedDirection = join(dir, 'outputs/direction/check');
  expect(load(join(checkedDirection, 'check.json'))).toMatchObject({ PASS: true });
  for (const name of ['skeleton.json', 'skeleton.model.json']) {
    const original = join(dir, 'outputs/rig/check/build', name);
    const alternate = join(checkedDirection, 'build', name);
    expect(sha256(readFileSync(alternate))).not.toBe(sha256(readFileSync(original)));
    cpSync(alternate, original);
  }
  const historical = checkedWithoutRefusals(dir);
  expect(findingKeys(historical.warnings.filter(({ code }) => code === CHANGED_RIG_FILES.code))).toEqual([CHANGED_RIG_FILES]);
  expectHandoffOnlyRefusal(dir, CHANGED_RIG_FILES.code, `${CHANGED_RIG_FILES.path}:`, '--json');

  const file = join(dir, 'project.json');
  const project = load(file);
  obj(obj(project.current).rig).at = new Date(RIG_FILES_CUTOFF).toISOString();
  save(file, project);
  expectParity(dir, [CHANGED_RIG_FILES]);
}, 15_000);

test('documented handoff-only exception: OUTPUT_STALE for current.rig is a check warning', () => {
  const dir = currentProject();
  expectClean(dir, { record: 'current.rig' });
  appendFileSync(join(dir, RIG_CONFIG), '\n');
  const report = checkedWithoutRefusals(dir);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
  expectHandoffOnlyRefusal(dir, 'OUTPUT_STALE', 'current.rig:');
}, 15_000);

test('#1489 #1512 an open output comment warns on check, direction advance and handoff', () => {
  // Keep the answered post choice so check can isolate the open comment after the move.
  const dir = fixture(retainMotionBoundary, 'example-current/project.json');
  expectClean(dir, { record: 'current.rig' });
  const file = join(dir, 'project.json');
  const project = load(file);
  retainComment(dir, project, 'rig', new Date(COMMAND_NOW - 1000).toISOString());
  save(file, project);

  const motion = checkedWithoutRefusals(dir);
  expect(motion.stage).toBe('motion');
  expect(findingKeys(motion.warnings)).toContainEqual(OPEN_COMMENT);
  expect(motion.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: false }));
  const text = cli(dir, 'interview', '--check');
  expect(text.code, text.stderr || text.stdout).toBe(0);
  expect(text.stdout).toMatch(/^open output comments: /m);
  expect(expectClean(dir, { record: 'current.rig' }).handoffReport.warnings).toContainEqual(expect.objectContaining(OPEN_COMMENT));

  const advanced = cli(dir, 'advance', 'direction', '--json');
  expect(advanced.code, advanced.stderr || advanced.stdout).toBe(0);
  expect(advanced.stderr).toContain('WARN OUTPUT_COMMENT_OPEN');
  const receipt = JSON.parse(advanced.stdout) as JsonObject;
  expect(receipt).toMatchObject({ from_stage: 'motion', stage: 'direction' });
  const persisted = load(file);
  expect(persisted.stage).toBe('direction');
  expect(arr(persisted.advances).at(-1)).toEqual(receipt);
  const direction = checkedWithoutRefusals(dir);
  expect(direction.stage).toBe('direction');
  expect(findingKeys(direction.warnings)).toContainEqual(OPEN_COMMENT);
  expect(direction.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: false }));
  expect(expectClean(dir, { record: 'current.rig' }).handoffReport.warnings).toContainEqual(expect.objectContaining(OPEN_COMMENT));
}, 15_000);

test.each([
  ['open acceptance', '', OPEN_COMMENT],
  ['unrelated closure', 'response.txt', { code: 'COMMENT_CLOSURE_AFTER_UNRELATED', path: 'comment_closures[0]' }],
  ['unattested closure', 'evidence/comments/response.txt', { code: 'COMMENT_CLOSURE_RESPONSE_UNATTESTED', path: 'comment_closures[0]' }],
] as const)('#1512 a 3.0.0 %s warns after the old cutoffs in check and handoff', (_name, path, finding) => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  const acceptance = obj(arr(project.advances).at(-1));
  delete acceptance.comment_dispositions;
  expect(Date.parse(String(acceptance.at))).toBeGreaterThan(Date.parse('2026-12-04T04:00:00Z'));
  const actSha = retainComment(dir, project, 'rig', new Date(COMMAND_NOW - 1000).toISOString());
  if (path) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), 'Synthetic response.\n');
    project.comment_closures = [{ comment: 0, act_sha256: actSha, by: 'agent', at: NOW, after: [binding(dir, path)] }];
  }
  save(file, project);
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  const warning = expect.objectContaining({ code: finding.code,
    path: path ? `${finding.path}.after[0]` : finding.path });
  expect(checkReport.warnings).toContainEqual(warning);
  expect(handoffReport.warnings).toContainEqual(warning);
  expect(checkReport.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: Boolean(path) }));
  // A closure WARN blocks no forward write; an open comment on an earlier acceptance blocks a new acceptance.
  expect(checkReport.warnings.find(row => row.code === finding.code)?.message).toContain(path ? 'Nothing needs doing.'
    : 'an earlier release recorded this acceptance with comment dispositions optional, so check and handoff only warn; a new rig-create advance accepted is refused until each open comment has a disposition.');

  acceptance.comment_dispositions = [];
  if (path) obj(arr(project.comment_closures)[0]).response_scope_required = true;
  save(file, project);
  expectParity(dir, path ? [OPEN_COMMENT, finding] : [OPEN_COMMENT]);
  if (path) {
    obj(arr(project.comment_closures)[0]).after = [];
    save(file, project);
    expectParity(dir, [OPEN_COMMENT, { code: 'COMMENT_CLOSURE_INVALID', path: finding.path }]);
  }
});

function rigInputClosureFixture() {
  const dir = fixture(retainMotionBoundary, 'example-current/project.json');
  const file = join(dir, 'project.json');
  const project = load(file);
  const seen = binding(dir, RIG_MODEL);
  const input = join(dir, RIG_CONFIG);
  const commentAt = new Date(COMMAND_NOW - 2_000).toISOString();
  const actSha = retainComment(dir, project, 'rig', commentAt, null, binding(dir, RIG_CONFIG));
  save(file, project);
  const closeArgs = ['comment', '--close', '0', '--act-sha256', actSha];
  const afterArg = () => `${RIG_CONFIG}=${binding(dir, RIG_CONFIG).sha256}`;

  const partsBin = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
  const partsRoot = 'outputs/parts/rig';
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    PATH: `${join(import.meta.dir, '../node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}` };
  const rebuild = (staging: string, at: number) => {
    for (const args of [
      ['rig', '--config', RIG_CONFIG, '--parts', partsRoot, '--out', staging],
      ['check', '--rig', staging, '--parts', partsRoot, '--source', 'inputs/painting.png',
        '--requirements', 'specs/rig/interview-requirements.json', '--out', `${staging}/check`,
        '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes'],
    ]) {
      const built = run([process.execPath, partsBin, ...args], dir, env);
      expect(built.code, built.stderr || built.stdout).toBe(0);
    }
    const recorded = cliAt(dir, new Date(at).toISOString(), {}, 'record', 'rig', '--from', staging, '--config', RIG_CONFIG);
    expect(recorded.code, recorded.stderr).toBe(0);
    expect(obj(obj(load(file).current).rig).built_from).toContainEqual(binding(dir, RIG_CONFIG));
  };

  return { dir, file, seen, input, actSha, closeArgs, afterArg, rebuild };
}

const outputUnchanged = 'COMMENT_CLOSURE_OUTPUT_UNCHANGED';

test('#1522 an identical rebuild refuses a new closure and leaves legacy closure readers compatible', () => {
  const { dir, file, seen, input, actSha, closeArgs, afterArg, rebuild } = rigInputClosureFixture();
  appendFileSync(input, '\n');
  rebuild('outputs/rig.unchanged', COMMAND_NOW - 1_500);
  expect(binding(dir, RIG_MODEL)).toEqual(seen);
  const original = readFileSync(file);
  const unchanged = cli(dir, ...closeArgs, '--after', afterArg());
  expect(unchanged.code, unchanged.stderr).toBe(1);
  expect(unchanged.stderr).toContain(outputUnchanged);
  expect(readFileSync(file)).toEqual(original);

  const historical = load(file);
  historical.comment_closures = [{
    comment: 0, act_sha256: actSha, by: 'agent', at: NOW,
    after: [binding(dir, RIG_CONFIG)], response_scope_required: true,
  }];
  save(file, historical);
  const { checkReport, handoffReport } = expectClean(dir, { record: 'current.rig' });
  const planned = cli(dir, 'next', '--json');
  expect(planned.code, planned.stderr).toBe(0);
  const next = JSON.parse(planned.stdout) as NextReport;
  for (const report of [checkReport, handoffReport, next]) {
    expect((report.warnings ?? []).find(row => row.code === outputUnchanged)).toBeUndefined();
  }
  expect(checkReport.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: true }));
  expect(next.comments).toEqual(checkReport.comments);
  expect(next.moves.some(move => move.field === 'comments[0]')).toBe(false);

  const stored = readFileSync(file);
  const replay = cli(dir, ...closeArgs, '--after', afterArg(), '--json');
  expect(replay.code, replay.stderr).toBe(0);
  expect(JSON.parse(replay.stdout).replayed).toBe(true);
  expect(readFileSync(file)).toEqual(stored);
}, 30_000);

test('#1522 a changed model closes with the released record shape', () => {
  const { dir, seen, input, actSha, closeArgs, afterArg, rebuild } = rigInputClosureFixture();
  const config = readFileSync(input, 'utf8');
  const edited = config.replace('"amp": 0.9', '"amp": 1.1');
  expect(edited).not.toBe(config);
  writeFileSync(input, edited);
  rebuild('outputs/rig.next', COMMAND_NOW - 1_000);
  const changed = binding(dir, RIG_MODEL);
  expect(changed.sha256).not.toBe(seen.sha256);
  const closed = cli(dir, ...closeArgs, '--after', afterArg(), '--json');
  expect(closed.code, closed.stderr).toBe(0);
  expect(JSON.parse(closed.stdout).entry).toEqual({
    comment: 0, act_sha256: actSha, by: 'agent', at: NOW,
    after: [binding(dir, RIG_CONFIG)], response_scope_required: true,
  });
  expectClean(dir, { record: 'current.rig' });
}, 30_000);

test.each([
  ['removed', '', 'COMMENT_CLOSURE_INVALID', false],
  ['unrelated', 'response.txt', 'COMMENT_CLOSURE_AFTER_UNRELATED', false],
  ['unattested', 'evidence/comments/response.txt', 'COMMENT_CLOSURE_RESPONSE_UNATTESTED', true],
] as const)('#1512 repairs %s evidence using the command printed by check and handoff', (_name, path, code, noChange) => {
  const dir = currentProject();
  const file = join(dir, 'project.json');
  const project = load(file);
  obj(arr(project.advances).at(-1)).comment_dispositions = [];
  const shownPath = 'shown-response.txt';
  writeFileSync(join(dir, shownPath), 'Shown in the synthetic Review publication.');
  const actSha = retainComment(dir, project, null, new Date(COMMAND_NOW - 1000).toISOString(), null, binding(dir, shownPath));
  save(file, project);
  writeFileSync(join(dir, shownPath), 'Changed in response to the comment.');
  const after = `${shownPath}=${binding(dir, shownPath).sha256}`;
  const close = ['comment', '--close', '0', '--act-sha256', actSha];
  const first = cli(dir, ...close, '--after', after, '--json');
  expect(first.code, first.stderr).toBe(0);
  const original = obj(arr(load(file).comment_closures)[0]);
  expect(original.response_scope_required).toBe(true);
  expectClean(dir, { record: 'current.rig' });
  const validBytes = readFileSync(file);
  const premature = cli(dir, ...close, '--replaces', '0', '--after', after);
  expect(premature.code, premature.stderr).toBe(1);
  expect(premature.stderr).toContain('COMMENT_CLOSURE_INVALID');
  expect(readFileSync(file)).toEqual(validBytes);

  const damaged = load(file);
  if (path) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), 'Unrelated evidence.');
  }
  const refused = obj(arr(damaged.comment_closures)[0]);
  refused.after = path ? [binding(dir, path)] : [];
  save(file, damaged);
  const finding = { code, path: 'comment_closures[0]' };
  const checked = expectParity(dir, [OPEN_COMMENT, finding]);
  const handedOff = JSON.parse(cli(dir, 'handoff', '--json').stdout) as { refusals: Finding[] };
  const command = `rig-create comment --close 0 ${shellWord(dir)} --act-sha256 ${actSha} --replaces 0`;
  const printed = noChange
    ? `${command} --no-change --reason '<reason>' --answers-comment ${actSha} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`
    : `${command} --after '<path>=<sha256>'`;
  for (const report of [checked, handedOff]) {
    expect(report.refusals.find(row => row.code === code)?.message).toContain(printed);
    expect(report.refusals.find(row => row.code === OPEN_COMMENT.code)?.message).toContain(printed);
  }
  const words = 'owner-reply.txt';
  writeFileSync(join(dir, words), 'Keep the displayed result.');
  const authority = ['--no-change', '--reason', 'The owner confirmed the result.', '--answers-comment', actSha,
    '--by', 'owner', '--owner-chat', words, '--said-at', NOW, '--relayed-by', 'operator'];
  const repairArgs = noChange ? authority : ['--after', after];
  const bytes = readFileSync(file);
  const blocked = cli(dir, ...close, ...repairArgs);
  expect(blocked.code, blocked.stderr).toBe(1);
  expect(blocked.stderr).toContain(code);
  const badRepair = noChange ? ['--no-change', '--reason', 'Incomplete owner reply.', '--answers-comment', actSha]
    : ['--after', `${shownPath}=${sha256('wrong bytes')}`];
  const rejected = cli(dir, ...close, '--replaces', '0', ...badRepair);
  expect(rejected.code, rejected.stderr).toBe(1);
  expect(rejected.stderr).toContain(noChange ? 'COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED' : 'COMMENT_CLOSURE_INVALID');
  expect(readFileSync(file)).toEqual(bytes);
  const repaired = cli(dir, ...close, '--replaces', '0', ...repairArgs, '--json');
  expect(repaired.code, repaired.stderr).toBe(0);
  const repairedClosures = arr(load(file).comment_closures);
  expect(repairedClosures[0]).toEqual(arr((JSON.parse(bytes.toString()) as JsonObject).comment_closures)[0]);
  expect(repairedClosures[1]).toMatchObject({ comment: 0, act_sha256: actSha, replaces: 0 });
  const clean = expectClean(dir, { record: 'current.rig' });
  expect(clean.checkReport.warnings).toEqual([]);
  expect(clean.handoffReport.warnings).toBeUndefined();
  const repairedBytes = readFileSync(file);
  expect(JSON.parse(cli(dir, ...close, '--replaces', '0', ...repairArgs, '--json').stdout).replayed).toBe(true);
  expect(readFileSync(file)).toEqual(repairedBytes);

  // A superseded closure cannot be replaced a second time: no fork from the same index.
  const forkArgs = noChange
    ? ['--no-change', '--reason', 'A second owner reply.', ...authority.slice(3)]
    : ['--after', after, '--reason', 'A second response.'];
  const fork = cli(dir, ...close, '--replaces', '0', ...forkArgs);
  expect(fork.code, fork.stderr).toBe(1);
  expect(fork.stderr).toContain('COMMENT_CLOSURE_INVALID');
  expect(readFileSync(file)).toEqual(repairedBytes);
  const forked = load(file);
  arr(forked.comment_closures).push({ ...obj(arr(forked.comment_closures)[1]), reason: 'A second response.' });
  save(file, forked);
  expectParity(dir, [OPEN_COMMENT, { code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[2]' }]);
  writeFileSync(file, repairedBytes);

  const brokenLink = load(file);
  obj(arr(brokenLink.comment_closures)[1]).replaces = 1;
  save(file, brokenLink);
  expectParity(dir, [OPEN_COMMENT, finding, { code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[1]' }]);
}, 30_000);

test('documented handoff-only exception: HANDOFF_RIG_STEP_PENDING after an interview-answer reset', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const legacy = expectClean(dir, { record: 'current.rig' });
  expect(findingKeys(legacy.checkReport.warnings.filter(({ code }) => code === PICK_CHRONOLOGY)))
    .toEqual([{ code: PICK_CHRONOLOGY, path: `${POST_PICK_PATH}.choice.registered_at` }]);
  const file = join(dir, 'project.json');
  const project = load(file);
  const target = { stage: 'rigging', kind: 'interview-answer', id: 'bones' };
  project.amendments = [{ target, by: 'owner', at: NOW, source: OWNER_CHAT_SOURCE,
    verbatim: 'Revisit the proposed synthetic bones.', said_at: new Date(EXAMPLE_NOW - 500).toISOString(),
    relayed_by: 'agent', changes: [binding(dir, RIG_CONFIG)] }];
  for (const row of amendmentLapsedSteps(project, target)) row.status = 'pending';
  save(file, project);
  checkedWithoutRefusals(dir);
  expectHandoffOnlyRefusal(dir, 'HANDOFF_RIG_STEP_PENDING', 'plan.steps[bones].status');
}, 15_000);
