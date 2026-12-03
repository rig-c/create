import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { JsonObject } from '../src/templates.ts';
import { runChildSyncBytes } from '../tests/child-deadline.ts';

const repo = join(import.meta.dir, '..');
const fixture = join(repo, 'tests/fixtures/historical-review/bust');
const preload = join(fixture, '../acts/fold-signoff-actor/preload.js');
const reviewBuild = 'derived/review/v1/out/check/build/skeleton.model.json';
const portableConfig = 'derived/review/v1/config.json';
const workingConfig = 'work/config.json';
export const HISTORICAL_REVIEW_BUST_AT = '2026-11-29T15:01:00.000Z';
const sha256 = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const read = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

interface Input {
  path: string;
  sha256: string;
  source: string;
}
type Project = JsonObject & {
  versions: JsonObject[];
  review_acts: JsonObject[];
  corrections?: JsonObject[];
};
interface Check {
  effective_stage: string;
  refusals: JsonObject[];
  warnings: JsonObject[];
}
interface Source {
  selector: { kind: string; version: number };
  projectHash: string;
  sourceHash: string;
  model: { path: string; sha256: string };
}
interface Publication {
  publicationId: string;
  instanceKey: string;
  source: Source;
  chestLandmarks: {
    slot: string;
    skin: string;
    attachment: string;
    basis: 'setup';
    bust: JsonObject & { apex_l: [number, number] };
    source: { hash: string; frame: { width: number; height: number }; configHash: string };
  }[];
}
interface PendingAsk {
  askId: string;
  publicationId: string;
  subject: { kind: string; stage: string };
}
interface Act {
  actId: string;
  jobId: string;
  askId: string;
  publicationId: string;
  at: string;
  schema: string;
  source: Source;
  value: { verdict: string; chestLandmarks: unknown[]; meshEdits?: unknown[] };
  still: { sha256: string; path: string; frame: string };
}
interface Receipt extends JsonObject {
  actId: string;
  jobId: string;
  bytes: string;
  sha256: string;
  verdict: number;
  added_evidence: (JsonObject & { path: string; sha256: string })[];
}
interface Recorded {
  verdict: JsonObject;
  verdict_path: string;
  bust_landmark_commands: string[];
}

function inventory(): Input[] {
  return read<Input[]>(join(fixture, 'inventory.json'));
}

/** Copy the Nova registration closure without changing any producer bytes. */
export function materializeHistoricalReviewBustCheckpoint(root: string): void {
  for (const row of inventory()) {
    const source = join(row.source.startsWith('inputs/') ? fixture : repo, row.source);
    const bytes = readFileSync(source);
    equal(sha256(bytes), row.sha256, `bust fixture input differs: ${row.path}`);
    const path = join(root, row.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { flag: 'wx' });
  }
}

function stableTree(root: string, dir = ''): Record<string, string> {
  const tree: Record<string, string> = {};
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    // The live owner's outbox and binding are private runtime state.
    if (dir === '' && (entry.name === 'node_modules' || entry.name.startsWith('.rig-create-review'))) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) Object.assign(tree, stableTree(root, path));
    else {
      ok(entry.isFile(), `unexpected file kind in bust fixture: ${path}`);
      tree[path] = sha256(readFileSync(join(root, path)));
    }
  }
  return tree;
}

async function* lines(stream: ReadableStream<Uint8Array>, cancel: boolean): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      rest += decoder.decode(value, { stream: true });
      for (let end; (end = rest.indexOf('\n')) !== -1;) {
        const line = rest.slice(0, end).trim();
        rest = rest.slice(end + 1);
        if (line) yield line;
      }
    }
  } finally {
    if (cancel) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function ownerUrl(stream: ReadableStream<Uint8Array>): Promise<URL> {
  let url: URL | undefined;
  for await (const line of lines(stream, false)) {
    if (!url) {
      ok(URL.canParse(line), 'historical bust host did not print an owner URL');
      url = new URL(line);
    } else if (line.startsWith('job: asked ')) return url;
  }
  throw Error('historical bust host exited before the numbered ask');
}

async function pendingAsk(url: URL, headers: HeadersInit) {
  const response = await fetch(new URL('events', url), { headers, signal: AbortSignal.timeout(10_000), redirect: 'error' });
  equal(response.status, 200);
  ok(response.body);
  let publication: Publication | undefined;
  for await (const line of lines(response.body, true)) {
    const event = JSON.parse(line) as { type: string; generation: number; publication?: Publication; ask?: PendingAsk };
    if (event.type === 'published') publication = event.publication;
    if (event.type === 'pending' && publication && event.ask?.publicationId === publication.publicationId
      && event.ask.subject.kind === 'review-verdict' && event.ask.subject.stage === 'rig-review') {
      return { publication, ask: event.ask, generation: event.generation };
    }
  }
  throw Error('historical bust publication did not emit a rig-review verdict ask');
}

/** Run the original 1.19.0 numbered writer against its pinned Review host. */
export async function generateHistoricalReviewBustFixtures(out: string, scratch: string): Promise<void> {
  const work = join(realpathSync(scratch), 'bust-writer');
  const installation = join(work, 'install');
  mkdirSync(installation, { recursive: true });

  const lock = inventory().find(row => row.path === 'package-lock.json')!;
  const bytes = readFileSync(join(fixture, lock.source));
  equal(sha256(bytes), lock.sha256, 'historical bust lock bytes');
  writeFileSync(join(installation, 'package-lock.json'), bytes);
  writeFileSync(join(installation, 'package.json'), json({ private: true, dependencies: { '@rig-c/create': '1.19.0' } }));
  const install = runChildSyncBytes(['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: installation, timeoutMs: 90_000,
  });
  equal(install.code, 0, `historical bust pinned install: ${install.stderr}`);
  const modules = join(installation, 'node_modules');
  const create = join(modules, '@rig-c/create');
  const review = join(modules, '@rig-c/review');
  for (const [pkg, version] of [[create, '1.19.0'], [review, '4.12.0'],
    [join(modules, '@rig-c/parts'), '2.52.1'], [join(modules, '@rig-c/core'), '3.8.1']] as const) {
    equal(read<{ version: string }>(join(pkg, 'package.json')).version, version);
  }
  for (const name of ['bust', 'bust-mesh'] as const) {
    await generateCase(out, join(work, name), modules, name);
  }
}

async function generateCase(out: string, work: string, modules: string, name: 'bust' | 'bust-mesh'): Promise<void> {
  const mixed = name === 'bust-mesh';
  const root = join(work, 'project');
  const tmp = join(work, 'tmp');
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  materializeHistoricalReviewBustCheckpoint(root);
  const create = join(modules, '@rig-c/create');
  const review = join(modules, '@rig-c/review');
  const { requestDigest } = await import(join(review, 'src/job-api.ts')) as { requestDigest(value: unknown): string };
  symlinkSync(modules, join(root, 'node_modules'), 'dir');
  cpSync(preload, join(root, 'fixture-preload.js'));
  writeFileSync(join(root, 'bunfig.toml'), 'preload = ["./fixture-preload.js"]\n');

  const portFile = join(work, 'port');
  const env = { ...process.env, HISTORICAL_ACT_NOW: HISTORICAL_REVIEW_BUST_AT,
    HISTORICAL_ACT_PORT_FILE: portFile, HISTORICAL_ACT_UUID_PREFIX: sha256(`historical-review-${name}`).slice(0, 8),
    ...(mixed ? { HISTORICAL_ACT_MESH_REVISION: 'fixed' } : {}),
    TMPDIR: tmp, TMP: tmp, TEMP: tmp, RIG_REVIEW_STATE_DIR: join(work, 'review-state') };
  const command = [process.execPath, join(create, 'src/cli.ts')];
  const path = join(root, 'project.json');
  const record = () => readFileSync(path);
  const checkpoint = record();
  const before = read<Project>(path);
  const configSha = sha256(readFileSync(join(root, workingConfig)));
  const packageConfigSha = sha256(readFileSync(join(root, portableConfig)));
  const modelSha = sha256(readFileSync(join(root, reviewBuild)));
  const png = readFileSync(join(fixture, 'setup.png'));
  equal(sha256(png), '02e6ea41dfec89a7eced0f66b98e0fea048846c6f4174fa1cc7631fe360e614f');
  const registered = before.versions[0]!;
  equal(registered.n, 1);
  equal((registered.registration as JsonObject).kind, 'frozen-rig/1');
  equal(((registered.registration as JsonObject).config_source as JsonObject).sha256, configSha);
  equal(before.review_job, undefined);

  async function run<T>(step: string, invocation: string[], port?: string): Promise<T> {
    const child = Bun.spawn([...command, ...invocation], {
      cwd: root, env: { ...env, ...(port ? { HISTORICAL_ACT_REAL_PORT: port } : {}) },
      stdout: 'pipe', stderr: 'pipe', timeout: mixed ? 35_000 : 20_000,
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    writeFileSync(join(work, `${step}.stdout`), stdout);
    writeFileSync(join(work, `${step}.stderr`), stderr);
    writeFileSync(join(work, `${step}.exit`), String(exit));
    equal(exit, 0, `historical bust ${step}: ${stderr}`);
    return JSON.parse(stdout) as T;
  }

  async function check(step: string, port?: string): Promise<void> {
    const bytes = record();
    const result = await run<Check>(step, ['interview', '--check', root, '--json'], port);
    equal(result.effective_stage, 'rig-review');
    deepStrictEqual(result.refusals, []);
    deepStrictEqual(record(), bytes, `${step} changed project bytes`);
  }

  await check('precheck');
  const host = Bun.spawn([...command, 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', '1'],
    { cwd: root, env, stdout: 'pipe', stderr: 'pipe', timeout: 45_000 });
  const hostErrors = new Response(host.stderr).text();
  try {
    const owner = await ownerUrl(host.stdout);
    equal(owner.protocol, 'http:');
    equal(owner.hostname, '127.0.0.1');
    ok(owner.hash.startsWith('#cap=') && owner.hash.length > 5);
    const port = readFileSync(portFile, 'utf8');
    ok(/^\d+$/.test(port));
    const base = new URL(owner.pathname, owner.origin);
    base.port = port;
    const headers = { Origin: owner.origin, 'X-Review-Capability': owner.hash.slice(5), 'Content-Type': 'application/json' };
    const { publication, ask, generation } = await pendingAsk(base, headers);
    const { publicationId, instanceKey, source } = publication;
    deepStrictEqual(source.selector, { kind: 'rig', version: 1 });
    deepStrictEqual(source.model, { path: reviewBuild, sha256: modelSha });
    equal(source.projectHash, sha256(record()));
    equal(publication.chestLandmarks.length, 1);
    const [seed] = publication.chestLandmarks;
    equal(seed!.slot, 'torso');
    equal(seed!.source.configHash, packageConfigSha);
    const config = read<{ meshes: { torso: { contour: { bust: JsonObject } } } }>(join(root, workingConfig));
    deepStrictEqual(seed!.bust, config.meshes.torso.contour.bust);

    const post = async (route: string, body: object, requestHeaders: HeadersInit = headers): Promise<Response> => {
      const response = await fetch(new URL(route, base), { method: 'POST', headers: requestHeaders,
        body: JSON.stringify(body), signal: AbortSignal.timeout(10_000), redirect: 'error' });
      if (!response.ok) throw Error(`historical bust ${route}: HTTP ${response.status} ${await response.text()}`);
      return response;
    };
    const pageId = 'synthetic-bust';
    const displayed = await (await post('ui/displayed', { publicationId, pageId, sourceHash: source.sourceHash })).json() as
      { ok: boolean; value: { displayedNonce: string } };
    ok(displayed.ok);
    const { configHash: _configHash, ...editSource } = seed!.source;
    const [leftX, leftY] = seed!.bust.apex_l;
    const edit = { attachment: seed!.attachment, basis: seed!.basis, skin: seed!.skin, slot: seed!.slot,
      bust: { ...seed!.bust, apex_l: [leftX + 1, leftY] }, source: editSource };
    const chestLandmarks = [{ edit, sha256: requestDigest(edit) }];
    let meshEdits: { edit: object; sha256: string }[] | undefined;
    if (mixed) {
      const { readModel, readSetupMesh, underNoSkin } = await import(join(modules, '@rig-c/core/src/core/entry.ts')) as
        typeof import('@rig-c/core/core');
      const model = readFileSync(join(root, reviewBuild), 'utf8');
      const { stage } = JSON.parse(model) as { stage: { x: number; y: number; height: number } };
      const target = { slot: seed!.slot, skin: seed!.skin, attachment: seed!.attachment };
      const mesh = readSetupMesh(underNoSkin(readModel(model)), target);
      const positions = Array.from({ length: mesh.vertices.length / 2 }, (_, i) =>
        [mesh.vertices[2 * i]! - stage.x, stage.y + stage.height - mesh.vertices[2 * i + 1]!]);
      const vertex = mesh.hull!;
      const from = positions[vertex];
      ok(from, 'historical registered torso has an interior vertex');
      const meshEdit = { ...target, basis: 'setup', source: { ...editSource, hullLength: mesh.hull, positions,
        triangleCount: mesh.triangles.length / 3, vertexCount: positions.length },
        ops: [{ op: 'move', v: vertex, from, to: [Math.round((from[0]! + 0.5) * 100) / 100, Math.round(from[1]! * 100) / 100] }] };
      meshEdits = [{ edit: meshEdit, sha256: requestDigest(meshEdit) }];
    }
    const submitted = await (await post('ui/acts', {
      publicationId, askId: ask.askId, pageId, displayedNonce: displayed.value.displayedNonce,
      expectedGeneration: generation, submissionId: 'synthetic-submit-bust', kind: 'review-verdict',
      value: { stage: 'rig-review', verdict: 'changes-requested', words: '', chestLandmarks,
        ...(meshEdits ? { meshEdits } : {}) },
      capture: {
        png: `data:image/png;base64,${png.toString('base64')}`, width: png.readUInt32BE(16), height: png.readUInt32BE(20),
        camera: 'fixed', framing: 'default', view: 'whole-rig', frame: 'setup', playing: false,
        binding: { publicationId, instanceKey, sourceHash: source.sourceHash, pageId, askId: ask.askId,
          drawGeneration: 1, playerGeneration: 0 },
      },
    })).json() as { ok: boolean; value: Act };
    ok(submitted.ok);

    const binding = read<{ jobId: string; fetchCapability: string }>(join(root, '.rig-create-review-binding.json'));
    const query = { schema: 'rig-review/job-api@2', verb: 'fetch-act', jobId: binding.jobId,
      actId: submitted.value.actId, requestId: 'synthetic-fetch-bust' };
    const fetchExport = (accept: string) => post('api', query, {
      Authorization: `Bearer ${binding.fetchCapability}`, 'Content-Type': 'application/json', Accept: accept,
    });
    const raw = Buffer.from(await (await fetchExport('application/vnd.rig-review.act+json')).arrayBuffer());
    const still = Buffer.from(await (await fetchExport('image/png')).arrayBuffer());
    const act = JSON.parse(raw.toString('utf8')) as Act;
    deepStrictEqual(act, submitted.value);
    equal(act.schema, 'rig-review/act@9');
    equal(act.at, HISTORICAL_REVIEW_BUST_AT);
    equal(act.jobId, binding.jobId);
    equal(act.publicationId, publicationId);
    equal(act.askId, ask.askId);
    deepStrictEqual(act.source, source);
    equal(act.value.verdict, 'changes-requested');
    equal(act.value.chestLandmarks.length, 1);
    deepStrictEqual(act.value.meshEdits, meshEdits);
    equal(act.still.frame, 'setup');
    equal(act.still.sha256, sha256(png));
    deepStrictEqual(still, png);

    await check('pre-ingest-check', port);
    const replayArgs = ['review', '1', root, '--from-review', act.actId, '--json'];
    const written = await run<Recorded>('ingest', [...replayArgs, '--config', workingConfig], port);
    const after = record();
    const project = read<Project>(path);
    const version = project.versions[0]!;
    const [receipt] = project.review_acts.slice(before.review_acts.length) as Receipt[];
    equal(project.review_acts.length, before.review_acts.length + 1);
    ok(receipt);
    equal(receipt.actId, act.actId);
    equal(receipt.jobId, act.jobId);
    equal(receipt.sha256, sha256(raw));
    deepStrictEqual(Buffer.from(receipt.bytes), raw);
    deepStrictEqual(receipt.bust_config, { path: workingConfig, sha256: configSha });
    const verdicts = version.verdicts as JsonObject[];
    equal(receipt.verdict, 0);
    equal(verdicts.length, 1);
    const verdict = verdicts[0]!;
    equal(verdict.verdict, 'bounced');
    equal(written.verdict_path, 'versions[v1].verdicts[0]');
    deepStrictEqual(written.verdict, verdict);
    const evidence = version.evidence as JsonObject[];
    equal(evidence.length, 1);
    deepStrictEqual(receipt.added_evidence, evidence);
    const [retained] = receipt.added_evidence;
    equal(retained!.path, `evidence/v1/${act.still.path}`);
    equal(retained!.sha256, sha256(png));
    deepStrictEqual(readFileSync(join(root, retained!.path)), png);
    const sidecar = readFileSync(join(root, 'evidence/v1', `${receipt.sha256}.act.json`));
    deepStrictEqual(sidecar, raw);

    const correction = mixed ? project.corrections?.at(-1) : undefined;
    if (mixed) {
      ok(correction);
      equal(correction.source, verdict.source);
      deepStrictEqual(correction.artifact, { kind: 'mesh-delta', actId: act.actId, sourceHash: source.sourceHash,
        payloadSha256: meshEdits![0]!.sha256, skin: seed!.skin, slot: seed!.slot, attachment: seed!.attachment });
      const outcome = correction.outcome as JsonObject;
      equal(outcome.kind, 'mesh-delta');
      equal(outcome.revision, 'derived/mesh-delta-fixture/1');
      const written = outcome.written as Array<{ path: string; sha256: string }>;
      equal(written.length, 11, 'historical mesh correction closure');
      for (const file of written) {
        equal(sha256(readFileSync(join(root, file.path))), file.sha256, `mesh correction file: ${file.path}`);
      }
    }
    // The job locator is the host's only runtime addition to the record.
    deepStrictEqual(project, { ...before, review_job: project.review_job,
      versions: [{ ...registered, verdicts, evidence }], review_acts: [...before.review_acts, receipt],
      ...(correction ? { corrections: [...(before.corrections ?? []), correction] } : {}) });
    const tree = stableTree(root);
    const replay = await run<Recorded>('replay', replayArgs, port);
    deepStrictEqual(replay.verdict, verdict);
    equal(replay.verdict_path, written.verdict_path);
    deepStrictEqual(replay.bust_landmark_commands, written.bust_landmark_commands);
    deepStrictEqual(record(), after);
    deepStrictEqual(stableTree(root), tree);
    for (const row of inventory()) {
      if (row.path !== 'project.json') equal(tree[row.path], row.sha256, `writer changed frozen input ${row.path}`);
    }
    await check('postcheck', port);

    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `${name}.act.json`), sidecar, { flag: 'wx' });
    writeFileSync(join(out, `${name}-publication.json`), readFileSync(join(root, 'review-live-v1.json')), { flag: 'wx' });
    writeFileSync(join(out, `${name}.json`), json({
      checkpoint_sha256: sha256(checkpoint), evidence, verdict, receipt, bust_landmark_commands: written.bust_landmark_commands,
      ...(correction ? { correction } : {}),
    }), { flag: 'wx' });
    if (correction) {
      const written = (correction.outcome as JsonObject).written as Array<{ path: string }>;
      for (const { path } of written) {
        const destination = join(out, `${name}-files`, path);
        mkdirSync(dirname(destination), { recursive: true });
        cpSync(join(root, path), destination, { force: false, errorOnExist: true });
      }
    }
    console.log(`${name}: Create 1.19.0 / Review 4.12.0, HTTP 200, zero check refusals, byte-identical replay`);
  } catch (error) {
    host.kill('SIGTERM');
    const codes = (await hostErrors).match(/\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+\b/g) ?? [];
    throw Error(`historical bust: ${String(error)}${codes.length ? ` (host: ${codes.join(', ')})` : ''}`, { cause: error });
  } finally {
    if (host.exitCode === null) host.kill('SIGTERM');
    await host.exited;
    await hostErrors;
  }
}
