import { afterEach, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { jobHostStateRoot, jobPrivateRoot, pendingPublications, readWriterBinding } from '../src/job-outbox.ts';
import { testClock } from './clock.ts';
import { cli, createRefreshFixture } from './job-refresh-fixture.ts';
import { registerPartsVerdicts, registerPartsRetouch } from './job-refresh-parts.ts';
import { registerMeshPreviews } from './job-refresh-mesh.ts';
import { registerDirectionSignoff } from './job-refresh-direction.ts';
import { registerRigVerdicts } from './job-refresh-rig.ts';

const fixture = createRefreshFixture();
const { roots, legacyPackageHosts, opened } = fixture;

afterEach(async () => {
  for (const host of legacyPackageHosts) host.stop();
  legacyPackageHosts.clear();
  for (const { proc, root } of opened.splice(0)) {
    if (readWriterBinding(root) && pendingPublications(root).length === 0) {
      await cli(root, ['job', 'close', root]);
    }
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
  for (const root of roots.splice(0)) {
    rmSync(jobPrivateRoot(root), { recursive: true, force: true });
    rmSync(jobHostStateRoot(root), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
  testClock.reset();
});

registerPartsVerdicts(test, fixture);
registerMeshPreviews(test, fixture);
registerPartsRetouch(test, fixture);
registerDirectionSignoff(test, fixture);
registerRigVerdicts(test, fixture);
