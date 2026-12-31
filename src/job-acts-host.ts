import type { ActV3, JobEventV3, JobOwnerHost, PendingAskV3 } from '@rig-c/review/job-host';
import { randomUUID } from 'node:crypto';
import { refuse } from './refusal.ts';

export type AgentReply = {
  ok?: boolean;
  error?: { code?: string; message?: string };
  value?: { events?: unknown; status?: unknown; cursor?: unknown; capabilities?: { progress?: unknown } };
};

export async function agentCall(host: JobOwnerHost, body: object, send?: (request: Request) => Promise<Response>): Promise<AgentReply> {
  const request = new Request(`${host.origin}/jobs/${host.session.jobId}/api`, {
    method: 'POST', headers: { authorization: `Bearer ${host.session.hostCredentials().agent}`, 'content-type': 'application/json' },
    body: JSON.stringify({ schema: host.session.publicationMode === 'record-and-package' ? 'rig-review/job-api@3' : 'rig-review/job-api@2', jobId: host.session.jobId, requestId: randomUUID(), ...body }),
  });
  const response = send ? await send(request) : await host.ports.handleJobApi(request);
  return await response.json() as AgentReply;
}

/** The shared agent-next traversal for listing live job events. */
export async function* jobEvents(host: JobOwnerHost, strict = false, observed?: { cursor?: string | null }): AsyncGenerator<JobEventV3> {
  let after: unknown = null;
  for (let page = 0; page < 10_000; page++) {
    let reply: AgentReply;
    try { reply = await agentCall(host, { verb: 'next', after, waitMs: 0 }); }
    catch (error) {
      if (strict) refuse('JOB_ACTS_READ_REFUSED', 'project.json: live job event read failed; restore the bound host and retry job acts');
      throw error;
    }
    const events = reply.ok ? reply.value?.events : undefined;
    if (!Array.isArray(events)) {
      if (strict) refuse('JOB_ACTS_READ_REFUSED', 'project.json: live job refused its event stream; restore the bound host and retry job acts');
      return;
    }
    const cursor = reply.value?.cursor;
    if (observed && (typeof cursor === 'string' || cursor === null)) observed.cursor = cursor;
    for (const event of events as JobEventV3[]) yield event;
    if (reply.value?.status !== 'events' || reply.value.cursor === after) return;
    after = reply.value.cursor;
  }
  if (strict) refuse('JOB_ACTS_READ_REFUSED', 'project.json: live event stream exceeded the paging bound; retry job acts on a quiescent job');
}

export async function readHostActsAndAsks(host: JobOwnerHost): Promise<{ head: string | null; asks: PendingAskV3[]; acts: ActV3[]; cursor: string | null }> {
  let head: string | null = null;
  const asks: PendingAskV3[] = [];
  const acts: ActV3[] = [];
  const observed: { cursor?: string | null } = {};
  for await (const event of jobEvents(host, true, observed)) {
    if (event.type === 'published') head = event.publication.publicationId;
    else if (event.type === 'pending') asks.push(event.ask);
    else if (event.type === 'act') acts.push(event.act);
  }
  return { head, asks: asks.filter(ask => ask.publicationId === head), acts, cursor: observed.cursor ?? null };
}

export async function readHostActs(host: JobOwnerHost): Promise<ActV3[]> {
  return (await readHostActsAndAsks(host)).acts;
}
