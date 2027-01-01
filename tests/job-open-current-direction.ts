import { expect } from 'bun:test';
import { JOB_API_SCHEMA, startJobHost } from '@rig-c/review/job-host';
import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, posix } from 'node:path';
import { outputSetHash, treeFiles } from '../src/current.ts';
import { jobHash, jobHostStateRoot, readWriterBinding } from '../src/job-outbox.ts';
import {
  CURRENT_LIVE_MANIFEST,
  JOB_ENUMERATOR_ID,
  JOB_READER_ID,
  partsEnumerator,
  prepareCurrentManifest,
  readPublished,
} from '../src/job-publication.ts';
import type { JsonObject } from '../src/templates.ts';
import { run } from './helpers.ts';
import {
  cloneExampleCurrent,
  isolatedGitEnv,
  latestReceipt,
  openBackground,
  openOwnerPage,
  roots,
  runCli,
} from './job-open-current-fixture.ts';

export async function publishDirectionComment() {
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
}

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

export async function publishRetainedDirection() {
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
}

export async function refuseOversizedPage({ git }: { git: boolean }) {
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
}
