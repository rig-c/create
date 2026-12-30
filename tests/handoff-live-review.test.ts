import { beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type JobOwnerHost } from '@rig-c/review/job-host';
import type { CheckReport, Finding } from '../src/check.ts';
import { checkStandingReviewComments, OUTPUT_COMMENT_UNINGESTED_SINCE } from '../src/check-review-comments.ts';
import { sha256 } from '../src/current.ts';
import { openCreateJob, openCurrentPublication } from '../src/job-host.ts';
import { JOB_BINDING_FILE, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import type { NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { arr, fixture, obj, retainSignoffs } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { DIRECTION_UNPUBLISHED, OPEN_COMMENT, binding, expectParityResults, load, save } from './handoff-refusal-parity-fixture.ts';

const LIVE_REVIEW_CUTOFF = Date.parse(OUTPUT_COMMENT_UNINGESTED_SINCE);
const LIVE_NOW = LIVE_REVIEW_CUTOFF + 60_000;
const LIVE_CLI = join(import.meta.dir, 'cli-at.ts');
const LIVE_REVIEWER = { id: 'synthetic-owner', role: 'owner' } as const;
const RENDER_RUN = 'check/idle_frames/render-run.json';

async function liveCommand(cwd: string, command: string[], env = process.env) {
  const child = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  return { stdout, stderr, code };
}

function liveCli(dir: string, args: string[], at = LIVE_NOW) {
  return liveCommand(dir, [process.execPath, ...jobRuntimeExecArgv(), LIVE_CLI, new Date(at).toISOString(), ...args, dir, '--json']);
}

async function submitDirectionComment(host: JobOwnerHost, at: number): Promise<string> {
  const { publication, generation } = host.session.status();
  if (!publication) throw new Error('Review did not publish the direction output');
  const { publicationId, source } = publication;
  expect(source.selector).toMatchObject({ kind: 'current', output: 'direction' });
  const url = `${host.origin}/jobs/${host.session.jobId}/ui`;
  const headers = { origin: host.origin, 'X-Review-Capability': host.session.hostCredentials().ui, 'content-type': 'application/json' };
  const post = async (route: string, body: object): Promise<JsonObject> =>
    (await fetch(`${url}/${route}`, { method: 'POST', headers, body: JSON.stringify(body) })).json() as Promise<JsonObject>;
  const pageId = randomUUID();
  const displayed = await post('displayed', { publicationId, pageId, sourceHash: source.sourceHash });
  expect(displayed.ok).toBe(true);
  setSystemTime(new Date(at));
  try {
    const reply = await post('acts', {
      publicationId, pageId, displayedNonce: obj(displayed.value).displayedNonce,
      expectedGeneration: generation, submissionId: randomUUID(), kind: 'comments',
      value: { comments: [{ text: 'Please rerender the synthetic direction frames from the retained build.' }] },
    });
    expect(reply).toMatchObject({ ok: true, value: { kind: 'comments', at: new Date(at).toISOString() } });
    return String(obj(reply.value).actId);
  } finally { setSystemTime(); }
}

async function expectReviewAwait(dir: string, actId: string): Promise<void> {
  const next = await liveCli(dir, ['next']);
  expect(next.code, next.stderr || next.stdout).toBe(0);
  const report = JSON.parse(next.stdout) as NextReport;
  expect(report).toMatchObject({ stage: 'accepted', accepted: false });
  expect(report.awaits).toContain(`review_comments[${actId}]`);
  expect(report.moves.map(move => move.command)).toContain(`rig-create job acts ${shellWord(dir)} --json --omit-images`);
  expect(report.moves.some(move => move.command?.includes(`--from-review ${actId}`))).toBe(true);
  expect(report.moves.some(move => move.command?.startsWith('rig-create handoff '))).toBe(false);
}

function copyAcceptedProject(root: string): string {
  const dir = join(realpathSync(root), 'project');
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  return dir;
}

async function publishDirectionForReview(dir: string, at = LIVE_REVIEW_CUTOFF - 2): Promise<JobOwnerHost> {
  const host = await openCreateJob(dir, LIVE_REVIEWER, at);
  try {
    await openCurrentPublication(dir, host, 'direction', at);
    return host;
  } catch (error) {
    host.stop();
    throw error;
  }
}

test.each([['before', -1], ['at', 0]] as const)(
  '#1490 shares live Review findings %s the cutoff and withholds the handoff move', async (_label, offset) => {
    const dir = copyAcceptedProject(tempDir());
    const host = await publishDirectionForReview(dir);
    const projectFile = join(dir, 'project.json');
    const finding = { code: 'OUTPUT_COMMENT_UNINGESTED', path: 'review_acts' };
    try {
      const actId = await submitDirectionComment(host, LIVE_REVIEW_CUTOFF + offset);
      const before = readFileSync(projectFile);
      const checked = await liveCli(dir, ['interview', '--check']);
      const handedOff = await liveCli(dir, ['handoff']);
      const severity = offset < 0 ? 'warnings' : 'refusals';
      const { [severity]: findings } = JSON.parse(checked.stdout) as CheckReport;
      expect(findings).toEqual([expect.objectContaining({
        ...finding, message: expect.stringContaining(`comment --from-review ${actId}`),
      })]);
      if (offset < 0) {
        expect(checked.code, checked.stderr || checked.stdout).toBe(0);
        expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
        expect(JSON.parse(handedOff.stdout)).toMatchObject({ ok: true, warnings: findings });
      } else {
        expectParityResults(checked, handedOff, [finding]);
      }
      await expectReviewAwait(dir, actId);
      expect(readFileSync(projectFile)).toEqual(before);
    } finally { host.stop(); }
  },
);

test.each([
  ['created before the cutoff', LIVE_REVIEW_CUTOFF - 1],
  ['created at the cutoff', LIVE_REVIEW_CUTOFF],
  ['with no stored time', null],
] as const)(
  '#1490 dates a stopped Review host by its writer binding %s', async (_label, at) => {
    const dir = copyAcceptedProject(tempDir());
    const openedAt = at ?? LIVE_REVIEW_CUTOFF;
    const host = await publishDirectionForReview(dir, openedAt);
    host.stop();

    const stored = readWriterBinding(dir)!;
    expect(stored.createdAt).toBe(new Date(openedAt).toISOString());
    if (at === null) {
      const { createdAt: _createdAt, ...legacyBinding } = stored;
      writePrivateJson(join(dir, JOB_BINDING_FILE), legacyBinding, true);
    }

    const restarted = await openCreateJob(dir, LIVE_REVIEWER, LIVE_NOW);
    try {
      const rebound = readWriterBinding(dir)!;
      expect(rebound.jobId).toBe(stored.jobId);
      expect(rebound.listenerIncarnation).not.toBe(stored.listenerIncarnation);
      expect(rebound.createdAt).toBe(at === null ? undefined : stored.createdAt);
    } finally { restarted.stop(); }

    const unavailable = { code: 'JOB_ACTS_READ_REFUSED', path: 'project.json' };
    const checked = await liveCli(dir, ['interview', '--check']);
    const handedOff = await liveCli(dir, ['handoff']);
    if (at === LIVE_REVIEW_CUTOFF) {
      expectParityResults(checked, handedOff, [unavailable]);
    } else {
      expect(checked.code, checked.stderr || checked.stdout).toBe(0);
      expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
      expect(JSON.parse(checked.stdout).warnings).toContainEqual(expect.objectContaining(unavailable));
      expect(JSON.parse(handedOff.stdout).warnings).toContainEqual(expect.objectContaining(unavailable));
    }

    // next never ends at a dead end: it first offers the moves that resolve the unreadable host.
    const reopen = `rig-create job open ${shellWord(dir)} --reviewer ${shellWord(stored.identity.reviewer.id)} --role ${stored.identity.reviewer.role}`;
    const close = `rig-create job close ${shellWord(dir)}`;
    const enforced = at === LIVE_REVIEW_CUTOFF;
    const next = await liveCli(dir, ['next']);
    expect(next.code, next.stderr || next.stdout).toBe(0);
    const report = JSON.parse(next.stdout) as NextReport;
    expect(report.stage).toBe('accepted');
    expect(report.warnings).toContainEqual(expect.objectContaining(unavailable));
    const commands = report.moves.map(move => move.command ?? '');
    expect(commands.slice(0, 2)).toEqual([reopen, close]);
    expect(commands.some(command => command.startsWith('rig-create handoff '))).toBe(!enforced);
    if (enforced) {
      expect(commands).toEqual([reopen, close]);
      const refusal = (JSON.parse(handedOff.stdout) as { refusals: Finding[] }).refusals;
      expect(refusal).toEqual([expect.objectContaining({ ...unavailable, message: expect.stringContaining(reopen) })]);
      expect(refusal[0]!.message).toContain(close);
    } else {
      expect(handedOff.code).toBe(0);
    }
    const text = await liveCommand(dir, [process.execPath, ...jobRuntimeExecArgv(), LIVE_CLI, new Date(LIVE_NOW).toISOString(), 'next', dir]);
    expect(text.code, text.stderr || text.stdout).toBe(0);
    expect(text.stdout).toContain(`WARN [JOB_ACTS_READ_REFUSED]`);
    expect(text.stdout).toContain(`job open ${shellWord(dir)} --reviewer ${shellWord(stored.identity.reviewer.id)}`);
    expect(text.stdout).toContain(`job close ${shellWord(dir)}`);
    expect(text.stdout.includes(`handoff ${shellWord(dir)}`)).toBe(!enforced);
  },
  15_000,
);

describe('#1490 recorded Review comment closure', () => {
  const root = tempDir('rig-create-review-closure-', { scope: 'suite' });
  let dir: string;

  beforeAll(async () => {
    dir = copyAcceptedProject(root);
    const file = join(dir, 'project.json');
    const project = load(file);
    obj(arr(project.advances).at(-1)).comment_dispositions = [];
    save(file, project);
    const current = join(dir, 'outputs/direction');
    const staged = join(dir, 'outputs/direction.next');
    cpSync(current, staged, { recursive: true });
    const frames = join(staged, 'check/idle_frames');
    rmSync(frames, { recursive: true });
    mkdirSync(frames);
    const core = join(import.meta.dir, '../node_modules/@rig-c/core/bin/rigc.cjs');
    const rendered = await liveCommand(frames, [process.execPath, core, 'render', '--candidate', '../build', '--animation', 'idle',
      '--fps', '12', '--max', '640', '--geometry', '--out', '.', '--loop-seam-bar', '8,0', '--loop-seam-cap', '12'],
    // A rebuild between the comment and the close, distinct from the example's own epoch.
    { ...process.env, SOURCE_DATE_EPOCH: String(Math.floor((LIVE_NOW - 1_000) / 1000)) });
    expect(rendered.code, rendered.stderr || rendered.stdout).toBe(0);
    expect(sha256(readFileSync(join(staged, RENDER_RUN)))).not.toBe(sha256(readFileSync(join(current, RENDER_RUN))));
  }, 30_000);

  test('#1525 advance refuses unread or open Review comments; ingesting and closing restores acceptance, check and handoff', async () => {
    const host = await publishDirectionForReview(dir);
    try {
      const actId = await submitDirectionComment(host, LIVE_REVIEW_CUTOFF);
      const file = join(dir, 'project.json');
      const beforePending = readFileSync(file);
      const pending = await liveCli(dir, ['advance', 'accepted']);
      expect(pending.code).toBe(1);
      expect(pending.stderr).toContain('OUTPUT_COMMENT_UNINGESTED');
      expect(pending.stderr).toContain(`comment --from-review ${actId}`);
      expect(readFileSync(file)).toEqual(beforePending);
      expectParityResults(await liveCli(dir, ['interview', '--check']), await liveCli(dir, ['handoff']),
        [{ code: 'OUTPUT_COMMENT_UNINGESTED', path: 'review_acts' }]);
      const ingested = await liveCli(dir, ['comment', '--from-review', actId]);
      expect(ingested.code, ingested.stderr || ingested.stdout).toBe(0);
      const receipt = obj(arr(load(join(dir, 'project.json')).review_acts).at(-1));
      expect(receipt).toMatchObject({ actId, kind: 'comments', comment: 0 });
      const beforeOpen = readFileSync(file);
      const open = await liveCli(dir, ['advance', 'accepted']);
      expect(open.code).toBe(1);
      expect(open.stderr).toContain(OPEN_COMMENT.code);
      expect(open.stderr).toContain('comment --close 0');
      expect(readFileSync(file)).toEqual(beforeOpen);
      expectParityResults(
        await liveCli(dir, ['interview', '--check']),
        await liveCli(dir, ['handoff']),
        [OPEN_COMMENT],
      );

      const recorded = await liveCli(dir, ['record', 'direction', '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json']);
      expect(recorded.code, recorded.stderr || recorded.stdout).toBe(0);
      const after = binding(dir, `outputs/direction/${RENDER_RUN}`);
      const closed = await liveCli(dir, ['comment', '--close', '0', '--act-sha256', String(receipt.sha256),
        '--after', `${after.path}=${after.sha256}`], LIVE_NOW + 1);
      expect(closed.code, closed.stderr || closed.stdout).toBe(0);
      expect(JSON.parse(closed.stdout)).toMatchObject({ entry: { after: [after] } });
      // The closure is recorded; the rebuilt direction still needs its publication and a new acceptance.
      const closedCheck = await liveCli(dir, ['interview', '--check'], LIVE_NOW + 1);
      expect(JSON.parse(closedCheck.stdout)).toMatchObject({ comments: [expect.objectContaining({ closed: true })] });
      expectParityResults(closedCheck, await liveCli(dir, ['handoff'], LIVE_NOW + 1), [DIRECTION_UNPUBLISHED]);
      await openCurrentPublication(dir, host, 'direction', LIVE_NOW + 2);
      const accepted = await liveCli(dir, ['advance', 'accepted'], LIVE_NOW + 3);
      expect(accepted.code, accepted.stderr || accepted.stdout).toBe(0);
      const clear = await liveCli(dir, ['interview', '--check'], LIVE_NOW + 3);
      expect(clear.code, clear.stderr || clear.stdout).toBe(0);
      expect(JSON.parse(clear.stdout)).toMatchObject({ ok: true, refusals: [], comments: [expect.objectContaining({ closed: true })] });
      const ready = await liveCli(dir, ['handoff'], LIVE_NOW + 3);
      expect(ready.code, ready.stderr || ready.stdout).toBe(0);
      expect(JSON.parse(ready.stdout)).toMatchObject({ ok: true, record: 'current.rig' });
    } finally { host.stop(); }
  });
});

test('#1525 next withholds the direction acceptance move when ingestion is runnable', async () => {
  const dir = fixture(project => {
    project.stage = 'direction';
    project.advances = arr(project.advances).filter(move => obj(move).stage !== 'accepted');
    retainSignoffs(project, signoff => signoff.stage !== 'direction-review');
  }, 'example-current/project.json');
  const host = await publishDirectionForReview(dir);
  const acceptanceMove = (move: NextReport['moves'][number]) => move.command?.startsWith('rig-create advance accepted ');
  const moves = async () => {
    const result = await liveCli(dir, ['next']);
    expect(result.code, result.stderr || result.stdout).toBe(0);
    return (JSON.parse(result.stdout) as NextReport).moves;
  };
  try {
    expect((await moves()).some(acceptanceMove)).toBe(true);
    const actId = await submitDirectionComment(host, LIVE_REVIEW_CUTOFF - 1);
    const pending = await moves();
    expect(pending.some(acceptanceMove)).toBe(false);
    expect(pending.some(move => move.command?.includes(`--from-review ${actId}`))).toBe(true);
    const file = join(dir, 'project.json');
    const before = readFileSync(file);
    const advance = await liveCli(dir, ['advance', 'accepted']);
    expect(advance.code, advance.stderr || advance.stdout).toBe(1);
    expect(advance.stderr).toContain('OUTPUT_COMMENT_UNINGESTED');
    expect(readFileSync(file)).toEqual(before);
  } finally { host.stop(); }
});

test('#1525 advance refuses a stopped Review host even on a binding that the readers warn about', async () => {
  const dir = copyAcceptedProject(tempDir());
  const file = join(dir, 'project.json');
  const host = await publishDirectionForReview(dir);
  host.stop();
  const before = readFileSync(file);
  const stopped = await liveCli(dir, ['advance', 'accepted']);
  expect(stopped.code).toBe(1);
  expect(stopped.stderr).toContain('JOB_ACTS_READ_REFUSED');
  const reopen = `rig-create job open ${shellWord(dir)} --reviewer synthetic-owner --role owner`;
  expect(stopped.stderr).toContain(reopen);
  expect(readFileSync(file)).toEqual(before);
  for (const args of [['interview', '--check'], ['handoff']]) {
    const result = await liveCli(dir, args);
    expect(result.code, result.stderr || result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).warnings).toContainEqual(expect.objectContaining({ code: 'JOB_ACTS_READ_REFUSED' }));
  }
  const reopened = await openCreateJob(dir, LIVE_REVIEWER, LIVE_NOW);
  try {
    const accepted = await liveCli(dir, ['advance', 'accepted'], LIVE_NOW + 1);
    expect(accepted.code, accepted.stderr || accepted.stdout).toBe(0);
    expect(load(file).stage).toBe('accepted');
    expect(readFileSync(file)).not.toEqual(before);
  } finally { reopened.stop(); }
});

test('#1525 acceptance recovery keeps relocated bindings on the original Review job', async () => {
  const original = copyAcceptedProject(tempDir());
  const relocated = join(realpathSync(tempDir()), 'relocated');
  const host = await publishDirectionForReview(original);
  try {
    await submitDirectionComment(host, LIVE_REVIEW_CUTOFF);
    cpSync(original, relocated, { recursive: true });
    const file = join(relocated, 'project.json');
    const before = readFileSync(file);
    const findings: Finding[] = [];
    checkStandingReviewComments(relocated, load(file), findings, [], true);
    expect(findings).toEqual([expect.objectContaining({
      code: 'JOB_ACTS_READ_REFUSED', message: expect.stringContaining('Resume the original project and bound Review job there'),
    })]);
    expect(findings[0]!.message).not.toContain('job open');
    expect(readFileSync(file)).toEqual(before);
  } finally { host.stop(); }
});
