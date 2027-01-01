import { expect } from 'bun:test';
import type { JobPublishedChestLandmark } from '@rig-c/review/job-host';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { shellWord } from '../src/shell-word.ts';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { currentFileBinding, RIG_PARTS_MEMBERSHIP_CHANGED } from '../src/current.ts';
import { jobHash } from '../src/job-outbox.ts';
import { prepareCurrentManifest, readPublished } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { reviewedPartsAct } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { run, treeDigest } from './helpers.ts';
import { interruptWriterCommit } from './history-recovery-fixture.ts';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import {
  CLI,
  cloneExampleCurrent,
  isolatedGitEnv,
  openBackground,
  openOwnerPage,
  readJson,
  roots,
  runCli,
} from './job-open-current-fixture.ts';
import {
  CHEST_CONFIG,
  DEFAULT_RIG_CONFIG,
  CHEST_PARTS,
  CHEST_MODEL,
  CHEST_SOURCE,
  chestCache,
  buildAndRecordChestRig,
  chestFixtureKey,
  stageChestRigInputs,
  prepareChestRig,
  chestBust,
} from './job-open-current-chest-fixture.ts';

export async function acceptChestPartsReplacement() {
  const root = cloneExampleCurrent();
  await stageChestRigInputs(root);
  const project = readJson(root, 'project.json');
  const manifestPath = `${CHEST_PARTS}/parts.json`;
  const handoff = asArray(project.advances).filter(isObject).map(move => move.parts_check).find(isObject)!;
  const reportPath = String(handoff.path);
  expect(handoff.sha256).toBe(jobHash(readFileSync(join(root, reportPath))));
  const earlierNames = (readJson(root, reportPath).parts as JsonObject).primary as string[];
  const currentNames = asArray(readJson(root, manifestPath).parts).filter(isObject).map(part => part.name);
  expect(currentFileBinding(project, 'parts', manifestPath)?.sha256).toBe(jobHash(readFileSync(join(root, manifestPath))));
  expect(currentNames.toSorted()).toEqual([...earlierNames, 'skirt'].toSorted());
  expect(reviewedPartsAct(project, manifestPath)).toBeUndefined();
  expect(asArray(project.signoffs).filter(isObject).some(signoff => signoff.parts_publication !== undefined)).toBe(false);

  await buildAndRecordChestRig(root);
  const checked = checkProject(root, undefined, { now: Math.max(EXAMPLE_NOW, Date.now()), readOnly: true });
  expect(checked.refusals.map(finding => finding.code)).not.toContain(RIG_PARTS_MEMBERSHIP_CHANGED);
}

export async function bindChestSeeds() {
  const CHEST_BUST = chestBust();
  const root = cloneExampleCurrent();
  const key = chestFixtureKey(root);
  await prepareChestRig(root);
  const changed = cloneExampleCurrent();
  expect(chestFixtureKey(changed)).toBe(key);
  const source = join(changed, 'specs/rig/assemble.json');
  writeFileSync(source, Buffer.concat([readFileSync(source), Buffer.from('\n')]));
  expect(chestCache.has(key)).toBe(true);
  expect(chestCache.has(chestFixtureKey(changed))).toBe(false);
  const record = { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) };
  const configSeal = { path: CHEST_CONFIG, sha256: jobHash(readFileSync(join(root, CHEST_CONFIG))) };
  const prepared = prepareCurrentManifest(root, readJson(root, record.path), 'rig', record.sha256);
  expect(prepared.closurePaths).toContain(CHEST_CONFIG);
  expect(prepared.closurePaths).not.toContain(DEFAULT_RIG_CONFIG);

  const selector = { kind: 'current', output: 'rig', record: record.sha256 } as const;
  const context = await readPublished({ root, record, result: { path: prepared.path, selector } });
  expect(context.files).toContainEqual(configSeal);
  expect(context.files.map(file => file.path)).not.toContain(DEFAULT_RIG_CONFIG);
  expect(context.chestLandmarks).toEqual([{
    attachment: 'torso', basis: 'setup', bust: CHEST_BUST, skin: 'default', slot: 'torso',
    source: { configHash: configSeal.sha256, frame: { height: 128, width: 128 }, hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
  }]);
}

export async function republishWithoutLandmarks(state: 'missing' | 'changed') {
  const root = cloneExampleCurrent({ git: true });
  await prepareChestRig(root);
  const { url } = await openBackground(root, ['--current', 'rig']);
  const original = await openOwnerPage(root, url);
  expect(original.head.chestLandmarks).toBeArrayOfSize(1);

  const configPath = join(root, CHEST_CONFIG);
  if (state === 'missing') rmSync(configPath);
  else writeFileSync(configPath, Buffer.concat([readFileSync(configPath), Buffer.from('\n')]));

  const openedRig = await runCli(root, [
    'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect(openedRig.exit, openedRig.stderr).toBe(0);
  expect(openedRig.stderr.match(/^WARN CURRENT_RIG_CONFIG_UNAVAILABLE:/gm)).toHaveLength(1);
  expect(openedRig.stdout).not.toContain('CURRENT_RIG_CONFIG_UNAVAILABLE');
  const view = await openOwnerPage(root, url);
  expect(view.head.publicationId).not.toBe(original.head.publicationId);
  expect(view.head.chestLandmarks).toBeUndefined();
}

export async function applyChestComment({ recover }: { recover: boolean }) {
  const CHEST_BUST = chestBust();
  const root = cloneExampleCurrent({ git: true });
  const initialRig = await prepareChestRig(root);
  const bin = join(root, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(join(import.meta.dir, '../node_modules/.bin/rig-parts'), join(bin, 'rig-parts'));
  const configPath = join(root, CHEST_CONFIG);
  const configBytes = readFileSync(configPath);
  const configHash = jobHash(configBytes);
  const initialModel = { path: CHEST_MODEL, sha256: jobHash(readFileSync(join(root, CHEST_MODEL))) };
  const defaultConfigBytes = readFileSync(join(root, DEFAULT_RIG_CONFIG));

  const { url } = await openBackground(root, ['--current', 'rig']);
  expect(url.hostname).toBe('127.0.0.1');
  const page = await openOwnerPage(root, url);
  const source = page.head.source as JsonObject;
  expect(source).toMatchObject({ selector: { kind: 'current', output: 'rig', record: source.projectHash }, model: initialModel });
  expect(source.commit).toMatch(/^[a-f0-9]{40}$/);
  const seeds = page.head.chestLandmarks as unknown as JobPublishedChestLandmark[];
  expect(seeds).toHaveLength(1);
  const seed = seeds[0]!;
  expect(seed.source.configHash).toBe(configHash);
  expect(seed.bust).toEqual(CHEST_BUST);
  const { width, height } = seed.source.frame;
  // Keys follow Review's canonical JSON order when computing the request digest.
  const edit = {
    attachment: seed.attachment, basis: 'setup',
    bust: { apex_l: [77, 76], apex_r: CHEST_BUST.apex_r, cleavage: CHEST_BUST.cleavage },
    skin: seed.skin, slot: seed.slot, source: { frame: { height, width }, hash: seed.source.hash },
  };
  const submitted = await page.submitComment('Move the left chest landmark one pixel outward.', [{
    kind: 'chest-landmarks', file: initialModel, chestLandmarks: [{ edit, sha256: jobHash(JSON.stringify(edit)) }],
  }]);
  expect(submitted).toMatchObject({
    ok: true,
    value: { schema: 'rig-review/act@10', kind: 'comments', source: {
      model: initialModel, selector: source.selector, projectHash: source.projectHash, sourceHash: source.sourceHash,
    } },
  });
  const actId = String((submitted.value as JsonObject).actId);
  const acts = await runCli(root, ['job', 'acts', root, '--json']);
  expect(acts.exit, acts.stderr).toBe(0);
  expect(JSON.parse(acts.stdout)).toMatchObject({ acts: [expect.objectContaining({
    actId, command: `rig-create comment ${root} --from-review ${actId}`,
  })] });
  const comment = ['comment', root, '--from-review', actId, '--json'];
  if (recover) {
    const env = isolatedGitEnv();
    const git = (...args: string[]) => {
      const result = run(['git', ...args], root, env);
      expect(result.code, result.stderr).toBe(0);
      return result.stdout.trim();
    };
    const before = git('rev-parse', 'HEAD');
    interruptWriterCommit(root, env, 'comment ingest', [process.execPath, ...jobRuntimeExecArgv(), CLI, ...comment]);
    expect(git('rev-parse', 'HEAD')).toBe(before);
    const receipt = (readJson(root, 'project.json').review_acts as JsonObject[]).find(entry => entry.actId === actId)!;
    const retained = `evidence/current-rig/${String(receipt.sha256)}.act.json`;
    const bytes = Buffer.from(String(receipt.bytes));
    expect(readFileSync(join(root, retained))).toEqual(bytes);
    const baseline = await runCli(root, ['history', 'baseline', root, '--by', 'synthetic-operator']);
    expect(baseline.exit, baseline.stderr).toBe(0);
    const clone = realpathSync(mkdtempSync(join(tmpdir(), 'create-chest-recovery-')));
    roots.push(clone);
    git('clone', '-q', root, clone);
    expect(readFileSync(join(clone, 'project.json'))).toEqual(readFileSync(join(root, 'project.json')));
    expect(readFileSync(join(clone, retained))).toEqual(bytes);
    return;
  }
  async function expectConfigRefusal(flags: string[]): Promise<void> {
    const before = treeDigest(root);
    const refused = await runCli(root, [...comment, ...flags]);
    expect(refused.exit, refused.stderr).toBe(1);
    expect(refused.stderr).toContain('REVIEW_ACT_BUST_CONFIG_MISMATCH:');
    expect(refused.stderr).toContain(CHEST_CONFIG);
    expect(treeDigest(root)).toEqual(before);
  }
  const copy = 'specs/rig/copied-chest-config.json';
  cpSync(configPath, join(root, copy));
  await expectConfigRefusal(['--config', copy]);
  writeFileSync(configPath, Buffer.concat([configBytes, Buffer.from('\n')]));
  try {
    await expectConfigRefusal([]);
  } finally {
    writeFileSync(configPath, configBytes);
  }

  const ingested = await runCli(root, comment);
  expect(ingested.exit, ingested.stderr).toBe(0);
  const result = JSON.parse(ingested.stdout) as { comment: string; bust_landmark_commands: string[]; bust_landmark_runnable_commands: string[] };
  expect(result).toMatchObject({ entry: { record: { sha256: source.projectHash, commit: source.commit } } });
  const project = readJson(root, 'project.json');
  const receipt = (project.review_acts as JsonObject[]).find(entry => entry.actId === actId)!;
  expect(receipt).toMatchObject({ kind: 'comments', bust_config: { path: CHEST_CONFIG, sha256: configHash } });
  const actBytes = Buffer.from(String(receipt.bytes));
  const actHash = jobHash(actBytes);
  expect(receipt.sha256).toBe(actHash);
  const base = `evidence/current-rig/${actHash}`;
  expect(readFileSync(join(root, `${base}.act.json`))).toEqual(actBytes);
  expect(readFileSync(configPath)).toEqual(configBytes);
  expect(result.bust_landmark_commands).toEqual([
    `rig-parts bust-landmarks --from-act ${base}.act.json --parts ${CHEST_PARTS} --config ${CHEST_CONFIG} --out ${base}.bust-landmarks.json --write-config`,
    `rig-parts propose --parts ${CHEST_PARTS} --source ${CHEST_SOURCE} --out ${base}.bust-proposal --write-config ${CHEST_CONFIG} --bust-landmarks ${base}.bust-landmarks.json`,
  ]);
  const runnable = result.bust_landmark_commands.map(command => `(cd ${shellWord(root)} && bun x --no-install ${command})`);
  expect(result.bust_landmark_runnable_commands).toEqual(runnable);
  const beforeReplay = treeDigest(root);
  const replay = await runCli(root, comment);
  expect(replay.exit, replay.stderr).toBe(0);
  expect(JSON.parse(replay.stdout)).toEqual({
    comment: result.comment, replayed: true, bust_landmark_commands: result.bust_landmark_commands,
    bust_landmark_runnable_commands: runnable,
  });
  expect(treeDigest(root)).toEqual(beforeReplay);
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'create-chest-copy-')));
  try {
    for (const command of result.bust_landmark_runnable_commands) {
      const copied = run(['/bin/sh', '-c', command], outside, {
        PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
        BUN_INSTALL_CACHE_DIR: join(outside, 'cache'),
        SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
      });
      expect(copied.code, copied.stdout + copied.stderr).toBe(0);
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
  expect(readJson(root, CHEST_CONFIG)).toMatchObject({ meshes: { torso: { contour: { bust: edit.bust } } } });

  const rebuilt = await buildAndRecordChestRig(root);
  expect(rebuilt.files_sha256).not.toBe(initialRig.files_sha256);
  const rebuiltModel = { path: CHEST_MODEL, sha256: jobHash(readFileSync(join(root, CHEST_MODEL))) };
  expect(rebuilt.files).toContainEqual(expect.objectContaining(rebuiltModel));
  expect(rebuiltModel.sha256).not.toBe(initialModel.sha256);
  expect(readFileSync(join(root, DEFAULT_RIG_CONFIG))).toEqual(defaultConfigBytes);

  const commentIndex = Number(receipt.comment);
  expect(result.comment).toBe(`comments[${commentIndex}]`);
  const closed = await runCli(root, [
    'comment', '--close', String(commentIndex), root, '--act-sha256', actHash,
    '--after', `${rebuiltModel.path}=${rebuiltModel.sha256}`, '--json',
  ]);
  expect(closed.exit, closed.stdout + closed.stderr).toBe(0);
  expect(JSON.parse(closed.stdout)).toMatchObject({
    comment: result.comment,
    entry: { comment: commentIndex, act_sha256: actHash, by: 'agent', after: [rebuiltModel] },
  });
  expect(readJson(root, 'project.json').review_acts).toEqual(project.review_acts);

  const checked = await runCli(root, ['interview', '--check', root, '--json']);
  expect(checked.exit, checked.stdout + checked.stderr).toBe(0);
  const checkedProject = JSON.parse(checked.stdout) as {
    comments?: JsonObject[]; refusals: JsonObject[]; warnings: JsonObject[];
  };
  expect(checkedProject.refusals).toEqual([]);
  expect(checkedProject.comments).toContainEqual(expect.objectContaining({
    comment: commentIndex, act_sha256: actHash, status: 'earlier', closed: true,
  }));
  expect(checkedProject.warnings.map(finding => finding.code)).not.toContain('OUTPUT_COMMENT_OPEN');
  expect(checkedProject.warnings).not.toContainEqual(expect.objectContaining({
    code: 'OUTPUT_STALE', path: 'current.rig',
  }));
}
