import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { startJobHost } from '@rig-c/review/job-host';
import { checkProject as rawCheckProject } from '../src/check.ts';
import { agentCall } from '../src/job-acts.ts';
import { openCreateJob } from '../src/job-host.ts';
import { acknowledgePublication, enqueuePublication, jobHash, jobPrivateRoot, readWriterBinding, reconcilePublication, type AcknowledgedPublication } from '../src/job-outbox.ts';
import { prepareDraftManifest, prepareLiveManifest, publicationSelector, readPublished } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { clockedCli } from './helpers.ts';
import { copyWithRunningPins } from './copied-create-pin.ts';
import { EXAMPLE_REOPEN_AT } from '../scripts/example-time.ts';
import { seedHistoricalVerdictAct, seedHistoricalPendingAsk } from './historical-review-fixture.ts';

export const WORDS = '  Synthetic owner review words.\r\n';
// Measured 2.59s–3.67s per multi-spawn CLI + live host flow locally; 15_000ms tier avoids 5s default timeout flakes under load.
export const REFRESH_FLOW_TIMEOUT_MS = 15_000;

export const checkProject = (dir: string, candidate?: JsonObject, _options?: { now: number }) =>
  rawCheckProject(dir, candidate, { now: testClock.now() });

export const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
export const write = (root: string, project: JsonObject): void => writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

export async function cli(root: string, args: string[]): Promise<{ stdout: string; stderr: string; exit: number }> {
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), ...clockedCli(), ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, exit };
}

export function expectExit0(result: { stdout: string; stderr: string; exit: number }): void {
  expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
}

/** Preserve a synthetic issue through Review's public crop writer before submitting a bounce. */
export async function partsIssue(root: string, url: URL, head: JsonObject): Promise<JsonObject> {
  const source = head.source as JsonObject;
  const parts = source.parts as JsonObject;
  const part = (parts.images as JsonObject[]).find(row => row.role === 'part')!;
  const png = readFileSync(join(root, dirname(String((parts.manifest as JsonObject).path)), String(part.path)));
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), sha256 = jobHash(png);
  const jobId = /\/jobs\/([^/]+)\//.exec(url.pathname)![1]!;
  const entry = `/jobs/${jobId}/publications/${String(head.publicationId)}/instances/${String(head.instanceKey)}/`;
  const response = await fetch(`${url.origin}${entry}api/stage-parts/comment`, {
    method: 'POST',
    headers: { origin: url.origin, 'X-Review-Capability': url.hash.replace('#cap=', ''), 'content-type': 'application/json' },
    body: JSON.stringify({ schema: 'rig-review-parts-comment/2', id: 'synthetic-issue', summary: 'Synthetic edge needs correction.',
      parts: [{ name: String(part.path).slice('parts/'.length, -'.png'.length), imageHash: part.sha256 }],
      sourceHash: source.sourceHash, rigRegion: { x: 0, y: 0, width, height }, imageRegion: null,
      view: { mode: 'assembled', camera: { zoom: 1, center: { x: 0, y: 0 }, viewport: { width: 800, height: 600 } },
        cameraSync: true, referenceCamera: null, background: 'checker', alpha: false, footprints: true, mesh: false },
      crop: { path: `comment-crops/${sha256}.png`, sha256, png: `data:image/png;base64,${png.toString('base64')}`, width, height }, nativeCrop: null }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { comment: JsonObject }).comment;
}

export function createRefreshFixture() {
  const roots: string[] = [];
  const legacyPackageHosts = new Set<Awaited<ReturnType<typeof openCreateJob>>>();
  const opened: { proc: Bun.Subprocess; root: string }[] = [];

  function copy(checkpoint: string, edit?: (project: JsonObject) => void): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-refresh-')));
    roots.push(root);
    const src = checkpoint === 'example-chain'
      ? join(import.meta.dir, '../templates/example-chain')
      : join(import.meta.dir, '../templates/example-chain/checkpoints', checkpoint);
    copyWithRunningPins(src, root);
    if (edit) {
      const project = read(root);
      edit(project);
      write(root, project);
    }
    return root;
  }

  async function openLegacyDraftVerdict(
    root: string,
    draftId: string,
    existingHost?: Awaited<ReturnType<typeof openCreateJob>>,
  ) {
    const subject = { kind: 'parts-verdict', draftId } as const;
    const host = existingHost ?? await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, testClock.now(), options => startJobHost({
      ...options,
      readPublished: async input => {
        const context = await readPublished(input);
        const sel = input.result.selector;
        return sel?.kind === 'draft' && 'id' in sel
          ? { ...context, subjects: [{ kind: 'parts-verdict', draftId: sel.id }] }
          : context;
      },
    }));
    if (!existingHost) legacyPackageHosts.add(host);
    const project = read(root);
    const isRigging = project.stage === 'rigging';
    const manifestOverride = isRigging ? `review-rigging-draft-${draftId}.json` : undefined;
    const path = prepareDraftManifest(root, project, draftId, manifestOverride);
    const result = { path, selector: { kind: 'draft' as const, id: draftId } };
    const binding = readWriterBinding(root)!;
    const entry = enqueuePublication(root, binding, result);
    const requestId = randomUUID();
    await reconcilePublication(root, entry, async pending => {
      const reply = await agentCall(host, {
        schema: binding.identity.apiSchema,
        verb: 'publish',
        requestId,
        idempotencyKey: requestId,
        expectedGeneration: host.session.status().generation,
        result,
        freeze: { kind: 'producer-held', holdId: pending.id, record: { path: 'project.json', sha256: pending.recordHash } },
      });
      expect(reply.error).toBeUndefined();
      expect(reply.ok).toBe(true);
      const publication = host.session.status().publication!;
      const draftSource = isRigging
        ? { sourceHash: publication.source.sourceHash, projectHash: pending.recordHash }
        : undefined;
      acknowledgePublication(pending, publication.publicationId, publication.generation, requestId, [subject], draftSource);
      seedHistoricalPendingAsk(host, publication.publicationId, subject);
    });
    return { host, url: new URL(host.ownerUrl) };
  }

  async function openLegacyNumberedVerdict(root: string, version: number, stage: 'rig-review' | 'direction-review') {
    const subject = { kind: 'review-verdict', stage } as const;
    let declareLegacySubject = true;
    const host = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, testClock.now(), options => startJobHost({
      ...options, readPublished: async input => {
        const context = await readPublished(input);
        return declareLegacySubject ? { ...context, subjects: [subject] } : context;
      },
    }));
    legacyPackageHosts.add(host);
    const project = read(root);
    const result = { path: prepareLiveManifest(root, project, version), selector: publicationSelector(project, version) };
    const binding = readWriterBinding(root)!;
    const entry = enqueuePublication(root, binding, result);
    const requestId = randomUUID();
    await reconcilePublication(root, entry, async pending => {
      const reply = await agentCall(host, { schema: binding.identity.apiSchema, verb: 'publish', requestId, idempotencyKey: requestId,
        expectedGeneration: host.session.status().generation, result,
        freeze: { kind: 'producer-held', holdId: pending.id, record: { path: 'project.json', sha256: pending.recordHash } },
      });
      expect(reply.error).toBeUndefined();
      expect(reply.ok).toBe(true);
      const publication = host.session.status().publication!;
      acknowledgePublication(pending, publication.publicationId, publication.generation, requestId, [subject]);
      seedHistoricalPendingAsk(host, publication.publicationId, subject);
    });
    declareLegacySubject = false;
    return { host, url: new URL(host.ownerUrl) };
  }

  async function open(root: string, options: string[] = []): Promise<{ url: URL; lines: string[] }> {
    const proc = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), ...clockedCli(), 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...options], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    opened.push({ proc, root });
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!/\njob: .*\n$/.test(text)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    reader.releaseLock();
    if (!text.trim()) throw new Error(await new Response(proc.stderr).text());
    const lines = text.trim().split('\n');
    return { url: new URL(lines[0]!), lines: lines.slice(1) };
  }

  async function page(root: string, url: URL, expectedAsks = 2) {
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
      && pending().asks.length >= expectedAsks;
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
    await post('ui/displayed', {
      publicationId: head!.publicationId,
      pageId,
      sourceHash: (head!.source as JsonObject).sourceHash,
    });
    return {
      pageId,
      head: head!,
      asks,
      retainedVerdict: (subject: string, value: object, capture: object = {}): JsonObject => {
        const ask = asks.find(item => (item.subject as JsonObject).kind === subject)!;
        const host = [...legacyPackageHosts].find(candidate => candidate.ownerUrl === url.href);
        if (!host) throw Error('Historical verdict fixture needs its owning host');
        const act = seedHistoricalVerdictAct(host, String(ask.askId), value, capture);
        testClock.set(Math.max(testClock.now(), Date.parse(act.at)));
        return act as unknown as JsonObject;
      },
    };
  }

  async function preparedParts(): Promise<string> {
    // Write after the retained narrative, before the live host stamps its verdict.
    testClock.set(EXAMPLE_REOPEN_AT);
    const root = copy('1-parts-verdict');
    expectExit0(await cli(root, ['structure-snapshot', root, '--draft', 'chain', '--out', 'evidence/structure-chain.json']));
    cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(root, 'evidence/diff-components.json'));
    expectExit0(await cli(root, ['diff-classes', root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent']));
    const sealed = read(join(import.meta.dir, '../templates/example-chain'));
    const move = (sealed.advances as JsonObject[]).find(entry => entry.stage === 'parts-review')!;
    const project = read(root);
    project.stage = 'parts-review';
    project.advances = [...(project.advances as JsonObject[]), move];
    write(root, project);
    return root;
  }

  return { roots, legacyPackageHosts, opened, copy, openLegacyDraftVerdict, openLegacyNumberedVerdict, open, page, preparedParts };
}

export type RefreshFixture = ReturnType<typeof createRefreshFixture>;
