import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_BINDING_FILE, readAcknowledgedPublication } from '../src/job-outbox.ts';
import { reviewActFindings } from '../src/review-act.ts';
import { Refusal, USAGE_EXIT } from '../src/refusal.ts';
import { readVersions } from '../src/review.ts';
import { nextProject } from '../src/next.ts';
import { selectSignoffTarget } from '../src/signoff-target.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { seedStoredSignoffAct, seedStoredVersionSignoff, selectHistoricalSignoffTarget } from './historical-review-fixture.ts';
import { seedRetainedReviewPackage, seedRetainedRigVersion } from './numbered-seed.ts';
import { plantLegacyReopen } from './fixtures.ts';
import { copyWithRunningCreatePin } from './copied-create-pin.ts';
import { dispatchCli } from './dispatch-cli.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { registerCleanup, temporary, projectAt, putProject, historicalAdvance, published, command, seedStoredPackageSignoff } from './helpers/review-act.ts';

registerCleanup();

test('#888 signoff rig-review and handoff require acceptance of the latest live rig', async () => {
  const root = temporary('create-latest-rig-');
  const checkpoint = join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review');
  copyWithRunningCreatePin(checkpoint, root);
  // Start from the retained earlier approvals and produce both rig entries with rig-version.
  const prefix = projectAt(root);
  const provenance = (prefix.versions as JsonObject[])[0]!.provenance as JsonObject;
  prefix.stage = 'rigging';
  prefix.advances = (prefix.advances as JsonObject[]).filter(move => move.stage !== 'rig-review');
  prefix.versions = [];
  putProject(root, prefix);
  for (const path of ['outputs', 'evidence/v1', 'derived/review']) rmSync(join(root, path), { recursive: true, force: true });

  const source = join(root, 'build-input');
  mkdirSync(source);
  cpSync(join(root, 'derived/drafts/chain/input'), join(source, 'parts'), { recursive: true });
  const put = (path: string, value: object): void => writeFileSync(join(source, path), JSON.stringify(value));
  cpSync(join(checkpoint, 'outputs/v1/out/rig'), join(source, 'rig'), { recursive: true });
  cpSync(join(checkpoint, String((provenance.config as JsonObject).path)), join(source, 'config.json'));
  cpSync(join(checkpoint, 'evidence/v1/interview-requirements.json'), join(source, 'interview-requirements.json'));
  put('citations.json', provenance.sections as JsonObject);
  put('adapter.json', []);
  put('toolchain.json', { lockfileVersion: 3, packages: Object.fromEntries(['@rig-c/parts', '@rig-c/core'].map(name => [`node_modules/${name}`, {
    version: JSON.parse(readFileSync(join(import.meta.dir, '../node_modules', name, 'package.json'), 'utf8')).version,
  }])) });

  testClock.set(EXAMPLE_NOW);
  const cli = (dir: string, args: string[]) => {
    const file = join(dir, 'project.json');
    const before = readFileSync(file);
    const { code: exit, stdout, stderr } = dispatchCli(args, dir);
    return { exit, stdout, stderr, before, after: readFileSync(file) };
  };
  const success = (dir: string, args: string[]) => {
    const result = cli(dir, args);
    expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
    return result;
  };
  const produce = (dir: string, n: number) => {
    testClock.set(testClock.now() + 1000);
    const core = join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs');
    const runCore = (args: string[]) => {
      const result = Bun.spawnSync([process.execPath, core, ...args], { cwd: join(dir, 'build-input'),
        env: { ...process.env, SOURCE_DATE_EPOCH: String(Math.trunc(testClock.now() / 1000)) }, stdout: 'pipe', stderr: 'pipe', timeout: 30_000 });
      expect({ exit: result.exitCode, stderr: result.stderr.toString() }).toEqual({ exit: 0, stderr: '' });
    };
    runCore(['build', '--rig', 'rig/rig.json', '--motion', 'rig/motion.json', '--out', `build-${n}`, '--profile', 'rig-play',
      '--pack', '--page-edges', 'free', '--pack-shape', 'polygon', '--report', `compile-${n}.json`]);
    runCore(['render', '--candidate', `build-${n}`, '--out', `idle-${n}`, '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core']);
  };
  const register = (dir: string, n: number) => {
    const inputs = { parts: 'parts', rig: 'rig', build: `build-${n}`, idle: `idle-${n}`, config: 'config.json', 'path-adapter': 'adapter.json',
      'compile-report': `compile-${n}.json`, 'toolchain-lock': 'toolchain.json', citations: 'citations.json', 'run-record': `build-${n}/run.json`, 'at-source': `build-${n}/run.json` };
    expect(seedRetainedRigVersion([String(n), dir, ...Object.entries(inputs).flatMap(([flag, file]) => [`--${flag}`, `build-input/${file}`]),
      '--at-pointer', '/finished_at', '--by', 'registrant'], testClock.now()).exit).toBe(0);
  };
  const accept = async (dir: string, n: number) => {
    // The retained two-subject publication records a verdict without folding a signature into it.
    const view = await published('3-rig-review', 1, 'owner', 'Approve the synthetic rig.', 'approved', 1, true, { root: dir, rigVersion: n });
    expect(await command(dir, view.act.actId, n)).toMatchObject({ exit: 0, stderr: '' });
    view.host.stop();
    rmSync(join(dir, JOB_BINDING_FILE));
    testClock.set(testClock.now() + 1000);
  };
  const signCliArgs = (dir: string, n?: number) => ['signoff', 'rig-review', dir, '--by', 'user', '--verbatim-file', join(dir, 'evidence/approval.txt'),
    ...(n === undefined ? [] : ['--version', String(n)])];
  const checkRefused = (result: ReturnType<typeof cli>, code: string) => {
    expect(result.exit).toBe(1);
    expect(result.stderr).toStartWith(`rig-create: ${code}:`);
    expect(result.after.equals(result.before)).toBe(true);
  };
  const checkBlocked = (result: ReturnType<typeof cli>) => {
    checkRefused(result, 'RIG_VERSION_UNACCEPTED');
    expect(result.stderr).toContain('rig v2');
  };
  const expectTargetRefused = (dir: string, code: string, n?: number) => {
    const before = readFileSync(join(dir, 'project.json'));
    let thrown: unknown;
    try {
      selectHistoricalSignoffTarget(dir, projectAt(dir), 'rig-review', n === undefined ? undefined : String(n), testClock.now());
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Refusal);
    expect((thrown as Refusal).code).toBe(code);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    return (thrown as Refusal).message;
  };

  produce(root, 1);
  register(root, 1);
  historicalAdvance(root, 'rig-review');
  expect(cli(root, signCliArgs(root)).exit).toBe(USAGE_EXIT);
  expectTargetRefused(root, 'SIGNOFF_TARGET_STALE');
  await accept(root, 1);
  expect((projectAt(root).signoffs as JsonObject[]).some(s => s.stage === 'rig-review')).toBe(false);
  produce(root, 2);
  const signed = temporary('create-latest-rig-signed-before-v2-');
  cpSync(root, signed, { recursive: true });
  seedStoredVersionSignoff(signed, 'rig-review', 1, {
    by: 'user',
    at: testClock.now(),
    verbatim: readFileSync(join(signed, 'evidence/approval.txt'), 'utf8'),
  });
  register(signed, 2);
  register(root, 2);
  expect(readVersions(projectAt(root)).rigs).toMatchObject([
    { n: 1, live: true, accepted: { verdict: 0 } },
    { n: 2, live: true, accepted: null },
  ]);
  const staleMessage = expectTargetRefused(root, 'RIG_VERSION_UNACCEPTED');
  expect(staleMessage).toContain('rig v2');
  expectTargetRefused(root, 'RIG_VERSION_UNACCEPTED', 1);
  checkBlocked(cli(root, ['handoff', root]));

  // #981: advance no longer waits for an acceptance; handoff still binds the accepted latest rig (#984/#985).
  success(signed, ['advance', 'direction', signed]);
  checkBlocked(cli(signed, ['handoff', signed]));

  await accept(root, 2);
  seedStoredVersionSignoff(root, 'rig-review', 2, {
    by: 'user',
    at: testClock.now(),
    verbatim: readFileSync(join(root, 'evidence/approval.txt'), 'utf8'),
  });
  expect((projectAt(root).signoffs as JsonObject[]).find(s => s.stage === 'rig-review')).toMatchObject({ target: { version: 2 } });
  success(root, ['advance', 'direction', root]);
  const handoff = success(root, ['handoff', '--json', root]);
  expect(JSON.parse(handoff.stdout).rig_version).toBe(2);
  expect(handoff.after.equals(handoff.before)).toBe(true);
}, 180_000);

async function preparePublishedRigSignoff(view: Awaited<ReturnType<typeof published>>) {
  const { root, host, publication } = view;
  const signed = seedStoredPackageSignoff(host, String(publication.publicationId), 'Sign the displayed synthetic rig.');
  testClock.set(Math.max(testClock.now(), Date.parse(signed.at)));
  // Finalize against the displayed record now; ingest only after its verdict is recorded.
  return async () => {
    const exported = host.session.readActExport(signed.actId, false).toString('utf8');
    const row = seedStoredSignoffAct(root, 'rig-review', exported, { now: testClock.now() });
    return { stdout: JSON.stringify(row), stderr: '', exit: 0 };
  };
}

/** Keep a real v1 Review receipt and signature through reopen; seed only the new synthetic build declaration. */
async function reopenedRig(legacySubjects = false) {
  const first = await published('3-rig-review', 1, 'owner', 'Approve the first synthetic rig.', 'approved', 1, true);
  const seed = structuredClone((projectAt(first.root).versions as JsonObject[])[0]!);
  const signFirst = await preparePublishedRigSignoff(first);
  expect(await command(first.root, first.act.actId)).toMatchObject({ exit: 0, stderr: '' });
  expect(await signFirst()).toMatchObject({ exit: 0, stderr: '' });
  const history = projectAt(first.root);
  expect(reviewActFindings(history)).toEqual([]);
  testClock.set(testClock.now() + 1);
  plantLegacyReopen(first.root, 'rig-review', { by: 'user', wordsFile: join(first.root, 'evidence/approval.txt') });
  const reopened = projectAt(first.root);
  const lapseCodes = checkProject(first.root).warnings.map(f => f.code);
  expect(lapseCodes).toContain('REOPEN_SIGNOFF_LAPSED');
  expect(lapseCodes).toContain('REOPEN_VERDICT_LAPSED');
  expect(reopened.signoffs).toEqual(history.signoffs);
  expect(reopened.review_acts).toEqual(history.review_acts);
  // Like the chain fixture's declared build seed, reuse frozen synthetic producer bytes.
  // This tests review/signoff, not the separate frozen-rig registration contract.
  testClock.set(testClock.now() + 1);
  const second: JsonObject = { ...seed, n: 2, at: testClock.iso(), changed: 'Synthetic build after reopening rig-review.', verdicts: [] };
  delete second.review_package;
  reopened.versions = [...reopened.versions as JsonObject[], second];
  putProject(first.root, reopened);
  const config = (second.provenance as JsonObject).config as JsonObject;
  const from = (seed.review_package as JsonObject).from as string;
  expect(seedRetainedReviewPackage(['2', first.root, '--config', String(config.path), '--from', from]).exit).toBe(0);
  const current = await published('3-rig-review', 1, 'owner', 'Approve the replacement synthetic rig.', 'approved', 1, legacySubjects,
    { root: first.root, rigVersion: 2 });
  expect(current.act.source.selector).toEqual({ kind: 'rig', version: 2 });
  expect(Date.parse(String((projectAt(first.root).versions as JsonObject[])[1]!.at)))
    .toBeGreaterThan(Date.parse(String((reopened.reopens as JsonObject[]).at(-1)!.at)));
  return { ...current, history };
}

for (const separate of [false, true]) test(`#578 reopened v2 ${separate ? 'separate signoff' : 'one-subject folded approval'} preserves v1 ledger and signs the current rig`, async () => {
  const view = await reopenedRig(separate);
  const { root, act, history } = view;
  const before = projectAt(root);
  const subjects = readAcknowledgedPublication(root, act.jobId, act.publicationId)!.subjects;
  expect(subjects).toEqual(separate
    ? [{ kind: 'review-verdict', stage: 'rig-review' }, { kind: 'signoff', stage: 'rig-review' }]
    : [{ kind: 'review-verdict', stage: 'rig-review' }]);
  const signSecond = separate ? await preparePublishedRigSignoff(view) : null;
  expect(await command(root, act.actId, 2)).toMatchObject({ exit: 0, stderr: '' });
  if (signSecond) {
    expect(projectAt(root).signoffs).toEqual(before.signoffs);
    expect(await signSecond()).toMatchObject({ exit: 0, stderr: '' });
  }
  const saved = projectAt(root);
  expect((saved.versions as JsonObject[])[0]).toEqual((history.versions as JsonObject[])[0]);
  expect((saved.signoffs as JsonObject[]).slice(0, -1)).toEqual(history.signoffs as JsonObject[]);
  expect((saved.review_acts as JsonObject[]).slice(0, (history.review_acts as JsonObject[]).length)).toEqual(history.review_acts as JsonObject[]);
  expect((saved.signoffs as JsonObject[]).at(-1)).toMatchObject({ stage: 'rig-review', target: {
    version: 2, verdict: 'versions[1].verdicts[0]', review_package: { path: 'versions[1].review_package' },
  } });
  expect((saved.versions as JsonObject[])[1]!.verdicts).toEqual([expect.objectContaining({ review: 'rig-review', verdict: 'accepted' })]);
  expect(reviewActFindings(saved)).toEqual([]);
  expect(checkProject(root).refusals.map(f => f.code)).toEqual([]);
  const next = nextProject(root, testClock.now());
  expect(next.moves.some(move => move.command?.startsWith('rig-create advance motion '))).toBe(true);
  expect(next.moves.some(move => move.review_act?.stage === 'rig-review' && move.review_act.kind === 'signoff')).toBe(false);
  const bytes = readFileSync(join(root, 'project.json'));
  expect(await command(root, act.actId, 2)).toMatchObject({ exit: 0, stderr: '' });
  expect(readFileSync(join(root, 'project.json'))).toEqual(bytes);
}, 15_000);

test('#578 tampered reopened v2 package refuses folded approval before writing verdict or signature', async () => {
  const { root, act } = await reopenedRig();
  const before = readFileSync(join(root, 'project.json'));
  writeFileSync(join(root, 'derived/review/v2/out/rig/rig.json'), '{}\n');
  expect(checkProject(root).refusals.map(f => [f.code, f.path])).toContainEqual(['REVIEW_PACKAGE_CHANGED', 'versions[v2].review_package']);
  const result = await command(root, act.actId, 2);
  expect(result.exit).toBe(1);
  expect(result.stderr).toContain('REVIEW_ACT_SOURCE_STALE:');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
}, 15_000);

test('#578 signoff target isolates an older package finding and still refuses a target package finding', async () => {
  const { root } = await reopenedRig(true);
  const candidate = projectAt(root);
  const versions = candidate.versions as JsonObject[];
  versions[1]!.verdicts = [{ review: 'rig-review', verdict: 'accepted', by: 'user', at: testClock.iso(), verbatim: 'Synthetic target approval.' }];
  // Call target selection directly: full writers also validate unrelated history as their own gate.
  // Alter a retained package file, not the version record hashed by the v1 act ledger.
  writeFileSync(join(root, 'derived/review/v1/out/rig/rig.json'), '{}\n');
  const before = readFileSync(join(root, 'project.json'));
  expect(checkProject(root, candidate).refusals.map(f => [f.code, f.path]))
    .toContainEqual(['REVIEW_PACKAGE_CHANGED', 'versions[v1].review_package']);
  expect(selectSignoffTarget(root, candidate, 'rig-review', '2')).toMatchObject({ version: 2, verdict: 'versions[1].verdicts[0]' });
  expect(selectSignoffTarget(root, candidate, 'rig-review')).toMatchObject({ version: 2 });
  writeFileSync(join(root, 'derived/review/v2/out/rig/rig.json'), '{}\n');
  expect(checkProject(root, candidate).refusals.map(f => [f.code, f.path]))
    .toContainEqual(['REVIEW_PACKAGE_CHANGED', 'versions[v2].review_package']);
  expect(() => selectSignoffTarget(root, candidate, 'rig-review', '2'))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_TARGET_STALE' }));
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
}, 15_000);
