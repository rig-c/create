import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { interviewAnswerCommand, interviewDecisionCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext, OPTIONS_SPEC } from '../src/choices.ts';
import { freshProjectRecord } from '../src/init.ts';
import { planCommand } from '../src/plan-writers.ts';
import { ACCEPTED_TURN_VALUES, depthPlanMoves, INTERVIEW_DECISION_VALUE_SINCE, isAcceptedTurnValue, TURN_BODY_SINCE } from '../src/rig-version.ts';
import { deriveWaypoints, TURN_OPTIONS, TURN_QUESTION } from '../src/waypoints.ts';
import { interviewStageOfGuide } from '../src/stages.ts';
import { readTemplate, type Json, type JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

function project(value?: JsonObject): JsonObject {
  return { interview: { waypoints: value ? [{ id: 'turn', guide: { delegated: false, by: 'user', at: '2026-11-14T01:00:00Z', verbatim: 'Keep this synthetic view.', value } }] : [] }, versions: [] };
}

test('#514 fixed view and an unanswered turn add no depth moves', () => {
  expect(depthPlanMoves(project())).toEqual([]);
  expect(depthPlanMoves(project({ mode: 'fixed' }))).toEqual([]);
});
test('#514 per-part depth names prepare, the external model and apply before rig', () => {
  const moves = depthPlanMoves(project({ mode: 'depth' }));
  expect(moves).toHaveLength(3);
  expect(moves[0]!.act).toContain('rig-parts depth-prepare');
  expect(moves[1]!.act).toContain('face normals');
  expect(moves[2]!.act).toContain('rig-parts depth-apply');
  expect(moves[2]!.act).toContain('--groups head');
  expect(moves[2]!.act).toContain('turn.body');
  expect(moves[2]!.act).toContain('DEPTH_GROUP_LEFT_OUT');
  expect(moves[2]!.act).toContain('rig-create record rig');
  expect(moves.every(m => m.command === null && m.role === 'agent')).toBe(true);
});
test('#514 route metadata in an old answer does not select next moves', () => {
  const moves = depthPlanMoves(project({ mode: 'depth', route: 'per-layer' }));
  expect(moves).toEqual(depthPlanMoves(project({ mode: 'depth' })));
  expect(moves[0]!.act).toContain('route and reason in the turn plan step text');
});
test('#514 turn and depth move to rigging while camera stays post', () => {
  const derived = deriveWaypoints(['turn', 'depth']);
  expect(derived.waypoints).toEqual([{ id: 'turn', config: ['turn', 'depth'] }]);
  expect(derived.post_items).toEqual([{ id: 'post_composition', config: [] }]);
  expect(deriveWaypoints(['turn', 'depth'], false).post_items[0]).toEqual({ id: 'camera_depth', config: ['turn', 'depth'] });
  expect(interviewStageOfGuide('turn', false, true)).toBe('rigging-interview');
});
test('#514 the owner question and options are concrete Review option-set input', () => {
  const template = obj(readTemplate('project.json').interview);
  const turn = arr(template.waypoints).map(obj).find(w => w.id === 'turn')!;
  expect(obj(arr(turn.prompts)[0]).text).toBe(TURN_QUESTION);
  expect(TURN_QUESTION).toBe('Should this rig keep the painted view, or turn its head with depth?');
  expect(TURN_OPTIONS).toEqual([
    { id: 'fixed', kind: 'value', label: 'Fixed view', effect: 'Keep the painted view.', fragment: { mode: 'fixed' } },
    { id: 'turn', kind: 'value', label: 'Head turn', effect: 'The head turns with depth, like the head-turn demo.', fragment: { mode: 'depth' } },
    { id: 'turn-body', kind: 'value', label: 'Head and body turn', effect: 'The head and body turn with depth.', fragment: { mode: 'depth', body: true } },
    { id: 'other', kind: 'other', label: 'Other', effect: 'Describe the view you want.' },
    { id: 'auto', kind: 'auto', label: 'Let the agent decide', effect: 'The agent records its decision before approval.' },
  ]);
  expect(TURN_OPTIONS.every(option => !('recommended' in option) && !('reason' in option))).toBe(true);
});

test('#1000 head-and-body depth moves keep turn.body instead of stripping it', () => {
  const moves = depthPlanMoves(project({ mode: 'depth', body: true }));
  expect(moves).toHaveLength(3);
  expect(moves[2]!.act).toContain('keep turn.body in the working config and apply both head and body groups');
  expect(moves[2]!.act).not.toContain('--groups head');
});

test('#1000 TURN_BODY_VALUE_INVALID accepts only body: true with mode: "depth" and refuses invalid body before writing', () => {
  const dir = tempDir();
  const base = readTemplate('example-numbered/example-project.json');
  const now = Date.parse('2026-11-25T00:00:00Z');
  const withGuide = (guide: JsonObject): JsonObject => {
    const candidate = structuredClone(base);
    const turn = arr(obj(candidate.interview).waypoints).map(obj).find(w => w.id === 'turn')!;
    turn.guide = guide;
    return candidate;
  };
  const validGuide = structuredClone(obj(arr(obj(base.interview).waypoints).map(obj).find(w => w.id === 'turn')!.guide));
  delete validGuide.choice;
  expect(checkProject(dir, withGuide({ ...structuredClone(validGuide), value: { mode: 'depth', body: true } }), { now, recordPublication: true }).refusals
    .filter(f => f.code === 'TURN_BODY_VALUE_INVALID')).toEqual([]);

  for (const invalid of [
    { mode: 'depth', body: false },
    { mode: 'depth', body: 'true' },
    { mode: 'depth', body: null },
    { mode: 'fixed', body: true },
    { mode: 'fixed', body: false },
    { body: true },
  ] as Json[]) {
    const report = checkProject(dir, withGuide({ ...structuredClone(validGuide), value: invalid }), { now, recordPublication: true });
    expect(report.refusals.filter(f => f.code === 'TURN_BODY_VALUE_INVALID').map(f => f.path))
      .toEqual(['interview.waypoints[turn].guide.value.body']);
  }

  const delegatedBad = withGuide({
    delegated: true, by: 'user', at: TURN_BODY_SINCE, verbatim: 'Let the agent decide',
    agent_decision: { by: 'agent', at: TURN_BODY_SINCE, reasoning: 'Invalid combo', covers: 'view', value: { mode: 'fixed', body: true } },
  });
  expect(checkProject(dir, delegatedBad, { now, recordPublication: true }).refusals.filter(f => f.code === 'TURN_BODY_VALUE_INVALID').map(f => f.path))
    .toEqual(['interview.waypoints[turn].guide.agent_decision.value.body']);

  const additionBad = withGuide({
    ...structuredClone(validGuide), value: { mode: 'depth' },
    additions: [{ by: 'user', at: TURN_BODY_SINCE, verbatim: 'No body', source: 'polish feedback, v1', value: { mode: 'depth', body: false } }],
  });
  expect(checkProject(dir, additionBad, { now, recordPublication: true }).refusals.filter(f => f.code === 'TURN_BODY_VALUE_INVALID').map(f => f.path))
    .toEqual(['interview.waypoints[turn].guide.additions[0].value.body']);
});

test('#1003 TURN_BODY_VALUE_INVALID is dated by the agent decision: WARN before TURN_BODY_SINCE, refusal from it', () => {
  const dir = tempDir();
  const base = readTemplate('example-numbered/example-project.json');
  const now = Date.parse(TURN_BODY_SINCE) + 24 * 60 * 60 * 1000;
  const path = 'interview.waypoints[turn].guide.agent_decision.value.body';
  const decided = (at: string): JsonObject => {
    const candidate = structuredClone(base);
    const turn = arr(obj(candidate.interview).waypoints).map(obj).find(w => w.id === 'turn')!;
    turn.guide = {
      delegated: true, by: 'user', at, verbatim: 'Let the agent decide',
      agent_decision: { by: 'agent', at, reasoning: 'Head only', covers: 'view', value: { mode: 'depth', body: false } },
    };
    return candidate;
  };
  const earlier = checkProject(dir, decided(new Date(Date.parse(TURN_BODY_SINCE) - 60 * 1000).toISOString()), { now, recordPublication: true });
  expect(earlier.refusals.filter(f => f.code === 'TURN_BODY_VALUE_INVALID')).toEqual([]);
  expect(earlier.warnings.filter(f => f.code === 'TURN_BODY_VALUE_INVALID').map(f => f.path)).toEqual([path]);

  const from = checkProject(dir, decided(TURN_BODY_SINCE), { now, recordPublication: true });
  expect(from.refusals.filter(f => f.code === 'TURN_BODY_VALUE_INVALID').map(f => f.path)).toEqual([path]);
  expect(from.warnings.filter(f => f.code === 'TURN_BODY_VALUE_INVALID')).toEqual([]);
});

test('#514 an approved depth turn requires an earlier depth plan step', async () => {
  const { depthPlanFindings } = await import('../src/rig-version.ts');
  const p = project({ mode: 'depth' });
  p.stage = 'rigging';
  obj(arr(obj(p.interview).waypoints)[0]).guide = { delegated: false, by: 'user', at: '2026-11-14T01:00:00Z', verbatim: 'Turn the head.', value: { mode: 'depth' } };
  expect(depthPlanFindings(p, []).map(f => f.code)).toEqual(['RIG_DEPTH_PLAN_MISSING']);
  p.plan = { steps: [{ id: 'turn', phase: 'rig', rests_on: ['turn'], order: 1 }, { id: 'bones', phase: 'rig', order: 2 }] };
  expect(depthPlanFindings(p, [])).toEqual([]);
});


test('#514 depth precedes every rigging-phase step, including a custom step id', async () => {
  const { depthPlanFindings } = await import('../src/rig-version.ts');
  const p = project({ mode: 'depth' }); p.stage = 'rigging';
  p.plan = { steps: [{ id: 'custom-rig', phase: 'rig', order: 1 }, { id: 'turn', phase: 'rig', rests_on: ['turn'], order: 2 }] };
  expect(depthPlanFindings(p, []).map(f => f.code)).toEqual(['RIG_DEPTH_PLAN_MISSING']);
});

test('#1322 interview-decision turn refuses unknown values before writing and records every accepted value', () => {
  const dir = join(tempDir(), 'synthetic-turn-decision');
  const now = Date.parse(INTERVIEW_DECISION_VALUE_SINCE) + 60_000;
  mkdirSync(join(dir, 'inputs'), { recursive: true });
  mkdirSync(join(dir, 'plans'), { recursive: true });
  const record = freshProjectRecord('synthetic-turn-decision', now);
  record.stage = 'rigging';
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(record, null, 2)}\n`);
  cpSync(join(import.meta.dir, '../templates/example-chain/inputs/painting.png'), join(dir, 'inputs/painting.png'));
  const planText = '# Rigging\nKeep the painted view, turn the head with depth, or turn the head and body.\n';
  writeFileSync(join(dir, 'plans/rigging.md'), planText);
  expect(planCommand(['propose', 'rigging', dir, '--file', 'plans/rigging.md', '--by', 'agent'], now).exit).toBe(0);

  const scratch = tempDir();
  const whyFile = join(scratch, 'why.md');
  const quoteFile = join(scratch, 'quote.txt');
  const valueFile = join(scratch, 'value.json');
  writeFileSync(whyFile, 'Follow the rigging plan.\n');
  writeFileSync(quoteFile, 'Keep the painted view');

  const projectPath = join(dir, 'project.json');
  const before = readFileSync(projectPath);
  for (const invalid of [
    { mode: 'banana' },
    { mode: 'head_turn' },
    { mode: 'fixed', extra: true },
    { mode: 'banana', body: true },
    {},
    'fixed',
    null,
    ['fixed'],
  ] as Json[]) {
    writeFileSync(valueFile, JSON.stringify(invalid));
    for (const clock of [now, Date.parse(INTERVIEW_DECISION_VALUE_SINCE) - 60_000]) {
      let caught: unknown;
      try {
        interviewDecisionCommand(['turn', dir, '--by', 'agent', '--reasoning-file', whyFile,
          '--value-file', valueFile, '--plan-quote-file', quoteFile], clock);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code: 'TURN_VALUE_UNKNOWN' });
      const message = String((caught as { message?: string }).message ?? '');
      expect(message).toContain('interview.waypoints[turn].guide.agent_decision.value');
      for (const accepted of ACCEPTED_TURN_VALUES) {
        expect(message).toContain(JSON.stringify(accepted));
      }
      expect(readFileSync(projectPath).equals(before)).toBe(true);
    }
  }

  let tick = now;
  for (const accepted of ACCEPTED_TURN_VALUES) {
    tick += 1_000;
    writeFileSync(valueFile, JSON.stringify(accepted));
    const stored = JSON.parse(interviewDecisionCommand(['turn', dir, '--by', 'agent', '--reasoning-file', whyFile,
      '--value-file', valueFile, '--plan-quote-file', quoteFile], tick)) as JsonObject;
    expect(obj(stored.agent_decision).value).toEqual(accepted);
    const report = checkProject(dir, undefined, { now: tick });
    expect(report.refusals.filter(f => f.code === 'TURN_VALUE_UNKNOWN' || f.code === 'TURN_BODY_VALUE_INVALID')).toEqual([]);
    expect(report.warnings.filter(f => f.code === 'TURN_VALUE_UNKNOWN' || f.code === 'TURN_BODY_VALUE_INVALID')).toEqual([]);
  }
});

test('#1322 option-set Other/auto writers also refuse unknown turn values while allowing pending Other', () => {
  const dir = join(tempDir(), 'synthetic-turn-choice');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  mkdirSync(join(dir, 'evidence/interview'), { recursive: true });
  const base = readTemplate('example-current/project.json');
  const parts = obj(obj(base.current).parts);
  const now = Math.max(EXAMPLE_NOW, Date.parse(String(parts.at))) + 60_000;
  base.stage = 'rigging';
  delete obj(base.interview).step_plans;
  const turn = arr(obj(base.interview).waypoints).map(obj).find(w => w.id === 'turn')!;
  turn.guide = null;
  turn.history = [];
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(base, null, 2)}\n`);

  const setPath = 'evidence/interview/turn-choice-test.json';
  const set: JsonObject = {
    schema: OPTIONS_SPEC,
    id: 'turn-choice-test',
    question: 'turn',
    stage: 'rigging-interview',
    drafted_by: 'agent',
    drafted_at: new Date(now).toISOString(),
    context: optionContext(base, 'rigging-interview', now, dir),
    asks: [{
      id: 'view',
      prompt: TURN_QUESTION,
      options: TURN_OPTIONS.map(option => ({
        ...structuredClone(option),
        recommended: option.id === 'fixed',
        ...(option.id === 'fixed' ? { reason: 'Synthetic baseline.' } : {}),
      })) as unknown as JsonObject[],
    }],
    assembly: { rule: 'merge' },
  };
  writeFileSync(join(dir, setPath), `${JSON.stringify(set, null, 2)}\n`);
  const reg = JSON.parse(interviewOptionsCommand(['turn', dir, '--file', setPath], now + 1_000)) as JsonObject;

  const scratch = tempDir();
  const words = join(scratch, 'words.txt');
  const otherWords = join(scratch, 'other.txt');
  const badFrag = join(scratch, 'bad.json');
  writeFileSync(words, 'Choose custom view.\n');
  writeFileSync(otherWords, 'Custom view description.\n');
  writeFileSync(badFrag, JSON.stringify({ mode: 'banana' }));

  const beforeOther = readFileSync(join(dir, 'project.json'));
  expect(() => interviewAnswerCommand([
    'turn', dir, '--set', setPath, '--sha256', String(reg.sha256),
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now + 1_500).toISOString(), '--relayed-by', 'agent',
    '--pick', 'view=other', '--other', `view=${otherWords}`, '--other-fragment', `view=${badFrag}`,
  ], now + 2_000)).toThrow(expect.objectContaining({ code: 'TURN_VALUE_UNKNOWN' }));
  expect(readFileSync(join(dir, 'project.json')).equals(beforeOther)).toBe(true);

  // Pending Other (without --other-fragment) stores value: null and is not refused as TURN_VALUE_UNKNOWN.
  const pending = JSON.parse(interviewAnswerCommand([
    'turn', dir, '--set', setPath, '--sha256', String(reg.sha256),
    '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now + 1_500).toISOString(), '--relayed-by', 'agent',
    '--pick', 'view=other', '--other', `view=${otherWords}`,
  ], now + 2_000)) as JsonObject;
  expect(pending.value).toBeNull();
  expect(checkProject(dir, undefined, { now: now + 2_000 }).refusals.filter(f => f.code === 'TURN_VALUE_UNKNOWN')).toEqual([]);
});

test('#1322 check refuses unknown turn values from INTERVIEW_DECISION_VALUE_SINCE and WARNs earlier ones', () => {
  const dir = tempDir();
  const base = readTemplate('example-numbered/example-project.json');
  const now = Date.parse(INTERVIEW_DECISION_VALUE_SINCE) + 24 * 60 * 60 * 1000;
  const beforeAt = new Date(Date.parse(INTERVIEW_DECISION_VALUE_SINCE) - 1_000).toISOString();

  const withTurn = (guide: JsonObject): JsonObject => {
    const candidate = structuredClone(base);
    const turn = arr(obj(candidate.interview).waypoints).map(obj).find(w => w.id === 'turn')!;
    turn.guide = guide;
    return candidate;
  };

  for (const [label, build, expectedPath] of [
    ['user value', (at?: string) => ({
      delegated: false, by: 'user', ...(at ? { at } : {}), verbatim: 'Banana turn.', value: { mode: 'banana' }, source: 'interview, chat',
    }), 'interview.waypoints[turn].guide.value'],
    ['delegated decision', (at?: string) => ({
      delegated: true, by: 'user', at: beforeAt, verbatim: 'Let the agent decide',
      agent_decision: { by: 'agent', ...(at ? { at } : {}), reasoning: 'Guessed mode', covers: 'view', value: { mode: 'head_turn' } },
    }), 'interview.waypoints[turn].guide.agent_decision.value'],
    ['addition value', (at?: string) => ({
      delegated: false, by: 'user', at: beforeAt, verbatim: 'Fixed view.', value: { mode: 'fixed' }, source: 'interview, chat',
      additions: [{ by: 'user', ...(at ? { at } : {}), verbatim: 'Try route.', source: 'polish feedback, v1', value: { mode: 'depth', route: 'per-layer' } }],
    }), 'interview.waypoints[turn].guide.additions[0].value'],
  ] as const) {
    const pre = checkProject(dir, withTurn(build(beforeAt)), { now, recordPublication: true });
    expect(pre.refusals.filter(f => f.code === 'TURN_VALUE_UNKNOWN'), `${label} pre-SINCE refusals`).toEqual([]);
    expect(pre.warnings.filter(f => f.code === 'TURN_VALUE_UNKNOWN').map(f => f.path), `${label} pre-SINCE warnings`).toEqual([expectedPath]);

    const post = checkProject(dir, withTurn(build(INTERVIEW_DECISION_VALUE_SINCE)), { now, recordPublication: true });
    expect(post.refusals.filter(f => f.code === 'TURN_VALUE_UNKNOWN').map(f => f.path), `${label} post-SINCE refusals`).toEqual([expectedPath]);
    expect(post.warnings.filter(f => f.code === 'TURN_VALUE_UNKNOWN'), `${label} post-SINCE warnings`).toEqual([]);

    if (label !== 'addition value') {
      const undated = checkProject(dir, withTurn(build(undefined)), { now, recordPublication: true });
      expect(undated.refusals.filter(f => f.code === 'TURN_VALUE_UNKNOWN').map(f => f.path), `${label} undated refusals`).toEqual([expectedPath]);
    }
  }
});

test('#1322 docs/INTERVIEW.md documents exactly the accepted turn values', () => {
  const doc = readFileSync(join(import.meta.dir, '../docs/INTERVIEW.md'), 'utf8');
  const turnParagraph = doc.split('\n\n').find(block => block.startsWith('Ask `turn` in `rigging`'));
  expect(turnParagraph).toBeDefined();
  const spans = [...turnParagraph!.matchAll(/`(\{[^`]+\})`/g)].map(match => JSON.parse(match[1]!) as Json);
  expect(spans).toEqual([...ACCEPTED_TURN_VALUES]);
  for (const span of spans) expect(isAcceptedTurnValue(span)).toBe(true);
  expect(TURN_OPTIONS.filter(o => o.kind === 'value').map(o => o.fragment)).toEqual([...ACCEPTED_TURN_VALUES]);
});
