import { expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type Finding } from '../src/check.ts';
import { objects } from '../src/direction.ts';
import { jobHash, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { assertReviewActSource, decodeReviewAct, fetchReviewAct, reviewActTransport } from '../src/review-act.ts';
import { USAGE_EXIT } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { advanceCommand, checkProject, testClock } from './clock.ts';
import { seedStoredSignoffAct } from './historical-review-fixture.ts';
import { clockedCli } from './helpers.ts';
import { copyWithRunningPins } from './copied-create-pin.ts';
import { retainRigPublicationGeneration } from './publication-generation-fixture.ts';
import { EXAMPLE_REOPEN_AT } from '../scripts/example-time.ts';
import { registerCleanup, temporary, projectAt, putProject, reviewVerdictReceipts, published, command, seedStoredPackageSignoff, fetchAdapter } from './helpers/review-act.ts';

registerCleanup();

test('g2 publication verdict and signoff ingest through the writers and check', async () => {
  const { root, act, publication, host } = await published('3-rig-review', 1, 'owner', 'Approved.', 'approved', 2, true);
  expect(act.source.package).toEqual({ id: 'create-v1', revision: 'v1-g2' });
  const signed = seedStoredPackageSignoff(host, String(publication.publicationId), 'Sign this rig.');
  testClock.set(Math.max(testClock.now(), Date.parse(signed.at)));
  const verdict = await command(root, act.actId);
  expect(verdict.stderr).toBe(''); expect(verdict.exit).toBe(0);
  const child = Bun.spawn([process.execPath, ...clockedCli(), 'signoff', 'rig-review', root, '--from-review', signed.actId], { stdout: 'pipe', stderr: 'pipe' });
  const [stderr, exit] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  expect(exit).toBe(USAGE_EXIT);
  expect(stderr).toContain('SIGNOFF_FROM_REVIEW_REMOVED:');
  seedStoredSignoffAct(root, 'rig-review', host.session.readActExport(signed.actId, false).toString('utf8'), { now: testClock.now() });
  expect(advanceCommand(['direction', root]).exit).toBe(0);
  const checked = checkProject(root, projectAt(root));
  expect(checked.refusals.map(f => ({ code: f.code, path: f.path }))).toEqual([
    { code: 'INTERVIEW_INCOMPLETE', path: 'interview.post.items[camera_depth].guide' },
    { code: 'INTERVIEW_INCOMPLETE', path: 'interview.post.items[post_timing].guide' },
    { code: 'INTERVIEW_INCOMPLETE', path: 'interview.post.items[post_composition].guide' },
  ]);
});

test('g2 publication still refuses a mismatched package identity without writing', async () => {
  const { root, act } = await published('3-rig-review', 1, 'owner', 'Approved.', 'approved', 2);
  const changed = structuredClone(act);
  ((changed.source as unknown as JsonObject).package as JsonObject).revision = 'v1-unpublished';
  const server = fetchAdapter(root, act, JSON.stringify(changed), readFileSync(join(root, 'evidence/setup.png')));
  try {
    const before = readFileSync(join(root, 'project.json'));
    const result = await command(root, act.actId);
    expect(result.exit).toBe(1); expect(result.stderr).toContain('REVIEW_ACT_SOURCE_STALE:');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  } finally { server.stop(true); }
});


test('a retained g1 identity still selects its exact manifest when g2 exists', async () => {
  const { root, act } = await published('3-rig-review', 1, 'owner', 'Approved.', 'approved', 2);
  const previous = { ...act, source: { ...act.source, package: { id: 'create-v1', revision: 'v1' } } };
  expect(() => assertReviewActSource(root, projectAt(root), decodeReviewAct(JSON.stringify(previous)))).not.toThrow();
});

test('a historical rig with config_lost and a retained g2 still checks and ingests the stored verdict', async () => {
  const root = temporary('create-act-config-lost-');
  copyWithRunningPins(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), root);
  testClock.set(EXAMPLE_REOPEN_AT);
  const project = projectAt(root);
  const version = objects(project.versions)[0]!;
  const loss = { note: 'The synthetic build config did not survive.', source: 'Synthetic archive inventory.' };
  version.pre_interview = true;
  version.original_n = 'archive-1';
  version.original_verdicts = [];
  version.config_lost = loss;
  version.provenance = null;
  delete version.built_with;
  const reviewPackage = version.review_package as JsonObject;
  delete reviewPackage.config;
  reviewPackage.files = objects(reviewPackage.files).filter(file => file.path !== 'config.json');
  rmSync(join(root, 'evidence/v1/config.json'));
  rmSync(join(root, 'derived/review/v1/config.json'));
  putProject(root, project);
  const diagnostics = (candidate?: JsonObject) => {
    const checked = checkProject(root, candidate);
    const findings = (rows: Finding[]) => rows.map(({ code, path }) => ({ code, path }));
    return { stage: checked.effective_stage, refusals: findings(checked.refusals), warnings: findings(checked.warnings) };
  };
  const expected = { stage: 'rigging', refusals: [], warnings: [] };
  expect(diagnostics()).toEqual(expected);
  const generation = retainRigPublicationGeneration(root, project, testClock.now());
  expect(diagnostics()).toEqual(expected);
  const malformed = structuredClone(project);
  objects(malformed.versions)[0]!.config_lost = { ...loss, source: '' };
  expect(diagnostics(malformed)).toEqual({ ...expected,
    refusals: [{ code: 'PRE_INTERVIEW_CONFIG_LOST_MALFORMED', path: 'versions[v1].config_lost' }],
  });

  const words = 'Keep the historical rig for comparison and revise the motion in the next build.';
  const { act } = await published('3-rig-review', 1, 'owner', words, 'changes-requested', 1, false, { root, rigVersion: 1 });
  expect(act.source.package).toEqual({ id: 'create-v1', revision: 'v1-g2' });
  const binding = readWriterBinding(root)!;
  const { bytes } = await fetchReviewAct(reviewActTransport(root, act.actId));
  expect(readAcknowledgedPublication(root, binding.jobId, act.publicationId)?.result.path).toBe(generation.manifest.path);
  const result = await command(root, act.actId);
  expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
  const recorded = projectAt(root);
  expect(reviewVerdictReceipts(recorded)).toContainEqual(expect.objectContaining({ actId: act.actId, bytes, sha256: jobHash(bytes) }));
  expect(objects(recorded.versions)[0]).toMatchObject({
    config_lost: loss, publication_generations: [generation],
    verdicts: [expect.objectContaining({ review: 'rig-review', verdict: 'bounced', verbatim: `[general]\n${words}` })],
  });
  for (const file of [generation.supersedes, generation.manifest]) {
    expect(jobHash(readFileSync(join(root, file.path)))).toBe(file.sha256);
  }
  expect(diagnostics()).toEqual({ ...expected,
    warnings: [{ code: 'FEEDBACK_OPEN', path: 'versions[v1].verdicts[0]' }],
  });
}, 20_000);
