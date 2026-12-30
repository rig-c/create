import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_BINDING_FILE, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { reviewActFindings } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { startHistoricalVerdictWorker } from './review-host-fixture.ts';
import { registerCleanup, temporary, projectAt, putProject, reviewVerdictReceipts, published, command } from './helpers/review-act.ts';

registerCleanup();

test('writer fetches through the grant with relocated Review state never supplied or accessed', async () => {
  const { root, act, hidden } = await published();
  const binding = readFileSync(join(root, JOB_BINDING_FILE), 'utf8');
  expect(binding).not.toContain(hidden);
  const result = await command(root, act.actId, 1, true);
  expect(result.stderr).toBe(''); expect(result.exit).toBe(0);
  expect(reviewActFindings(projectAt(root))).toEqual([]);
});

test('unsupported fetched schemas and enumerator refuse at the CLI before any record mutation', async () => {
  const { root, act, host } = await published();
  let planted: 'act' | 'enumerator' = 'act';
  const proxy = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    const response = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${act.jobId}/api`, request));
    const value = await response.json() as { schema: string; source: { parts: { enumeratorVersion: string } }; value: JsonObject };
    // This control exercises the legacy decoder's named unsupported-enumerator refusal.
    value.schema = 'rig-review/act@3';
    value.value = { stage: 'rig-review', verdict: 'approved', words: 'Synthetic approval' };
    if (planted === 'act') value.schema = 'rig-review/act@1';
    if (planted === 'enumerator') value.source.parts.enumeratorVersion = '4.0.0';
    return Response.json(value);

  } });
  try {
    const binding = readWriterBinding(root)!;
    binding.origin = `http://127.0.0.1:${proxy.port}`;
    writePrivateJson(join(root, JOB_BINDING_FILE), binding, true);
    const project = projectAt(root);
    (project.review_job as JsonObject).origin = binding.origin;
    putProject(root, project);
    const before = readFileSync(join(root, 'project.json'));
    const controls = { act: 'REVIEW_ACT_SCHEMA_UNSUPPORTED', enumerator: 'REVIEW_PARTS_ENUMERATOR_UNSUPPORTED' } as const;
    for (const [kind, code] of Object.entries(controls)) {
      planted = kind as typeof planted;
      const result = await command(root, act.actId);
      expect(result.exit).toBe(1); expect(result.stderr).toContain(`${code}:`);
      expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    }
  } finally { proxy.stop(true); }
});

test('a new act on a changed explicit source refuses before its first write', async () => {
  const { root, act } = await published();
  const before = readFileSync(join(root, 'project.json'));
  writeFileSync(join(root, act.source.parts!.manifest.path), '{}\n');
  testClock.set(Date.parse(act.at) - 1000);
  const futureResult = await command(root, act.actId);
  expect(futureResult.exit).toBe(1); expect(futureResult.stderr).toContain('REVIEW_ACT_INVALID:');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  testClock.set(Date.parse(act.at));
  const result = await command(root, act.actId);
  expect(result.exit).toBe(1); expect(result.stderr).toContain('REVIEW_ACT_SOURCE_STALE:');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
});

test('concurrent consumers keep one verdict and retry reports the same receipt', async () => {
  const { root, act } = await published();
  const consume = () => command(root, act.actId, 1, false, ['--json'], undefined, undefined, true);
  const results = await Promise.all([consume(), consume()]);
  expect(results.some(result => result.exit === 0)).toBe(true);
  for (const result of results) if (result.exit) expect(result.stderr).toContain('JOB_WRITE_BUSY:');
  const before = readFileSync(join(root, 'project.json'));
  expect((await command(root, act.actId)).exit).toBe(0);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  expect(reviewVerdictReceipts(projectAt(root)).length).toBe(1);
});

test('historical verdict worker returns stderr from a successful writer call without leaking it to replay', async () => {
  const { root, act } = await published();
  const preload = join(temporary('create-act-worker-probe-'), 'stderr-probe.ts');
  const warning = 'WARN SYNTHETIC_WORKER_PROBE: verdict fetch began.\n';
  writeFileSync(preload, `
    const spawnSync = Bun.spawnSync;
    let printed = false;
    Bun.spawnSync = (argv, options) => {
      if (!printed && Array.isArray(argv) && argv.some(arg => arg.endsWith('/review-act-runtime.ts'))) {
        printed = true;
        process.stderr.write(${JSON.stringify(warning)});
      }
      return spawnSync(argv, options);
    };
  `);
  const worker = startHistoricalVerdictWorker(preload);
  try {
    const request = { root, actId: act.actId, version: 1, now: testClock.now(), flags: ['--json'] };
    const first = await worker.run(request);
    expect({ exit: first.exit, stderr: first.stderr }).toEqual({ exit: 0, stderr: warning });
    expect(JSON.parse(first.stdout)).toHaveProperty('verdict');
    const replay = await worker.run(request);
    expect({ exit: replay.exit, stderr: replay.stderr }).toEqual({ exit: 0, stderr: '' });
  } finally {
    await worker.stop();
  }
});
