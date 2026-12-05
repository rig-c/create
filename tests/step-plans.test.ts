import { afterEach, expect, test } from 'bun:test';
import { ok } from 'node:assert/strict';
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { DERIVED_PLAN_SINCE } from '../src/derived-plan.ts';
import { freshProjectRecord, writePackageJson } from '../src/init.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { interviewCommand as interviewRead } from '../src/interview.ts';
import { Refusal } from '../src/refusal.ts';
import { INTERVIEW_VALUE_READERS, STEP_PLAN_SCHEMA, VALUE_QUESTIONS } from '../src/stages.ts';
import { INTERVIEW_VALUE_UNANSWERED_SINCE } from '../src/step-plans.ts';
import { interviewDecisionCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import type { JsonObject } from '../src/templates.ts';
import { main } from '../src/cli.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';
import { advanceCommand, interviewCommand, planCommand, testClock } from './clock.ts';
import { arr, fixture, obj, step } from './fixtures.ts';
import { cli as spawnCli, clockedCli, gitEnv, run, tempDir } from './helpers.ts';
import { withPartsCheck } from './parts-check-fixture.ts';

const REPO = join(import.meta.dir, '..');
const CHAIN_DIR = join(REPO, 'templates/example-chain');
const PLAN_TEXT = 'Across the whole figure I will cut the parts along the painted outlines, because the joints read clearly there.\n';

afterEach(() => testClock.reset());

function quiet<T>(run: () => T): T {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try { return run(); } finally { process.stdout.write = write; }
}

/** A fresh init record with its painting registered, as the agent first meets it. */
function freshProject(): string {
  const dir = join(tempDir(), 'synthetic-fresh');
  mkdirSync(join(dir, 'inputs'), { recursive: true });
  mkdirSync(join(dir, 'evidence'));
  writeFileSync(join(dir, 'project.json'), JSON.stringify(freshProjectRecord('synthetic-fresh', testClock.now())));
  cpSync(join(CHAIN_DIR, 'inputs/painting.png'), join(dir, 'inputs/painting.png'));
  expect(quiet(() => main(['input', 'add', 'inputs/painting.png', dir, '--origin', 'synthetic source'], testClock.now()))).toBe(0);
  return dir;
}

function stepPlans(dir: string): JsonObject[] {
  return arr(obj(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).interview).step_plans).map(obj);
}

function refusalOf(run: () => unknown): Refusal {
  try { run(); } catch (error) { if (error instanceof Refusal) return error; throw error; }
  throw new Error('expected a refusal');
}

test('next on a fresh project offers the parts plan and the uncovered chat questions', () => {
  const dir = freshProject();
  const report = nextProject(dir, testClock.now());
  const optionMoves = report.moves.filter(move => move.command?.startsWith('rig-create interview-options '));
  expect(optionMoves.map(move => move.command!.split(' ')[2])).toEqual(['rig_type', 'reference', 'seethrough', 'assemble']);
  expect(optionMoves.every(move => move.act.includes("owner's pick in chat"))).toBe(true);
  expect(report.moves.some(move => move.command?.includes('interview-answer'))).toBe(false);
  const move = report.moves.find(move => move.field === 'interview.step_plans');
  expect(move).toMatchObject({ role: 'agent', awaits: 'interview.step_plans[step=parts]' });
  expect(move?.command).toStartWith('rig-create plan propose parts ');
  expect(report.moves.filter(move => move.field === 'interview.step_plans')).toHaveLength(1);
});

test('plan propose binds the plan and inputs by sha256 and answers the step questions', () => {
  const dir = freshProject();
  mkdirSync(join(dir, 'plans'));
  writeFileSync(join(dir, 'plans/parts.md'), PLAN_TEXT);
  const before = checkProject(dir, undefined, { now: testClock.now() });
  expect(before).toMatchObject({ stage: 'parts', effective_stage: 'parts' });
  expect(checkProject(dir, undefined, { now: testClock.now(), rawStageReport: true }).effective_stage).toBe('interview');
  expect(before.refusals.filter(r => r.code === 'INTERVIEW_INCOMPLETE').length).toBeGreaterThan(0);
  const result = planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']);
  expect(result.exit).toBe(0);
  const [entry] = stepPlans(dir);
  const painting = readFileSync(join(dir, 'inputs/painting.png'));
  expect(entry).toMatchObject({
    schema: STEP_PLAN_SCHEMA, step: 'parts', path: 'plans/parts.md', bytes: Buffer.byteLength(PLAN_TEXT),
    sha256: createHash('sha256').update(PLAN_TEXT).digest('hex'), by: 'agent', feedback: [],
    inputs: [{ path: 'inputs/painting.png', sha256: createHash('sha256').update(painting).digest('hex') }],
  });
  const report = checkProject(dir, undefined, { now: testClock.now() });
  expect(report.refusals.filter(r => r.code === 'INTERVIEW_INCOMPLETE')).toEqual([]);
  expect(report.refusals.filter(r => r.code.startsWith('STEP_PLAN_'))).toEqual([]);
  expect(checkProject(dir, undefined, { now: testClock.now(), rawStageReport: true }).effective_stage).toBe('parts');
  // The same bytes again are a no-op; next no longer asks for the parts plan.
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']).exit).toBe(0);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(nextProject(dir, testClock.now()).moves.some(move => move.field === 'interview.step_plans')).toBe(false);

  // Editing the plan leaves feedback bound to the old bytes; check warns until it is proposed again.
  writeFileSync(join(dir, 'plans/parts.md'), `${PLAN_TEXT}Hands stay one rigid piece.\n`);
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(w => w.code)).toContain('STEP_PLAN_STALE');
  testClock.set(testClock.now() + 60_000);
  expect(planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']).exit).toBe(0);
  expect(stepPlans(dir)).toHaveLength(2);
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(w => w.code)).not.toContain('STEP_PLAN_STALE');
});

test('plan propose refuses a file outside the project and leaves the record unchanged', () => {
  const dir = freshProject();
  const outside = join(tempDir(), 'plan.md');
  writeFileSync(outside, PLAN_TEXT);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(refusalOf(() => planCommand(['propose', 'parts', dir, '--file', outside, '--by', 'agent'])).code).toBe('STEP_PLAN_FILE_INVALID');
  expect(refusalOf(() => planCommand(['propose', 'bones', dir, '--file', outside, '--by', 'agent'])).code).toBe('PLAN_OPTION_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('plan feedback attaches relayed chat and Review comments to the plan it was made about', () => {
  const dir = freshProject();
  mkdirSync(join(dir, 'plans'));
  writeFileSync(join(dir, 'plans/parts.md'), PLAN_TEXT);
  const words = join(dir, 'evidence/words.txt');
  writeFileSync(words, 'Keep the sleeves separate from the arms.');
  expect(refusalOf(() => planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner',
    '--said-at', testClock.iso(), '--relayed-by', 'synthetic-relay'])).code).toBe('STEP_PLAN_MISSING');
  planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']);
  const firstSha = stepPlans(dir)[0]!.sha256 as string;
  const saidAt = testClock.iso();
  testClock.set(testClock.now() + 1_000);
  expect(planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner', '--said-at', saidAt, '--relayed-by', 'synthetic-relay']).exit).toBe(0);
  expect(stepPlans(dir)[0]!.feedback).toEqual([{ source: 'owner chat, relayed', owner_words: 'Keep the sleeves separate from the arms.',
    by: 'owner', said_at: saidAt, relayed_by: 'synthetic-relay', at: testClock.iso(), relay_chronology_checked: true }]);

  // A comment on the earlier plan stays with it after a new proposal.
  writeFileSync(join(dir, 'plans/parts.md'), `${PLAN_TEXT}Sleeves are their own parts.\n`);
  testClock.set(testClock.now() + 1_000);
  planCommand(['propose', 'parts', dir, '--file', join(dir, 'plans/parts.md'), '--by', 'agent']);
  testClock.set(testClock.now() + 1_000);
  expect(planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner', '--said-at', saidAt,
    '--relayed-by', 'synthetic-relay', '--comment-id', 'comment-1', '--sha256', firstSha]).exit).toBe(0);
  const [first, second] = stepPlans(dir);
  expect(arr(first!.feedback).map(entry => obj(entry).source)).toEqual(['owner chat, relayed', 'review comment']);
  expect(obj(arr(first!.feedback)[1]).comment_id).toBe('comment-1');
  expect(second!.feedback).toEqual([]);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.filter(r => r.code.startsWith('STEP_PLAN_') || r.code.startsWith('OWNER_CHAT_'))).toEqual([]);

  // A said-at after the write is refused before any byte moves.
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(refusalOf(() => planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner',
    '--said-at', new Date(testClock.now() + 3_600_000).toISOString(), '--relayed-by', 'synthetic-relay', '--comment-id', 'comment-2'])).code).toBe('STEP_PLAN_FEEDBACK_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('plan feedback always enforces owner chat chronology against the selected plan', () => {
  const since = Date.parse('2026-12-04T04:00:00Z');
  testClock.set(since - 30 * 60_000);
  const dir = freshProject();
  proposeParts(dir, PLAN_TEXT);
  const firstSha = String(stepPlans(dir)[0]!.sha256);
  const beforeFirst = new Date(testClock.now() - 1).toISOString();

  testClock.set(since - 60_000);
  proposeParts(dir, `${PLAN_TEXT}Keep the sleeves separate from the arms.\n`);
  const currentAt = testClock.iso();
  const early = new Date(testClock.now() - 15 * 60_000).toISOString();
  const words = join(dir, 'evidence/words.txt');
  writeFileSync(words, 'Keep the joints visible.');
  const feedback = ['feedback', 'parts', dir, '--words-file', words, '--by', 'owner', '--relayed-by', 'operator'];

  const file = join(dir, 'project.json');
  const bytes = readFileSync(file);
  for (const recordedAt of [since - 1, since]) {
    testClock.set(recordedAt);
    expect(refusalOf(() => planCommand([...feedback, '--said-at', early])).code).toBe('STEP_PLAN_FEEDBACK_PREDATES_PLAN');
    expect(readFileSync(file)).toEqual(bytes);
    expect(refusalOf(() => planCommand([...feedback, '--said-at', beforeFirst, '--sha256', firstSha])).code).toBe('STEP_PLAN_FEEDBACK_PREDATES_PLAN');
    expect(readFileSync(file)).toEqual(bytes);
  }

  expect(planCommand([...feedback, '--said-at', early, '--sha256', firstSha]).exit).toBe(0);
  expect(planCommand([...feedback, '--said-at', currentAt]).exit).toBe(0);
  expect(planCommand([...feedback, '--said-at', testClock.iso()]).exit).toBe(0);
  expect(planCommand([...feedback, '--said-at', early, '--comment-id', 'comment-1']).exit).toBe(0);
  const [first, current] = stepPlans(dir);
  expect(first!.feedback).toMatchObject([{ said_at: early }]);
  expect(current!.feedback).toMatchObject([
    { said_at: currentAt }, { said_at: testClock.iso() }, { said_at: early, comment_id: 'comment-1' },
  ]);
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(w => w.code)).not.toContain('STEP_PLAN_FEEDBACK_PREDATES_PLAN');
});

test('check keys plan feedback chronology on the writer stamp', () => {
  const since = Date.parse('2026-12-04T04:00:00Z');
  testClock.set(since - 1);
  const dir = freshProject();
  proposeParts(dir, PLAN_TEXT);
  const words = join(dir, 'evidence/words.txt');
  writeFileSync(words, 'Keep the joints visible.');
  const saidAt = new Date(testClock.now() - 15 * 60_000).toISOString();
  expect(planCommand(['feedback', 'parts', dir, '--words-file', words, '--by', 'owner',
    '--said-at', testClock.iso(), '--relayed-by', 'operator']).exit).toBe(0);
  const file = join(dir, 'project.json');
  const bytes = readFileSync(file);
  const code = 'STEP_PLAN_FEEDBACK_PREDATES_PLAN';
  const path = 'interview.step_plans[0].feedback[0]';
  testClock.set(since + 1_000);
  const imported = obj(JSON.parse(bytes.toString('utf8')));
  const plan = obj(arr(obj(imported.interview).step_plans)[0]);
  const feedback = obj(arr(plan.feedback)[0]);
  feedback.said_at = saidAt;
  expect(feedback.relay_chronology_checked).toBe(true);
  delete feedback.relay_chronology_checked;
  feedback.at = testClock.iso();
  const legacy = checkProject(dir, imported, { now: testClock.now() });
  expect(legacy.warnings.filter(w => w.code === code)).toMatchObject([{ code, path }]);
  expect(legacy.refusals.map(r => r.code)).not.toContain(code);
  expect(readFileSync(file)).toEqual(bytes);

  feedback.relay_chronology_checked = true;
  const report = checkProject(dir, imported, { now: testClock.now() });
  expect(report.refusals.filter(r => r.code === code)).toMatchObject([{ code, path }]);
  expect(report.warnings.map(w => w.code)).not.toContain(code);
});

test('check refuses a malformed step plan by code', () => {
  const dir = freshProject();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  obj(project.interview).step_plans = [{ schema: STEP_PLAN_SCHEMA, step: 'parts', path: '../plan.md', sha256: 'x', bytes: 1, inputs: [], by: 'agent', at: testClock.iso(), feedback: [] },
    { schema: STEP_PLAN_SCHEMA, step: 'rigging', path: 'plans/rigging.md', sha256: 'a'.repeat(64), bytes: 1, inputs: [], by: 'agent', at: testClock.iso(), feedback: [{ source: 'review comment', words: 'x' }] }];
  const codes = checkProject(dir, project, { now: testClock.now() }).refusals.map(r => [r.code, r.path]);
  expect(codes).toContainEqual(['STEP_PLAN_INVALID', 'interview.step_plans[0]']);
  expect(codes).toContainEqual(['STEP_PLAN_FEEDBACK_INVALID', 'interview.step_plans[1].feedback[0]']);
});

test('an old project with answered option sets checks as before and next asks no step plan', () => {
  const report = checkProject(CHAIN_DIR, undefined, { now: testClock.now() });
  expect(report.refusals).toEqual([]);
  expect(report.warnings.filter(w => w.code.startsWith('STEP_PLAN_'))).toEqual([]);
  for (const name of ['0a-interview-options', '0b-plan-pending', '2-rigging-answers']) {
    const dir = join(CHAIN_DIR, 'checkpoints', name);
    expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.filter(r => r.code.startsWith('STEP_PLAN_'))).toEqual([]);
    expect(nextProject(dir, testClock.now()).moves.some(move => move.field === 'interview.step_plans')).toBe(false);
  }
});

/** Value-reading sites that are not readers of an answer's value: why each is exempt. */
const NOT_VALUE_READERS: Record<string, string> = {
  'check.ts assemble': 'checks for an assemble plan step when deciding whether Parts work is complete; reads only step id and status',
  'check.ts motion': 'checks for a rig-phase motion plan row before requiring the recorded render; reads only step id and phase',
  'check.ts turn': 'decides whether a turn waypoint exists and skips it in a stage-order rule; reads no value',
  'next.ts motion': 'checks for a rig-phase motion plan row when offering motion work; reads only step id and phase',
  'next.ts seethrough': 'checks step id, phase and status when deciding whether to offer a Layers binding move',
};
const GUIDE_IDS = ['rig_type', 'reference', 'seethrough', 'assemble', 'turn', 'bones', 'meshes', 'constraints', 'motion', 'camera_depth', 'post_timing', 'post_composition'];
const READ_SITE = /(\.id === |itemFor\(|resolvedValue\(|cited(?:Answer)?Values\(|\[\s*'camera'\s*,)/;
// Exact sites that map a step id or answer identity, without opening its value.
const DERIVED_METADATA_READS: Record<string, string[]> = {
  'check.ts': [
    "&& !(step.id === 'motion' && derivedStepKind(project, step) === 'motion')",
    "if (kind === 'parts' && steps.some(step => step.id === 'seethrough')) {",
    "const derivedLayers = outputSteps.find(step => step.id === 'seethrough' && derivedKind(step) === 'parts');",
  ],
  'derived-plan.ts': [
    "rests_on: [row.id === 'composition' ? 'post_composition' : row.id],",
    "if (step.id === 'turn' && step.phase === 'rig') {",
    "return rows.some(row => row.id === 'bones' && derivedStepKind(project, row) === 'rig') ? 'rig' : undefined;",
    "const turnStatus = (step: JsonObject) => step.id === 'turn' && step.phase === 'rig' ? journalStatus(step, 'rigging') : undefined;",
  ],
  'progress-writers.ts': [
    "const remedy = step.id === 'seethrough'",
  ],
  'stage-progress.ts': [
    "if (step.id === 'seethrough') entry.bound_layers_required = true;",
  ],
  'step-plans.ts': [
    "&& step === 'rigging' && (item.id === 'meshes' || item.id === 'turn')",
  ],
};

function valueReadSites(file: string, lines: string[]): string[] {
  return lines.flatMap(line => {
    if (!READ_SITE.test(line) || DERIVED_METADATA_READS[file]?.includes(line.trim())) return [];
    return GUIDE_IDS.filter(id => line.includes(`'${id}'`)).map(id => `${file} ${id}`);
  });
}

test('#1373 a metadata exclusion does not hide a new value read of the same question', () => {
  for (const [file, line, question] of [
    ['derived-plan.ts', 1, 'turn'],
    ['progress-writers.ts', 0, 'seethrough'],
    ['stage-progress.ts', 0, 'seethrough'],
    ['step-plans.ts', 0, 'meshes'],
    ['step-plans.ts', 0, 'turn'],
  ] as const) {
    const metadata = DERIVED_METADATA_READS[file]?.[line];
    ok(metadata, `Expected the metadata exclusion for ${file} ${question}`);
    expect(valueReadSites(file, [metadata])).toEqual([]);
    expect(valueReadSites(file, [metadata, `const value = resolvedValue(itemFor(ctx, '${question}'));`]))
      .toEqual([`${file} ${question}`]);
  }
});

test('#983 every source site that reads an interview value is listed in INTERVIEW_VALUE_READERS', () => {
  const src = join(REPO, 'src');
  const found = new Set<string>();
  for (const file of readdirSync(src).filter(name => name.endsWith('.ts') && name !== 'stages.ts')) {
    for (const site of valueReadSites(file, readFileSync(join(src, file), 'utf8').split('\n'))) found.add(site);
  }
  const listed = new Set(INTERVIEW_VALUE_READERS.map(reader => `${reader.file} ${reader.question}`));
  expect([...found].filter(site => !listed.has(site) && !(site in NOT_VALUE_READERS)).sort()).toEqual([]);
  expect([...listed].filter(site => !found.has(site)).sort()).toEqual([]);
  expect(VALUE_QUESTIONS).toEqual(['rig_type', 'assemble', 'turn', 'meshes', 'camera_depth', 'post_timing', 'post_composition']);
});

function proposeParts(dir: string, text: string): void {
  mkdirSync(join(dir, 'plans'), { recursive: true });
  writeFileSync(join(dir, 'plans/parts.md'), text);
  expect(planCommand(['propose', 'parts', dir, '--file', 'plans/parts.md', '--by', 'agent']).exit).toBe(0);
}

function decide(dir: string, question: string, value: unknown, quote: string): string {
  const files = join(tempDir(), 'decision');
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, 'why.md'), 'The plan states this value.\n');
  writeFileSync(join(files, 'value.json'), JSON.stringify(value));
  writeFileSync(join(files, 'quote.txt'), quote);
  return interviewDecisionCommand([question, dir, '--by', 'agent', '--reasoning-file', join(files, 'why.md'),
    '--value-file', join(files, 'value.json'), '--plan-quote-file', join(files, 'quote.txt')], testClock.now());
}

const PARTS_PLAN = `${PLAN_TEXT}This is a standing character with an idle loop.
The parts are projected from their core masks on a plain ground.
`;

test('#1379/#1495 next offers plan chat until feedback is recorded on that proposal', () => {
  const dir = freshProject();
  const text = `${PARTS_PLAN}I will ask the owner whether they have reference material.\n`;
  proposeParts(dir, text);
  const sha = createHash('sha256').update(text).digest('hex');
  const next = nextProject(dir, testClock.now());
  const field = 'interview.step_plans[0].feedback';
  const move = next.moves.find(move => move.field === field);
  expect(move?.act).toContain('ask it in chat');
  expect(move?.act).toContain('plans/parts.md');
  expect(move?.command).toContain(`rig-create plan feedback parts `);
  expect(move?.command).toContain(`--sha256 ${sha} --words-file '<words file>' --by '<owner>' --said-at '<ISO date>' --relayed-by '<operator>'`);
  expect(next.awaits).not.toContain(field);
  expect(next.moves.some(move => move.field.includes('[reference]'))).toBe(false);

  const words = join(dir, 'evidence/words.txt');
  const ownerWords = 'There is no reference material.';
  writeFileSync(words, ownerWords);
  const saidAt = testClock.iso();
  testClock.set(testClock.now() + 1_000);
  expect(planCommand(['feedback', 'parts', dir, '--sha256', sha, '--words-file', words, '--by', 'owner',
    '--said-at', saidAt, '--relayed-by', 'operator']).exit).toBe(0);
  expect(stepPlans(dir)[0]?.feedback).toMatchObject([{ source: 'owner chat, relayed', owner_words: ownerWords,
    by: 'owner', said_at: saidAt, relayed_by: 'operator' }]);
  expect(nextProject(dir, testClock.now()).moves.some(move => move.field === field)).toBe(false);

  writeFileSync(join(dir, 'plans/parts.md'), PARTS_PLAN);
  expect(nextProject(dir, testClock.now()).moves.some(move => move.field === field)).toBe(false);
  testClock.set(testClock.now() + 1_000);
  proposeParts(dir, `${text}Keep the synthetic reference in the same folder.\n`);
  expect(nextProject(dir, testClock.now()).moves.find(move => move.command?.startsWith('rig-create plan feedback parts ')))
    .toMatchObject({ field: 'interview.step_plans[1].feedback' });
  expect(stepPlans(dir)[0]?.feedback).toMatchObject([{ owner_words: ownerWords }]);
});

test('a current plan stops offering a covered question with a retained pending set', () => {
  const dir = freshProject();
  const projectPath = join(dir, 'project.json');
  const project = obj(JSON.parse(readFileSync(projectPath, 'utf8')));
  const path = 'evidence/interview/reference.json';
  const set = obj(JSON.parse(readFileSync(join(CHAIN_DIR, path), 'utf8')));
  set.drafted_at = testClock.iso();
  set.context = optionContext(project, 'interview', testClock.now(), dir);
  mkdirSync(join(dir, 'evidence/interview'));
  writeFileSync(join(dir, path), JSON.stringify(set));
  interviewOptionsCommand(['reference', dir, '--file', path], testClock.now());
  const before = nextProject(dir, testClock.now());
  expect(before.moves.some(move => move.command?.startsWith('rig-create interview-answer reference '))).toBe(true);

  proposeParts(dir, PARTS_PLAN);
  const after = nextProject(dir, testClock.now());
  expect(after.moves.some(move => move.field.includes('[reference]') || move.awaits.includes('[reference]'))).toBe(false);
  expect(after.moves.filter(move => move.command?.includes('--plan-quote-file'))).toHaveLength(2);
  const saved = obj(JSON.parse(readFileSync(projectPath, 'utf8')));
  const reference = arr(obj(saved.interview).framing).map(obj).find(item => item.id === 'reference');
  expect(reference?.pending_options).toMatchObject({ path });
});

test('#983 under a step plan next offers each value question and interview-decision records it as a delegation', () => {
  const dir = freshProject();
  proposeParts(dir, PARTS_PLAN);
  const offered = nextProject(dir, testClock.now()).moves;
  expect(offered.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);
  const moves = offered.filter(move => move.command?.includes('--plan-quote-file'));
  expect(moves.map(move => move.awaits).sort()).toEqual(['interview.framing[rig_type].answer', 'interview.waypoints[assemble].guide'].sort());
  expect(moves.every(move => move.role === 'agent')).toBe(true);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  testClock.set(testClock.now() + 1000);
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks\non a plain ground.');
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  const sha = stepPlans(dir)[0]?.sha256;
  const assemble = obj(arr(obj(project.interview).waypoints).map(obj).find(w => w.id === 'assemble')?.guide);
  expect(assemble).toMatchObject({ delegated: true, by: 'agent', source: 'step plan', step_plan: { step: 'parts', sha256: sha },
    agent_decision: { by: 'agent', value: { project: 'core', ground: 'plain' } } });
  expect(arr(assemble.asks).map(obj).map(ask => ask.id)).not.toContain('ground');
  const report = checkProject(dir, undefined, { now: testClock.now() });
  const codes = [...report.refusals, ...report.warnings].map(f => f.code);
  for (const code of ['INTERVIEW_CHOICE_REQUIRED', 'GUIDE_ASKS_MALFORMED', 'GUIDE_ASK_UNANSWERED', 'STEP_PLAN_VALUE_UNSAID', 'INTERVIEW_INCOMPLETE']) expect(codes).not.toContain(code);
  expect(nextProject(dir, testClock.now()).moves.filter(move => move.command?.includes('--plan-quote-file'))).toEqual([]);
});

test.each([
  ['matching substring', 'is a standing character', false],
  ['different whitespace', 'is a standing\n\tcharacter', false],
  ['lowercase initial', 'this is a standing character', true],
  ['uppercase substring', 'IS A STANDING CHARACTER', true],
  ['different punctuation', 'This is a standing character with an idle loop!', true],
] as const)('#1450 step-plan quote with %s checks against the current plan', (_label, quote, warns) => {
  const dir = freshProject();
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1000);
  expect(JSON.parse(decide(dir, 'rig_type', 'character.idle', quote)).plan_quote).toBe(quote);
  const report = checkProject(dir, undefined, { now: testClock.now() });
  expect(report.refusals.map(r => r.code)).not.toContain('STEP_PLAN_VALUE_UNSAID');
  const warnings = report.warnings.filter(w => w.code === 'STEP_PLAN_VALUE_UNSAID');
  expect(warnings.map(w => w.path)).toEqual(warns ? ['interview.framing[rig_type].answer'] : []);
  if (warns) expect(warnings[0]?.message).toContain('same case and punctuation');
});

test('#983 an absent plan quote warns and re-recording a matching quote clears it', () => {
  const dir = freshProject();
  const unplanned = refusalOf(() => decide(dir, 'rig_type', 'character.idle', 'anything'));
  expect(unplanned.code).toBe('STEP_PLAN_MISSING');
  proposeParts(dir, PARTS_PLAN);
  const before = readFileSync(join(dir, 'project.json'));
  expect(refusalOf(() => decide(dir, 'reference', 'none', 'anything')).code).toBe('INTERVIEW_OPTIONS_USAGE');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a game character.');
  const report = checkProject(dir, undefined, { now: testClock.now() });
  expect(report.warnings.filter(w => w.code === 'STEP_PLAN_VALUE_UNSAID').map(w => w.path)).toEqual(['interview.framing[rig_type].answer']);
  expect(report.refusals.map(r => r.code)).not.toContain('STEP_PLAN_VALUE_UNSAID');
  // Re-recording a step-plan value keeps the earlier one in history and clears the warning.
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(w => w.code)).not.toContain('STEP_PLAN_VALUE_UNSAID');
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  expect(arr(arr(obj(project.interview).framing).map(obj).find(f => f.id === 'rig_type')?.history)).toHaveLength(1);
});

test('#1495 re-proposing rigging warns on retained meshes and turn bindings even when their quotes still match', () => {
  const dir = freshProject();
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1_000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  const recordPath = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(recordPath, 'utf8'));
  const rigging = read();
  rigging.stage = 'rigging-interview';
  writeFileSync(recordPath, JSON.stringify(rigging));
  const propose = (id: string, text: string, stage = 'rigging'): void => {
    const file = `plans/${id}.md`;
    writeFileSync(join(dir, file), text);
    testClock.set(testClock.now() + 1_000);
    expect(planCommand(['propose', stage, dir, '--file', file, '--by', 'agent']).exit).toBe(0);
  };
  propose('motion', 'Keep a short synthetic idle loop.\n', 'motion');
  const meshesQuote = 'Keep the synthetic mesh rigid.';
  const turnQuote = 'Keep the painted view fixed.';
  const original = `${meshesQuote}\n${turnQuote}\n`;
  propose('rigging-v1', original);
  testClock.set(testClock.now() + 1_000);
  decide(dir, 'meshes', {}, meshesQuote);
  decide(dir, 'turn', { mode: 'fixed' }, turnQuote);
  const guides = (record: JsonObject) => arr(obj(record.interview).waypoints).map(obj)
    .filter(item => item.id === 'meshes' || item.id === 'turn');
  const initial = guides(read());
  expect(initial.map(item => item.id).sort()).toEqual(['meshes', 'turn']);
  const code = 'STEP_PLAN_VALUE_SUPERSEDED';
  const report = () => checkProject(dir, undefined, { now: testClock.now() });
  expect(report().warnings.map(warning => warning.code)).not.toContain(code);

  propose('rigging-v2', `${original}Retain the narrow side margin.\n`);
  const oldSha = stepPlans(dir).find(plan => plan.path === 'plans/rigging-v1.md')?.sha256;
  const newSha = stepPlans(dir).find(plan => plan.path === 'plans/rigging-v2.md')?.sha256;
  ok(typeof oldSha === 'string' && oldSha.length > 0, 'Expected the original rigging plan hash');
  ok(typeof newSha === 'string' && newSha.length > 0, 'Expected the revised rigging plan hash');
  expect(oldSha).not.toBe(newSha);
  expect(guides(read())).toEqual(initial);
  for (const item of initial) expect(obj(obj(item.guide).step_plan).sha256).toBe(oldSha);
  const revised = report();
  expect(revised.refusals).toEqual([]);
  expect(revised.warnings.map(warning => warning.code)).not.toContain('STEP_PLAN_VALUE_UNSAID');
  const superseded = revised.warnings.filter(warning => warning.code === code);
  expect(superseded.map(warning => warning.path)).toEqual([
    'interview.waypoints[meshes].guide.step_plan', 'interview.waypoints[turn].guide.step_plan',
  ]);

  testClock.set(testClock.now() + 1_000);
  for (const [question, value, quote] of [['meshes', {}, meshesQuote], ['turn', { mode: 'fixed' }, turnQuote]] as const) {
    const warning = superseded.find(item => item.path === `interview.waypoints[${question}].guide.step_plan`);
    const command = warning?.message.match(/\brig-create (interview-decision .+)$/)?.[1];
    ok(command, `Expected a remedy command for ${question}`);
    const reasoningFile = join(dir, 'evidence/why.md');
    const valueFile = join(dir, 'evidence/value.json');
    const quoteFile = join(dir, 'evidence/quote.txt');
    writeFileSync(reasoningFile, 'The plan states this value.\n');
    writeFileSync(valueFile, JSON.stringify(value));
    writeFileSync(quoteFile, quote);
    const placeholders: Record<string, string> = {
      '<project-dir>': dir,
      '<why.md>': reasoningFile,
      '<value.json>': valueFile,
      '<plan sentence>': quoteFile,
    };
    const argv = (command.match(/<[^>]+>|\S+/g) ?? []).map(arg => placeholders[arg] ?? arg);
    expect(cli(argv).code).toBe(0);
  }
  expect(report().warnings.map(warning => warning.code)).not.toContain(code);
  const refreshed = guides(read());
  expect(refreshed.map(item => item.id).sort()).toEqual(['meshes', 'turn']);
  for (const item of refreshed) {
    expect(obj(obj(item.guide).step_plan).sha256).toBe(newSha);
    const oldGuide = obj(initial.find(previous => previous.id === item.id)?.guide);
    expect(arr(item.history)).toContainEqual(oldGuide);
  }
});

function cli(argv: string[]): { code: number; stderr: string } {
  let stderr = '';
  const err = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => { stderr += String(chunk); return true; }) as typeof process.stderr.write;
  try { return { code: quiet(() => main(argv, testClock.now())), stderr }; } finally { process.stderr.write = err; }
}

test('#997 a step-plan value recorded after a dependent step marks that step for revision', () => {
  const dir = freshProject();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'rigging-interview';
  writeFileSync(file, JSON.stringify(project));
  const plan = join(dir, 'rigging.md');
  const quote = 'Keep the synthetic mesh rigid.';
  writeFileSync(plan, quote);
  expect(planCommand(['propose', 'rigging', dir, '--file', plan, '--by', 'agent']).exit).toBe(0);
  testClock.set(testClock.now() + 1000);
  expect(cli(['plan', 'add', 'meshes', dir, '--by', 'agent', '--phase', 'rig', '--order', '1',
    '--does', 'Draft the mesh.', '--produces', 'The synthetic mesh.',
    '--rests-on', 'meshes', '--bar', 'Keep the synthetic input.']).code).toBe(0);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'meshes', {}, quote);
  const report = checkProject(dir, undefined, { now: testClock.now() });
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'PLAN_STEP_PREDATES_ANSWER', path: 'plan.steps[meshes]',
  }));
});

function preparePartsPlan(dir: string): void {
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  for (const [id, order] of [['seethrough', '1'], ['assemble', '2']] as const) {
    expect(cli(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', order, '--does', 'work', '--produces', 'result',
      '--rests-on', id, '--bar', 'the parts check passes']).code).toBe(0);
  }
}

test('#1495 pending compact seethrough warns until its prepared Layers are bound', () => {
  const dir = freshProject();
  writePackageJson(dir, 'synthetic-fresh');
  expect(cli(['owner-language', 'set', 'en', dir]).code).toBe(0);
  expect(cli(['input', 'painting', 'inputs/painting.png', dir, '--projects-root', join(dir, '..')]).code).toBe(0);
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1_000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  testClock.set(testClock.now() + 1_000);
  expect(planCommand(['add', 'seethrough', dir, '--by', 'agent']).exit).toBe(0);

  const check = () => checkProject(dir, undefined, { now: testClock.now(), readOnly: true });
  const pending = check();
  const warning = expect.objectContaining({ code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' });
  expect(pending).toMatchObject({ ok: true, stage: 'parts', refusals: [], warnings: [warning] });
  expect(pending.bound_layers).toBeUndefined();

  cpSync(join(REPO, 'templates/example-current/inputs/layers'), join(dir, 'inputs/layers'), { recursive: true });
  expect(check().warnings).toEqual([warning]);
  testClock.set(testClock.now() + 1_000);
  expect(cli(['derived', 'add', dir, '--source', 'inputs/painting.png', '--file', 'inputs/layers']).code).toBe(0);
  expect(check()).toMatchObject({ ok: true, stage: 'parts', refusals: [], warnings: [], bound_layers: 'inputs/layers' });
});

test('#1423 compact add, revise and replace omit status and explicit progress refuses without writing', () => {
  testClock.set(Date.parse(DERIVED_PLAN_SINCE) + 1000);
  const dir = freshProject();
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  const move = nextProject(dir, testClock.now()).moves.find(row => row.command?.startsWith('rig-create plan add seethrough '));
  expect(move?.command).toBe(`rig-create plan add seethrough ${dir} --by agent`);
  expect(planCommand(['add', 'seethrough', dir, '--by', 'agent']).exit).toBe(0);
  const path = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(path, 'utf8'));
  const bytes = readFileSync(path);
  const stored = read();
  const row = step(stored, 'seethrough');
  expect(row).toMatchObject({
    id: 'seethrough', phase: 'rig', order: 1, rests_on: ['seethrough'],
  });
  expect(row).not.toHaveProperty('status');
  expect(refusalOf(() => stepStatusCommand(['seethrough', 'in-progress', dir, '--by', 'agent'], testClock.now())).code)
    .toBe('STEP_STATUS_TRANSITION');
  expect(readFileSync(path)).toEqual(bytes);

  // A retained scalar and its journal still validate and remain in the archived definition.
  const baseline = checkProject(dir, stored, { now: testClock.now(), readOnly: true }).refusals;
  row.status_history = [stepStatusEntry(row, 'in-progress', 'agent', testClock.now())];
  row.status = 'in-progress';
  writeFileSync(path, JSON.stringify(stored));
  expect(checkProject(dir, stored, { now: testClock.now(), readOnly: true }).refusals).toEqual(baseline);
  const unlinked = structuredClone(stored);
  step(unlinked, 'seethrough').status = 'done';
  expect(checkProject(dir, unlinked, { now: testClock.now(), readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'STEP_STATUS_UNLINKED', path: 'plan.steps[seethrough].status' }));
  testClock.set(testClock.now() + 1000);
  expect(planCommand(['revise', 'seethrough', dir, '--by', 'agent', '--reason', 'Keep the existing layer plan.']).exit).toBe(0);
  const revised = read();
  const revisedRow = step(revised, 'seethrough');
  expect(revisedRow).not.toHaveProperty('status');
  expect(revisedRow.status_history).toEqual(row.status_history!);
  expect(obj(arr(obj(revised.plan).replaced)[0])).toMatchObject({ action: 'revised', step: row });

  testClock.set(testClock.now() + 1000);
  const prior = readFileSync(path);
  const replace = ['replace', 'seethrough', dir, '--by', 'agent'];
  expect(refusalOf(() => planCommand([...replace, '--phase', 'post'])).code).toBe('PLAN_OPTION_INVALID');
  expect(readFileSync(path)).toEqual(prior);
  expect(planCommand(replace).exit).toBe(0);
  const replaced = read();
  expect(step(replaced, 'seethrough')).not.toHaveProperty('status');
  expect(step(replaced, 'seethrough')).not.toHaveProperty('status_history');
  expect(obj(arr(obj(replaced.plan).replaced)[1])).toMatchObject({ action: 'removed', step: revisedRow });
  expect(checkProject(dir, replaced, { now: testClock.now(), readOnly: true }).refusals).toEqual(baseline);
});

test('#1423 an authored turn in a compact plan keeps its explicit exception status and note journal', () => {
  const dir = fixture(project => {
    const rows = arr(obj(project.plan).steps);
    const bones = step(project, 'bones');
    rows.splice(rows.indexOf(bones), 0, {
      id: 'turn', phase: 'rig', order: 2.5, rests_on: ['turn'], does: 'Review the turn recipe.',
      produces: 'A reviewed turn recipe.', bar: 'Keep the chosen view.', drafted_at: bones.drafted_at!, status: 'pending',
    });
  }, 'example-current/project.json');
  const path = join(dir, 'project.json');
  const note = join(dir, 'turn-note.txt');
  writeFileSync(note, 'The unused body dial stays in the turn recipe.\n');
  const args = ['turn', 'in-progress', dir, '--by', 'agent'];
  const bytes = readFileSync(path);
  expect(refusalOf(() => stepStatusCommand(args, testClock.now())).code).toBe('STEP_STATUS_TRANSITION');
  expect(readFileSync(path)).toEqual(bytes);
  const result = stepStatusCommand([...args, '--note-file', note, '--json'], testClock.now());
  expect(result.exit).toBe(0);
  const entry = JSON.parse(result.stdout) as JsonObject;
  const noteBytes = readFileSync(note);
  expect(entry).toMatchObject({ from_status: 'pending', status: 'in-progress', note: noteBytes.toString('utf8'),
    note_sha256: createHash('sha256').update(noteBytes).digest('hex') });
  expect(step(JSON.parse(readFileSync(path, 'utf8')), 'turn')).toMatchObject({ status: 'in-progress', status_history: [entry] });
});

test('#1373 a pre-cutoff plan keeps the archived next and interview check bytes', () => {
  // Golden output from train 1, with only the temporary project path normalized.
  testClock.set(Date.parse('2026-12-03T19:00:00Z'));
  const root = tempDir();
  const dir = join(root, 'synthetic');
  expect(spawnCli(['init', dir, '--no-install', '--owner-language', 'en', '--painting',
    join(REPO, 'templates/example-current/inputs/painting.png'), '--origin', 'Synthetic geometric painting.',
    '--projects-root', root], root, gitEnv()).code).toBe(0);
  const rigType = 'Build a standing idle character.';
  const assemble = 'Use core projection and keep the synthetic painted outlines.';
  proposeParts(dir, `${rigType} ${assemble}\n`);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', rigType);
  decide(dir, 'assemble', { project: 'core' }, assemble);
  const at = Date.parse('2026-12-04T00:00:00Z');
  const normalize = (value: string) => value.replaceAll(dir, '<project>');
  const next = nextCommand([dir], at);
  expect(next.exit).toBe(0);
  expect(normalize(next.stderr ?? '')).toBe('');
  expect(normalize(next.stdout)).toBe([
    'next: synthetic — stage: parts',
    'awaits: plan.steps',
    'moves (3):',
    "  [agent] (plan.steps -> plan.steps) rig-create plan add seethrough <project> --by agent --phase rig --order 1 --does '<work>' --produces '<result>' --rests-on seethrough --bar '<acceptance bar>'",
    '    unanswered by record: plan.steps',
    "  [agent] (plan.steps -> plan.steps) rig-create plan add assemble <project> --by agent --phase rig --order 2 --does '<work>' --produces '<result>' --rests-on assemble --bar '<acceptance bar>'",
    '    unanswered by record: plan.steps',
    "  [agent] (interview.step_plans[0].feedback -> interview.step_plans[0].feedback) rig-create plan feedback parts <project> --sha256 ca2964dc994c0d488895ea89b2383058d611f50aa17a7c5960752601fcb3e73a --words-file '<words file>' --by '<owner>' --said-at '<ISO date>' --relayed-by '<operator>'",
  ].join('\n'));
  const check = interviewRead(['--check', dir], at);
  expect(check.exit).toBe(0);
  expect(normalize(check.stderr ?? '')).toBe('');
  expect(normalize(check.stdout)).toBe([
    'interview --check: <project>',
    `  @rig-c/parts ${PINNED_PACKAGES['@rig-c/parts']} (CONFIG_SECTIONS): 7 waypoints (seethrough, assemble, bones, meshes, constraints, turn, motion), 1 post items`,
    '  stage parts',
    'clean: 0 warnings; the record is complete for stage parts',
    'invariants: 0 entries, 12 gaps (translated from the guide; not a rig check)',
  ].join('\n'));
});

function approvePartsPlan(dir: string): void {
  preparePartsPlan(dir);
  const words = join(tempDir(), 'words.txt');
  writeFileSync(words, 'Go ahead with the plan.\n');
  const sign = (stage: string) => {
    testClock.set(testClock.now() + 1000);
    return cli(['signoff', stage, dir, '--by', 'synthetic-owner', '--owner-chat', words,
      '--said-at', new Date(testClock.now() - 500).toISOString(), '--relayed-by', 'agent']);
  };
  expect(sign('interview').code).toBe(0);
  const signed = sign('plan-approved');
  expect(signed.stderr).not.toContain('SIGNOFF_ANSWERS_UNANSWERED');
  expect(signed.code).toBe(0);
}

test('#983 current sign-offs verify the plan revision that covered each question when signed', () => {
  const dir = freshProject();
  approvePartsPlan(dir);
  const signoffs = arr(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).signoffs).map(obj);
  expect(Object.keys(obj(signoffs.at(-1)?.answer_hashes)).sort()).toEqual(['assemble', 'seethrough']);
  expect(Object.keys(obj(signoffs[0]?.answer_hashes))).toContain('seethrough');
  expect(signoffs.map(signoff => signoff.stage)).toEqual(['interview', 'plan-approved']);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.map(r => r.code)).toEqual([]);
  // A changed plan is a new revision of every question it covers.
  testClock.set(testClock.now() + 1000);
  proposeParts(dir, `${PARTS_PLAN}The hair is cut into finer locks.\n`);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals).toEqual([]);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  expect(project.signoffs).toEqual(signoffs);

  const original = obj(arr(obj(project.interview).step_plans)[0]);
  original.sha256 = '0'.repeat(64);
  const refusals = checkProject(dir, project, { now: testClock.now() }).refusals;
  expect(refusals).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: 'SIGNOFF_ANSWERS_STALE', path: 'signoffs[1].answer_hashes[seethrough]' }),
    // #997: a delegated value also binds the plan revision that covered it.
    expect.objectContaining({ code: 'SIGNOFF_ANSWERS_STALE', path: 'signoffs[1].answer_hashes[assemble]' }),
  ]));
});

test('#1054 a fresh project records current parts and advances with a retained check', () => {
  const root = tempDir();
  const dir = join(root, "synthetic owner's project");
  const source = join(dir, 'inputs/source');
  const env = gitEnv({ name: 'Synthetic author', email: 'synthetic@example.test' });
  expect(spawnCli(['init', dir, '--no-install'], root, env).code).toBe(0);
  expect(run(['git', 'config', '--local', 'user.name', 'Synthetic author'], dir, env).code).toBe(0);
  expect(run(['git', 'config', '--local', 'user.email', 'synthetic@example.test'], dir, env).code).toBe(0);
  cpSync(join(REPO, 'templates/example-composed-direction/inputs/source'), source, { recursive: true });
  expect(cli(['input', 'add', 'inputs/source/painting.png', dir, '--origin', 'synthetic source', '--painting'])).toEqual({ code: 0, stderr: '' });
  preparePartsPlan(dir);
  expect(cli(['derived', 'add', dir, '--source', 'inputs/source/painting.png', '--file', 'inputs/source/layers']))
    .toEqual({ code: 0, stderr: '' });
  for (const id of ['seethrough', 'assemble']) {
    for (const status of ['in-progress', 'done']) {
      testClock.set(testClock.now() + 1000);
      expect(cli(['step-status', id, status, dir, '--by', 'agent'])).toMatchObject({ code: 0, stderr: '' });
    }
  }

  const projectFile = join(dir, 'project.json');
  const bytes = readFileSync(projectFile, 'utf8');
  expect(JSON.parse(bytes).current).toBeUndefined();
  const next = () => {
    const result = spawnCli(['next', dir, '--json'], root, env);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    return JSON.parse(result.stdout) as NextReport;
  };
  const fresh = next();
  expect(fresh.refusals).toEqual([]);
  const assembleMove = fresh.moves.find(move => move.command !== null);
  expect(assembleMove).toMatchObject({ role: 'producer', field: 'current.parts' });
  expect(assembleMove?.command).toContain('rig-parts assemble ');
  expect(fresh.moves.some(move => move.command?.startsWith('rig-create record parts '))).toBe(false);
  expect(fresh.moves.some(move => /draft-rig/.test(`${move.command} ${move.act}`))).toBe(false);
  expect(readFileSync(projectFile, 'utf8')).toBe(bytes);

  const config = 'inputs/source/config.json';
  const staged = 'outputs/parts.next';
  const partsBin = join(REPO, 'node_modules/@rig-c/parts/bin/rig-parts.cjs');
  const assembleAt = testClock.iso();
  const assembled = run([process.execPath, partsBin, 'assemble', '--source', 'inputs/source/painting.png',
    '--full', 'inputs/source/layers', '--config', config, '--out', staged], dir, {
    ...env, SOURCE_DATE_EPOCH: String(Math.trunc(testClock.now() / 1000)),
  });
  expect(assembled).toMatchObject({ code: 0, stderr: '' });
  expect(JSON.parse(readFileSync(join(dir, staged, 'run.json'), 'utf8'))).toMatchObject({
    started_at: assembleAt, finished_at: assembleAt,
  });
  expect(next().moves.find(move => move.field === 'current.parts')).toMatchObject({
    role: 'producer', command: expect.stringContaining('rig-parts check-parts '),
  });
  const checked = run([process.execPath, partsBin, 'check-parts', '--parts', `${staged}/rig`, '--out', `${staged}/check`], dir, env);
  expect(checked).toMatchObject({ code: 0, stderr: '' });
  expect(next().moves.find(move => move.field === 'current.parts')?.command).toContain(`--config ${config}`);
  expect(spawnCli(['record', 'parts', dir, '--from', staged, '--config', config], root, env))
    .toMatchObject({ code: 0, stderr: '' });

  // Run the printed commands unchanged, with the repository CLIs and the test clock.
  writeFileSync(join(root, 'rig-create'), '#!/bin/sh\nexec "$TEST_BUN" "$TEST_CLI" "$TEST_TIME" "$@"\n', { mode: 0o700 });
  const [clockedEntry, at] = clockedCli();
  const runOffered = (command: string) => run(['/bin/sh', '-c', command], root, {
    ...env, TEST_BUN: process.execPath, TEST_CLI: clockedEntry!, TEST_TIME: at!,
    PATH: [root, join(REPO, 'node_modules/.bin'), env.PATH].join(':'),
  });
  expect(next().moves.some(move => move.command?.includes('rig-parts check-parts '))).toBe(false);

  const snapshot = next().moves.find(move => move.command?.startsWith('rig-create structure-snapshot '));
  expect(snapshot?.role).toBe('agent');
  expect(next().moves.some(move => move.command?.startsWith('rig-create signoff parts-review '))).toBe(false);
  expect(spawnCli(['structure-snapshot', dir], root, env)).toMatchObject({ code: 0, stderr: '' });
  expect(next().moves.some(move => move.command?.startsWith('rig-create signoff parts-review '))).toBe(false);
  const advance = next().moves.find(move => move.field === 'stage')?.command;
  expect(advance).toContain('rig-create advance rigging ');
  expect(advance).toEndWith(' --retain-parts-check evidence/parts-check.json');
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals).toEqual([]);
  expect(runOffered(advance!)).toMatchObject({ code: 0, stderr: '' });
  const project = JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
  expect(project).toMatchObject({ stage: 'rigging', signoffs: [] });
  const evidence = obj(obj(arr(project.advances).at(-1)).parts_check);
  expect(evidence).toMatchObject({ parts: 'outputs/parts/rig', path: 'evidence/parts-check.json' });
  expect(evidence.sha256).toBe(createHash('sha256').update(readFileSync(join(dir, String(evidence.path)))).digest('hex'));
  const arrived = checkProject(dir, undefined, { now: testClock.now(), rawStageReport: true });
  expect(arrived.effective_stage).toBe('rigging-interview');
  expect(arrived.refusals.map(({ code, path }) => [code, path])).toEqual(
    ['bones', 'meshes', 'constraints', 'turn', 'motion'].map(id => ['INTERVIEW_INCOMPLETE', `interview.waypoints[${id}].guide`]),
  );
  const words = join(root, 'parts-approval.txt');
  writeFileSync(words, 'Approve the synthetic parts.\n');
  testClock.set(testClock.now() + 1000);
  expect(spawnCli(['signoff', 'parts-review', dir, '--by', 'synthetic-owner', '--owner-chat', words,
    '--said-at', testClock.iso(), '--relayed-by', 'agent'], root, env)).toMatchObject({ code: 0, stderr: '' });
  const signed = JSON.parse(readFileSync(projectFile, 'utf8')) as JsonObject;
  expect(signed.stage).toBe('rigging');
  expect(signed.advances).toEqual(project.advances!);
  expect(obj(arr(signed.signoffs).at(-1))).toMatchObject({
    stage: 'parts-review', target: { subject: 'current.parts' },
  });
});

test('#1054 numbered parts keep draft evidence moves', () => {
  const report = nextProject(join(CHAIN_DIR, 'checkpoints/1-parts-verdict'), testClock.now());
  expect(report.stage).toBe('parts');
  expect(report.refusals).toEqual([]);
  expect(report.moves.map(move => [move.role, move.field, move.awaits, move.command?.split(' ').slice(0, 2).join(' ')])).toEqual([
    ['agent', 'drafts[chain]', 'evidence/structure-chain.json', 'rig-create structure-snapshot'],
    ['producer', 'drafts[chain].parts', 'evidence/diff-components.json', 'rig-parts diff-components'],
  ]);
});

test('#997 re-recording a step-plan value with a step resting on it marks that step for revision instead of refusing', () => {
  const dir = freshProject();
  proposeParts(dir, PARTS_PLAN);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  expect(cli(['plan', 'add', 'assemble', dir, '--by', 'agent', '--phase', 'rig', '--order', '1', '--does', 'work', '--produces', 'result',
    '--rests-on', 'assemble', '--bar', 'the parts check passes']).code).toBe(0);
  testClock.set(testClock.now() + 1000);
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');
  const codes = checkProject(dir, undefined, { now: testClock.now() }).refusals.map(r => r.code);
  expect(codes).not.toContain('PLAN_STEP_PREDATES_ANSWER');
});

test('#983 without a covering plan a silent rests_on question still refuses the sign-off by code', () => {
  const dir = freshProject();
  const project = () => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  expect(refusalOf(() => selectAnswerHashes(dir, project(), { stage: 'plan-approved' }, ['seethrough'])).code).toBe('SIGNOFF_ANSWERS_UNANSWERED');
  proposeParts(dir, PARTS_PLAN);
  expect(Object.keys(obj(selectAnswerHashes(dir, project(), { stage: 'plan-approved' }, ['seethrough'])))).toEqual(['seethrough']);
  // A rigging question is not covered by the parts plan.
  expect(refusalOf(() => selectAnswerHashes(dir, project(), { stage: 'plan-approved' }, ['bones'])).code).toBe('SIGNOFF_ANSWERS_UNANSWERED');
});

test('#1323 check and advance refuse unanswered code-read values by code until interview-decision records them', () => {
  const dir = freshProject();
  cpSync(join(REPO, 'templates/example-current/package.json'), join(dir, 'package.json'));
  expect(cli(['input', 'painting', 'inputs/painting.png', dir]).code).toBe(0);
  expect(cli(['owner-language', 'set', 'en', dir]).code).toBe(0);

  proposeParts(dir, PARTS_PLAN);
  const nextAtParts = nextProject(dir, testClock.now());
  expect(nextAtParts.awaits).toEqual(expect.arrayContaining([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]));

  const checked = interviewCommand(['--check', dir]);
  expect(checked.exit).toBe(1);
  expect(checked.stdout).not.toContain('clean:');
  const report = checkProject(dir, undefined, { now: testClock.now() });
  expect(report.refusals.map(r => [r.code, r.path])).toEqual([
    ['INTERVIEW_VALUE_UNANSWERED', 'interview.framing[rig_type].answer'],
    ['INTERVIEW_VALUE_UNANSWERED', 'interview.waypoints[assemble].guide'],
  ]);
  expect(report.refusals[0]?.message).toContain('rig-create interview-decision rig_type');
  expect(report.refusals[1]?.message).toContain('rig-create interview-decision assemble');

  // The composed example uses the same synthetic painting as freshProject.
  cpSync(join(REPO, 'templates/example-composed-direction/inputs/source/layers'), join(dir, 'inputs/layers'), { recursive: true });
  expect(cli(['derived', 'add', dir, '--source', 'inputs/painting.png', '--file', 'inputs/layers']))
    .toEqual({ code: 0, stderr: '' });

  for (const [id, order] of [['seethrough', '1'], ['assemble', '2']] as const) {
    expect(cli(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', order, '--does', 'work', '--produces', 'result',
      '--rests-on', id, '--bar', '1 px']).code).toBe(0);
    for (const status of ['in-progress', 'done']) {
      testClock.set(testClock.now() + 1000);
      expect(cli(['step-status', id, status, dir, '--by', 'agent']).code).toBe(0);
    }
  }
  const partsFlags = withPartsCheck(dir);

  const projectFile = join(dir, 'project.json');
  const beforePartsAdvance = readFileSync(projectFile);
  const refusedPartsAdvance = refusalOf(() => advanceCommand(['rigging', dir, ...partsFlags]));
  expect(refusedPartsAdvance.code).toBe('INTERVIEW_VALUE_UNANSWERED');
  expect(refusedPartsAdvance.message).toContain('rig-create interview-decision');
  expect(readFileSync(projectFile)).toEqual(beforePartsAdvance);

  testClock.set(testClock.now() + 1000);
  decide(dir, 'rig_type', 'character.idle', 'This is a standing character with an idle loop.');
  testClock.set(testClock.now() + 1000);
  decide(dir, 'assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.');

  const cleanParts = interviewCommand(['--check', dir]);
  expect(cleanParts.exit).toBe(0);
  expect(cleanParts.stdout).toContain('clean: 0 warnings; the record is complete for stage parts');
  expect(advanceCommand(['rigging', dir, ...partsFlags]).exit).toBe(0);
  expect(JSON.parse(readFileSync(projectFile, 'utf8')).stage).toBe('rigging');

  const riggingPlan = 'Keep the painted view. Keep the synthetic torso rigid.\n';
  const motionPlan = 'Give the synthetic body a four-second loop.\n';
  writeFileSync(join(dir, 'plans/rigging.md'), riggingPlan);
  writeFileSync(join(dir, 'plans/motion.md'), motionPlan);
  testClock.set(testClock.now() + 1000);
  expect(planCommand(['propose', 'rigging', dir, '--file', 'plans/rigging.md', '--by', 'agent']).exit).toBe(0);
  testClock.set(testClock.now() + 1000);
  expect(planCommand(['propose', 'motion', dir, '--file', 'plans/motion.md', '--by', 'agent']).exit).toBe(0);
  for (const [index, id] of ['bones', 'meshes', 'constraints', 'motion'].entries()) {
    testClock.set(testClock.now() + 1000);
    expect(cli(['plan', 'add', id, dir, '--by', 'agent', '--phase', 'rig', '--order', String(index + 3),
      '--does', 'work', '--produces', 'result', '--rests-on', id, '--bar', '1 px']).code).toBe(0);
  }

  expect(interviewCommand(['--check', dir]).exit).toBe(1);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.map(r => [r.code, r.path])).toEqual([
    ['INTERVIEW_VALUE_UNANSWERED', 'interview.waypoints[meshes].guide'],
    ['INTERVIEW_VALUE_UNANSWERED', 'interview.waypoints[turn].guide'],
  ]);
  const beforeMotionAdvance = readFileSync(projectFile);
  expect(refusalOf(() => advanceCommand(['motion', dir])).code).toBe('INTERVIEW_VALUE_UNANSWERED');
  expect(readFileSync(projectFile)).toEqual(beforeMotionAdvance);

  testClock.set(testClock.now() + 1000);
  decide(dir, 'turn', { mode: 'fixed' }, 'Keep the painted view.');
  testClock.set(testClock.now() + 1000);
  decide(dir, 'meshes', {}, 'Keep the synthetic torso rigid.');
  // Revise the meshes step drafted before the meshes answer was recorded.
  testClock.set(testClock.now() + 1000);
  expect(cli(['plan', 'revise', 'meshes', dir, '--by', 'agent', '--reason', 'Matches the recorded rigid mesh decision.']).code).toBe(0);

  const cleanRigging = interviewCommand(['--check', dir]);
  expect(cleanRigging.exit).toBe(0);
  expect(cleanRigging.stdout).toContain('clean: 0 warnings; the record is complete for stage rigging');
  expect(advanceCommand(['motion', dir]).exit).toBe(0);
  expect(JSON.parse(readFileSync(projectFile, 'utf8')).stage).toBe('motion');
});

test('#1323 a later-stage project keeps naming unanswered code-read values in check and next', () => {
  const dir = join(tempDir(), 'later-stage');
  cpSync(join(REPO, 'templates/example-current'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const framing = arr(obj(project.interview).framing).map(obj);
  const waypoints = arr(obj(project.interview).waypoints).map(obj);
  framing.find(item => item.id === 'rig_type')!.answer = null;
  waypoints.find(item => item.id === 'turn')!.guide = null;
  project.signoffs = [];

  for (const stage of ['rigging', 'motion', 'direction', 'accepted'] as const) {
    project.stage = stage;
    writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
    const report = checkProject(dir, undefined, { now: testClock.now() });
    const unanswered = report.refusals.filter(r => r.code === 'INTERVIEW_VALUE_UNANSWERED').map(r => r.path);
    expect(unanswered).toEqual([
      'interview.framing[rig_type].answer',
      'interview.waypoints[turn].guide',
    ]);
    const next = nextProject(dir, testClock.now());
    expect(next.accepted).toBe(false);
    expect(next.refusals.filter(r => r.code === 'INTERVIEW_VALUE_UNANSWERED').map(r => r.field)).toEqual([
      'interview.framing[rig_type].answer',
      'interview.waypoints[turn].guide',
    ]);
    expect(next.awaits).toEqual(expect.arrayContaining([
      'interview.framing[rig_type].answer',
      'interview.waypoints[turn].guide',
    ]));
    expect(next.moves.filter(m => m.command?.includes('--plan-quote-file')).map(m => m.field)).toEqual([
      'interview.framing[rig_type].answer',
      'interview.waypoints[turn].guide',
    ]);
  }
});

test('#1323 step plans proposed before INTERVIEW_VALUE_UNANSWERED_SINCE warn with the same code and still offer decision moves', () => {
  const beforeSince = Date.parse(INTERVIEW_VALUE_UNANSWERED_SINCE) - 60_000;
  testClock.set(beforeSince);
  const dir = freshProject();
  expect(quiet(() => main(['owner-language', 'set', 'en', dir], testClock.now()))).toBe(0);
  proposeParts(dir, PARTS_PLAN);

  const afterSince = Date.parse(INTERVIEW_VALUE_UNANSWERED_SINCE) + 3_600_000;
  testClock.set(afterSince);
  const atParts = checkProject(dir, undefined, { now: testClock.now() });
  expect(atParts.refusals).toEqual([]);
  expect(atParts.warnings.filter(w => w.code === 'INTERVIEW_VALUE_UNANSWERED').map(w => w.path)).toEqual([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]);
  expect(interviewCommand(['--check', dir]).exit).toBe(0);

  // Even when a pre-SINCE record has already moved to a later stage, check warns and next offers the decision moves.
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'motion';
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
  const atMotion = checkProject(dir, undefined, { now: testClock.now() });
  expect(atMotion.refusals.filter(r => r.code === 'INTERVIEW_VALUE_UNANSWERED')).toEqual([]);
  expect(atMotion.warnings.filter(w => w.code === 'INTERVIEW_VALUE_UNANSWERED').map(w => w.path)).toEqual([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]);
  const next = nextProject(dir, testClock.now());
  expect(next.warnings?.filter(w => w.code === 'INTERVIEW_VALUE_UNANSWERED').map(w => w.path)).toEqual([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]);
  expect(next.moves.filter(m => m.command?.includes('--plan-quote-file')).map(m => m.field)).toEqual([
    'interview.framing[rig_type].answer',
    'interview.waypoints[assemble].guide',
  ]);
});

function rigPhysicsFiles(dir: string): { markdown: string; words: string; propose: string[]; relay: string[] } {
  const markdown = join(dir, 'rigging.md');
  const words = join(dir, 'evidence/rigging-words.txt');
  writeFileSync(markdown, 'Keep the painted silhouette. State the physics choice alongside the plan.\n');
  writeFileSync(words, 'Keep that silhouette in the rig.');
  return { markdown, words, propose: ['propose', 'rigging', dir, '--file', markdown, '--by', 'agent'],
    relay: ['feedback', 'rigging', dir, '--by', 'owner', '--relayed-by', 'operator'] };
}

test('#1521 earlier untyped feedback calls for a typed proposal before declaring physics without waiting for a reply', () => {
  const dir = freshProject();
  const { markdown, propose, relay, words } = rigPhysicsFiles(dir);
  expect(planCommand(propose).exit).toBe(0);
  expect(planCommand([...relay, '--words-file', words, '--said-at', testClock.iso()]).exit).toBe(0);
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(w => w.code))
    .not.toContain('STEP_PLAN_PHYSICS_FEEDBACK_UNTYPED');

  const path = join(dir, 'project.json');
  const before = readFileSync(path);
  const add = ['add', 'constraints', dir, '--by', 'agent'];
  for (const flag of ['--physics-required', '--no-physics-required']) {
    expect(refusalOf(() => planCommand([...add, flag])).code).toBe('PLAN_PHYSICS_FEEDBACK_REQUIRED');
    expect(readFileSync(path)).toEqual(before);
  }

  // Mutation control: the older writer could add an explicit row after this untyped feedback.
  const legacy = obj(JSON.parse(before.toString('utf8')));
  obj(legacy.plan).steps = [...arr(obj(legacy.plan).steps), { id: 'constraints', phase: 'rig', order: 5, rests_on: ['constraints'],
    bar: 'Record a valid current.rig output for this step.', drafted_at: testClock.iso(), physics_required: false }];
  const legacyReport = checkProject(dir, legacy, { now: testClock.now() });
  expect(legacyReport.warnings).toContainEqual(expect.objectContaining({
    code: 'STEP_PLAN_PHYSICS_FEEDBACK_UNTYPED', path: 'interview.step_plans[0].feedback[0]',
  }));
  expect(legacyReport.refusals.map(r => r.code)).not.toContain('STEP_PLAN_PHYSICS_FEEDBACK_UNTYPED');
  expect(readFileSync(path)).toEqual(before);

  const oldSaidAt = testClock.iso();
  testClock.set(testClock.now() + 1_000);
  writeFileSync(markdown, 'Keep the painted silhouette. No physics is required.\n');
  expect(planCommand([...propose, '--no-physics-required']).exit).toBe(0);
  expect(refusalOf(() => planCommand([...relay, '--owner-chat', words, '--said-at', oldSaidAt])).code)
    .toBe('STEP_PLAN_FEEDBACK_PREDATES_PLAN');
  const existingRefusals = checkProject(dir, undefined, { now: testClock.now() }).refusals;
  expect(planCommand([...add, '--no-physics-required']).exit).toBe(0);
  const unconfirmed = checkProject(dir, undefined, { now: testClock.now() });
  expect(unconfirmed.refusals).toEqual(existingRefusals);
  expect(unconfirmed.warnings).toContainEqual(expect.objectContaining({ code: 'PLAN_PHYSICS_FEEDBACK_UNRECORDED' }));
  expect(stepPlans(dir)[1]?.feedback).toEqual([]);
  writeFileSync(words, 'Keep the silhouette without physics.');
  expect(planCommand([...relay, '--owner-chat', words, '--said-at', testClock.iso()]).exit).toBe(0);
  expect(step(obj(JSON.parse(readFileSync(path, 'utf8'))), 'constraints')).toMatchObject({
    physics_required: false, physics_plan: { proposal: { index: 1 }, feedback: { index: 0 } },
  });
  expect(checkProject(dir, undefined, { now: testClock.now() }).warnings.map(row => row.code))
    .not.toContain('PLAN_PHYSICS_FEEDBACK_UNRECORDED');
});

test('#1521 typed feedback distinguishes declarations on the same Markdown and guards every row change', () => {
  const dir = freshProject();
  const { propose, relay, words } = rigPhysicsFiles(dir);
  const path = join(dir, 'project.json');
  const rowCommand = (action: string, ...args: string[]) => planCommand([action, 'constraints', dir, '--by', 'agent', ...args]);
  expect(planCommand([...propose, '--physics-required']).exit).toBe(0);
  expect(refusalOf(() => rowCommand('add', '--no-physics-required')).code).toBe('PLAN_PHYSICS_DECLARATION_MISMATCH');
  expect(rowCommand('add', '--physics-required').exit).toBe(0); // Typed, still no owner agreement required.
  const saidAt = testClock.iso();
  const relayed = obj(JSON.parse(planCommand([...relay, '--words-file', words, '--said-at', saidAt, '--json']).stdout));
  expect(relayed.physics_plan_sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(step(obj(JSON.parse(readFileSync(path, 'utf8'))), 'constraints').physics_plan).toMatchObject({
    proposal: { index: 0, sha256: relayed.physics_plan_sha256 }, feedback: { index: 0 },
  });

  const before = readFileSync(path);
  for (const action of ['revise', 'replace']) {
    expect(refusalOf(() => rowCommand(action, '--no-physics-required')).code).toBe('PLAN_PHYSICS_DECLARATION_MISMATCH');
    expect(readFileSync(path)).toEqual(before);
  }
  expect(refusalOf(() => rowCommand('remove')).code).toBe('PLAN_PHYSICS_FEEDBACK_REQUIRED');
  expect(readFileSync(path)).toEqual(before);

  testClock.set(testClock.now() + 1_000);
  expect(planCommand([...propose, '--no-physics-required']).exit).toBe(0);
  const [original, changed] = stepPlans(dir);
  expect(original?.sha256).toBe(changed?.sha256);
  expect(changed).toMatchObject({ physics_required: false, feedback: [] });
  const existingRefusals = checkProject(dir, undefined, { now: testClock.now() }).refusals;
  expect(rowCommand('revise', '--no-physics-required').exit).toBe(0);
  const revised = checkProject(dir, undefined, { now: testClock.now() });
  expect(revised.refusals).toEqual(existingRefusals);
  expect(revised.warnings).toContainEqual(expect.objectContaining({ code: 'PLAN_PHYSICS_FEEDBACK_UNRECORDED' }));
  expect(stepPlans(dir)[0]?.feedback).toEqual(original?.feedback);
  expect(stepPlans(dir)[1]?.feedback).toEqual([]);
  expect(refusalOf(() => planCommand([...relay, '--words-file', words, '--said-at', testClock.iso(),
    '--sha256', String(original!.sha256)])).code).toBe('STEP_PLAN_FEEDBACK_AMBIGUOUS');

  // Review comment relay retains its existing words-file route, with the same typed evidence.
  writeFileSync(words, 'Use this version without physics.');
  expect(planCommand([...relay, '--words-file', words, '--said-at', testClock.iso(), '--comment-id', 'synthetic-comment']).exit).toBe(0);
  const checked = checkProject(dir, undefined, { now: testClock.now() });
  expect(checked.refusals).toEqual(existingRefusals);
  expect(checked.warnings.map(r => r.code)).not.toContain('PLAN_PHYSICS_FEEDBACK_UNRECORDED');
  expect(step(obj(JSON.parse(readFileSync(path, 'utf8'))), 'constraints')).toMatchObject({
    physics_required: false, physics_plan: { proposal: { index: 1 }, feedback: { index: 0 } },
  });
  const noFlag = readFileSync(path);
  expect(refusalOf(() => rowCommand('replace')).code).toBe('PLAN_PHYSICS_FEEDBACK_REQUIRED');
  expect(readFileSync(path)).toEqual(noFlag);
});

test('#1521 deleting or editing authored physics evidence cannot make it an initial no-feedback declaration', () => {
  const dir = freshProject();
  const { propose, relay, words } = rigPhysicsFiles(dir);
  const path = join(dir, 'project.json');
  const revise = ['revise', 'constraints', dir, '--by', 'agent', '--no-physics-required'];
  expect(planCommand([...propose, '--no-physics-required']).exit).toBe(0);
  expect(planCommand([...relay, '--owner-chat', words, '--said-at', testClock.iso()]).exit).toBe(0);
  expect(planCommand(['add', 'constraints', dir, '--by', 'agent', '--no-physics-required']).exit).toBe(0);
  const original = readFileSync(path, 'utf8');
  const candidates: [string, (project: JsonObject) => void, string][] = [
    ['row binding', project => { delete step(project, 'constraints').physics_plan; }, 'plan.steps[constraints].physics_plan'],
    ['declaration', project => { delete step(project, 'constraints').physics_required; }, 'plan.steps[constraints].physics_required'],
    ['receipt', project => { delete obj(project.plan).rig_physics_declaration; }, 'plan.rig_physics_declaration'],
    ['row', project => { obj(project.plan).steps = []; }, 'plan.steps[constraints].physics_plan'],
    ['feedback', project => { obj(arr(obj(project.interview).step_plans)[0]).feedback = []; }, 'plan.rig_physics_declaration'],
  ];
  for (const [control, mutate, field] of candidates) {
    const candidate = obj(JSON.parse(original));
    mutate(candidate);
    const report = checkProject(dir, candidate, { now: testClock.now() });
    expect(report.refusals, control).toContainEqual(expect.objectContaining({ code: 'PLAN_PHYSICS_BINDING_INVALID', path: field }));
    if (control === 'feedback') {
      // Writer mutation control: a same-value revise must not replace the lost receipt with a no-feedback binding.
      const damaged = JSON.stringify(candidate);
      writeFileSync(path, damaged);
      expect(refusalOf(() => planCommand(revise)).code).toBe('PLAN_PHYSICS_BINDING_INVALID');
      expect(readFileSync(path, 'utf8')).toBe(damaged);
      writeFileSync(path, original);
    }
  }

  const lostStamp = obj(JSON.parse(original));
  const plan = obj(arr(obj(lostStamp.interview).step_plans)[0]);
  delete obj(arr(plan.feedback)[0]).physics_plan_sha256;
  expect(checkProject(dir, lostStamp, { now: testClock.now() }).refusals).toContainEqual(expect.objectContaining({
    code: 'STEP_PLAN_PHYSICS_FEEDBACK_INVALID', path: 'interview.step_plans[0].feedback[0].physics_plan_sha256',
  }));
  expect(readFileSync(path, 'utf8')).toBe(original);
});

test('#1521 a carried malformed relay is not cited and is still refused by check', () => {
  const dir = freshProject();
  const { propose, relay, words } = rigPhysicsFiles(dir);
  const path = join(dir, 'project.json');
  expect(planCommand([...propose, '--physics-required']).exit).toBe(0);
  expect(planCommand([...relay, '--owner-chat', words, '--said-at', testClock.iso()]).exit).toBe(0);
  // Mutation control: leave the exact proposal hash and dates intact but make the relay not the owner's.
  const candidate = obj(JSON.parse(readFileSync(path, 'utf8')));
  const plan = obj(arr(obj(candidate.interview).step_plans)[0]);
  obj(arr(plan.feedback)[0]).by = 'agent';
  const malformed = JSON.stringify(candidate);
  writeFileSync(path, malformed);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.map(r => r.code)).toContain('OWNER_CHAT_INVALID');
  expect(planCommand(['add', 'constraints', dir, '--by', 'agent', '--physics-required']).exit).toBe(0);
  const written = obj(JSON.parse(readFileSync(path, 'utf8')));
  const binding = obj(step(written, 'constraints').physics_plan);
  expect(binding.proposal).toMatchObject({ index: 0 });
  expect(binding.feedback).toBeUndefined();
  expect(stepPlans(dir)[0]?.feedback).toEqual(plan.feedback);
  expect(checkProject(dir, undefined, { now: testClock.now() }).refusals.map(r => r.code)).toContain('OWNER_CHAT_INVALID');
});
