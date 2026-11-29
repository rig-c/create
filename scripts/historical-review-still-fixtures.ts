import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import type { JsonObject } from '../src/templates.ts';

const checkpoint = join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review');
const fixtureInputs = join(import.meta.dir, '../tests/fixtures/historical-review/stills/inputs');
const at = '2026-11-29T12:00:00.000Z';
const manifestName = 'review-live-v1.json';
const nodeCrypto = createRequire(import.meta.url)('node:crypto') as typeof import('node:crypto');
const digest = (bytes: string | Buffer): string => nodeCrypto.createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// The published record hashes include the listener port. Expose a stable synthetic
// locator while binding an ephemeral loopback port for each scratch run.
const invocation = process.env.RIG_CREATE_STILL_FIXTURE_INVOCATION;
if (invocation !== undefined) {
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args: [] | [ConstructorParameters<DateConstructor>[0]]) {
      super(args.length ? args[0] : RealDate.parse(at));
    }
    static now() { return RealDate.parse(at); }
  } as DateConstructor;
  let sequence = 0;
  function fixtureUuid(): ReturnType<typeof nodeCrypto.randomUUID> {
    const hash = digest(`${invocation}:${sequence++}`);
    return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  }
  nodeCrypto.randomUUID = fixtureUuid;
  syncBuiltinESMExports();
  globalThis.crypto.randomUUID = fixtureUuid;
  const portFile = process.env.RIG_CREATE_STILL_FIXTURE_PORT_FILE!;
  const virtualPort = 49152 + parseInt(digest('rig-create historical still').slice(0, 3), 16);
  const virtualOrigin = `http://127.0.0.1:${virtualPort}`;
  Bun.serve = new Proxy(Bun.serve, {
    apply(serve, receiver, [options]) {
      if (options.hostname !== '127.0.0.1' || options.port !== 0) throw Error('unexpected historical Review listener');
      const server = Reflect.apply(serve, receiver, [{ ...options, fetch(request: Request, host: unknown) {
        const url = new URL(request.url);
        return options.fetch(new Request(`${virtualOrigin}${url.pathname}${url.search}`, request), host);
      } }]);
      writeFileSync(portFile, String(server.port));
      Object.defineProperty(server, 'port', { value: virtualPort });
      return server;
    },
  });
  globalThis.fetch = new Proxy(globalThis.fetch, {
    apply(fetch, receiver, [request, options]) {
      const url = new URL(request instanceof Request ? request.url : request);
      if (url.origin !== virtualOrigin) return Reflect.apply(fetch, receiver, [request, options]);
      url.port = readFileSync(portFile, 'utf8');
      return Reflect.apply(fetch, receiver, [request instanceof Request ? new Request(url, request) : url, options]);
    },
  });
  // The historical CLI probes for a checkout even when the input is a scratch
  // project. Exercise its standalone-project path without running those probes.
  Bun.spawnSync = new Proxy(Bun.spawnSync, {
    apply(spawn, receiver, args) {
      if (Array.isArray(args[0]) && args[0][0] === 'git') {
        return { exitCode: 128, success: false, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
      }
      return Reflect.apply(spawn, receiver, args);
    },
  });
}

interface Publication {
  publicationId: string;
  instanceKey: string;
  source: { sourceHash: string; projectHash: string };
}
interface JobEvent {
  type: string;
  jobId: string;
  generation: number;
  publication?: Publication;
  ask?: { askId: string; publicationId: string; source: Publication['source']; subject: { kind: string } };
  act?: StillAct;
}
interface StillAct {
  actId: string;
  askId: string;
  jobId: string;
  publicationId: string;
  source: Publication['source'];
  still: { path: string; sha256: string };
}
interface Project extends JsonObject {
  versions: JsonObject[];
  review_acts: JsonObject[];
}

async function* jobEventLines(url: URL, headers: HeadersInit): AsyncGenerator<{ event: JobEvent; line: Buffer }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch(new URL('events', url), { headers, signal: controller.signal });
    equal(response.status, 200);
    ok(response.body);
    const reader = response.body.getReader();
    let buffered = Buffer.alloc(0);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffered = Buffer.concat([buffered, value]);
        let newline = buffered.indexOf(0x0a);
        while (newline !== -1) {
          const line = buffered.subarray(0, newline + 1);
          buffered = buffered.subarray(newline + 1);
          const text = line.toString('utf8');
          if (text.trim()) yield { event: JSON.parse(text) as JobEvent, line };
          newline = buffered.indexOf(0x0a);
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function publishedAsk(url: URL, headers: HeadersInit, previous?: string) {
  let generation = 0;
  let publication: Publication | undefined;
  for await (const { event, line } of jobEventLines(url, headers)) {
    generation = Math.max(generation, event.generation ?? 0);
    if (event.type === 'published' && event.publication && event.publication.publicationId !== previous) publication = event.publication;
    if (event.type === 'pending' && publication && event.ask?.publicationId === publication.publicationId
      && event.ask.subject.kind === 'review-verdict') {
      return { publication, ask: event.ask, jobId: event.jobId, generation, line };
    }
  }
  throw Error('published rig did not produce a review-verdict ask');
}

async function finalizedAct(url: URL, headers: HeadersInit, actId: string) {
  for await (const { event, line } of jobEventLines(url, headers)) {
    if (event.type === 'act' && event.act?.actId === actId) {
      return { jobId: event.jobId, generation: event.generation, act: event.act, line };
    }
  }
  throw Error('review-verdict submission did not produce a finalized event');
}

/** Restore the 1.0.0 report bytes that differ from the frozen chain checkpoint. */
export function materializeHistoricalReviewStillCheckpoint(root: string): void {
  cpSync(checkpoint, root, { recursive: true });
  cpSync(fixtureInputs, root, { recursive: true });
}

/** Capture the rows and evidence emitted by the original numbered still writer. */
export async function generateHistoricalReviewStills(out: string, scratch: string, firstInstall: string): Promise<void> {
  const modules = join(firstInstall, 'node_modules');
  const create = join(modules, '@rig-c/create');
  equal(JSON.parse(readFileSync(join(create, 'package.json'), 'utf8')).version, '1.0.0');
  equal(JSON.parse(readFileSync(join(modules, '@rig-c/review/package.json'), 'utf8')).version, '4.0.0');
  const cli = join(create, 'src/cli.ts');
  const work = join(realpathSync(scratch), 'still-writer');
  mkdirSync(work);
  const base = readFileSync(join(fixtureInputs, 'project.json'));
  let common: { manifest: Buffer; png: Buffer } | undefined;

  for (const mode of ['added', 'deduplicated'] as const) {
    const root = join(work, mode);
    materializeHistoricalReviewStillCheckpoint(root);
    symlinkSync(modules, join(root, 'node_modules'), 'dir');
    cpSync(join(firstInstall, 'package-lock.json'), join(root, 'package-lock.json'));
    const runtime = join(work, `${mode}-runtime`);
    mkdirSync(runtime);
    const portFile = join(runtime, 'review-port');
    const record = () => readFileSync(join(root, 'project.json'));
    const launch = (step: string, args: string[]) => Bun.spawn([process.execPath, cli, ...args], {
      cwd: root,
      env: { ...process.env, TMPDIR: runtime, TMP: runtime, TEMP: runtime,
        BUN_OPTIONS: `--preload=${import.meta.path}`, RIG_CREATE_STILL_FIXTURE_INVOCATION: `${mode}:${step}`,
        RIG_CREATE_STILL_FIXTURE_PORT_FILE: portFile },
      stdout: 'pipe', stderr: 'pipe', timeout: 25_000,
    });
    async function run(step: string, args: string[]) {
      const child = launch(step, args);
      const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      if (code !== 0) throw Error(`${step} exited ${code}\n${stderr}`);
      return stdout;
    }
    const openArgs = ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--rig', '1'];
    const host = launch('host', openArgs);
    const hostError = new Response(host.stderr).text();
    const hostOutput = host.stdout.pipeThrough(new TextDecoderStream()).getReader();
    const readiness = Promise.withResolvers<never>();
    const timer = setTimeout(() => readiness.reject(Error('historical job open timed out')), 8_000);
    try {
      let output = '';
      let url: URL | undefined;
      while (url === undefined) {
        const next = await Promise.race([hostOutput.read(), readiness.promise]);
        if (next.done) throw Error(`historical job open exited ${await host.exited}\n${await hostError}`);
        output += next.value;
        const ownerUrl = output.split('\n').slice(0, -1).find(line => line.includes('/jobs/') && line.includes('#cap='));
        if (ownerUrl && output.includes('rig v1 published')) url = new URL(ownerUrl);
      }
      clearTimeout(timer);
      const capability = url.hash.slice('#cap='.length);
      const origin = url.origin;
      url.hash = '';
      url.port = readFileSync(portFile, 'utf8');
      const headers = { Origin: origin, 'X-Review-Capability': capability, 'Content-Type': 'application/json' };
      const inputPng = readFileSync(join(root, 'evidence/setup.png'));
      const acts: StillAct[] = [];
      const binding = JSON.parse(readFileSync(join(root, '.rig-create-review-binding.json'), 'utf8')) as {
        jobId: string; fetchCapability: string;
      };
      async function post(endpoint: string, body: object, requestHeaders: HeadersInit = headers): Promise<Response> {
        const response = await fetch(new URL(endpoint, url), {
          method: 'POST', headers: requestHeaders, body: JSON.stringify(body), signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw Error(`${endpoint} returned HTTP ${response.status}\n${await response.text()}`);
        return response;
      }
      for (const verdict of mode === 'added' ? ['approved'] : ['pending', 'approved']) {
        const pending = await publishedAsk(url, headers, acts.at(-1)?.publicationId);
        const { publication, generation } = pending;
        const { askId } = pending.ask;
        equal(publication.source.projectHash, digest(record()));
        const pageId = `synthetic-page-${verdict}`;
        const display = await (await post('ui/displayed', { publicationId: publication.publicationId, pageId,
          sourceHash: publication.source.sourceHash })).json() as { ok: boolean; value: { displayedNonce: string } };
        ok(display.ok);
        const submitted = await (await post('ui/acts', {
          publicationId: publication.publicationId, askId, pageId, displayedNonce: display.value.displayedNonce,
          expectedGeneration: generation, submissionId: `synthetic-submit-${verdict}`, kind: 'review-verdict',
          value: { stage: 'rig-review', verdict, words: '  Synthetic approval.\r\n' },
          capture: {
            png: `data:image/png;base64,${inputPng.toString('base64')}`, width: inputPng.readUInt32BE(16), height: inputPng.readUInt32BE(20),
            camera: 'fixed', framing: 'default', view: 'whole-rig', frame: 'setup', playing: false,
            binding: { publicationId: publication.publicationId, instanceKey: publication.instanceKey,
              sourceHash: publication.source.sourceHash, askId, pageId, drawGeneration: 1, playerGeneration: 0 },
          },
        })).json() as { ok: boolean; value: StillAct };
        ok(submitted.ok);
        const act = submitted.value;
        const query = { schema: 'rig-review/job-api@2', verb: 'fetch-act', jobId: binding.jobId,
          actId: act.actId, requestId: `synthetic-fetch-${verdict}` };
        const fetchExport = (accept: string) => post('api', query, { Authorization: `Bearer ${binding.fetchCapability}`,
          'Content-Type': 'application/json', Accept: accept });
        const bytes = await (await fetchExport('application/vnd.rig-review.act+json')).text();
        deepStrictEqual(JSON.parse(bytes), act);
        if (mode === 'added') {
          const finalized = await finalizedAct(url, headers, act.actId);
          equal(pending.jobId, binding.jobId);
          equal(finalized.jobId, pending.jobId);
          equal(finalized.act.jobId, pending.jobId);
          equal(finalized.act.askId, pending.ask.askId);
          equal(finalized.act.publicationId, pending.ask.publicationId);
          ok(finalized.generation > pending.generation);
          deepStrictEqual(finalized.act.source, pending.ask.source);
          deepStrictEqual(finalized.act, act);
          mkdirSync(out, { recursive: true });
          writeFileSync(join(out, 'rig-still-added.pending.ndjson'), pending.line, { flag: 'wx' });
          writeFileSync(join(out, 'rig-still-added.act.ndjson'), finalized.line, { flag: 'wx' });
        }
        const png = Buffer.from(await (await fetchExport('image/png')).arrayBuffer());
        deepStrictEqual(png, inputPng);
        equal(digest(png), act.still.sha256);
        const review = ['review', '1', root, '--from-review', act.actId, '--json'];
        const written = JSON.parse(await run(`${verdict}:ingest`, review)) as { verdict: JsonObject };
        const after = record();
        const project = JSON.parse(after.toString()) as Project;
        const receipt = project.review_acts.at(-1)!;
        equal(receipt.actId, act.actId);
        equal(receipt.bytes, bytes);
        equal(receipt.sha256, digest(bytes));
        const version = project.versions[0]!;
        const verdicts = version.verdicts as JsonObject[];
        equal(receipt.verdict, verdicts.length - 1);
        deepStrictEqual(written.verdict, verdicts.at(-1));
        const evidence = version.evidence as JsonObject[];
        deepStrictEqual(receipt.added_evidence, acts.length === 0 ? [evidence[0]] : []);
        equal(evidence[0]?.path, `evidence/v1/${act.still.path}`);
        equal(evidence[0]?.sha256, act.still.sha256);
        deepStrictEqual(readFileSync(join(root, String(evidence[0]?.path))), png);
        deepStrictEqual(readFileSync(join(root, 'evidence/v1', `${receipt.sha256}.act.json`)), Buffer.from(bytes));
        deepStrictEqual(JSON.parse(await run(`${verdict}:replay`, review)).verdict, written.verdict);
        deepStrictEqual(record(), after);
        acts.push(act);
        if (verdict === 'pending') await run('republish', openArgs);
      }
      const project = JSON.parse(record().toString()) as Project;
      const before = JSON.parse(base.toString()) as Project;
      const { evidence, verdicts } = project.versions[0]!;
      const receipts = project.review_acts.slice(before.review_acts.length);
      equal(receipts.length, acts.length);
      // Project locator is runtime-only. Verify that the projection preserves
      // every other change the writer made to this exact frozen checkpoint.
      deepStrictEqual(project, { ...before, review_job: project.review_job,
        versions: [{ ...before.versions[0], evidence, verdicts }], review_acts: [...before.review_acts, ...receipts] });
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `rig-still-${mode}.json`), json({ checkpoint_sha256: digest(base), evidence, verdicts, receipts }), { flag: 'wx' });
      const produced = { manifest: readFileSync(join(root, manifestName)),
        png: readFileSync(join(root, 'evidence/v1', acts[0]!.still.path)) };
      if (common) deepStrictEqual(produced, common);
      else common = produced;
    } finally {
      clearTimeout(timer);
      if (host.exitCode === null) host.kill('SIGTERM');
      await host.exited;
      await hostOutput.cancel();
      await hostError;
    }
  }
  ok(common);
  writeFileSync(join(out, 'rig-still-publication.json'), common.manifest, { flag: 'wx' });
  writeFileSync(join(out, 'rig-still-capture.png'), common.png, { flag: 'wx' });
}
