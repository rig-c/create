import { afterEach, expect, test } from 'bun:test';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { sha256 } from '../src/current.ts';
import { jobHash } from '../src/job-outbox.ts';
import { prepareCurrentManifest, readPublished } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import { type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { arr, fixture, obj, type Mutate } from './fixtures.ts';
import { cli, clockedCli } from './helpers.ts';
import {
  JOB,
  ORIGIN,
  bindCurrentExampleCommentJob,
  buildCurrentExampleComment,
  buildRecordedRigComment,
  ingestComment,
  load,
  noChangeReply,
  retainedReply,
  runCommentCli,
  save,
  withExplicitCorrection,
  writeDiskFile,
} from './comment-closures-fixture.ts';

afterEach(() => testClock.reset());

function currentCommentExample(mutate?: Mutate): string {
  const dir = realpathSync(fixture(project => {
    project.review_job = { jobId: JOB, origin: ORIGIN };
    mutate?.(project);
  }, 'example-current/project.json'));
  bindCurrentExampleCommentJob(dir);
  return dir;
}

function currentExampleWithComment(): { dir: string; actSha: string } {
  const dir = currentCommentExample();
  const act = buildCurrentExampleComment(dir, 'current-example-comment', 'Could the face be shifted?');
  return { dir, actSha: ingestComment(dir, act) };
}

async function readExampleRigPublication(dir: string) {
  const project = load(dir);
  const record = { path: 'project.json', sha256: jobHash(readFileSync(join(dir, 'project.json'))) };
  const prepared = prepareCurrentManifest(dir, project, 'rig', record.sha256);
  const selector = { kind: 'current', output: 'rig', record: record.sha256 } as const;
  const context = await readPublished({ root: dir, record, result: { path: prepared.path, selector } });
  return { prepared, record, context };
}

const EXAMPLE_RIG_SPEC = 'specs/rig/config.json';

test('#1421 a producer-backed current rig without chest landmarks seals its verified config', async () => {
  const dir = currentCommentExample();
  const bytes = readFileSync(join(dir, EXAMPLE_RIG_SPEC));
  const unbound = 'specs/unrelated/config.json';
  writeDiskFile(dir, unbound, bytes.toString('utf8'));
  const { prepared, context } = await readExampleRigPublication(dir);

  expect(context.chestLandmarks).toBeUndefined();
  expect(prepared.closurePaths).toContain(EXAMPLE_RIG_SPEC);
  expect(context.files).toContainEqual({ path: EXAMPLE_RIG_SPEC, sha256: sha256(bytes) });
  expect(prepared.closurePaths).not.toContain(unbound);
  expect(context.files.map(file => file.path)).not.toContain(unbound);
});

test('#1421 a retained current rig comment without a config binding refuses the edited spec and accepts no-change', async () => {
  const dir = currentCommentExample();
  const { prepared, record, context } = await readExampleRigPublication(dir);
  const manifest = obj(JSON.parse(readFileSync(join(dir, prepared.path), 'utf8')));
  const model = context.files.find(file => file.path === manifest.model);
  if (!model) throw new Error('Current rig publication lacks its compiled model binding');
  // Review's package comment act carries the reviewed model but omits the publication seals.
  const actSha = ingestComment(dir, {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    actId: 'unbound-current-rig-comment',
    jobId: JOB,
    publicationId: 'synthetic-publication',
    kind: 'comments',
    at: testClock.iso(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
    source: {
      sourceHash: '1'.repeat(64),
      projectHash: record.sha256,
      package: { id: manifest.id!, revision: manifest.revision! },
      selector: context.selector as unknown as JsonObject,
      model: { path: model.path, sha256: model.sha256 },
      direction: null,
      optionSet: null,
      appliedResult: null,
      plan: null,
      parts: null,
    },
    value: { comments: [{ text: 'Could the rig motion be adjusted?' }] },
  });
  expect(obj(arr(load(dir).comments)[0]).saw).toEqual([{ path: model.path, sha256: model.sha256 }]);

  const spec = readFileSync(join(dir, EXAMPLE_RIG_SPEC), 'utf8');
  const edited = writeDiskFile(dir, EXAMPLE_RIG_SPEC, spec.replace('"amp": 0.9', '"amp": 1.1'));
  expect(edited).not.toBe(sha256(Buffer.from(spec)));
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--json'];
  testClock.set(testClock.now() + 1_000);
  const recordFile = join(dir, record.path);
  const before = readFileSync(recordFile);
  const refused = runCommentCli([...args, '--after', `${EXAMPLE_RIG_SPEC}=${edited}`]);
  expect(refused.code, refused.stdout).toBe(1);
  expect(refused.stderr).toContain('COMMENT_CLOSURE_AFTER_UNRELATED');
  expect(readFileSync(recordFile)).toEqual(before);

  writeFileSync(join(dir, EXAMPLE_RIG_SPEC), spec);
  const reason = 'Keep the recorded motion after reviewing the rig.';
  const closed = runCommentCli([...args, '--no-change', '--reason', reason, ...noChangeReply(dir, actSha, reason)]);
  expect(closed.code, closed.stderr).toBe(0);
  expect(load(dir).comment_closures).toEqual([{
    comment: 0, act_sha256: actSha, at: testClock.iso(), after: [], no_change: true, reason, ...retainedReply(actSha, reason),
  }]);
});

test('#1354 no-change CLI closure checks clean and replays exactly', () => {
  const { dir, actSha } = currentExampleWithComment();
  const open = { comment: 0, act_sha256: actSha, status: 'current', closed: false };
  const initialNext = nextProject(dir, testClock.now());
  expect(initialNext.comments).toEqual([expect.objectContaining(open)]);
  expect(initialNext.moves.some(move => move.field === 'comments[0]')).toBe(true);

  const reason = 'The face already aligns with the painting.';
  testClock.set(testClock.now() + 1_000);
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change',
    '--reason', reason, ...noChangeReply(dir, actSha, reason), '--json'];
  const close = cli(args, dir, {});
  expect(close.code, close.stderr).toBe(0);
  const entry = { comment: 0, act_sha256: actSha, after: [], no_change: true, reason, at: testClock.iso(), ...retainedReply(actSha, reason) };
  expect(load(dir).comment_closures).toEqual([entry]);
  const result = { closure: 'comment_closures[0]', comment: 'comments[0]', entry };
  expect(JSON.parse(close.stdout)).toEqual(result);

  const file = join(dir, 'project.json');
  const closedBytes = readFileSync(file);
  testClock.set(testClock.now() + 1_000);
  const replay = runCommentCli(args);
  expect(replay.code, replay.stderr).toBe(0);
  expect(JSON.parse(replay.stdout)).toEqual({ ...result, replayed: true });
  expect(readFileSync(file)).toEqual(closedBytes);

  const next = nextProject(dir, testClock.now());
  const closed = { ...open, closed: true };
  expect(next.comments).toEqual([expect.objectContaining(closed)]);
  expect(next.moves.filter(move => move.field.startsWith('comments['))).toEqual([]);

  const check = cli(['interview', '--check', dir, '--json'], dir, {});
  expect(check.code, check.stderr || check.stdout).toBe(0);
  // The synthetic Review binding has no live host to list pending comments.
  expect(JSON.parse(check.stdout)).toMatchObject({
    ok: true, refusals: [], warnings: [expect.objectContaining({ code: 'JOB_ACTS_READ_REFUSED', path: 'project.json' })],
    comments: [expect.objectContaining(closed)],
  });
});

test('#1354 no-change CLI closure reads the reason file verbatim', () => {
  const { dir, actSha } = currentExampleWithComment();
  const reason = 'The face already aligns with the painting.\n';
  const path = join(dir, 'closure-reason.txt');
  writeFileSync(path, reason);
  testClock.set(testClock.now() + 1_000);
  const words = 'Keep the face alignment as it is.\r\n';
  const close = runCommentCli(['comment', '--close', '0', dir, '--act-sha256', actSha,
    '--no-change', '--reason-file', path, ...noChangeReply(dir, actSha, words)]);
  expect(close.code, close.stderr).toBe(0);
  expect(close.stdout.trimEnd()).toBe('comment: closed comments[0] at comment_closures[0] (no change)');
  expect(load(dir).comment_closures).toEqual([
    { comment: 0, act_sha256: actSha, after: [], no_change: true, reason, at: testClock.iso(), ...retainedReply(actSha, words) },
  ]);
});

test('#1543 a plain remark closes without a second owner reply', () => {
  const dir = currentCommentExample();
  const text = 'Looks good.';
  const actSha = ingestComment(dir, buildRecordedRigComment(dir, 'plain-remark', text));
  testClock.set(testClock.now() + 1_000);
  const reason = 'The remark asks for no change.';
  const listed = runCommentCli(['next', dir, '--json']);
  expect(listed.code, listed.stderr).toBe(0);
  const next: NextReport = JSON.parse(listed.stdout);
  const keep = next.moves.find(move => move.field === 'comments[0]' && move.command?.includes(' --no-change '));
  expect(keep).toMatchObject({ role: 'agent', field: 'comments[0]', awaits: 'comments[0]',
    command: `rig-create comment --close 0 ${shellWord(dir)} --act-sha256 ${actSha} --no-change --reason '<reason>'`,
  });
  expect(keep?.act).toContain('If the comment asks for no change, record why the output was kept.');
  expect(keep?.act).not.toContain('based on that reply.');
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change', '--reason', reason];
  const result = runCommentCli(args);
  expect(result.code, result.stderr).toBe(0);
  expect(load(dir).comment_closures).toEqual([
    { comment: 0, act_sha256: actSha, by: 'agent', no_change: true, after: [], reason, at: testClock.iso() },
  ]);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [], comments: [
    expect.objectContaining({ comment: 0, closed: true }),
  ] });
  const record = join(dir, 'project.json');
  const after = readFileSync(record);
  expect(runCommentCli(args).code).toBe(0);
  expect(readFileSync(record)).toEqual(after);
  const handoff = runCommentCli(['handoff', dir]);
  expect(handoff.code, handoff.stderr).toBe(0);
  expect(handoff.stdout).toContain(`comments[0] closed by agent: "${text}" — ${reason}`);
  const jsonHandoff = runCommentCli(['handoff', dir, '--json']);
  expect(jsonHandoff.code, jsonHandoff.stderr).toBe(0);
  expect(JSON.parse(jsonHandoff.stdout)).not.toHaveProperty('comment_dispositions');
});

test.each(['anchored', 'mixed'] as const)('#1543 %s comments require an owner reply for no change', kind => {
  const dir = currentCommentExample();
  const text = 'Here on the displayed rig.';
  const act = buildRecordedRigComment(dir, `${kind}-remark`, text);
  const pin = { text, anchor: {
    id: 'rig-location', frameStart: 0, frameEnd: 0, target: { kind: 'rig', name: 'synthetic-package' },
    category: 'defect', context: { mode: 'setup', tab: 'view', part: 'face' },
  } };
  // Put the pin second in the mixed act so testing only the first row would miss it.
  obj(act.value).comments = kind === 'mixed' ? [{ text: 'Looks good overall.' }, pin] : [pin];
  const actSha = ingestComment(dir, act);
  testClock.set(testClock.now() + 1_000);
  const file = join(dir, 'project.json');
  const before = readFileSync(file);

  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change', '--reason', 'Keep the displayed rig.'];
  const refused = runCommentCli(args);
  expect(refused.code, refused.stderr).toBe(1);
  expect(refused.stderr).toContain('COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED');
  expect(readFileSync(file)).toEqual(before);
  const listed = runCommentCli(['next', dir, '--json']);
  expect(listed.code, listed.stderr).toBe(0);
  const next: NextReport = JSON.parse(listed.stdout);
  const moves = next.moves.filter(move => move.field === 'comments[0]');
  const close = `rig-create comment --close 0 ${shellWord(dir)} --act-sha256 ${actSha}`;
  const keep = `${close} --no-change --reason '<reason>' --answers-comment ${actSha} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`;
  const hint = "If the owner answers comment 0 (project.json.comments[0]) and asks to keep the output, relay their exact reply to close it. For --reason, write a brief explanation of why the output was kept, based on that reply. Put the exact reply in the --owner-chat file.";
  expect(moves.map(move => move.command)).toEqual([`${close} --after '<path>=<sha256>'`, keep]);
  expect(moves[1]).toMatchObject({ role: 'agent', field: 'comments[0]', awaits: 'comments[0]', act: hint });
  const plain = runCommentCli(['next', dir]);
  expect(plain.code, plain.stderr).toBe(0);
  expect(plain.stdout).toContain(`  [agent] (comments[0] -> comments[0]) ${keep}\n    ${hint}`);
  expect(readFileSync(file)).toEqual(before);

  const words = 'Keep the face where it is.  \r\n';
  const reason = 'The owner confirmed the current face placement.';
  const reply = noChangeReply(dir, actSha, words);
  const substitutions = [reason, 'owner', reply[5]!, testClock.iso(), 'operator'];
  const command = moves[1]!.command!.replace(/'<(?:reason|owner|file|ISO|operator)>'/g, () => shellWord(substitutions.shift()!));
  expect(substitutions).toEqual([]);
  const entry = [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli()].map(shellWord).join(' ');
  const result = Bun.spawnSync(['bash', '-c', `rig-create() { ${entry} "$@"; }\n${command} --json`], { cwd: dir });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const closure = { comment: 0, act_sha256: actSha, at: testClock.iso(), after: [], no_change: true, reason, ...retainedReply(actSha, words) };
  expect(JSON.parse(result.stdout.toString())).toMatchObject({ entry: closure });
  expect(load(dir).comment_closures).toEqual([closure]);
  const after = runCommentCli(['next', dir, '--json']);
  expect(after.code, after.stderr).toBe(0);
  const closed: NextReport = JSON.parse(after.stdout);
  expect(closed.comments).toContainEqual(expect.objectContaining({ comment: 0, closed: true }));
  expect(closed.moves.some(move => move.field === 'comments[0]')).toBe(false);
});

test('#1486 no-change requires the owner’s later reply to the same explicit correction', () => {
  const dir = currentCommentExample();
  const text = 'Adjust the face placement.';
  const correction = withExplicitCorrection(buildRecordedRigComment(dir, 'explicit-correction', text), text);
  const actSha = ingestComment(dir, correction);
  expect(obj(arr(load(dir).comments)[0]).comments).toEqual(obj(correction.value).comments!);
  const otherSha = ingestComment(dir, buildRecordedRigComment(dir, 'another-comment', 'Adjust the head placement.'));
  const actAt = testClock.now();
  testClock.set(actAt + 1_000);
  const record = join(dir, 'project.json');
  const before = readFileSync(record);
  const args = ['comment', '--close', '0', dir, '--act-sha256', actSha,
    '--no-change', '--reason', 'Keep the face alignment.'];
  const words = 'Keep the face alignment as it is.';
  for (const relay of [
    [],
    noChangeReply(dir, actSha, words, new Date(actAt - 1).toISOString()),
    noChangeReply(dir, actSha, words, new Date(actAt).toISOString()),
    noChangeReply(dir, otherSha, words),
  ]) {
    const result = runCommentCli([...args, ...relay]);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain('COMMENT_NO_CHANGE_OWNER_REPLY_REQUIRED');
    expect(result.stderr).toContain('--owner-chat');
    expect(readFileSync(record)).toEqual(before);
  }
  const result = runCommentCli([...args, ...noChangeReply(dir, actSha, words)]);
  expect(result.code, result.stderr).toBe(0);
  expect(arr(load(dir).comment_closures)).toMatchObject([retainedReply(actSha, words)]);
  expect(checkProject(dir).comments).toMatchObject([{ comment: 0, closed: true }, { comment: 1, closed: false }]);
});

test('#1354 invalid no-change closures refuse without writing project.json', () => {
  const { dir, actSha } = currentExampleWithComment();
  const file = join(dir, 'project.json');
  const close = ['comment', '--close', '0', dir, '--act-sha256', actSha, '--no-change'];
  const reason = 'The face already aligns with the painting.';
  const path = 'outputs/parts/rig/parts/face.png';
  const original = readFileSync(join(dir, path));
  const hash = writeDiskFile(dir, path, 'Changed shown face bytes.');
  const before = readFileSync(file);
  for (const extra of [[], ['--reason', ' \t\n'], ['--reason', reason, '--after', `${path}=${hash}`]]) {
    const refusal = runCommentCli([...close, ...extra]);
    expect(refusal.code, refusal.stderr).not.toBe(0);
    expect(refusal.stderr).toContain('COMMENT_CLOSURE_INVALID');
    expect(readFileSync(file)).toEqual(before);
  }

  const malformed = load(dir);
  // Keep the project inventory intact while exercising the stored malformed marker.
  writeFileSync(join(dir, path), original);
  obj(arr(malformed.advances).at(-1)).comment_dispositions = [];
  malformed.comment_closures = [{
    comment: 0, act_sha256: actSha, by: 'agent', at: testClock.iso(),
    after: [{ path, sha256: hash }], no_change: false, reason,
  }];
  save(dir, malformed);
  const retainedBytes = readFileSync(file);
  const check = runCommentCli(['interview', '--check', dir, '--json']);
  expect(check.code, check.stderr || check.stdout).toBe(1);
  expect(JSON.parse(check.stdout)).toMatchObject({
    ok: false,
    refusals: [
      expect.objectContaining({ code: 'OUTPUT_COMMENT_OPEN', path: 'comments[0]' }),
      expect.objectContaining({ code: 'COMMENT_CLOSURE_INVALID', path: 'comment_closures[0]' }),
    ],
  });
  expect(readFileSync(file)).toEqual(retainedBytes);
  const refusal = runCommentCli([...close, '--reason', reason]);
  expect(refusal.code, refusal.stderr).not.toBe(0);
  expect(refusal.stderr).toContain('COMMENT_CLOSURE_INVALID');
  expect(readFileSync(file)).toEqual(retainedBytes);
});
