import { afterEach, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectItems, type Finding } from '../../src/check.ts';
import { optionContext } from '../../src/choices.ts';
import { fixture, retainSignoffs, arr, obj } from '../fixtures.ts';
import { stageIndex } from '../../src/stages.ts';
import { testClock } from '../clock.ts';
import { jobHash, jobHostStateRoot, jobPrivateRoot, pendingPublications, readWriterBinding, type AcknowledgedPublication } from '../../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../../src/job-writer.ts';
import { openCreateJob, openDraftPublication } from '../../src/job-host.ts';
import { JOB_COMMENTS_ACT_SCHEMA, parseCommentsAct, type JobOwnerHost } from '@rig-c/review/job-host';
import { seedHistoricalVerdictAct, seedHistoricalPendingAsk } from '../historical-review-fixture.ts';
import type { Json, JsonObject } from '../../src/templates.ts';
import { clockedCli } from '../helpers.ts';
import { dispatchCli } from '../dispatch-cli.ts';
import { runChild, TEST_CLI_CHILD_TIMEOUT_MS, testTimeoutWithChild } from '../child-deadline.ts';

export const receipt = (row: object) => { if (process.env.JOB_ACTS_RECEIPT) appendFileSync(process.env.JOB_ACTS_RECEIPT, JSON.stringify(row) + '\n'); };

const scrub = (text: string, root: string) => text.replaceAll(root, '<synthetic>').replaceAll(join(import.meta.dir, '../..'), '<create-checkout>').replace(/http:\/\/127\.0\.0\.1:\d+[^\s]*/g, '<owner-url>');

export const WORDS = '  Synthetic owner review words.\r\n';

const OUTPUT_TAIL_LENGTH = 4_096;

export const roots: string[] = [];

const opened: { proc?: Bun.Subprocess; root: string }[] = [];

const printedBins: string[] = [];

export function registerCleanup(): void {
  afterEach(async () => {
    for (const { proc, root } of opened.splice(0)) {
      try {
        if (existsSync(root) && readWriterBinding(root) && pendingPublications(root).length === 0) {
          await cli(root, ['job', 'close', root]);
        }
      } finally {
        if (proc?.exitCode === null) proc.kill();
        await proc?.exited;
      }
    }
    for (const root of roots.splice(0)) {
      if (existsSync(root)) {
        rmSync(jobPrivateRoot(root), { recursive: true, force: true });
        rmSync(jobHostStateRoot(root), { recursive: true, force: true });
        rmSync(root, { recursive: true, force: true });
      }
    }
    for (const bin of printedBins.splice(0)) rmSync(bin, { recursive: true, force: true });
    testClock.reset();
  }, testTimeoutWithChild(60_000));
}

export const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;

export const write = (root: string, project: JsonObject): void => writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

export function copy(checkpoint: string, edit?: (project: JsonObject) => void): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "create-job-acts O'Brien-")));
  roots.push(root);
  const src = checkpoint === 'example-chain'
    ? join(import.meta.dir, '../../templates/example-chain')
    : join(import.meta.dir, '../../templates/example-chain/checkpoints', checkpoint);
  cpSync(src, root, { recursive: true });
  if (edit) {
    const project = read(root);
    edit(project);
    write(root, project);
  }
  return root;
}

export async function cli(root: string, args: string[], timeoutMs = TEST_CLI_CHILD_TIMEOUT_MS, setupOnly = false): Promise<{ stdout: string; stderr: string; exit: number }> {
  const before = jobHash(readFileSync(join(root, 'project.json')));
  const { code: exit, stdout, stderr } = setupOnly ? dispatchCli(args, root)
    : await runChild([process.execPath, ...jobRuntimeExecArgv(), ...clockedCli(), ...args], { cwd: root, timeoutMs });
  receipt({ command: ['rig-create', ...args.map(arg => scrub(arg, root))], exit, before, after: jobHash(readFileSync(join(root, 'project.json'))), stdout: scrub(stdout, root), stderr: scrub(stderr, root) });
  return { stdout, stderr, exit };
}

export async function open(root: string, options: string[] = [], printed?: string) {
  let env = process.env;
  if (printed) {
    const bin = realpathSync(mkdtempSync(join(tmpdir(), 'create-next-host-bin-')));
    printedBins.push(bin);
    writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec ' + [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli()].map(quote).join(' ') + ' "$@"\n', { mode: 0o700 });
    env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  }
  const cmd = printed ? ['sh', '-c', printed]
    : [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli(), 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...options];
  const started = performance.now();
  const proc = Bun.spawn(cmd, {
    env,
    cwd: root,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const opening: (typeof opened)[number] = { proc, root };
  opened.push(opening);
  const stderrAbort = new AbortController();
  let stderrTail = '';
  const stderrDone = proc.stderr.pipeThrough(new TextDecoderStream()).pipeTo(new WritableStream<string>({
    write(chunk) { stderrTail = (stderrTail + chunk).slice(-OUTPUT_TAIL_LENGTH); },
  }), { signal: stderrAbort.signal });
  // The stderr drain also runs after startup and can outlive this call.
  void stderrDone.catch(() => {});
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  const ready = /\njob: .*\n$/;
  let text = '';
  let missing: { exit: string | number; reaped: boolean } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        while (!ready.test(text)) {
          const chunk = await reader.read();
          if (chunk.done) {
            await Promise.all([proc.exited, stderrDone]);
            return;
          }
          text += decoder.decode(chunk.value, { stream: true });
        }
      })(),
      new Promise<void>(resolve => { timer = setTimeout(resolve, TEST_CLI_CHILD_TIMEOUT_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
    if (!ready.test(text)) {
      const exit = proc.exitCode ?? proc.signalCode;
      proc.kill('SIGKILL');
      // Descendants can hold the pipes open after the direct child exits.
      void reader.cancel().catch(() => {}).finally(() => reader.releaseLock());
      stderrAbort.abort();
      const grace = Promise.withResolvers<boolean>();
      const reapTimer = setTimeout(() => grace.resolve(false), 1_000);
      const reaped = await Promise.race([proc.exited.then(() => true, () => false), grace.promise]);
      clearTimeout(reapTimer);
      if (!reaped) proc.unref();
      opening.proc = undefined;
      missing = { exit: exit ?? proc.exitCode ?? proc.signalCode ?? 'pending', reaped };
    }
  }
  if (missing) {
    const reap = missing.reaped ? 'reaped' : 'reap grace expired after SIGKILL';
    throw new Error(`job open readiness missing after ${Math.round(performance.now() - started)}ms (exit=${missing.exit}, direct child=${reap}, stdin=ignore)\n`
      + `argv=${JSON.stringify(cmd)}\ncwd=${root}\nstdout tail:\n${text.slice(-OUTPUT_TAIL_LENGTH)}\nstderr tail:\n${stderrTail}`);
  }
  // Continue with the same reader: Response cannot wrap a disturbed stream.
  const remainingOutput = (async () => {
    let rest = '';
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) return rest + decoder.decode();
        rest += decoder.decode(chunk.value, { stream: true });
      }
    } finally { reader.releaseLock(); }
  })();
  const lines = text.trim().split('\n');
  receipt({ command: printed ? scrub(printed, root) : ['rig-create', 'job', 'open', '<synthetic>', '--reviewer', 'synthetic-owner', '--role', 'owner', ...options], serving: true, lines: lines.slice(1) });
  return { url: new URL(lines[0]!), lines: lines.slice(1), proc, remainingOutput };
}

export async function page(root: string, url: URL, expectedAsks = 2, requiredSubject?: string) {
  const jobId = /\/jobs\/([^/]+)\//.exec(url.pathname)![1]!;
  const receipts = join(jobPrivateRoot(root), 'acknowledged-publications');
  const expectedPublication = readdirSync(receipts)
    .map(file => JSON.parse(readFileSync(join(receipts, file), 'utf8')) as AcknowledgedPublication)
    .filter(receipt => receipt.jobId === jobId)
    .sort((a, b) => b.generation - a.generation)[0]!;
  expect(expectedPublication).toBeDefined();
  const capability = url.hash.replace('#cap=', '');
  const base = `${url.origin}/jobs/${jobId}/`;
  const headers = { origin: url.origin, 'X-Review-Capability': capability, 'content-type': 'application/json' };
  const abort = new AbortController();
  const response = await fetch(base + 'events', { headers, signal: abort.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  const events: JsonObject[] = [];
  const pending = () => {
    const head = events.filter(event => event.type === 'published').at(-1)?.publication as JsonObject | undefined;
    return {
      head,
      asks: events
        .filter(event => event.type === 'pending' && (event.ask as JsonObject).publicationId === head?.publicationId)
        .map(event => event.ask as JsonObject),
    };
  };
  // Reconnect replays history. Ask counts on an older head do not establish the current page.
  const ready = () => pending().head?.publicationId === expectedPublication.publicationId
    && pending().asks.length >= Math.max(expectedAsks, expectedPublication.subjects?.length ?? 0)
    && (requiredSubject === undefined || pending().asks.some(ask => obj(ask.subject).kind === requiredSubject));
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !ready()) {
    const next = await reader.read();
    if (next.done) break;
    buffered += decoder.decode(next.value, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      events.push(JSON.parse(buffered.slice(0, newline)));
      buffered = buffered.slice(newline + 1);
      if (ready()) break;
    }
  }
  abort.abort();
  const { head, asks } = pending();
  expect(head?.publicationId).toBe(expectedPublication.publicationId);
  const post = async (route: string, body: object) =>
    (await fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) })).json() as Promise<JsonObject>;
  const pageId = randomUUID();
  const displayed = await post('ui/displayed', {
    publicationId: head!.publicationId,
    pageId,
    sourceHash: (head!.source as JsonObject).sourceHash,
  });
  let expectedGeneration = Number(events.at(-1)!.generation);
  return {
    pageId,
    retainedVerdict: (host: JobOwnerHost, value: object, capture: object = {}): JsonObject => {
      const ask = asks.find(item => obj(item.subject).kind === 'review-verdict')!;
      const act = seedHistoricalVerdictAct(host, String(ask.askId), value, capture);
      testClock.set(Math.max(testClock.now(), Date.parse(act.at)));
      return act as unknown as JsonObject;
    },
    invalidCommentNonce: () => post('ui/acts', {
      publicationId: head!.publicationId, pageId, displayedNonce: '0'.repeat(64),
      expectedGeneration, submissionId: randomUUID(), kind: 'comments',
      value: { comments: [{ text: WORDS }] },
    }),
    head: head!,
    asks,
    tryAct: async (subject: string, kind: string, value: object, extra: object = {}): Promise<JsonObject> => {
      const ask = asks.find(item => (item.subject as JsonObject).kind === subject)!;
      return await post('ui/acts', {
        publicationId: head!.publicationId,
        askId: ask.askId,
        pageId,
        displayedNonce: (displayed.value as JsonObject).displayedNonce,
        expectedGeneration,
        submissionId: randomUUID(),
        kind,
        value,
        ...extra,
      });
    },
    act: async (subject: string, kind: string, value: object, extra: object = {}): Promise<JsonObject> => {
      const ask = asks.find(item => (item.subject as JsonObject).kind === subject)!;
      const result = await post('ui/acts', {
        publicationId: head!.publicationId,
        askId: ask.askId,
        pageId,
        displayedNonce: (displayed.value as JsonObject).displayedNonce,
        expectedGeneration,
        submissionId: randomUUID(),
        kind,
        value,
        ...extra,
      });
      expect(result.error).toBeUndefined();
      expectedGeneration++;
      receipt({ command: ['POST', 'ui/acts'], exit: 0, act: result.value });
      const actValue = result.value as JsonObject;
      const actAt = Date.parse(String(actValue.at));
      if (Number.isFinite(actAt) && actAt > testClock.now()) testClock.set(actAt);
      return actValue;
    },
  };
}

export function rigCapture(root: string, view: Awaited<ReturnType<typeof page>>, askId: string): object {
  const png = readFileSync(join(root, 'evidence/setup.png'));
  return {
    capture: {
      png: `data:image/png;base64,${png.toString('base64')}`,
      width: png.readUInt32BE(16),
      height: png.readUInt32BE(20),
      camera: 'fixed',
      framing: 'default',
      view: 'whole-rig',
      frame: 'setup',
      playing: false,
      binding: {
        publicationId: view.head.publicationId,
        instanceKey: view.head.instanceKey,
        sourceHash: (view.head.source as JsonObject).sourceHash,
        pageId: view.pageId,
        askId,
        drawGeneration: 1,
        playerGeneration: 0,
      },
    },
  };
}

export function expectExit0(result: { stdout: string; stderr: string; exit: number }): void {
  expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
}

export function snapshot(root: string): unknown {
  return readdirSync(root).sort().map(name => {
    const path = join(root, name); const stat = lstatSync(path);
    return [name, stat.mode, stat.mtimeMs, stat.isDirectory() ? snapshot(path) : jobHash(readFileSync(path))];
  });
}

export const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export async function executePrinted(root: string, command: string) {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-acts-bin-')));
  try {
    writeFileSync(join(bin, 'rig-create'), '#!/bin/sh\nexec ' + [process.execPath, ...jobRuntimeExecArgv(), ...clockedCli()].map(quote).join(' ') + ' "$@"\n', { mode: 0o700 });
    const before = jobHash(readFileSync(join(root, 'project.json')));
    const { code: exit, stdout, stderr } = await runChild(['sh', '-c', command], {
      cwd: root, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, timeoutMs: TEST_CLI_CHILD_TIMEOUT_MS,
    });
    receipt({ command: scrub(command, root), exit, before, after: jobHash(readFileSync(join(root, 'project.json'))), stdout: scrub(stdout, root), stderr: scrub(stderr, root) });
    expectExit0({ exit, stderr, stdout });
    return { stdout, stderr, exit };
  } finally { rmSync(bin, { recursive: true, force: true }); }
}

export async function openRetainedVerdict(root: string, kind: 'rig' | 'post') {
  const now = testClock.now();
  const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, now);
  try {
    await openDraftPublication(root, host, now, undefined, kind === 'rig' ? '1' : '2');
    const { publication } = host.session.status();
    // Create opens an askless view. Seed an already-issued historical ask on the retained publication.
    seedHistoricalPendingAsk(host, publication!.publicationId, {
      kind: 'review-verdict',
      stage: kind === 'rig' ? 'rig-review' : 'direction-review',
    });
    return { host, url: new URL(host.ownerUrl) };
  } catch (error) {
    host.stop();
    throw error;
  }
}

export function riggingInterviewRoot(edit?: (project: JsonObject) => void): string {
  testClock.set(Date.now());
  const root = realpathSync(fixture(project => {
    project.stage = 'rigging-interview'; project.versions = []; project.scenes = []; delete project.direction_contract;
    retainSignoffs(project, signature => stageIndex(String(obj(signature).stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex('rigging-interview'));
    for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    for (const step of arr(obj(project.plan).steps).map(obj)) if (!['seethrough', 'assemble'].includes(String(step.id))) step.status = 'pending';
    edit?.(project);
  }, 'example-numbered/example-project.json'));
  roots.push(root);
  return root;
}

/** Register a fresh pending option set for one rigging question; returns the page value that answers it. */
export async function registerQuestion(root: string, question: string, options: { setId?: string; setupOnly?: boolean } = {}) {
  const setId = options.setId ?? `pending-acts-${question}`;
  const project = read(root); const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
  const retained = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(retained.path)), 'utf8')) as JsonObject;
  set.id = setId; set.drafted_at = new Date(testClock.now() - 1000).toISOString();
  set.context = optionContext(project, 'rigging-interview', testClock.now() - 1000, root);
  const path = `evidence/interview/${setId}.json`;
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  expectExit0(await cli(root, ['interview-options', question, root, '--file', path], undefined, options.setupOnly));
  const selections = (set.asks as JsonObject[]).map(ask => ({
    itemId: ask.id, optionId: obj((ask.options as JsonObject[])[0]).id, otherText: null as string | null,
  }));
  return { questionId: question, selections, note: WORDS };
}

function packJobCrops(db: Database, value: unknown): string {
  db.exec('CREATE TABLE IF NOT EXISTS job_comment_crops (sha256 TEXT PRIMARY KEY, png BLOB NOT NULL)');
  const paths = new WeakMap<object, string[]>();
  const references: [string[], string][] = [];
  const text = JSON.stringify(value, function (this: Record<string, unknown>, key, item) {
    const path = key === '' ? [] : [...(paths.get(this) ?? []), key];
    if (item && typeof item === 'object') paths.set(item, path);
    if (key === 'png' && typeof item === 'string' && item.startsWith('data:image/png;base64,')
      && this.path === `comment-crops/${String(this.sha256)}.png`) {
      const sha256 = String(this.sha256);
      const bytes = Buffer.from(item.slice('data:image/png;base64,'.length), 'base64');
      db.query('INSERT OR IGNORE INTO job_comment_crops(sha256, png) VALUES(?, ?)').run(sha256, bytes);
      references.push([path, sha256]);
      return `job-crop:${sha256}`;
    }
    return item;
  });
  if (!references.length) return text;
  const packed = JSON.parse(text) as Record<string, unknown>;
  packed._jobCommentCrops = references;
  return JSON.stringify(packed);
}

interface StoredLegacyAsk {
  askId: string;
  publicationId: string;
  subject: { kind: string; questionId?: string; setId?: string };
  source: Record<string, unknown>;
  status: string;
}

interface StoredLegacyPublication {
  publication: JsonObject & { source: Record<string, unknown> };
  retained: { subjects: unknown[]; source: Record<string, unknown> };
}

interface StoredLegacyJobDoc {
  head: string | null;
  generation: number;
  reviewer: { id: string; role: string };
  publications: Record<string, StoredLegacyPublication>;
  asks: Record<string, StoredLegacyAsk>;
  acts: Record<string, unknown>;
  events: Record<string, unknown>[];
}

function unpackJobCrops(db: Database, rawDocument: string): StoredLegacyJobDoc {
  const packed = JSON.parse(rawDocument) as Record<string, unknown>;
  const references = packed._jobCommentCrops as [string[], string][] | undefined;
  if (!references) return packed as unknown as StoredLegacyJobDoc;
  delete packed._jobCommentCrops;
  for (const [path, sha256] of references) {
    let owner = packed;
    for (const key of path.slice(0, -1)) owner = owner[key] as Record<string, unknown>;
    const row = db.query<{ png: Uint8Array }, [string]>('SELECT png FROM job_comment_crops WHERE sha256 = ?').get(sha256)!;
    owner.png = `data:image/png;base64,${Buffer.from(row.png).toString('base64')}`;
  }
  return packed as unknown as StoredLegacyJobDoc;
}

export function seedLegacyPicksPage(root: string) {
  const binding = readWriterBinding(root)!;
  const dbPath = join(binding.identity.stateDir, 'jobs.sqlite');
  const updateJob = <T>(fn: (data: StoredLegacyJobDoc) => T): T => {
    const db = new Database(dbPath);
    db.exec('PRAGMA busy_timeout = 5000;');
    try {
      const row = db.query<{ revision: number; document: string }, [string]>(
        'SELECT revision, document FROM jobs WHERE job_id = ?',
      ).get(binding.jobId)!;
      const data = unpackJobCrops(db, row.document);
      const out = fn(data);
      const encoded = packJobCrops(db, data);
      db.query('UPDATE jobs SET revision = ?, document = ? WHERE job_id = ?')
        .run(row.revision + 1, encoded, binding.jobId);
      return out;
    } finally {
      db.close();
    }
  };
  const { head, asks } = updateJob(data => {
    const publicationId = String(data.head);
    const stored = data.publications[publicationId]!;
    const selection = stored.retained.source.selection as { questionId: string; setId: string; sets?: { questionId: string; setId: string }[] };
    const sets = selection.sets ?? [{ questionId: selection.questionId, setId: selection.setId }];
    const subjects = sets.map(set => ({ kind: 'interview-picks' as const, questionId: set.questionId, setId: set.setId }));
    const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
    for (const name of readdirSync(ackDir)) {
      const ackPath = join(ackDir, name);
      const ack = JSON.parse(readFileSync(ackPath, 'utf8')) as JsonObject;
      if (ack.publicationId === publicationId) {
        writeFileSync(ackPath, `${JSON.stringify({ ...ack, subjects }, null, 2)}\n`, { mode: 0o600 });
      }
    }
    const createdAsks: JsonObject[] = [];
    for (const subject of subjects) {
      data.generation++;
      const askId = randomUUID();
      const ask = { askId, publicationId, subject, source: structuredClone(stored.retained.source), status: 'pending' };
      data.asks[askId] = ask;
      data.events.push({ type: 'pending', ask: structuredClone(ask), cursor: randomUUID(), jobId: binding.jobId, generation: data.generation });
      createdAsks.push(ask as unknown as JsonObject);
    }
    return { head: stored.publication as JsonObject, asks: createdAsks };
  });
  return {
    head,
    asks,
    act: async (
      _subject: string,
      _kind: string,
      value: { questionId: string; selections: { itemId: unknown; optionId: unknown; otherText: string | null }[]; note: string; words?: string; comments?: unknown[] },
      extra: { askId?: unknown } = {},
    ): Promise<JsonObject> => {
      return updateJob(data => {
        const publicationId = String(head.publicationId);
        const stored = data.publications[publicationId]!;
        const ask = Object.values(data.asks).find(entry =>
          extra.askId !== undefined
            ? entry.askId === String(extra.askId)
            : entry.publicationId === publicationId && entry.subject.kind === 'interview-picks' && entry.subject.questionId === value.questionId,
        )!;
        ask.status = 'answered';
        const baseSource = structuredClone(stored.retained.source) as Record<string, unknown> & {
          selection: { kind: 'option-set'; questionId: string; setId: string; sets?: { questionId: string; setId: string }[] };
          optionSets?: { questionId: string; setId: string; optionSet: { id: string; sha256: string }; optionSetFile: { path: string; sha256: string } }[];
        };
        const row = baseSource.optionSets?.find(item => item.questionId === value.questionId);
        const actSource = row
          ? {
              ...baseSource,
              selection: { kind: 'option-set' as const, questionId: row.questionId, setId: row.setId, sets: baseSource.selection.sets },
              optionSet: { id: row.optionSet.id, sha256: row.optionSet.sha256 },
              optionSetFile: { path: row.optionSetFile.path, sha256: row.optionSetFile.sha256 },
            }
          : baseSource;
        const actAtMs = Math.max(testClock.now(), Date.now());
        testClock.set(actAtMs);
        const actId = randomUUID();
        const comments = value.comments !== undefined
          ? value.comments
          : value.words !== undefined
            ? [{ text: value.words }]
            : [];
        const act = parseCommentsAct({
          schema: JOB_COMMENTS_ACT_SCHEMA,
          actId,
          jobId: binding.jobId,
          askId: ask.askId,
          publicationId,
          authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
          at: new Date(actAtMs).toISOString(),
          kind: 'interview-picks',
          source: actSource,
          value: {
            questionId: value.questionId,
            selections: value.selections.map(sel => ({ itemId: String(sel.itemId), optionId: String(sel.optionId), otherText: sel.otherText })),
            note: value.note,
            comments,
          },
        }) as unknown as JsonObject;
        data.generation++;
        data.acts[actId] = act;
        data.events.push({ type: 'act', act: structuredClone(act), cursor: randomUUID(), jobId: binding.jobId, generation: data.generation });
        return act;
      });
    },
  };
}

export async function openMotionQuestion(also: string[] = [], edit?: (project: JsonObject) => void) {
  const root = riggingInterviewRoot(edit);
  const value = await registerQuestion(root, 'motion');
  const others = [];
  for (const question of also) others.push(await registerQuestion(root, question));
  const opening = await open(root, ['--question', 'motion']);
  await page(root, opening.url, 0);
  const view = seedLegacyPicksPage(root);
  return { root, url: opening.url, view, value, others };
}

export const stalePlanStep = (id: string) => ({ code: 'PLAN_STEP_PREDATES_ANSWER', path: `plan.steps[${id}]` });

export const findingPaths = (findings: Finding[]) => findings.map(({ code, path }) => ({ code, path }));

export function ownerChatAnswerArgs(root: string, value: { questionId: string; selections: { itemId: Json; optionId: Json }[] }) {
  const binding = obj(collectItems(read(root), { collection: null }).find(item => item.id === value.questionId)!.record.pending_options);
  const words = join(root, `owner-words-${value.questionId}.txt`);
  writeFileSync(words, 'Synthetic owner chat words.\n');
  return ['interview-answer', value.questionId, root, '--set', String(binding.path), '--sha256', String(binding.sha256),
    '--by', 'user', '--owner-chat', words, '--said-at', new Date(testClock.now() - 500).toISOString(), '--relayed-by', 'synthetic-operator',
    ...value.selections.flatMap(row => ['--pick', `${String(row.itemId)}=${String(row.optionId)}`])];
}
