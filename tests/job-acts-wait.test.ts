import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { obj } from './fixtures.ts';
import { listCreateJobActs } from '../src/job-host.ts';
import { startJobHost, type JobOwnerHost, type JobHostOptions } from '@rig-c/review/job-host';
import type { JsonObject } from '../src/templates.ts';
import { testTimeoutWithChild } from './child-deadline.ts';
import { registerCleanup, WORDS, copy, cli, page, rigCapture, expectExit0, openRetainedVerdict } from './helpers/job-acts.ts';

registerCleanup();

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
