import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withExampleReviewJob } from '../scripts/example-current-review.ts';
import { currentRecordHash, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { DIRECTION_CONTRACT } from '../src/direction.ts';
import { JOB_BINDING_FILE, acknowledgedDirectionCitation, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { signoffCommand as rawSignoff } from '../src/signoff.ts';
import { currentSignoffTimingFinding, SIGNOFF_RECORD_TIME } from '../src/signoff-target.ts';
import { signoffIdentity } from '../src/stage-progress.ts';
import { PROJECT_STAGE_ORDER, stageIndex } from '../src/stages.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { advanceCommand, checkProject, signoffCommand, testClock } from './clock.ts';
import { arr, byId, fixture, obj, plantHistoricalAdvance, withdrawSignature } from './fixtures.ts';
import { clockedCli } from './helpers.ts';

const words = '\uFEFF  Approve this output.\r\n\r\n';
const builtAt = '2026-11-25T01:00:00.000Z';
const saidAt = '2026-11-25T01:00:02Z';
const writtenAt = '2026-11-25T01:00:03.000Z';
const load = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
const save = (dir: string, project: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

afterEach(() => testClock.reset());

function setup(stage: 'rig-review' | 'post', numbered = false): string {
  const dir = fixture(project => {
    project.stage = stage;
    project.signoffs = arr(project.signoffs).filter(entry => stageIndex(String(obj(entry).stage)) < stageIndex(stage));
    project.versions = arr(project.versions).filter(entry => obj(entry).kind === 'rig' && (stage === 'post' || numbered));
    if (numbered) for (const version of arr(project.versions)) obj(version).verdicts = [];
  });
  testClock.set(writtenAt);
  writeFileSync(join(dir, 'words.txt'), words);
  return dir;
}

function recordFixtureOutput(dir: string, kind: 'rig' | 'motion' | 'direction', at = builtAt): { node: JsonObject; product: string } {
  const root = `outputs/${kind}`;
  const product = join(dir, root, 'result.json');
  mkdirSync(join(dir, root), { recursive: true });
  writeFileSync(product, '{"result":"synthetic"}\n');
  if (kind !== 'motion') writeFileSync(join(dir, root, 'run.json'), '{}\n');
  const files = treeFiles(dir, root);
  const binding = (name: string) => {
    const { path, sha256 } = files.find(file => file.path === `${root}/${name}`)!;
    return { path, sha256 };
  };
  // Preserve the writer's rebuild key order while planting the recorded node.
  const node = { at, built_by: 'agent', built_from: [], built_with: {},
    files: files.map(({ bytes, path, sha256 }) => ({ bytes, path, sha256 })), files_sha256: outputSetHash(files),
    rebuild: { recorded: false, note: 'synthetic fixture' }, report: binding('result.json'),
    ...(kind === 'motion' ? {} : { run: binding('run.json') }) };
  const project = load(dir);
  project.current = { ...project.current as JsonObject | undefined, [kind]: node };
  save(dir, project);
  return { node, product };
}

function enterCurrentDirection(dir: string): void {
  recordFixtureOutput(dir, 'rig');
  recordFixtureOutput(dir, 'motion');
  expect(advanceCommand(['direction', dir]).exit).toBe(0);
  expect(load(dir).stage).toBe('direction');
}

function relayArgs(dir: string, stage: string, omitted?: string): string[] {
  const relay = { '--owner-chat': join(dir, 'words.txt'), '--said-at': saidAt, '--relayed-by': 'operator' };
  return [stage, dir, '--by', 'owner', '--json', ...Object.entries(relay).filter(([flag]) => flag !== omitted).flat()];
}

function refusesUnchanged(dir: string, code: string, write: () => unknown): void {
  const before = readFileSync(join(dir, 'project.json'));
  expect(write).toThrow(expect.objectContaining({ code }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
}

test('#1523 signoff writer refuses early relay clocks and stamps valid relays on a public-writer project', () => {
  // This sealed synthetic project was built from init through acceptance by the public writers.
  const dir = fixture(undefined, 'example-current/project.json', { 'words.txt': words });
  const project = load(dir);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  const earlier = (value: unknown) => new Date(Date.parse(String(value)) - 1).toISOString();
  const args = (stage: string, said: string) => ['signoff', stage, dir, '--by', 'owner', '--json',
    '--owner-chat', join(dir, 'words.txt'), '--said-at', said, '--relayed-by', 'operator'];
  const call = (stage: string, said: string) => Bun.spawnSync([process.execPath, ...clockedCli(), ...args(stage, said)],
    { stdout: 'pipe', stderr: 'pipe' });
  for (const [stage, kind] of [
    ['parts', 'parts'], ['rigging', 'rig'], ['accepted', 'direction'],
    ['parts-review', 'parts'], ['rig-review', 'rig'], ['direction-review', 'direction'],
  ] as const) {
    const outputAt = String(obj(obj(project.current)[kind]).at);
    const before = readFileSync(join(dir, 'project.json'));
    for (const [time, code] of [[earlier(project.created_at), 'SIGNOFF_PREDATES_PROJECT'], [earlier(outputAt), 'SIGNOFF_PREDATES_OUTPUT']] as const) {
      const result = call(stage, time);
      expect(result.exitCode, String(result.stderr)).toBe(1);
      expect(String(result.stderr)).toContain(code);
      expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
    }
    const signed = call(stage, outputAt);
    expect(signed.exitCode, String(signed.stderr)).toBe(0);
    expect(JSON.parse(String(signed.stdout))).toMatchObject({ stage, said_at: outputAt, relay_chronology_checked: SIGNOFF_RECORD_TIME });
  }
}, 30_000);

test.each(['rig', 'direction'] as const)('relays owner chat to current.%s and check detects changed output bytes', kind => {
  const stage = kind === 'rig' ? 'rig-review' : 'direction-review';
  const dir = setup(kind === 'rig' ? 'rig-review' : 'post');
  const { node, product } = recordFixtureOutput(dir, kind);
  if (kind === 'direction') {
    testClock.set('2026-11-25T01:00:01Z');
    enterCurrentDirection(dir);
    testClock.set(writtenAt);
  }
  const before = load(dir);
  const result = signoffCommand(relayArgs(dir, stage));
  expect(result.exit).toBe(0);
  const canonical = { ...node, rebuild: { note: 'synthetic fixture', recorded: false } };
  const signed = {
    stage, checkpoint: null, by: 'owner', at: writtenAt, verbatim: words,
    source: 'owner chat, relayed', said_at: saidAt, relayed_by: 'operator', relay_chronology_checked: SIGNOFF_RECORD_TIME,
    target: { subject: `current.${kind}`, record_sha256: createHash('sha256').update(JSON.stringify(canonical)).digest('hex'), files_sha256: node.files_sha256 },
  };
  expect(JSON.parse(result.stdout)).toEqual(signed);
  const after = load(dir);
  expect(after).toEqual({ ...before, signoffs: [...arr(before.signoffs), signed] });
  expect(checkProject(dir).refusals).toEqual([]);

  writeFileSync(product, '{"result":"changed"}\n');
  expect(checkProject(dir).refusals).toContainEqual(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', path: `signoffs[${arr(before.signoffs).length}].target`,
  }));
});

const directionBuildRun = 'outputs/direction/check/build/run.json';
const directionRenderRun = 'outputs/direction/check/idle_frames/render-run.json';
const currentExample = 'example-current/project.json';
const outputTimingCutoff = Date.parse('2026-12-03T20:00:00Z');

function rewindToRecordedDirection(project: JsonObject): void {
  const advances = arr(project.advances);
  const arrival = advances.findLastIndex(entry => obj(entry).order === PROJECT_STAGE_ORDER && obj(entry).stage === 'direction');
  expect(arrival).toBeGreaterThanOrEqual(0);
  // Keep the original signatures and only the history through the direction arrival.
  project.advances = advances.slice(0, arrival + 1);
  project.stage = 'direction';
}

test.each(['parts', 'rig', 'direction'] as const)('current.%s signoff dates owner words against the bound output finish', kind => {
  const dir = fixture(kind === 'direction' ? rewindToRecordedDirection : undefined, currentExample, { 'words.txt': words });
  if (kind === 'direction') expect(load(dir).stage).toBe('direction');
  const stage = `${kind}-review`;
  const { runPath, finish } = pinSignoffOutputClock(dir, kind);
  const early = new Date(Date.parse(finish) - 1).toISOString();
  const args = (said: string) => [stage, dir, '--by', 'owner', '--json',
    '--owner-chat', join(dir, 'words.txt'), '--said-at', said, '--relayed-by', 'operator'];
  const code = 'SIGNOFF_PREDATES_OUTPUT';

  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  refusesUnchanged(dir, code, () => signoffCommand(args(early)));
  const project = load(dir);
  const clocks = [project.created_at, obj(obj(project.current)[kind]).at].map(value => Date.parse(String(value)));
  // The intentionally retimed producer output can precede init in this fixture.
  expect(signoffCommand(args(new Date(Math.max(...clocks)).toISOString())).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });

  const stored = load(dir);
  const index = arr(stored.signoffs).length - 1;
  const signature = obj(arr(stored.signoffs)[index]);
  const finding = expect.objectContaining({ code, path: `signoffs[${index}].said_at`, message: expect.stringContaining(runPath) });
  signature.said_at = early;
  expect(checkProject(dir, stored).refusals).toContainEqual(finding);

  signature.at = new Date(outputTimingCutoff).toISOString();
  const current = checkProject(dir, stored);
  expect(current.refusals).toContainEqual(finding);
  expect(current.warnings).not.toContainEqual(finding);

  expect(signature.relay_chronology_checked).toBe(SIGNOFF_RECORD_TIME);
  delete signature.relay_chronology_checked;
  const legacy = checkProject(dir, stored);
  expect(legacy.refusals).not.toContainEqual(finding);
  expect(legacy.warnings).toContainEqual(expect.objectContaining({ code, path: `signoffs[${index}].said_at` }));
});

const earlierFinish = new Date(outputTimingCutoff - 70_000).toISOString();
const laterFinish = new Date(outputTimingCutoff - 30_000).toISOString();
const betweenFinishes = new Date(Date.parse(laterFinish) - 32_000).toISOString();
const directionOf = (project: JsonObject) => obj(obj(project.current).direction);
const directionApprovalOf = (project: JsonObject) =>
  obj(arr(project.signoffs).find(signature => obj(signature).stage === 'direction-review'));

function rebuildRunBindings(node: JsonObject): JsonObject[] {
  return node.rebuild === undefined ? [] : arr(obj(node.rebuild).runs).map(obj);
}

function bindDirectionStamp(node: JsonObject, path: string, bytes: string): string {
  const row = obj(arr(node.files).find(file => obj(file).path === path));
  const digest = sha256(bytes);
  row.sha256 = digest;
  row.bytes = Buffer.byteLength(bytes);
  return digest;
}

function bindRunStamp(node: JsonObject, path: string, bytes: string): void {
  const digest = bindDirectionStamp(node, path, bytes);
  const primary = node.run === undefined ? undefined : obj(node.run);
  if (primary?.path === path) primary.sha256 = digest;
  for (const binding of rebuildRunBindings(node)) {
    if (binding.path === path) binding.sha256 = digest;
  }
}

function pinSignoffOutputClock(dir: string, kind: 'parts' | 'rig' | 'direction'): { runPath: string; finish: string } {
  const project = load(dir);
  const node = obj(obj(project.current)[kind]);
  const runPath = kind === 'direction' ? directionBuildRun : String(obj(node.run).path);
  const paths = new Set([runPath, ...rebuildRunBindings(node).map(row => String(row.path))]);
  if (kind === 'direction') paths.add(directionRenderRun);
  // Keep the signed output before both stored-at probes even when the example anchor moves.
  for (const path of paths) {
    const file = join(dir, path);
    const stamp = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    stamp.started_at = earlierFinish;
    stamp.finished_at = laterFinish;
    const bytes = JSON.stringify(stamp);
    writeFileSync(file, bytes);
    bindRunStamp(node, path, bytes);
  }
  node.at = new Date(Date.parse(laterFinish) + 1_000).toISOString();
  const approval = obj(arr(project.signoffs).find(signature => obj(signature).stage === `${kind}-review`));
  const target = obj(approval.target);
  target.record_sha256 = currentRecordHash(node);
  if (kind === 'rig') {
    // The existing composition pick seals the exact rig approval and primary run it was shown.
    const item = byId(arr(obj(obj(project.interview).post).items), 'post_composition');
    const binding = obj(obj(obj(item.guide).choice).set);
    const file = join(dir, String(binding.path));
    const set = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    const context = obj(set.context);
    context.target = target;
    context.run = node.run!;
    const bytes = JSON.stringify(set);
    writeFileSync(file, bytes);
    binding.sha256 = sha256(bytes);
  }
  save(dir, project);
  if (kind === 'parts') {
    expect(structureSnapshotCommand([dir]).exit).toBe(0);
    const path = `evidence/structure/current-parts/${String(target.record_sha256)}.json`;
    approval.structure = { path, sha256: sha256(readFileSync(join(dir, path))) };
    save(dir, project);
  }
  return { runPath, finish: laterFinish };
}

function directionWithReceipts(buildFinish: string, renderFinish: string): string {
  const stamps: Record<string, string> = {};
  for (const [path, finish] of [[directionBuildRun, buildFinish], [directionRenderRun, renderFinish]] as const) {
    const stamp = JSON.parse(readFileSync(join(TEMPLATES_DIR, 'example-current', path), 'utf8')) as JsonObject;
    stamp.started_at = new Date(Date.parse(earlierFinish) - 1_000).toISOString();
    stamp.finished_at = finish;
    stamps[path] = JSON.stringify(stamp);
  }
  return fixture(project => {
    rewindToRecordedDirection(project);
    const node = directionOf(project);
    for (const [path, bytes] of Object.entries(stamps)) bindDirectionStamp(node, path, bytes);
    obj(directionApprovalOf(project).target).record_sha256 = currentRecordHash(node);
  }, currentExample, { ...stamps, 'words.txt': words });
}

test.each([directionBuildRun, directionRenderRun])('direction signoff uses the later finish from %s', laterPath => {
  const buildIsLater = laterPath === directionBuildRun;
  const dir = directionWithReceipts(buildIsLater ? laterFinish : earlierFinish, buildIsLater ? earlierFinish : laterFinish);
  expect(checkProject(dir)).toMatchObject({ stage: 'direction', refusals: [], warnings: [] });

  const args = (said: string) => ['direction-review', dir, '--by', 'owner', '--json',
    '--owner-chat', join(dir, 'words.txt'), '--said-at', said, '--relayed-by', 'operator'];
  refusesUnchanged(dir, 'SIGNOFF_PREDATES_OUTPUT', () => signoffCommand(args(betweenFinishes)));
  expect(signoffCommand(args(String(directionOf(load(dir)).at))).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });

  const stored = load(dir);
  const index = arr(stored.signoffs).length - 1;
  obj(arr(stored.signoffs)[index]).said_at = betweenFinishes;
  expect(checkProject(dir, stored).refusals).toContainEqual(expect.objectContaining({
    code: 'SIGNOFF_PREDATES_OUTPUT', path: `signoffs[${index}].said_at`, message: expect.stringContaining(laterPath),
  }));
});

test('a stored pre-cutoff direction signoff warns when owner words predate the verified render finish', async () => {
  const dir = directionWithReceipts(earlierFinish, laterFinish);
  const now = testClock.now();
  const project = load(dir);
  const node = directionOf(project);
  const files = treeFiles(dir, 'outputs/direction');
  expect(node.files).toEqual(files);
  node.files_sha256 = outputSetHash(files);
  // The writer probe uses a pre-cutoff clock. Keep the corrections contract live
  // at that instant and retain the direction's recorded time for the advance.
  obj(project.corrections_contract).adopted_at = earlierFinish;
  const approval = directionApprovalOf(project);
  const target = obj(approval.target);
  target.record_sha256 = currentRecordHash(node);
  target.files_sha256 = node.files_sha256;
  const original = signoffIdentity(approval);
  save(dir, project);
  expect(checkProject(dir)).toMatchObject({ stage: 'direction', refusals: [], warnings: [] });

  await withExampleReviewJob(dir, async publish => {
    await publish('direction', now);
    const publication = acknowledgedDirectionCitation(dir, load(dir));
    expect(publication).toBeDefined();
    expect(advanceCommand(['accepted', dir]).exit).toBe(0);
    const accepted = obj(arr(load(dir).advances).at(-1));
    expect(accepted).toMatchObject({ from_stage: 'direction', stage: 'accepted', at: new Date(now).toISOString() });
    expect(accepted.signoff).toEqual(original);
    expect(accepted.direction_publication).toEqual(publication!);
  });

  // Insert the older signature after acceptance so the move still names the original.
  const accepted = load(dir);
  // Model a signoff relayed by Create 3.0.0, which did not stamp relay_chronology_checked.
  const { relay_chronology_checked: _stamp, ...releaseEraApproval } = approval;
  accepted.signoffs = [{ ...releaseEraApproval, at: new Date(outputTimingCutoff - 1).toISOString(), said_at: betweenFinishes },
    ...arr(accepted.signoffs)];
  save(dir, accepted);

  const result = checkProject(dir);
  expect(result.refusals).toEqual([]);
  expect(result.warnings).toEqual([expect.objectContaining({
    code: 'SIGNOFF_PREDATES_OUTPUT', path: 'signoffs[0].said_at', message: expect.stringContaining('no action is needed'),
  })]);

  testClock.set(outputTimingCutoff - 1);
  refusesUnchanged(dir, 'SIGNOFF_PREDATES_OUTPUT', () => signoffCommand(['direction-review', dir, '--by', 'owner',
    '--owner-chat', join(dir, 'words.txt'), '--said-at', betweenFinishes, '--relayed-by', 'operator']));
}, 70_000);

const unavailableDirectionStamps: [string, (dir: string, node: JsonObject) => void][] = [
  ['is missing', dir => rmSync(join(dir, directionRenderRun))],
  ['is unbound', (_dir, node) => { node.files = arr(node.files).filter(file => obj(file).path !== directionRenderRun); }],
  ['fails the SHA-256 check', dir => {
    const file = join(dir, directionRenderRun);
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n`);
  }],
  ['has no finished_at', (dir, node) => {
    const file = join(dir, directionRenderRun);
    const stamp = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    delete stamp.finished_at;
    const bytes = JSON.stringify(stamp);
    writeFileSync(file, bytes);
    bindDirectionStamp(node, directionRenderRun, bytes);
  }],
];

test.each(unavailableDirectionStamps)('direction timing uses the build receipt when the render receipt %s', (_name, edit) => {
  const dir = directionWithReceipts(earlierFinish, laterFinish);
  const project = load(dir);
  expect(project.stage).toBe('direction');
  const node = directionOf(project);
  const signature = directionApprovalOf(project);
  const timing = () => currentSignoffTimingFinding(dir, project, signature, 'signoffs[0]');
  signature.said_at = betweenFinishes;
  expect(timing()).toMatchObject({ code: 'SIGNOFF_PREDATES_OUTPUT', message: expect.stringContaining(directionRenderRun) });

  edit(dir, node);
  obj(signature.target).record_sha256 = currentRecordHash(node);
  expect(timing()).toBeUndefined();
  signature.said_at = new Date(Date.parse(earlierFinish) - 1).toISOString();
  expect(timing()).toMatchObject({ code: 'SIGNOFF_PREDATES_OUTPUT', message: expect.stringContaining(directionBuildRun) });
});

test('direction signoff stays valid with both canonical receipts absent', () => {
  const dir = fixture(project => {
    rewindToRecordedDirection(project);
    const node = directionOf(project);
    node.files = arr(node.files).filter(file => obj(file).path !== directionBuildRun && obj(file).path !== directionRenderRun);
    obj(directionApprovalOf(project).target).record_sha256 = currentRecordHash(node);
  }, currentExample, { 'words.txt': words });
  for (const path of [directionBuildRun, directionRenderRun]) rmSync(join(dir, path));
  expect(signoffCommand(['direction-review', dir, '--by', 'owner', '--json',
    '--owner-chat', join(dir, 'words.txt'), '--said-at', String(directionOf(load(dir)).at), '--relayed-by', 'operator']).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ stage: 'direction', refusals: [], warnings: [] });
});

test.each(['--owner-chat', '--said-at', '--relayed-by'])('current relay without %s refuses before writing', omitted => {
  const dir = setup('rig-review');
  recordFixtureOutput(dir, 'rig');
  refusesUnchanged(dir, 'OWNER_CHAT_INVALID', () => signoffCommand(relayArgs(dir, 'rig-review', omitted)));
});

test.each(['rig', 'direction'] as const)('current.%s signing refuses a raw verbatim file', kind => {
  const stage = kind === 'rig' ? 'rig-review' : 'direction-review';
  const dir = setup(kind === 'rig' ? 'rig-review' : 'post');
  recordFixtureOutput(dir, kind);
  if (kind === 'direction') enterCurrentDirection(dir);
  refusesUnchanged(dir, 'OWNER_CHAT_REQUIRED', () => signoffCommand([stage, dir, '--by', 'owner', '--verbatim-file', join(dir, 'words.txt')]));
});

test.each(['verbatim', 'said_at', 'relayed_by'])('check refuses a persisted current relay missing %s', field => {
  const dir = setup('rig-review');
  recordFixtureOutput(dir, 'rig');
  signoffCommand(relayArgs(dir, 'rig-review'));
  const project = load(dir);
  const index = arr(project.signoffs).length - 1;
  delete obj(arr(project.signoffs)[index])[field];
  expect(checkProject(dir, project).refusals).toContainEqual(expect.objectContaining({
    code: 'OWNER_CHAT_INVALID', path: `project.json.signoffs[${index}]`,
  }));
});

test('numbered relay and --version signoff refuse with NUMBERED_WRITER_REMOVED before writing', () => {
  const dir = setup('rig-review', true);
  refusesUnchanged(dir, 'NUMBERED_WRITER_REMOVED', () => signoffCommand([...relayArgs(dir, 'rig-review'), '--version', '2']));
});

test('stored numbered signoff still checks clean with raw verbatim for the accepted version', () => {
  const dir = fixture();
  const at = withdrawSignature(dir, 'rig-review');
  testClock.set(at);
  writeFileSync(join(dir, 'words.txt'), words);
  refusesUnchanged(dir, 'NUMBERED_WRITER_REMOVED', () =>
    signoffCommand(['rig-review', dir, '--by', 'owner', '--verbatim-file', join(dir, 'words.txt'), '--version', '2', '--json']));
  const signed = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/historical-review/main/rig-review-v2-raw-verbatim.json'), 'utf8')) as JsonObject;
  const project = load(dir);
  project.signoffs = [...arr(project.signoffs), signed];
  save(dir, project);
  expect(signed).toMatchObject({ verbatim: words, target: { version: 2, verdict: 'versions[1].verdicts[0]' } });
  expect(checkProject(dir).refusals).toEqual([]);
});

test('current relay requires its current output even when a numbered verdict was accepted', () => {
  const dir = fixture();
  testClock.set(writtenAt);
  writeFileSync(join(dir, 'words.txt'), words);
  const project = load(dir);
  project.current = {};
  save(dir, project);
  refusesUnchanged(dir, 'SIGNOFF_TARGET_STALE', () => signoffCommand(relayArgs(dir, 'rig-review')));
  recordFixtureOutput(dir, 'rig');
  refusesUnchanged(dir, 'NUMBERED_WRITER_REMOVED', () => signoffCommand([...relayArgs(dir, 'rig-review'), '--version', '2']));
});

test('current CLI rejects --version before relay and assemble-only draft validation', () => {
  const dir = setup('rig-review');
  const project = load(dir);
  const draftId = 'legacy-draft';
  project.drafts = [...arr(project.drafts ?? []), { id: draftId, layout: 'assemble-only' }];
  project.current = {};
  save(dir, project);
  const record = join(dir, 'project.json');
  const before = readFileSync(record);
  for (const args of [
    ['rig-review', dir, '--by', 'owner', '--version', '2'],
    [...relayArgs(dir, 'rig-review'), '--version', draftId],
  ]) {
    const result = Bun.spawnSync([process.execPath, ...clockedCli(), 'signoff', ...args], { stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toMatch(/^rig-create: NUMBERED_WRITER_REMOVED: project\.json: signoff --version was removed/);
    expect(result.stdout.toString()).toBe('');
    expect(readFileSync(record)).toEqual(before);
  }
});

test('current direction must predate a historical direction-review advance and can be replaced after the move', () => {
  const dir = setup('post');
  const candidate = () => {
    const project = load(dir);
    plantHistoricalAdvance(dir, project, 'direction-review', testClock.now());
    return project;
  };
  const refuses = () => {
    const path = join(dir, 'project.json');
    const before = readFileSync(path);
    const report = checkProject(dir, candidate(), { forwardWrite: true });
    expect(report.refusals).toContainEqual(expect.objectContaining({ code: 'DIRECTION_REVIEW_POST_MISSING' }));
    expect(readFileSync(path)).toEqual(before);
  };
  refuses();
  recordFixtureOutput(dir, 'direction');
  testClock.set('2026-11-25T00:59:59Z');
  refuses();
  testClock.set(writtenAt);
  const project = candidate();
  expect(checkProject(dir, project, { forwardWrite: true }).refusals).toEqual([]);
  save(dir, project);
  expect(checkProject(dir).refusals).toEqual([]);
  const { advances } = load(dir);

  testClock.set('2026-11-25T02:00:00Z');
  recordFixtureOutput(dir, 'direction', testClock.iso());
  expect(load(dir).advances).toEqual(advances);
  expect(checkProject(dir).refusals).toEqual([]);
});

test('a numbered historical move keeps its numbered evidence rules after current is recorded', () => {
  const dir = fixture(project => {
    project.stage = 'post';
    project.signoffs = arr(project.signoffs).filter(entry => obj(entry).stage !== 'direction-review');
  });
  testClock.set(writtenAt);
  const project = load(dir);
  plantHistoricalAdvance(dir, project, 'direction-review', testClock.now());
  expect(checkProject(dir, project, { forwardWrite: true }).refusals).toEqual([]);
  save(dir, project);
  const contract = { schema: DIRECTION_CONTRACT, adopted_at: builtAt, grandfathered_posts: [] };
  const findings = (candidate: JsonObject) => checkProject(dir, candidate).refusals.filter(finding => finding.code === 'DIRECTION_REVIEW_POST_MISSING');
  const numberedRefusals = findings({ ...project, direction_contract: contract });
  expect(numberedRefusals).toHaveLength(1);

  testClock.set('2026-11-25T02:00:00Z');
  recordFixtureOutput(dir, 'direction', testClock.iso());
  expect(checkProject(dir).refusals).toEqual([]);
  expect(findings({ ...load(dir), direction_contract: contract })).toEqual(numberedRefusals);
});

test('signoff --from-review is retired, while check still validates a stored numbered target alongside current', () => {
  const dir = realpathSync(fixture());
  const storedNumbered = structuredClone(arr(load(dir).signoffs).map(obj).find(s => s.stage === 'rig-review')!);
  recordFixtureOutput(dir, 'rig');
  const at = withdrawSignature(dir, 'rig-review');
  const jobId = 'synthetic-signoff-job';
  const origin = 'http://127.0.0.1:43123';
  const reviewer = { id: 'owner', role: 'owner' } as const;
  const identity = currentJobIdentity({ root: dir, stateDir: 'unused-state', fingerprint: 'synthetic', reviewer }, dir);
  writePrivateJson(join(dir, JOB_BINDING_FILE), { schema: 'rig-create/job-binding@1', identity, jobId, origin, fetchCapability: 'synthetic-read-grant' }, true);
  const project = load(dir);
  project.review_job = { jobId, origin };
  save(dir, project);
  const before = readFileSync(join(dir, 'project.json'));
  expect(() => rawSignoff(['rig-review', dir, '--from-review', 'sign-rig', '--json'], testClock.now()))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_FROM_REVIEW_REMOVED', exitCode: 2 }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);

  const seeded = load(dir);
  seeded.signoffs = [...arr(seeded.signoffs), { ...storedNumbered, at }];
  save(dir, seeded);
  expect(checkProject(dir).refusals).toEqual([]);
  const after = load(dir);
  expect(after.current).toEqual(project.current);
  obj(arr(after.versions)[1]).verdicts = [];
  expect(checkProject(dir, after).refusals).toContainEqual(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', path: `signoffs[${arr(after.signoffs).length - 1}].target`,
  }));
});
