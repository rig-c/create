import { expect } from 'bun:test';
import { appendFileSync, existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems, type CheckReport } from '../src/check.ts';
import { loadedPartsIdentity } from '../src/job-publication.ts';
import reviewPackage from '@rig-c/review/package.json';
import corePackage from '@rig-c/core/package.json';
import { optionContext } from '../src/choices.ts';
import { jobHash, jobHostStateRoot, jobPrivateRoot, readWriterBinding, type AcknowledgedPublication } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { fixture, retainSignoffs, obj, arr } from './fixtures.ts';
import { retainedPlanRequest } from './retained-plan-runtime.ts';
import { stageIndex } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';

/** Public CLI -> authenticated Review HTTP API -> CLI ingest, using synthetic records only. */
export const CLI = join(import.meta.dir, '../src/cli.ts');
export const roots: string[] = [];
export const receipt = (value: object) => { if (process.env.RECORD_JOB_RECEIPT) appendFileSync(process.env.RECORD_JOB_RECEIPT, JSON.stringify(value) + '\n'); };
export const bytes = (root: string) => readFileSync(join(root, 'project.json'));
const clean = (value: string, root: string) => value.replaceAll(root, '<synthetic>').replace(/http:\/\/127\.0\.0\.1:\d+[^\s]*/g, '<owner-url>');
const opened: { proc: Bun.Subprocess; root: string; finished: Promise<[number, string, string]>; serving: boolean }[] = [];
export async function cleanupJobs() {
  for (const { proc, root, finished, serving } of opened.splice(0)) {
    if (serving && existsSync(root) && readWriterBinding(root)) await cli(root, ['job', 'close', root]);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM');
    const [exit] = await finished;
    receipt({ command: ['foreground host', 'exit'], exit });
  }
  for (const root of roots.splice(0)) {
    if (existsSync(root)) {
      rmSync(jobPrivateRoot(root), { recursive: true, force: true });
      rmSync(jobHostStateRoot(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  }
}

export const WORDS = '  Synthetic page words.\n';
export const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8'));

function jobRequest(root: string, args: string[] | 'retained-plan') {
  if (args === 'retained-plan') {
    return { ...retainedPlanRequest(root, 'synthetic-owner', Date.now()), command: ['bun', 'src/job-runtime.ts', 'open', 'plan=true'] };
  }
  return { cmd: [process.execPath, ...jobRuntimeExecArgv(), CLI, ...args], command: ['bun', 'src/cli.ts', ...args.map(arg => clean(arg, root))] };
}

export async function cli(root: string, args: string[] | 'retained-plan'): Promise<{ stdout: string; stderr: string; exit: number }> {
  const before = jobHash(bytes(root));
  const { command, ...request } = jobRequest(root, args);
  const child = Bun.spawn({ ...request, cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  receipt({ command, exit, before, after: jobHash(bytes(root)), stdout: clean(stdout, root), stderr: clean(stderr, root) });
  return { stdout, stderr, exit };
}

async function drainOutput(stream: ReadableStream<Uint8Array>, observe: (text: string) => void): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let output = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      output += decoder.decode(chunk.value, { stream: true });
      observe(output);
    }
    return output + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/** Wait for the publication URL and summary or a startup failure. */
export async function open(root: string, options: string[] | 'retained-plan' = []): Promise<{ url: URL; lines: string[] }> {
  const before = jobHash(bytes(root));
  const previousListener = readWriterBinding(root)?.listenerIncarnation;
  const { command, ...request } = jobRequest(root, options === 'retained-plan'
    ? options
    : ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...options]);
  const proc = Bun.spawn({ ...request, cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const urlLine = /^http:\/\/[^\n]+\n/;
  const hasSummary = (text: string) => urlLine.test(text) && /\njob: .*\n$/.test(text);
  const namedRefusal = /^(?:rig-create: )?[A-Z][A-Z0-9_]*: .*\n/m;
  const urlWritten = Promise.withResolvers<boolean>();
  const startup = Promise.withResolvers<'published' | 'refused'>();
  let summary = '';
  const stdout = drainOutput(proc.stdout, text => {
    if (urlLine.test(text)) urlWritten.resolve(true);
    if (hasSummary(text)) {
      summary = text;
      startup.resolve('published');
    }
  }).finally(() => urlWritten.resolve(false));
  const stderr = drainOutput(proc.stderr, text => {
    if (namedRefusal.test(text)) startup.resolve('refused');
  });
  const finished = Promise.all([proc.exited, stdout, stderr]);
  const child = { proc, root, finished, serving: false };
  opened.push(child);

  const ownsListener = () => {
    const listener = readWriterBinding(root)?.listenerIncarnation;
    return listener !== undefined && listener !== previousListener;
  };
  const event = await Promise.race([startup.promise, finished.then(() => 'exited' as const)]);
  // The runtime installs its SIGTERM handler before writing the URL. A reused listener's
  // CLI exits by itself, preserving the exit code it already set.
  if (event === 'refused' && await urlWritten.promise && ownsListener()
    && proc.exitCode === null && proc.signalCode === null) {
    proc.kill('SIGTERM');
  }
  if (event === 'published' && ownsListener() && proc.exitCode === null && proc.signalCode === null) {
    child.serving = true;
  } else {
    const [exit, output, errors] = await finished;
    if (exit !== 0 || namedRefusal.test(errors) || !hasSummary(output)) {
      const stderr = clean(errors, root);
      receipt({ command, exit, before, after: jobHash(bytes(root)), stderr });
      throw new Error(`job open exited ${exit} before successful startup\n${stderr.trimEnd()}`);
    }
    summary = output;
  }
  const [url, ...lines] = summary.trim().split('\n');
  receipt({ command, serving: true, before, after: jobHash(bytes(root)), lines });
  return { url: new URL(url!), lines };
}

/** Read the publication and its declared asks without acknowledging a display or submitting an act. */
export async function publication(root: string, url: URL, expectedAsks = 2) {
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
  const events: JsonObject[] = [];
  const pending = () => {
    const head = events.filter(event => event.type === 'published').at(-1)?.publication as JsonObject | undefined;
    return { head, asks: events.filter(event => event.type === 'pending' && (event.ask as JsonObject).publicationId === head?.publicationId).map(event => event.ask as JsonObject) };
  };
  // Reconnect replays history. Ask counts on an older head do not establish the current page.
  const ready = () => pending().head?.publicationId === expectedPublication.publicationId
    && pending().asks.length >= expectedAsks;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  abort.signal.addEventListener('abort', () => {
    // Cancel a pending read as well as the request, even after headers arrived.
    void reader?.cancel().catch(() => { /* The fetch abort may already have errored the body. */ });
  }, { once: true });
  const timer = setTimeout(() => abort.abort(new Error('Timed out after 10s waiting for the job publication and its asks')), 10_000);
  try {
    const response = await fetch(base + 'events', { headers, signal: abort.signal });
    if (!response.ok || !response.body) throw new Error(`job events did not return a stream (HTTP ${response.status})`);
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = '';
    while (!ready()) {
      const next = await reader.read();
      if (next.done) break;
      buffered += decoder.decode(next.value, { stream: true });
      let newline: number;
      while ((newline = buffered.indexOf('\n')) >= 0) {
        events.push(JSON.parse(buffered.slice(0, newline)));
        buffered = buffered.slice(newline + 1);
        // Inspect each event so this regression also covers one-event transport chunks.
        if (ready()) break;
      }
    }
    abort.signal.throwIfAborted();
  } catch (error) {
    abort.signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    abort.abort();
    reader?.releaseLock();
  }
  const { head, asks } = pending();
  expect(head?.publicationId).toBe(expectedPublication.publicationId);
  expect(asks.length).toBeGreaterThanOrEqual(expectedAsks);
  receipt({ publication: head, asks });
  return { head: head!, asks, events, base, headers };
}

export function synthetic(stage: string, legacy = false, ownerLanguage?: string): string {
  const template = legacy ? 'legacy-example-project.json' : 'example-numbered/example-project.json';
  const root = realpathSync(fixture(project => {
    project.stage = stage;
    if (ownerLanguage !== undefined) project.owner = { language: ownerLanguage };
    retainSignoffs(project, signature => stageIndex(String(obj(signature).stage)) < stageIndex(stage)
      || (stage === 'parts-review' && signature.stage === 'parts-review'));
    project.advances = arr(project.advances).filter(value => stageIndex(String(obj(value).stage)) <= stageIndex(stage));
    if (stage !== 'post-interview') {
      project.versions = []; project.scenes = []; delete project.direction_contract;
      for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
    } else {
      project.versions = arr(project.versions).filter(value => obj(value).kind === 'rig');
      delete project.direction_contract;
    }
    for (const step of arr(obj(project.plan).steps).map(obj)) {
      if (stage === 'parts') step.status = step.id === 'assemble' ? 'at-checkpoint' : step.id === 'seethrough' ? 'done' : 'pending';
      else if (stage === 'post-interview' ? step.phase === 'post' : !['seethrough', 'assemble'].includes(String(step.id))) step.status = 'pending';
    }
    if (stage === 'parts') for (const item of arr(obj(project.interview).waypoints).map(obj)) {
      if (['bones', 'meshes', 'constraints', 'turn', 'motion'].includes(String(item.id))) item.guide = null;
    }
  }, template));
  roots.push(root);
  receipt({ seed: `fixture(${template}), synthetic stage prefix only; no pilot`, stage, parts: loadedPartsIdentity(root, 'project'), review: reviewPackage.version, core: corePackage.version, bun: Bun.version, record: jobHash(bytes(root)) });
  return root;
}

export async function checked(root: string) {
  const result = await cli(root, ['interview', '--check', root]);
  expect(result.exit, result.stderr + result.stdout).toBe(0);
}

export async function reviseAfterAnswer(root: string, step: string, reason: string) {
  const before = bytes(root);
  const stale = await cli(root, ['interview', '--check', root, '--json']);
  expect({ exit: stale.exit, stderr: stale.stderr }).toEqual({ exit: 1, stderr: '' });
  const { refusals } = JSON.parse(stale.stdout) as CheckReport;
  expect(refusals.map(({ code, path }) => [code, path])).toEqual([['PLAN_STEP_PREDATES_ANSWER', `plan.steps[${step}]`]]);
  expect(bytes(root)).toEqual(before);
  const revised = await cli(root, ['plan', 'revise', step, root, '--by', 'agent', '--reason', reason]);
  expect(revised.exit, revised.stderr).toBe(0);
}

export async function unchanged(root: string, args: string[] | 'retained-plan', code: string, remedy: RegExp[] = [], excluded: string[] = []) {
  const before = readFileSync(join(root, 'project.json'));
  for (let n = 0; n < 2; n++) {
    const result = await cli(root, args);
    expect(result.exit).not.toBe(0);
    expect(result.stderr).toContain(code);
    for (const token of remedy) expect(result.stderr).toMatch(token);
    for (const token of excluded) expect(result.stderr).not.toContain(token);
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  }
}

export function stampOptionSet(root: string, project: JsonObject, set: JsonObject) {
  // Draft just after the fixture evidence the set can bind, independently of the CLI clock.
  const contextRecords = [...arr(project.inputs), ...arr(project.signoffs), ...arr(project.scenes ?? [])];
  const times = contextRecords.map(record => Date.parse(String(obj(record).at))).filter(Number.isFinite);
  const draftedAt = Math.max(...times) + 1;
  set.drafted_at = new Date(draftedAt).toISOString();
  set.context = optionContext(project, String(set.stage), draftedAt, root);
}

export async function registerReask(root: string, question: string, id: string, customize?: (set: JsonObject) => void): Promise<JsonObject> {
  const project = read(root);
  const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
  const old = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(old.path)), 'utf8')) as JsonObject;
  set.id = id;
  stampOptionSet(root, project, set);
  customize?.(set);
  const path = `evidence/interview/${id}.json`;
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  const registered = await cli(root, ['interview-options', question, root, '--file', path]);
  expect(registered.exit, registered.stderr).toBe(0);
  return set;
}
