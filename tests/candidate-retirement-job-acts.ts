import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JobOwnerHost } from '@rig-c/review/job-host';
import { candidateHostBinding } from '../src/candidate-host.ts';
import { listCandidateActs } from '../src/candidate-runtime.ts';
import { candidateBatchPaths, candidateOptionPaths } from '../src/candidate-storage.ts';
import { readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { candidateAttachFailure } from '../src/job-runtime.ts';
import { record, retirementProject, runCli } from './candidate-retirement-fixture.ts';
import {
  candidateHosts, closeArgs, collectComment, expectListenerClosed, expectOrdinaryComment, NOTES, startBatch, storage,
} from './candidate-retirement-support.ts';

export async function jobActsImportsAfterOpenStops() {
  const { root } = retirementProject();
  const batch = await startBatch(root, join(root, 'stopped-open-trace'));
  const hosts: JobOwnerHost[] = [];
  try {
    expect(readWriterBinding(root)).toBeNull();
    hosts.push(...await candidateHosts(root));
    expect(hosts).toHaveLength(2);
    const comment = await collectComment(hosts[0]!, NOTES[0]!);
    const closedOrigins = hosts.map(host => ({ origin: host.origin, jobId: host.session.jobId }));
    while (hosts.length) hosts.pop()!.stop();
    await batch.stop();

    const rows = candidateBatchPaths(storage(root)).flatMap(candidateOptionPaths);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const binding = candidateHostBinding(row)!;
      expect(typeof binding.origin).toBe('string');
      expect(typeof binding.jobId).toBe('string');
      const hostRecord = JSON.parse(readFileSync(join(row, 'state/job-ui', `${binding.jobId}.json`), 'utf8')) as { pid: number };
      expect(() => process.kill(hostRecord.pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    }
    for (const { origin, jobId } of closedOrigins) await expectListenerClosed(origin, jobId);

    const listed = await runCli(root, ['job', 'acts', '.', '--json']);
    const now = Date.parse(comment.act.at) + 1;
    const imported = await runCli(root, [
      'comment', '.', '--candidate-job', comment.act.jobId, '--from-review', comment.act.actId, '--json',
    ], undefined, undefined, now);
    const direct = await listCandidateActs(root, record(root));

    const expectedAct = expect.objectContaining({
      actId: comment.act.actId,
      publicationId: comment.act.publicationId,
      kind: 'comments',
      args: ['comment', root, '--candidate-job', comment.act.jobId, '--from-review', comment.act.actId],
    });
    expect({ exit: listed.exit, stderr: listed.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(listed.stdout)).toEqual({
      jobId: expect.any(String),
      acts: [expectedAct],
      ingested: [],
      asked: 0,
    });
    expect({ exit: imported.exit, stderr: imported.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(imported.stdout)).toMatchObject({ comment: 'comments[0]', corrections: 0 });
    expectOrdinaryComment(root, comment);
    expect(direct).toEqual({ jobId: expect.any(String), acts: [] });
  } finally {
    for (const host of hosts) host.stop();
    await batch.stop();
  }
}

export async function jobActsRefusesMismatchedBinding() {
  const { root } = retirementProject();
  const batch = await startBatch(root, join(root, 'mismatched-open-trace'));
  try {
    expect(readWriterBinding(root)).toBeNull();
    const projectBytes = readFileSync(join(root, 'project.json'));
    const rows = candidateBatchPaths(storage(root)).flatMap(candidateOptionPaths);
    expect(rows).toHaveLength(2);
    const binding = candidateHostBinding(rows[0]!)!;
    const hostFile = join(rows[0]!, 'host.json');
    const savedHost = readFileSync(hostFile);
    let mismatched = randomUUID();
    while (mismatched === binding.jobId) mismatched = randomUUID();
    writePrivateJson(hostFile, { ...binding, jobId: mismatched });

    const refused = await runCli(root, ['job', 'acts', '.', '--json']);
    expect(refused.exit).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toMatch(/^JOB_HOST_ATTACH_REFUSED: scratch\/candidates:/);
    expect(refused.stderr).not.toContain('JOB_PUBLISH_PENDING');
    expect(refused.stderr).toContain('candidate close');
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBytes);

    const mapped = candidateAttachFailure(
      Object.assign(Error('private producer text'), { code: 'JOB_HOST_ATTACH_REFUSED', reason: 'private-reason', phase: 'private-phase' }),
      'synthetic-project',
    );
    expect(mapped?.code).toBe('JOB_HOST_ATTACH_REFUSED');
    expect(mapped?.message).not.toContain('private producer text');
    expect(mapped?.message).not.toContain('private-reason');
    expect(mapped?.message).not.toContain('private-phase');
    expect(candidateAttachFailure(
      Object.assign(Error('private producer text'), { code: 'JOB_HOST_REUSE_MISMATCH' }),
      'synthetic-project',
    )).toBeUndefined();

    writeFileSync(hostFile, savedHost, { mode: 0o600 });
    expect(await runCli(root, closeArgs(root))).toEqual({ exit: 0, stdout: '', stderr: '' });
  } finally {
    await batch.stop();
  }
}
