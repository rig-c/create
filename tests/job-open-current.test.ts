import { afterAll, afterEach, expect, test } from 'bun:test';
import { encodePng } from '@rig-c/core/plate';
import { JOB_API_SCHEMA, startJobHost, type JobPublishedChestLandmark } from '@rig-c/review/job-host';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, posix } from 'node:path';
import { shellWord } from '../src/shell-word.ts';
import { asArray, checkProject, isObject, type CheckReport } from '../src/check.ts';
import { main } from '../src/cli.ts';
import { currentFileBinding, outputSetHash, RIG_PARTS_MEMBERSHIP_CHANGED, treeFiles } from '../src/current.ts';
import {
  enqueuePublication,
  JOB_BINDING_FILE,
  jobHash,
  jobHostStateRoot,
  jobPrivateRoot,
  publicationVersionHash,
  readWriterBinding,
  writePrivateJson,
  type AcknowledgedPublication,
  type WriterBinding,
} from '../src/job-outbox.ts';
import {
  CURRENT_LIVE_MANIFEST,
  JOB_ENUMERATOR_ID,
  JOB_READER_ID,
  currentJobIdentity,
  inspectCurrentPublication,
  partsEnumerator,
  prepareCurrentManifest,
  prepareLiveManifest,
  readPublished,
  writeCurrentManifest,
} from '../src/job-publication.ts';
import { gitSpawnError, SPAWN_MAX_BUFFER, spawnGitSync } from '../src/git-spawn.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { ownerLanguageCommand } from '../src/owner-language-writer.ts';
import { commitCurrentPublication, resolvePublishedRecordCommit } from '../src/project-step-commit.ts';
import { reviewedPartsAct } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { createFixtureStore } from './fixture-cache.ts';
import { run, treeDigest } from './helpers.ts';
import { interruptWriterCommit } from './history-recovery-fixture.ts';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';

const CLI = join(import.meta.dir, '../src/cli.ts');
const EXAMPLE_CURRENT = join(import.meta.dir, '../templates/example-current');
const NOW = EXAMPLE_NOW;
const CHEST_CONFIG = 'specs/rig/chest-config.json';
const DEFAULT_RIG_CONFIG = 'specs/rig/config.json';
const CHEST_PARTS = 'outputs/parts/rig';
const CHEST_RIG_NEXT = 'outputs/rig.next';
const CHEST_MODEL = 'outputs/rig/check/build/skeleton.model.json';
const CHEST_BUST = { apex_r: [52, 76], apex_l: [76, 76], cleavage: [64, 76] } satisfies JobPublishedChestLandmark['bust'];
const CHEST_SOURCE = 'inputs/painting.png';
const CHEST_REQUIREMENTS = 'specs/rig/interview-requirements.json';
const CHEST_LAYERS = 'derived/chest-layers';
const CHEST_ASSEMBLE = 'specs/rig/chest-assemble.json';
const CHEST_POINTS = 'specs/rig/chest-landmarks.json';
const CHEST_PROPOSAL = 'scratch/chest-proposal';
const PENDING_CHEST_PARTS = 'outputs/parts.next';
const CHEST_PARTS_COMMANDS = [
  `rig-parts assemble --source ${CHEST_SOURCE} --full ${CHEST_LAYERS} --config ${CHEST_ASSEMBLE} --out ${PENDING_CHEST_PARTS}`,
  `rig-parts check-parts --parts ${PENDING_CHEST_PARTS}/rig --out ${PENDING_CHEST_PARTS}/check`,
];
const CHEST_PROPOSE = `rig-parts propose --parts ${CHEST_PARTS} --source ${CHEST_SOURCE} --out ${CHEST_PROPOSAL} --write-config ${CHEST_CONFIG} --bust-landmarks ${CHEST_POINTS}`;
const CHEST_RIG_COMMANDS = [
  `rig-parts rig --config ${CHEST_CONFIG} --parts ${CHEST_PARTS} --out ${CHEST_RIG_NEXT}`,
  `rig-parts check --rig ${CHEST_RIG_NEXT} --source ${CHEST_SOURCE} --requirements ${CHEST_REQUIREMENTS} --out ${CHEST_RIG_NEXT}/check --page-edges free --pack-shape polygon --no-extremes`,
];
const CHEST_PARTS_FIXTURE = [CHEST_LAYERS, CHEST_ASSEMBLE, PENDING_CHEST_PARTS];
const CHEST_RIG_FIXTURE = [CHEST_CONFIG, CHEST_POINTS, CHEST_PROPOSAL, CHEST_RIG_NEXT];
const chestCache = createFixtureStore();

afterAll(chestCache.cleanup);

const roots: string[] = [];
const opened: { proc: Bun.Subprocess; root: string }[] = [];

function isolatedGitEnv(): Record<string, string> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-current-git-')));
  roots.push(dir);
  const config = join(dir, 'gitconfig');
  writeFileSync(config, '[init]\n\tdefaultBranch = main\n');
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith('GIT_')) env[key] = value;
  }
  return { ...env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
}

afterEach(async () => {
  for (const { proc, root } of opened.splice(0)) {
    if (readWriterBinding(root)) await runCli(root, ['job', 'close', root]);
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
  for (const root of roots.splice(0)) {
    if (existsSync(root)) {
      const state = jobHostStateRoot(root);
      rmSync(state, { recursive: true, force: true });
      if (existsSync(dirname(state))) {
        for (const name of readdirSync(dirname(state))) {
          if (name.startsWith(`${basename(state)}.replaced-`)) {
            rmSync(join(dirname(state), name), { recursive: true, force: true });
          }
        }
      }
      rmSync(jobPrivateRoot(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  }
});

function cloneExampleCurrent(options: { git?: boolean } = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-current-')));
  rmSync(root, { recursive: true, force: true });
  cpSync(EXAMPLE_CURRENT, root, { recursive: true });
  roots.push(root);
  if (options.git) {
    const env = isolatedGitEnv();
    expect(run(['git', 'init', '-q'], root, env).code).toBe(0);
    expect(run(['git', 'config', 'user.name', 'Synthetic Test'], root, env).code).toBe(0);
    expect(run(['git', 'config', 'user.email', 'synthetic@example.invalid'], root, env).code).toBe(0);
    expect(run(['git', 'add', '--', 'project.json', '.gitignore', 'inputs', 'specs', 'outputs/parts'], root, env).code).toBe(0);
    expect(run(['git', 'commit', '-q', '-m', 'init synthetic current fixture'], root, env).code).toBe(0);
  }
  return root;
}

async function runCli(
  root: string,
  args: string[],
  extraEnv: Record<string, string> = {},
  timeout?: number,
): Promise<{ stdout: string; stderr: string; exit: number }> {
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, ...args], {
    cwd: root,
    env: { ...process.env, ...isolatedGitEnv(), ...extraEnv },
    stdout: 'pipe',
    stderr: 'pipe',
    timeout,
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exit };
}

async function openBackground(root: string, options: string[]): Promise<{ url: URL; lines: string[] }> {
  const proc = Bun.spawn(
    [process.execPath, ...jobRuntimeExecArgv(), CLI, 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...options],
    { cwd: root, env: { ...process.env, ...isolatedGitEnv() }, stdout: 'pipe', stderr: 'pipe' },
  );
  opened.push({ proc, root });
  let stderr = '';
  let failedStderr = false;
  let cancelStdout: (() => void) | undefined;
  void (async () => {
    const errReader = proc.stderr.getReader();
    const errDecoder = new TextDecoder();
    try {
      for (;;) {
        const chunk = await errReader.read();
        if (chunk.done) break;
        stderr += errDecoder.decode(chunk.value, { stream: true });
        if (/(?:^|\n)[A-Z][A-Z0-9_]+: /.test(stderr)) {
          failedStderr = true;
          cancelStdout?.();
          break;
        }
      }
    } catch { /* Closed on teardown. */ }
    finally { errReader.releaseLock(); }
  })();
  const reader = proc.stdout.getReader();
  cancelStdout = () => { void reader.cancel(); };
  const decoder = new TextDecoder();
  let text = '';
  while (!/\njob: .*\n$/.test(text) && !failedStderr) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value);
  }
  reader.releaseLock();
  const lines = text.trim().split('\n');
  if (failedStderr || !lines[0]?.startsWith('http://') || !lines.some(line => line.startsWith('job: '))) {
    proc.kill('SIGTERM');
    const code = await proc.exited;
    throw new Error(`job open failed (exit ${code}):\nstdout: ${text}\nstderr: ${stderr}`);
  }
  return { url: new URL(lines[0]!), lines: lines.slice(1) };
}

function latestReceipt(root: string): AcknowledgedPublication {
  const jobId = readWriterBinding(root)!.jobId;
  const receipts = join(jobPrivateRoot(root), 'acknowledged-publications');
  return readdirSync(receipts)
    .map(file => JSON.parse(readFileSync(join(receipts, file), 'utf8')) as AcknowledgedPublication)
    .filter(receipt => receipt.jobId === jobId)
    .sort((a, b) => b.generation - a.generation)[0]!;
}

function readJson(root: string, path: string): JsonObject {
  return JSON.parse(readFileSync(join(root, path), 'utf8')) as JsonObject;
}

async function runChestParts(root: string, command: string): Promise<void> {
  const child = Bun.spawn(['/bin/sh', '-c', command], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${join(import.meta.dir, '../node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`,
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  expect(exit, `${command}\n${stdout}\n${stderr}`).toBe(0);
}

async function recordChestRig(root: string): Promise<JsonObject> {
  const recorded = await runCli(root, ['record', 'rig', root, '--from', CHEST_RIG_NEXT, '--config', CHEST_CONFIG, '--json']);
  expect(recorded.exit, recorded.stderr).toBe(0);
  const rig = (readJson(root, 'project.json').current as JsonObject).rig as JsonObject;
  expect(rig.built_from).toContainEqual({ path: CHEST_CONFIG, sha256: jobHash(readFileSync(join(root, CHEST_CONFIG))) });
  expect(readJson(root, 'outputs/rig/check/check.json').PASS).toBe(true);
  return rig;
}

async function buildAndRecordChestRig(root: string): Promise<JsonObject> {
  for (const command of CHEST_RIG_COMMANDS) await runChestParts(root, command);
  return recordChestRig(root);
}

function chestFixtureKey(root: string): string {
  const checkout = join(import.meta.dir, '..');
  const hashFiles = (paths: string[], from: string) => paths.map(path => [path, jobHash(readFileSync(join(from, path)))]);
  return jobHash(JSON.stringify({
    inputFiles: hashFiles([
      'project.json', CHEST_SOURCE, 'specs/rig/assemble.json', DEFAULT_RIG_CONFIG, CHEST_REQUIREMENTS,
    ], root),
    layers: treeFiles(root, 'derived/layers'),
    pins: hashFiles([
      'package.json', 'bun.lock', 'scripts/source-ci-pins.json',
      'node_modules/@rig-c/parts/package.json', 'node_modules/@rig-c/core/package.json',
    ], checkout),
    implementation: jobHash(readFileSync(import.meta.path)),
    commands: [...CHEST_PARTS_COMMANDS, CHEST_PROPOSE, ...CHEST_RIG_COMMANDS],
    sourceDateEpoch: EXAMPLE_SOURCE_DATE_EPOCH,
    runtime: [Bun.version, ...jobRuntimeExecArgv()],
  }));
}

async function produceChestParts(root: string): Promise<void> {
  cpSync(join(root, 'derived/layers'), join(root, CHEST_LAYERS), {
    recursive: true, filter: path => basename(path) !== 'layers.json',
  });
  const index = readJson(root, 'derived/layers/layers.json');
  // This bottomwear layer reuses the flat torso colour. It moves propose's
  // inferred hip below the neck so the chest falls inside the topwear art.
  const skirt = new Uint8Array(48 * 55 * 4);
  for (let offset = 0; offset < skirt.length; offset += 4) skirt.set([64, 144, 192, 255], offset);
  writeFileSync(join(root, CHEST_LAYERS, 'skirt.png'), encodePng(48, 55, skirt));
  (index.layers as JsonObject[]).push({
    name: 'bottomwear', filename: 'skirt.png', left: 40, top: 65, right: 88, bottom: 120, depth_median: null,
  });
  writeFileSync(join(root, CHEST_LAYERS, 'layers.json'), JSON.stringify(index));
  const assembly = readJson(root, 'specs/rig/assemble.json');
  ((assembly.assemble as JsonObject).plan as unknown[]).splice(2, 0, ['skirt', 'full', 'bottomwear']);
  writeFileSync(join(root, CHEST_ASSEMBLE), `${JSON.stringify(assembly, null, 2)}\n`);
  for (const command of CHEST_PARTS_COMMANDS) await runChestParts(root, command);
}

// Stage the chest Parts and the proposed rig config without building the rig, uncached.
// The membership test inspects the project between this and buildAndRecordChestRig.
async function stageChestRigInputs(root: string): Promise<void> {
  await produceChestParts(root);
  const parts = await runCli(root, ['record', 'parts', root, '--from', PENDING_CHEST_PARTS, '--config', CHEST_ASSEMBLE]);
  expect(parts.exit, parts.stderr).toBe(0);
  const assembly = readJson(root, CHEST_ASSEMBLE);
  const config = { ...readJson(root, DEFAULT_RIG_CONFIG), assemble: assembly.assemble };
  writeFileSync(join(root, CHEST_CONFIG), `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(root, CHEST_POINTS), `${JSON.stringify(CHEST_BUST)}\n`);
  await runChestParts(root, CHEST_PROPOSE);
}

// Cache producer trees before each record command moves them. Every test still
// records them in its own project and uses its own Git and Review state.
async function prepareChestRig(root: string): Promise<JsonObject> {
  return chestCache.withFixture(chestFixtureKey(root), root, async stage => {
    await stage(CHEST_PARTS_FIXTURE, () => produceChestParts(root));

    const parts = await runCli(root, ['record', 'parts', root, '--from', PENDING_CHEST_PARTS, '--config', CHEST_ASSEMBLE]);
    expect(parts.exit, parts.stderr).toBe(0);

    await stage(CHEST_RIG_FIXTURE, async () => {
      const assembly = readJson(root, CHEST_ASSEMBLE);
      const config = { ...readJson(root, DEFAULT_RIG_CONFIG), assemble: assembly.assemble };
      writeFileSync(join(root, CHEST_CONFIG), `${JSON.stringify(config, null, 2)}\n`);
      writeFileSync(join(root, CHEST_POINTS), `${JSON.stringify(CHEST_BUST)}\n`);
      await runChestParts(root, CHEST_PROPOSE);
      for (const command of CHEST_RIG_COMMANDS) await runChestParts(root, command);
    });
    return recordChestRig(root);
  });
}

async function openOwnerPage(root: string, url: URL) {
  const jobId = /\/jobs\/([^/]+)\//.exec(url.pathname)![1]!;
  const expected = latestReceipt(root);
  const capability = url.hash.replace('#cap=', '');
  const base = `${url.origin}/jobs/${jobId}/`;
  const headers = { origin: url.origin, 'X-Review-Capability': capability, 'content-type': 'application/json' };
  const abort = new AbortController();
  const response = await fetch(base + 'events', { headers, signal: abort.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const events: JsonObject[] = [];
  const currentHead = () => events.filter(e => e.type === 'published').at(-1)?.publication as JsonObject | undefined;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && currentHead()?.publicationId !== expected.publicationId) {
    const next = await reader.read();
    if (next.done) break;
    buffered += decoder.decode(next.value, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      events.push(JSON.parse(buffered.slice(0, newline)) as JsonObject);
      buffered = buffered.slice(newline + 1);
      if (currentHead()?.publicationId === expected.publicationId) break;
    }
  }
  abort.abort();
  const head = currentHead()!;
  expect(head.publicationId).toBe(expected.publicationId);
  const asks = events.filter(e => e.type === 'pending' && (e.ask as JsonObject).publicationId === head.publicationId);
  const post = async (route: string, body: object) =>
    (await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) })).json() as Promise<JsonObject>;
  const pageId = randomUUID();
  const displayed = await post('ui/displayed', {
    publicationId: head.publicationId,
    pageId,
    sourceHash: (head.source as JsonObject).sourceHash,
  });
  expect(displayed.ok).toBe(true);
  let expectedGeneration = Number(events.at(-1)!.generation);
  return {
    head,
    asks,
    submitComment: async (text: string, carriers?: JsonObject[]): Promise<JsonObject> => {
      const reply = await post('ui/acts', {
        publicationId: head.publicationId,
        pageId,
        displayedNonce: (displayed.value as JsonObject).displayedNonce,
        expectedGeneration,
        submissionId: randomUUID(),
        kind: 'comments',
        value: { comments: [{ text }], ...(carriers ? { carriers } : {}) },
      });
      if (reply.ok) expectedGeneration++;
      return reply;
    },
  };
}

test('CLI validates --current options before writes or host startup', () => {
  const root = cloneExampleCurrent();
  const before = treeDigest(root);

  expect(main(['job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'rig', '--draft', 'd1'], NOW)).toBe(2);
  expect(main(['job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'rig', '--rig', '1'], NOW)).toBe(2);
  expect(main(['job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'rig', '--plan'], NOW)).toBe(2);
  expect(main(['job', 'open', root, '--reviewer', 'owner', '--role', 'owner', '--current', 'motion'], NOW)).toBe(2);
  expect(treeDigest(root)).toEqual(before);
  expect(existsSync(join(root, CURRENT_LIVE_MANIFEST))).toBe(false);
  expect(readWriterBinding(root)).toBeNull();
  expect(existsSync(jobHostStateRoot(root))).toBe(false);
});

test('#1437 job open prints the supported owner language before the capability fragment', async () => {
  const root = cloneExampleCurrent();
  ownerLanguageCommand(['set', 'ko', root]);
  const { url } = await openBackground(root, ['--current', 'parts']);
  expect(url.search).toBe('?lang=ko');
  expect(url.hash).toMatch(/^#cap=.+$/);
  const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
  expect(response.status).toBe(200);
  await response.body?.cancel();
}, 15_000);

test('job open --current refuses missing, malformed, or drifted current outputs before writes or host startup', async () => {
  const missingRoot = cloneExampleCurrent();
  const missingProject = JSON.parse(readFileSync(join(missingRoot, 'project.json'), 'utf8')) as JsonObject;
  delete (missingProject.current as JsonObject).rig;
  writeFileSync(join(missingRoot, 'project.json'), `${JSON.stringify(missingProject, null, 2)}\n`);
  const beforeMissing = treeDigest(missingRoot);

  const missingResult = await runCli(missingRoot, [
    'job', 'open', missingRoot, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect(missingResult.exit).toBe(1);
  expect(missingResult.stderr).toStartWith('JOB_PUBLICATION_INVALID: project.json.current.rig:');
  expect(treeDigest(missingRoot)).toEqual(beforeMissing);
  expect(existsSync(jobHostStateRoot(missingRoot))).toBe(false);

  const driftedRoot = cloneExampleCurrent();
  writeFileSync(join(driftedRoot, 'outputs/parts/rig/parts.json'), '{"corrupted":true}\n');
  const beforeDrifted = treeDigest(driftedRoot);

  const driftedResult = await runCli(driftedRoot, [
    'job', 'open', driftedRoot, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'parts',
  ]);
  expect(driftedResult.exit).toBe(1);
  expect(driftedResult.stderr).toStartWith('JOB_PUBLICATION_INVALID: project.json.current.parts:');
  expect(treeDigest(driftedRoot)).toEqual(beforeDrifted);
  expect(existsSync(jobHostStateRoot(driftedRoot))).toBe(false);

  const malformedRoot = cloneExampleCurrent();
  const malformedProject = JSON.parse(readFileSync(join(malformedRoot, 'project.json'), 'utf8')) as JsonObject;
  ((malformedProject.current as JsonObject).rig as JsonObject).files_sha256 = '0'.repeat(64);
  writeFileSync(join(malformedRoot, 'project.json'), `${JSON.stringify(malformedProject, null, 2)}\n`);
  const beforeMalformed = treeDigest(malformedRoot);

  const malformedResult = await runCli(malformedRoot, [
    'job', 'open', malformedRoot, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
  ]);
  expect(malformedResult.exit).toBe(1);
  expect(malformedResult.stderr).toStartWith('CURRENT_MALFORMED: current.rig.files_sha256:');
  expect(treeDigest(malformedRoot)).toEqual(beforeMalformed);
  expect(existsSync(jobHostStateRoot(malformedRoot))).toBe(false);

  const badDirectionRoot = cloneExampleCurrent();
  const badDirectionBytes = Buffer.from(`${JSON.stringify({ schema: 'rig-create/direction@3', take: { duration: 4, loop: true } }, null, 2)}\n`);
  writeFileSync(join(badDirectionRoot, 'specs/direction/direction.json'), badDirectionBytes);
  const badDirectionProject = JSON.parse(readFileSync(join(badDirectionRoot, 'project.json'), 'utf8')) as JsonObject;
  const badDirNode = (badDirectionProject.current as JsonObject).direction as JsonObject;
  badDirNode.built_from = asArray(badDirNode.built_from).filter(isObject).map(entry =>
    entry.path === 'specs/direction/direction.json'
      ? { path: 'specs/direction/direction.json', sha256: jobHash(badDirectionBytes) }
      : entry,
  );
  writeFileSync(join(badDirectionRoot, 'project.json'), `${JSON.stringify(badDirectionProject, null, 2)}\n`);
  const beforeBadDirection = treeDigest(badDirectionRoot);

  const badDirectionResult = await runCli(badDirectionRoot, [
    'job', 'open', badDirectionRoot, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'direction',
  ]);
  expect(badDirectionResult.exit).toBe(1);
  expect(badDirectionResult.stderr).toStartWith('JOB_PUBLICATION_INVALID: project.json.current.direction:');
  expect(treeDigest(badDirectionRoot)).toEqual(beforeBadDirection);
  expect(existsSync(jobHostStateRoot(badDirectionRoot))).toBe(false);
});

test('#1392 current parts preserves the manifest for projects without a registered painting', () => {
  const root = cloneExampleCurrent();
  const record = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(record.toString('utf8')) as JsonObject;
  const recordHash = jobHash(record);
  const withoutPainting = inspectCurrentPublication(root, { ...project, inputs: [] }, 'parts', recordHash);
  const withPainting = inspectCurrentPublication(root, project, 'parts', recordHash);
  expect(JSON.parse(withoutPainting.manifestBytes.toString('utf8'))).not.toHaveProperty('producer');
  expect(withoutPainting.manifestBytes.equals(withPainting.legacyManifest!.bytes)).toBe(true);
});

test('#1392 a painting without its recorded assembly config keeps the legacy parts view', () => {
  const root = cloneExampleCurrent();
  const record = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(record.toString('utf8')) as JsonObject;
  const recordHash = jobHash(record);
  const { legacyManifest } = inspectCurrentPublication(root, project, 'parts', recordHash);
  rmSync(join(root, 'specs/rig/assemble.json'));
  const { manifestBytes } = inspectCurrentPublication(root, project, 'parts', recordHash);
  expect(manifestBytes.equals(legacyManifest!.bytes)).toBe(true);
});

test('#1392 the publication reader seals the actual retained pre-source manifest', async () => {
  const root = cloneExampleCurrent();
  const record = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(record.toString('utf8')) as JsonObject;
  const recordHash = jobHash(record);
  const inspection = inspectCurrentPublication(root, project, 'parts', recordHash);
  const { bytes, closureFiles } = inspection.legacyManifest!;
  writeCurrentManifest(root, { ...inspection, closureFiles, manifestBytes: bytes });

  const context = await readPublished({
    root,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output: 'parts', record: recordHash } as never },
  });
  expect(context.files).toContainEqual({ path: CURRENT_LIVE_MANIFEST, sha256: jobHash(bytes) });
  expect(context.files?.some(file => file.path === 'specs/rig/assemble.json')).toBe(false);
});

test('prepareCurrentManifest, readPublished, commitCurrentPublication, and publicationVersionHash obey the current contract', async () => {
  const gitRoot = cloneExampleCurrent({ git: true });
  const recordBytes = readFileSync(join(gitRoot, 'project.json'));
  const recordHash = jobHash(recordBytes);
  const project = JSON.parse(recordBytes.toString('utf8')) as JsonObject;

  // 1. Parts manifest + context + commit binding.
  const partsPrepared = prepareCurrentManifest(gitRoot, project, 'parts', recordHash);
  expect(partsPrepared.path).toBe(CURRENT_LIVE_MANIFEST);
  const partsCommit = commitCurrentPublication(gitRoot, 'parts', recordHash, partsPrepared.closurePaths);
  expect(partsCommit.warning).toBeUndefined();
  expect(partsCommit.commit).toMatch(/^[a-f0-9]{40}$/);

  const partsManifest = JSON.parse(readFileSync(join(gitRoot, CURRENT_LIVE_MANIFEST), 'utf8')) as JsonObject;
  expect(partsManifest).toMatchObject({
    schema: 'rig-review/1',
    id: 'create',
    revision: recordHash.slice(0, 12),
    title: 'current parts',
    producer: { config: 'specs/rig/assemble.json', parts: 'outputs/parts/rig', source: 'inputs/painting.png' },
    animations: [],
    checkpoints: [],
    authoring: [],
    panels: {
      schema: 'rig-review/panels@1',
      left: ['parts.list'],
      stage: ['parts.canvas'],
      toolbar: ['parts.layers'],
      side: ['parts.issues', 'act.submit'],
    },
  });
  expect(Object.hasOwn(partsManifest, 'model')).toBe(false);
  expect(Object.hasOwn(partsManifest, 'direction')).toBe(false);

  const partsSelector = { kind: 'current' as const, output: 'parts' as const, record: recordHash };
  const partsContext = await readPublished({
    root: gitRoot,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: partsSelector as never },
  });
  expect(partsContext).toMatchObject({
    selector: partsSelector,
    plan: null,
    subjects: [],
    commit: partsCommit.commit,
  });
  expect(partsContext.parts).not.toBeNull();
  expect(partsContext.files?.some(file => file.path === 'specs/rig/assemble.json')).toBe(true);
  expect(partsContext.partIds.length).toBeGreaterThan(0);
  for (const forbidden of ['previousDraft', 'previousBuild', 'answeredDirectionFeedback', 'chestLandmarks', 'checkpointEvidence']) {
    expect(Object.hasOwn(partsContext, forbidden)).toBe(false);
  }

  // 2. Rig manifest + context + versionHash stability across project.json edits.
  const rigPrepared = prepareCurrentManifest(gitRoot, project, 'rig', recordHash);
  const rigCommit = commitCurrentPublication(gitRoot, 'rig', recordHash, rigPrepared.closurePaths);
  expect(rigCommit.warning).toBeUndefined();
  expect(rigCommit.commit).toMatch(/^[a-f0-9]{40}$/);

  const rigManifest = JSON.parse(readFileSync(join(gitRoot, CURRENT_LIVE_MANIFEST), 'utf8')) as JsonObject;
  expect(rigManifest).toMatchObject({
    schema: 'rig-review/1',
    id: 'create',
    revision: recordHash.slice(0, 12),
    title: 'current rig',
    model: 'outputs/rig/check/build/skeleton.model.json',
    animations: [],
    checkpoints: [],
    authoring: [],
  });
  expect(Object.hasOwn(rigManifest, 'direction')).toBe(false);

  const rigSelector = { kind: 'current' as const, output: 'rig' as const, record: recordHash };
  const rigContext = await readPublished({
    root: gitRoot,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: rigSelector as never },
  });
  expect(rigContext).toMatchObject({
    selector: rigSelector,
    plan: null,
    parts: null,
    subjects: [],
    partIds: [],
    commit: rigCommit.commit,
  });

  const beforeVersionHash = publicationVersionHash(recordBytes, { path: CURRENT_LIVE_MANIFEST, selector: rigSelector });
  const editedProject = { ...project, title: 'Edited title without touching rig files' };
  const editedBytes = Buffer.from(`${JSON.stringify(editedProject, null, 2)}\n`);
  expect(publicationVersionHash(editedBytes, { path: CURRENT_LIVE_MANIFEST, selector: rigSelector })).toBe(beforeVersionHash);

  // 2b. Direction manifest + context + no scene + versionHash tracks specs/direction/direction.json.
  const directionPrepared = prepareCurrentManifest(gitRoot, project, 'direction', recordHash);
  expect(directionPrepared.closurePaths).toContain('specs/direction/direction.json');
  const directionCommit = commitCurrentPublication(gitRoot, 'direction', recordHash, directionPrepared.closurePaths);
  expect(directionCommit.warning).toBeUndefined();
  expect(directionCommit.commit).toMatch(/^[a-f0-9]{40}$/);

  const directionManifest = JSON.parse(readFileSync(join(gitRoot, CURRENT_LIVE_MANIFEST), 'utf8')) as JsonObject;
  expect(directionManifest).toMatchObject({
    schema: 'rig-review/1',
    id: 'create',
    revision: recordHash.slice(0, 12),
    title: 'current direction',
    model: 'outputs/direction/check/build/skeleton.model.json',
    direction: 'specs/direction/direction.json',
    animations: [],
    checkpoints: [],
    authoring: [],
  });
  expect(Object.hasOwn(directionManifest, 'scene')).toBe(false);

  const directionSelector = { kind: 'current' as const, output: 'direction' as const, record: recordHash };
  const directionContext = await readPublished({
    root: gitRoot,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: directionSelector as never },
  });
  expect(directionContext).toMatchObject({
    selector: directionSelector,
    plan: null,
    parts: null,
    subjects: [],
    partIds: [],
    commit: directionCommit.commit,
  });
  expect(directionContext.files).toContainEqual({
    path: 'specs/direction/direction.json',
    sha256: jobHash(readFileSync(join(gitRoot, 'specs/direction/direction.json'))),
  });
  for (const forbidden of ['previousDraft', 'previousBuild', 'answeredDirectionFeedback', 'chestLandmarks', 'checkpointEvidence']) {
    expect(Object.hasOwn(directionContext, forbidden)).toBe(false);
  }
  const beforeDirectionVersionHash = publicationVersionHash(recordBytes, { path: CURRENT_LIVE_MANIFEST, selector: directionSelector });
  expect(publicationVersionHash(editedBytes, { path: CURRENT_LIVE_MANIFEST, selector: directionSelector })).toBe(beforeDirectionVersionHash);
  const specEditedProject = structuredClone(project);
  const specDirNode = (specEditedProject.current as JsonObject).direction as JsonObject;
  specDirNode.built_from = asArray(specDirNode.built_from).filter(isObject).map(entry =>
    entry.path === 'specs/direction/direction.json' ? { path: 'specs/direction/direction.json', sha256: 'f'.repeat(64) } : entry,
  );
  const specEditedBytes = Buffer.from(`${JSON.stringify(specEditedProject, null, 2)}\n`);
  expect(publicationVersionHash(specEditedBytes, { path: CURRENT_LIVE_MANIFEST, selector: directionSelector })).not.toBe(beforeDirectionVersionHash);

  // 3. Non-git directory warns PROJECT_NOT_IN_GIT and omits commit without blocking readPublished.
  const noGitRoot = cloneExampleCurrent({ git: false });
  const noGitBytes = readFileSync(join(noGitRoot, 'project.json'));
  const noGitHash = jobHash(noGitBytes);
  const noGitProject = JSON.parse(noGitBytes.toString('utf8')) as JsonObject;
  const noGitPrepared = prepareCurrentManifest(noGitRoot, noGitProject, 'rig', noGitHash);
  const noGitCommit = commitCurrentPublication(noGitRoot, 'rig', noGitHash, noGitPrepared.closurePaths);
  expect(noGitCommit).toMatchObject({
    warning: { code: 'PROJECT_NOT_IN_GIT', path: 'project.json' },
  });
  expect(noGitCommit.commit).toBeUndefined();
  const noGitContext = await readPublished({
    root: noGitRoot,
    record: { path: 'project.json', sha256: noGitHash },
    result: { path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output: 'rig', record: noGitHash } as never },
  });
  expect(Object.hasOwn(noGitContext, 'commit')).toBe(false);

  // 4. Failed git commit warns PROJECT_COMMIT_FAILED and omits commit when HEAD does not hold the edited project.json.
  writeFileSync(join(gitRoot, 'project.json'), editedBytes);
  const editedHash = jobHash(editedBytes);
  const editedPrepared = prepareCurrentManifest(gitRoot, editedProject, 'rig', editedHash);
  writeFileSync(join(gitRoot, '.git/index.lock'), 'locked\n');
  try {
    const failedCommit = commitCurrentPublication(gitRoot, 'rig', editedHash, editedPrepared.closurePaths);
    expect(failedCommit).toMatchObject({
      warning: { code: 'PROJECT_COMMIT_FAILED', path: 'project.json' },
    });
    expect(failedCommit.commit).toBeUndefined();
    const failedContext = await readPublished({
      root: gitRoot,
      record: { path: 'project.json', sha256: editedHash },
      result: { path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output: 'rig', record: editedHash } as never },
    });
    expect(Object.hasOwn(failedContext, 'commit')).toBe(false);
  } finally {
    rmSync(join(gitRoot, '.git/index.lock'), { force: true });
  }
});

test('readPublished omits commit when a matching pending current entry has no commit even if HEAD holds the same project.json', async () => {
  const gitRoot = cloneExampleCurrent({ git: true });
  const recordBytes = readFileSync(join(gitRoot, 'project.json'));
  const recordHash = jobHash(recordBytes);
  const project = JSON.parse(recordBytes.toString('utf8')) as JsonObject;

  // 1. Publish and commit `current parts` so HEAD holds the exact `project.json` (`recordHash`) and the parts manifest.
  const partsPrepared = prepareCurrentManifest(gitRoot, project, 'parts', recordHash);
  const partsCommit = commitCurrentPublication(gitRoot, 'parts', recordHash, partsPrepared.closurePaths);
  expect(partsCommit.warning).toBeUndefined();
  expect(partsCommit.commit).toMatch(/^[a-f0-9]{40}$/);

  // 2. Without modifying `project.json`, prepare `current rig` while `.git/index.lock` forces PROJECT_COMMIT_FAILED.
  const rigPrepared = prepareCurrentManifest(gitRoot, project, 'rig', recordHash);
  const binding: WriterBinding = {
    schema: 'rig-create/job-binding@1',
    identity: currentJobIdentity({
      root: gitRoot,
      stateDir: join(jobHostStateRoot(gitRoot), 'host'),
      fingerprint: 'rig-create/live-review/1',
      reviewer: { id: 'synthetic-owner', role: 'owner' },
      publicationMode: 'record-and-package',
    }, gitRoot),
    jobId: 'synthetic-job',
    origin: 'http://127.0.0.1:9',
    fetchCapability: 'cap',
    listenerIncarnation: 'incarnation',
  };
  writePrivateJson(join(gitRoot, JOB_BINDING_FILE), binding, true);

  writeFileSync(join(gitRoot, '.git/index.lock'), 'locked\n');
  try {
    const failedRigCommit = commitCurrentPublication(gitRoot, 'rig', recordHash, rigPrepared.closurePaths);
    expect(failedRigCommit).toMatchObject({
      warning: { code: 'PROJECT_COMMIT_FAILED', path: 'project.json' },
    });
    expect(failedRigCommit.commit).toBeUndefined();

    const rigSelector = { kind: 'current' as const, output: 'rig' as const, record: recordHash };
    const pending = enqueuePublication(
      gitRoot,
      binding,
      { path: CURRENT_LIVE_MANIFEST, selector: rigSelector },
      undefined,
      failedRigCommit.commit,
    );
    expect(pending.commit).toBeUndefined();

    const rigContext = await readPublished({
      root: gitRoot,
      record: { path: 'project.json', sha256: recordHash },
      result: { path: CURRENT_LIVE_MANIFEST, selector: rigSelector as never },
    });
    expect(Object.hasOwn(rigContext, 'commit')).toBe(false);
    expect(rigContext.commit).toBeUndefined();
  } finally {
    rmSync(join(gitRoot, '.git/index.lock'), { force: true });
  }
});

test('next offers optional Parts and rig publications but requires a direction publication before acceptance, and leaves numbered projects unchanged', async () => {
  const root = cloneExampleCurrent();
  const recordPath = join(root, 'project.json');
  const full = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;

  const history = asArray(full.advances).filter(isObject);
  const stepped = history.some(move => move.order === 'steps');
  const through = (target: string) => history.slice(0, history.findIndex(move => move.stage === target) + 1);
  const signatures = (...stages: string[]) => asArray(full.signoffs).filter(isObject).filter(signoff => stages.includes(String(signoff.stage)));
  const stageAndOpen = (kind: string, report: ReturnType<typeof nextProject>) =>
    report.moves.filter(move => move.field === 'stage' || move.command?.includes(`--current ${kind} `));

  // Parts to rigging offers an optional look at the checked parts.
  const atParts = structuredClone(full);
  atParts.stage = 'parts';
  atParts.signoffs = signatures('interview', 'plan-approved', 'parts-review');
  atParts.advances = stepped ? [] : through('parts');
  delete (atParts.current as JsonObject).rig;
  delete (atParts.current as JsonObject).motion;
  delete (atParts.current as JsonObject).direction;
  (atParts.plan as JsonObject).steps = asArray((atParts.plan as JsonObject).steps).filter(
    step => isObject(step) && (step.id === 'seethrough' || step.id === 'assemble'),
  );
  delete (atParts.interview as JsonObject).rigging_context;
  for (const item of asArray(((atParts.interview as JsonObject).post as JsonObject).items).filter(isObject)) item.guide = null;
  writeFileSync(recordPath, `${JSON.stringify(atParts, null, 2)}\n`);

  const partsReport = nextProject(root, NOW);
  expect(partsReport.refusals).toEqual([]);
  expect(partsReport.awaits).toEqual(['project.stage']);
  const partsMoves = stageAndOpen('parts', partsReport);
  expect(partsMoves).toHaveLength(2);
  expect(partsMoves[0]).toMatchObject({
    role: 'agent', field: 'stage', awaits: 'project.stage',
    command: expect.stringContaining(`rig-create advance rigging ${root} --parts-check `),
  });
  expect(partsMoves[1]).toEqual({
    role: 'agent',
    field: 'current.parts',
    awaits: 'current.parts',
    command: `rig-create job open ${root} --current parts --reviewer '<reviewer>' --role owner`,
    act: expect.stringMatching(/^optional: publish the recorded parts output to Review to look together and comment; run the first open in the background/),
  });
  expect(nextCommand([root], NOW).stdout).toContain(`${partsMoves[1]!.command}\n    ${partsMoves[1]!.act}`);

  // Offer the optional rig link handoff before direction entry with recorded motion.
  const atMotion = structuredClone(full);
  atMotion.stage = 'motion';
  atMotion.signoffs = signatures('interview', 'plan-approved', 'parts-review', 'rigging-interview', 'rig-review');
  atMotion.advances = through(stepped ? 'motion' : 'post-interview');
  delete (atMotion.current as JsonObject).direction;
  (atMotion.plan as JsonObject).steps = asArray((atMotion.plan as JsonObject).steps).filter(
    step => isObject(step) && step.phase === 'rig',
  );
  for (const item of asArray(((atMotion.interview as JsonObject).post as JsonObject).items).filter(isObject)) item.guide = null;
  const motionRecord = `${JSON.stringify(atMotion, null, 2)}\n`;
  writeFileSync(recordPath, motionRecord);

  const motionReport = nextProject(root, NOW);
  expect(motionReport.refusals).toEqual([]);
  expect(motionReport.awaits).toEqual(['project.stage']);
  const motionMoves = stageAndOpen('rig', motionReport);
  expect(motionMoves).toHaveLength(2);
  expect(motionMoves[0]).toEqual({
    role: 'agent',
    field: 'current.rig',
    awaits: 'current.rig',
    command: `rig-create job open ${root} --current rig --reviewer '<reviewer>' --role owner`,
    act: expect.stringMatching(/^optional: publish the recorded rig output to Review to look together and comment; run the first open in the background/),
  });
  const rigOpenAct = motionMoves[0]!.act.replaceAll('\n', '\n    ');
  expect(nextCommand([root], NOW).stdout).toContain(`${motionMoves[0]!.command}\n    ${rigOpenAct}`);
  expect(motionMoves[0]?.act).toContain('send it once if it has not already been shared. Continue without waiting for a reply.');
  expect(motionMoves[1]).toMatchObject({
    role: 'agent',
    field: 'stage',
    awaits: 'project.stage',
    command: `rig-create advance direction ${root}`,
  });
  expect(readFileSync(recordPath, 'utf8')).toBe(motionRecord);

  // A completed direction offers the look at the take before acceptance.
  const atDirection = structuredClone(full);
  atDirection.stage = stepped ? 'direction' : 'direction-review';
  atDirection.advances = through(String(atDirection.stage));
  writeFileSync(recordPath, `${JSON.stringify(atDirection, null, 2)}\n`);

  const directionReport = nextProject(root, NOW);
  expect(directionReport.refusals).toEqual([]);
  expect(directionReport.awaits).toContain('current.direction');
  expect(directionReport.awaits).not.toContain('project.stage');
  expect(stageAndOpen('direction', directionReport)).toEqual([{
    role: 'agent',
    field: 'current.direction',
    awaits: 'current.direction',
    command: `rig-create job open ${root} --current direction --reviewer '<reviewer>' --role owner`,
    act: expect.stringMatching(/^Publish the recorded direction to Review before advancing to accepted/),
  }]);
  await withPublishedCurrentDirection(root, NOW, () => {
    const published = nextProject(root, NOW);
    expect(published.refusals).toEqual([]);
    expect(published.awaits).toContain('project.stage');
    expect(stageAndOpen('direction', published)).toContainEqual(expect.objectContaining({
      role: 'agent', field: 'stage', command: `rig-create advance accepted ${root}`,
    }));
  });

  // 4. Numbered project offers zero `--current` moves.
  const numberedContainer = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-current-numbered-')));
  roots.push(numberedContainer);
  const numberedRoot = join(numberedContainer, 'numbered-check');
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), numberedRoot, { recursive: true });
  const numberedReport = nextProject(numberedRoot, NOW);
  expect(numberedReport.moves.some(move => move.command?.includes('--current'))).toBe(false);
}, 70_000);

test('numbered direction publication stays byte-unchanged', async () => {
  const container = realpathSync(mkdtempSync(join(tmpdir(), 'create-numbered-post-invariance-')));
  roots.push(container);
  const numberedRoot = join(container, 'post-project');
  cpSync(join(import.meta.dir, '../templates/example-remesh'), numberedRoot, { recursive: true });

  const recordBytes = readFileSync(join(numberedRoot, 'project.json'));
  const recordHash = jobHash(recordBytes);
  const project = JSON.parse(recordBytes.toString('utf8')) as JsonObject;
  const postEntry = asArray(project.versions).filter(isObject).find(v => v.kind === 'post' && v.n === 5)!;
  const rigN = Number(postEntry.rig_version);

  const manifestRel = prepareLiveManifest(numberedRoot, project, 5);
  expect(manifestRel).toBe('review-live-v5.json');
  const manifestBytes = readFileSync(join(numberedRoot, manifestRel));

  const painting = asArray(project.inputs).filter(isObject)[0]!;
  const scene = asArray(project.scenes).filter(isObject)[0]!;
  const expectedManifest = `${JSON.stringify({
    schema: 'rig-review/1',
    id: 'create-v5',
    revision: 'v5',
    title: `post v5 (rig v${rigN})`,
    model: `derived/review/v${rigN}/out/check/build/skeleton.model.json`,
    direction: 'evidence/direction/v5.json',
    references: [
      {
        id: 'original-painting',
        label: 'Original painting',
        type: 'image',
        path: String(painting.path),
        width: 128,
        height: 128,
      },
    ],
    animations: [],
    checkpoints: [],
    authoring: [],
    scene: String(scene.path),
  }, null, 2)}\n`;
  expect(manifestBytes.toString('utf8')).toBe(expectedManifest);

  const postContext = await readPublished({
    root: numberedRoot,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: manifestRel, selector: { kind: 'post', version: 5, rigVersion: rigN } },
  });
  expect(postContext.selector).toEqual({ kind: 'post', version: 5, rigVersion: rigN });
  expect(postContext.plan).not.toBeNull();
});

test('#1370 job acts and next show the pending comment and next drops it after ingestion', async () => {
  const root = cloneExampleCurrent({ git: true });
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-copy-')));
  try {
    const bin = join(root, 'node_modules/.bin');
    mkdirSync(bin, { recursive: true });
    const cli = [process.execPath, ...jobRuntimeExecArgv(), CLI].map(shellWord).join(' ');
    writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli} "$@"\n`, { mode: 0o700 });
    const opened = await openBackground(root, ['--current', 'parts']);
    const page = await openOwnerPage(root, opened.url);
    const submitted = await page.submitComment('Check the synthetic layering.');
    expect(submitted).toMatchObject({ ok: true, value: { kind: 'comments' } });
    const actId = String((submitted.value as JsonObject).actId);
    const [json, text] = await Promise.all([
      runCli(root, ['job', 'acts', root, '--json']),
      runCli(root, ['job', 'acts', root]),
    ]);
    expect(json.exit, json.stderr).toBe(0);
    expect(text.exit, text.stderr).toBe(0);
    const comment = ['rig-create', 'comment', root, '--from-review', actId].map(shellWord).join(' ');
    const expected = `(cd ${shellWord(root)} && bun x --no-install rig-create comment --from-review ${shellWord(actId)} ${shellWord(root)})`;
    const listed = JSON.parse(json.stdout).acts[0];
    expect(listed).toMatchObject({
      args: ['comment', root, '--from-review', actId],
      command: comment,
      runnable_command: expected,
    });
    const printed = text.stdout.split('\n').map(line => line.trim()).find(line => line === expected);
    expect(printed).toBe(expected);
    const [nextJson, nextText] = await Promise.all([
      runCli(root, ['next', root, '--json']),
      runCli(root, ['next', root]),
    ]);
    expect(nextJson.exit, nextJson.stderr).toBe(0);
    expect(nextText.exit, nextText.stderr).toBe(0);
    const observed = {
      jobActs: listed.actId === actId,
      nextJson: nextJson.stdout.includes(actId),
      nextText: nextText.stdout.includes(actId),
    };
    expect(observed).toEqual({ jobActs: true, nextJson: true, nextText: true });
    const field = `review_comments[${actId}]`;
    const read = `rig-create job acts ${shellWord(root)} --json --omit-images`;
    const nextReport = JSON.parse(nextJson.stdout);
    expect(nextReport.awaits).toContain(field);
    const nextMoves = nextReport.moves.filter((move: { field: string }) => move.field === field);
    const runnableRead = `(cd ${shellWord(root)} && bun x --no-install ${read})`;
    expect(nextMoves).toEqual([
      expect.objectContaining({ command: read, runnable_command: runnableRead, awaits: field }),
      expect.objectContaining({ command: comment, runnable_command: expected, awaits: field }),
    ]);
    expect(nextText.stdout).toContain(`bun x --no-install ${read}`);
    expect(nextText.stdout).toContain(expected);
    const env = {
      ...isolatedGitEnv(),
      PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
      BUN_INSTALL_CACHE_DIR: join(outside, 'cache'),
    };
    for (const command of [nextMoves[0].runnable_command, nextMoves[1].runnable_command, printed!, listed.runnable_command]) {
      const copied = run(['/bin/sh', '-c', command], outside, env);
      expect(copied.code, copied.stdout + copied.stderr).toBe(0);
    }
    expect(readJson(root, 'project.json').comments).toHaveLength(1);
    for (const args of [[], ['--json']]) {
      const next = await runCli(root, ['next', root, ...args]);
      expect(next.exit, next.stderr).toBe(0);
      expect(next.stdout).not.toContain(field);
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
}, 30_000);

test('#1370 next warns, offers the resolving moves and withholds handoff when the Review host for an accepted project is unreachable', async () => {
  const root = cloneExampleCurrent({ git: true });
  await openBackground(root, ['--current', 'parts']);
  writeFileSync(join(root, 'package.json'), '\n', { flag: 'a' });
  const live = await runCli(root, ['next', root, '--json']);
  expect(live.exit, live.stderr).toBe(0);
  const liveReport = JSON.parse(live.stdout);
  const isHandoff = (move: { command: string | null }) => move.command?.startsWith('rig-create handoff ');
  expect(liveReport).toMatchObject({ stage: 'accepted', accepted: true });
  expect(liveReport.moves.some(isHandoff)).toBe(true);
  expect(liveReport.moves).toContainEqual(expect.objectContaining({ field: 'git.baseline' }));
  const { proc } = opened.find(entry => entry.root === root)!;
  proc.kill('SIGTERM');
  await proc.exited;
  expect(readWriterBinding(root)).not.toBeNull();

  const [json, text] = await Promise.all([
    runCli(root, ['next', root, '--json']),
    runCli(root, ['next', root]),
  ]);
  expect(json.exit, json.stderr).toBe(0);
  expect(text.exit, text.stderr).toBe(0);
  const report = JSON.parse(json.stdout);
  expect(report).toMatchObject({ stage: 'accepted', accepted: false });
  expect(report.warnings).toContainEqual(expect.objectContaining({
    code: 'JOB_ACTS_READ_REFUSED', path: 'project.json',
  }));
  expect(text.stdout).toContain('WARN [JOB_ACTS_READ_REFUSED]');
  // The binding was created after the cutoff, so the read refuses: next first offers the resolving moves and withholds handoff.
  const binding = readWriterBinding(root)!;
  const resolving = [
    `rig-create job open ${shellWord(root)} --reviewer ${shellWord(binding.identity.reviewer.id)} --role ${binding.identity.reviewer.role}`,
    `rig-create job close ${shellWord(root)}`,
  ];
  expect(report.moves.slice(0, 2).map((move: { command: string | null }) => move.command)).toEqual(resolving);
  // The reachable host offered its own job close before handoff; the resolving close replaces it.
  const keptOpen = { role: 'agent', field: 'review_job', awaits: 'review_job', command: `rig-create job close ${shellWord(root)}`,
    act: "Close the Review job: it ends the review job, and the acceptance's direction publication citation stays valid without it." };
  const liveHandoff = liveReport.moves.findIndex(isHandoff);
  expect(liveReport.moves[liveHandoff - 1]).toEqual(keptOpen);
  expect(liveReport.awaits.at(-1)).toBe('review_job');
  expect(report.moves.slice(2)).toEqual(liveReport.moves.filter((move: { command: string | null }, index: number) =>
    !isHandoff(move) && index !== liveHandoff - 1));
  expect(report.awaits).toEqual([...liveReport.awaits.slice(0, -1), 'review_comments']);
  expect(text.stdout).toContain(`job close ${shellWord(root)}`);
}, 15_000);

test(
  '#1065 job open --current parts and --current rig publish review-live.json, bind git commits, and ingest act@10 comments with commit verified',
  async () => {
    const root = cloneExampleCurrent({ git: true });

    // 1. Open `--current parts` in the background, submit an owner comment, and ingest it with `comment --from-review`.
    const openedParts = await openBackground(root, ['--current', 'parts']);
    const partsReceipt = latestReceipt(root);
    expect(openedParts.lines).toEqual([`job: current parts published (publication ${partsReceipt.publicationId})`]);

    const partsHeadSha = run(['git', 'rev-parse', 'HEAD'], root, isolatedGitEnv()).stdout.trim();
    const partsPage = await openOwnerPage(root, openedParts.url);
    expect(partsPage.asks).toEqual([]);
    expect((partsPage.head.source as JsonObject).selector).toMatchObject({ kind: 'current', output: 'parts' });
    expect((partsPage.head.source as JsonObject).commit).toBe(partsHeadSha);

    const partsCommentReply = await partsPage.submitComment('Check the synthetic hair layering.');
    expect(partsCommentReply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
    const partsActId = String((partsCommentReply.value as JsonObject).actId);

    const actsList = await runCli(root, ['job', 'acts', root, '--json']);
    expect(actsList.exit).toBe(0);
    const parsedActs = JSON.parse(actsList.stdout) as { acts: { actId: string; command: string }[] };
    expect(parsedActs.acts).toEqual([
      expect.objectContaining({
        actId: partsActId,
        command: `rig-create comment ${root} --from-review ${partsActId}`,
      }),
    ]);

    const ingestedParts = await runCli(root, ['comment', root, '--from-review', partsActId, '--json']);
    expect({ exit: ingestedParts.exit, stderr: ingestedParts.stderr }).toEqual({ exit: 0, stderr: '' });
    const partsIngestedJson = JSON.parse(ingestedParts.stdout) as JsonObject;
    expect(partsIngestedJson.warnings).toBeUndefined();
    expect((partsIngestedJson.entry as JsonObject).record).toEqual({
      sha256: String((partsPage.head.source as JsonObject).projectHash),
      commit: partsHeadSha,
    });

    // 2. Publish `--current rig` into the same running Review host, submit a comment, and ingest it with 0 warnings.
    const switchedRig = await runCli(root, [
      'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
    ]);
    expect({ exit: switchedRig.exit, stderr: switchedRig.stderr }).toEqual({ exit: 0, stderr: '' });
    const rigReceipt = latestReceipt(root);
    expect(rigReceipt.publicationId).not.toBe(partsReceipt.publicationId);
    expect(switchedRig.stdout.trim().split('\n').slice(1)).toEqual([
      `job: current rig published (publication ${rigReceipt.publicationId})`,
    ]);

    const rigHeadSha = run(['git', 'rev-parse', 'HEAD'], root, isolatedGitEnv()).stdout.trim();
    expect(rigHeadSha).not.toBe(partsHeadSha);
    const rigPage = await openOwnerPage(root, openedParts.url);
    expect(rigPage.asks).toEqual([]);
    expect((rigPage.head.source as JsonObject).selector).toMatchObject({ kind: 'current', output: 'rig' });
    expect((rigPage.head.source as JsonObject).commit).toBe(rigHeadSha);

    const rigCommentReply = await rigPage.submitComment('Torso deform looks clean on idle.');
    expect(rigCommentReply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
    const rigActId = String((rigCommentReply.value as JsonObject).actId);

    const ingestedRig = await runCli(root, ['comment', root, '--from-review', rigActId, '--json']);
    expect({ exit: ingestedRig.exit, stderr: ingestedRig.stderr }).toEqual({ exit: 0, stderr: '' });
    const rigIngestedJson = JSON.parse(ingestedRig.stdout) as JsonObject;
    expect(rigIngestedJson.warnings).toBeUndefined();
    expect((rigIngestedJson.entry as JsonObject).record).toEqual({
      sha256: String((rigPage.head.source as JsonObject).projectHash),
      commit: rigHeadSha,
    });
  },
  25_000,
);

test('#1485 #1522 a live Review rig comment stays open after an unrecompiled edit to its sealed config', async () => {
  const root = cloneExampleCurrent({ git: true });
  const configPath = join(root, DEFAULT_RIG_CONFIG);
  const before = { path: DEFAULT_RIG_CONFIG, sha256: jobHash(readFileSync(configPath)) };
  const openedRig = await openBackground(root, ['--current', 'rig']);
  const page = await openOwnerPage(root, openedRig.url);
  expect((page.head.source as JsonObject).selector).toMatchObject({ kind: 'current', output: 'rig' });

  const reply = await page.submitComment('Move the first setup bone.');
  expect(reply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
  const act = reply.value as JsonObject;
  const source = act.source as JsonObject;
  expect(source.files, JSON.stringify(source.files)).toContainEqual(before);

  const ingested = await runCli(root, ['comment', root, '--from-review', String(act.actId), '--json']);
  expect(ingested.exit, ingested.stderr).toBe(0);
  const project = readJson(root, 'project.json');
  const receipt = asArray(project.review_acts).filter(isObject).find(row => row.actId === act.actId)!;
  const index = Number(receipt.comment);
  expect(JSON.parse(String(receipt.bytes))).toEqual(act);
  expect(asArray(project.comments)[index]).toMatchObject({ saw: expect.arrayContaining([before]) });

  const config = readJson(root, DEFAULT_RIG_CONFIG);
  const bone = (config.bones as JsonObject[])[0]!.at as number[];
  bone[0] = bone[0]! + 1;
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  const after = { path: DEFAULT_RIG_CONFIG, sha256: jobHash(readFileSync(configPath)) };
  expect(after.sha256).not.toBe(before.sha256);

  const unrelated = 'evidence/comments/unsealed-config.json';
  expect(asArray(source.files).filter(isObject).map(file => file.path)).not.toContain(unrelated);
  mkdirSync(dirname(join(root, unrelated)), { recursive: true });
  cpSync(configPath, join(root, unrelated));
  const close = (path: string) => runCli(root, [
    'comment', '--close', String(index), root, '--act-sha256', String(receipt.sha256),
    '--after', `${path}=${after.sha256}`, '--json',
  ]);
  const original = readFileSync(join(root, 'project.json'));
  const refused = await close(unrelated);
  expect(refused.exit, refused.stdout + refused.stderr).toBe(1);
  expect(refused.stderr).toContain('COMMENT_CLOSURE_RESPONSE_UNATTESTED');
  expect(readFileSync(join(root, 'project.json'))).toEqual(original);

  const closed = await close(after.path);
  expect(closed.exit, closed.stdout + closed.stderr).toBe(1);
  expect(closed.stderr).toContain('COMMENT_CLOSURE_OUTPUT_UNCHANGED');
  expect(readFileSync(join(root, 'project.json'))).toEqual(original);

  const checked = await runCli(root, ['interview', '--check', root, '--json']);
  expect(checked.exit, checked.stdout + checked.stderr).toBe(1);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.refusals).toEqual([expect.objectContaining({ code: 'OUTPUT_COMMENT_OPEN', path: `comments[${index}]` })]);
  expect(report.comments).toContainEqual(expect.objectContaining({
    comment: index, act_sha256: receipt.sha256, status: 'earlier', closed: false,
  }));
  // The edited config still needs a rebuild.
  expect(report.warnings).toEqual([
    ...['rig', 'motion', 'direction'].map(kind => expect.objectContaining({ code: 'OUTPUT_STALE', path: `current.${kind}` })),
    expect.objectContaining({ code: 'OUTPUT_CONFIG_UNAFFECTED', path: 'current.parts' }),
  ]);
}, 30_000);

test('record rig accepts the chest Parts replacement before any owner Parts display', async () => {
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
}, 90_000);

test('#1049 current rig publication binds chest seeds to its recorded non-default config', async () => {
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
}, 90_000);

test.each(['missing', 'changed'] as const)('#1049 current rig warns on stderr and republishes without landmarks when its config is %s', async (state) => {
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
}, 90_000);

test.each([
  { name: '#1049 applies a current rig chest comment and records the rebuilt rig', recover: false },
  { name: '#1367 history baseline recovers the current rig chest act in a fresh clone', recover: true },
])('$name', async ({ recover }) => {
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
}, 120_000);

test(
  'Bar (#1065 §5a): agent writes to project.json do not republish an open current output, while output file changes do republish',
  async () => {
    const root = cloneExampleCurrent({ git: true });
    const openedRig = await openBackground(root, ['--current', 'rig']);
    const firstReceipt = latestReceipt(root);
    const firstManifestBytes = readFileSync(join(root, CURRENT_LIVE_MANIFEST));
    const page = await openOwnerPage(root, openedRig.url);

    // 1. Mutate project.json via an agent writer (`owner-language set en-US`) without changing `outputs/rig/`.
    const beforeProjectBytes = readFileSync(join(root, 'project.json'));
    const langUpdate = await runCli(root, ['owner-language', 'set', 'en-US', root]);
    expect({ exit: langUpdate.exit, stderr: langUpdate.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(readFileSync(join(root, 'project.json')).equals(beforeProjectBytes)).toBe(false);

    // 2. Re-running `job open --current rig` MUST NOT republish or rewrite `review-live.json`.
    const skipped = await runCli(root, [
      'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
    ]);
    expect({ exit: skipped.exit, stderr: skipped.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(skipped.stdout.trim().split('\n').slice(1)).toEqual([
      `job: current rig already published (publication ${firstReceipt.publicationId})`,
    ]);
    expect(latestReceipt(root).publicationId).toBe(firstReceipt.publicationId);
    expect(readFileSync(join(root, CURRENT_LIVE_MANIFEST)).equals(firstManifestBytes)).toBe(true);

    // 3. The already-open owner page stays live and accepts comments across the project.json rewrite!
    const commentAfterRewrite = await page.submitComment('Still live after agent project.json write.');
    expect(commentAfterRewrite).toMatchObject({
      ok: true,
      value: { schema: 'rig-review/act@10', publicationId: firstReceipt.publicationId },
    });
    const rewriteActId = String((commentAfterRewrite.value as JsonObject).actId);
    const ingestedAfterRewrite = await runCli(root, ['comment', root, '--from-review', rewriteActId]);
    expect({ exit: ingestedAfterRewrite.exit, stderr: ingestedAfterRewrite.stderr }).toEqual({ exit: 0, stderr: '' });

    // 4. Now change an output file in `outputs/rig/` and update `current.rig` bindings -> `job open --current rig` republishes!
    const modelRel = 'outputs/rig/check/build/skeleton.model.json';
    const modelAbs = join(root, modelRel);
    const mutatedModel = Buffer.from(`${readFileSync(modelAbs, 'utf8').trimEnd()}\n`);
    // Ensure a real content change in skeleton.model.json (pretty-format vs compact).
    const parsedModel = JSON.parse(mutatedModel.toString('utf8')) as JsonObject;
    const updatedModelBytes = Buffer.from(`${JSON.stringify(parsedModel)}\n`);
    expect(updatedModelBytes.equals(readFileSync(modelAbs))).toBe(false);
    writeFileSync(modelAbs, updatedModelBytes);
    const updatedModelSha = createHash('sha256').update(updatedModelBytes).digest('hex');

    const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
    const currentRig = (project.current as JsonObject).rig as JsonObject;
    const files = asArray(currentRig.files).filter(isObject).map(entry =>
      entry.path === modelRel
        ? { path: modelRel, sha256: updatedModelSha, bytes: updatedModelBytes.length }
        : { path: String(entry.path), sha256: String(entry.sha256), bytes: Number(entry.bytes) },
    );
    currentRig.files = files;
    currentRig.files_sha256 = outputSetHash(files);
    // Keep check-report's model_sha256 and report binding consistent with currentShapeFindings.
    const reportRel = String((currentRig.report as JsonObject).path);
    const reportAbs = join(root, reportRel);
    const reportJson = JSON.parse(readFileSync(reportAbs, 'utf8')) as JsonObject;
    if (isObject(reportJson.build)) reportJson.build.model_sha256 = updatedModelSha;
    const updatedReportBytes = Buffer.from(`${JSON.stringify(reportJson, null, 2)}\n`);
    writeFileSync(reportAbs, updatedReportBytes);
    const updatedReportSha = createHash('sha256').update(updatedReportBytes).digest('hex');
    const updatedFiles = files.map(entry =>
      entry.path === reportRel
        ? { path: reportRel, sha256: updatedReportSha, bytes: updatedReportBytes.length }
        : entry,
    );
    currentRig.files = updatedFiles;
    currentRig.files_sha256 = outputSetHash(updatedFiles);
    currentRig.report = { path: reportRel, sha256: updatedReportSha };
    writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

    const republished = await runCli(root, [
      'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'rig',
    ]);
    expect({ exit: republished.exit, stderr: republished.stderr }).toEqual({ exit: 0, stderr: '' });
    const secondReceipt = latestReceipt(root);
    expect(secondReceipt.publicationId).not.toBe(firstReceipt.publicationId);
    expect(republished.stdout.trim().split('\n').slice(1)).toEqual([
      expect.stringContaining('WARN PROJECT_COMMIT_FAILED:'),
      `job: current rig published (publication ${secondReceipt.publicationId})`,
    ]);

    // And the stale page from the earlier publication now refuses with JOB_GENERATION_STALE or JOB_ACT_SOURCE_STALE.
    const staleAttempt = await page.submitComment('Comment from superseded page.');
    expect(staleAttempt.ok).toBe(false);
  },
  25_000,
);

test(
  '#1089 job open --current direction publishes example-current direction@4 without scene, Review accepts it, and act@10 comments bind commit',
  async () => {
    const root = cloneExampleCurrent({ git: true });
    const directionSpecPath = 'specs/direction/direction.json';
    const expectedDirectionSha = jobHash(readFileSync(join(root, directionSpecPath)));
    const expectedModelPath = 'outputs/direction/check/build/skeleton.model.json';
    const expectedModelSha = jobHash(readFileSync(join(root, expectedModelPath)));

    const openedDirection = await openBackground(root, ['--current', 'direction']);
    const receipt = latestReceipt(root);
    expect(openedDirection.lines).toEqual([`job: current direction published (publication ${receipt.publicationId})`]);

    const manifest = JSON.parse(readFileSync(join(root, CURRENT_LIVE_MANIFEST), 'utf8')) as JsonObject;
    expect(manifest.model).toBe(expectedModelPath);
    expect(manifest.direction).toBe(directionSpecPath);
    expect(Object.hasOwn(manifest, 'scene')).toBe(false);

    const headCommit = run(['git', 'rev-parse', 'HEAD'], root, isolatedGitEnv()).stdout.trim();
    const page = await openOwnerPage(root, openedDirection.url);
    expect(page.asks).toEqual([]);
    expect((page.head.source as JsonObject).selector).toMatchObject({ kind: 'current', output: 'direction' });
    expect((page.head.source as JsonObject).model).toEqual({ path: expectedModelPath, sha256: expectedModelSha });
    expect((page.head.source as JsonObject).direction).toEqual({ path: directionSpecPath, sha256: expectedDirectionSha });
    expect((page.head.source as JsonObject).commit).toBe(headCommit);

    const commentReply = await page.submitComment('Composed direction@4 loop plays cleanly.');
    expect(commentReply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
    const actValue = commentReply.value as JsonObject;
    const actId = String(actValue.actId);
    expect((actValue.source as JsonObject).direction).toEqual({ path: directionSpecPath, sha256: expectedDirectionSha });
    expect((actValue.source as JsonObject).model).toEqual({ path: expectedModelPath, sha256: expectedModelSha });

    const ingested = await runCli(root, ['comment', root, '--from-review', actId, '--json']);
    expect({ exit: ingested.exit, stderr: ingested.stderr }).toEqual({ exit: 0, stderr: '' });
    const ingestedJson = JSON.parse(ingested.stdout) as JsonObject;
    expect(ingestedJson.warnings).toBeUndefined();
    expect((ingestedJson.entry as JsonObject).record).toEqual({
      sha256: String((page.head.source as JsonObject).projectHash),
      commit: headCommit,
    });

    console.log(
      `current-direction-receipt: ${JSON.stringify({
        publicationId: receipt.publicationId,
        direction: { path: directionSpecPath, sha256: expectedDirectionSha },
        model: { path: expectedModelPath, sha256: expectedModelSha },
        reviewAccepted: true,
        commentActSchema: actValue.schema,
      })}`,
    );
  },
  25_000,
);

const DIRECTION_OUTPUT = 'outputs/direction';
const DIRECTION_MODEL = `${DIRECTION_OUTPUT}/check/build/skeleton.model.json`;
const DIRECTION_SPEC = 'specs/direction/direction.json';
const IDLE_FRAMES = `${DIRECTION_OUTPUT}/check/idle_frames`;
const EXTREMES = `${DIRECTION_OUTPUT}/check/extremes/idle`;
const REVIEW_FILE_LIMIT = 64 * 1024 * 1024;
const REVIEW_SOURCE_LIMIT = 256 * 1024 * 1024;

function writeJson(path: string, value: JsonObject): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function resealDirection(root: string) {
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const direction = (project.current as JsonObject).direction as JsonObject;
  const files = treeFiles(root, DIRECTION_OUTPUT);
  direction.files = files;
  direction.files_sha256 = outputSetHash(files);
  direction.built_from = (direction.built_from as JsonObject[]).map(entry => entry.path === DIRECTION_SPEC
    ? { path: DIRECTION_SPEC, sha256: jobHash(readFileSync(join(root, DIRECTION_SPEC))) }
    : entry);
  writeJson(join(root, 'project.json'), project);
  return { project, files, record: { path: 'project.json' as const, sha256: jobHash(readFileSync(join(root, 'project.json'))) } };
}

function sourceSize(root: string, paths: Iterable<string>): { files: number; bytes: number } {
  const unique = [...new Set(paths)];
  return { files: unique.length, bytes: unique.reduce((sum, path) => sum + statSync(join(root, path)).size, 0) };
}

test('#1281 publishes a 361-frame direction with a compact retained closure and the installed Review page assets', async () => {
  const root = cloneExampleCurrent();
  const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'create-direction-retained-')));
  roots.push(stateDir);
  const modelPath = join(root, DIRECTION_MODEL);
  const model = JSON.parse(readFileSync(modelPath, 'utf8')) as JsonObject;
  const stage = { ...(model.stage as JsonObject), width: 1744, height: 981 };
  model.stage = stage;
  const [idle] = model.animations as JsonObject[];
  expect(idle!.name).toBe('idle');
  idle!.duration = 30;
  writeJson(modelPath, model);
  const specPath = join(root, DIRECTION_SPEC);
  const spec = JSON.parse(readFileSync(specPath, 'utf8')) as JsonObject;
  spec.take = { duration: 30, loop: true };
  writeJson(specPath, spec);

  // This fixture models retention cost. Its sparse check files are not render evidence.
  const framesPath = join(root, IDLE_FRAMES, 'frames.json');
  const frames = JSON.parse(readFileSync(framesPath, 'utf8')) as JsonObject;
  (frames.sets as JsonObject[])[0] = { dir: 'idle', animation: 'idle', fps: 12, sampled: 361, written: 361, stride: 1, duration: 30 };
  writeJson(framesPath, frames);
  const firstFrame = readFileSync(join(root, IDLE_FRAMES, 'idle/f0000.png'));
  for (let frame = 0; frame < 361; frame++) {
    const path = join(root, IDLE_FRAMES, `idle/f${String(frame).padStart(4, '0')}.png`);
    writeFileSync(path, firstFrame);
    truncateSync(path, 560_000);
  }
  truncateSync(join(root, IDLE_FRAMES, 'idle/geometry.json'), 48_923_699);
  truncateSync(join(root, EXTREMES, 'extremes.png'), 47_091_778);
  truncateSync(join(root, EXTREMES, 'extremes.json'), 47_091_778);
  const { project, record, files } = resealDirection(root);
  const frameFiles = files.filter(file => file.path.startsWith(`${IDLE_FRAMES}/idle/`) && /^f\d{4}\.png$/.test(basename(file.path)));
  expect(frameFiles).toHaveLength(361);
  expect(frameFiles.reduce((sum, file) => sum + file.bytes, 0)).toBe(202_160_000);

  const { path, closurePaths } = prepareCurrentManifest(root, project, 'direction', record.sha256);
  expect(closurePaths).not.toContain(`${IDLE_FRAMES}/idle/f0000.png`);
  const host = await startJobHost({
    root, stateDir, fingerprint: 'synthetic-direction-retention', reviewer: { id: 'synthetic-owner', role: 'owner' },
    readPublished, readerId: JOB_READER_ID, partsEnumerator, partsEnumeratorId: JOB_ENUMERATOR_ID,
  });
  try {
    const owner = new URL(host.ownerUrl);
    expect(owner.hostname).toBe('127.0.0.1');
    const publish = await fetch(new URL('api', owner), {
      method: 'POST',
      headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: JOB_API_SCHEMA, verb: 'publish', jobId: host.session.jobId, requestId: 'synthetic-direction',
        idempotencyKey: 'synthetic-direction', expectedGeneration: 0,
        result: { path, selector: { kind: 'current', output: 'direction', record: record.sha256 } },
        freeze: { kind: 'producer-held', holdId: 'synthetic-direction', record },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    expect(await publish.json()).toMatchObject({ ok: true });
    const head = host.session.status().publication!;
    const retained = host.session.retainedSource(head.publicationId);
    const retainedPaths = retained.seals.map(seal => seal.path);
    expect(retainedPaths).toContain('project.json');
    expect(retainedPaths).toContain(CURRENT_LIVE_MANIFEST);
    expect(retainedPaths.some(path => path.startsWith(`${IDLE_FRAMES}/`) || path.startsWith(`${EXTREMES}/`))).toBe(false);

    // Baseline Create declared every direction file. Review unions that list with
    // its loader, project and question files, whose paths are already in the host's seals.
    const before = sourceSize(root, [...retainedPaths, ...files.map(file => file.path)]);
    const after = sourceSize(retained.snapshotRoot, retainedPaths);
    expect(before.bytes).toBeGreaterThan(REVIEW_SOURCE_LIMIT);
    expect(after.bytes).toBeLessThan(REVIEW_SOURCE_LIMIT);
    expect(after.bytes).toBeLessThan(before.bytes - 345_000_000);
    expect(after.files).toBeLessThan(before.files - 361);

    const headers = { origin: owner.origin, 'X-Review-Capability': owner.hash.slice('#cap='.length) };
    const entry = await fetch(owner, { headers });
    expect(entry.status).toBe(200);
    expect(await entry.text()).toContain('main.js');
    const route = new URL(`publications/${head.publicationId}/instances/${head.instanceKey}/`, owner);
    const response = await fetch(new URL('api/review', route), { headers });
    expect(response.status).toBe(200);
    const page = await response.json() as JsonObject;
    expect(page).toMatchObject({
      manifest: { model: DIRECTION_MODEL, direction: DIRECTION_SPEC },
      direction: { composed: true, take: { duration: 30, loop: true }, file: { path: DIRECTION_SPEC }, model: { path: DIRECTION_MODEL } },
      capabilities: { playback: true, feedback: true },
      feedbackCatalog: { animations: expect.arrayContaining([expect.objectContaining({ name: 'idle', duration: 30 })]) },
    });
    const manifest = page.manifest as JsonObject;
    expect(manifest).not.toHaveProperty('sceneReport');
    const references = manifest.references as JsonObject[];
    expect(references).toContainEqual(expect.objectContaining({ id: 'original-painting', type: 'image' }));
    const assets = new URL(String(page.assetsBase), owner);
    const modelAsset = await fetch(new URL(DIRECTION_MODEL, assets), { headers });
    expect(modelAsset.status).toBe(200);
    const modelBytes = Buffer.from(await modelAsset.arrayBuffer());
    expect(jobHash(modelBytes)).toBe(jobHash(readFileSync(modelPath)));
    const parsedModel = JSON.parse(modelBytes.toString('utf8')) as JsonObject;
    expect(parsedModel.stage).toEqual(stage);
    const assetPaths = [
      ...(parsedModel.pages as JsonObject[]).map(page => posix.join(posix.dirname(DIRECTION_MODEL), String(page.name))),
      ...references.map(reference => String(reference.path)),
    ];
    expect(assetPaths).toContain(`${DIRECTION_OUTPUT}/check/build/skeleton.png`);
    for (const path of assetPaths) {
      const asset = await fetch(new URL(path, assets), { headers });
      expect(asset.status).toBe(200);
      expect(jobHash(Buffer.from(await asset.arrayBuffer()))).toBe(jobHash(readFileSync(join(root, path))));
    }
    expect(jobHash(readFileSync(join(root, 'project.json')))).toBe(record.sha256);
    console.log(`current-direction-closure: ${JSON.stringify({ before, after, frames: frameFiles.length, stage: [stage.width, stage.height] })}`);
  } finally {
    host.stop();
  }
}, 25_000);

test.each([
  { fixture: 'a standalone project', git: false },
  { fixture: 'a repository with a prior manifest', git: true },
])('#1281 job open refuses an oversized playback page in $fixture', async ({ git }) => {
  const root = cloneExampleCurrent({ git });
  const live = join(root, CURRENT_LIVE_MANIFEST);
  let priorManifest: Buffer | undefined;
  if (git) {
    const bytes = readFileSync(join(root, 'project.json'));
    prepareCurrentManifest(root, JSON.parse(bytes.toString('utf8')) as JsonObject, 'direction', jobHash(bytes));
    priorManifest = readFileSync(live);
  }
  const texture = `${DIRECTION_OUTPUT}/check/build/skeleton.png`;
  truncateSync(join(root, texture), REVIEW_FILE_LIMIT + 1);
  const { record } = resealDirection(root);
  const env = git ? isolatedGitEnv() : undefined;
  let beforeCommit: string | undefined;
  if (env) {
    expect(run(['git', 'add', '--', 'project.json', CURRENT_LIVE_MANIFEST], root, env).code).toBe(0);
    expect(run(['git', 'commit', '-q', '-m', 'record synthetic direction'], root, env).code).toBe(0);
    const head = run(['git', 'rev-parse', 'HEAD'], root, env);
    expect(head.code).toBe(0);
    beforeCommit = head.stdout;
  }

  const result = await runCli(root, [
    'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--current', 'direction',
  ], {}, 8_000);
  expect(result.exit).toBe(1);
  expect(result.stdout).toBe('');
  expect(result.stderr).toStartWith('JOB_PUBLICATION_SOURCE_LIMIT: project.json.current.direction:');
  expect(result.stderr).toContain(`${texture} has ${REVIEW_FILE_LIMIT + 1} bytes`);
  expect(result.stderr).toContain(`(folder ${posix.dirname(texture)})`);
  expect(jobHash(readFileSync(join(root, 'project.json')))).toBe(record.sha256);
  if (env) {
    expect(readFileSync(live).equals(priorManifest!)).toBe(true);
    const after = run(['git', 'rev-parse', 'HEAD'], root, env);
    expect(after.code).toBe(0);
    expect(after.stdout).toBe(beforeCommit!);
  } else {
    expect(existsSync(live)).toBe(false);
  }
  expect(readWriterBinding(root)).toBeNull();
  expect(existsSync(jobHostStateRoot(root))).toBe(false);
}, 15_000);

test(
  '#1176 >2 MiB project.json succeeds through history baseline, an ordinary writer, and job open --current with a manifest-only commit',
  async () => {
    const root = cloneExampleCurrent({ git: true });
    const env = isolatedGitEnv();
    expect(run(['git', 'add', '--', '.'], root, env).code).toBe(0);
    expect(run(['git', 'commit', '-q', '-m', 'track remaining example-current files'], root, env).code).toBe(0);
    const recordPath = join(root, 'project.json');
    const twoMiB = 2 * 1024 * 1024;

    // Pad project.json past 2 MiB through an ignored field.
    const baseProject = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    baseProject.synthetic_padding = 'x'.repeat(twoMiB + 131_072);
    writeFileSync(recordPath, `${JSON.stringify(baseProject, null, 2)}\n`);
    expect(statSync(recordPath).size).toBeGreaterThan(twoMiB);

    // 1. Run `history baseline` twice so both the working record and the parent HEAD blob exceed 2 MiB.
    const firstBaseline = await runCli(root, ['history', 'baseline', root, '--by', 'synthetic-operator', '--json']);
    expect({ exit: firstBaseline.exit, stderr: firstBaseline.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(firstBaseline.stdout)).toMatchObject({
      ok: true,
      committed: true,
      operator: 'synthetic-operator',
      files: ['project.json'],
    });

    baseProject.synthetic_padding = `${String(baseProject.synthetic_padding)}y`;
    writeFileSync(recordPath, `${JSON.stringify(baseProject, null, 2)}\n`);
    expect(statSync(recordPath).size).toBeGreaterThan(twoMiB);

    const secondBaseline = await runCli(root, ['history', 'baseline', root, '--by', 'synthetic-operator', '--json']);
    expect({ exit: secondBaseline.exit, stderr: secondBaseline.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(secondBaseline.stdout)).toMatchObject({
      ok: true,
      committed: true,
      operator: 'synthetic-operator',
      files: ['project.json'],
    });

    const historyRead = await runCli(root, ['history', root, '--json']);
    expect({ exit: historyRead.exit, stderr: historyRead.stderr }).toEqual({ exit: 0, stderr: '' });
    expect((JSON.parse(historyRead.stdout) as JsonObject[]).length).toBeGreaterThanOrEqual(2);

    // 2. Run an ordinary writer (`owner-language set`) against the >2 MiB record.
    const writerResult = await runCli(root, ['owner-language', 'set', 'en-US', root]);
    expect({ exit: writerResult.exit, stderr: writerResult.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(statSync(recordPath).size).toBeGreaterThan(twoMiB);

    const checkAfterWriter = await runCli(root, ['interview', '--check', root, '--json']);
    expect(checkAfterWriter.exit).toBe(0);
    expect(JSON.parse(checkAfterWriter.stdout)).toMatchObject({ refusals: [], warnings: [] });

    const writerHead = run(['git', 'rev-parse', 'HEAD'], root, env).stdout.trim();
    expect(run(['git', 'diff-tree', '--no-commit-id', '--name-only', '-r', writerHead], root, env).stdout.trim().split('\n'))
      .toEqual(['project.json']);
    expect(run(['git', 'status', '--porcelain'], root, env).stdout.trim()).toBe('');

    // Verify the shared helper reads the >2 MiB blob cleanly while a tiny cap triggers ENOBUFS.
    expect(SPAWN_MAX_BUFFER).toBe(256 * 1024 * 1024);
    const fullShow = spawnGitSync(['show', 'HEAD:./project.json'], { cwd: root });
    expect(gitSpawnError(fullShow)).toBeUndefined();
    expect(fullShow.status).toBe(0);
    expect(fullShow.stdout.byteLength).toBeGreaterThan(twoMiB);

    const cappedShow = spawnGitSync(['show', 'HEAD:./project.json'], { cwd: root, maxBuffer: 1024 });
    expect(cappedShow.status).toBeNull();
    expect(gitSpawnError(cappedShow)).toContain('ENOBUFS');

    // 3. Run `job open --current direction` and assert the manifest commit lands holding only `review-live.json`.
    const openedDirection = await openBackground(root, ['--current', 'direction']);
    const receipt = latestReceipt(root);
    expect(openedDirection.lines).toEqual([`job: current direction published (publication ${receipt.publicationId})`]);

    const publishedRecordHash = jobHash(readFileSync(recordPath));
    expect(statSync(recordPath).size).toBeGreaterThan(twoMiB);
    const publishHead = run(['git', 'rev-parse', 'HEAD'], root, env).stdout.trim();
    const jobBindingCommit = run(['git', 'rev-parse', 'HEAD~1'], root, env).stdout.trim();
    expect(jobBindingCommit).not.toBe(writerHead);
    expect(run(['git', 'diff-tree', '--no-commit-id', '--name-only', '-r', jobBindingCommit], root, env).stdout.trim().split('\n'))
      .toEqual(['project.json']);
    expect(run(['git', 'log', '-1', '--format=%s', publishHead], root, env).stdout.trim())
      .toBe(`publish: current direction ${publishedRecordHash.slice(0, 12)}`);
    expect(run(['git', 'diff-tree', '--no-commit-id', '--name-only', '-r', publishHead], root, env).stdout.trim().split('\n'))
      .toEqual([CURRENT_LIVE_MANIFEST]);
    expect(run(['git', 'status', '--porcelain'], root, env).stdout.trim()).toBe('');

    // Also verify comment ingestion (`git show <commit>:./project.json` on >2 MiB) binds commit with 0 warnings.
    const page = await openOwnerPage(root, openedDirection.url);
    expect((page.head.source as JsonObject).commit).toBe(publishHead);
    const commentReply = await page.submitComment('Large >2 MiB record published cleanly.');
    expect(commentReply).toMatchObject({ ok: true, value: { schema: 'rig-review/act@10', kind: 'comments' } });
    const actId = String((commentReply.value as JsonObject).actId);
    const ingested = await runCli(root, ['comment', root, '--from-review', actId, '--json']);
    expect({ exit: ingested.exit, stderr: ingested.stderr }).toEqual({ exit: 0, stderr: '' });
    const ingestedJson = JSON.parse(ingested.stdout) as JsonObject;
    expect(ingestedJson.warnings).toBeUndefined();
    expect((ingestedJson.entry as JsonObject).record).toEqual({
      sha256: publishedRecordHash,
      commit: publishHead,
    });
  },
  35_000,
);

test('#1176 spawn errors (error set or status === null) quote the failure and never report record not held', async () => {
  const gitRoot = cloneExampleCurrent({ git: true });
  const recordBytes = readFileSync(join(gitRoot, 'project.json'));
  const recordHash = jobHash(recordBytes);
  const project = JSON.parse(recordBytes.toString('utf8')) as JsonObject;
  const prepared = prepareCurrentManifest(gitRoot, project, 'direction', recordHash);

  const realGitRes = spawnGitSync(['--exec-path'], { cwd: gitRoot, encoding: 'utf8' });
  expect(realGitRes.status).toBe(0);
  const whichGit = Bun.which('git')!;
  expect(whichGit).toBeTruthy();

  const savedPath = process.env.PATH;
  const emptyBin = realpathSync(mkdtempSync(join(tmpdir(), 'create-empty-bin-')));
  const signalBin = realpathSync(mkdtempSync(join(tmpdir(), 'create-signal-bin-')));
  roots.push(emptyBin, signalBin);

  const wrapperGit = join(signalBin, 'git');
  writeFileSync(
    wrapperGit,
    `#!/bin/sh\nfor arg in "$@"; do\n  case "$arg" in\n    show) kill -TERM $$ ;;\n  esac\ndone\nexec "${whichGit}" "$@"\n`,
  );
  chmodSync(wrapperGit, 0o755);

  try {
    // 1. Spawn error with `error` set (ENOENT).
    process.env.PATH = emptyBin;
    expect(() => resolvePublishedRecordCommit(gitRoot, recordHash)).toThrow(/ENOENT/);
    const enoentCommit = commitCurrentPublication(gitRoot, 'direction', recordHash, prepared.closurePaths);
    expect(enoentCommit.commit).toBeUndefined();
    expect(enoentCommit.warning?.code).toBe('PROJECT_COMMIT_FAILED');
    expect(enoentCommit.warning?.message).toContain('ENOENT');
    expect(enoentCommit.warning?.message).not.toContain('HEAD does not hold');

    await expect(
      readPublished({
        root: gitRoot,
        record: { path: 'project.json', sha256: recordHash },
        result: { path: CURRENT_LIVE_MANIFEST, selector: { kind: 'current', output: 'direction', record: recordHash } as never },
      }),
    ).rejects.toMatchObject({
      code: 'PROJECT_COMMIT_FAILED',
      message: expect.stringContaining('ENOENT'),
    });

    // 2. Spawn error with `status === null` (signal termination during `git show`).
    process.env.PATH = `${signalBin}:${savedPath ?? ''}`;
    expect(() => resolvePublishedRecordCommit(gitRoot, recordHash)).toThrow(/SIGTERM/);
    const signalCommit = commitCurrentPublication(gitRoot, 'direction', recordHash, prepared.closurePaths);
    expect(signalCommit.commit).toBeUndefined();
    expect(signalCommit.warning?.code).toBe('PROJECT_COMMIT_FAILED');
    expect(signalCommit.warning?.message).toContain('git terminated by signal SIGTERM');
    expect(signalCommit.warning?.message).not.toContain('HEAD does not hold');
    expect(signalCommit.warning?.message).not.toContain('changed while saving');
  } finally {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
  }
});
