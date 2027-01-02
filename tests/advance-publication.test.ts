import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CURRENT_RIG_FILES_SINCE, outputRoot, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { commitAdvance } from '../src/job-advance.ts';
import { jobPrivateRoot, pendingPublications } from '../src/job-outbox.ts';
import { PROJECT_STAGE_ORDER, STAGE_VALUES } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { cli, createAdvancePublicationHarness, read, write } from './advance-publication-fixture.ts';

const { roots, cleanup, copy, open, page } = createAdvancePublicationHarness();
afterEach(cleanup);

test('advances into other stages on a bound job and advances without a bound job do not publish or touch the outbox', async () => {
  const boundRoot = copy('1-parts-verdict');
  cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(boundRoot, 'evidence/diff-components.json'));
  const opening = await open(boundRoot);

  const ackDir = join(jobPrivateRoot(boundRoot), 'acknowledged-publications');
  const receiptsBefore = readdirSync(ackDir).sort();
  const beforePage = await page(opening.url, 0);
  const headBefore = beforePage.head.publicationId;
  expect(opening.lines).toEqual([`job: draft chain published (publication ${headBefore})`]);
  const generationBefore = Number(beforePage.events.at(-1)!.generation);

  const toRigging = await cli(boundRoot, [
    'advance',
    'rigging',
    boundRoot,
    '--parts-check',
    'evidence/parts-check.json',
    '--parts',
    'derived/drafts/chain/input',
    '--json',
  ]);
  expect({ exit: toRigging.exit, stderr: toRigging.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(read(boundRoot).stage).toBe('rigging');
  expect(pendingPublications(boundRoot)).toEqual([]);
  expect(readdirSync(ackDir).sort()).toEqual(receiptsBefore);

  const afterPage = await page(opening.url, 0);
  expect(afterPage.head.publicationId).toBe(headBefore);
  expect(Number(afterPage.events.at(-1)!.generation)).toBe(generationBefore);

  const unboundRoot = copy('3-rig-review', project => {
    project.stage = 'rigging';
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  });
  const unboundAdvance = await cli(unboundRoot, ['advance', 'motion', unboundRoot, '--json']);
  expect({ exit: unboundAdvance.exit, stderr: unboundAdvance.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(read(unboundRoot).stage).toBe('motion');
  expect(existsSync(jobPrivateRoot(unboundRoot))).toBe(false);
}, 30_000);

test('shell init cannot register generator provenance', async () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'create-advance-pub-init-')));
  roots.push(parent);
  const painting = join(import.meta.dir, '../templates/example-current/inputs/painting.png');
  const reasonPath = join(parent, 'reason.txt');
  writeFileSync(reasonPath, 'The second project uses a different rig kind.\n');
  const flags = ['--no-install', '--owner-language', 'en', '--painting', painting, '--origin', 'Synthetic painting', '--projects-root', parent];
  const first = join(parent, 'first');
  expect((await cli(parent, ['init', first, ...flags])).exit).toBe(0);
  const second = join(parent, 'second');
  const attemptedEnv = { ...process.env, RIG_CREATE_GENERATOR_PROVENANCE: 'current-example', GENERATOR_PROVENANCE: 'current-example' };
  const result = await cli(parent, ['init', second, ...flags, '--same-artwork-reason', reasonPath], attemptedEnv);
  expect(result.exit, result.stderr || result.stdout).toBe(0);
  expect(read(second)).not.toHaveProperty('generator_provenance');
  const injected = await cli(parent, ['init', join(parent, 'injected'), ...flags, '--generator-provenance', 'current-example']);
  expect(injected.exit).toBe(2);
  expect(injected.stderr).toContain('UNKNOWN_OPTION');
}, 30_000);

test.each([
  { checkpoint: '3-rig-review', from: 'rigging', stage: 'rig-review', target: 'motion', version: '1' },
  { checkpoint: 'example-chain', from: 'post', stage: 'direction-review', target: 'direction', version: '2' },
])('bound numbered advance to $stage commits without replacing the page or queuing publication', async ({ checkpoint, from, stage, target, version }) => {
  const root = copy(checkpoint, project => {
    project.stage = from;
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== stage && entry.stage !== 'accepted');
  });
  const opening = await open(root, ['--rig', version]);
  const before = await page(opening.url, 0);
  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  const receipts = readdirSync(ackDir).sort();
  const advanced = await cli(root, ['advance', target, root, '--json']);
  expect({ exit: advanced.exit, stderr: advanced.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(read(root).stage).toBe(target);
  const after = await page(opening.url, 0);
  expect(after.head).toEqual(before.head);
  expect(after.asks).toEqual([]);
  expect(readdirSync(ackDir).sort()).toEqual(receipts);
  expect(pendingPublications(root)).toEqual([]);
}, 30_000);

test('planted write failures on advance with an existing version keep the numbered record atomic and allocate no publication', async () => {
  const root = copy('3-rig-review', project => {
    project.stage = 'rigging';
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  });
  const opening = await open(root, ['--rig', '1']);
  const beforePage = await page(opening.url, 0);
  const file = join(root, 'project.json');
  const preAdvanceBytes = readFileSync(file);
  const candidate = read(root);
  const historical = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review/project.json'), 'utf8')) as JsonObject;
  const closing = (historical.advances as JsonObject[]).at(-1)!;
  candidate.stage = 'motion';
  candidate.stage_values = [...STAGE_VALUES];
  candidate.advances = [...candidate.advances as JsonObject[], { ...closing, stage: 'motion', order: PROJECT_STAGE_ORDER }];

  // 1. Pre-rename write failure: project.json is still at rigging, with an empty outbox.
  expect(() =>
    commitAdvance(root, file, structuredClone(candidate), () => {
      throw new Error('planted pre-rename write failure');
    }),
  ).toThrow('planted pre-rename write failure');
  expect(readFileSync(file)).toEqual(preAdvanceBytes);
  expect(read(root).stage).toBe('rigging');
  expect(pendingPublications(root)).toEqual([]);

  // 2. Post-rename failure leaves the committed stage and an empty outbox.
  expect(() =>
    commitAdvance(root, file, structuredClone(candidate), (temp, target, bytes) => {
      writeFileSync(temp, bytes, { flag: 'wx' });
      renameSync(temp, target);
      throw new Error('planted post-rename failure before publish');
    }),
  ).toThrow('planted post-rename failure before publish');
  expect(read(root).stage).toBe('motion');
  expect(pendingPublications(root)).toEqual([]);
  expect((await page(opening.url, 0)).head).toEqual(beforePage.head);
}, 30_000);

/** A synthetic current record with its actual tree and one independently mutable input. */
function recordedOutput(root: string, kind: 'rig' | 'motion'): { output: string; input: string } {
  const tree = outputRoot(kind);
  const run = `${tree}/run.json`;
  const report = `${tree}/check/check.json`;
  const output = `${tree}/check/build/skeleton.model.json`;
  const input = 'evidence/current-build-input.txt';
  mkdirSync(join(root, tree, 'check/build'), { recursive: true });
  if (kind !== 'motion') writeFileSync(join(root, run), '{}');
  writeFileSync(join(root, report), '{"PASS":true}');
  cpSync(join(root, 'derived/review/v1/out/check/build/skeleton.model.json'), join(root, output));
  const inputBytes = 'synthetic current build input';
  writeFileSync(join(root, input), inputBytes);
  const files = treeFiles(root, tree);
  const binding = (path: string) => ({ path, sha256: files.find(file => file.path === path)!.sha256 });
  const project = read(root);
  project.current = { ...project.current as JsonObject | undefined, [kind]: {
    at: new Date(Date.now() - 1000).toISOString(), built_by: 'agent', built_with: {},
    files, files_sha256: outputSetHash(files), ...(kind === 'motion' ? {} : { run: binding(run) }), report: binding(report),
    built_from: [{ path: input, sha256: sha256(inputBytes) }],
    rebuild: { recorded: false, note: 'synthetic producer arguments' },
  } };
  write(root, project);
  return { output, input };
}

test('bound current rig advance commits without a numbered result and keeps the existing Review page', async () => {
  const stage = 'direction';
  const root = copy('3-rig-review', project => {
    project.stage = 'rigging';
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  });
  const opening = await open(root, ['--rig', '1']);
  const beforePage = await page(opening.url, 0);
  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  const receiptsBefore = readdirSync(ackDir).sort();
  recordedOutput(root, 'rig');
  recordedOutput(root, 'motion');
  const record = read(root);
  record.versions = [];
  write(root, record);
  const file = join(root, 'project.json');
  const bytesBefore = readFileSync(file);
  const before = read(root);
  expect(before.versions).toEqual([]);
  expect(() => commitAdvance(root, file, { ...before, stage }, () => {
    throw Error('planted current pre-rename failure');
  })).toThrow('planted current pre-rename failure');
  expect(readFileSync(file)).toEqual(bytesBefore);
  expect(pendingPublications(root)).toEqual([]);

  const result = await cli(root, ['advance', stage, root, '--json']);
  expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(read(root)).toMatchObject({ stage, current: before.current, versions: before.versions, signoffs: before.signoffs });
  expect((read(root).advances as JsonObject[]).at(-1)).toMatchObject({ stage, from_stage: before.stage, order: PROJECT_STAGE_ORDER });
  expect(pendingPublications(root)).toEqual([]);
  expect(readdirSync(ackDir).sort()).toEqual(receiptsBefore);
  const afterPage = await page(opening.url, 0);
  expect(afterPage.head.publicationId).toBe(beforePage.head.publicationId);
  expect(afterPage.asks).toEqual(beforePage.asks);
}, 30_000);

test('bound current rig advance refuses missing, changed, or stale output before writing', async () => {
  const root = copy('3-rig-review', project => {
    project.stage = 'rigging';
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  });
  await open(root, ['--rig', '1']);
  const file = join(root, 'project.json');
  const record = read(root);
  record.current = {};
  write(root, record);
  const refused = async (detail: string, prefix = 'JOB_PUBLICATION_INVALID: current.rig:'): Promise<void> => {
    const bytes = readFileSync(file);
    const result = await cli(root, ['advance', 'direction', root]);
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain(prefix);
    expect(result.stderr).toContain(detail);
    expect(readFileSync(file)).toEqual(bytes);
    expect(pendingPublications(root)).toEqual([]);
  };
  await refused('record the current output');
  const { output, input } = recordedOutput(root, 'rig');
  const recordedRig = read(root);
  const originalOutput = readFileSync(join(root, output));
  writeFileSync(join(root, output), 'modified compiled output');
  // A changed recorded rig file refuses first since #1489, still before writing.
  await refused(`${output} is missing or differs from the record`, 'CURRENT_RIG_FILES_CHANGED: current.rig.files:');
  // The publication check still refuses the same change on a rig recorded before that rule, which only warns.
  const earlier = read(root);
  (earlier.current as JsonObject).rig = { ...(earlier.current as JsonObject).rig as JsonObject,
    at: new Date(Date.parse(CURRENT_RIG_FILES_SINCE) - 1000).toISOString() };
  write(root, earlier);
  await refused('differs from the recorded files_sha256');
  write(root, recordedRig);
  writeFileSync(join(root, output), originalOutput);
  writeFileSync(join(root, input), 'modified producer input');
  await refused(input);
}, 30_000);
