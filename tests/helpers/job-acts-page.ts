import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { JobOwnerHost } from '@rig-c/review/job-host';
import { openCreateJob, openDraftPublication } from '../../src/job-host.ts';
import { jobPrivateRoot, type AcknowledgedPublication } from '../../src/job-outbox.ts';
import type { JsonObject } from '../../src/templates.ts';
import { testClock } from '../clock.ts';
import { obj } from '../fixtures.ts';
import { seedHistoricalPendingAsk, seedHistoricalVerdictAct } from '../historical-review-fixture.ts';
import { WORDS, receipt } from './job-acts-runtime.ts';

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

