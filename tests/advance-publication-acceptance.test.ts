import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withSeededExampleDirection } from '../scripts/example-current-review.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { outputRoot, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { JOB_BINDING_FILE, jobPrivateRoot, pendingPublications, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { cli, createAdvancePublicationHarness, read, write } from './advance-publication-fixture.ts';

const DIRECTION_UNPUBLISHED = 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED';
const SEEDED_REFUSED = 'ADVANCE_ACCEPTED_SEEDED_PUBLICATION_REFUSED';
const ADVANCE_ACCEPTED = /\badvance\s+accepted(?:\s|$)/;

const { opened, cleanup, copy, open, page } = createAdvancePublicationHarness();
afterEach(cleanup);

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
