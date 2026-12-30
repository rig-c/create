import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { startJobHost, type JobHostOptions } from '@rig-c/review/job-host';
import { openCreateJob } from '../src/job-host.ts';
import { jobHash, JOB_BINDING_FILE, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { plantHistoricalAdvance, obj, arr } from './fixtures.ts';
import type { JsonObject } from '../src/templates.ts';
import { bytes, cleanupJobs, WORDS, read, cli, open, publication, synthetic, checked, unchanged, stampOptionSet } from './record-job-path-fixture.ts';

afterEach(cleanupJobs);

test('record selectors refuse a legacy package-only host byte-identically with the close/reopen remedy', async () => {
  const root = synthetic('rigging-interview');
  let recordOptions!: JobHostOptions;
  const legacy = await openCreateJob(root, { id: 'synthetic-owner', role: 'owner' }, Date.now(), options => {
    recordOptions = options;
    return startJobHost({ ...options, publicationMode: 'package-only', readRecordPublished: undefined, recordReaderId: undefined });
  });
  try {
    expect(legacy.session.publicationMode).toBe('package-only');
    const binding = readWriterBinding(root)!;
    delete binding.identity.publicationMode;
    const bindingFile = join(root, JOB_BINDING_FILE);
    writePrivateJson(bindingFile, binding, true);
    const before = readFileSync(bindingFile);
    // Ordinary Review reopen probes the fresh options against the running legacy host.
    expect(recordOptions.reuseOnly).toBeUndefined();
    expect(recordOptions.publicationMode).toBe('record-and-package');
    await expect(startJobHost({ ...recordOptions, port: Number(new URL(legacy.origin).port) }))
      .rejects.toMatchObject({ code: 'JOB_HOST_REUSE_MISMATCH' });
    const recordBefore = bytes(root);
    for (let attempt = 0; attempt < 2; attempt++) {
      const refused = await cli(root, 'retained-plan');
      expect(refused.exit).toBe(1);
      expect(refused.stderr).toContain('JOB_HOST_REUSE_MISMATCH');
      expect(refused.stderr).toContain('publicationMode expected=record-and-package found=package-only');
      expect(refused.stderr).toContain('finish and ingest pending acts, then run job close once and retry job open');
      expect(bytes(root)).toEqual(recordBefore);
      expect(readFileSync(bindingFile)).toEqual(before);
    }
    const closed = await cli(root, ['job', 'close', root]);
    expect(closed.exit, closed.stderr).toBe(0);
  } finally {
    legacy.stop();
  }
  const record = await open(root, 'retained-plan');
  expect(record.lines).toHaveLength(1);
  expect(record.lines[0]).toMatch(/^job: plan published \(publication .+\)$/);
}, 20_000);


test('legacy post-only adoption reaches all three owner picks and the post move', async () => {
  const root = synthetic('post-interview', true);
  // The retained legacy seed has no build-time draft. Declare its accepted parts
  // identity and accepted rig from the writer-built example, keeping legacy
  // interview/plan approvals and order. Only this seed is fixture-written.
  const source = synthetic('post-interview');
  const seed = read(root);
  const current = read(source);
  // The legacy interview predates post answers; fixture auto-binding otherwise
  // invents a historical approval of these later post questions.
  const interviewApproval = (seed.signoffs as JsonObject[]).find(s => s.stage === 'interview')!;
  for (const question of ['camera_depth', 'post_timing', 'post_composition']) delete obj(interviewApproval.answer_hashes)[question];
  seed.stage = 'rig-review';
  seed.advances = (seed.advances as JsonObject[]).filter(a => a.stage !== 'post-interview');
  seed.versions = current.versions;
  const rigApproval = (seed.signoffs as JsonObject[]).find(s => s.stage === 'rig-review')!;
  Object.assign(rigApproval, (current.signoffs as JsonObject[]).find(s => s.stage === 'rig-review')!);
  for (const path of ['outputs', 'derived/review']) {
    rmSync(join(root, path), { recursive: true, force: true });
    cpSync(join(source, path), join(root, path), { recursive: true });
  }
  cpSync(join(source, 'evidence'), join(root, 'evidence'), { recursive: true });
  seed.inputs = current.inputs;
  seed.derived = current.derived;
  for (const input of current.inputs as JsonObject[]) {
    const path = String(input.path);
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(source, path), join(root, path));
  }
  seed.drafts = (current.drafts as JsonObject[]).filter(d => d.id === 'example');
  seed.review_acts = (current.review_acts as JsonObject[]).filter(a => a.draft_id === 'example');
  const parts = (seed.signoffs as JsonObject[]).find(s => s.stage === 'parts-review')!;
  const replacement = (current.signoffs as JsonObject[]).find(s => s.stage === 'parts-review')!;
  Object.assign(parts, replacement, { at: parts.at });
  for (const path of ['derived/drafts', String(obj(parts.evidence).path), String(obj(parts.structure).path)]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(source, path), join(root, path), { recursive: true });
  }
  plantHistoricalAdvance(root, seed, 'post-interview', Date.now());
  writeFileSync(join(root, 'project.json'), JSON.stringify(seed, null, 2) + '\n');
  const before = bytes(root).toString();
  const adopted = await cli(root, ['interview-options', '--adopt', root]);
  expect(adopted.exit, adopted.stderr).toBe(0);
  const after = bytes(root).toString();
  // Removing the one inserted post property restores every original byte.
  expect(after.replace(/,?\n\s*"choices_adopted_at": "[^"]+"/, '')).toBe(before);
  expect(obj(read(root).interview).order).toBeUndefined();
  const retry = await cli(root, ['interview-options', '--adopt', root]);
  expect(retry.exit, retry.stderr).toBe(0);
  expect(bytes(root).toString()).toBe(after);
  for (const question of ['rig_type', 'motion']) {
    const set = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-interview-options/example-' + question.replaceAll('_', '-') + '.json'), 'utf8')) as JsonObject;
    set.id = 'legacy-control-' + question;
    set.stage = 'interview';
    stampOptionSet(root, read(root), set);
    const path = 'evidence/interview/' + set.id + '.json';
    writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
    await unchanged(root, ['interview-options', question, root, '--file', path], 'INTERVIEW_CHOICE_REQUIRED');
  }
  let ownerUrl: URL | undefined;
  const publishNext = async (selector: string, id?: string): Promise<URL> => {
    const next = await cli(root, ['next', root, '--json']);
    expect(next.exit, next.stderr).toBe(0);
    const commands = arr(obj(JSON.parse(next.stdout)).moves).map(move => obj(move).command);
    const flags = id === undefined ? [selector] : [selector, id];
    expect(commands).toContain(`rig-create job open ${root} ${flags.join(' ')} --reviewer '<reviewer>' --role owner`);
    expect(commands).not.toContain(`rig-create job acts ${root} --json --wait`);
    expect(commands.some(cmd => typeof cmd === 'string' && cmd.includes('--from-review'))).toBe(false);
    expect(commands.some(cmd => typeof cmd === 'string' && cmd.includes('--owner-chat'))).toBe(true);
    expect(commands).not.toContain(`rig-create job close ${root}`);
    if (!ownerUrl) {
      ownerUrl = (await open(root, flags)).url;
    } else {
      const previous = readWriterBinding(root)!;
      const attached = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...flags]);
      expect(attached.exit, attached.stderr).toBe(0);
      expect(attached.stdout.startsWith(ownerUrl.href + '\n')).toBe(true);
      expect(readWriterBinding(root)).toMatchObject({ jobId: previous.jobId, origin: previous.origin });
    }
    return ownerUrl;
  };
  const answerWordsFile = join(root, 'post-picks-words.txt');
  writeFileSync(answerWordsFile, WORDS);
  // Open on the first question and keep the same owner URL through the plan signoff.
  for (const question of ['camera_depth', 'post_timing', 'post_composition']) {
    const set = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-interview-options/example-' + question.replaceAll('_', '-') + '.json'), 'utf8')) as JsonObject;
    set.id = 'legacy-' + question;
    stampOptionSet(root, read(root), set);
    const path = 'evidence/interview/' + set.id + '.json';
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
    const registered = await cli(root, ['interview-options', question, root, '--file', path]);
    expect(registered.exit, registered.stderr).toBe(0);
    const url = await publishNext('--question', question);
    const shown = await publication(root, url, 0);
    expect(shown.asks).toEqual([]);
    const picks = (set.asks as JsonObject[]).flatMap(ask => ['--pick', `${String(ask.id)}=${String(obj((ask.options as JsonObject[])[0]).id)}`]);
    const answer = await cli(root, [
      'interview-answer', question, root,
      '--set', path,
      '--sha256', jobHash(readFileSync(join(root, path))),
      '--by', 'synthetic-owner',
      '--owner-chat', answerWordsFile,
      '--said-at', new Date(Date.now() - 1_000).toISOString(),
      '--relayed-by', 'synthetic-operator',
      ...picks,
    ]);
    expect(answer.exit, answer.stderr).toBe(0);
  }
  const wordsFile = join(root, 'post-approval.txt');
  writeFileSync(wordsFile, WORDS);
  const signed = await cli(root, ['signoff', 'post-interview', root, '--by', 'synthetic-owner',
    '--owner-chat', wordsFile, '--said-at', new Date(Date.now() - 1000).toISOString(), '--relayed-by', 'synthetic-operator']);
  expect(signed.exit, signed.stderr).toBe(0);
  const next = await cli(root, ['next', root]);
  expect(next.exit, next.stderr).toBe(0);
  expect(next.stdout).toContain('advance');
  const post = await cli(root, ['advance', 'direction', root]);
  expect(post.exit, post.stderr).toBe(0);
  const move = await cli(root, ['next', root]);
  expect(move.exit, move.stderr).toBe(0);
  expect(move.stdout).toContain('camera');
  await checked(root);
}, 60_000);
