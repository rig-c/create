import { afterAll, afterEach, expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { JOB_CHEST_LANDMARKS_ACT_SCHEMA, JOB_COMMENTS_ACT_SCHEMA, parseCommentsAct, startJobHost, type JobOwnerHost, type JobVerdict } from '@rig-c/review/job-host';
import { collectItems } from '../../src/check.ts';
import { optionContext } from '../../src/choices.ts';
import { directionHash, objects } from '../../src/direction.ts';
import { acknowledgePublication, enqueuePublication, jobHash, JOB_BINDING_FILE, jobHostStateRoot, readWriterBinding, writePrivateJson, type WriterBinding } from '../../src/job-outbox.ts';
import { currentJobIdentity, partsEnumerator, prepareLiveManifest, readPublished, readRecordPublished } from '../../src/job-publication.ts';
import { CORRECTION_LEGACY_VIEW_SINCE } from '../../src/corrections.ts';
import { stepHash } from '../../src/step-hash.ts';
import type { JsonObject } from '../../src/templates.ts';
import { inputCommand, planCommand, signoffCommand, stepStatusCommand, testClock } from '../clock.ts';
import { seedHistoricalVerdictAct, seedHistoricalPendingAsk } from '../historical-review-fixture.ts';
import { seedRetainedDirectionPost, seedRetainedScene } from '../numbered-seed.ts';
import { composeFixture, composeRunFixture } from '../direction-compose-fixture.ts';
import { plantHistoricalAdvance, plantLegacyReopen, fixture } from '../fixtures.ts';
import { copyWithRunningCreatePin, copyWithRunningPins } from '../copied-create-pin.ts';
import { meshEdits } from '../mesh-edit-fixture.ts';
import { retainRigPublicationGeneration } from '../publication-generation-fixture.ts';
import { historicalVerdictCommandPath, startHistoricalVerdictWorker } from '../review-host-fixture.ts';
import { EXAMPLE_REOPEN_AT } from '../../scripts/example-time.ts';

const directories: string[] = [];
const hosts: JobOwnerHost[] = [];
let verdictWorker: ReturnType<typeof startHistoricalVerdictWorker> | undefined;

export const legacyMeshCutoff = Date.parse(CORRECTION_LEGACY_VIEW_SINCE);
export const historicalMeshAt = new Date(legacyMeshCutoff - 2_000).toISOString();

export function registerCleanup(): void {
  afterAll(async () => {
    const worker = verdictWorker;
    verdictWorker = undefined;
    await worker?.stop();
  });
  afterEach(() => {
    for (const host of hosts.splice(0)) host.stop();
    for (const root of directories.splice(0)) {
      if (existsSync(root)) rmSync(jobHostStateRoot(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
    testClock.reset();
  });
}

export function temporary(prefix: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  directories.push(root);
  return root;
}

export function projectAt(root: string): JsonObject { return JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')); }

export function putProject(root: string, value: JsonObject): void { writeFileSync(join(root, 'project.json'), `${JSON.stringify(value, null, 2)}\n`); }

export function historicalAdvance(root: string, stage: string): void {
  const project = projectAt(root);
  // Step-status can translate the stored cursor while the numbered post still owns the old boundary.
  const latest = (project.advances as JsonObject[]).at(-1);
  if (stage === 'direction-review' && project.stage === 'motion' && latest?.stage === 'post') project.stage = 'post';
  plantHistoricalAdvance(root, project, stage, testClock.now());
  putProject(root, project);
}

export function reviewVerdictReceipts(project: JsonObject): JsonObject[] {
  return (project.review_acts as JsonObject[]).filter(entry => entry.schema === 'rig-create/review-act@1'
    && typeof entry.bytes === 'string' && JSON.parse(entry.bytes).kind === 'review-verdict');
}

export async function published(checkpoint = '3-rig-review', n = 1, role: 'owner' | 'delegate' = 'owner', words = '  Synthetic approval.\r\n', verdict: JobVerdict = 'approved', generation = 1, legacySubjects = false, existing?: { root: string; rigVersion: number; reader?: typeof readPublished },
  extraValue?: (root: string, source: JsonObject, publication: JsonObject) => JsonObject,
  attachable?: 'package-only' | 'record-and-package', reviewerId = 'synthetic-reviewer') {
  // Keep authored moves after the fixture and before the live host's receipts.
  if (!existing) testClock.set(EXAMPLE_REOPEN_AT);
  const root = existing?.root ?? temporary('create-act-project-');
  const versionNumber = n === 1 ? existing?.rigVersion ?? 1 : n;
  if (!existing) copyWithRunningPins(join(import.meta.dir, '../../templates/example-chain/checkpoints', checkpoint), root);
  if (n === 2 && !existing) {
    mkdirSync(join(root, 'inputs'), { recursive: true });
    for (const path of ['inputs/background.png', 'evidence/scene-citations.json', 'evidence/direction-input.json']) {
      cpSync(join(import.meta.dir, '../../templates/example-chain', path), join(root, path));
    }
    inputCommand(['add', 'inputs/background.png', root, '--origin', 'synthetic plate']);
    seedRetainedScene(['write', '--rig', '1', '--background', 'inputs/background.png', '--citations-file', 'evidence/scene-citations.json', root], testClock.now());
    seedRetainedDirectionPost(['write', '2', root, '--file', 'evidence/direction-input.json', '--rig', '1'], testClock.now());
    historicalAdvance(root, 'direction-review');
  }
  if (generation === 2) {
    retainRigPublicationGeneration(root, projectAt(root), testClock.now());
  }
  const hidden = temporary('create-act-hidden-');
  // Existing fetch-only fixtures omit the actual host state path.
  const stateDir = join(hidden, 'relocated-state');
  const identity = currentJobIdentity({ root, stateDir, fingerprint: 'rig-create/live-review/1', reviewer: { id: reviewerId, role },
    ...(attachable === 'record-and-package' ? { publicationMode: attachable } : {}) }, root);
  const stage = n === 1 ? 'rig-review' : 'direction-review';
  const baseReader = existing?.reader ?? readPublished;
  const reader: typeof readPublished = async input => {
    const context = await baseReader(input);
    const subjects = [...context.subjects];
    if (!subjects.some(subject => subject.kind === 'review-verdict' && subject.stage === stage)) {
      subjects.push({ kind: 'review-verdict', stage });
    }
    if (legacySubjects) subjects.push({ kind: 'signoff', stage: 'rig-review' });
    return { ...context, subjects };
  };
  let writerGrant: Pick<WriterBinding, 'jobId' | 'origin' | 'fetchCapability'> | undefined;
  const host = await startJobHost({ ...identity, partsEnumerator, readPublished: reader,
    ...(attachable === 'record-and-package' ? { readRecordPublished } : {}),
    installWriterBinding: grant => {
      if (attachable) writerGrant = grant;
      else writePrivateJson(join(root, JOB_BINDING_FILE), {
        schema: 'rig-create/job-binding@1', identity: { ...identity, stateDir: 'not-given-to-writer' }, ...grant,
      }, true);
    } });
  hosts.push(host);
  if (attachable) {
    if (!writerGrant || !host.attachment) throw Error('Review did not install an attachable writer grant');
    writePrivateJson(join(root, JOB_BINDING_FILE), {
      schema: 'rig-create/job-binding@1', identity, ...writerGrant, listenerIncarnation: host.attachment.listenerIncarnation,
    }, true);
  }
  const project = projectAt(root);
  project.review_job = { jobId: host.session.jobId, origin: host.origin };
  putProject(root, project);
  const path = prepareLiveManifest(root, project, versionNumber);
  async function agent(verb: string, fields: object) {
    const response = await host.ports.handleJobApi(new Request(`${host.origin}/jobs/${host.session.jobId}/api`, {
      method: 'POST', headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
      body: JSON.stringify({ schema: 'rig-review/job-api@2', verb, jobId: host.session.jobId, requestId: randomUUID(),
        expectedGeneration: host.session.status().generation, idempotencyKey: randomUUID(), ...fields }),
    }));
    const result = await response.json() as { ok: boolean; error?: { code: string }; value: JsonObject };
    expect(result.error?.code).toBeUndefined();
    expect(result.ok).toBe(true);
    return result.value;
  }
  const selector = n === 1 ? { kind: 'rig', version: versionNumber } : { kind: 'post', version: n, rigVersion: existing?.rigVersion ?? 1 };
  const entry = enqueuePublication(root, readWriterBinding(root)!, { path, selector: selector as NonNullable<Parameters<typeof enqueuePublication>[2]['selector']> });
  const publication = await agent('publish', { result: { path, selector }, freeze: { kind: 'producer-held', holdId: 'synthetic-freeze', record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) } } });
  const subjects = existing ? (await reader({ root, record: { path: 'project.json', sha256: entry.recordHash },
    result: entry.result as Parameters<typeof readPublished>[0]['result'] })).subjects : undefined;
  acknowledgePublication(entry, String(publication.publicationId), Number(publication.generation), 'synthetic-request', subjects);
  rmSync(join(root, '.rig-create-review/outbox'), { recursive: true });
  const ask = seedHistoricalPendingAsk(host, String(publication.publicationId), { kind: 'review-verdict', stage });
  function uiRequest(route: string, value: object) {
    return new Request(`${host.origin}/jobs/${host.session.jobId}/ui/${route}`, { method: 'POST',
      headers: { origin: host.origin, 'X-Review-Capability': host.session.hostCredentials().ui, 'content-type': 'application/json' }, body: JSON.stringify(value) });
  }
  const act = seedHistoricalVerdictAct(host, ask.askId,
    { stage, verdict, words, ...extraValue?.(root, publication.source as JsonObject, publication) },
    n !== 1 ? {} : (() => {
      const png = readFileSync(join(root, 'evidence/setup.png'));
      return { capture: { png: `data:image/png;base64,${png.toString('base64')}`, frame: 'setup',
        binding: { publicationId: publication.publicationId, instanceKey: publication.instanceKey,
          sourceHash: (publication.source as JsonObject).sourceHash, pageId: 'synthetic-page', askId: ask.askId,
          drawGeneration: 1, playerGeneration: 0 } } };
    })());
  testClock.set(Math.max(testClock.now(), Date.parse(act.at)));
  return { root, host, act, hidden, n, agent, uiRequest, publication };
}

export async function command(root: string, actId: string, n = 1, guarded = false, flags = ['--json'],
  preload?: string, historicalAt?: string, isolated = false) {
  const request = { root, actId, version: n, now: testClock.now(), flags, historicalAt };
  if (!guarded && !preload && !isolated) {
    verdictWorker ??= startHistoricalVerdictWorker();
    return verdictWorker.run(request);
  }

  // Preloads must run in a fresh writer, and concurrent consumers must contend across processes.
  const guard = join(root, 'fs-guard.ts');
  if (guarded) writeFileSync(guard, `import {mock} from 'bun:test';
import fs from 'node:fs';
const methods = ['readFileSync','openSync','statSync','lstatSync','realpathSync','existsSync','readdirSync','accessSync','mkdirSync','watch'];
const originals = Object.fromEntries(methods.map(name => [name, fs[name]]));
const wrappers = Object.fromEntries(methods.map(name => [name, (...args) => {
  if (String(args[0]).includes('create-act-hidden-')) throw Error('REVIEW_STATE_ACCESSED');
  return originals[name](...args);
}]));
Object.assign(fs, wrappers);
mock.module('node:fs', () => ({...fs, ...wrappers}));
const original = Bun.spawnSync;
Bun.spawnSync = (args, options) => original([args[0], '--preload', import.meta.path, ...args.slice(1)], options);
`);
  if (guarded) {
    const planted = join(temporary('create-act-hidden-planted-'), 'file');
    const probe = Bun.spawn([process.execPath, '--preload', guard, '-e', `require('node:fs').readFileSync(${JSON.stringify(planted)})`], { stdout: 'pipe', stderr: 'pipe' });
    const [error, exit] = await Promise.all([new Response(probe.stderr).text(), probe.exited]);
    expect(exit).toBe(1); expect(error).toContain('REVIEW_STATE_ACCESSED');
  }
  const child = Bun.spawn([
    process.execPath,
    ...(guarded ? ['--preload', guard] : []),
    ...(preload ? ['--preload', preload] : []),
    historicalVerdictCommandPath,
    JSON.stringify(request),
  ], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, exit };
}

export function seedStoredPackageSignoff(host: JobOwnerHost, publicationId: string, words: string): { actId: string; at: string } {
  const session = host.session as unknown as {
    jobId: string;
    store: { update(jobId: string, rev: null, fn: (row: { data: { generation: number; reviewer: { id: string; role: string }; publications: Record<string, { retained: { source: unknown } }>; asks: Record<string, unknown>; acts: Record<string, unknown> } }) => { data: unknown }): unknown };
    event(data: unknown, value: object): unknown;
  };
  let stored!: { actId: string; at: string };
  session.store.update(session.jobId, null, ({ data }) => {
    data.generation++;
    const askId = randomUUID();
    const source = data.publications[publicationId]!.retained.source;
    const ask = { askId, publicationId, subject: { kind: 'signoff', stage: 'rig-review' }, source, status: 'answered' };
    data.asks[askId] = ask;
    session.event(data, { type: 'pending', ask: { ...ask, status: 'pending' } });
    const at = new Date().toISOString();
    const actId = randomUUID();
    const act = parseCommentsAct({
      schema: JOB_COMMENTS_ACT_SCHEMA, actId, jobId: session.jobId, askId, publicationId,
      authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
      at, kind: 'signoff', source, value: { stage: 'rig-review', decision: 'approved', comments: [{ text: words }] },
    });
    data.generation++;
    data.acts[actId] = act;
    session.event(data, { type: 'act', act });
    stored = { actId, at };
    return { data };
  });
  return stored;
}

export const workingConfig = "working/owner's config.json";
export const frozenConfig = 'evidence/v1/config-source.json';
export const portableConfig = 'derived/review/v1/config.json';

export async function publishedChest(mixed = false, mode: 'package-only' | 'record-and-package' = 'package-only') {
  testClock.set(EXAMPLE_REOPEN_AT);
  const root = temporary('create-chest-act-');
  copyWithRunningCreatePin(join(import.meta.dir, '../../templates/example-chain/checkpoints/3-rig-review'), root);
  const project = projectAt(root);
  const version = (project.versions as JsonObject[])[0]!;
  const pkg = version.review_package as JsonObject;
  const config = JSON.parse(readFileSync(join(root, portableConfig), 'utf8'));
  const bust = { alpha: 0.25, apex_l: [74, 44], apex_r: [54, 44], bone_l: 'body', bone_r: 'body', cleavage: [64, 44] };
  // The existing torso mesh supplies the displayed attachment. Adding a bust spec
  // to this synthetic config exercises Review's actual seed and act contract.
  const { r, segments } = config.meshes.torso;
  config.meshes.torso = { r, segments, contour: { tolerance: 1, margin: 1, spacing: 4, bust } };
  const portable = JSON.stringify(config, null, 2) + '\n';
  const working = JSON.stringify(config) + '\n';
  const sha256 = jobHash(working);
  mkdirSync(join(root, 'working'));
  for (const path of [workingConfig, frozenConfig]) writeFileSync(join(root, path), working);
  for (const path of [portableConfig, 'evidence/v1/config.json']) writeFileSync(join(root, path), portable);
  version.registration = { config_source: { path: frozenConfig, sha256 } };
  const configPath = 'evidence/v1/config.json';
  const configSeal = { path: configPath, sha256: jobHash(portable) };
  (version.provenance as JsonObject).config = { ...configSeal, bytes: Buffer.byteLength(portable) };
  pkg.config = configSeal;
  (pkg.files as JsonObject[]).find(row => row.path === 'config.json')!.sha256 = configSeal.sha256;
  putProject(root, project);

  let withSeed = true;
  const reader: typeof readPublished = async input => {
    const context = await readPublished(input);
    if (withSeed) return context;
    const { chestLandmarks: _, ...withoutSeed } = context;
    return withoutSeed;
  };
  const publishChestVersion = (n: number) => published('3-rig-review', 1, 'owner', '', 'changes-requested', 1, false,
    { root, rigVersion: n, reader }, (root, source, publication) => {
      const seeds = publication.chestLandmarks as JsonObject[];
      expect(seeds).toHaveLength(1);
      expect(seeds[0]!.source).toMatchObject({ configHash: configSeal.sha256 });
      const seed = seeds[0]!;
      const { frame, hash } = seed.source as JsonObject;
      const { height, width } = frame as JsonObject;
      // In canonical key order for Review's own request digest.
      const edit = { attachment: seed.attachment, basis: 'setup',
        bust: { ...bust, apex_l: [75, 44] },
        skin: seed.skin, slot: seed.slot, source: { frame: { height, width }, hash } };
      return { chestLandmarks: [{ edit, sha256: jobHash(JSON.stringify(edit)) }], ...(mixed ? { meshEdits: meshEdits(root, source) } : {}) };
    }, mode);
  const view = await publishChestVersion(1);
  expect(view.act.schema).toBe(JOB_CHEST_LANDMARKS_ACT_SCHEMA);
  async function publishWithoutSeed() {
    withSeed = false;
    const path = prepareLiveManifest(root, projectAt(root), 1);
    return view.agent('publish', { result: { path, selector: { kind: 'rig', version: 1 } },
      freeze: { kind: 'producer-held', holdId: 'synthetic-later-freeze', record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) } } });
  }
  return { ...view, working, sha256, publishWithoutSeed, publishChestVersion };
}

export function treeSnapshot(root: string): Record<string, string> {
  const entries: Record<string, string> = {};
  function walk(dir: string) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        entries[path] = 'directory';
        walk(path);
      } else {
        entries[path] = entry.isSymbolicLink() ? `link:${readlinkSync(join(root, path))}` : jobHash(readFileSync(join(root, path)));
      }
    }
  }
  walk('');
  return entries;
}

/** Inject consumer API responses without materializing a saved Review export. */
export function fetchAdapter(root: string, act: { jobId: string }, raw: string | (() => string), png?: Buffer) {
  root = realpathSync(root);
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    if (request.headers.get('accept') === 'image/png') {
      return png === undefined ? new Response(null, { status: 404 }) : new Response(new Uint8Array(png));
    }
    const text = typeof raw === 'string' ? raw : raw();
    if (request.headers.get('accept') === 'application/json') {
      const body = await request.json() as { requestId: string };
      return Response.json({ schema: 'rig-review/job-api@2', verb: 'fetch-act', jobId: act.jobId,
        requestId: body.requestId, ok: true, value: JSON.parse(text) });
    }
    return new Response(text, { headers: { 'content-type': 'application/vnd.rig-review.act+json' } });
  } });
  try {
    const binding = readWriterBinding(root)!;
    expect(binding.jobId).toBe(act.jobId);
    binding.origin = `http://127.0.0.1:${server.port}`;
    writePrivateJson(join(root, JOB_BINDING_FILE), binding, true);
    const project = projectAt(root);
    (project.review_job as JsonObject).origin = binding.origin;
    putProject(root, project);
    return server;
  } catch (error) {
    server.stop(true);
    throw error;
  }
}

/** A comments fixture binds the actual published files and captured still. */
export function commentsVerdict(act: Awaited<ReturnType<typeof published>>['act'], n: 1 | 2 = 1): JsonObject {
  // act@10 answers no ask; this fixture copies an ask act, so narrow by schema before reading askId.
  return {
    schema: JOB_COMMENTS_ACT_SCHEMA, kind: 'review-verdict', jobId: act.jobId, actId: 'comments-verdict',
    askId: act.askId, publicationId: act.publicationId, authority: act.authority as unknown as JsonObject,
    at: act.at, source: act.source as unknown as JsonObject,
    value: { stage: n === 1 ? 'rig-review' : 'direction-review', verdict: 'approved', comments: [{ text: '  First\r\n' }, { text: 'Second' }] },
    ...('still' in act && act.still ? { still: act.still as unknown as JsonObject } : {}),
  };
}

export async function publishedComposed(extraValue?: Parameters<typeof published>[8]) {
  const f = composeFixture();
  directories.push(f.dir);
  const root = fixture(() => {}, 'example-numbered/example-project.json');
  directories.push(root);
  testClock.set(EXAMPLE_REOPEN_AT);
  writeFileSync(join(root, 'words.txt'), 'Revise the synthetic composed take.');
  plantLegacyReopen(root, 'post-interview', { by: 'user', wordsFile: join(root, 'words.txt') });
  for (const name of ['background.png', 'foreground.png']) {
    cpSync(join(f.dir, name), join(root, name));
    inputCommand(['add', name, root, '--origin', 'synthetic plate']);
  }
  const project = projectAt(root);
  const accepted = objects(project.versions).find(v => v.n === 2)!;
  const pkg = accepted.review_package as JsonObject;
  accepted.outputs = [...objects(accepted.outputs), ...objects(pkg.files).filter(row => typeof row.path === 'string' && row.path.startsWith('out/')
    && (['parts.json', 'rig/rig.json', 'rig/motion.json'].includes(row.path.slice(4)) || row.path.startsWith('out/rig/images/')))
    .map(row => ({ path: `${String(pkg.from)}/${String(row.path).slice(4)}`, sha256: row.sha256! }))];
  const context = optionContext(project, 'post-interview', testClock.now(), root);
  const items = collectItems(project, { collection: null });
  for (const [id, value] of [['post_composition', { compose: f.value }], ['post_timing', { seconds: 4, loop: true, beats: [] }]] as const) {
    const item = items.find(i => i.id === id)!;
    const old = structuredClone(item.raw as JsonObject);
    const answer = item.raw as JsonObject;
    const oldChoice = answer.choice as JsonObject;
    const set = JSON.parse(readFileSync(join(root, String((oldChoice.set as JsonObject).path)), 'utf8')) as JsonObject;
    set.id = `composed-${id}`; set.context = context; set.drafted_at = testClock.iso();
    const shown = { label: `Use the synthetic composed ${id}`, effect: 'Keep the declared composed take.' };
    const selected = objects(objects(set.asks)[0]!.options).find(o => o.id === 'keep')!;
    selected.label = shown.label; selected.effect = shown.effect;
    selected.fragment = value as unknown as JsonObject;
    const path = `evidence/interview/composed-${id}.json`;
    const bytes = Buffer.from(JSON.stringify(set));
    writeFileSync(join(root, path), bytes);
    item.record.history = [...objects(item.record.history), old];
    answer.at = testClock.iso(); answer.value = value as unknown as JsonObject;
    answer.verbatim = `${shown.label}\n${shown.effect}`;
    answer.choice = { ...oldChoice, set: { path, sha256: directionHash(bytes) }, picks: [{ ask: id, option_id: 'keep', shown }] };
  }
  putProject(root, project);
  // The owner reopened completed work. Replace only the definitions whose answers changed.
  const plan = project.plan as JsonObject;
  const replacements = [...objects(plan.replaced)];
  for (const id of ['timing', 'composition']) {
    const step = objects(plan.steps).find(candidate => candidate.id === id)!;
    testClock.set(testClock.now() + 1_000);
    expect(planCommand(['remove', id, root, '--by', 'agent']).exit).toBe(0);
    replacements.push({ step, sha256: stepHash(step), action: 'removed', at: testClock.iso(), by: 'agent' });
    testClock.set(testClock.now() + 1_000);
    expect(planCommand(['add', id, root, '--by', 'agent', '--phase', String(step.phase), '--order', String(step.order),
      '--does', String(step.does), '--produces', String(step.produces), '--rests-on', (step.rests_on as string[]).join(','),
      '--bar', String(step.bar)]).exit).toBe(0);
  }
  expect((projectAt(root).plan as JsonObject).replaced).toEqual(replacements);
  testClock.set(Date.parse(EXAMPLE_REOPEN_AT) + 60_000);
  signoffCommand(['post-interview', root, '--by', 'user', '--verbatim-file', join(root, 'words.txt')]);
  historicalAdvance(root, 'post');
  for (const step of ['camera', 'timing', 'composition']) {
    for (const status of ['in-progress', 'done']) {
      stepStatusCommand([step, status, root, '--by', 'agent']);
    }
  }
  cpSync(join(f.dir, 'compose-out'), join(root, 'compose-out'), { recursive: true });
  cpSync(join(f.dir, 'compose.scene.json'), join(root, 'compose.scene.json'));
  writeFileSync(join(root, 'compose-out/compose-run.json'), JSON.stringify(composeRunFixture(root, projectAt(root), 2, f.scene)));
  const doc = structuredClone(f.doc);
  doc.rig = { version: 2 };
  const citations = doc.citations as JsonObject;
  for (const [key, id] of [['camera', 'camera_depth'], ['timing', 'post_timing'], ['composition', 'post_composition']]) {
    citations[key!] = { guide: id!, asks: [id!], quote: (items.find(i => i.id === id)!.raw as JsonObject).verbatim! };
  }
  writeFileSync(join(root, 'evidence/composed-direction.json'), JSON.stringify(doc));
  seedRetainedDirectionPost(['write', '5', root, '--file', 'evidence/composed-direction.json', '--rig', '2', '--compose-out', 'compose-out', '--compose-scene', 'compose.scene.json'], testClock.now());
  historicalAdvance(root, 'direction-review');
  return published('4-direction-post', 5, 'owner', '  Synthetic composed approval.\r\n', 'approved', 1, false, { root, rigVersion: 2 }, extraValue);
}
