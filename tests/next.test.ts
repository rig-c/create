import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type CheckReport } from '../src/check.ts';
import { freshProjectRecord } from '../src/init.ts';
import { formatNext, nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { testClock } from './clock.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHAIN_DIR, CHAIN_NOW, runMainCapture, printedArgs, expectNumberedPostReadOnly } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

test('#1371 next adds one value shape for each step-plan decision and preserves its act', () => {
  const dir = join(tempDir(), 'decision-values');
  const at = Date.parse('2026-12-04T01:00:00Z');
  mkdirSync(dir);
  writeFileSync(join(dir, 'project.json'), JSON.stringify(freshProjectRecord('decision-values', at)));
  writeFileSync(join(dir, 'parts.md'), 'Use a standing character with core projection.\n');
  expect(runMainCapture(['plan', 'propose', 'parts', dir, '--file', 'parts.md', '--by', 'agent'], at + 1000).code).toBe(0);
  const plain = nextCommand([dir], at + 2000).stdout;
  const json = JSON.parse(nextCommand([dir, '--json'], at + 2000).stdout) as NextReport;
  const decisions = json.moves.filter(move => move.command?.startsWith('rig-create interview-decision '));
  expect(decisions).toHaveLength(2);
  for (const [question, example] of [['rig_type', '"character.idle"'], ['assemble', '"project" set to "core" or "visible"']] as const) {
    const move = decisions.find(move => move.command?.startsWith(`rig-create interview-decision ${question} `));
    expect(move?.act).toBe(`record the ${question} value the parts plan states in plain words. Put that exact sentence in the quote file. Write your rationale for the plan-stated value in a UTF-8 text file and pass its path as --reasoning-file <why.md>.`);
    expect(move?.value_shape).toContain(example);
    expect(plain.split('\n').filter(line => line === `    Accepted value for <value.json> — ${move?.value_shape}.`)).toHaveLength(1);
    expect(plain).toContain(`    ${move!.act}`);
  }
  expect(json.moves.filter(move => move.value_shape !== undefined)).toEqual(decisions);
});

test('#1374 next text omits closed comments and option context on repeated reads of an accepted project', () => {
  const dir = join(REPO, 'templates/example-current');
  const report = JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout) as NextReport;
  expect(report.accepted).toBe(true);
  expect(report.post_option_context?.kind).toBe('current-rig');
  const open = { comment: 0, act_sha256: null, source: null, at: null, by: null,
    status: 'current' as const, closed: false, saw: [], comments: [{ text: 'Open comment' }] };
  const input = { ...report, comments: [open, { ...open, comment: 1, closed: true }] };
  const before = JSON.stringify(input);
  const first = formatNext(input);
  expect(formatNext(input)).toBe(first);
  expect(first).toContain('comment comments[0] [current]: 1 comment(s)');
  expect(first).not.toContain('comments[1]');
  expect(first).not.toContain('post_option_context');
  expect(JSON.stringify(input)).toBe(before);
});

test('#1536 check and next explain when the unaffected config warning clears', () => {
  const dir = fixture(() => {}, 'example-current/project.json');
  const config = join(dir, 'specs/rig/config.json');
  const bytes = readFileSync(config);
  const findings = (command: string[]) => {
    const result = runMainCapture(command, CHAIN_NOW);
    expect(result.code, result.stderr).toBe(0);
    const output = JSON.parse(result.stdout) as CheckReport | NextReport;
    return output.warnings ?? [];
  };
  const commands = [['interview', '--check', dir, '--json'], ['next', dir, '--json']];
  appendFileSync(config, '\n');
  for (const command of commands) expect(findings(command)).toContainEqual(expect.objectContaining({
    code: 'OUTPUT_CONFIG_UNAFFECTED', path: 'current.parts',
    message: expect.stringContaining('The warning clears when you record a rig rebuilt from this config or when the config bytes match the SHA-256 in every current build binding for that path.'),
  }));
  writeFileSync(config, bytes);
  for (const command of commands) expect(findings(command)).not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_CONFIG_UNAFFECTED' }));
});

test('#467 next keeps numbered direction review read-only with or without a live verdict', () => {
  const dir = join(tempDir(), 'direction-pages');
  cpSync(CHAIN_DIR, dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'direction-review';
  project.signoffs = arr(project.signoffs).filter(entry => obj(entry).stage !== 'direction-review');
  project.advances = arr(project.advances).filter(entry => obj(entry).stage !== 'accepted');
  const post = arr(project.versions).map(obj).find(version => version.n === 2)!;
  const accepted = post.verdicts;
  post.verdicts = [];
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
  const before = nextProject(dir, CHAIN_NOW);
  expect(before.refusals).toEqual([]);
  expectNumberedPostReadOnly(before);
  expect(before.moves.some(move => move.awaits === 'signoffs[stage=direction-review]')).toBe(false);

  post.verdicts = accepted!;
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
  const after = nextProject(dir, CHAIN_NOW);
  expect(after.refusals).toEqual([]);
  expect(after.moves.some(move => move.review_act?.kind === 'review-verdict' && move.review_act.stage === 'direction-review')).toBe(false);
  expect(after.moves.some(move => move.command?.includes('--plan'))).toBe(false);
  expectNumberedPostReadOnly(after);
  expect(after.moves.some(move => move.awaits === 'signoffs[stage=direction-review]')).toBe(false);
});

test('#983 fresh init offers the parts plan and routes uncovered questions through chat', () => {
  const dir = join(tempDir(), "synthetic project's folder");
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeFileSync(join(dir, 'project.json'), JSON.stringify(freshProjectRecord('synthetic-fresh', CHAIN_NOW)));
  mkdirSync(join(dir, 'inputs'));
  cpSync(join(CHAIN_DIR, 'inputs/painting.png'), join(dir, 'inputs/painting.png'));
  expect(runMainCapture(['input', 'add', 'inputs/painting.png', dir, '--origin', 'synthetic source'], CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  const bytes = readFileSync(join(dir, 'project.json'));
  const report = nextProject(dir, CHAIN_NOW);
  const move = report.moves.find(move => move.command?.startsWith('rig-create plan propose parts '))!;
  expect(move.role).toBe('agent');
  const firstQuestion = report.moves.findIndex(move => move.command?.startsWith('rig-create interview-options '));
  expect(firstQuestion).toBeGreaterThan(report.moves.indexOf(move));
  expect(report.moves[firstQuestion]?.act).toContain('pick in chat');
  mkdirSync(join(dir, 'plans'));
  writeFileSync(join(dir, 'plans/parts.md'), 'One synthetic plan for the whole figure.\n');
  const argv = printedArgs(move.command!).slice(1).map(arg => arg === '<plans/parts.md>' ? 'plans/parts.md' : arg);
  expect(runMainCapture(argv, CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  expect(readFileSync(join(dir, 'project.json'))).not.toEqual(bytes);
  const after = nextProject(dir, CHAIN_NOW);
  expect(after.moves.some(move => move.field === 'interview.step_plans' || move.review_act?.question_id === 'rig_type')).toBe(false);
  expect(after.moves.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);
});
