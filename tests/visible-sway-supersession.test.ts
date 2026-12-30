import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { activeOwnerRule, effectiveBar, entryReference, ownerRuleRows, producerBarFinding, referenceArgument } from '../src/plan-bar-amendments.ts';
import { planCommand } from '../src/plan-writers.ts';
import { arr, obj } from './fixtures.ts';
import { rule, samples, project, write, check, handoff, record, copy, stageReport, motionStage, ruledMotion, LATER, motionStep, barAmend, activeReference, failingRule, finishedMotion, findingCodes } from './visible-sway-fixture.ts';

test('a second entry superseding an already superseded owner rule is refused at the writer', () => {
  const dir = copy();
  failingRule(dir);
  const first = activeReference(dir);
  expect(planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], LATER).exit).toBe(0);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  expect(planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json'), '--supersedes', first]), LATER + 1000).exit).toBe(0);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', first, '--withdraw']), LATER + 2000))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SUPERSEDES_INVALID' }));
  write(dir, 'rule.json', { ...rule, threshold_px: 4 });
  expect(() => planCommand(barAmend(dir, 'Use four output pixels.', ['--rule-file', join(dir, 'rule.json')]), LATER + 2000))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_CONFLICT' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('A, then B superseding A, then C superseding B in one generation: replaying B appends nothing and C stays active', () => {
  const dir = copy();
  failingRule(dir);
  const a = activeReference(dir);
  const ruleFile = join(dir, 'rule.json');
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const commandB = barAmend(dir, 'Use three output pixels.', ['--rule-file', ruleFile, '--supersedes', a]);
  expect(planCommand(commandB, LATER).exit).toBe(0);
  const b = activeReference(dir);
  write(dir, 'rule.json', { ...rule, threshold_px: 4 });
  const commandC = barAmend(dir, 'Use four output pixels.', ['--rule-file', ruleFile, '--supersedes', b]);
  expect(planCommand(commandC, LATER + 1000).exit).toBe(0);
  const c = activeReference(dir);
  const entries = arr(obj(project(dir).plan).bar_amendments).map(obj);
  expect(entries.map(entry => entry.generation)).toEqual([0, 0, 0]);
  expect(new Set(entries.map(entry => referenceArgument(entryReference(entry)))).size).toBe(3);
  const bytes = readFileSync(join(dir, 'project.json'));
  // B's command, replayed byte for byte: its rule file and owner words again.
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const replayB = barAmend(dir, 'Use three output pixels.', ['--rule-file', ruleFile, '--supersedes', a]).filter(arg => arg !== '--json');
  const replayed = planCommand(replayB, LATER + 2000);
  expect(replayed.exit).toBe(0);
  expect(replayed.stdout).toBe(`plan: bar motion already recorded as ${b}; replaced by ${c}`);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(referenceArgument(entryReference(activeOwnerRule(project(dir), motionStep(dir), LATER + 2000)!))).toBe(c);
  expect(obj(activeOwnerRule(project(dir), motionStep(dir), LATER + 2000)!.rule).threshold_px).toBe(4);
});

test('a second entry naming A after B replaced it is refused, and replaying the active rule\'s own command is a no-op', () => {
  const dir = copy();
  failingRule(dir);
  const a = activeReference(dir);
  const ruleFile = join(dir, 'rule.json');
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const commandB = barAmend(dir, 'Use three output pixels.', ['--rule-file', ruleFile, '--supersedes', a]);
  expect(planCommand(commandB, LATER).exit).toBe(0);
  const b = activeReference(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  write(dir, 'rule.json', { ...rule, threshold_px: 4 });
  expect(() => planCommand(barAmend(dir, 'Use four output pixels.', ['--rule-file', ruleFile, '--supersedes', a]), LATER + 1000))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SUPERSEDES_INVALID', message: expect.stringContaining(`name ${b}`) }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const replayed = planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', ruleFile, '--supersedes', a]).filter(arg => arg !== '--json'), LATER + 2000);
  expect(replayed.exit).toBe(0);
  expect(replayed.stdout).toBe(`plan: bar motion already recorded as ${b}`);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('a finished step takes the owner\'s withdrawal: the acceptance row is withdrawn with the words and check is otherwise unchanged', () => {
  const dir = copy();
  finishedMotion(dir);
  const before = findingCodes(dir, LATER);
  const ruleEntry = entryReference(activeOwnerRule(project(dir), motionStep(dir), LATER)!);
  const result = planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']), LATER);
  expect(result.exit).toBe(0);
  const withdrawal = obj(arr(obj(project(dir).plan).bar_amendments).at(-1));
  expect(withdrawal).toMatchObject({ rule: null, verbatim: 'Drop the sway bar.' });
  expect(activeOwnerRule(project(dir), motionStep(dir), LATER)).toBeUndefined();
  const rows = ownerRuleRows(dir, project(dir), LATER);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.entry).toEqual(ruleEntry);
  expect(rows[0]).toMatchObject({ state: 'withdrawn', withdrawn_by: entryReference(withdrawal), words: 'Drop the sway bar.' });
  expect(findingCodes(dir, LATER)).toEqual(before);
});

test('a new rule on a finished step is refused by scope naming the reopen command, and applies once that command reopens it', () => {
  const dir = copy();
  finishedMotion(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const replace = () => barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json'), '--supersedes', activeReference(dir)]);
  const reopen = `rig-create plan revise motion ${dir} --by <operator> --reason <text>`;
  expect(() => planCommand(replace(), LATER)).toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SCOPE',
    message: expect.stringContaining(`a finished step takes a withdrawal of the owner's rule but not a new rule. Reopen it with ${reopen}`) }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(planCommand(['revise', 'motion', dir, '--by', 'operator', '--reason', 'Reopen the step for the owner\'s new rule.'], LATER).exit).toBe(0);
  const active = activeReference(dir);
  expect(planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json'), '--supersedes', active]), LATER + 1000).exit).toBe(0);
  expect(obj(activeOwnerRule(project(dir), motionStep(dir), LATER + 1000)!.rule).threshold_px).toBe(3);
  expect(producerBarFinding(dir, project(dir), motionStep(dir), LATER + 1000)?.code).toBe('VISIBLE_SWAY_THRESHOLD_MISMATCH');
});

test('plan remove names the exact withdraw command while the owner rule is active, and removes the step after the withdrawal', () => {
  const dir = copy();
  failingRule(dir);
  const reference = activeReference(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  expect(() => planCommand(['remove', 'motion', dir, '--by', 'agent'], LATER)).toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_SUBJECT_GONE',
    message: expect.stringContaining(`Withdraw first with the owner's words: rig-create plan bar-amend motion ${dir} --by <operator> --reason-file <file> --quote-file <file> --bar-file <file> --supersedes ${reference} --withdraw`) }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', reference, '--withdraw']), LATER).exit).toBe(0);
  expect(planCommand(['remove', 'motion', dir, '--by', 'agent'], LATER + 1000).exit).toBe(0);
  expect(arr(obj(project(dir).plan).steps).map(obj).some(row => row.id === 'motion')).toBe(false);
});

test('after the owner withdraws a rule, new owner words without supersedes record an active rule in the same generation', () => {
  const dir = copy();
  failingRule(dir);
  expect(planCommand(barAmend(dir, 'Drop the sway bar.', ['--supersedes', activeReference(dir), '--withdraw']), LATER).exit).toBe(0);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  const fresh = planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json')]), LATER + 1000);
  expect(fresh.exit).toBe(0);
  const entries = arr(obj(project(dir).plan).bar_amendments).map(obj);
  expect(entries.map(entry => entry.generation)).toEqual([0, 0, 0]);
  expect(entries.at(-1)).not.toHaveProperty('supersedes');
  const active = activeOwnerRule(project(dir), motionStep(dir), LATER + 1000)!;
  expect(active).toEqual(entries.at(-1)!);
  expect(obj(active.rule).threshold_px).toBe(3);
  expect(checkProject(dir, undefined, { now: LATER + 1000, readOnly: true }).refusals.filter(finding => finding.code.startsWith('BAR_AMENDMENT_'))).toEqual([]);
  const bytes = readFileSync(join(dir, 'project.json'));
  write(dir, 'rule.json', { ...rule, threshold_px: 4 });
  expect(() => planCommand(barAmend(dir, 'Use four output pixels.', ['--rule-file', join(dir, 'rule.json')]), LATER + 2000))
    .toThrow(expect.objectContaining({ code: 'BAR_AMENDMENT_CONFLICT' }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
});

test('a revise that lost its carry is refused in check and handoff; a version-one amendment across a revise reads as today', () => {
  const dir = copy();
  ruledMotion(dir);
  stageReport(dir, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(dir).exit).toBe(0);
  expect(planCommand(['revise', 'motion', dir, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], EXAMPLE_NOW).exit).toBe(0);
  const carried = project(dir);
  expect(arr(obj(carried.plan).bar_carries)).toHaveLength(1);
  delete obj(carried.plan).bar_carries;
  write(dir, 'project.json', carried);
  const missing = expect.objectContaining({ code: 'BAR_AMENDMENT_CARRY_MISSING', path: 'plan.bar_amendments[0]' });
  expect(check(dir).refusals).toContainEqual(missing);
  const handedOff = handoff(dir);
  expect(handedOff.exit).toBe(1);
  expect(JSON.parse(handedOff.stdout).refusals).toContainEqual(missing);

  const legacy = copy();
  motionStage(legacy);
  stageReport(legacy, { ...samples, status: 'PASS', excursion_px: 2 });
  expect(record(legacy).exit).toBe(0);
  expect(planCommand(barAmend(legacy, 'Use the sway wording.', []), EXAMPLE_NOW).exit).toBe(0);
  expect(planCommand(['revise', 'motion', legacy, '--by', 'agent', '--reason', 'Recheck the step against its answers.'], EXAMPLE_NOW).exit).toBe(0);
  expect(obj(project(legacy).plan).bar_carries).toBeUndefined();
  const barCodes = (findings: { code: string }[]) => findings.filter(finding => finding.code.startsWith('BAR_AMENDMENT_'));
  expect(barCodes(check(legacy).refusals)).toEqual([]);
  expect(barCodes(JSON.parse(handoff(legacy).stdout).refusals ?? [])).toEqual([]);
  expect(effectiveBar(project(legacy), motionStep(legacy), EXAMPLE_NOW)).toBe(String(motionStep(legacy).bar));
});

test('replaying any recorded bar-amend command appends nothing, names the entry and what withdrew it, and keeps the active rule', () => {
  const dir = copy();
  failingRule(dir);
  const ruleA = activeReference(dir);
  const withdrawA = barAmend(dir, 'Drop the sway bar.', ['--supersedes', ruleA, '--withdraw']);
  expect(planCommand(withdrawA, LATER).exit).toBe(0);
  const withdrawal = activeReference(dir);
  write(dir, 'rule.json', { ...rule, threshold_px: 3 });
  expect(planCommand(barAmend(dir, 'Use three output pixels.', ['--rule-file', join(dir, 'rule.json')]), LATER + 1000).exit).toBe(0);
  const fresh = activeReference(dir);
  const bytes = readFileSync(join(dir, 'project.json'));
  const text = (args: string[]) => args.filter(arg => arg !== '--json');
  // The withdrawal's own command, replayed.
  const replayedWithdrawal = planCommand(text(barAmend(dir, 'Drop the sway bar.', ['--supersedes', ruleA, '--withdraw'])), LATER + 2000);
  expect(replayedWithdrawal).toMatchObject({ exit: 0, stdout: `plan: bar motion already recorded as ${withdrawal}` });
  // The first rule's command, replayed after the owner withdrew it.
  write(dir, 'rule.json', rule);
  writeFileSync(join(dir, 'reason'), 'Use a numeric producer bar.');
  writeFileSync(join(dir, 'quote'), 'Use two output pixels.');
  const replayedRule = planCommand(['bar-amend', 'motion', dir, '--by', 'operator', '--reason-file', join(dir, 'reason'),
    '--quote-file', join(dir, 'quote'), '--bar-file', join(dir, 'bar'), '--rule-file', join(dir, 'rule.json')], LATER + 3000);
  expect(replayedRule).toMatchObject({ exit: 0, stdout: `plan: bar motion already recorded as ${ruleA}; withdrawn by ${withdrawal}` });
  expect(readFileSync(join(dir, 'project.json'))).toEqual(bytes);
  expect(referenceArgument(entryReference(activeOwnerRule(project(dir), motionStep(dir), LATER + 3000)!))).toBe(fresh);
});
