import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckReport } from '../src/check.ts';
import { interviewDecisionCommand } from '../src/choice-writers.ts';
import { CHOICE_SPEC, OPTIONS_SPEC, choiceVerbatim, optionContext, selection, sha256 } from '../src/choices.ts';
import { freshProjectRecord, writePackageJson } from '../src/init.ts';
import { interviewCommand } from '../src/interview.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';
import { framing } from './fixtures.ts';
import { tempDir } from './helpers.ts';

const QUESTION = 'rig_type';
const ANSWER = `interview.framing[${QUESTION}].answer`;
const DECISION = `${ANSWER}.agent_decision`;
const CODE = 'FRAMING_DECISION_MISSING';
const DRAFTED = '2026-12-03T12:00:00.000Z';
const PICKED = '2026-12-03T12:01:00.000Z';
const DECIDED = Date.parse('2026-12-03T12:02:00.000Z');
const NOW = Date.parse('2026-12-03T12:03:00.000Z');

function fixture(pick: 'auto' | 'idle' | 'other', invalidPainting = true): string {
  const dir = tempDir();
  const project = freshProjectRecord('framing-decision', Date.parse(DRAFTED));
  project.owner = { language: 'en' };
  // An unrelated refusal must still block output moves while the framing choice can be completed.
  if (invalidPainting) project.painting = 'unregistered.png';
  const input = Buffer.from('Synthetic reference.');
  writeFileSync(join(dir, 'reference.txt'), input);
  project.inputs = [{ path: 'reference.txt', sha256: sha256(input), bytes: input.length, origin: 'fixture', at: DRAFTED }];
  const options: JsonObject[] = [
    { id: 'idle', kind: 'value', label: 'Idle', effect: 'Build an idle loop.', fragment: 'character.idle', recommended: true, reason: 'One looping move.' },
    { id: 'complex', kind: 'value', label: 'Complex', effect: 'Build several moves.', fragment: 'character.complex', recommended: false },
    { id: 'other', kind: 'other', label: 'Other', effect: 'Describe a different rig.', recommended: false },
    { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Let the agent decide.', recommended: false },
  ];
  const set: JsonObject = {
    schema: OPTIONS_SPEC, id: 'framing-options', question: QUESTION, stage: 'interview', drafted_by: 'agent', drafted_at: DRAFTED,
    context: optionContext(project, 'interview', Date.parse(DRAFTED)), assembly: { rule: 'single' },
    asks: [{ id: QUESTION, prompt: 'Which rig?', options }],
  };
  const setPath = 'evidence/interview/framing-options.json';
  const bytes = Buffer.from(JSON.stringify(set));
  mkdirSync(join(dir, 'evidence/interview'), { recursive: true });
  writeFileSync(join(dir, setPath), bytes);
  const option = options.find(candidate => candidate.id === pick)!;
  const words = pick === 'other' ? 'Something different.' : `I choose ${pick}.`;
  const picks: JsonObject[] = [{
    ask: QUESTION, option_id: pick, shown: { label: option.label!, effect: option.effect! },
    ...(pick === 'other' ? { other_text: words } : {}),
  }];
  const choice: JsonObject = { spec: CHOICE_SPEC, set: { path: setPath, sha256: sha256(bytes) }, picks };
  const selected = selection(set, choice);
  framing(project, QUESTION).answer = {
    delegated: selected.delegated, choice, asks: selected.asks, verbatim: choiceVerbatim(picks), by: 'owner', at: PICKED,
    source: OWNER_CHAT_SOURCE, owner_words: words, said_at: PICKED, relayed_by: 'operator',
    ...(selected.value === undefined ? {} : { value: selected.value }),
    ...(pick !== 'auto' ? {} : { agent_decision: { covers: QUESTION } }),
  };
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  writePackageJson(dir, 'framing-decision');
  return dir;
}

function inspect(dir: string) {
  const check = interviewCommand(['--check', dir, '--json'], NOW);
  const next = nextCommand([dir, '--json'], NOW);
  return { check, report: JSON.parse(check.stdout) as CheckReport, next: JSON.parse(next.stdout) as NextReport };
}

test('a framing Auto pick needs a finding and fragment move even when an unrelated refusal blocks output', () => {
  const dir = fixture('auto');
  const { check, report, next } = inspect(dir);
  expect(check.exit).toBe(1);
  expect(report.refusals).toContainEqual(expect.objectContaining({ code: 'INPUT_PAINTING_INVALID', path: 'painting' }));
  expect({
    finding: report.warnings.find(finding => finding.code === CODE),
    move: next.moves.find(move => move.awaits === DECISION),
  }).toMatchObject({
    finding: { code: CODE, path: DECISION, message: expect.stringContaining(`interview-decision ${QUESTION}`) },
    move: { role: 'agent', field: ANSWER, awaits: DECISION,
      command: `rig-create interview-decision ${QUESTION} ${shellWord(dir)} --by agent --reasoning-file '<file>' --fragment '${QUESTION}=<json>'` },
  });
  expect(next.refusals).toContainEqual(expect.objectContaining({ code: 'INPUT_PAINTING_INVALID' }));
  expect(next.awaits).toContain(DECISION);

  const reason = join(dir, 'reason.txt');
  const fragment = join(dir, 'fragment.json');
  writeFileSync(reason, 'One looping move.');
  writeFileSync(fragment, JSON.stringify('character.idle'));
  interviewDecisionCommand([QUESTION, dir, '--by', 'agent', '--reasoning-file', reason, '--fragment', `${QUESTION}=${fragment}`], DECIDED);

  const resolved = inspect(dir);
  expect(resolved.report.refusals).toEqual(report.refusals);
  expect(resolved.report.warnings.map(finding => finding.code)).not.toContain(CODE);
  expect(resolved.next.moves.some(move => move.awaits === DECISION)).toBe(false);
  expect(resolved.next.awaits).not.toContain(DECISION);
});

test('the regular interview offers the framing decision once', () => {
  const { report, next } = inspect(fixture('auto', false));
  expect(report.refusals.map(finding => finding.code)).not.toContain(CODE);
  expect(next.moves.filter(move => move.awaits === DECISION)).toHaveLength(1);
});

test.each(['idle', 'other'] as const)('a framing %s pick does not request an agent decision', pick => {
  const { report, next } = inspect(fixture(pick));
  expect(report.refusals.map(finding => finding.code)).not.toContain('INTERVIEW_CHOICE_INVALID');
  expect([...report.refusals, ...report.warnings].map(finding => finding.code)).not.toContain(CODE);
  expect(next.moves.some(move => move.command?.startsWith(`rig-create interview-decision ${QUESTION} `))).toBe(false);
});
