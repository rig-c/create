import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { JsonObject } from '../src/templates.ts';
import { runChild } from '../tests/child-deadline.ts';

const fixtures = join(import.meta.dir, '../tests/fixtures/historical-review');
const inputs = join(fixtures, 'package-events/inputs');
const preload = join(fixtures, 'acts/fold-signoff-actor/preload.js');
const archivedChain = join(import.meta.dir, '../templates/example-chain');
const at = '2026-11-29T12:00:00.000Z';
const hostDeadlineMs = 20_000;
const shutdownGraceMs = 2_000;
const reapGraceMs = 1_000;
const tailBytes = 4096;
const sha = (bytes: Buffer | string): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
const json = <T>(bytes: string | Buffer): T => JSON.parse(bytes.toString()) as T;

const cases = [
  { name: 'direction-approved', input: 'direction', kind: 'review-verdict', verdict: 'approved' },
  { name: 'parts-approved', input: 'parts', kind: 'parts-verdict', verdict: 'approved' },
  { name: 'parts-changes-requested', input: 'parts', kind: 'parts-verdict', verdict: 'changes-requested' },
] as const;
type PackageCase = typeof cases[number];

interface Asset { path: string; sha256: string }
interface Source {
  projectHash: string;
  sourceHash: string;
  selector: JsonObject;
  model: Asset | null;
  direction: Asset | null;
  parts: { manifest: Asset; images: Array<Asset & { role: string }> };
}
interface Act {
  schema: string;
  kind: string;
  at: string;
  actId: string;
  askId: string;
  jobId: string;
  publicationId: string;
  source: Source;
  value: { verdict: string; comments: Array<{ anchor?: { crop?: Asset & { png: string } } }> };
}
interface Event {
  type: string;
  jobId: string;
  generation: number;
  publication?: { publicationId: string; instanceKey: string; source: Source };
  ask?: { askId: string; publicationId: string; subject: JsonObject; source: Source };
  act?: Act;
}

function stageArchive(root: string, input: PackageCase['input']): void {
  const source = input === 'direction' ? archivedChain : join(archivedChain, 'checkpoints/1-parts-verdict');
  const index = json<{ files: string[]; still_inputs: string[]; sha256: string }>(readFileSync(join(inputs, `${input}.json`)));
  const shared = new Set(index.still_inputs);
  const hashes = index.files.map(path => {
    const archived = join(inputs, input, path);
    const bytes = readFileSync(shared.has(path) ? join(fixtures, 'stills/inputs', path)
      : existsSync(archived) ? archived : join(source, path));
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, bytes, { flag: 'wx' });
    return [path, sha(bytes)];
  });
  equal(sha(JSON.stringify(hashes)), index.sha256, `${input} archive inventory`);
}

export function materializeHistoricalReviewDirection(root: string): void {
  stageArchive(root, 'direction');
}

async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<Buffer> {
  const reader = stream.getReader();
  let buffered = Buffer.alloc(0);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffered = Buffer.concat([buffered, value]);
      let newline = buffered.indexOf(0x0a);
      while (newline !== -1) {
        yield buffered.subarray(0, newline + 1);
        buffered = buffered.subarray(newline + 1);
        newline = buffered.indexOf(0x0a);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function drainHostPipe(stream: ReadableStream<Uint8Array>, onChunk?: (chunk: Uint8Array) => void) {
  const reader = stream.getReader();
  let tail = Buffer.alloc(0);
  let finished = false;
  const done = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        tail = Buffer.concat([tail, value.subarray(-tailBytes)]).subarray(-tailBytes);
        onChunk?.(value);
      }
    } finally {
      finished = true;
      reader.releaseLock();
    }
  })();
  return {
    done,
    tail: () => tail.toString('utf8'),
    finished: () => finished,
    cancel() {
      if (!finished) void reader.cancel().catch(() => {});
    },
  };
}

function watchHostStdout(stream: ReadableStream<Uint8Array>) {
  const owner = Promise.withResolvers<URL>();
  const decoder = new TextDecoder();
  let url: URL | undefined;
  let pending = '';
  let ready = false;
  const output = drainHostPipe(stream, chunk => {
    if (ready) return;
    pending += decoder.decode(chunk, { stream: true });
    for (let end; (end = pending.indexOf('\n')) !== -1;) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (line.startsWith('http://127.0.0.1:') && line.includes('#cap=')) url = new URL(line.trim());
      if (url && line.startsWith('job: asked ')) {
        ready = true;
        pending = '';
        owner.resolve(url);
        return;
      }
    }
  });
  return { ...output, owner: Promise.race([owner.promise, output.done.then(() => {
    throw Error('Historical Review exited before publishing a package ask');
  })]) };
}

async function finishesWithin(completion: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  const deadline = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => deadline.resolve(false), timeoutMs);
  try {
    return await Promise.race([completion.then(() => true, () => false), deadline.promise]);
  } finally {
    clearTimeout(timer);
  }
}

async function generateCase(out: string, work: string, firstInstall: string, fixture: PackageCase): Promise<void> {
  const root = join(work, 'project');
  const tmp = join(work, 'tmp');
  const portFile = join(work, 'port');
  mkdirSync(tmp, { recursive: true });
  stageArchive(root, fixture.input);
  const modules = join(firstInstall, 'node_modules');
  symlinkSync(modules, join(root, 'node_modules'), 'dir');
  cpSync(join(firstInstall, 'package-lock.json'), join(root, 'package-lock.json'));
  cpSync(preload, join(root, 'fixture-preload.js'));
  writeFileSync(join(root, 'bunfig.toml'), 'preload = ["./fixture-preload.js"]\n');
  const cli = [process.execPath, join(modules, '@rig-c/create/src/cli.ts')];
  const env = (step: string) => ({
    ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, RIG_REVIEW_STATE_DIR: join(work, 'review-state'),
    HISTORICAL_ACT_NOW: at, HISTORICAL_ACT_PORT_FILE: portFile, HISTORICAL_ACT_UUID_PREFIX: sha(`${fixture.name}:${step}`).slice(0, 8),
  });
  const direction = fixture.input === 'direction';
  if (direction) {
    const words = join(work, 'reopen-words.txt');
    writeFileSync(words, 'Synthetic owner reopens direction review.\n');
    const reopen = await runChild([...cli, 'reopen', 'direction-review', root, '--by', 'user', '--verbatim-file', words],
      { cwd: root, env: env('reopen'), timeoutMs: 25_000 });
    equal(reopen.code, 0, `Historical direction reopen: ${reopen.stderr}`);
  }
  const argv = [...cli, 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner',
    ...(direction ? ['--rig', '2'] : ['--draft', 'chain'])];
  const started = performance.now();
  const host = Bun.spawn(argv, { cwd: root, env: env('host'), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const stdout = watchHostStdout(host.stdout);
  const stderr = drainHostPipe(host.stderr);
  const exited = host.exited;
  const completed = Promise.allSettled([exited, stdout.done, stderr.done]);
  let stopping = false;
  const isRunning = () => host.exitCode === null && host.signalCode === null;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    if (isRunning()) host.kill('SIGTERM');
  };
  const startupDeadline = Promise.withResolvers<undefined>();
  const deadline = setTimeout(() => {
    startupDeadline.resolve(undefined);
    stop();
  }, hostDeadlineMs);
  let failure: { cause: unknown } | undefined;
  try {
    const owner = await Promise.race([stdout.owner, startupDeadline.promise]);
    if (!owner) throw Error(`Historical Review did not publish a package ask within ${hostDeadlineMs} ms`);
    const address = new URL(owner.pathname, owner.origin);
    address.port = readFileSync(portFile, 'utf8');
    const ui = { Origin: owner.origin, 'X-Review-Capability': owner.hash.slice('#cap='.length), 'Content-Type': 'application/json' };
    const request = (route: string, options: RequestInit = {}) =>
      fetch(new URL(route, address), { headers: ui, signal: AbortSignal.timeout(5_000), ...options });
    async function post<T>(route: string, body: object): Promise<T> {
      const response = await request(route, { method: 'POST', body: JSON.stringify(body) });
      const text = await response.text();
      equal(response.status, 200, `${route}: ${text}`);
      return json<T>(text);
    }
    async function* events() {
      const controller = new AbortController();
      try {
        const response = await request('events', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]) });
        equal(response.status, 200);
        ok(response.body);
        for await (const line of lines(response.body)) if (line.toString().trim()) yield { event: json<Event>(line), line };
      } finally {
        controller.abort();
      }
    }
    let publication: Event['publication'];
    let pending: { event: Event; line: Buffer } | undefined;
    for await (const edge of events()) {
      if (edge.event.type === 'published') publication = edge.event.publication;
      if (edge.event.type === 'pending' && edge.event.ask?.publicationId === publication?.publicationId
        && edge.event.ask?.subject.kind === fixture.kind) {
        pending = edge;
        break;
      }
    }
    ok(publication && pending?.event.ask, 'Expected the package verdict pending event');
    const ask = pending.event.ask;
    const { publicationId, instanceKey, source } = publication;
    deepStrictEqual(ask.source, source);
    deepStrictEqual(ask.subject, direction ? { kind: 'review-verdict', stage: 'direction-review' } : { kind: 'parts-verdict', draftId: 'chain' });
    deepStrictEqual(source.selector, direction ? { kind: 'post', version: 2, rigVersion: 1 } : { kind: 'draft', id: 'chain' });
    const record = readFileSync(join(root, 'project.json'));
    equal(sha(record), source.projectHash, 'Published record hash');
    const bound = (asset: Asset, base = root) => {
      const bytes = readFileSync(join(base, asset.path));
      equal(sha(bytes), asset.sha256, asset.path);
      return bytes;
    };
    // A parts-only publication may have no compiled model. Both kinds bind the Parts report.
    if (source.model) bound(source.model);
    if (source.direction) bound(source.direction);
    bound(source.parts.manifest);
    const partsRoot = join(root, dirname(source.parts.manifest.path));
    for (const part of source.parts.images) bound(part, partsRoot);

    const pageId = 'synthetic-page';
    const displayed = await post<{ ok: boolean; value: { displayedNonce: string } }>('ui/displayed',
      { publicationId, pageId, sourceHash: source.sourceHash });
    equal(displayed.ok, true);
    const issues: JsonObject[] = [];
    if (fixture.verdict === 'changes-requested') {
      const part = source.parts.images.find(row => row.role === 'part');
      ok(part, 'Expected a retained part for the owner issue');
      const image = bound(part, partsRoot);
      const width = image.readUInt32BE(16);
      const height = image.readUInt32BE(20);
      const prepared = await post<{ comment: JsonObject }>(`publications/${publicationId}/instances/${instanceKey}/api/stage-parts/comment`, {
        schema: 'rig-review-parts-comment/2', id: 'synthetic-issue', summary: 'Synthetic edge needs correction.',
        parts: [{ name: basename(part.path, '.png'), imageHash: part.sha256 }],
        sourceHash: source.sourceHash, rigRegion: { x: 0, y: 0, width, height }, imageRegion: null,
        view: { mode: 'assembled', camera: { zoom: 1, center: { x: 0, y: 0 }, viewport: { width: 800, height: 600 } },
          cameraSync: true, referenceCamera: null, background: 'checker', alpha: false, footprints: true, mesh: false },
        crop: { path: `comment-crops/${part.sha256}.png`, sha256: part.sha256,
          png: `data:image/png;base64,${image.toString('base64')}`, width, height },
        nativeCrop: null,
      });
      ok(prepared.comment);
      issues.push(prepared.comment);
    }
    const submitted = await post<{ ok: boolean; value: Act }>('ui/acts', {
      publicationId, askId: ask.askId, pageId, displayedNonce: displayed.value.displayedNonce,
      expectedGeneration: pending.event.generation, submissionId: 'synthetic-submission', kind: fixture.kind,
      value: direction ? { stage: 'direction-review', verdict: fixture.verdict, words: '  Synthetic approval.\r\n' }
        : { verdict: fixture.verdict, issues, words: '  Synthetic parts approval.\r\n' },
    });
    equal(submitted.ok, true);
    const act = submitted.value;
    equal(act.schema, 'rig-review/act@6');
    equal(act.kind, fixture.kind);
    equal(act.value.verdict, fixture.verdict);
    equal(act.at, at);
    equal(Object.hasOwn(act, 'still'), false);
    equal(act.jobId, pending.event.jobId);
    equal(act.askId, ask.askId);
    equal(act.publicationId, publicationId);
    deepStrictEqual(act.source, source);
    const binding = json<{ jobId: string; fetchCapability: string }>(readFileSync(join(root, '.rig-create-review-binding.json')));
    equal(binding.jobId, act.jobId);
    const fetchAct = (accept: string) => request('api', {
      method: 'POST', headers: { Authorization: `Bearer ${binding.fetchCapability}`, 'Content-Type': 'application/json', Accept: accept },
      body: JSON.stringify({ schema: 'rig-review/job-api@2', verb: 'fetch-act', jobId: act.jobId, actId: act.actId, requestId: 'synthetic-fetch' }),
    });
    const exported = await fetchAct('application/vnd.rig-review.act+json');
    equal(exported.status, 200);
    const raw = Buffer.from(await exported.arrayBuffer());
    deepStrictEqual(json(raw), act);
    const image = await fetchAct('image/png');
    equal(image.status, 409);
    equal((await image.json() as { error: { code: string } }).error.code, 'JOB_STILL_UNAVAILABLE');

    let finalized: { event: Event; line: Buffer } | undefined;
    for await (const edge of events()) {
      if (edge.event.type === 'act' && edge.event.act?.actId === act.actId) {
        finalized = edge;
        break;
      }
    }
    ok(finalized?.event.act, 'Expected the finalized act event');
    equal(finalized.event.jobId, act.jobId);
    ok(finalized.event.generation > pending.event.generation);
    const comparison = structuredClone(finalized.event.act);
    if (fixture.verdict === 'changes-requested') {
      const eventCrop = comparison.value.comments[0]?.anchor?.crop;
      const rawCrop = act.value.comments[0]?.anchor?.crop;
      ok(eventCrop && rawCrop);
      equal(eventCrop.png, `job-crop:${rawCrop.sha256}`);
      const response = await request(`comment-crops/${rawCrop.sha256}.png`);
      equal(response.status, 200);
      const crop = Buffer.from(await response.arrayBuffer());
      equal(sha(crop), rawCrop.sha256);
      equal(rawCrop.png, `data:image/png;base64,${crop.toString('base64')}`);
      writeFileSync(join(out, `${fixture.name}.crop.png`), crop, { flag: 'wx' });
      eventCrop.png = rawCrop.png;
    }
    deepStrictEqual(comparison, act);
    deepStrictEqual(readFileSync(join(root, 'project.json')), record);
    for (const [suffix, bytes] of [['pending.ndjson', pending.line], ['act.ndjson', finalized.line], ['export.json', raw]] as const) {
      writeFileSync(join(out, `${fixture.name}.${suffix}`), bytes, { flag: 'wx' });
    }
    console.log(`${fixture.name}: UI and raw export HTTP 200, no still (HTTP 409 JOB_STILL_UNAVAILABLE)`);
  } catch (error) {
    failure = { cause: error };
  } finally {
    clearTimeout(deadline);
    stop();
  }

  const diagnostic = () => [
    `argv=${JSON.stringify(argv)}`,
    `cwd=${JSON.stringify(root)}`,
    `pid=${host.pid} elapsed=${Math.round(performance.now() - started)} ms exit=${host.exitCode} signal=${host.signalCode}`,
    'stdin=ignore (open=false)',
    `stdout tail (up to ${tailBytes} bytes):\n${stdout.tail().replace(/#cap=[^\s]+/g, '#cap=<redacted>')}`,
    `stderr tail (up to ${tailBytes} bytes):\n${stderr.tail()}`,
  ].join('\n');
  if (!await finishesWithin(completed, shutdownGraceMs)) {
    const pending = [isRunning() && 'child exit', !stdout.finished() && 'stdout', !stderr.finished() && 'stderr']
      .filter(Boolean).join(', ');
    if (isRunning()) host.kill('SIGKILL');
    // A descendant may hold a writer after the direct child exits.
    stdout.cancel();
    stderr.cancel();
    const reaped = await finishesWithin(exited, reapGraceMs);
    if (!reaped) host.unref();
    const reap = reaped ? 'direct child reaped' : `direct child reap unconfirmed after ${reapGraceMs} ms`;
    throw Error(`${fixture.name}: historical host shutdown exceeded ${shutdownGraceMs} ms (pending: ${pending}; ${reap})\n${diagnostic()}`, failure);
  }
  const rejected = (await completed).find(result => result.status === 'rejected');
  if (!failure && rejected) failure = { cause: rejected.reason };
  if (failure) throw Error(`${fixture.name}: ${String(failure.cause)}\n${diagnostic()}`, failure);
}

/** Capture the first published no-still direction and parts verdicts through their owner routes. */
export async function generateHistoricalReviewPackageEvents(out: string, scratch: string, firstInstall: string): Promise<void> {
  const installation = realpathSync(firstInstall);
  const modules = join(installation, 'node_modules');
  for (const [name, version] of [['create', '1.0.0'], ['review', '4.0.0'], ['parts', '2.37.0']] as const) {
    equal(json<{ version: string }>(readFileSync(join(modules, `@rig-c/${name}/package.json`))).version, version);
  }
  const work = join(realpathSync(scratch), 'package-events');
  mkdirSync(work);
  mkdirSync(out, { recursive: true });
  for (const fixture of cases) await generateCase(out, join(work, fixture.name), installation, fixture);
}
