import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectItems, type CheckReport } from '../src/check.ts';
import { jobHash } from '../src/job-outbox.ts';
import { obj } from './fixtures.ts';
import type { JsonObject } from '../src/templates.ts';
import { CLI, roots, receipt, cleanupJobs, WORDS, read, cli, open, publication, synthetic, checked, reviseAfterAnswer, unchanged, stampOptionSet } from './record-job-path-fixture.ts';

afterEach(cleanupJobs);

test.each(['rigging-interview', 'post-interview'])('first unanswered %s question can be published before the interview is complete', async stage => {
  const root = synthetic(stage);
  const project = read(root);
  const question = stage === 'rigging-interview' ? 'motion' : 'camera_depth';
  const item = collectItems(project, { collection: null }).find(item => item.id === question)!;
  const binding = obj(obj(item.raw).choice).set as JsonObject;
  const set = JSON.parse(readFileSync(join(root, String(binding.path)), 'utf8')) as JsonObject;
  item.record.guide = null;
  writeFileSync(join(root, 'project.json'), JSON.stringify(project, null, 2) + '\n');
  set.id = 'first-pending';
  stampOptionSet(root, project, set);
  const path = 'evidence/interview/first-pending.json';
  writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
  const registered = await cli(root, ['interview-options', question, root, '--file', path]);
  expect(registered.exit, registered.stderr).toBe(0);
  await unchanged(root, 'retained-plan', 'JOB_RECORD_INCOMPLETE');
  const beforeCheck = await cli(root, ['interview', '--check', root, '--json']);
  const beforeCodes = JSON.parse(beforeCheck.stdout).refusals.map((finding: { code: string; path: string }) => [finding.code, finding.path]);
  expect(beforeCodes).toContainEqual(['INTERVIEW_INCOMPLETE', item.path]);
  const opened = await open(root, ['--question', question]);
  const afterCheck = await cli(root, ['interview', '--check', root, '--json']);
  const afterCodes = JSON.parse(afterCheck.stdout).refusals.map((finding: { code: string; path: string }) => [finding.code, finding.path]);
  expect(afterCodes).toEqual(beforeCodes);
  expect(afterCheck.exit).toBe(beforeCheck.exit);
  receipt({ control: 'ordinary-check-parity-before-after-record-publication', stage, beforeCodes, afterCodes, beforeExit: beforeCheck.exit, afterExit: afterCheck.exit });
  const shown = await publication(root, opened.url, 0);
  expect(shown.asks).toEqual([]);
  const wordsFile = join(root, 'first-pending-words.txt');
  writeFileSync(wordsFile, WORDS);
  const picks = (set.asks as JsonObject[]).flatMap(ask => ['--pick', `${String(ask.id)}=${String(obj((ask.options as JsonObject[])[0]).id)}`]);
  const ingested = await cli(root, [
    'interview-answer', question, root,
    '--set', path,
    '--sha256', jobHash(readFileSync(join(root, path))),
    '--by', 'synthetic-owner',
    '--owner-chat', wordsFile,
    '--said-at', new Date(Date.now() - 1_000).toISOString(),
    '--relayed-by', 'synthetic-operator',
    ...picks,
  ]);
  expect(ingested.exit, ingested.stderr).toBe(0);
  const step = stage === 'rigging-interview' ? 'motion' : 'camera';
  await reviseAfterAnswer(root, step, `The ${step} definition still fits the recorded synthetic choice.`);
  await checked(root);
}, 30_000);

test('#1429 --questions publishes unanswered parts choices under a proposed parts plan', async () => {
  const container = realpathSync(mkdtempSync(join(tmpdir(), 'create-pending-parts-')));
  const root = join(container, 'project');
  roots.push(root, container);
  const initialized = Bun.spawnSync([process.execPath, CLI, 'init', root, '--no-install', '--owner-language', 'en',
    '--painting', join(import.meta.dir, '../templates/example-current/inputs/painting.png'),
    '--origin', 'Synthetic painting.', '--projects-root', container]);
  expect(initialized.exitCode, initialized.stderr.toString()).toBe(0);
  mkdirSync(join(root, 'plans'));
  writeFileSync(join(root, 'plans/parts.md'), 'Build a standing character and preserve the paint.\n');
  const plan = await cli(root, ['plan', 'propose', 'parts', root, '--file', 'plans/parts.md', '--by', 'agent']);
  expect(plan.exit, plan.stderr).toBe(0);

  const project = read(root);
  mkdirSync(join(root, 'evidence/interview'), { recursive: true });
  const questions = ['rig_type', 'reference'];
  for (const question of questions) {
    const filename = `example-${question.replaceAll('_', '-')}.json`;
    const set = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-interview-options', filename), 'utf8')) as JsonObject;
    stampOptionSet(root, project, set);
    const path = `evidence/interview/${filename}`;
    writeFileSync(join(root, path), JSON.stringify(set));
    const registered = await cli(root, ['interview-options', question, root, '--file', path]);
    expect(registered.exit, registered.stderr).toBe(0);
  }

  const { url } = await open(root, ['--questions']);
  const { head, asks } = await publication(root, url, 0);
  expect(head.source).toMatchObject({ subject: 'option-set', selection: { sets: questions.map(questionId => ({ questionId })) } });
  expect(asks).toEqual([]);
  for (const question of questions) {
    expect(collectItems(read(root), { collection: null }).find(item => item.id === question)).toMatchObject({
      state: { state: 'silent' }, record: { pending_options: expect.any(Object) },
    });
  }
  const check = await cli(root, ['interview', '--check', root, '--json']);
  expect(check.exit).toBe(1);
  expect((JSON.parse(check.stdout) as CheckReport).refusals).toContainEqual(expect.objectContaining({
    code: 'INTERVIEW_VALUE_UNANSWERED', path: 'interview.framing[rig_type].answer',
  }));
}, 30_000);

test('post-interview --questions opens two pending sets on the same rig', async () => {
  const root = synthetic('post-interview');
  const project = read(root);
  project.scenes = [];
  const rigVersion = 2;
  const questions = ['camera_depth', 'post_timing'];
  const items = collectItems(project, { collection: null });
  const sets = questions.map(question => {
    const item = items.find(item => item.id === question)!;
    const binding = obj(obj(item.raw).choice).set as JsonObject;
    const set = JSON.parse(readFileSync(join(root, String(binding.path)), 'utf8')) as JsonObject;
    item.record.guide = null;
    return set;
  });
  writeFileSync(join(root, 'project.json'), JSON.stringify(project, null, 2) + '\n');
  for (const set of sets) {
    set.id = `grouped-${set.question}`;
    stampOptionSet(root, project, set);
    expect(set.context).toMatchObject({ kind: 'rig', rig_version: rigVersion });
    const path = `evidence/interview/${set.id}.json`;
    writeFileSync(join(root, path), JSON.stringify(set, null, 2) + '\n');
    const registered = await cli(root, ['interview-options', String(set.question), root, '--file', path]);
    expect(registered.exit, registered.stderr).toBe(0);
  }

  const { url } = await open(root, ['--questions']);
  const { head, asks, base, headers } = await publication(root, url, 0);
  expect(asks).toEqual([]);
  const response = await fetch(`${base}publications/${head.publicationId}`, { headers });
  expect(response.status).toBe(200);
  const display = await response.json() as { ok: boolean; value: unknown };
  expect(display.ok).toBe(true);

  // Exercise Review's shipped client preparation against the live HTTP routes.
  const { prepareJobInspection } = await import(new URL('../web/job-session.ts', import.meta.resolve('@rig-c/review/job-host')).href) as {
    prepareJobInspection(display: unknown, signal: AbortSignal): Promise<{
      interview: { questions: { set: JsonObject }[] } | null;
      dispose(): void;
    }>;
  };
  const browserGlobals = ['location', 'document'] as const;
  const originals = browserGlobals.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  Object.defineProperties(globalThis, {
    location: { configurable: true, value: { origin: url.origin } },
    document: { configurable: true, value: { createElement: () => ({}) } },
  });
  try {
    const prepared = await prepareJobInspection(display.value, AbortSignal.timeout(5_000));
    try {
      expect(prepared.interview?.questions.map(({ set }) => ({
        question: set.question, id: set.id, rig: obj(set.context).rig_version,
      }))).toEqual(sets.map(set => ({ question: set.question, id: set.id, rig: rigVersion })));
    } finally {
      prepared.dispose();
    }
  } finally {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}, 30_000);
