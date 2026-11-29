import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '../src/templates.ts';
import { materializeHistoricalReviewDirection } from './historical-review-package-events.ts';
import { materializeHistoricalReviewStillCheckpoint } from './historical-review-still-fixtures.ts';

const fixtureRoot = join(import.meta.dir, '../tests/fixtures/historical-review/acts/fold-signoff-actor');
const first = '1.0.0';
const folded = '1.8.0';
const cases = [
  { name: 'folded-rig', create: folded, review: '4.4.0', at: '2026-11-28T12:00:00.000Z', reviewer: 'synthetic-owner', stage: 'rig-review' },
  { name: 'direction-signoff', create: first, review: '4.0.0', at: '2026-11-28T12:00:00.000Z', reviewer: 'synthetic-owner', stage: 'direction-review' },
  { name: 'legacy-actor-before-cutoff', create: first, review: '4.0.0', at: '2026-11-21T23:59:00.000Z', reviewer: 'agent', stage: 'rig-review' },
  { name: 'legacy-actor-at-cutoff', create: first, review: '4.0.0', at: '2026-11-22T00:00:00.000Z', reviewer: 'agent', stage: 'rig-review' },
] as const;
type FixtureCase = typeof cases[number];

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const read = (path: string): JsonObject => JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
const sha256 = (bytes: string | Buffer): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

function installFolded(scratch: string): string {
  const root = join(scratch, folded);
  mkdirSync(root);
  writeFileSync(join(root, 'package.json'), '{"private":true}\n');
  const result = Bun.spawnSync(['npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--save-exact', `@rig-c/create@${folded}`], {
    cwd: root, stdout: 'pipe', stderr: 'pipe', timeout: 120_000,
    env: { ...process.env, npm_config_update_notifier: 'false' },
  });
  equal(result.exitCode, 0, `Install Create ${folded}: ${result.stderr.toString()}`);
  return root;
}

function verifyRelease(root: string, create: string, review: string): void {
  const modules = join(root, 'node_modules');
  const packageRoot = join(modules, '@rig-c/create');
  const manifest = read(join(packageRoot, 'package.json'));
  equal(manifest.version, create);
  equal((manifest.dependencies as JsonObject)['@rig-c/review'], review);
  equal(read(join(modules, '@rig-c/review/package.json')).version, review);
}

function prepareProject(root: string, fixture: FixtureCase, installation: string): void {
  const packageRoot = join(installation, 'node_modules/@rig-c/create');
  if (fixture.stage === 'direction-review') {
    materializeHistoricalReviewDirection(root);
    cpSync(join(packageRoot, 'templates/example-chain/checkpoints/4-direction-post/project.json'), join(root, 'project.json'));
    for (const path of ['evidence/scene/s1.json', 'evidence/direction/v2.json']) rmSync(join(root, path));
  } else if (fixture.reviewer === 'agent') {
    materializeHistoricalReviewStillCheckpoint(root);
  } else {
    cpSync(join(packageRoot, 'templates/example-chain/checkpoints/3-rig-review'), root, { recursive: true });
  }
  const dependencies = read(join(packageRoot, 'package.json')).dependencies as JsonObject;
  const manifestPath = join(root, 'package.json');
  const manifest = read(manifestPath);
  writeFileSync(manifestPath, json({ ...manifest, dependencies: { ...dependencies, '@rig-c/create': fixture.create } }));
  cpSync(join(installation, 'package-lock.json'), join(root, 'package-lock.json'));
  symlinkSync(join(installation, 'node_modules'), join(root, 'node_modules'), 'dir');
}

interface Publication {
  publicationId: string;
  instanceKey: string;
  source: { sourceHash: string; projectHash: string };
}

async function ownerUrl(stream: ReadableStream<Uint8Array>): Promise<URL> {
  let url: URL | undefined;
  for await (const line of lines(stream, false)) {
    if (!url) url = new URL(line);
    else if (line.startsWith('job: asked ')) return url;
  }
  throw Error('Historical Review host exited before publishing and asking on its owner page');
}

async function* lines(stream: ReadableStream<Uint8Array>, cancel = true): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    for (;;) {
      const packet = await reader.read();
      if (packet.done) break;
      text += decoder.decode(packet.value, { stream: true });
      let end: number;
      while ((end = text.indexOf('\n')) !== -1) {
        const line = text.slice(0, end).trim();
        text = text.slice(end + 1);
        if (line) yield line;
      }
    }
  } finally {
    if (cancel) await reader.cancel();
    reader.releaseLock();
  }
}

async function submit(origin: URL, port: string, fixture: FixtureCase, png: Buffer | undefined) {
  equal(origin.protocol, 'http:');
  equal(origin.hostname, '127.0.0.1');
  ok(origin.hash.startsWith('#cap=') && origin.hash.length > '#cap='.length);
  ok(/^\d+$/.test(port));
  const base = new URL(origin.pathname, origin.origin);
  base.port = port;
  const headers = { origin: origin.origin, 'X-Review-Capability': origin.hash.slice('#cap='.length), 'content-type': 'application/json' };
  const request = (route: string, body?: unknown) => fetch(new URL(route, base), {
    headers, signal: AbortSignal.timeout(12_000),
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
  const response = await request('events').catch(error => { throw Error(`${fixture.name} events request: ${String(error)}`); });
  equal(response.status, 200, `${fixture.name} events`);
  const kind = fixture.stage === 'rig-review' ? 'review-verdict' : 'signoff';
  let publication: Publication | undefined;
  let ask: { askId: string; generation: number } | undefined;
  for await (const line of lines(response.body!)) {
    const event = JSON.parse(line);
    if (event.type === 'published') publication = event.publication;
    if (event.type === 'pending' && event.ask.subject.kind === kind) {
      ask = { askId: event.ask.askId, generation: event.generation };
      break;
    }
  }
  ok(publication && ask, `${fixture.name}: publication and pending ${kind}`);
  const { publicationId, instanceKey, source } = publication;
  const post = async (route: string, body: unknown): Promise<JsonObject> => {
    const response = await request(`ui/${route}`, body).catch(error => { throw Error(`${fixture.name} ${route} request: ${String(error)}`); });
    const envelope = await response.json() as { ok: boolean; error?: { code: string }; value: JsonObject };
    equal(response.status, 200, `${fixture.name} ${route}: ${envelope.error?.code ?? ''}`);
    equal(envelope.ok, true, `${fixture.name} ${route}`);
    return envelope.value;
  };
  const pageId = 'synthetic-page';
  const display = await post('displayed', { publicationId, pageId, sourceHash: source.sourceHash });
  const act = await post('acts', {
    publicationId, pageId, displayedNonce: display.displayedNonce, expectedGeneration: ask.generation,
    askId: ask.askId, submissionId: 'synthetic-submission', kind,
    value: kind === 'signoff'
      ? { stage: fixture.stage, decision: 'approved', words: '  Approve synthetic direction.\r\n' }
      : { stage: fixture.stage, verdict: 'approved', words: '  Approve synthetic rig.\r\n' },
    ...(png ? { capture: {
      png: `data:image/png;base64,${png.toString('base64')}`, width: png.readUInt32BE(16), height: png.readUInt32BE(20),
      camera: 'fixed', framing: 'default', view: 'whole-rig', frame: 'setup', playing: false,
      binding: { publicationId, instanceKey, sourceHash: source.sourceHash, pageId, askId: ask.askId, drawGeneration: 1, playerGeneration: 0 },
    } } : {}),
  });
  equal(act.publicationId, publicationId);
  equal((act.source as JsonObject).projectHash, source.projectHash);
  return { act, source };
}

async function generateCase(out: string, work: string, fixture: FixtureCase, installation: string): Promise<void> {
  mkdirSync(work);
  const root = join(work, 'project');
  const tmp = join(work, 'tmp');
  mkdirSync(tmp, { mode: 0o700 });
  prepareProject(root, fixture, installation);
  cpSync(join(fixtureRoot, 'preload.js'), join(root, 'fixture-preload.js'));
  writeFileSync(join(root, 'bunfig.toml'), 'preload = ["./fixture-preload.js"]\n');
  const portFile = join(work, 'port');
  const env = { ...process.env,
    HISTORICAL_ACT_NOW: fixture.at, HISTORICAL_ACT_PORT_FILE: portFile, HISTORICAL_ACT_UUID_PREFIX: sha256(fixture.name).slice(0, 8),
    TMPDIR: tmp, TMP: tmp, TEMP: tmp, RIG_REVIEW_STATE_DIR: join(work, 'review-state') };
  const command = [process.execPath, join(installation, 'node_modules/@rig-c/create/src/cli.ts')];
  const direction = fixture.stage === 'direction-review';
  if (direction) {
    const steps = [
      ['input', 'add', 'inputs/background.png', root, '--origin', 'synthetic plate'],
      ['scene', 'write', '--rig', '1', '--background', 'inputs/background.png', '--citations-file', 'evidence/scene-citations.json', root],
      ['direction', 'write', '2', root, '--file', 'evidence/direction-input.json', '--rig', '1'],
      ['advance', 'direction-review', root],
      ['review', '2', root, '--review', 'direction-review', '--verdict', 'accepted', '--by', 'user',
        '--verbatim', 'Synthetic owner accepts the direction.', '--source', 'chat'],
    ];
    for (const [index, args] of steps.entries()) {
      const now: string = new Date(Date.parse(fixture.at) - (steps.length - index) * 1000).toISOString();
      const step = Bun.spawnSync([...command, ...args],
        { cwd: root, env: { ...env, HISTORICAL_ACT_NOW: now }, stdout: 'pipe', stderr: 'pipe', timeout: 15_000 });
      equal(step.exitCode, 0, `Historical direction ${args.slice(0, 2).join(' ')}: ${step.stderr}`);
    }
  }
  const host = Bun.spawn([...command, 'job', 'open', root, '--reviewer', fixture.reviewer, '--role', 'owner',
    ...(direction ? ['--plan'] : ['--rig', '1'])], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
  const hostErrors = new Response(host.stderr).text();
  const timeout = setTimeout(() => host.kill('SIGTERM'), 25_000);
  try {
    const url = await ownerUrl(host.stdout);
    const port = readFileSync(portFile, 'utf8');
    const png = direction ? undefined : readFileSync(join(root, 'evidence/setup.png'));
    const { act, source } = await submit(url, port, fixture, png);
    equal(act.at, fixture.at);
    deepStrictEqual(act.authority, { actor: 'human', channel: 'review-ui', reviewer: { id: fixture.reviewer, role: 'owner' } });
    const record = join(root, 'project.json');
    const before = readFileSync(record);
    equal(sha256(before), source.projectHash, `${fixture.name} publication binds pre-write bytes`);
    const writer = Bun.spawn([...command, ...(direction ? ['signoff', 'direction-review'] : ['review', '1']), root,
      '--from-review', String(act.actId), '--json'], { cwd: root, env: { ...env, HISTORICAL_ACT_REAL_PORT: port },
      stdout: 'pipe', stderr: 'pipe', timeout: 15_000 });
    const [stdout, stderr, exit] = await Promise.all([new Response(writer.stdout).text(), new Response(writer.stderr).text(), writer.exited]);
    equal(exit, 0, `${fixture.name} writer: ${stderr}`);
    equal(stderr, '');
    const project = read(record);
    const acts = project.review_acts as JsonObject[];
    const signoffs = project.signoffs as JsonObject[];
    const versions = project.versions as JsonObject[];
    const receipt = acts.at(-1)!;
    equal(receipt.actId, act.actId);
    equal(receipt.jobId, act.jobId);
    equal(receipt.sha256, sha256(String(receipt.bytes)), `${fixture.name} retained act digest`);
    deepStrictEqual(JSON.parse(String(receipt.bytes)), act, `${fixture.name} retained act matches Review response`);
    const emitted = JSON.parse(stdout);
    if (direction) {
      equal(receipt.kind, 'signoff');
      const signoff = signoffs.at(-1)!;
      deepStrictEqual(emitted, signoff, `${fixture.name} stdout signoff matches record`);
      equal(receipt.record_sha256, sha256(before));
      equal(receipt.target_version, 2);
      equal(receipt.verdict, 'versions[1].verdicts[0]');
      const targetDirection = (versions[1]!.provenance as JsonObject).direction as JsonObject;
      deepStrictEqual(signoff.target, { version: 2, verdict: receipt.verdict, direction: targetDirection });
      equal(sha256(readFileSync(join(root, String(targetDirection.path)))), targetDirection.sha256);
    } else {
      const version = versions.find(row => row.n === receipt.version)!;
      const verdict = (version.verdicts as JsonObject[])[Number(receipt.verdict)];
      deepStrictEqual(emitted.verdict, verdict, `${fixture.name} stdout verdict matches record`);
      equal(emitted.verdict_path, `versions[v${receipt.version}].verdicts[${receipt.verdict}]`);
      equal(emitted.stage, project.stage);
      equal(verdict?.by, 'user');
      if (fixture.create === folded) {
        equal(receipt.signoff, signoffs.length - 1);
        equal(signoffs[Number(receipt.signoff)]!.source, verdict?.source);
        const sidecar = readFileSync(join(root, `evidence/v1/${receipt.sha256}.act.json`));
        equal(sidecar.toString('utf8'), receipt.bytes, `${fixture.name} act sidecar bytes`);
      } else equal(receipt.signoff, undefined);
      const evidenceFiles = receipt.added_evidence as JsonObject[];
      equal(evidenceFiles.length, 1, `${fixture.name} has one newly retained still`);
      for (const evidence of evidenceFiles) {
        const still = readFileSync(join(root, String(evidence.path)));
        deepStrictEqual(still, png, `${fixture.name} still bytes`);
        equal(sha256(still), evidence.sha256);
      }
    }
    writeFileSync(join(work, 'writer.stdout.json'), stdout);
    writeFileSync(join(out, `${fixture.name}.json`), json({
      before_sha256: sha256(before), after_sha256: sha256(readFileSync(record)), versions, signoffs, review_acts: acts,
    }));
    console.log(`${fixture.name}: Create ${fixture.create} / Review ${fixture.review}, UI displayed and acts HTTP 200, writer exit 0, stdout ${direction ? 'signoff' : 'verdict'} matches recorded row`);
  } catch (error) {
    host.kill('SIGTERM');
    const detail = await hostErrors;
    throw Error(`${fixture.name}: ${String(error)}${detail ? `\n${detail}` : ''}`, { cause: error });
  } finally {
    clearTimeout(timeout);
    host.kill('SIGTERM');
    await host.exited;
  }
}

export async function generateHistoricalReviewActFixtures(out: string, scratch: string, firstInstallation: string): Promise<void> {
  const work = join(realpathSync(scratch), 'fold-signoff-actor');
  mkdirSync(work);
  const foldedInstallation = installFolded(work);
  verifyRelease(firstInstallation, first, '4.0.0');
  verifyRelease(foldedInstallation, folded, '4.4.0');
  const modules = join(firstInstallation, 'node_modules');
  const packageRoot = join(modules, '@rig-c/create');
  const fallbackModules = join(packageRoot, 'node_modules');
  const fallbackLock = join(packageRoot, 'package-lock.json');
  // The 1.0.0 Review host fallback resolves Parts from the Create package itself.
  // Scope that layout to the folded-act captures before other cases reuse the install.
  symlinkSync(modules, fallbackModules, 'dir');
  try {
    cpSync(join(firstInstallation, 'package-lock.json'), fallbackLock);
    for (const fixture of cases) {
      await generateCase(out, join(work, fixture.name), fixture, fixture.create === first ? firstInstallation : foldedInstallation);
    }
  } finally {
    rmSync(fallbackLock, { force: true });
    rmSync(fallbackModules);
  }
}
