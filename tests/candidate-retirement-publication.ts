import { expect } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repinNumberedCopy } from '../scripts/check-example-numbered.ts';
import { stageAdoptedCompose } from '../src/adopted-compose.ts';
import { candidateBatchPaths } from '../src/candidate-storage.ts';
import { optionContext } from '../src/choices.ts';
import { currentRigFileBinding, sha256 } from '../src/current.ts';
import { objects } from '../src/direction.ts';
import type { NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { shellWord } from '../src/shell-word.ts';
import { candidateFixture, CANDIDATE_QUESTION, CANDIDATE_SET_PATH } from './candidate-fixture.ts';
import { NOW, openArgs, record, retirementProject, runCli, standingQuestion, TIMING } from './candidate-retirement-fixture.ts';
import {
  closeArgs, expectListenerClosed, expectStanding, standingSnapshot, startBatch, storage, traceRows,
} from './candidate-retirement-support.ts';
import { obj } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';

export async function openReusesLinksAndRollsBackPartialPublish() {
  const f = retirementProject(true);
  const { root } = f;
  const standing = await standingQuestion(root);
  const batches: Awaited<ReturnType<typeof startBatch>>[] = [];
  try {
    const before = standingSnapshot(root, standing);
    const projectBytes = readFileSync(join(root, 'project.json'));
    const retained = await startBatch(root, join(root, 'timing-trace'), 1, openArgs(root, TIMING, String(f.timing.id)));
    batches.push(retained);
    const [retainedBatch] = candidateBatchPaths(storage(root));
    const retainedDigest = treeDigest(retainedBatch!);
    const [retainedJob] = traceRows(join(root, 'timing-trace')).filter(row => row.event === 'opened');

    const failedTrace = join(root, 'failed-trace');
    const failed = await runCli(root, openArgs(root), 'reject-second', failedTrace);
    expect(failed).toMatchObject({ exit: 1, stdout: '', stderr: expect.stringContaining('JOB_CANDIDATE_RECEIPT_MISMATCH') });
    const effects = traceRows(failedTrace);
    const opened = effects.filter(row => row.event === 'opened');
    expect(opened).toHaveLength(2);
    const [first, second] = opened.map(row => row.jobId);
    expect(new Set([first, second, retainedJob!.jobId, standing.session.jobId]).size).toBe(4);
    expect(effects.filter(row => row.event === 'publish').map(row => [row.jobId, row.code])).toEqual([
      [first, 'ok'], [second, 'JOB_CANDIDATE_RECEIPT_MISMATCH'],
    ]);
    expect(effects.filter(row => row.event === 'close').map(row => [row.jobId, row.code]).sort()).toEqual([
      [first, 'ok'], [second, 'ok'],
    ].sort());
    expect(candidateBatchPaths(storage(root))).toEqual([retainedBatch]);
    expect(treeDigest(retainedBatch!)).toEqual(retainedDigest);
    for (const row of opened) await expectListenerClosed(row.origin!, row.jobId!);
    const live = await fetch(new URL(retained.stdout.trim().split(' ').at(-1)!), { signal: AbortSignal.timeout(1000) });
    expect(live.status).toBe(200);
    await live.body?.cancel();
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBytes);
    await expectStanding(root, standing, before);

    const trace = join(root, 'fresh-trace');
    const fresh = await startBatch(root, trace);
    batches.push(fresh);
    expect(traceRows(trace).filter(row => row.event === 'publish').map(row => row.code)).toEqual(['ok', 'ok']);
    const urls = fresh.stdout.trim().split('\n').map(line => new URL(line.split(' ').at(-1)!));
    expect(urls).toHaveLength(2);
    for (const url of urls) {
      expect(url.search).toBe('?lang=en');
      expect(url.hash).toMatch(/^#cap=.+$/);
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      expect(response.status).toBe(200);
      await response.body?.cancel();
    }
    const publicationRows = candidateBatchPaths(storage(root)).find(path => path !== retainedBatch)!;
    const digest = treeDigest(publicationRows);
    const replayTrace = join(root, 'replay-trace');
    const next = await runCli(root, ['next', root, '--json']);
    expect(next.exit, next.stderr).toBe(0);
    const offered = (JSON.parse(next.stdout) as NextReport).moves.find(move => move.command?.startsWith('rig-create candidate open '));
    const args = openArgs(root);
    expect(offered?.command?.replace("'<reviewer>'", shellWord(args[8]!))).toBe(`rig-create ${args.map(shellWord).join(' ')}`);
    expect(await runCli(root, args, 'prepared', replayTrace)).toEqual({ exit: 0, stdout: fresh.stdout, stderr: '' });
    expect(existsSync(replayTrace)).toBe(false);
    expect(treeDigest(publicationRows)).toEqual(digest);
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBytes);
    await expectStanding(root, standing, before);
  } finally {
    for (const batch of batches.reverse()) await batch.stop();
    standing.stop();
  }
}

export async function openVerifiesAdoptedRigCheck() {
  const root = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-remesh'), root, { recursive: true });
  repinNumberedCopy(root);
  const recordPath = join(root, 'project.json');
  const original = record(root);
  delete original.amendments;
  writeFileSync(recordPath, JSON.stringify(original));
  for (const kind of ['rig', 'motion']) {
    expect(recordCommand([kind, root, '--adopt'], NOW).exit).toBe(0);
  }
  const project = record(root);
  expect(obj(obj(project.current).rig)).toMatchObject({ adopted: { version: 3 } });
  expect(obj(obj(project.current).rig)).not.toHaveProperty('report');
  expect(currentRigFileBinding(project, 'check/check.json')).toBeUndefined();
  expect(stageAdoptedCompose([root]).exit).toBe(0);

  const path = 'evidence/interview/adopted-candidate.json';
  const set = candidateFixture().read(CANDIDATE_SET_PATH);
  set.context = optionContext(project, 'post-interview', NOW, root);
  set.drafted_at = new Date(NOW).toISOString();
  const option = objects(objects(set.asks)[0]!.options).find(option => option.id === 'alternative')!;
  // Keep a second answer choice without a preview, so the report can change after the only compose.
  delete obj(option.fragment).compose;
  const bytes = JSON.stringify(set);
  writeFileSync(join(root, path), bytes);
  const item = objects(obj(obj(project.interview).post).items).find(item => item.id === CANDIDATE_QUESTION)!;
  item.pending_options = { path, sha256: sha256(bytes) };
  writeFileSync(recordPath, JSON.stringify(project));
  const before = readFileSync(recordPath);
  const checkOutput = join(root, 'outputs/direction/check');
  mkdirSync(join(root, 'outputs/direction'), { recursive: true });
  cpSync(join(import.meta.dir, '../templates/example-current/outputs/direction/check'), checkOutput, { recursive: true });

  const trace = join(root, 'adopted-open.trace');
  const batch = await startBatch(root, trace, 1);
  try {
    expect(traceRows(trace).filter(row => row.event === 'publish').map(row => row.code)).toEqual(['ok']);
    expect(batch.stdout).toMatch(/http:\/\/127\.0\.0\.1:/);
    expect(readFileSync(recordPath)).toEqual(before);
    expect(await runCli(root, closeArgs(root))).toEqual({ exit: 0, stdout: '', stderr: '' });
  } finally { await batch.stop(); }

  const refusalTrace = join(root, 'adopted-refusal.trace');
  const refused = await runCli(root, openArgs(root), 'change-adopted-check', refusalTrace);
  expect(refused.exit).toBe(1);
  expect(refused.stderr).toMatch(/^rig-create: CANDIDATE_RECEIPT_MISMATCH:/m);
  expect(refused.stdout).toBe('');
  expect(traceRows(refusalTrace).map(row => row.event)).toEqual(['compose']);
  expect(readFileSync(recordPath)).toEqual(before);
}
