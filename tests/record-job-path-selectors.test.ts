import { afterEach, expect, test } from 'bun:test';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readWriterBinding } from '../src/job-outbox.ts';
import { fixture, retainSignoffs, obj, arr } from './fixtures.ts';
import { roots, cleanupJobs, read, synthetic, unchanged, registerReask } from './record-job-path-fixture.ts';

afterEach(cleanupJobs);

test('exclusive record selectors and missing pending question refuse before host writes', async () => {
  const root = synthetic('rigging-interview');
  for (const flags of [['--plan', '--question', 'motion'], ['--question', 'motion', '--draft', 'example'], ['--plan', '--rig', '1']]) {
    await unchanged(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...flags], 'JOB_BINDING_INVALID');
  }
  await unchanged(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'absent'], 'JOB_RECORD_SUBJECT_INVALID',
    [/project\.json\.interview/, /rig-create interview --check .* --json/], ['rig-create interview-options']);
  expect(readWriterBinding(root)).toBeNull();
}, 20_000);

test.each([
  ['rigging-interview', 'publish', [/rig-create interview-options motion .* --file/, /rig-create job open .* --question motion/]],
  ['parts', 'wait', [/rig-create interview --check .* --json/, /complete the current stage/]],
  ['rig-review', 'chat', [/rig-create interview --check .* --json/]],
  ['post-interview', 'chat', [/rig-create interview --check .* --json/]],
] as const)('#974 job open names the remedy at %s', async (stage, route, remedies) => {
  const root = synthetic(stage === 'rig-review' ? 'post-interview' : stage);
  const project = read(root);
  if (stage === 'rig-review') {
    project.stage = stage;
    retainSignoffs(project, signature => signature.stage !== stage);
    project.advances = arr(project.advances).filter(value => obj(value).stage !== 'post-interview');
    arr(project.versions).map(obj).find(version => version.n === 2)!.verdicts = [];
    writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  }
  // Exercise the reader's stage-mismatch refusal for an actually registered set.
  if (stage === 'post-interview') await registerReask(root, 'motion', 'wrong-stage-motion');
  const args = ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'motion'];
  const path = /project\.json\.interview\.waypoints\[motion\]\.pending_options/;
  const chat = route === 'chat' ? [
    /Review publication is not available/,
    /rig-create interview-options motion .* --file/,
    /rig-create interview-answer motion .* --set .* --sha256 .* --by .* --pick .* --owner-chat .* --said-at .* --relayed-by/,
    /re-sign .*rig-create next/,
  ] : [];
  const excluded = route === 'publish' ? ['--owner-chat'] : ['rig-create job open'];
  if (route === 'wait') excluded.push('rig-create interview-options', 'rig-create interview-answer');
  await unchanged(root, args, 'JOB_RECORD_SUBJECT_INVALID', [path, ...remedies, ...chat], excluded);
  expect(readWriterBinding(root)).toBeNull();
}, 15_000);

test.each([true, false])('#969 post answer remedy with a live direction bounce = %s', async bounced => {
  const root = realpathSync(fixture(project => {
    project.stage = 'direction-review';
    retainSignoffs(project, signature => signature.stage !== 'direction-review');
    project.advances = arr(project.advances).filter(value => obj(value).stage !== 'accepted');
    if (bounced) project.versions = arr(project.versions).filter(value => obj(value).n !== 4);
  }, 'example-numbered/example-project.json'));
  roots.push(root);
  const path = /project\.json\.interview\.post\.items\[camera_depth\]\.pending_options/;
  const remedies = bounced ? [
    /rig-create interview-options camera_depth .* --file/,
    /rig-create job open .* --question camera_depth.*rig-create interview-answer camera_depth .* --owner-chat .*rig-create amend post-interview .* --kind interview-answer --target camera_depth/,
    /replan .* re-sign post-interview/,
  ] : [/rig-create interview --check .* --json/, /rig-create interview-answer camera_depth .* --owner-chat/];
  await unchanged(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'camera_depth'],
    'JOB_RECORD_SUBJECT_INVALID', [path, ...remedies], bounced ? ['--from-review'] : ['rig-create job open', 'rig-create amend']);
  expect(readWriterBinding(root)).toBeNull();
}, 15_000);

test.each(['../motion', 'rigging/../../motion'])('#1699 refuses traversal in a question binding (%s)', async question => {
  const root = synthetic('rigging-interview');
  await unchanged(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', question],
    'JOB_RECORD_SUBJECT_INVALID');
  expect(readWriterBinding(root)).toBeNull();
}, 20_000);
