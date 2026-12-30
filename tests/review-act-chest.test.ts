import { expect, test } from 'bun:test';
import { cpSync, linkSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { jobHash, JOB_BINDING_FILE, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { reviewActFindings } from '../src/review-act.ts';
import { pendingMeshDeltaRevision } from '../src/corrections.ts';
import { formatNext, nextProject } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { seedRetainedReviewPackage } from './numbered-seed.ts';
import { registerCleanup, legacyMeshCutoff, historicalMeshAt, temporary, projectAt, putProject, reviewVerdictReceipts, command, workingConfig, frozenConfig, portableConfig, publishedChest, treeSnapshot } from './helpers/review-act.ts';

registerCleanup();

test.each(['package-only', 'record-and-package'] as const)('#774 retains act@9 from a %s host and prints the same two commands on replay and next', async mode => {
  const { root, host, act, working, sha256, publishWithoutSeed } = await publishedChest(false, mode);
  const later = await publishWithoutSeed();
  expect(later.publicationId).not.toBe(act.publicationId);
  expect(later.chestLandmarks).toBeUndefined();
  expect((later.source as JsonObject).sourceHash).not.toBe(act.source.sourceHash);
  const exported = host.session.readActExport(act.actId, false);
  const digest = jobHash(exported);
  const base = `evidence/v1/${digest}`;
  const actPath = `${base}.act.json`;
  const configArg = "'working/owner'\\''s config.json'";
  const commands = [
    `rig-parts bust-landmarks --from-act ${actPath} --parts outputs/v1/out --config ${configArg} --out ${base}.bust-landmarks.json --write-config`,
    `rig-parts propose --parts outputs/v1/out --source inputs/painting.png --out ${base}.bust-proposal --write-config ${configArg} --bust-landmarks ${base}.bust-landmarks.json`,
  ];
  const result = await command(root, act.actId, 1, false, ['--config', workingConfig]);
  expect(result.stderr).toBe('');
  expect(result.exit).toBe(0);
  expect(result.stdout.trim().split('\n').slice(-2)).toEqual(commands);
  const receipt = reviewVerdictReceipts(projectAt(root))[0]!;
  expect(receipt).toMatchObject({ bytes: exported.toString('utf8'), sha256: digest, bust_config: { path: workingConfig, sha256 } });
  expect(readFileSync(join(root, actPath))).toEqual(Buffer.from(exported));
  expect(readFileSync(join(root, workingConfig), 'utf8')).toBe(working);
  expect(readFileSync(join(root, frozenConfig), 'utf8')).toBe(working);
  expect(reviewActFindings(projectAt(root))).toEqual([]);
  expect(nextProject(root, testClock.now()).bust_landmark_commands).toEqual(commands);
  expect(formatNext(nextProject(root, testClock.now())).split('\n').filter(line => line.startsWith('rig-parts '))).toEqual(commands);
  writeFileSync(join(root, workingConfig), working.replace('0.25', '0.5'));
  // The fetch grant still works. A replay that attempts the first-ingest attach
  // again will fail because this fixture no longer has a listener incarnation.
  writePrivateJson(join(root, JOB_BINDING_FILE), { ...readWriterBinding(root)!, listenerIncarnation: '' }, true);
  const before = treeSnapshot(root);
  const replay = await command(root, act.actId);
  expect(replay.stderr).toBe('');
  expect(replay.exit).toBe(0);
  expect(JSON.parse(replay.stdout).warnings).toEqual([expect.stringContaining('REVIEW_ACT_BUST_REPLAY')]);
  expect(JSON.parse(replay.stdout).bust_landmark_commands).toEqual(commands);
  expect(nextProject(root, testClock.now()).bust_landmark_commands).toEqual(commands);
  expect(treeSnapshot(root)).toEqual(before);
  writeFileSync(join(root, actPath), Buffer.concat([exported, Buffer.from('\n')]));
  const next = nextProject(root, testClock.now());
  expect(next.bust_landmark_commands).toBeUndefined();
  expect(next.refusals.some(finding => finding.code === 'REVIEW_ACT_LEDGER_INVALID')).toBe(true);
}, 30_000);

test('#776 next prints only the current rig chest edit and skips superseded working files', async () => {
  const { root, act, working, publishChestVersion } = await publishedChest();
  expect(await command(root, act.actId, 1, false, ['--config', workingConfig])).toMatchObject({ exit: 0, stderr: '' });
  expect(nextProject(root, testClock.now()).bust_landmark_commands).toHaveLength(2);

  // Reuse synthetic producer bytes to declare a replacement rig with its own package.
  testClock.set(testClock.now() + 1);
  const project = projectAt(root);
  const versions = project.versions as JsonObject[];
  const second = structuredClone(versions[0]!);
  Object.assign(second, { n: 2, at: testClock.iso(), changed: 'Build the replacement synthetic rig.', evidence: [], verdicts: [] });
  delete second.review_package;
  for (const output of second.outputs as JsonObject[]) {
    output.path = String(output.path).replace('outputs/v1/', 'outputs/v2/');
  }
  cpSync(join(root, 'outputs/v1'), join(root, 'outputs/v2'), { recursive: true });
  const nextFrozenConfig = 'evidence/v2/config-source.json';
  const configPath = 'evidence/v2/config.json';
  mkdirSync(join(root, 'evidence/v2'));
  cpSync(join(root, frozenConfig), join(root, nextFrozenConfig));
  cpSync(join(root, 'evidence/v1/config.json'), join(root, configPath));
  cpSync(join(root, 'evidence/v1/interview-requirements.json'), join(root, 'evidence/v2/interview-requirements.json'));
  ((second.registration as JsonObject).config_source as JsonObject).path = nextFrozenConfig;
  ((second.provenance as JsonObject).config as JsonObject).path = configPath;
  versions.push(second);
  putProject(root, project);
  expect(seedRetainedReviewPackage(['2', root, '--config', configPath, '--from', 'outputs/v2/out']).exit).toBe(0);
  rmSync(join(root, workingConfig));

  const beforeEdit = nextProject(root, testClock.now());
  expect(beforeEdit.effective_stage).toBe('rigging');
  expect(beforeEdit.bust_landmark_commands).toBeUndefined();
  expect(beforeEdit.refusals.filter(finding => finding.field.startsWith('review_acts['))).toEqual([]);
  const legacy = projectAt(root);
  (reviewVerdictReceipts(legacy)[0]!.bust_config as JsonObject).path = 'outputs/historical-config.json';
  expect(reviewActFindings(legacy)).toEqual([]);

  const nextConfig = 'working/v2.json';
  writeFileSync(join(root, nextConfig), working);
  const newer = await publishChestVersion(2);
  expect(newer.act.source.selector).toEqual({ kind: 'rig', version: 2 });
  const result = await command(root, newer.act.actId, 2, false, ['--config', nextConfig]);
  expect(result).toMatchObject({ exit: 0, stderr: '' });
  const digest = jobHash(newer.host.session.readActExport(newer.act.actId, false));
  const base = `evidence/v2/${digest}`;
  const commands = [
    `rig-parts bust-landmarks --from-act ${base}.act.json --parts outputs/v2/out --config ${nextConfig} --out ${base}.bust-landmarks.json --write-config`,
    `rig-parts propose --parts outputs/v2/out --source inputs/painting.png --out ${base}.bust-proposal --write-config ${nextConfig} --bust-landmarks ${base}.bust-landmarks.json`,
  ];
  const afterEdit = nextProject(root, testClock.now());
  expect(afterEdit.bust_landmark_commands).toEqual(commands);
  expect(formatNext(afterEdit).split('\n').filter(line => line.startsWith('rig-parts '))).toEqual(commands);
  expect(afterEdit.refusals.filter(finding => finding.field.startsWith('review_acts['))).toEqual([]);

  testClock.set(testClock.now() + 1);
  seedStoredVerdict(root, 2, {
    verdict: 'bounced',
    by: 'user',
    review: 'rig-review',
    at: testClock.now(),
    source: 'chat',
    verbatim: 'Request a different change.',
  });
  rmSync(join(root, nextConfig));
  const afterVerdict = nextProject(root, testClock.now());
  expect(afterVerdict.effective_stage).toBe('rigging');
  expect(afterVerdict.bust_landmark_commands).toBeUndefined();
  expect(afterVerdict.refusals.filter(finding => finding.field.startsWith('review_acts['))).toEqual([]);
}, 30_000);

test('#774 rejects either stale hash before output or any project tree change', async () => {
  const { root, act, working } = await publishedChest();
  const originalProject = projectAt(root);
  const project = structuredClone(originalProject);
  const pkg = (project.versions as JsonObject[])[0]!.review_package as JsonObject;
  const config = (pkg.files as JsonObject[]).find(row => row.path === 'config.json')!;
  config.sha256 = 'a'.repeat(64);
  // The on-disk package still agrees with the original published seed.
  putProject(root, project);
  async function expectRefusal(code: string) {
    const before = treeSnapshot(root);
    const refusal = await command(root, act.actId, 1, false, ['--config', workingConfig]);
    expect(refusal.exit).toBe(1);
    expect(refusal.stderr).toContain(code);
    expect(refusal.stdout).toBe('');
    expect(treeSnapshot(root)).toEqual(before);
  }
  await expectRefusal('REVIEW_ACT_BUST_CONFIG_STALE');
  putProject(root, originalProject);
  writeFileSync(join(root, workingConfig), ` ${working}`);
  await expectRefusal('REVIEW_ACT_BUST_SOURCE_CHANGED');
}, 30_000);

test('#774 requires an explicit independent working config and refuses escapes and sealed aliases', async () => {
  const { root, act, working } = await publishedChest();
  const external = join(temporary('create-external-config-'), 'config.json');
  writeFileSync(external, working);
  symlinkSync(external, join(root, 'outside.json'));
  symlinkSync('evidence', join(root, 'alias-evidence'));
  symlinkSync('derived/review/v1', join(root, 'alias-package'));
  linkSync(join(root, frozenConfig), join(root, 'sealed-hardlink.json'));
  mkdirSync(join(root, 'OuTpUtS'), { recursive: true });
  for (const path of ['outputs/working-config.json', 'OuTpUtS/mixed-case-config.json']) {
    writeFileSync(join(root, path), working);
  }
  const before = treeSnapshot(root);
  const missing = await command(root, act.actId);
  expect(missing.exit).toBe(2);
  expect(missing.stderr).toContain('REVIEW_OPTION_MISSING');
  expect(missing.stderr).toContain('--config');
  expect(missing.stdout).toBe('');
  for (const path of [external, 'working/../' + workingConfig, frozenConfig, portableConfig, 'Evidence/v1/config-source.json',
    'outside.json', 'alias-evidence/v1/config-source.json', 'alias-package/config.json', 'sealed-hardlink.json',
    'outputs/working-config.json', 'OuTpUtS/mixed-case-config.json']) {
    const result = await command(root, act.actId, 1, false, ['--config', path]);
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain('JOB_PUBLICATION_INVALID');
    expect(result.stdout).toBe('');
    expect(treeSnapshot(root)).toEqual(before);
  }
}, 30_000);

test('#774 mixed act@9 keeps the act@8 mesh correction path and validates both in the receipt', async () => {
  const { root, act, host } = await publishedChest(true);
  testClock.set(legacyMeshCutoff - 1);
  const result = await command(root, act.actId, 1, false, ['--config', workingConfig, '--json'], undefined, historicalMeshAt);
  expect(result.stderr).toBe('');
  expect(result.exit).toBe(0);
  const project = projectAt(root);
  const receipt = reviewVerdictReceipts(project)[0]!;
  const exported = host.session.readActExport(act.actId, false).toString('utf8');
  expect(receipt.bytes).toBe(JSON.stringify({ ...JSON.parse(exported), at: historicalMeshAt }));
  const revision = pendingMeshDeltaRevision(project)!;
  expect(revision.sourceVersion).toBe(1);
  expect(readFileSync(join(root, revision.revision, 'rig.json'))).not.toEqual(readFileSync(join(root, 'derived/review/v1/out/rig/rig.json')));
  expect(reviewActFindings(project)).toEqual([]);
  expect(reviewActFindings({ ...project, corrections: [] }).map(finding => finding.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID']);
  const before = treeSnapshot(root);
  testClock.set(legacyMeshCutoff);
  expect((await command(root, act.actId, 1, false, ['--json'], undefined, historicalMeshAt)).exit).toBe(0);
  expect(treeSnapshot(root)).toEqual(before);
}, 90_000);
