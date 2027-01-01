import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ActV3, JobDisplayReceipt, JobOwnerHost, JobResult } from '@rig-c/review/job-host';
import { candidateHostBinding } from '../src/candidate-host.ts';
import { candidateBatchPaths, candidateOptionPaths } from '../src/candidate-storage.ts';
import { checkProject } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { objects } from '../src/direction.ts';
import { openCreateJob } from '../src/job-host.ts';
import { SOURCE_CONDITION_FLAG } from '../src/job-writer.ts';
import type { NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';
import { NOW, question, record, retirementProject, REVIEWER, runCli, TIMEOUT_MS } from './candidate-retirement-fixture.ts';
import { candidateHosts, closeArgs, collectComment, startBatch, storage } from './candidate-retirement-support.ts';
import { runChild } from './child-deadline.ts';
import { obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export async function nextShowsLiveCandidateComment() {
  const { root } = retirementProject();
  const project = record(root);
  const interview = obj(project.interview);
  interview.step_plans = objects(interview.step_plans).filter(plan => plan.step !== 'direction');
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const batch = await startBatch(root, join(root, 'comment-status-trace'));
  const hosts: JobOwnerHost[] = [];
  try {
    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(2);
    const { act } = await collectComment(hosts[0]!, 'The head is cut off.');
    const now = Date.parse(act.at) + 1;
    const run = (args: string[]) => runCli(root, args, undefined, undefined, now);
    const next = async (): Promise<NextReport> => {
      const result = await run(['next', root, '--json']);
      expect(result).toMatchObject({ exit: 0, stderr: '' });
      const report = JSON.parse(result.stdout) as NextReport;
      expect(report.refusals).toEqual([expect.objectContaining({ code: 'INTERVIEW_INCOMPLETE',
        field: 'interview.post.items[post_composition].guide' })]);
      return report;
    };

    const beforeComment = await next();
    const ingestCommand = `rig-create comment --from-review ${act.actId} ${shellWord(root)} --candidate-job ${act.jobId}`;
    expect(beforeComment.moves).toContainEqual(expect.objectContaining({ field: 'comments', runnable_command: ingestCommand }));
    const ingest = await run(['comment', root, '--candidate-job', act.jobId, '--from-review', act.actId, '--json']);
    expect(ingest).toMatchObject({ exit: 0, stderr: '' });
    const field = (JSON.parse(ingest.stdout) as { comment: string }).comment;
    const live = await next();
    expect(live.comments).toEqual([expect.objectContaining({ status: 'current', closed: false })]);
    expect(live.moves.filter(move => move.field !== field)).toEqual(beforeComment.moves.filter(move => move.field !== 'comments'));

    const row = candidateBatchPaths(storage(root)).flatMap(candidateOptionPaths)
      .find(path => candidateHostBinding(path)?.jobId === act.jobId)!;
    for (const { path } of live.comments![0]!.saw) {
      const shadow = join(root, path);
      mkdirSync(dirname(shadow), { recursive: true });
      cpSync(join(row, 'package', path), shadow, { errorOnExist: true, force: false });
    }

    // #1630: the printed closure must be runnable for the candidate Review act.
    const moves = live.moves.filter(move => move.field === field);
    const close = ['comment', '--close', '0', root, '--act-sha256', live.comments![0]!.act_sha256!];
    const command = `rig-create ${close.map(shellWord).join(' ')}`;
    const changed = moves.find(move => move.command?.includes(' --after '));
    if (changed) {
      // A same-named project file is unrelated to the published package.
      const { path } = act.source.model!;
      const file = join(root, path);
      const bytes = Buffer.concat([readFileSync(file), Buffer.from('\n')]);
      writeFileSync(file, bytes);
      const binding = `${path}=${sha256(bytes)}`;
      expect(changed.command?.replace("'<path>=<sha256>'", shellWord(binding)))
        .toBe(`${command} --after ${shellWord(binding)}`);
      const before = readFileSync(join(root, 'project.json'));
      const printed = await run([...close, '--after', binding]);
      expect(readFileSync(join(root, 'project.json'))).toEqual(before);
      throw Error(`next offered --after for a candidate: exit ${printed.exit}, ${printed.stderr.trim()}`);
    }
    expect(moves.map(move => move.command)).toEqual([`${command} --no-change --reason '<reason>'`]);
    expect(moves[0]!.act).toBe('If the comment asks for no change, record why the output was kept.'
      + ' An owner reply can be added with --answers-comment <act-sha256> --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>.'
      + " If the comment asks for a change, relay the owner's words as the Other answer for that question with rig-create interview-answer <question> … --pick '<question>=other' --other …, then run next for the redraft."
      + ' Answering retires this candidate and marks this comment earlier.');

    expect(await run(closeArgs(root))).toEqual({ exit: 0, stdout: '', stderr: '' });
    const retired = await next();
    expect(retired.comments).toEqual([expect.objectContaining({ status: 'earlier', closed: false })]);
    expect(retired.moves.some(move => move.field === field)).toBe(false);

    const closed = await run([...close, '--no-change', '--reason', 'The published preview was kept for comparison.']);
    expect(closed).toMatchObject({ exit: 0, stderr: '' });
    expect((await next()).comments).toEqual([expect.objectContaining({ status: 'earlier', closed: true })]);
  } finally {
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}

async function ingestGeneralReviewComment(root: string, target: string[], words: string, sourceBinding: object) {
  const host = await openCreateJob(root, REVIEWER, NOW, undefined, target[0] === '--question');
  try {
    const opened = await runCli(root, ['job', 'open', root, '--reviewer', REVIEWER.id, '--role', REVIEWER.role, ...target]);
    expect(opened).toMatchObject({ exit: 0, stderr: '' });
    const { publication, generation } = host.session.status();
    if (!publication) throw Error('Expected a published Review page');
    const { publicationId, source } = publication;
    const pageId = randomUUID();
    const post = async <T>(route: string, body: object): Promise<T> => {
      const response = await fetch(`${host.origin}/jobs/${host.session.jobId}/ui/${route}`, {
        method: 'POST', body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Origin: host.origin, 'Content-Type': 'application/json', 'X-Review-Capability': host.session.hostCredentials().ui },
      });
      const reply = await response.json() as JobResult<T>;
      if (!reply.ok) throw Error(`Review ${route} refused: ${response.status} ${reply.error.code}`);
      expect(response.status).toBe(200);
      return reply.value;
    };
    const { displayedNonce } = await post<JobDisplayReceipt>('displayed', { publicationId, pageId, sourceHash: source.sourceHash });
    const act = await post<ActV3>('acts', {
      kind: 'comments', publicationId, pageId, displayedNonce, expectedGeneration: generation,
      submissionId: randomUUID(), value: { comments: [{ text: words }] },
    });
    expect(act).toMatchObject({ kind: 'comments', source: sourceBinding, value: { comments: [{ text: words }] } });
    const now = Math.max(NOW, Date.parse(act.at)) + 1;
    const ingested = await runCli(root, ['comment', root, '--from-review', act.actId, '--json'], undefined, undefined, now);
    expect(ingested).toMatchObject({ exit: 0, stderr: '' });
    expect(JSON.parse(ingested.stdout)).toMatchObject({ comment: 'comments[0]' });
    const next = async () => {
      const result = await runCli(root, ['next', root, '--json'], undefined, undefined, now);
      expect(result.exit, result.stderr).toBe(0);
      return JSON.parse(result.stdout) as NextReport;
    };
    return { act, initial: await next(), next, now };
  } finally {
    host.stop();
  }
}

export async function generalOptionCommentRecordsOther() {
  const scratch = realpathSync(tempDir());
  const root = join(scratch, 'project');
  const seed = join(import.meta.dir, '../templates/example-chain/checkpoints/0a-interview-options');
  const initialized = await runCli(scratch, ['init', root, '--no-install', '--owner-language', 'en',
    '--painting', join(seed, 'inputs/painting.png'), '--origin', 'Synthetic geometric painting.', '--projects-root', scratch]);
  expect(initialized).toMatchObject({ exit: 0, stderr: '' });

  const setPath = 'evidence/interview/rig_type.json';
  mkdirSync(dirname(join(root, setPath)), { recursive: true });
  const set = JSON.parse(readFileSync(join(seed, setPath), 'utf8')) as JsonObject;
  const setBytes = JSON.stringify({ ...set, drafted_at: new Date(NOW).toISOString(), context: optionContext(record(root), 'interview', NOW, root) });
  writeFileSync(join(root, setPath), setBytes);
  const binding = { path: setPath, sha256: sha256(Buffer.from(setBytes)) };
  const registered = await runCli(root, ['interview-options', 'rig_type', root, '--file', setPath]);
  expect(registered).toMatchObject({ exit: 0, stderr: '' });
  expect(JSON.parse(registered.stdout)).toEqual(binding);

  const words = 'Please offer an overhead view of the character.';
  const { act, initial, next, now } = await ingestGeneralReviewComment(root, ['--question', 'rig_type'], words, {
    selection: { kind: 'option-set', questionId: 'rig_type', setId: set.id }, optionSetFile: binding,
  });
  const field = 'comments[0]';
  const expectedOther = `rig-create interview-answer rig_type ${shellWord(root)} --set ${setPath} --sha256 ${binding.sha256}`
    + " --pick 'rig_type=other' --other 'rig_type=<words file>' --by '<owner>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'";
  expect(initial.comments).toEqual([expect.objectContaining({ comment: 0, closed: false, act_sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })]);
  const keep = `rig-create comment --close 0 ${shellWord(root)} --act-sha256 ${initial.comments![0]!.act_sha256} --no-change --reason '<reason>'`;
  const commentMoves = (report: NextReport) => report.moves.filter(move => move.field === field);
  expect(commentMoves(initial)).toEqual([{ role: 'agent', field, awaits: field, command: keep, act: expect.stringContaining('displayed options') }]);
  const otherCommand = commentMoves(initial)[0]!.act.split('\n').at(-1)!;
  expect(otherCommand).toBe(expectedOther);
  expect(commentMoves(initial)[0]!.act).not.toContain('--after');

  const entry = [process.execPath, SOURCE_CONDITION_FLAG, join(import.meta.dir, 'cli-at.ts'), new Date(now).toISOString()].map(shellWord).join(' ');
  const executePrinted = async (command: string) => {
    const result = await runChild(['bash', '-c', `rig-create() { ${entry} "$@"; }\n${command}`], { cwd: root, timeoutMs: TIMEOUT_MS });
    expect(result).toMatchObject({ code: 0, stderr: '' });
  };
  const wordsFile = 'owner words.txt';
  writeFileSync(join(root, wordsFile), words);
  await executePrinted(otherCommand.replace("'rig_type=<words file>'", shellWord(`rig_type=${wordsFile}`))
    .replace("'<words file>'", shellWord(wordsFile)).replace("'<owner>'", 'owner')
    .replace("'<ISO>'", shellWord(act.at)).replace("'<operator>'", 'operator'));
  expect(question(root, 'rig_type').answer).toMatchObject({ owner_words: words,
    choice: { set: binding, picks: [{ ask: 'rig_type', option_id: 'other', other_text: words }] },
  });

  const followUp = commentMoves(await next());
  expect(followUp).toEqual([{ role: 'agent', field, awaits: field, command: keep,
    act: expect.stringContaining('An Other answer is already recorded for this option set.'),
  }]);
  expect(followUp[0]!.act).not.toContain('rig-create interview-answer');
  const openFindings = () => {
    const { refusals, warnings } = checkProject(root, undefined, { now });
    return [...refusals, ...warnings].filter(finding => finding.code === 'OUTPUT_COMMENT_OPEN');
  };
  expect(openFindings()).toEqual([expect.objectContaining({ path: field })]);
  await executePrinted(followUp[0]!.command!.replace("'<reason>'", shellWord("The owner's words went to Other.")));
  const closed = await next();
  expect(closed.comments).toEqual([expect.objectContaining({ comment: 0, closed: true })]);
  expect(commentMoves(closed)).toEqual([]);
  expect(openFindings()).toEqual([]);
}

export async function generalRigCommentOffersBothClosures() {
  const root = realpathSync(tempDir());
  cpSync(join(import.meta.dir, '../templates/example-current'), root, { recursive: true });
  const { initial: report } = await ingestGeneralReviewComment(root, ['--current', 'rig'], 'Please adjust the torso.', {
    selector: { kind: 'current', output: 'rig' }, optionSet: null,
  });
  const close = `rig-create comment --close 0 ${shellWord(root)} --act-sha256 ${report.comments![0]!.act_sha256}`;
  const moves = report.moves.filter(move => move.field === 'comments[0]');
  expect(moves.map(move => move.command)).toEqual([
    `${close} --after '<path>=<sha256>'`,
    `${close} --no-change --reason '<reason>'`,
  ]);
  expect(moves[1]!.act).toContain('why the output was kept');
}
