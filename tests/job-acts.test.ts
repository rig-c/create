import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkProject, collectItems, type Finding } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { plantLegacyReopen, fixture, registerChainBackground, retainSignoffs, arr, obj, step } from './fixtures.ts';
import { stageIndex } from '../src/stages.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from '../src/numbered-retirement.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { agentCall, pendingJobActs, pendingJobAsksForTarget, jobActsJson, jobActsText, shellWord, type IngestedJobAct, type PendingJobAct } from '../src/job-acts.ts';
import { amendCommand, testClock } from './clock.ts';
import { acknowledgePublication, enqueuePublication, JOB_BINDING_FILE, writePrivateJson, jobHash, jobHostStateRoot, jobPrivateRoot, pendingPublications, readWriterBinding, type AcknowledgedPublication } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv, prepareDraftIntent } from '../src/job-writer.ts';
import { listCreateJobActs, openCreateJob, openDraftPublication, reconcileCreateJob } from '../src/job-host.ts';
import { assertNoPendingJobAsk } from '../src/job-close.ts';
import { currentJobIdentity, readRecordPublished, type RecordPublicationRequest } from '../src/job-publication.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA, JOB_COMMENTS_ACT_SCHEMA, JOB_RECORD_ACT_SCHEMA, parseCommentsAct, parseRecordAct, startJobHost, type ActV3, type JobEventV3, type JobOwnerHost, type JobHostOptions, type PendingAskV3, type RecordPlanSubject } from '@rig-c/review/job-host';
import { interviewAnswerCommand } from '../src/choice-writers.ts';
import { decodeReviewAct, reviewActFindings, reviewActTransport } from '../src/review-act.ts';
import { sorted, stepHash } from '../src/step-hash.ts';
import { seedHistoricalVerdictAct, seedHistoricalPendingAsk, seedStoredInterviewPicks, seedStoredInterviewPicksAnswer } from './historical-review-fixture.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { clockedCli } from './helpers.ts';
import { dispatchCli } from './dispatch-cli.ts';
import { runChild, TEST_CLI_CHILD_TIMEOUT_MS, testTimeoutWithChild } from './child-deadline.ts';
import { directionPin, TIME_ONLY_BASIS } from './comment-anchor-shapes.ts';
import { seedRetainedDraft, seedRetainedScene } from './numbered-seed.ts';
const receipt = (row: object) => { if (process.env.JOB_ACTS_RECEIPT) appendFileSync(process.env.JOB_ACTS_RECEIPT, JSON.stringify(row) + '\n'); };
const scrub = (text: string, root: string) => text.replaceAll(root, '<synthetic>').replaceAll(join(import.meta.dir, '..'), '<create-checkout>').replace(/http:\/\/127\.0\.0\.1:\d+[^\s]*/g, '<owner-url>');
const WORDS = '  Synthetic owner review words.\r\n';
const UNINGESTED_BONES_OPEN_TIMEOUT_MS = 125_000;
const OUTPUT_TAIL_LENGTH = 4_096;
const roots: string[] = [];
const opened: { proc?: Bun.Subprocess; root: string }[] = [];
const printedBins: string[] = [];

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

const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
const write = (root: string, project: JsonObject): void => writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

function copy(checkpoint: string, edit?: (project: JsonObject) => void): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "create-job-acts O'Brien-")));
  roots.push(root);
  const src = checkpoint === 'example-chain'
    ? join(import.meta.dir, '../templates/example-chain')
    : join(import.meta.dir, '../templates/example-chain/checkpoints', checkpoint);
  cpSync(src, root, { recursive: true });
  if (edit) {
    const project = read(root);
    edit(project);
    write(root, project);
  }
  return root;
}

async function cli(root: string, args: string[], timeoutMs = TEST_CLI_CHILD_TIMEOUT_MS, setupOnly = false): Promise<{ stdout: string; stderr: string; exit: number }> {
  const before = jobHash(readFileSync(join(root, 'project.json')));
  const { code: exit, stdout, stderr } = setupOnly ? dispatchCli(args, root)
    : await runChild([process.execPath, ...jobRuntimeExecArgv(), ...clockedCli(), ...args], { cwd: root, timeoutMs });
  receipt({ command: ['rig-create', ...args.map(arg => scrub(arg, root))], exit, before, after: jobHash(readFileSync(join(root, 'project.json'))), stdout: scrub(stdout, root), stderr: scrub(stderr, root) });
  return { stdout, stderr, exit };
}

async function open(root: string, options: string[] = [], printed?: string) {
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

async function page(root: string, url: URL, expectedAsks = 2, requiredSubject?: string) {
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

function rigCapture(root: string, view: Awaited<ReturnType<typeof page>>, askId: string): object {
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

function expectExit0(result: { stdout: string; stderr: string; exit: number }): void {
  expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
}


function snapshot(root: string): unknown {
  return readdirSync(root).sort().map(name => {
    const path = join(root, name); const stat = lstatSync(path);
    return [name, stat.mode, stat.mtimeMs, stat.isDirectory() ? snapshot(path) : jobHash(readFileSync(path))];
  });
}
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

async function executePrinted(root: string, command: string) {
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

async function openRetainedVerdict(root: string, kind: 'rig' | 'post') {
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

test('job acts lists a retained rig verdict with adoption guidance and no writer command', async () => {
  const root = copy('3-rig-review');
  const { host, url } = await openRetainedVerdict(root, 'rig');
  try {
    const view = await page(root, url, 1, 'review-verdict');
    const ask = view.asks.find(item => obj(item.subject).kind === 'review-verdict')!;
    const verdict = await view.retainedVerdict(host, { stage: 'rig-review', verdict: 'approved', words: WORDS },
      rigCapture(root, view, String(ask.askId)));
    const before = snapshot(root);
    const listed = await cli(root, ['job', 'acts', root, '--json']);
    expectExit0(listed);
    const result = JSON.parse(listed.stdout) as { acts: PendingJobAct[] };
    expect(result.acts).toHaveLength(1);
    expect(result.acts[0]).toMatchObject({ actId: verdict.actId, publicationId: verdict.publicationId, kind: 'review-verdict',
      subject: 'rig v1 / rig-review', at: verdict.at, value: verdict.value, args: null, command: null,
      unavailable: { code: 'NUMBERED_ACT_RETIRED' } });
    const listedText = await cli(root, ['job', 'acts', root]);
    expectExit0(listedText);
    expect(listedText.stdout).toContain(`  verdict: approved\n  comment: ${WORDS}\n`);
    expect(listedText.stdout).toContain('NUMBERED_ACT_RETIRED');
    expect(listedText.stdout).toContain(`Create ${LAST_NUMBERED_CREATE_RELEASE}`);
    expect(listedText.stdout).toContain('record <kind> --adopt');
    expect(listedText.stdout).toContain('direction --adopt');
    expect(listedText.stdout).toContain('correction --adopt');
    expect(snapshot(root)).toEqual(before);
  } finally { host.stop(); }
}, testTimeoutWithChild(30_000));

test('#756 job acts shows a pending act verdict and comments byte-equal to the host act value after the displayed record changes', async () => {
  // The verdict is asked where it can be asked (rig-review, #754), and the owner acted on it. An owner-chat
  // amendment of a rigging-interview answer then moves the effective stage back, which is how a pilot's
  // pending rig verdict becomes un-ingestable.
  const root = copy('3-rig-review');
  const { host, url } = await openRetainedVerdict(root, 'rig');
  try {
    const view = await page(root, url, 1, 'review-verdict');
    const ask = view.asks.find(item => (item.subject as JsonObject).kind === 'review-verdict')!;
    const verdict = await view.retainedVerdict(host, {
      stage: 'rig-review',
      verdict: 'approved',
      words: 'First synthetic owner comment.',
      general: ['Second synthetic owner comment.'],
    }, rigCapture(root, view, String(ask.askId)));
    const change = join(root, 'amend-bones.json');
    writeFileSync(change, '{"synthetic":"owner changed the bones answer"}');
    const amendWords = join(root, 'amend-words.txt');
    writeFileSync(amendWords, WORDS);
    expectExit0(await cli(root, ['amend', 'rigging-interview', root, '--kind', 'interview-answer', '--target', 'interview.waypoints[bones].guide',
      '--change', 'amend-bones.json', '--by', 'synthetic-owner', '--owner-chat', amendWords, '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']));
    const projectBefore = readFileSync(join(root, 'project.json'));

    const listed = await cli(root, ['job', 'acts', root, '--json']);
    expectExit0(listed);
    const parsed = JSON.parse(listed.stdout) as { acts: PendingJobAct[] };
    expect(parsed.acts).toHaveLength(1);
    expect(parsed.acts[0]!.publicationId).toBe(String(verdict.publicationId));
    expect(JSON.stringify(parsed.acts[0]!.value)).toBe(JSON.stringify(verdict.value));

    const text = await cli(root, ['job', 'acts', root]);
    expectExit0(text);
    expect(text.stdout).toContain([
      `${String(verdict.actId)} review-verdict rig v1 / rig-review at ${String(verdict.at)}`,
      '  verdict: approved',
      '  comment: First synthetic owner comment.',
      '  comment: Second synthetic owner comment.',
    ].join('\n'));
    expect(text.stdout).toContain('NUMBERED_ACT_RETIRED');
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBefore);
  } finally { host.stop(); }
}, testTimeoutWithChild(30_000));

async function serveStoredRecordAct(
  root: string,
  subject: RecordPlanSubject,
  kind: 'checkpoint' | 'signoff',
  value: JsonObject,
): Promise<{ host: JobOwnerHost; act: JsonObject }> {
  const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, testClock.now(), options => startJobHost({
    ...options,
    readRecordPublished: ((request: RecordPublicationRequest) => {
      const context = readRecordPublished(request, testClock.now());
      return context.plan === null ? context : { ...context, subjects: [subject] };
    }) as typeof readRecordPublished,
  }), true);
  try {
    enqueuePublication(root, readWriterBinding(root)!, { kind: 'plan' });
    await reconcileCreateJob(root, async entry => {
      const requestId = randomUUID();
      const reply = await agentCall(host, {
        verb: 'publish',
        requestId,
        idempotencyKey: requestId,
        expectedGeneration: 0,
        result: { kind: 'plan' },
        freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } },
      });
      expect(reply.ok).toBe(true);
      const { publication, generation } = host.session.status();
      acknowledgePublication(entry, publication!.publicationId, generation, requestId, [subject]);
    });
    const session = host.session as unknown as {
      jobId: string;
      store: { update(jobId: string, rev: null, fn: (row: { data: { generation: number; reviewer: { id: string; role: string }; publications: Record<string, { retained: { source: unknown } }>; asks: Record<string, unknown>; acts: Record<string, unknown> } }) => { data: unknown }): unknown };
      event(data: unknown, value: object): unknown;
    };
    const publicationId = host.session.status().publication!.publicationId;
    let act!: JsonObject;
    session.store.update(session.jobId, null, ({ data }) => {
      data.generation++;
      const askId = randomUUID();
      const source = data.publications[publicationId]!.retained.source;
      const ask = { askId, publicationId, subject, source, status: 'answered' };
      data.asks[askId] = ask;
      session.event(data, { type: 'pending', ask: { ...ask, status: 'pending' } });
      const actId = randomUUID();
      act = parseRecordAct({
        schema: JOB_RECORD_ACT_SCHEMA,
        actId,
        jobId: session.jobId,
        askId,
        publicationId,
        authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
        at: testClock.iso(),
        kind,
        source,
        value,
      }) as unknown as JsonObject;
      data.generation++;
      data.acts[actId] = act;
      session.event(data, { type: 'act', act });
      return { data };
    });
    return { host, act };
  } catch (error) {
    host.stop();
    throw error;
  }
}

test('#789 job acts preserves checkpoint and signoff words and interview comments in text and JSON', async () => {
  const root = copy('1-parts-verdict', project => {
    project.stage = 'parts';
    retainSignoffs(project, signature => stageIndex(String(obj(signature).stage)) < stageIndex('parts'));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex('parts'));
    for (const step of arr(obj(project.plan).steps).map(obj)) {
      step.status = step.id === 'assemble' ? 'at-checkpoint' : step.id === 'seethrough' ? 'done' : 'pending';
      delete step.status_history;
    }
    for (const item of arr(obj(project.interview).waypoints).map(obj)) {
      if (['bones', 'meshes', 'constraints', 'turn', 'motion'].includes(String(item.id))) item.guide = null;
    }
  });
  const label = `["rig-review-comment/1","setup","reference","evidence/setup.png","${'a'.repeat(64)}",10,21,8,3]`;
  const words = `[${label}]\nFix this reference region.\n\n[general]\nApprove assemble checkpoint.`;
  const servedCheckpoint = await serveStoredRecordAct(root, { kind: 'checkpoint', checkpointId: 'assemble' }, 'checkpoint', {
    checkpointId: 'assemble',
    planStepId: 'assemble',
    outcome: 'pass',
    words,
  });
  try {
    const checkpoint = servedCheckpoint.act;
    expect(checkpoint.schema).toBe('rig-review/act@4');
    const projectBefore = readFileSync(join(root, 'project.json'));

    const listed = await cli(root, ['job', 'acts', root, '--json']);
    expectExit0(listed);
    const parsed = JSON.parse(listed.stdout) as { acts: PendingJobAct[] };
    expect(parsed.acts).toHaveLength(1);
    expect(parsed.acts[0]!.publicationId).toBe(String(checkpoint.publicationId));
    expect((parsed.acts[0]!.value as { words?: string }).words).toBe(words);
    expect(JSON.stringify(parsed.acts[0]!.value)).toBe(JSON.stringify(checkpoint.value));

    const text = await cli(root, ['job', 'acts', root]);
    expectExit0(text);
    expect(parsed.acts[0]!.command).toBeNull();
    const unavailable = parsed.acts[0]!.unavailable;
    expect(unavailable?.code).toBe('SIGNOFF_FROM_REVIEW_REMOVED');
    expect(unavailable?.message).toContain(
      `; use signoff parts ${shellWord(root)} --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`,
    );
    expect(text.stdout).toContain([
      `${String(checkpoint.actId)} checkpoint checkpoint assemble / parts at ${String(checkpoint.at)}`,
      `  words: ${words}`,
      `  SIGNOFF_FROM_REVIEW_REMOVED: ${parsed.acts[0]!.unavailable!.message}`,
    ].join('\n'));
    expect(readFileSync(join(root, 'project.json'))).toEqual(projectBefore);
  } finally {
    servedCheckpoint.host.stop();
  }

  // Record signoff act words also print byte-for-byte in text and JSON.
  const signoffRoot = copy('0b-plan-pending');
  const pointLabel = `["rig-review-comment/1","setup","reference","evidence/setup.png","${'b'.repeat(64)}",32,4,0,0]`;
  const signoffWords = `[${pointLabel}]\nApprove the plan picture point.`;
  const servedSignoff = await serveStoredRecordAct(signoffRoot, { kind: 'signoff', stage: 'plan-approved' }, 'signoff', {
    stage: 'plan-approved',
    decision: 'approved',
    words: signoffWords,
  });
  try {
    const signoff = servedSignoff.act;
    expect(signoff.schema).toBe('rig-review/act@4');
    const signoffJson = await cli(signoffRoot, ['job', 'acts', signoffRoot, '--json']);
    expectExit0(signoffJson);
    const signoffParsed = JSON.parse(signoffJson.stdout) as { acts: PendingJobAct[] };
    expect(signoffParsed.acts).toHaveLength(1);
    expect((signoffParsed.acts[0]!.value as { words?: string }).words).toBe(signoffWords);
    expect(JSON.stringify(signoffParsed.acts[0]!.value)).toBe(JSON.stringify(signoff.value));

    const signoffText = await cli(signoffRoot, ['job', 'acts', signoffRoot]);
    expectExit0(signoffText);
    expect(signoffParsed.acts[0]!.command).toBeNull();
    expect(signoffParsed.acts[0]!.unavailable?.code).toBe('SIGNOFF_FROM_REVIEW_REMOVED');
    expect(signoffText.stdout).toContain([
      `${String(signoff.actId)} signoff stage plan-approved at ${String(signoff.at)}`,
      `  words: ${signoffWords}`,
      `  SIGNOFF_FROM_REVIEW_REMOVED: ${signoffParsed.acts[0]!.unavailable!.message}`,
    ].join('\n'));
  } finally {
    servedSignoff.host.stop();
  }

  // Review wraps legacy submission words in a comment, preserving the text byte-for-byte.
  const { root: picksRoot, view: picksView, value: picksValue } = await openMotionQuestion();
  const picksLabel = `["rig-review-comment/1","setup","reference","evidence/setup.png","${'c'.repeat(64)}",14,28,40,30]`;
  const picksWords = `[${picksLabel}]\nPin on the interview question image.`;
  const picksAct = await picksView.act('interview-picks', 'interview-picks', {
    ...picksValue,
    words: picksWords,
  });
  expect(picksAct.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
  const picksJson = await cli(picksRoot, ['job', 'acts', picksRoot, '--json']);
  expectExit0(picksJson);
  const picksParsed = JSON.parse(picksJson.stdout) as { acts: PendingJobAct[] };
  expect(picksParsed.acts).toHaveLength(1);
  expect(picksParsed.acts[0]!.value).toMatchObject({ comments: [{ text: picksWords }] });
  expect(JSON.stringify(picksParsed.acts[0]!.value)).toBe(JSON.stringify(picksAct.value));

  const picksText = await cli(picksRoot, ['job', 'acts', picksRoot]);
  expectExit0(picksText);
  expect(picksParsed.acts[0]!.command).toBeNull();
  expect(picksParsed.acts[0]!.unavailable?.code).toBe('SIGNOFF_FROM_REVIEW_REMOVED');
  expect(picksText.stdout).toContain([
    `${String(picksAct.actId)} interview-picks question motion at ${String(picksAct.at)}`,
    `  comment: ${picksWords}`,
    `  SIGNOFF_FROM_REVIEW_REMOVED: ${picksParsed.acts[0]!.unavailable!.message}`,
  ].join('\n'));
  seedStoredInterviewPicks(picksRoot, picksAct, { now: testClock.now(), checkProjectHash: true });
}, testTimeoutWithChild(30_000));

test('#760 a rig verdict ask and its un-ingested act on a rig the amendment superseded no longer hold a new ask', () => {
  testClock.set(EXAMPLE_NOW);
  const dir = fixture(() => {}, 'example-numbered/example-project.json');
  const rig = { kind: 'rig', version: 2 } as const;
  const ask = { askId: 'ask-rig', publicationId: 'pub-rig', status: 'pending', subject: { kind: 'review-verdict', stage: 'rig-review' }, source: { selector: rig } } as unknown as PendingAskV3;
  const act = { jobId: 'job', actId: 'act-rig', askId: 'ask-rig', publicationId: 'pub-rig', kind: 'review-verdict', source: { selector: rig },
    value: { stage: 'rig-review', verdict: 'approved' }, at: '2026-11-20T00:00:52.000Z' } as unknown as ActV3;
  const signoff = { askId: 'ask-sign', publicationId: 'pub-v1', status: 'pending', subject: { kind: 'signoff', stage: 'rig-review' }, source: { selector: { kind: 'rig', version: 1 } } } as unknown as PendingAskV3;
  const question = { kind: 'option-set', questionId: 'bones', setId: 'synthetic-set' } as const;
  const pending = () => pendingJobAsksForTarget(read(dir), [ask, signoff], [act], dir, question).map(row => row.label);
  const orphan = () => pendingJobAsksForTarget(read(dir), [], [act], dir, question).map(row => row.label);
  // Control: on the live rig the approved verdict holds the job until it is ingested.
  expect(pending()).toEqual(['review-verdict rig-review on rig v2']);
  expect(orphan()).toEqual(['review-verdict (act-rig) on rig v2']);
  writeFileSync(join(dir, 'direction.txt'), 'Synthetic new direction.\n');
  amendCommand(['rigging-interview', dir, '--kind', 'interview-answer', '--target', 'bones', '--change', 'direction.txt', '--by', 'owner', '--verbatim-file', join(dir, 'direction.txt')]);
  expect(pending()).toEqual([]);
  expect(orphan()).toEqual([]);
  // The act stays readable for job acts.
  expect(pendingJobActs(read(dir), [act], dir).map(row => row.actId)).toEqual(['act-rig']);
});

test('missing and stopped hosts refuse without bootstrapping or changing producer files', async () => {
  const root = copy('3-rig-review');
  const before = snapshot(root);
  const missing = await cli(root, ['job', 'acts', root, '--json']);
  expect(missing.exit).toBe(1); expect(missing.stderr).toContain('JOB_HOST_ATTACH_REFUSED'); expect(snapshot(root)).toEqual(before);
  const { proc } = await open(root);
  proc.kill('SIGTERM'); await proc.exited;
  const stopped = snapshot(root);
  const dead = await cli(root, ['job', 'acts', root]);
  expect(dead.exit).toBe(1); expect(dead.stderr).toContain('JOB_HOST_ATTACH_REFUSED'); expect(snapshot(root)).toEqual(stopped);
}, testTimeoutWithChild(20_000));

test('routing preserves exact replay identities, retires numbered acts and keeps other writer routes', () => {
  const act = (actId: string, kind: string, source: object, value: object) => ({ jobId: 'job', actId, kind, source, value, at: '2026-11-01T00:00:00Z' } as unknown as ActV3);
  const rawStoredImageAct = '{"schema":"rig-review/act@2","jobId":"job","actId":"image","askId":"ask-image","publicationId":"pub-image","at":"2026-11-01T00:00:00Z","authority":{"actor":"human","channel":"review-ui","reviewer":{"id":"synthetic-owner","role":"owner"}},"kind":"review-verdict","source":{"sourceHash":"' + 'a'.repeat(64) + '","projectHash":"' + 'b'.repeat(64) + '","package":{"id":"pkg","revision":"1"},"subject":"image-set","parts":{"enumeratorVersion":"2.45.0","manifest":{"path":"parts.json","sha256":"' + 'c'.repeat(64) + '"},"images":[]}},"value":{"stage":"image-review","verdict":"approved","words":"Synthetic stored image act."}}';
  expect(() => decodeReviewAct(rawStoredImageAct)).toThrow(expect.objectContaining({
    code: 'REVIEW_ACT_KIND_MISMATCH',
    message: expect.stringContaining('has no rig/post writer mapping'),
  }));
  const stageOnlyImageAct = JSON.stringify({
    ...JSON.parse(rawStoredImageAct),
    source: { ...JSON.parse(rawStoredImageAct).source, subject: undefined },
  });
  expect(() => decodeReviewAct(stageOnlyImageAct)).toThrow(expect.objectContaining({
    code: 'REVIEW_ACT_KIND_MISMATCH',
    message: expect.stringContaining('has no rig/post writer mapping'),
  }));
  const root = "synthetic project's root";
  const snapshots = join(import.meta.dir, 'fixtures/historical-review/stills/snapshots');
  const readEdge = (kind: 'pending' | 'act'): JobEventV3 =>
    JSON.parse(readFileSync(join(snapshots, `rig-still-added.${kind}.ndjson`), 'utf8')) as JobEventV3;
  const pending = readEdge('pending');
  const finalized = readEdge('act');
  if (pending.type !== 'pending' || finalized.type !== 'act') throw Error('expected published rig verdict edges');
  const rig = finalized.act;
  expect(rig).toMatchObject({ jobId: pending.jobId, askId: pending.ask.askId, publicationId: pending.ask.publicationId });
  expect(finalized.jobId).toBe(pending.jobId);
  expect(finalized.generation).toBeGreaterThan(pending.generation);
  expect(rig.source).toEqual(pending.ask.source);
  expect(pending.ask.subject).toEqual({ kind: 'review-verdict', stage: 'rig-review' });
  const stored = JSON.parse(readFileSync(join(snapshots, 'rig-still-added.json'), 'utf8')) as {
    receipts: Array<JsonObject & { bytes: string; sha256: string }>;
  };
  const receipt = stored.receipts[0]!;
  expect(jobHash(receipt.bytes)).toBe(receipt.sha256);
  const decoded = decodeReviewAct(receipt.bytes);
  expect(decoded).toEqual(rig as typeof decoded);
  if (!('still' in decoded) || !decoded.still) throw Error('expected rig verdict still');
  expect(jobHash(readFileSync(join(snapshots, 'rig-still-capture.png')))).toBe(decoded.still.sha256);
  const next = { kind: 'draft', id: 'next' } as const;
  expect(pendingJobAsksForTarget({}, [pending.ask], [], root, next)).toEqual([]);
  expect(pendingJobAsksForTarget({}, [pending.ask], [rig], root, next).map(row => row.label))
    .toEqual(['review-verdict rig-review on rig v1']);
  expect(pendingJobAsksForTarget({ review_acts: [receipt] }, [pending.ask], [rig], root, next)).toEqual([]);

  const packages = join(import.meta.dir, 'fixtures/historical-review/package-events/snapshots');
  const packageVerdict = (name: 'direction-approved' | 'parts-approved', label: string) => {
    const read = (suffix: string) => readFileSync(join(packages, `${name}.${suffix}`), 'utf8');
    const pending = JSON.parse(read('pending.ndjson')) as JobEventV3;
    const finalized = JSON.parse(read('act.ndjson')) as JobEventV3;
    if (pending.type !== 'pending' || finalized.type !== 'act') throw Error('expected package verdict edges');
    const accepted = finalized.act;
    const raw = read('export.json');
    expect(JSON.parse(raw)).toEqual(accepted);
    expect(accepted).toMatchObject({ jobId: pending.jobId, askId: pending.ask.askId, publicationId: pending.ask.publicationId });
    expect(finalized.jobId).toBe(pending.jobId);
    expect(finalized.generation).toBeGreaterThan(pending.generation);
    expect(accepted.source).toEqual(pending.ask.source);
    expect(accepted.kind).toBe(pending.ask.subject.kind);
    const parsed = name === 'direction-approved' ? decodeReviewAct(raw) : decodeReviewAct(raw, 'parts-verdict');
    expect(parsed.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
    expect(parsed).not.toHaveProperty('still');
    expect(pendingJobAsksForTarget({}, [pending.ask], [], root, next)).toEqual([]);
    expect(pendingJobAsksForTarget({}, [pending.ask], [accepted], root, next).map(row => row.label)).toEqual([label]);
    return accepted;
  };
  const post = packageVerdict('direction-approved', 'review-verdict direction-review on post v2');
  const parts = packageVerdict('parts-approved', 'parts-verdict chain on draft chain');
  const actors = [
    rig,
    post,
    parts,
    act('pick', 'interview-picks', {}, { questionId: 'motion' }),
    act('checkpoint', 'checkpoint', {}, { planStepId: 'assemble' }),
    act('sign', 'signoff', {}, { stage: 'rig-review' }),
    JSON.parse(rawStoredImageAct) as ActV3,
    act('draft-rig', 'review-verdict', { selector: { kind: 'draft', id: 'draft' } }, { stage: 'rig-review' }),
    act('draft-sign', 'signoff', { selector: { kind: 'draft', id: 'draft' } }, { stage: 'parts-review' }),
    act('unbound-parts-sign', 'signoff', {}, { stage: 'parts-review' }),
    act('current-sign', 'signoff', { selector: { kind: 'current', output: 'rig' } }, { stage: 'rig-review' }),
    act('removed', 'checkpoint', {}, { planStepId: 'gone' }),
  ];
  const rows = pendingJobActs({ plan: { steps: [{ id: 'assemble', phase: 'rig' }] }, review_acts: [{ jobId: 'another-job', actId: rig.actId }] }, [...actors, actors[0]!], root);
  expect(rows).toHaveLength(12);
  for (const id of [rig.actId, post.actId, parts.actId, 'image', 'draft-rig', 'draft-sign']) {
    expect(rows.find(row => row.actId === id)).toMatchObject({
      args: null, command: null, unavailable: { code: 'NUMBERED_ACT_RETIRED' },
    });
  }
  for (const id of ['pick', 'checkpoint', 'sign', 'current-sign']) {
    expect(rows.find(row => row.actId === id)).toMatchObject({
      args: null, command: null, unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' },
    });
  }
  expect(rows.find(row => row.actId === post.actId)?.subject).toBe('post v2 / direction-review');
  expect(rows.find(row => row.actId === parts.actId)?.subject).toBe('draft chain');
  expect(rows.filter(row => row.args !== null)).toEqual([]);
  for (const id of ['unbound-parts-sign', 'removed']) {
    expect(rows.find(row => row.actId === id)).toMatchObject({
      args: null, command: null, unavailable: { code: 'JOB_ACTS_WRITER_UNAVAILABLE' },
    });
  }
  expect(rows.find(row => row.actId === 'sign')?.unavailable?.message)
    .toContain(String.raw`signoff rig-review 'synthetic project'\''s root'`);
  const remaining = pendingJobActs({ review_acts: [receipt], signoffs: [{ source: 'review act job/sign' }] }, actors, root);
  expect(remaining.map(row => row.actId)).not.toContain(rig.actId); expect(remaining.map(row => row.actId)).not.toContain('sign');
});


test.each([false, true])('agent next pagination is shared and read failures remain visible (refused=%s)', async refused => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-acts-pages-')));
  roots.push(root);
  const jobId = 'synthetic-job'; const origin = 'http://127.0.0.1:1';
  writeFileSync(join(root, 'project.json'), JSON.stringify({ review_job: { jobId, origin }, signoffs: [], review_acts: [] }));
  const identity = currentJobIdentity({ root, stateDir: join(tmpdir(), randomUUID()), fingerprint: 'synthetic-paging', reviewer: { id: 'synthetic-owner', role: 'owner' } }, root);
  writePrivateJson(join(root, JOB_BINDING_FILE), { schema: 'rig-create/job-binding@1', identity, jobId, origin, fetchCapability: 'synthetic-fetch', listenerIncarnation: 'synthetic-listener' }, true);
  const before = snapshot(root); const cursors: unknown[] = []; let stopped = false;
  const act = (id: string) => ({ jobId, actId: id, kind: 'signoff', at: '2026-11-01T00:00:00Z', source: {}, value: { stage: 'rig-review' } });
  const host = { reused: true, origin, session: { jobId, hostCredentials: () => ({ agent: 'synthetic-agent' }) }, stop: () => { stopped = true; },
    ports: { handleJobApi: async (request: Request) => {
      const body = await request.json() as { verb: string; after: unknown; waitMs: number };
      expect(body.verb).toBe('next'); expect(body.waitMs).toBe(0); cursors.push(body.after);
      if (refused) return Response.json({ ok: false, error: { code: 'JOB_CLOSED' } });
      const index = cursors.length - 1;
      return Response.json({ ok: true, value: { status: index < 2 ? 'events' : 'timeout', cursor: index === 0 ? 'one' : 'two',
        events: index < 2 ? [{ type: 'act', act: act(`act-${index}`) }] : [] } });
    } },
  } as unknown as JobOwnerHost;
  const start = async (options: JobHostOptions) => {
    expect(options.reuseOnly?.expected.jobId).toBe(jobId);
    return host;
  };
  if (refused) {
    try { await listCreateJobActs(root, start); throw Error('expected refusal'); }
    catch (error) { expect((error as { code?: string }).code).toBe('JOB_ACTS_READ_REFUSED'); }
  } else {
    const result = await listCreateJobActs(root, start);
    expect(result.acts.map(row => row.actId)).toEqual(['act-0', 'act-1']);
    expect(result).toMatchObject({ ingested: [], asked: 0 });
    expect(jobActsText({ ...result, acts: [] })).toBe('job: no un-ingested acts; none asked on the current publication');
    expect(cursors).toEqual([null, 'one', 'two']);
  }
  expect(stopped).toBe(true); expect(snapshot(root)).toEqual(before);
});


function riggingInterviewRoot(edit?: (project: JsonObject) => void): string {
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
async function registerQuestion(root: string, question: string, options: { setId?: string; setupOnly?: boolean } = {}) {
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

function seedLegacyPicksPage(root: string) {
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

async function openMotionQuestion(also: string[] = [], edit?: (project: JsonObject) => void) {
  const root = riggingInterviewRoot(edit);
  const value = await registerQuestion(root, 'motion');
  const others = [];
  for (const question of also) others.push(await registerQuestion(root, question));
  const opening = await open(root, ['--question', 'motion']);
  await page(root, opening.url, 0);
  const view = seedLegacyPicksPage(root);
  return { root, url: opening.url, view, value, others };
}

// Re-envelope the synthetic legacy picks fixture for the comment-closure tests.
function commentedPicksAct(act4: JsonObject, comments: { text: string; anchor?: JsonObject }[] = []): JsonObject {
  expect(act4.schema).toBe('rig-review/act@4');
  const { words: _, ...survey } = obj(act4.value);
  const act6 = { ...act4, schema: JOB_COMMENTS_ACT_SCHEMA, value: { ...survey, comments } };
  expect(parseCommentsAct(act6) as unknown).toEqual(act6);
  return act6;
}

const COMMENT_CLOSURE_INVALID = 'INTERVIEW_COMMENT_CLOSURE_INVALID';
const stalePlanStep = (id: string) => ({ code: 'PLAN_STEP_PREDATES_ANSWER', path: `plan.steps[${id}]` });
const findingPaths = (findings: Finding[]) => findings.map(({ code, path }) => ({ code, path }));
// The closure fixture records a newer bones guide. Both steps depend on that guide.
const STALE_BONES_PLAN = [stalePlanStep('bones'), stalePlanStep('constraints')];

function ingestClosureFixturePicks(
  root: string, value: Awaited<ReturnType<typeof registerQuestion>>, comments: { text: string }[] = [],
) {
  const project = read(root);
  const envelope = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/record-acts/picks.json'), 'utf8')) as JsonObject;
  const jobId = String(envelope.jobId);
  const actId = randomUUID();
  const origin = 'http://127.0.0.1:1';
  const identity = currentJobIdentity({ root, stateDir: jobHostStateRoot(root), fingerprint: 'synthetic-comment-closure',
    reviewer: { id: 'synthetic-owner', role: 'owner' } }, root);
  writePrivateJson(join(root, JOB_BINDING_FILE), { schema: 'rig-create/job-binding@1', identity, jobId, origin,
    fetchCapability: 'synthetic-fetch', listenerIncarnation: 'synthetic-listener' }, true);
  project.review_job = { jobId, origin };
  write(root, project);

  const { questionId } = value;
  const item = collectItems(project, { collection: null }).find(item => item.id === questionId)!;
  const pending = obj(item.record.pending_options);
  const optionSetFile = { path: String(pending.path), sha256: String(pending.sha256) };
  const set = JSON.parse(readFileSync(join(root, optionSetFile.path), 'utf8')) as JsonObject;
  const setId = String(set.id);
  const record = { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) };
  const binding = {
    record, selection: { kind: 'option-set', questionId, setId }, inputs: [],
    optionSet: { id: setId, sha256: optionSetFile.sha256 }, optionSetFile, plan: null,
    subjects: [{ kind: 'interview-picks', questionId, setId }], files: [optionSetFile, record],
  };
  const at = testClock.iso();
  const act = commentedPicksAct({ ...envelope, actId, at, value,
    source: { sourceHash: jobHash(JSON.stringify({ schema: 'rig-review-job-record-source/1', ...binding })),
      projectHash: record.sha256, subject: 'option-set', ...binding },
  }, comments);
  const answer = JSON.parse(seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() })) as JsonObject;
  return { question: questionId, jobId, actId, at, answer };
}

async function commentClosureFixture() {
  const root = riggingInterviewRoot();
  const file = join(root, 'project.json');
  const reasonPath = join(root, 'closure-reason.txt');
  const reason = 'Synthetic handling explanation.';
  writeFileSync(reasonPath, reason);
  const sourceAt = EXAMPLE_NOW + 1000;
  testClock.set(sourceAt);
  const source = ingestClosureFixturePicks(root, await registerQuestion(root, 'bones', { setupOnly: true }), [{ text: 'Synthetic owner comment.' }]);
  testClock.set(sourceAt + 2000);
  const args = [source.question, root, '--close-comment', '--job', source.jobId, '--act', source.actId, '--order', '1',
    '--by', 'agent', '--reason-file', reasonPath];
  const close = (question?: string, now = testClock.now()) => interviewAnswerCommand(
    question === undefined ? args : [...args, '--resolved-by-answer', question], now,
  );
  const refuses = (question?: string, now = testClock.now()) => {
    const before = readFileSync(file);
    expect(() => close(question, now)).toThrow(expect.objectContaining({ code: COMMENT_CLOSURE_INVALID }));
    expect(readFileSync(file)).toEqual(before);
  };
  const check = (project?: JsonObject) => checkProject(root, project, { now: testClock.now(), readOnly: true });
  return { root, file, source, reason, reasonPath, close, refuses, check };
}

async function recordClosureOwnerChatAnswer(root: string): Promise<JsonObject> {
  const value = await registerQuestion(root, 'motion', { setupOnly: true });
  const args = ownerChatAnswerArgs(root, value).slice(1);
  return JSON.parse(interviewAnswerCommand(args, testClock.now())) as JsonObject;
}

test.each(['proposed answer', 'pending pick', 'unresolved Other'] as const)(
  '#856 refuses closure by %s and preserves project bytes', async evidence => {
    const { root, refuses } = await commentClosureFixture();
    const value = await registerQuestion(root, 'motion', { setupOnly: true });
    const project = read(root);
    const item = collectItems(project, { collection: null }).find(item => item.id === 'motion')!;
    if (evidence === 'proposed answer') {
      const proposal = { ...obj(item.raw), by: 'agent', at: testClock.iso(), source: 'synthetic agent proposal' };
      item.record.guide = proposal;
      delete item.record.pending_options;
      write(root, project);
    } else if (evidence === 'pending pick') {
      expect(item.record.pending_options).toBeDefined();
    } else if (evidence === 'unresolved Other') {
      const [first, ...rest] = value.selections;
      const target = ingestClosureFixturePicks(root, { ...value, selections: [
        { ...first!, optionId: 'other', otherText: 'A synthetic proposal without a resolved value.' }, ...rest,
      ] });
      expect(target.answer.asks).toContainEqual(expect.objectContaining({ state: 'other-pending' }));
    }
    refuses('motion');
  }, testTimeoutWithChild(30_000),
);

test('#856 enforces source, resolving answer and closure time order', async () => {
  const { root, source, reason, close, refuses, check } = await commentClosureFixture();
  const target = ingestClosureFixturePicks(root, await registerQuestion(root, 'motion', { setupOnly: true }));
  const sourceTime = Date.parse(source.at);
  const targetTime = Date.parse(target.at);
  expect(targetTime).toBeGreaterThan(sourceTime);
  refuses(undefined, sourceTime - 1);
  refuses('motion', targetTime - 1);
  const before = read(root);
  close('motion', targetTime);
  const recorded = read(root);
  expect(recorded.interview_comment_closures).toEqual([{
    jobId: source.jobId, actId: source.actId, question: source.question, order: 1, by: 'agent', at: target.at,
    reason, resolution: { kind: 'answer', question: target.question, jobId: target.jobId, actId: target.actId },
  }]);
  const { interview_comment_closures: closures, ...rest } = recorded;
  const closure = obj(arr(closures)[0]);
  expect(rest).toEqual(before);
  const stale = [...STALE_BONES_PLAN, stalePlanStep('motion')];
  expect(findingPaths(check().refusals)).toEqual(stale);
  expect(findingPaths(check({ ...recorded, interview_comment_closures: [{ ...closure, at: source.at }] }).refusals))
    .toEqual([...stale, { code: COMMENT_CLOSURE_INVALID, path: 'interview_comment_closures[0]' }]);
}, testTimeoutWithChild(30_000));

test('#856 refuses duplicate retained closures for the same comment', async () => {
  const { root, close, refuses, check } = await commentClosureFixture();
  close();
  expect(findingPaths(check().refusals)).toEqual(STALE_BONES_PLAN);
  const project = read(root);
  const closure = obj(arr(project.interview_comment_closures)[0]);
  project.interview_comment_closures = [closure, { ...closure }];
  write(root, project);
  expect(findingPaths(check().refusals)).toEqual([
    ...STALE_BONES_PLAN,
    { code: COMMENT_CLOSURE_INVALID, path: 'interview_comment_closures[0]' },
    { code: COMMENT_CLOSURE_INVALID, path: 'interview_comment_closures[1]' },
  ]);
  refuses();
}, testTimeoutWithChild(30_000));

test('#856 refuses a conflicting closure and preserves project bytes', async () => {
  const { root, reasonPath, close, refuses } = await commentClosureFixture();
  ingestClosureFixturePicks(root, await registerQuestion(root, 'motion', { setupOnly: true }));
  close('motion');
  testClock.set(testClock.now() + 1000);
  refuses();
  writeFileSync(reasonPath, 'A conflicting explanation.\n');
  refuses('motion');
}, testTimeoutWithChild(30_000));

test('#856 exact closure replay preserves the original project bytes', async () => {
  const { root, file, close } = await commentClosureFixture();
  ingestClosureFixturePicks(root, await registerQuestion(root, 'motion', { setupOnly: true }));
  const original = close('motion');
  const saved = readFileSync(file);
  testClock.set(testClock.now() + 1000);
  expect(close('motion')).toEqual(original);
  expect(readFileSync(file)).toEqual(saved);
}, testTimeoutWithChild(30_000));

test('#856 refuses an ambiguous resolving question with two eligible Review answers', async () => {
  const { root, file, close, refuses } = await commentClosureFixture();
  const first = ingestClosureFixturePicks(root, await registerQuestion(root, 'motion', { setupOnly: true }));
  const beforeClosure = readFileSync(file);
  close('motion');
  writeFileSync(file, beforeClosure);

  testClock.set(testClock.now() + 2000);
  const second = ingestClosureFixturePicks(root, await registerQuestion(root, 'motion', { setId: 'pending-acts-motion-follow-up', setupOnly: true }));
  expect(Date.parse(second.at)).toBeGreaterThan(Date.parse(first.at));
  expect(reviewActFindings(read(root))).toEqual([]);
  refuses('motion');
}, testTimeoutWithChild(30_000));

test('#856 accepts a later owner-chat answer and binds its exact record', async () => {
  const { root, source, close, check } = await commentClosureFixture();
  const receipts = read(root).review_acts;
  const answer = await recordClosureOwnerChatAnswer(root);
  expect(answer).toMatchObject({ owner_words: 'Synthetic owner chat words.\n', relayed_by: 'synthetic-operator' });
  expect(Date.parse(String(answer.said_at))).toBeGreaterThan(Date.parse(source.at));
  expect(Date.parse(String(answer.at))).toBeGreaterThan(Date.parse(String(answer.said_at)));
  testClock.set(testClock.now() + 1000);
  close('motion');
  const recorded = read(root);
  expect(obj(arr(recorded.interview_comment_closures)[0]).resolution).toEqual({
    kind: 'answer', question: 'motion', answer_sha256: jobHash(JSON.stringify(sorted(answer))),
  });
  expect(recorded.review_acts).toEqual(receipts);
  expect(findingPaths(check().refusals)).toEqual([...STALE_BONES_PLAN, stalePlanStep('motion')]);
}, testTimeoutWithChild(30_000));

test('#856 refuses tampered retained owner-chat evidence and preserves project bytes', async () => {
  const { root, close, refuses, check } = await commentClosureFixture();
  await recordClosureOwnerChatAnswer(root);
  close('motion');
  const stale = [...STALE_BONES_PLAN, stalePlanStep('motion')];
  expect(findingPaths(check().refusals)).toEqual(stale);
  const project = read(root);
  const item = collectItems(project, { collection: null }).find(item => item.id === 'motion')!;
  obj(item.raw).owner_words = 'Different but still valid owner chat words.\n';
  write(root, project);

  expect(findingPaths(check().refusals)).toEqual([...stale, { code: COMMENT_CLOSURE_INVALID, path: 'interview_comment_closures[0]' }]);
  refuses('motion');
}, testTimeoutWithChild(30_000));

test('#846 single ingest routes exact comments and preserves survey, receipt and replay bytes', async () => {
  const { root, view, value } = await openMotionQuestion();
  const cropHash = 'b'.repeat(64);
  const nativeCropHash = 'c'.repeat(64);
  const crop = { path: `comment-crops/${cropHash}.png`, sha256: cropHash, width: 2, height: 3 };
  const nativeCrop = { path: `comment-crops/${nativeCropHash}.png`, sha256: nativeCropHash, width: 4, height: 5 };
  const comments: { text: string; anchor?: JsonObject }[] = [
    { text: '  General owner comment.\r\n' },
    { text: 'On the picture.', anchor: { name: 'reference.png' } },
    { text: 'Pinned here.\n끝', anchor: { name: 'reference.png', imageRegion: { x: 1, y: 2, width: 4, height: 5 }, crop, nativeCrop } },
  ];
  const act6 = await view.act('interview-picks', 'interview-picks', { ...value, comments });
  expect(parseCommentsAct(act6) as unknown).toEqual(act6);
  const act4 = { ...act6, schema: 'rig-review/act@4', value };
  const bytes = JSON.stringify(act6, null, 2) + '\n';
  const file = join(root, 'project.json');
  const before = readFileSync(file);
  const ingest = (bytes: string) => seedStoredInterviewPicksAnswer(root, bytes, { now: testClock.now() });
  const answer = ingest(bytes);
  const at6 = readFileSync(file);
  expect(ingest(bytes)).toBe(answer);
  expect(readFileSync(file)).toEqual(at6);
  expect(() => ingest(bytes.trimEnd())).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_REPLAY_CONFLICT' }));
  expect(readFileSync(file)).toEqual(at6);

  writeFileSync(file, before);
  expect(ingest(JSON.stringify(act4))).toBe(answer);
  const at4 = readFileSync(file);
  const project4 = read(root);
  expect(obj(arr(project4.review_acts).at(-1))).not.toHaveProperty('feedback_route');
  // Golden: only this receipt's act bytes, hash and route differ.
  const strip = (bytes: Buffer) => {
    const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
    const entry = obj(arr(project.review_acts).at(-1));
    delete entry.bytes;
    delete entry.sha256;
    delete entry.feedback_route;
    return JSON.stringify(project);
  };
  expect(strip(at6)).toBe(strip(at4));
  const project6 = JSON.parse(at6.toString('utf8')) as JsonObject;
  const index = arr(project6.review_acts).length - 1;
  const entry = obj(arr(project6.review_acts)[index]);
  expect(entry).toMatchObject({ kind: 'interview-picks', actId: act6.actId, bytes, sha256: jobHash(bytes) });
  expect(entry.feedback_route).toEqual({ question: 'motion', comments: comments.map((comment, i) => ({ order: i + 1, ...comment })) });
  expect(JSON.parse(answer).choice.note).toBe(value.note);
  expect(JSON.parse(answer).choice).not.toHaveProperty('comments');
  expect(JSON.parse(answer).verbatim).not.toContain('General owner comment.');

  const check = checkProject(root, project6, { now: testClock.now(), readOnly: true });
  expect(check.refusals).toEqual(checkProject(root, project4, { now: testClock.now(), readOnly: true }).refusals);
  expect(check.warnings.filter(finding => finding.code.startsWith('REVIEW_ANSWER_COMMENT'))).toEqual([]);
  const routed: Finding[] = [];
  expect(reviewActFindings(project6, undefined, routed)).toEqual([]);
  expect(routed).toEqual(comments.map(({ text, anchor }, i) => {
    const path = `review_acts[${index}].feedback_route.comments[${i}]`;
    return { code: 'REVIEW_ANSWER_COMMENT_ROUTED', path,
      message: `project.json.${path}: interview answer motion, owner comment ${i + 1}\n${text}${anchor === undefined ? '' : `\nAnchor: ${JSON.stringify(anchor)}`}` };
  }));
}, testTimeoutWithChild(30_000));

test('#846 the ledger refuses tampered routes and warns for missing routes at any act date', async () => {
  const { root, view, value } = await openMotionQuestion();
  const act = await view.act('interview-picks', 'interview-picks', { ...value, comments: [
    { text: 'First synthetic comment.' },
    { text: 'Second synthetic comment.', anchor: { name: 'reference.png' } },
  ] });
  const bytes = JSON.stringify(act);
  const file = join(root, 'project.json');
  const ingest = () => seedStoredInterviewPicksAnswer(root, bytes, { now: testClock.now() });
  const answer = ingest();
  const project = read(root);
  const index = arr(project.review_acts).length - 1;
  const entryAt = (record: JsonObject) => obj(arr(record.review_acts)[index]);
  const route = obj(entryAt(project).feedback_route);
  const [first, second] = arr(route.comments).map(obj);
  for (const feedback_route of [
    null,
    { ...route, question: 'bones' },
    { ...route, comments: [second, first] },
    { ...route, comments: [{ ...first, order: 2 }, second] },
    { ...route, comments: [{ ...first, text: String(first.text) + ' ' }, second] },
    { ...route, comments: [first, { ...second, anchor: { name: 'other.png' } }] },
    { ...route, comments: [first] },
    { ...route, extra: true },
  ]) {
    const tampered = structuredClone(project);
    entryAt(tampered).feedback_route = feedback_route;
    const routed: Finding[] = [];
    expect(reviewActFindings(tampered, undefined, routed).map(finding => finding.code)).toEqual(['REVIEW_FEEDBACK_ROUTE_INVALID']);
    expect(routed).toEqual([]);
  }
  const tampered = structuredClone(project);
  entryAt(tampered).feedback_route = { ...route, comments: [] };
  write(root, tampered);
  const beforeRefusal = readFileSync(file);
  expect(ingest).toThrow(expect.objectContaining({ code: 'REVIEW_FEEDBACK_ROUTE_INVALID' }));
  expect(readFileSync(file)).toEqual(beforeRefusal);

  const unrouted = structuredClone(project);
  // Reader control: Create 1.0.0–1.27.0 pins never persist commented record picks without a route (REVIEW_ANSWER_COMMENTS_UNROUTED; Review 4.24.0 refuses picks with JOB_ACT_KIND_DISABLED).
  delete entryAt(unrouted).feedback_route;
  const check = checkProject(root, unrouted, { now: testClock.now(), readOnly: true });
  expect(check.warnings.map(finding => finding.code)).toContain('REVIEW_ANSWER_COMMENTS_UNROUTED');
  write(root, unrouted);
  const beforeReplay = readFileSync(file);
  expect(ingest()).toBe(answer);
  expect(readFileSync(file)).toEqual(beforeReplay);
  for (const at of ['2020-01-01T00:00:00Z', '2099-01-01T00:00:00Z']) {
    const entry = entryAt(unrouted);
    entry.bytes = JSON.stringify({ ...JSON.parse(bytes), at });
    entry.sha256 = jobHash(String(entry.bytes));
    obj(collectItems(unrouted, { collection: null }).find(item => item.id === 'motion')!.raw).at = at;
    const warnings: Finding[] = [];
    const routed: Finding[] = [];
    expect(reviewActFindings(unrouted, warnings, routed)).toEqual([]);
    expect(warnings).toContainEqual({ code: 'REVIEW_ANSWER_COMMENTS_UNROUTED', path: `review_acts[${index}]`,
      message: expect.stringContaining('2 owner comments on interview answer motion retained, not routed') });
    expect(routed).toEqual([]);
  }
}, testTimeoutWithChild(30_000));

test('#860 act@6 interview feedback preserves a rig point and check refuses an edited anchor', async () => {
  const { root, url, view, value } = await openMotionQuestion();
  const png = readFileSync(join(root, 'evidence/scene-background.png'));
  const sha256 = jobHash(png);
  const sourceHash = obj(view.head.source).sourceHash;
  const modelHash = 'd'.repeat(64);
  const comment = {
    text: 'Review this point on the rig.',
    anchor: {
      id: 'synthetic-rig-point', frameStart: 3, frameEnd: 3, target: { kind: 'rig', name: 'synthetic-rig' }, category: 'quality',
      context: { comment: {
        schema: 'rig-review-comment/1', mode: 'animate', viewport: 'rig', frame: { index: 3, basis: 'producer' },
        time: 0.25, animation: null, sourceHash, modelHash, referenceHash: null, referenceId: null,
        camera: { space: 'world', center: { x: 0, y: 0 }, zoom: 1,
          viewport: { width: 100, height: 100 }, visible: { x: -50, y: -50, width: 100, height: 100 } },
        screen: { x: 50, y: 50, width: 0, height: 0 }, world: { x: 0, y: 0, width: 0, height: 0 }, slots: [],
        crop: { path: `comment-crops/${sha256}.png`, sha256, png: `data:image/png;base64,${png.toString('base64')}`,
          width: png.readUInt32BE(16), height: png.readUInt32BE(20) },
        bookmark: { schema: 'rig-review-inspection/1', binding: { mode: 'single', sourceHash, rigs: [modelHash] },
          selection: { inspector: 'playback' } },
      } },
    },
  };
  const act = await view.act('interview-picks', 'interview-picks', { ...value, comments: [comment] });
  const decoded = parseCommentsAct(act);
  expect(decoded.kind).toBe('interview-picks');
  expect(decoded.value).toMatchObject({ comments: [comment] });
  const beforeListing = snapshot(root);
  const compact = await cli(root, ['job', 'acts', root, '--json', '--omit-images']);
  expectExit0(compact);
  const submittedMark = comment.anchor.context.comment;
  const { png: inlinePng, ...crop } = submittedMark.crop;
  expect(compact.stdout.includes(inlinePng)).toBe(false);
  const full = await cli(root, ['job', 'acts', root, '--json']);
  expectExit0(full);
  const fullResult = JSON.parse(full.stdout) as { acts: PendingJobAct[] };
  expect(fullResult.acts).toHaveLength(1);
  expect(JSON.stringify(fullResult.acts[0]!.value)).toBe(JSON.stringify(decoded.value));
  const compatible = await cli(root, ['job', 'acts', root, '--json', '--include-images']);
  expectExit0(compatible);
  expect(compatible.stdout).toBe(full.stdout);
  const compactComment = { ...comment, anchor: { ...comment.anchor, context: { comment: {
    ...submittedMark, crop: { ...crop, png_omitted: true },
  } } } };
  expect(JSON.parse(compact.stdout)).toEqual({ ...fullResult, acts: [{
    ...fullResult.acts[0], value: { ...decoded.value, comments: [compactComment] },
  }] });
  const response = await fetch(new URL(crop.path, url), {
    headers: { 'X-Review-Capability': url.hash.replace('#cap=', '') },
  });
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  expect(snapshot(root)).toEqual(beforeListing);
  const retired = await cli(root, ['interview-answer', 'motion', root, '--from-review', decoded.actId]);
  expect(retired.exit).toBe(2);
  expect(retired.stderr).toContain('SIGNOFF_FROM_REVIEW_REMOVED');
  seedStoredInterviewPicksAnswer(root, JSON.stringify(decoded), { now: testClock.now() });

  const project = read(root);
  const entry = obj(arr(project.review_acts).at(-1));
  expect(entry.feedback_route).toEqual({ question: 'motion', comments: [{ order: 1, ...comment }] });
  const check = () => checkProject(root, project, { now: testClock.now(), readOnly: true });
  expect(findingPaths(check().refusals)).toEqual([stalePlanStep('motion')]);

  const routed = obj(arr(obj(entry.feedback_route).comments)[0]);
  const mark = obj(obj(obj(routed.anchor).context).comment);
  obj(mark.world).x = 1;
  const after = check();
  expect(after.ok).toBe(false);
  expect(findingPaths(after.refusals)).toEqual([
    { code: 'REVIEW_FEEDBACK_ROUTE_INVALID', path: 'signoffs[3].evidence' },
    stalePlanStep('motion'),
    { code: 'REVIEW_FEEDBACK_ROUTE_INVALID', path: `review_acts[${arr(project.review_acts).length - 1}]` },
  ]);
}, testTimeoutWithChild(30_000));

test('#846 batch ingest routes comments atomically and omits the route for an empty act', async () => {
  const root = riggingInterviewRoot();
  const values = [await registerQuestion(root, 'motion'), await registerQuestion(root, 'bones')];
  const { url } = await open(root, ['--question', 'motion', '--question', 'bones']);
  await page(root, url, 0);
  const view = seedLegacyPicksPage(root);
  const acts: JsonObject[] = [];
  for (const value of values) {
    const ask = view.asks.find(row => obj(row.subject).questionId === value.questionId)!;
    const comments = value.questionId === 'motion' ? [{ text: 'Synthetic motion feedback.' }] : [];
    acts.push(await view.act('interview-picks', 'interview-picks', { ...value, comments }, { askId: ask.askId }));
  }
  const [motion, bones] = acts;
  const motionId = String(motion.actId);
  const bonesId = String(bones.actId);
  const args = ['--batch', root, '--from-review', motionId, '--from-review', bonesId];
  expect(() => interviewAnswerCommand(args, testClock.now()))
    .toThrow(expect.objectContaining({ code: 'SIGNOFF_FROM_REVIEW_REMOVED', exitCode: 2 }));
  const bytes = new Map(acts.map(act => [String(act.actId), JSON.stringify(act)]));
  const ingest = () => JSON.stringify([
    JSON.parse(seedStoredInterviewPicksAnswer(root, bytes.get(motionId)!, { now: testClock.now() })),
    JSON.parse(seedStoredInterviewPicksAnswer(root, bytes.get(bonesId)!, { now: testClock.now() })),
  ]);
  const file = join(root, 'project.json');
  const before = readFileSync(file);
  const bonesBytes = bytes.get(bonesId)!;
  bytes.set(bonesId, JSON.stringify({ ...bones, at: new Date(testClock.now() + 10_000).toISOString() }));
  expect(() => seedStoredInterviewPicksAnswer(root, bytes.get(bonesId)!, { now: testClock.now() }))
    .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));
  expect(readFileSync(file)).toEqual(before);
  bytes.set(bonesId, bonesBytes);

  const answers = ingest();
  const after = readFileSync(file);
  const project = read(root);
  const [motionEntry, bonesEntry] = arr(project.review_acts).slice(-2).map(obj);
  expect(motionEntry).toMatchObject({ question: 'motion', bytes: bytes.get(motionId),
    feedback_route: { question: 'motion', comments: [{ order: 1, text: 'Synthetic motion feedback.' }] } });
  expect(bonesEntry).toMatchObject({ question: 'bones', bytes: bonesBytes, sha256: jobHash(bonesBytes) });
  expect(bonesEntry).not.toHaveProperty('feedback_route');
  expect(ingest()).toBe(answers);
  expect(readFileSync(file)).toEqual(after);
  const warnings: Finding[] = [];
  const routed: Finding[] = [];
  expect(reviewActFindings(project, warnings, routed)).toEqual([]);
  expect(warnings.filter(finding => finding.code.startsWith('REVIEW_ANSWER_COMMENT'))).toEqual([]);
  expect(routed.map(finding => finding.path)).toEqual([`review_acts[${arr(project.review_acts).length - 2}].feedback_route.comments[0]`]);
  bonesEntry.feedback_route = { question: 'bones', comments: [] };
  expect(reviewActFindings(project).map(finding => finding.code)).toEqual(['REVIEW_FEEDBACK_ROUTE_INVALID']);
}, testTimeoutWithChild(30_000));

test('job acts asks for a working config only in the numbered chest comment command', () => {
  const root = '/synthetic project';
  const base = {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA, jobId: 'synthetic-job', actId: 'synthetic-act', kind: 'comments',
    at: '2026-11-01T00:00:00Z',
    value: { comments: [{ text: 'Move the synthetic landmark.' }], carriers: [{ kind: 'chest-landmarks' }] },
  };
  const [numbered] = pendingJobActs({}, [{ ...base, source: { selector: { kind: 'rig', version: 1 } } } as unknown as ActV3], root);
  const [current] = pendingJobActs({}, [{ ...base, source: { selector: { kind: 'current', output: 'rig' } } } as unknown as ActV3], root);
  const command = `rig-create comment --from-review synthetic-act ${shellWord(root)}`;
  expect(numbered?.args).toEqual(['comment', root, '--from-review', base.actId]);
  expect(numbered?.command).toBe(current?.command);
  expect(numbered?.runnable_command).toBe(`${command} --config '<project-relative editable copy of numbered rig registration.config_source matching its SHA-256 before edits>'`);
  expect(current?.runnable_command).toBe(command);
});

test('#1374 job acts summarizes ingested acts and keeps pending comments and commands', () => {
  const at = '2026-12-03T00:00:00.000Z';
  const ingested: IngestedJobAct[] = [{
    askId: 'recorded-ask', actId: 'recorded-act', kind: 'interview-picks',
    subject: 'question reference', at, recorded: 'interview.framing[reference].answer',
  }];
  const command = 'rig-create comment --from-review pending-act';
  const pending: PendingJobAct = {
    actId: 'pending-act', kind: 'comments', subject: 'record', at,
    value: { comments: [{ text: 'Keep the original frame.' }] }, args: ['comment', '--from-review', 'pending-act'], command,
  };
  expect(jobActsText({ acts: [], ingested, asked: 2 }))
    .toBe('job: no un-ingested acts; 1 already ingested for 2 current ask(s)');
  expect(jobActsText({ acts: [pending], ingested, asked: 2 })).toBe([
    `pending-act comments record at ${at}`, '  comment: Keep the original frame.', `  ${command}`,
    'job: 1 already ingested for 2 current ask(s)',
  ].join('\n'));
});

test('#1515 job acts JSON keeps both PNGs by default and omits only their bodies on request', () => {
  const text = 'The quoted prefix data:image/png;base64, is owner text.';
  const sha256 = 'a'.repeat(64);
  const nativeCrop = { path: `comment-crops/${sha256}.png`, sha256, width: 4, height: 4 };
  const crop = { width: 2, height: 2 };
  const comment = { text, anchor: { name: 'reference.png', nativeCrop } };
  const pending = { actId: 'pending-act', kind: 'comments', subject: 'record', at: '2026-12-03T00:00:00Z',
    args: ['comment', '--from-review', 'pending-act'], command: 'rig-create comment --from-review pending-act' } as const;
  const listing = (value: JsonObject) => ({ acts: [{ ...pending, args: [...pending.args], value: value as PendingJobAct['value'] }], asked: 0 });
  const metadataOnly = listing({ comments: [comment] });
  expect(jobActsJson(metadataOnly, true)).toBe(JSON.stringify(metadataOnly));

  const inlinePng = 'data:image/png;base64,iVBORw0KGgo=';
  const withImage = listing({ comments: [{ ...comment, anchor: {
    ...comment.anchor, crop: { ...crop, png: inlinePng }, nativeCrop: { ...nativeCrop, png: inlinePng },
  } }] });
  expect(jobActsJson(withImage)).toBe(JSON.stringify(withImage));
  expect(jobActsJson(withImage, true)).toBe(JSON.stringify(listing({ comments: [{
    ...comment, anchor: {
      ...comment.anchor, crop: { ...crop, png_omitted: true }, nativeCrop: { ...nativeCrop, png_omitted: true },
    },
  }] })));
});

test('merged record-mode host lists finalized picks and its printed writer command ingests them', async () => {
  const { root, view, value } = await openMotionQuestion();
  const act = await view.act('interview-picks', 'interview-picks', value);
  expect(act.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
  const before = snapshot(root); const listed = await cli(root, ['job', 'acts', root, '--json']); expectExit0(listed);
  expect(snapshot(root)).toEqual(before);
  const row = JSON.parse(listed.stdout).acts[0];
  expect(row).toMatchObject({ actId: act.actId, args: null, command: null, unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' } });
  const offered = nextProject(root).moves.filter(move => move.command?.includes('--question motion'));
  expect(offered).toHaveLength(1);
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });
  // #738: an empty pending list accounts for the act already ingested for the current ask.
  const after = JSON.parse((await cli(root, ['job', 'acts', root, '--json'])).stdout);
  expect(after.acts).toEqual([]);
  expect(after.asked).toBe(1);
  expect(after.ingested).toEqual([{ askId: expect.any(String), actId: act.actId, kind: 'interview-picks', question: 'motion',
    subject: 'question motion', at: act.at, recorded: 'interview.waypoints[motion].guide' }]);
  const text = await cli(root, ['job', 'acts', root]); expectExit0(text);
  expect(text.stdout).toBe('job: no un-ingested acts; 1 already ingested for 1 current ask(s)\n');
  const timeout = await cli(root, ['job', 'acts', root, '--wait', '--timeout-ms', '1']);
  expect(timeout.exit).toBe(3); expect(timeout.stderr).toContain('JOB_NEXT_TIMEOUT');
  expect(timeout.stderr).toContain('1 already ingested for 1 current ask(s)');
  expect(timeout.stderr).not.toContain(act.actId);
  // #738: next shows the guide as answered and offers no second publication of the question.
  const report = nextProject(root);
  expect(report.refusals.map(({ code, field }) => ({ code, path: field }))).toEqual([stalePlanStep('motion')]);
  expect(report.moves.filter(move => move.command?.includes('--question motion') || move.field === 'interview.waypoints[motion].pending_options')).toEqual([]);
  expect(report.answers!.find(answer => answer.question_id === 'motion')).toMatchObject({ field: 'interview.waypoints[motion].guide', at: act.at });
  expectExit0(await cli(root, ['plan', 'revise', 'motion', root, '--by', 'agent',
    '--reason', 'The motion definition still covers the recorded synthetic choices.']));
  expectExit0(await cli(root, ['interview', '--check', root]));
}, testTimeoutWithChild(30_000));

test('#737 a second --question preserves a finalized historical answer and publishes after ingest', async () => {
  const root = riggingInterviewRoot();
  const value = await registerQuestion(root, 'motion');
  await registerQuestion(root, 'bones');
  const opening = await open(root, ['--question', 'motion']);
  const { url } = opening;
  const initialView = await page(root, url, 0);
  // Re-opening the pending question itself is not a second ask.
  const same = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'motion']);
  expectExit0(same);
  expect(same.stdout.trimEnd().split('\n')).toContain(`job: option-set motion/pending-acts-motion already published (publication ${initialView.head.publicationId})`);
  const view = seedLegacyPicksPage(root);
  const before = snapshot(root);
  const act = await view.act('interview-picks', 'interview-picks', value);
  const unIngested = await cli(root,
    ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'bones'],
    UNINGESTED_BONES_OPEN_TIMEOUT_MS,
  );
  expect(unIngested.exit).toBe(1);
  expect(unIngested.stderr).toMatch(/^JOB_ASK_PENDING: /);
  expect(snapshot(root)).toEqual(before);
  const listed = await cli(root, ['job', 'acts', root, '--json', '--wait']); expectExit0(listed);
  const row = JSON.parse(listed.stdout).acts[0] as PendingJobAct;
  expect(row).toMatchObject({ actId: act.actId, kind: 'interview-picks', unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' } });
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });

  const next = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'bones']);
  expectExit0(next);
  const bonesView = await page(root, url, 0);
  expect(bonesView.asks).toEqual([]);
  expect(next.stdout.trimEnd().split('\n')).toContain(`job: option-set bones/pending-acts-bones published (publication ${bonesView.head.publicationId})`);
  const after = JSON.parse((await cli(root, ['job', 'acts', root, '--json'])).stdout) as { acts: PendingJobAct[]; asked: number };
  expect(after.acts).toEqual([]);
  expect(after.asked).toBe(0);
}, testTimeoutWithChild(60_000, UNINGESTED_BONES_OPEN_TIMEOUT_MS));

function ownerChatAnswerArgs(root: string, value: { questionId: string; selections: { itemId: Json; optionId: Json }[] }) {
  const binding = obj(collectItems(read(root), { collection: null }).find(item => item.id === value.questionId)!.record.pending_options);
  const words = join(root, `owner-words-${value.questionId}.txt`);
  writeFileSync(words, 'Synthetic owner chat words.\n');
  return ['interview-answer', value.questionId, root, '--set', String(binding.path), '--sha256', String(binding.sha256),
    '--by', 'user', '--owner-chat', words, '--said-at', new Date(testClock.now() - 500).toISOString(), '--relayed-by', 'synthetic-operator',
    ...value.selections.flatMap(row => ['--pick', `${String(row.itemId)}=${String(row.optionId)}`])];
}

test('#826 record-only writers preserve a finalized historical interview answer', async () => {
  const { root, view, value } = await openMotionQuestion();
  const path = 'inputs/synthetic-source.txt';
  writeFileSync(join(root, path), 'Synthetic source bytes.\n');
  const add = ['input', 'add', path, root, '--origin', 'synthetic source'];
  const answer = ownerChatAnswerArgs(root, value);
  const setPath = 'evidence/interview/pending-acts-motion.json';
  const writers = [
    add,
    ['interview-options', 'motion', root, '--file', setPath],
    ['interview-options', '--adopt', root],
    answer,
    ['interview-decision', 'motion', root, '--by', 'agent', '--reasoning-file', join(root, 'owner-words-motion.txt')],
  ];
  const projectFile = join(root, 'project.json');
  const before = readFileSync(projectFile);
  const beforeJob = snapshot(jobPrivateRoot(root));
  const refuses = async () => {
    const beforeHost = snapshot(jobHostStateRoot(root));
    for (const args of writers) {
      const result = await cli(root, args);
      expect(result.exit, `${args[0]} ${args[1]}: ${result.stderr}`).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toStartWith('rig-create: JOB_ASK_PENDING: ');
      expect(result.stderr).toContain('interview-picks motion/pending-acts-motion on option-set motion/pending-acts-motion');
      expect(readFileSync(projectFile)).toEqual(before);
      expect(snapshot(jobPrivateRoot(root))).toEqual(beforeJob);
      expect(snapshot(jobHostStateRoot(root))).toEqual(beforeHost);
    }
  };
  const act = await view.act('interview-picks', 'interview-picks', value);
  await refuses();
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });
  expect(arr(read(root).review_acts).at(-1)).toMatchObject({ kind: 'interview-picks', actId: act.actId });
  expectExit0(await cli(root, add));
  expect(arr(read(root).inputs)).toContainEqual(expect.objectContaining({ path }));
}, testTimeoutWithChild(60_000));

test('#833 draft and owner-language writers refuse until the finalized Review answer is ingested', async () => {
  const { root, view, value } = await openMotionQuestion([], project => {
    // This draft tests the owner-ask gate without an unrelated ledger report.
    project.fix_ledger = [];
  });
  const base = 'derived/drafts/pending-ask';
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict/derived/drafts/chain'), join(root, base), { recursive: true });
  const inputAdd = ['input', 'add', `${base}/config.json`, root, '--origin', 'synthetic pending-ask input'];
  const language = ['owner-language', 'set', 'ko', root];
  const projectFile = join(root, 'project.json');
  const before = readFileSync(projectFile);
  const beforeJob = snapshot(jobPrivateRoot(root));
  const refuses = async () => {
    const beforeHost = snapshot(jobHostStateRoot(root));
    for (const args of [inputAdd, language]) {
      const result = await cli(root, args);
      expect(result.exit, result.stderr).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toStartWith('rig-create: JOB_ASK_PENDING: ');
      expect(result.stderr).toContain('interview-picks motion/pending-acts-motion on option-set motion/pending-acts-motion');
      expect(result.stderr).toContain(`rig-create job acts ${shellWord(root)} to inspect the finalized acts`);
      expect(readFileSync(projectFile)).toEqual(before);
      expect(snapshot(jobPrivateRoot(root))).toEqual(beforeJob);
      expect(snapshot(jobHostStateRoot(root))).toEqual(beforeHost);
    }
  };
  const act = await view.act('interview-picks', 'interview-picks', value);
  await refuses();
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });
  expectExit0(await cli(root, language));
  expectExit0(await cli(root, inputAdd));
  const project = read(root);
  expect(obj(project.owner).language).toBe('ko');
  expect(arr(project.inputs)).toContainEqual(expect.objectContaining({ path: `${base}/config.json` }));
  expect(arr(project.review_acts).at(-1)).toMatchObject({ kind: 'interview-picks', actId: act.actId });
}, testTimeoutWithChild(60_000));

test.each(['matching', 'different'])('#737 a %s owner-chat answer can be written regardless of the retired ask binding', async binding => {
  const { root, value, view } = await openMotionQuestion();
  const [ask] = view.asks as unknown as PendingAskV3[];
  // Retain the ask for the classifier control and exercise the writers on the unbound record.
  expectExit0(await cli(root, ['job', 'close', root]));
  expect(readWriterBinding(root)).toBeNull();
  const source = 'inputs/unbound-source.txt';
  writeFileSync(join(root, source), 'Synthetic unbound source.\n');
  expectExit0(await cli(root, ['input', 'add', source, root, '--origin', 'synthetic source']));
  expect(arr(read(root).inputs)).toContainEqual(expect.objectContaining({ path: source }));
  if (binding === 'different') {
    const shown = JSON.parse(readFileSync(join(root, 'evidence/interview/pending-acts-motion.json'), 'utf8')) as JsonObject;
    shown.id = 'pending-acts-motion-chat'; shown.drafted_at = new Date(testClock.now() - 900).toISOString();
    const path = 'evidence/interview/pending-acts-motion-chat.json';
    writeFileSync(join(root, path), JSON.stringify(shown, null, 2) + '\n');
    expectExit0(await cli(root, ['interview-options', 'motion', root, '--file', path]));
  }
  expectExit0(await cli(root, ownerChatAnswerArgs(root, value)));
  const pending = pendingJobAsksForTarget(read(root), [ask!], [], root, { kind: 'record-only' });
  expect(pending).toEqual([]);
}, testTimeoutWithChild(60_000));

test('#558 next at the rigging interview groups the question loop and prints one batch ingest', async () => {
  const root = riggingInterviewRoot();
  for (const question of ['motion', 'bones']) await registerQuestion(root, question, { setupOnly: true });
  const { moves } = nextProject(root);
  const prompts = moves.filter(move => move.role === 'human' && move.command === null);
  expect(prompts.map(move => move.act)).toEqual([
    'ask the owner in chat for interview.waypoints[bones] (option set pending-acts-bones), then relay the answer with interview-answer --owner-chat',
    'ask the owner in chat for interview.waypoints[motion] (option set pending-acts-motion), then relay the answer with interview-answer --owner-chat',
  ]);
  expect(moves.filter(move => move.command?.includes('--owner-chat')).map(move => move.field)).toEqual([
    'interview.waypoints[bones].pending_options',
    'interview.waypoints[motion].pending_options',
  ]);
  const commands = moves.filter(move => move.role === 'agent' && move.command);
  const workflow = commands.filter(move => move.command!.startsWith('rig-create job ') || move.command!.includes('--from-review'));
  expect(workflow.map(move => move.command)).toEqual([
    `rig-create job open ${shellWord(root)} --questions --reviewer '<reviewer>' --role owner`,
  ]);
  expect(workflow[0]!.act).toContain('optional: publish the pending sets for bones, motion on one Review page');
}, testTimeoutWithChild(30_000));

test.each([
  { label: '--draft', selector: ['--draft', 'chain'], expected: /\njob: draft chain published \(publication [A-Za-z0-9][A-Za-z0-9._-]{0,127}\)\n/ },
  { label: '--rig', selector: ['--rig', '1'], expected: /\njob: rig v1 published \(publication [A-Za-z0-9][A-Za-z0-9._-]{0,127}\)\n/ },
])('#740 job open $label preserves a finalized historical interview answer before publishing', async ({ selector, expected }) => {
  testClock.set(Date.now());
  const root = copy('3-rig-review', project => {
    project.stage = 'rigging-interview';
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('rigging-interview'));
    for (const step of arr(obj(project.plan).steps).map(obj).filter(step => ['bones', 'meshes', 'constraints', 'motion'].includes(String(step.id)))) {
      step.status = 'pending'; delete step.status_history;
    }
  });
  const value = await registerQuestion(root, 'motion');
  const opening = await open(root, ['--question', 'motion']);
  await page(root, opening.url, 0);
  const view = seedLegacyPicksPage(root);
  const before = snapshot(root);
  const beforePrivate = snapshot(jobPrivateRoot(root));

  const act = await view.act('interview-picks', 'interview-picks', value);
  const beforeUnIngestedJobState = snapshot(jobHostStateRoot(root));
  const unIngested = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...selector]);
  expect(unIngested.exit).toBe(1);
  expect(unIngested.stderr).toMatch(/^JOB_ASK_PENDING: /);
  expect(snapshot(root)).toEqual(before);
  expect(snapshot(jobPrivateRoot(root))).toEqual(beforePrivate);
  expect(snapshot(jobHostStateRoot(root))).toEqual(beforeUnIngestedJobState);

  const listed = await cli(root, ['job', 'acts', root, '--json', '--wait']);
  expectExit0(listed);
  const row = JSON.parse(listed.stdout).acts[0] as PendingJobAct;
  expect(row).toMatchObject({ actId: act.actId, kind: 'interview-picks', unavailable: { code: 'SIGNOFF_FROM_REVIEW_REMOVED' } });
  seedStoredInterviewPicksAnswer(root, act, { now: testClock.now() });

  const published = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...selector]);
  expectExit0(published);
  expect(published.stdout).toMatch(expected);
}, testTimeoutWithChild(60_000));

test('#740 a retained unanswered draft ask yields to another draft, while its finalized verdict still holds the target', () => {
  const root = "synthetic project's root";
  const selector = { kind: 'draft', id: 'earlier' } as const;
  const target = { kind: 'draft', id: 'next' } as const;
  const ask = { askId: 'ask', publicationId: 'pub', status: 'pending',
    subject: { kind: 'parts-verdict', draftId: selector.id }, source: { selector },
  } as unknown as PendingAskV3;
  const act = { jobId: 'job', actId: 'act', askId: 'ask', publicationId: 'pub', kind: 'parts-verdict',
    source: { selector }, value: { verdict: 'approved', issues: [], words: WORDS }, at: '2026-11-01T00:00:00Z',
  } as unknown as ActV3;
  expect(pendingJobAsksForTarget({}, [ask], [], root, target)).toEqual([]);
  expect(pendingJobAsksForTarget({}, [ask], [act], root, target).map(row => row.label))
    .toEqual(['parts-verdict earlier on draft earlier']);
  expect(pendingJobAsksForTarget({ review_acts: [{ jobId: 'job', actId: 'act' }] }, [ask], [act], root, target)).toEqual([]);
});

test('#698 wait wakes on a finalized retained verdict and reuses the strict attach without timer re-listing', async () => {
  const root = copy('3-rig-review');
  const { host, url } = await openRetainedVerdict(root, 'rig');
  const view = await page(root, url, 1, 'review-verdict');
  const askId = String(view.asks.find(item => (item.subject as JsonObject).kind === 'review-verdict')!.askId);
  const value = { stage: 'rig-review', verdict: 'approved', words: WORDS };
  const capture = rigCapture(root, view, askId);
  const before = readFileSync(join(root, 'project.json'));
  const requests: { after: string | null; waitMs: number }[] = [];
  const entered = Promise.withResolvers<void>();
  const controller = new AbortController();
  const start = async (options: JobHostOptions): Promise<JobOwnerHost> => {
    expect(options.reuseOnly).toBeDefined();
    const attached = await startJobHost(options);
    return { ...attached, ports: { ...attached.ports, async handleJobApi(request) {
      const body = await request.clone().json() as { verb: string; after: string | null; waitMs: number };
      expect(body.verb).toBe('next');
      expect(request.headers.get('authorization')).toBe(`Bearer ${attached.session.hostCredentials().agent}`);
      requests.push({ after: body.after, waitMs: body.waitMs });
      if (body.waitMs > 0) entered.resolve();
      return attached.ports.handleJobApi(request);
    } } };
  };
  const waiting = listCreateJobActs(root, start, { timeoutMs: 5_000, signal: controller.signal });
  try {
    await Promise.race([entered.promise, waiting]);
    const beforeWait = requests.slice();
    expect(beforeWait.map(request => request.waitMs === 0)).toEqual([true, true, false]);
    expect(beforeWait[2]!.after).toBe(beforeWait[1]!.after);
    expect(beforeWait[2]!.after).not.toBeNull();

    const refused = await view.invalidCommentNonce();
    expect(obj(refused.error).code).toBe('JOB_DISPLAY_MISMATCH');
    await page(root, url, 1, 'review-verdict');
    await Bun.sleep(600);
    expect(requests).toEqual(beforeWait);

    const act = await view.retainedVerdict(host, value, capture);
    const result = await waiting;
    expect(result.acts).toHaveLength(1);
    expect(result.acts[0]).toMatchObject({ actId: act.actId, kind: 'review-verdict', args: null, command: null, unavailable: { code: 'NUMBERED_ACT_RETIRED' } });
    expect(requests.slice(beforeWait.length).map(request => request.waitMs)).toEqual([0, 0]);

    const pending = await cli(root, ['job', 'acts', '--wait', '--timeout-ms', '1', '--json']);
    expectExit0(pending);
    expect(JSON.parse(pending.stdout)).toEqual(result);
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  } finally {
    controller.abort();
    await waiting.catch(() => {});
    host.stop();
  }
}, testTimeoutWithChild(30_000));

test('#698 timeout options require a bounded integer and --wait', async () => {
  const root = copy('0b-plan-pending');
  for (const options of [
    ['--timeout-ms', '1'], ['--wait', '--timeout-ms'], ['--wait', '--timeout-ms', '0'],
    ['--wait', '--timeout-ms', '600001'], ['--wait', '--timeout-ms', '1.5'],
  ]) {
    const result = await cli(root, ['job', 'acts', ...options]);
    expect(result.exit).toBe(2);
    expect(result.stderr).toContain('JOB_BINDING_INVALID');
  }
}, testTimeoutWithChild(30_000));

test('#1374 job acts requires --json with --include-images', async () => {
  const root = copy('0b-plan-pending');
  const result = await cli(root, ['job', 'acts', '--include-images']);
  expect(result.exit).toBe(2);
  expect(result.stderr).toContain('JOB_BINDING_INVALID');
  expect(result.stderr).toContain('--include-images requires job acts --json');
});

test('#633 post composition Other leads to a cited scene through two Review picks', async () => {
  testClock.set(Date.now());
  const root = copy('4-direction-post', project => {
    // The chain seeds completion. Give this copy the full execution history to retain on replacement.
    const postAt = Date.parse(String(arr(project.advances).map(obj).find(move => move.stage === 'post')!.at));
    step(project, 'composition').status_history = [
      { from_status: 'pending', status: 'in-progress', by: 'agent', at: new Date(postAt + 1).toISOString(), checkpoint_required: false, signoff: null },
      { from_status: 'in-progress', status: 'done', by: 'agent', at: new Date(postAt + 2).toISOString(), checkpoint_required: false, signoff: null },
    ];
  });
  const completed = step(read(root), 'composition');
  expect(completed.status).toBe('done');
  const reopenWords = join(root, 'reopen.txt');
  writeFileSync(reopenWords, 'Choose the synthetic two-plate scene.');
  plantLegacyReopen(root, 'post-interview', { by: 'user', wordsFile: reopenWords });
  const reopened = read(root);
  expect(obj(arr(reopened.reopens).at(-1)).steps_before).toContainEqual({ id: 'composition', status: 'done' });
  expect(step(reopened, 'composition')).toEqual({ ...completed, status: 'pending' });
  registerChainBackground(root, testClock.now());
  const plate = readFileSync(join(import.meta.dir, '../templates/example-chain/inputs/background.png'));
  writeFileSync(join(root, 'background.png'), plate);
  writeFileSync(join(root, 'foreground.png'), Buffer.concat([plate, Buffer.from('\n')]));
  for (const path of ['background.png', 'foreground.png']) expectExit0(await cli(root, ['input', 'add', path, root, '--origin', 'synthetic scene candidate']));
  const project = read(root);
  const item = collectItems(project, { collection: null }).find(i => i.id === 'post_composition')!;
  const retained = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(retained.path)), 'utf8')) as JsonObject;
  set.id = 'scene-act-two-plates'; set.drafted_at = testClock.iso();
  set.context = optionContext(project, 'post-interview', testClock.now(), root);
  const model = JSON.parse(readFileSync(join(root, 'derived/review/v1/out/check/build/skeleton.model.json'), 'utf8')) as JsonObject;
  const option = obj((obj((set.asks as JsonObject[])[0]).options as JsonObject[])[0]);
  const background = { path: 'background.png', rect: model.stage! };
  option.fragment = { scene: { background } };
  const question = 'post_composition';
  const otherText = '배경과 앞쪽 레이어를 함께 보여 주세요.';
  const path = 'evidence/interview/scene-act-two-plates.json';
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  expectExit0(await cli(root, ['interview-options', question, root, '--file', path]));
  const opening = await open(root, ['--question', question]);
  const view = await page(root, opening.url, 0);
  expect(view.asks).toEqual([]);
  const otherFile = join(root, 'other-composition.txt');
  writeFileSync(otherFile, otherText);
  const wordsFile = join(root, 'owner-composition-words.txt');
  writeFileSync(wordsFile, `${otherText}\n`);
  testClock.set(testClock.now() + 1_000);
  expectExit0(await cli(root, [
    'interview-answer', question, root,
    '--set', path,
    '--sha256', jobHash(readFileSync(join(root, path))),
    '--by', 'synthetic-owner',
    '--owner-chat', wordsFile,
    '--said-at', new Date(testClock.now() - 500).toISOString(),
    '--relayed-by', 'synthetic-operator',
    '--pick', `${question}=other`,
    '--other', `${question}=${otherFile}`,
  ]));
  expectExit0(await cli(root, ['job', 'close', root]));
  expect(await opening.proc.exited).toBe(0);
  const composition = () => collectItems(read(root), { collection: null }).find(i => i.id === question)!;
  const otherAnswer = obj(composition().raw);
  expect(obj(arr(obj(otherAnswer.choice).picks)[0]).other_text).toBe(otherText);
  const sceneArgs = ['write', '--rig', '1', '--background', 'background.png', '--foreground', 'foreground.png', '--citations-file', 'citations.json', root];
  const writeCitations = (quote: unknown) => {
    const citation = { guide: question, asks: [question], quote };
    writeFileSync(join(root, 'citations.json'), JSON.stringify({ background: citation, foreground: citation }));
  };
  writeCitations(otherAnswer.verbatim);
  const before = readFileSync(join(root, 'project.json'));
  let sceneRefusal: unknown;
  try { seedRetainedScene(sceneArgs, testClock.now()); } catch (error) { sceneRefusal = error; }
  expect(sceneRefusal).toMatchObject({ code: 'SCENE_CHOICE_MISSING' });
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);

  const report = nextProject(root, testClock.now());
  const move = report.moves.find(move => move.field === composition().path && move.command?.includes('interview-options'))!;
  expect(move.act).toContain('use the recorded Other words to draft concrete scene options with fragment.scene');
  expect(nextCommand([root], testClock.now()).stdout).toContain('draft concrete scene options with fragment.scene');
  expect(move.act).not.toContain('--other-fragment');
  const followUpPath = 'evidence/interview/scene-act-follow-up.json';
  option.label = '배경과 앞쪽 레이어를 함께 보여 줘요.';
  option.effect = '두 레이어를 전체 화면에 맞춰요.';
  option.fragment = { scene: { background, foreground: { path: 'foreground.png', rect: model.stage! } } };
  set.id = 'scene-act-follow-up';
  writeFileSync(join(root, followUpPath), JSON.stringify(set, null, 2) + '\n');
  await executePrinted(root, move.command!.replace("'<option-set.json>'", quote(followUpPath)));
  const followUpReport = nextProject(root, testClock.now());
  expect(followUpReport.refusals.filter(row => row.code !== 'INTERVIEW_INCOMPLETE').map(row => row.code)).toEqual(['INTERVIEW_CHOICE_REQUIRED']);
  const chatMove = followUpReport.moves.find(row => row.command?.startsWith(`rig-create interview-answer ${question} `) && row.command.includes('--owner-chat'))!;
  expect(chatMove).toBeDefined();
  testClock.set(testClock.now() + 1_000);
  await executePrinted(root, chatMove.command!
    .replace("'<owner>'", "'synthetic-owner'")
    .replace("'<words file>'", quote(wordsFile))
    .replace("'<ISO date>'", quote(new Date(testClock.now() - 500).toISOString()))
    .replace("'<operator>'", "'synthetic-operator'")
    .replaceAll('<option-id>', 'keep'));
  const ingested = obj(composition().raw);
  expect(composition().record.history).toContainEqual(otherAnswer);
  expect(ingested.value).toEqual(option.fragment);
  const beforeReplacement = read(root);
  const previous = step(beforeReplacement, 'composition');
  expect(previous).toEqual({ ...completed, status: 'pending' });
  testClock.set(testClock.now() + 1_000);
  expect(nextProject(root, testClock.now()).refusals).toContainEqual(expect.objectContaining({
    code: 'PLAN_STEP_PREDATES_ANSWER', field: 'plan.steps[composition]',
  }));
  expectExit0(await cli(root, ['plan', 'remove', 'composition', root, '--by', 'agent']));
  const removedAt = testClock.iso();
  const does = 'Write the approved scene with a background and a foreground plate.';
  testClock.set(testClock.now() + 1_000);
  expectExit0(await cli(root, ['plan', 'add', 'composition', root, '--by', 'agent', '--phase', String(previous.phase),
    '--order', String(previous.order), '--does', does, '--produces', String(previous.produces),
    '--rests-on', arr(previous.rests_on).join(','), '--bar', String(previous.bar)]));
  const replaced = read(root);
  expect(obj(replaced.plan).replaced).toEqual([
    ...arr(obj(beforeReplacement.plan).replaced),
    { step: { ...completed, status: 'pending' }, sha256: stepHash(previous), action: 'removed', at: removedAt, by: 'agent' },
  ]);
  const replacement = step(replaced, 'composition');
  expect(replacement).toMatchObject({ does, status: 'pending', drafted_at: testClock.iso() });
  expect(replacement).not.toHaveProperty('checkpoint');
  expect(replacement.status_history).toBeUndefined();
  writeCitations(ingested.verbatim);
  expect(seedRetainedScene(sceneArgs, testClock.now()).exit).toBe(0);
  expect(obj((read(root).scenes as JsonObject[]).at(-1)).by).toBe('agent');
  expectExit0(await cli(root, ['interview', '--check', root]));
}, testTimeoutWithChild(30_000));


test.each([
  { checkpoint: '0a-interview-options', question: 'rig_type' },
  { checkpoint: '2-rigging-answers', question: 'bones' },
])('#507 head picks $checkpoint/$question execute printed host, acts and ingest', async ({ checkpoint, question }) => {
  receipt({ test: '#507 head picks', source: `checkpoint ${checkpoint}`, question });
  const root = copy(checkpoint);
  const project = read(root);
  const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
  const pending = obj(item.record.pending_options);
  const set = JSON.parse(readFileSync(join(root, String(pending.path)), 'utf8')) as JsonObject;
  const report = nextProject(root, testClock.now());
  expect(report.moves.some(move => move.command?.includes('--from-review') || move.command?.startsWith('rig-create job acts '))).toBe(false);
  const askMove = report.moves.find(move => move.role === 'human' && move.command === null && move.field.includes(`[${question}]`))!;
  expect(askMove.act).toContain(`ask the owner in chat for `);
  const chatMove = report.moves.find(move => move.command?.startsWith(`rig-create interview-answer ${question} `) && move.command.includes('--owner-chat'))!;
  const openMove = report.moves.find(move => move.command?.startsWith('rig-create job open ') && move.command.includes(`--question ${question}`))!;
  expect(chatMove).toBeDefined();
  expect(openMove).toBeDefined();

  const opening = await open(root, [], openMove.command!.replace("'<reviewer>'", "'synthetic-owner'"));
  const shown = await page(root, opening.url, 0);
  expect(shown.asks).toEqual([]);
  const wordsFile = join(root, `${question}-words.txt`);
  writeFileSync(wordsFile, WORDS);
  let answerCmd = chatMove.command!
    .replace("'<owner>'", "'synthetic-owner'")
    .replace("'<words file>'", quote(wordsFile))
    .replace("'<ISO date>'", quote(new Date(testClock.now() - 500).toISOString()))
    .replace("'<operator>'", "'synthetic-operator'");
  for (const ask of arr(set.asks).map(obj)) {
    const optionId = String(arr(ask.options).map(obj).find(option => option.kind === 'value')!.id);
    answerCmd = answerCmd.replace(quote(`${String(ask.id)}=<option-id>`), quote(`${String(ask.id)}=${optionId}`));
  }
  await executePrinted(root, answerCmd);
  expectExit0(await cli(root, ['job', 'close', root]));
  await opening.proc.exited;
  const answered = collectItems(read(root), { collection: null }).find(item => item.id === question)!;
  expect(answered.state.state).toBe('user');
}, testTimeoutWithChild(30_000));

function unsignedRiggingInterview(): string {
  return copy('3-rig-review', project => {
    project.stage = 'rigging-interview'; project.versions = [];
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('rigging-interview'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('rigging-interview'));
    for (const step of arr(obj(project.plan).steps).map(obj).filter(step => ['bones', 'meshes', 'constraints', 'motion'].includes(String(step.id)))) {
      step.status = 'pending'; delete step.status_history;
    }
  });
}

test('#711 relayed rigging-interview signoff and draft publication share the host with a retired ask', async () => {
  const root = unsignedRiggingInterview();
  const fixture = read(root);
  const bones = arr(obj(fixture.plan).steps).map(obj).find(step => step.id === 'bones')!;
  bones.checkpoint_proposed = true;
  obj(bones.checkpoint).value = true;
  write(root, fixture);

  // Seed a persisted legacy plan publication carrying a pending signoff ask, then start the live background host on it.
  const legacySubject = { kind: 'signoff' as const, stage: 'rigging-interview' as const };
  let planPublicationId = '';
  let legacyAskId = '';
  const seedHost = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, testClock.now(), options => startJobHost({
    ...options,
    readRecordPublished: ((request: RecordPublicationRequest) => {
      const context = readRecordPublished(request, testClock.now());
      return context.plan === null ? context : { ...context, subjects: [legacySubject] };
    }) as typeof readRecordPublished,
  }), true);
  try {
    enqueuePublication(root, readWriterBinding(root)!, { kind: 'plan' });
    await reconcileCreateJob(root, async entry => {
      const requestId = randomUUID();
      const reply = await agentCall(seedHost, {
        verb: 'publish',
        requestId,
        idempotencyKey: requestId,
        expectedGeneration: 0,
        result: { kind: 'plan' },
        freeze: { kind: 'producer-held', holdId: entry.id, record: { path: 'project.json', sha256: entry.recordHash } },
      });
      expect(reply.ok).toBe(true);
      const { publication, generation } = seedHost.session.status();
      planPublicationId = publication!.publicationId;
      acknowledgePublication(entry, planPublicationId, generation, requestId, [legacySubject]);
    });
    const session = seedHost.session as unknown as {
      jobId: string;
      store: { update(jobId: string, rev: null, fn: (row: { data: { generation: number; publications: Record<string, { retained: { source: unknown } }>; asks: Record<string, unknown> } }) => { data: unknown }): unknown };
      event(data: unknown, value: object): unknown;
    };
    session.store.update(session.jobId, null, ({ data }) => {
      data.generation++;
      legacyAskId = randomUUID();
      const ask = { askId: legacyAskId, publicationId: planPublicationId, subject: legacySubject, source: data.publications[planPublicationId]!.retained.source, status: 'pending' };
      data.asks[legacyAskId] = ask;
      session.event(data, { type: 'pending', ask });
      return { data };
    });
  } finally {
    seedHost.stop();
  }

  const opening = await open(root);
  const binding = readWriterBinding(root)!;
  const descriptor = join(binding.identity.stateDir, 'job-ui', `${binding.jobId}.json`);
  const pid = () => obj(JSON.parse(readFileSync(descriptor, 'utf8'))).pid;
  const originalPid = pid();
  expect(typeof originalPid).toBe('number');
  const signoff = read(root).signoffs;
  expect(arr(signoff).map(obj).some(row => row.stage === 'plan-approved')).toBe(true);
  const draft = { kind: 'draft', id: 'next' } as const;
  await expect(assertNoPendingJobAsk(root, draft)).resolves.toBe(planPublicationId);

  const words = join(root, 'signoff-words.txt');
  writeFileSync(words, WORDS);
  expectExit0(await cli(root, ['signoff', 'rigging-interview', root, '--by', 'synthetic-owner',
    '--owner-chat', words, '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']));
  const project = read(root);
  const lapsed = structuredClone(project);
  const approval = arr(lapsed.signoffs).map(obj).at(-1)!;
  const hashes = obj(approval.step_hashes);
  hashes[Object.keys(hashes)[0]!] = '0'.repeat(64);
  write(root, lapsed);
  try {
    await expect(assertNoPendingJobAsk(root, draft)).resolves.toBe(planPublicationId);
  } finally {
    write(root, project);
  }

  expectExit0(await cli(root, ['advance', 'rigging', root]));
  const base = 'derived/drafts/next';
  cpSync(join(root, 'derived/drafts/chain'), join(root, base), { recursive: true });
  const recorded = seedRetainedDraft(['next', root, '--config', `${base}/config.json`,
    '--from', `${base}/out`, '--parts', `${base}/input`, '--json']);
  expect(recorded.exit).toBe(0);
  const draftResult = JSON.parse(recorded.stdout) as { id: string };
  expect(draftResult.id).toBe('next');
  const intent = prepareDraftIntent(root, readFileSync(join(root, 'project.json')), 'next');
  expect(intent.intent).toBeNull();
  expect(intent.deferred).toContain('no owner ask is ready');
  expect(arr(read(root).drafts).map(obj)).toContainEqual(expect.objectContaining({ id: 'next' }));
  const openedDraft = await cli(root, ['job', 'open', root, '--draft', 'next', '--reviewer', 'synthetic-owner', '--role', 'owner']);
  expectExit0(openedDraft);
  const next = await page(root, opening.url, 0);
  expect(next.head.publicationId).not.toBe(planPublicationId);
  expect(next.asks).toEqual([]);
  expect(obj(next.head.source).selector).toEqual(draft);
  expect(readWriterBinding(root)).toEqual(binding);
  expect(pid()).toBe(originalPid);
  const db = new Database(join(binding.identity.stateDir, 'jobs.sqlite'), { readonly: true });
  try {
    const row = db.query<{ status: string }, [string, string]>(
      "SELECT value ->> '$.status' AS status FROM jobs, json_each(document, '$.asks') WHERE job_id = ? AND key = ?",
    ).get(binding.jobId, legacyAskId);
    expect(row?.status).toBe('superseded');
  } finally { db.close(); }
}, testTimeoutWithChild(30_000));

test('#502 all post-interview picks and plan signoff execute next host and exported-act ingest commands', async () => {
  testClock.set(Date.now());
  const root = copy('4-direction-post', project => {
    project.stage = 'post-interview';
    retainSignoffs(project, row => stageIndex(String(row.stage)) < stageIndex('post-interview'));
    project.advances = arr(project.advances).filter(row => stageIndex(String(obj(row).stage)) <= stageIndex('post-interview'));
    obj(project.plan).steps = arr(obj(project.plan).steps).filter(step => obj(step).id !== 'composition');
    for (const step of arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'post')) {
      step.status = 'pending'; delete step.status_history;
    }
  });
  registerChainBackground(root, testClock.now());
  for (const [question, step] of [['camera_depth', 'camera'], ['post_timing', 'timing'], ['post_composition', null]] as const) {
    const project = read(root);
    const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
    const binding = obj(obj(obj(item.raw).choice).set);
    const set = JSON.parse(readFileSync(join(root, String(binding.path)), 'utf8')) as JsonObject;
    set.id = `next-${question}`; set.drafted_at = testClock.iso();
    set.context = optionContext(project, 'post-interview', testClock.now(), root);
    item.record.guide = null; write(root, project);
    const path = `evidence/interview/next-${question}.json`;
    writeFileSync(join(root, path), JSON.stringify(set));
    expectExit0(await cli(root, ['interview-options', question, root, '--file', path]));
    const questionReport = nextProject(root, testClock.now());
    expect(questionReport.moves.some(move => move.command?.includes('--from-review'))).toBe(false);
    const chatMove = questionReport.moves.find(move => move.command?.startsWith(`rig-create interview-answer ${question} `) && move.command.includes('--owner-chat'))!;
    expect(chatMove).toBeDefined();
    const wordsFile = join(root, `${question}-words.txt`);
    writeFileSync(wordsFile, WORDS);
    let answerCmd = chatMove.command!
      .replace("'<owner>'", "'synthetic-owner'")
      .replace("'<words file>'", quote(wordsFile))
      .replace("'<ISO date>'", quote(testClock.iso()))
      .replace("'<operator>'", "'synthetic-operator'");
    for (const ask of arr(set.asks).map(obj)) {
      const optionId = String(arr(ask.options).map(obj).find(option => option.kind === 'value')!.id);
      answerCmd = answerCmd.replace(quote(`${String(ask.id)}=<option-id>`), quote(`${String(ask.id)}=${optionId}`));
    }
    testClock.set(testClock.now() + 1_000);
    await executePrinted(root, answerCmd);
    if (step !== null) expectExit0(await cli(root, ['plan', 'revise', step, root, '--by', 'agent',
      '--reason', `The ${step} definition still fits the recorded synthetic choice.`]));
  }
  const composition = nextProject(root, testClock.now()).moves.find(move => move.command?.startsWith('rig-create plan add composition'))!;
  expect(composition.command).toContain('--rests-on post_composition');
  await executePrinted(root, composition.command!.replace("'<work>'", "'Write the approved composition scene'")
    .replace("'<result>'", "'A cited scene document'").replace("'<acceptance bar>'", "'Roles and rects match the approved choice'"));
  const signReport = nextProject(root, testClock.now());
  expect(signReport.moves.some(m => m.command?.includes('--plan'))).toBe(false);
  const postWords = join(root, 'post-approval.txt');
  writeFileSync(postWords, WORDS);
  const postChatMove = signReport.moves.find(m => m.command?.includes('signoff post-interview') && m.command.includes('--owner-chat'))!;
  expect(postChatMove).toBeDefined();
  expectExit0(await cli(root, ['signoff', 'post-interview', root, '--by', 'synthetic-owner',
    '--owner-chat', postWords, '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']));
  expect(arr(read(root).signoffs).map(obj).some(row => row.stage === 'post-interview')).toBe(true);
  // Measured 19.3 s green in CI (#994); 60 s gives ~3x headroom on slow runners.
}, testTimeoutWithChild(60_000));

test('#502 direction signoff writer is retired and a retained signoff still supports acceptance', async () => {
  testClock.set(Date.now());
  const root = copy('example-chain', project => {
    project.stage = 'direction-review';
    retainSignoffs(project, row => row.stage !== 'direction-review');
    project.advances = arr(project.advances).filter(row => obj(row).stage !== 'accepted');
  });
  const before = nextProject(root, testClock.now());
  expect(before.moves.filter(move => move.command?.includes('--plan'))).toEqual([]);
  expect(before.moves).toContainEqual(expect.objectContaining({
    field: 'versions', command: null, act: expect.stringContaining('Numbered scenes and posts are read-only.'),
  }));
  expect(before.moves.some(move => move.awaits === 'signoffs[stage=direction-review]'
    || move.command?.includes('signoff direction-review'))).toBe(false);
  const directionWords = join(root, 'direction-approval.txt');
  writeFileSync(directionWords, WORDS);
  const removed = await cli(root, ['signoff', 'direction-review', root, '--by', 'synthetic-owner',
    '--owner-chat', directionWords, '--said-at', testClock.iso(), '--relayed-by', 'synthetic-operator']);
  expect(removed.exit).toBe(2);
  expect(removed.stderr).toContain('NUMBERED_WRITER_REMOVED:');
  const signature = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/historical-review/main/direction-review-v2.json'), 'utf8')) as JsonObject;
  const project = read(root);
  project.signoffs = [...arr(project.signoffs), signature];
  write(root, project);
  const advance = nextProject(root, testClock.now()).moves.find(move => move.command?.startsWith('rig-create advance accepted'))!;
  await executePrinted(root, advance.command!);
  expect(nextProject(root, testClock.now()).accepted).toBe(true);
}, testTimeoutWithChild(30_000));

test('#556 job close refuses un-ingested acts byte-identically, closes after ingest, and records discarded acts with a reason', async () => {
  testClock.set(EXAMPLE_NOW);
  const root = copy('0a-interview-options');
  const pickValue = {
    questionId: 'rig_type',
    selections: [{ itemId: 'rig_type', optionId: 'keep', otherText: null }],
    note: WORDS,
  };

  // 1. A job with no acts closes as before and leaves project.json byte-identical.
  const emptyOpen = await open(root, ['--question', 'rig_type']);
  const emptyBefore = readFileSync(join(root, 'project.json'));
  const emptyClose = await cli(root, ['job', 'close', root]);
  expectExit0(emptyClose);
  expect(emptyClose.stdout.trim()).toBe('job: closed');
  await emptyOpen.proc.exited;
  expect(readWriterBinding(root)).toBeNull();
  expect(readFileSync(join(root, 'project.json'))).toEqual(emptyBefore);

  // 2. An un-ingested finalized act refuses with JOB_ACTS_PENDING, names the act id and ingest command,
  // and leaves both the binding and project.json byte-identical; after ingest, close succeeds.
  const firstOpen = await open(root, ['--question', 'rig_type']);
  await page(root, firstOpen.url, 0);
  const firstView = seedLegacyPicksPage(root);
  const firstAct = await firstView.act('interview-picks', 'interview-picks', pickValue);
  const bindingPath = join(root, JOB_BINDING_FILE);
  const beforeBindingBytes = readFileSync(bindingPath);
  const beforeProjectBytes = readFileSync(join(root, 'project.json'));

  const refusedClose = await cli(root, ['job', 'close', root]);
  expect(refusedClose.exit).toBe(1);
  expect(refusedClose.stderr).toStartWith('JOB_ACTS_PENDING: ');
  expect(refusedClose.stderr).toContain(String(firstAct.actId));
  const [pending] = pendingJobActs(read(root), [firstAct as unknown as ActV3], root);
  expect(pending!.command).toBeNull();
  expect(pending!.unavailable?.code).toBe('SIGNOFF_FROM_REVIEW_REMOVED');
  expect(refusedClose.stderr).toContain(pending!.unavailable!.message);
  expect(readFileSync(bindingPath)).toEqual(beforeBindingBytes);
  expect(readFileSync(join(root, 'project.json'))).toEqual(beforeProjectBytes);

  seedStoredInterviewPicks(root, firstAct, { now: testClock.now(), checkProjectHash: true });
  const afterIngestClose = await cli(root, ['job', 'close', root]);
  expectExit0(afterIngestClose);
  expect(afterIngestClose.stdout.trim()).toBe('job: closed');
  await firstOpen.proc.exited;
  expect(readWriterBinding(root)).toBeNull();

  // 3. --discard-acts validates the reason and record through the check validator, records the dropped act ids, and closes.
  const discardRoot = copy('0a-interview-options');
  const secondOpen = await open(discardRoot, ['--question', 'rig_type']);
  await page(discardRoot, secondOpen.url, 0);
  const secondView = seedLegacyPicksPage(discardRoot);
  const droppedAct = await secondView.act('interview-picks', 'interview-picks', pickValue);
  const discardBindingPath = join(discardRoot, JOB_BINDING_FILE);
  const discardBeforeBinding = readFileSync(discardBindingPath);
  const discardBeforeProject = readFileSync(join(discardRoot, 'project.json'));

  const discardCommand = ['job', 'close', discardRoot, '--discard-acts'];
  const missingReason = await cli(discardRoot, [...discardCommand, '--by', 'agent']);
  expect(missingReason.exit).toBe(2);
  expect(missingReason.stderr).toContain('JOB_BINDING_INVALID:');
  expect(readFileSync(discardBindingPath)).toEqual(discardBeforeBinding);
  expect(readFileSync(join(discardRoot, 'project.json'))).toEqual(discardBeforeProject);

  // If the validator refuses review_acts, close refuses before writing project.json or tearing down the binding.
  const duplicateSeed = read(discardRoot);
  duplicateSeed.review_acts = [
    { schema: 'rig-create/review-act@1', kind: 'discarded', jobId: droppedAct.jobId, actId: 'dup-act', at: '2026-11-18T23:59:59Z', reason: 'first' },
    { schema: 'rig-create/review-act@1', kind: 'discarded', jobId: droppedAct.jobId, actId: 'dup-act', at: '2026-11-18T23:59:59Z', reason: 'second' },
  ];
  const legacy = { ...duplicateSeed, review_acts: arr(duplicateSeed.review_acts).slice(0, 1) };
  const legacyResult = checkProject(discardRoot, legacy, { now: testClock.now(), readOnly: true });
  expect(legacyResult.warnings.map(f => f.code)).toContain('REVIEW_ACT_DISCARD_ACTOR_LEGACY');
  expect(legacyResult.refusals.map(f => f.code)).not.toContain('REVIEW_ACT_LEDGER_INVALID');
  obj(arr(legacy.review_acts)[0]).at = '2026-11-19T00:00:00Z';
  expect(checkProject(discardRoot, legacy, { now: testClock.now(), readOnly: true }).refusals.map(f => f.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
  obj(arr(legacy.review_acts)[0]).at = '2026-11-18T23:59:59Z';
  write(discardRoot, duplicateSeed);
  const invalidBeforeProject = readFileSync(join(discardRoot, 'project.json'));
  const refusedValidatorClose = await cli(discardRoot, [...discardCommand, 'Superseded by updated plan', '--by', 'agent']);
  expect(refusedValidatorClose.exit).toBe(1);
  expect(refusedValidatorClose.stderr).toStartWith('REVIEW_ACT_REPLAY_CONFLICT: ');
  expect(readFileSync(discardBindingPath)).toEqual(discardBeforeBinding);
  expect(readFileSync(join(discardRoot, 'project.json'))).toEqual(invalidBeforeProject);
  writeFileSync(join(discardRoot, 'project.json'), discardBeforeProject);

  const wordsFile = join(discardRoot, 'discard-words.txt');
  writeFileSync(wordsFile, WORDS);
  const saidAt = new Date(testClock.now() - 1000).toISOString();
  const relay = ['--owner-chat', wordsFile, '--said-at', saidAt, '--relayed-by', 'synthetic-operator'];
  const invalidRelay = await cli(discardRoot, [...discardCommand, '--by', 'agent', ...relay]);
  expect(invalidRelay.exit).toBe(1);
  expect(invalidRelay.stderr).toStartWith('OWNER_CHAT_INVALID: ');
  expect(readFileSync(discardBindingPath)).toEqual(discardBeforeBinding);
  expect(readFileSync(join(discardRoot, 'project.json'))).toEqual(discardBeforeProject);
  const discardedClose = await cli(discardRoot, [...discardCommand, '--by', 'synthetic-owner', ...relay]);
  expectExit0(discardedClose);
  expect(discardedClose.stdout.trim()).toBe('job: closed');
  await secondOpen.proc.exited;
  expect(readWriterBinding(discardRoot)).toBeNull();

  const recorded = read(discardRoot);
  expect(arr(recorded.review_acts)).toContainEqual({
    schema: 'rig-create/review-act@1',
    kind: 'discarded',
    jobId: droppedAct.jobId,
    actId: droppedAct.actId,
    at: expect.any(String),
    by: 'synthetic-owner',
    owner_words: WORDS,
    said_at: saidAt,
    relayed_by: 'synthetic-operator',
    source: 'owner chat, relayed',
  });
  expect(pendingJobActs(recorded, [droppedAct as unknown as ActV3], discardRoot)).toEqual([]);
  const reask = nextProject(discardRoot, testClock.now());
  expect(reask.refusals.filter(r => r.code === 'REVIEW_ACT_LEDGER_INVALID')).toEqual([]);
  expect(reask.moves).toContainEqual(expect.objectContaining({ role: 'agent', command: expect.stringContaining('job open') }));
  expect(reask.moves).toContainEqual(expect.objectContaining({
    role: 'human',
    command: null,
    act: expect.stringContaining('ask the owner in chat for interview.framing[rig_type]'),
  }));
  expect(reask.moves).toContainEqual(expect.objectContaining({
    role: 'human',
    command: expect.stringContaining('--owner-chat'),
  }));

  const thirdOpen = await open(discardRoot, ['--question', 'rig_type']);
  await page(discardRoot, thirdOpen.url, 0);
  const thirdView = seedLegacyPicksPage(discardRoot);
  const freshAct = await thirdView.act('interview-picks', 'interview-picks', pickValue);
  expect(freshAct.jobId).not.toBe(droppedAct.jobId);
  const beforeReplay = readFileSync(join(discardRoot, 'project.json'));
  const beforeReplayBinding = readFileSync(discardBindingPath);
  const replay = await cli(discardRoot, ['interview-answer', 'rig_type', discardRoot, '--from-review', String(droppedAct.actId)]);
  expect(replay.exit).toBe(2);
  expect(replay.stderr).toStartWith('rig-create: SIGNOFF_FROM_REVIEW_REMOVED: ');
  expect(() => reviewActTransport(discardRoot, String(droppedAct.actId))).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_DISCARDED' }));
  expect(readFileSync(join(discardRoot, 'project.json'))).toEqual(beforeReplay);
  expect(readFileSync(discardBindingPath)).toEqual(beforeReplayBinding);
  expectExit0(await cli(discardRoot, [...discardCommand, 'Synthetic agent reason', '--by', 'agent']));
  expect(arr(read(discardRoot).review_acts)).toContainEqual(expect.objectContaining({
    jobId: freshAct.jobId, actId: freshAct.actId, by: 'agent', reason: 'Synthetic agent reason',
  }));
  await thirdOpen.proc.exited;
}, testTimeoutWithChild(30_000));

test('#1136 job acts --json --include-images preserves a direction pin anchor as Review wrote it', async () => {
  testClock.set(Date.parse('2026-11-08T00:00:00Z'));
  const root = copy('example-chain', project => {
    project.stage = 'direction-review';
    retainSignoffs(project, row => row.stage !== 'direction-review');
    project.advances = arr(project.advances).filter(row => obj(row).stage !== 'accepted');
    arr(project.versions).map(obj).find(version => version.n === 2)!.verdicts = [];
  });
  const { host, url } = await openRetainedVerdict(root, 'post');
  try {
    const view = await page(root, url, 1, 'review-verdict');
    const source = obj(view.head.source);
    const target = String(obj(source.package ?? {}).id ?? 'synthetic-post');
    const comments = [directionPin(String(source.sourceHash), String(obj(source.model).sha256), 1.25, 'Hold the lantern here.', target),
      { text: 'Overall direction note.' }];
    const act = await view.retainedVerdict(host, { stage: 'direction-review', verdict: 'approved', comments });
    expect(act.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
    expect(obj(act.value).comments).toEqual(comments);
    const anchor = obj(arr(obj(act.value).comments)[0]).anchor as JsonObject;
    const pin = obj(obj(anchor.context).comment);
    expect([anchor.frameStart, anchor.frameEnd, pin.frame, pin.time, pin.timeBasis, pin.screen, pin.world]).toEqual(
      [null, null, null, 1.25, TIME_ONLY_BASIS, { x: 40, y: 30, width: 0, height: 0 }, { x: 4, y: 19, width: 0, height: 0 }]);

    const before = readFileSync(join(root, 'project.json'));
    const listed = await cli(root, ['job', 'acts', root, '--json', '--include-images']);
    expectExit0(listed);
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    const row = (JSON.parse(listed.stdout) as { acts: PendingJobAct[] }).acts.find(item => item.actId === act.actId)!;
    expect(JSON.stringify(row.value)).toBe(JSON.stringify(act.value));

    expect(row).toMatchObject({ args: null, command: null, unavailable: { code: 'NUMBERED_ACT_RETIRED' } });
    expect(obj(arr(obj(row.value as unknown as JsonObject).comments)[0]).anchor).toEqual(anchor);
  } finally { host.stop(); }
}, testTimeoutWithChild(30_000));
