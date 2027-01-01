/**
 * `job open` publishes the record's current draft and asks its declared subjects (#352).
 * The cycle tests go through the shipped CLI: no in-process host and no agent credential.
 * The person is the owner page, so its acts go over the host's HTTP UI routes.
 */
import { afterEach } from 'bun:test';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { jobHostStateRoot, jobPrivateRoot, readWriterBinding } from '../src/job-outbox.ts';
import { cli, createJobOpenFixture } from './job-open-ask-fixture.ts';
import { registerHostDiagnostics, registerHostRecovery } from './job-open-ask-hosts.ts';
import { registerOutboxTests } from './job-open-ask-outbox.ts';
import { registerRigTests } from './job-open-ask-rig.ts';
import { registerDraftTests } from './job-open-ask-draft.ts';
import { registerRetainedPublicationTests } from './job-open-ask-retained.ts';
import { registerReopenTests } from './job-open-ask-reopen.ts';

const fixture = createJobOpenFixture();
const { roots, opened } = fixture;

registerHostDiagnostics(fixture);

afterEach(async () => {
  for (const { proc, root } of opened.splice(0)) {
    if (readWriterBinding(root)) await cli(root, ['job', 'close', root]);
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
  for (const root of roots.splice(0)) {
    rmSync(jobPrivateRoot(root), { recursive: true, force: true });
    const state = jobHostStateRoot(root);
    rmSync(state, { recursive: true, force: true });
    // These uniquely keyed siblings were preserved by this test's same-path redo.
    if (existsSync(dirname(state))) for (const name of readdirSync(dirname(state))) {
      if (name.startsWith(`${basename(state)}.replaced-`)) rmSync(join(dirname(state), name), { recursive: true, force: true });
    }
    rmSync(root, { recursive: true, force: true });
  }
});

registerHostRecovery(fixture);
registerOutboxTests(fixture);
registerRigTests(fixture);
registerDraftTests(fixture);
registerRetainedPublicationTests(fixture);
registerReopenTests(fixture);
