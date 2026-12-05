import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withSeededExampleDirection } from '../scripts/example-current-review.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { CURRENT_RIG_FILES_SINCE, outputRoot, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { commitAdvance } from '../src/job-advance.ts';
import { JOB_BINDING_FILE, jobHostStateRoot, jobPrivateRoot, pendingPublications, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { PROJECT_STAGE_ORDER, STAGE_VALUES } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';

const CLI = join(import.meta.dir, '../src/cli.ts');
const DIRECTION_UNPUBLISHED = 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED';
const SEEDED_REFUSED = 'ADVANCE_ACCEPTED_SEEDED_PUBLICATION_REFUSED';
const ADVANCE_ACCEPTED = /\badvance\s+accepted(?:\s|$)/;
const roots: string[] = [];
const opened: { proc: Bun.Subprocess; root: string }[] = [];

afterEach(async () => {
  for (const { proc, root } of opened.splice(0)) {
    if (readWriterBinding(root) && pendingPublications(root).length === 0) {
      await cli(root, ['job', 'close', root]);
    }
    if (proc.exitCode === null) proc.kill();
    await proc.exited;
  }
  for (const root of roots.splice(0)) {
    rmSync(jobPrivateRoot(root), { recursive: true, force: true });
    rmSync(jobHostStateRoot(root), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

const read = (root: string): JsonObject => JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
const write = (root: string, project: JsonObject): void => writeFileSync(join(root, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

function copy(checkpoint: string, edit?: (project: JsonObject) => void): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-advance-pub-')));
  roots.push(root);
  const src = checkpoint === 'example-chain' || checkpoint === 'example-current'
    ? join(import.meta.dir, '../templates', checkpoint)
    : join(import.meta.dir, '../templates/example-chain/checkpoints', checkpoint);
  cpSync(src, root, { recursive: true });
  if (edit) {
    const project = read(root);
    edit(project);
    write(root, project);
  }
  return root;
}

async function cli(root: string, args: string[], env = process.env): Promise<{ stdout: string; stderr: string; exit: number }> {
  const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, ...args], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { stdout, stderr, exit };
}

/** Start `job open` in the background and read its owner URL line and initial status lines. */
async function open(root: string, args: string[] = []): Promise<{ url: URL; lines: string[] }> {
  const proc = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), CLI, 'job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...args], {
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
  const lines = text.trim().split('\n');
  return { url: new URL(lines[0]!), lines: lines.slice(1) };
}

/** Read the job's HTTP event stream and commit UI acts over the owner page's HTTP routes. */
async function page(url: URL, expectedAsks = 1) {
  const jobId = /\/jobs\/([^/]+)\//.exec(url.pathname)![1]!;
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
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && (pending().head === undefined || pending().asks.length < expectedAsks)) {
    const next = await reader.read();
    if (next.done) break;
    buffered += decoder.decode(next.value, { stream: true });
    let newline: number;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      events.push(JSON.parse(buffered.slice(0, newline)));
      buffered = buffered.slice(newline + 1);
    }
  }
  abort.abort();
  const { head, asks } = pending();
  return { head: head!, asks, events };
}

test('advances into other stages on a bound job and advances without a bound job do not publish or touch the outbox', async () => {
  const boundRoot = copy('1-parts-verdict');
  cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(boundRoot, 'evidence/diff-components.json'));
  const opening = await open(boundRoot);

  const ackDir = join(jobPrivateRoot(boundRoot), 'acknowledged-publications');
  const receiptsBefore = readdirSync(ackDir).sort();
  const beforePage = await page(opening.url, 0);
  const headBefore = beforePage.head.publicationId;
  expect(opening.lines).toEqual([`job: draft chain published (publication ${headBefore})`]);
  const generationBefore = Number(beforePage.events.at(-1)!.generation);

  const toRigging = await cli(boundRoot, [
    'advance',
    'rigging',
    boundRoot,
    '--parts-check',
    'evidence/parts-check.json',
    '--parts',
    'derived/drafts/chain/input',
    '--json',
  ]);
  expect({ exit: toRigging.exit, stderr: toRigging.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(read(boundRoot).stage).toBe('rigging');
  expect(pendingPublications(boundRoot)).toEqual([]);
  expect(readdirSync(ackDir).sort()).toEqual(receiptsBefore);

  const afterPage = await page(opening.url, 0);
  expect(afterPage.head.publicationId).toBe(headBefore);
  expect(Number(afterPage.events.at(-1)!.generation)).toBe(generationBefore);

  const unboundRoot = copy('3-rig-review', project => {
    project.stage = 'rigging';
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  });
  const unboundAdvance = await cli(unboundRoot, ['advance', 'motion', unboundRoot, '--json']);
  expect({ exit: unboundAdvance.exit, stderr: unboundAdvance.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(read(unboundRoot).stage).toBe('motion');
  expect(existsSync(jobPrivateRoot(unboundRoot))).toBe(false);
}, 30_000);

test('shell init cannot register generator provenance', async () => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'create-advance-pub-init-')));
  roots.push(parent);
  const painting = join(import.meta.dir, '../templates/example-current/inputs/painting.png');
  const reasonPath = join(parent, 'reason.txt');
  writeFileSync(reasonPath, 'The second project uses a different rig kind.\n');
  const flags = ['--no-install', '--owner-language', 'en', '--painting', painting, '--origin', 'Synthetic painting', '--projects-root', parent];
  const first = join(parent, 'first');
  expect((await cli(parent, ['init', first, ...flags])).exit).toBe(0);
  const second = join(parent, 'second');
  const attemptedEnv = { ...process.env, RIG_CREATE_GENERATOR_PROVENANCE: 'current-example', GENERATOR_PROVENANCE: 'current-example' };
  const result = await cli(parent, ['init', second, ...flags, '--same-artwork-reason', reasonPath], attemptedEnv);
  expect(result.exit, result.stderr || result.stdout).toBe(0);
  expect(read(second)).not.toHaveProperty('generator_provenance');
  const injected = await cli(parent, ['init', join(parent, 'injected'), ...flags, '--generator-provenance', 'current-example']);
  expect(injected.exit).toBe(2);
  expect(injected.stderr).toContain('UNKNOWN_OPTION');
}, 30_000);

test.each([
  { checkpoint: '3-rig-review', from: 'rigging', stage: 'rig-review', target: 'motion', version: '1' },
  { checkpoint: 'example-chain', from: 'post', stage: 'direction-review', target: 'direction', version: '2' },
])('bound numbered advance to $stage commits without replacing the page or queuing publication', async ({ checkpoint, from, stage, target, version }) => {
  const root = copy(checkpoint, project => {
    project.stage = from;
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== stage && entry.stage !== 'accepted');
  });
  const opening = await open(root, ['--rig', version]);
  const before = await page(opening.url, 0);
  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  const receipts = readdirSync(ackDir).sort();
  const advanced = await cli(root, ['advance', target, root, '--json']);
  expect({ exit: advanced.exit, stderr: advanced.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(read(root).stage).toBe(target);
  const after = await page(opening.url, 0);
  expect(after.head).toEqual(before.head);
  expect(after.asks).toEqual([]);
  expect(readdirSync(ackDir).sort()).toEqual(receipts);
  expect(pendingPublications(root)).toEqual([]);
}, 30_000);

test('planted write failures on advance with an existing version keep the numbered record atomic and allocate no publication', async () => {
  const root = copy('3-rig-review', project => {
    project.stage = 'rigging';
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  });
  const opening = await open(root, ['--rig', '1']);
  const beforePage = await page(opening.url, 0);
  const file = join(root, 'project.json');
  const preAdvanceBytes = readFileSync(file);
  const candidate = read(root);
  const historical = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review/project.json'), 'utf8')) as JsonObject;
  const closing = (historical.advances as JsonObject[]).at(-1)!;
  candidate.stage = 'motion';
  candidate.stage_values = [...STAGE_VALUES];
  candidate.advances = [...candidate.advances as JsonObject[], { ...closing, stage: 'motion', order: PROJECT_STAGE_ORDER }];

  // 1. Pre-rename write failure: project.json is still at rigging, with an empty outbox.
  expect(() =>
    commitAdvance(root, file, structuredClone(candidate), () => {
      throw new Error('planted pre-rename write failure');
    }),
  ).toThrow('planted pre-rename write failure');
  expect(readFileSync(file)).toEqual(preAdvanceBytes);
  expect(read(root).stage).toBe('rigging');
  expect(pendingPublications(root)).toEqual([]);

  // 2. Post-rename failure leaves the committed stage and an empty outbox.
  expect(() =>
    commitAdvance(root, file, structuredClone(candidate), (temp, target, bytes) => {
      writeFileSync(temp, bytes, { flag: 'wx' });
      renameSync(temp, target);
      throw new Error('planted post-rename failure before publish');
    }),
  ).toThrow('planted post-rename failure before publish');
  expect(read(root).stage).toBe('motion');
  expect(pendingPublications(root)).toEqual([]);
  expect((await page(opening.url, 0)).head).toEqual(beforePage.head);
}, 30_000);

/** A synthetic current record with its actual tree and one independently mutable input. */
function recordedOutput(root: string, kind: 'rig' | 'motion'): { output: string; input: string } {
  const tree = outputRoot(kind);
  const run = `${tree}/run.json`;
  const report = `${tree}/check/check.json`;
  const output = `${tree}/check/build/skeleton.model.json`;
  const input = 'evidence/current-build-input.txt';
  mkdirSync(join(root, tree, 'check/build'), { recursive: true });
  if (kind !== 'motion') writeFileSync(join(root, run), '{}');
  writeFileSync(join(root, report), '{"PASS":true}');
  cpSync(join(root, 'derived/review/v1/out/check/build/skeleton.model.json'), join(root, output));
  const inputBytes = 'synthetic current build input';
  writeFileSync(join(root, input), inputBytes);
  const files = treeFiles(root, tree);
  const binding = (path: string) => ({ path, sha256: files.find(file => file.path === path)!.sha256 });
  const project = read(root);
  project.current = { ...project.current as JsonObject | undefined, [kind]: {
    at: new Date(Date.now() - 1000).toISOString(), built_by: 'agent', built_with: {},
    files, files_sha256: outputSetHash(files), ...(kind === 'motion' ? {} : { run: binding(run) }), report: binding(report),
    built_from: [{ path: input, sha256: sha256(inputBytes) }],
    rebuild: { recorded: false, note: 'synthetic producer arguments' },
  } };
  write(root, project);
  return { output, input };
}

test('bound current rig advance commits without a numbered result and keeps the existing Review page', async () => {
  const stage = 'direction';
  const root = copy('3-rig-review', project => {
    project.stage = 'rigging';
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  });
  const opening = await open(root, ['--rig', '1']);
  const beforePage = await page(opening.url, 0);
  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  const receiptsBefore = readdirSync(ackDir).sort();
  recordedOutput(root, 'rig');
  recordedOutput(root, 'motion');
  const record = read(root);
  record.versions = [];
  write(root, record);
  const file = join(root, 'project.json');
  const bytesBefore = readFileSync(file);
  const before = read(root);
  expect(before.versions).toEqual([]);
  expect(() => commitAdvance(root, file, { ...before, stage }, () => {
    throw Error('planted current pre-rename failure');
  })).toThrow('planted current pre-rename failure');
  expect(readFileSync(file)).toEqual(bytesBefore);
  expect(pendingPublications(root)).toEqual([]);

  const result = await cli(root, ['advance', stage, root, '--json']);
  expect({ exit: result.exit, stderr: result.stderr }).toEqual({ exit: 0, stderr: '' });
  expect(read(root)).toMatchObject({ stage, current: before.current, versions: before.versions, signoffs: before.signoffs });
  expect((read(root).advances as JsonObject[]).at(-1)).toMatchObject({ stage, from_stage: before.stage, order: PROJECT_STAGE_ORDER });
  expect(pendingPublications(root)).toEqual([]);
  expect(readdirSync(ackDir).sort()).toEqual(receiptsBefore);
  const afterPage = await page(opening.url, 0);
  expect(afterPage.head.publicationId).toBe(beforePage.head.publicationId);
  expect(afterPage.asks).toEqual(beforePage.asks);
}, 30_000);

function beforeCurrentAcceptance(stage: 'direction' | 'motion' = 'direction', keepProvenance = false): string {
  return copy('example-current', project => {
    const advances = project.advances as JsonObject[];
    const boundary = advances.findIndex(move => move.stage === stage);
    expect(boundary).toBeGreaterThanOrEqual(0);
    project.stage = stage;
    project.advances = advances.slice(0, boundary + 1);
    project.signoffs = (project.signoffs as JsonObject[]).filter(entry => entry.stage !== 'direction-review');
    if (!keepProvenance) delete project.generator_provenance;
    expect(((project.versions ?? []) as JsonObject[]).some(version => version.kind === 'post')).toBe(false);
  });
}

test.each(['absent', 'wrong digest', 'valid'] as const)('seeded direction acceptance with %s generator provenance', async provenance => {
  const root = beforeCurrentAcceptance('direction', provenance !== 'absent');
  const project = read(root);
  if (provenance === 'wrong digest') {
    (project.generator_provenance as JsonObject).painting_sha256 = sha256('different painting');
    write(root, project);
  }
  await withSeededExampleDirection(root, EXAMPLE_NOW, () => {
    const file = join(root, 'project.json');
    const before = readFileSync(file);
    const accept = () => advanceCommand(['accepted', root, '--json'], EXAMPLE_NOW);
    if (provenance === 'valid') {
      const accepted = accept();
      expect(accepted.exit, accepted.stderr || accepted.stdout).toBe(0);
      expect((read(root).advances as JsonObject[]).at(-1)).toMatchObject({
        direction_publication: { seeded: true }, stage: 'accepted',
      });
    } else {
      expect(accept).toThrow(expect.objectContaining({ code: SEEDED_REFUSED, exitCode: 1,
        message: expect.stringContaining('generator_provenance:') }));
      expect(readFileSync(file)).toEqual(before);
    }
  });
}, 30_000);

async function expectUnpublishedRefusal(root: string): Promise<void> {
  const file = join(root, 'project.json');
  const before = readFileSync(file);
  const result = await cli(root, ['advance', 'accepted', root]);
  expect(result.exit, result.stderr || result.stdout).toBe(1);
  expect(result.stderr).toContain(`${DIRECTION_UNPUBLISHED}:`);
  expect(result.stderr).toContain('current.direction');
  expect(result.stderr).toContain(`${DIRECTION_UNPUBLISHED}: current.direction: acceptance needs a verified Review acknowledgment of the exact recorded direction in the writer-bound job. Run rig-create job open --current direction, then rig-create advance accepted.`);
  expect(readFileSync(file)).toEqual(before);
  expect(pendingPublications(root)).toEqual([]);
}

async function nextCommands(root: string): Promise<string[]> {
  const result = await cli(root, ['next', root, '--json']);
  expect(result.exit, result.stderr || result.stdout).toBe(0);
  const { moves } = JSON.parse(result.stdout) as { moves: { command?: string | null }[] };
  return moves.flatMap(({ command }) => typeof command === 'string' ? [command] : []);
}

test('current acceptance refuses without publication or with only a bound rig acknowledgment', async () => {
  const root = beforeCurrentAcceptance();
  expect(readWriterBinding(root)).toBeNull();
  const commands = await nextCommands(root);
  expect(commands).toContainEqual(expect.stringMatching(/\bjob\s+open\b.*\s--current\s+direction(?:\s|$)/));
  expect(commands).not.toContainEqual(expect.stringMatching(ADVANCE_ACCEPTED));
  await expectUnpublishedRefusal(root);
  expect(existsSync(jobPrivateRoot(root))).toBe(false);

  const opening = await open(root, ['--current', 'rig']);
  const { head } = await page(opening.url, 0);
  const jobId = readWriterBinding(root)!.jobId;
  expect(readAcknowledgedPublication(root, jobId, String(head.publicationId))).toMatchObject({
    result: { selector: { kind: 'current', output: 'rig' } },
  });
  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  const receipts = readdirSync(ackDir).sort();
  await expectUnpublishedRefusal(root);
  expect(readdirSync(ackDir).sort()).toEqual(receipts);
  expect((await page(opening.url, 0)).head).toEqual(head);
}, 30_000);

test('current acceptance requires a bound acknowledgment of exact direction bytes and survives job close without signoff', async () => {
  const root = beforeCurrentAcceptance();
  const opening = await open(root, ['--current', 'direction']);
  const published = await page(opening.url, 0);
  const publicationId = String(published.head.publicationId);
  const jobId = readWriterBinding(root)!.jobId;
  expect(opening.lines).toContain(`job: current direction published (publication ${publicationId})`);
  expect(published.asks).toEqual([]);
  expect(readAcknowledgedPublication(root, jobId, publicationId)).toMatchObject({
    result: { selector: { kind: 'current', output: 'direction' } },
  });
  expect(await nextCommands(root)).toContainEqual(expect.stringMatching(ADVANCE_ACCEPTED));
  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  const receipts = readdirSync(ackDir).sort();

  const binding = join(root, JOB_BINDING_FILE);
  const hiddenBinding = join(jobPrivateRoot(root), 'test-hidden-binding.json');
  renameSync(binding, hiddenBinding);
  try {
    await expectUnpublishedRefusal(root);
  } finally {
    renameSync(hiddenBinding, binding);
  }

  const file = join(root, 'project.json');
  const original = readFileSync(file);
  const project = read(root);
  const direction = (project.current as JsonObject).direction as JsonObject;
  const tree = outputRoot('direction');
  const diagnostic = join(root, tree, 'check/gate_spine-html.txt');
  const diagnosticBytes = readFileSync(diagnostic);
  // The replacement inventory is internally consistent, but has never been published.
  appendFileSync(diagnostic, '\n');
  const files = treeFiles(root, tree);
  direction.files = files;
  const changedHash = outputSetHash(files);
  expect(changedHash).not.toBe(direction.files_sha256);
  direction.files_sha256 = changedHash;
  write(root, project);
  await expectUnpublishedRefusal(root);
  expect(readdirSync(ackDir).sort()).toEqual(receipts);

  writeFileSync(diagnostic, diagnosticBytes);
  writeFileSync(file, original);
  const before = read(root);
  const result = await cli(root, ['advance', 'accepted', root, '--json']);
  expect(result.exit, result.stderr || result.stdout).toBe(0);
  const accepted = read(root);
  expect(accepted).toMatchObject({ stage: 'accepted', current: before.current, signoffs: before.signoffs });
  expect(accepted.versions).toEqual(before.versions);
  expect((accepted.advances as JsonObject[]).at(-1)).toMatchObject({
    stage: 'accepted', from_stage: 'direction', order: PROJECT_STAGE_ORDER,
  });
  expect(pendingPublications(root)).toEqual([]);
  expect(readdirSync(ackDir).sort()).toEqual(receipts);
  expect((await page(opening.url, 0)).head).toEqual(published.head);

  const acceptedBytes = readFileSync(file);
  expect(await cli(root, ['job', 'close', root])).toEqual({ exit: 0, stdout: 'job: closed\n', stderr: '' });
  expect(readWriterBinding(root)).toBeNull();
  expect(readFileSync(file)).toEqual(acceptedBytes);
  for (const { args, expected } of [
    { args: ['interview', '--check', root, '--json'], expected: { stage: 'accepted', refusals: [] } },
    { args: ['handoff', root, '--json'], expected: { record: 'current.rig' } },
  ]) {
    const checked = await cli(root, args);
    expect(checked.exit, checked.stderr || checked.stdout).toBe(0);
    const report = JSON.parse(checked.stdout);
    expect(report).toMatchObject({ ok: true, ...expected });
    expect(report.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: DIRECTION_UNPUBLISHED }));
  }
}, 30_000);

async function acceptOnBoundJob(json: boolean) {
  const root = beforeCurrentAcceptance();
  const opening = await open(root, ['--current', 'direction']);
  await page(opening.url, 0);
  const accepted = await cli(root, ['advance', 'accepted', root, ...(json ? ['--json'] : [])]);
  expect(accepted.exit, accepted.stderr || accepted.stdout).toBe(0);
  expect(readWriterBinding(root)).not.toBeNull();
  return { root, accepted, proc: opened.at(-1)!.proc };
}

async function nextMoves(root: string): Promise<{ accepted: boolean; moves: { command?: string | null; act: string }[] }> {
  const result = await cli(root, ['next', root, '--json']);
  expect(result.exit, result.stderr || result.stdout).toBe(0);
  return JSON.parse(result.stdout);
}

test.each([false, true])('#1506 accepting on a bound job names job close before handoff (json: %p)', async json => {
  const { root, accepted, proc } = await acceptOnBoundJob(json);
  const close = `rig-create job close ${shellWord(root)}`;
  const handoff = `rig-create handoff ${shellWord(root)}`;
  expect(accepted.stderr).toBe(`next: ${close} ends the Review job; the acceptance's direction publication citation stays valid. Then run ${handoff}.\n`);
  if (json) expect(JSON.parse(accepted.stdout)).toMatchObject({ stage: 'accepted' });

  // While the host is reachable, nothing refuses and next offers the close first.
  for (const args of [['interview', '--check', root, '--json'], ['handoff', root, '--json']]) {
    const checked = await cli(root, args);
    expect(checked.exit, checked.stderr || checked.stdout).toBe(0);
    expect(JSON.parse(checked.stdout)).toMatchObject({ ok: true });
  }
  const next = await nextMoves(root);
  // next prints the handoff move in its JSON form.
  expect(next.moves.map(move => move.command)).toEqual([close, `${handoff} --json`]);
  expect(next.moves[0]!.act).toBe("Close the Review job: it ends the review job, and the acceptance's direction publication citation stays valid without it.");
  const text = await cli(root, ['next', root]);
  expect(text.exit, text.stderr || text.stdout).toBe(0);
  expect(text.stdout.indexOf(`job close ${shellWord(root)}`)).toBeGreaterThanOrEqual(0);
  expect(text.stdout.indexOf(`job close ${shellWord(root)}`)).toBeLessThan(text.stdout.indexOf(`handoff ${shellWord(root)}`));

  // Closing and then stopping the host leaves a valid citation and nothing to read.
  expect(await cli(root, ['job', 'close', root])).toEqual({ exit: 0, stdout: 'job: closed\n', stderr: '' });
  proc.kill();
  await proc.exited;
  for (const args of [['interview', '--check', root, '--json'], ['handoff', root, '--json']]) {
    const checked = await cli(root, args);
    expect(checked.exit, checked.stderr || checked.stdout).toBe(0);
    const report = JSON.parse(checked.stdout);
    expect(report).toMatchObject({ ok: true });
    expect(report.warnings ?? []).not.toContainEqual(expect.objectContaining({ code: DIRECTION_UNPUBLISHED }));
  }
  expect((await nextMoves(root)).moves.map(move => move.command)).toEqual([`${handoff} --json`]);
}, 30_000);

test('#1506 stopping the host without closing the job refuses and names job open and job close', async () => {
  const { root, proc } = await acceptOnBoundJob(false);
  proc.kill();
  await proc.exited;
  const close = `rig-create job close ${shellWord(root)}`;
  for (const args of [['interview', '--check', root, '--json'], ['handoff', root, '--json']]) {
    const checked = await cli(root, args);
    expect(checked.exit, checked.stderr || checked.stdout).toBe(1);
    const { refusals } = JSON.parse(checked.stdout) as { refusals: { code: string; message: string }[] };
    expect(refusals.map(finding => finding.code)).toEqual(['JOB_ACTS_READ_REFUSED']);
    expect(refusals[0]!.message).toContain(`rig-create job open ${shellWord(root)} --reviewer synthetic-owner --role owner`);
    expect(refusals[0]!.message).toContain(close);
  }
  const commands = (await nextMoves(root)).moves.map(move => move.command);
  expect(commands).toEqual([`rig-create job open ${shellWord(root)} --reviewer synthetic-owner --role owner`, close]);
}, 30_000);

test('current acceptance without post work still advances from motion without a Review publication', async () => {
  const root = beforeCurrentAcceptance('motion');
  const project = read(root);
  delete (project.current as JsonObject).direction;
  const post = (project.interview as JsonObject).post as JsonObject;
  for (const item of post.items as JsonObject[]) {
    item.guide = { not_applicable: true, because: 'No post work for this synthetic project.', by: 'owner', at: new Date(Date.now() - 1000).toISOString() };
  }
  const plan = project.plan as JsonObject;
  plan.steps = (plan.steps as JsonObject[]).filter(step => step.phase !== 'post');
  write(root, project);
  const result = await cli(root, ['advance', 'accepted', root, '--json']);
  expect(result.exit, result.stderr || result.stdout).toBe(0);
  const accepted = read(root);
  expect(accepted.stage).toBe('accepted');
  expect((accepted.advances as JsonObject[]).at(-1)).toMatchObject({
    stage: 'accepted', from_stage: 'motion', order: PROJECT_STAGE_ORDER, post_not_passed: true,
  });
  expect(existsSync(jobPrivateRoot(root))).toBe(false);
}, 30_000);

test('bound current rig advance refuses missing, changed, or stale output before writing', async () => {
  const root = copy('3-rig-review', project => {
    project.stage = 'rigging';
    project.advances = (project.advances as JsonObject[]).filter(entry => entry.stage !== 'rig-review');
  });
  await open(root, ['--rig', '1']);
  const file = join(root, 'project.json');
  const record = read(root);
  record.current = {};
  write(root, record);
  const refused = async (detail: string, prefix = 'JOB_PUBLICATION_INVALID: current.rig:'): Promise<void> => {
    const bytes = readFileSync(file);
    const result = await cli(root, ['advance', 'direction', root]);
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain(prefix);
    expect(result.stderr).toContain(detail);
    expect(readFileSync(file)).toEqual(bytes);
    expect(pendingPublications(root)).toEqual([]);
  };
  await refused('record the current output');
  const { output, input } = recordedOutput(root, 'rig');
  const recordedRig = read(root);
  const originalOutput = readFileSync(join(root, output));
  writeFileSync(join(root, output), 'modified compiled output');
  // A changed recorded rig file refuses first since #1489, still before writing.
  await refused(`${output} is missing or differs from the record`, 'CURRENT_RIG_FILES_CHANGED: current.rig.files:');
  // The publication check still refuses the same change on a rig recorded before that rule, which only warns.
  const earlier = read(root);
  (earlier.current as JsonObject).rig = { ...(earlier.current as JsonObject).rig as JsonObject,
    at: new Date(Date.parse(CURRENT_RIG_FILES_SINCE) - 1000).toISOString() };
  write(root, earlier);
  await refused('differs from the recorded files_sha256');
  write(root, recordedRig);
  writeFileSync(join(root, output), originalOutput);
  writeFileSync(join(root, input), 'modified producer input');
  await refused(input);
}, 30_000);
