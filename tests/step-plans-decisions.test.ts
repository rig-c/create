import { afterEach, expect, test } from 'bun:test';
import { ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import type { JsonObject } from '../src/templates.ts';
import { planCommand, testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { CHAIN_DIR, freshProject, stepPlans, refusalOf, proposeParts, decisionArgs, decide, PARTS_PLAN, cli } from './step-plans-fixture.ts';

afterEach(() => testClock.reset());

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

test.each([
  ['rig_type', 'character.idle', 'This is a standing character with an idle loop.', 'interview.framing[rig_type].answer'],
  ['assemble', { project: 'core', ground: 'plain' }, 'The parts are projected from their core masks on a plain ground.', 'interview.waypoints[assemble].guide'],
] as const)('#1580 interview-decision prints the expected plan wording for a case-only %s mismatch', (question, value, sentence, path) => {
  for (const differs of [true, false]) {
    const dir = freshProject();
    proposeParts(dir, PARTS_PLAN);
    const quote = differs ? sentence.charAt(0).toLowerCase() + sentence.slice(1) : sentence;
    const result = cli(['interview-decision', ...decisionArgs(dir, question, value, quote)]);
    expect(result.code).toBe(0);
    if (differs) {
      expect(result.stderr).toStartWith(`rig-create: WARN STEP_PLAN_VALUE_UNSAID: ${path}:`);
      expect(result.stderr).toContain(JSON.stringify(sentence));
    } else {
      expect(result.stderr).toBe('');
    }
  }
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
