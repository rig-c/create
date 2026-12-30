import { afterEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeCreateJob } from '../src/job-host.ts';
import { JOB_BINDING_FILE, writePrivateJson } from '../src/job-outbox.ts';
import { cleanupJobs, setupProject, openLegacyBoundHost, storedJobActive } from './job-close-retirement-fixture.ts';

afterEach(cleanupJobs);

test.each(['jobId', 'listenerIncarnation'] as const)('#1706 close refuses a stale %s and retains the stopped job', async field => {
  const { root } = setupProject();
  const { host, binding } = await openLegacyBoundHost(root);
  host.stop();
  const bindingPath = join(root, JOB_BINDING_FILE);
  const descriptor = join(binding.identity.stateDir, 'job-ui', `${binding.jobId}.json`);
  writePrivateJson(bindingPath, { ...binding, [field]: randomUUID() }, true);
  const paths = [join(root, 'project.json'), bindingPath, descriptor];
  const snapshot = () => paths.map(path => readFileSync(path));
  const before = snapshot();
  await expect(closeCreateJob(root)).rejects.toMatchObject({ code: 'JOB_HOST_REUSE_MISMATCH' });
  expect(snapshot()).toEqual(before);
  expect(storedJobActive(binding.identity.stateDir, binding.jobId)).toBe(1);
});
