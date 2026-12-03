import { describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type CheckReport } from '../src/check.ts';
import { interviewDecisionCommand } from '../src/choice-writers.ts';
import { freshProjectRecord } from '../src/init.ts';
import { MESHES_READ_KEYS } from '../src/meshes-bust.ts';
import { planCommand } from '../src/plan-writers.ts';
import { INTERVIEW_DECISION_VALUE_SINCE } from '../src/rig-version.ts';
import { STEP_PLAN_SCHEMA, STEP_PLAN_SOURCE } from '../src/stages.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { fixture, obj, resignAfterChange, waypoint, type Mutate } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { checkProject } from './clock.ts';

const BUST_CODES = new Set(['BUST_EXCLUSION_UNREASONED', 'BUST_VALUE_UNKNOWN']);
const bust = (r: CheckReport): string[] => r.refusals.filter((f) => BUST_CODES.has(f.code)).map((f) => `${f.code} ${f.path}`);

const PATH = 'interview.waypoints[meshes].guide';
const withBust = (value: Json): Mutate => (p) => { obj(obj(waypoint(p, 'meshes').guide).value).bust = value; };

describe('the bust at meshes', () => {
  test('no bust field (the filled example) is the default and passes', () => {
    const report = checkProject(fixture());
    expect(bust(report)).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test('"default" passes', () => {
    const dir = fixture(withBust('default'));
    expect(checkProject(dir).refusals.some(f => f.code === 'SIGNOFF_ANSWERS_STALE' && f.message.includes('meshes'))).toBe(true);
    resignAfterChange(dir);
    const report = checkProject(dir);
    expect(bust(report)).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test('an exclusion with its reason passes', () => {
    const dir = fixture(withBust({ excluded: true, reason: 'a rigid breastplate covers the chest' }));
    resignAfterChange(dir);
    const report = checkProject(dir);
    expect(bust(report)).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test('an exclusion with an empty, blank or missing reason is refused', () => {
    const unreasoned: Json[] = [{ excluded: true, reason: '' }, { excluded: true, reason: '   ' }, { excluded: true }];
    for (const excluded of unreasoned) {
      expect(bust(checkProject(fixture(withBust(excluded))))).toEqual([`BUST_EXCLUSION_UNREASONED ${PATH}.value.bust`]);
    }
  });

  test('any other value is refused', () => {
    for (const other of ['excluded', 'none', null, { excluded: false, reason: 'x' }]) {
      expect(bust(checkProject(fixture(withBust(other))))).toEqual([`BUST_VALUE_UNKNOWN ${PATH}.value.bust`]);
    }
  });

  test('a delegation is read from the agent decision', () => {
    const report = checkProject(fixture((p) => {
      waypoint(p, 'meshes').guide = {
        delegated: true, by: 'user', at: '2026-11-10T14:11:00Z', verbatim: 'you decide',
        agent_decision: { value: { bust: { excluded: true, reason: '' } }, reasoning: 'armour', at: '2026-11-10T14:11:00Z' },
      };
    }));
    expect(bust(report)).toEqual([`BUST_EXCLUSION_UNREASONED ${PATH}.agent_decision.value.bust`]);
  });

  test('a partial delegation is read from the agent decision beside the user sentence', () => {
    const report = checkProject(fixture((p) => {
      obj(waypoint(p, 'meshes').guide).agent_decision = {
        value: { bust: { excluded: true, reason: '' } }, reasoning: 'armour', at: '2026-11-10T14:11:00Z',
      };
    }));
    expect(bust(report)).toEqual([`BUST_EXCLUSION_UNREASONED ${PATH}.agent_decision.value.bust`]);
  });

  test('an addition that excludes the bust needs its reason too', () => {
    const report = checkProject(fixture((p) => {
      obj(waypoint(p, 'meshes').guide).additions = [
        { by: 'user', at: '2026-11-10T14:12:00Z', verbatim: 'leave the bust out', value: { bust: { excluded: true, reason: ' ' } }, source: 'interview, chat' },
      ];
    }));
    expect(bust(report)).toEqual([`BUST_EXCLUSION_UNREASONED ${PATH}.additions[0].value.bust`]);
  });

  test('an unreasoned exclusion makes the report not ok', () => {
    const report = checkProject(fixture(withBust({ excluded: true, reason: '' })));
    expect(report.ok).toBe(false);
  });

  test('#1322 interview-decision meshes refuses non-objects and unknown keys before writing, and records accepted bust shapes', () => {
    const dir = join(tempDir(), 'synthetic-meshes-decision');
    const now = Date.parse(INTERVIEW_DECISION_VALUE_SINCE) + 60_000;
    mkdirSync(join(dir, 'inputs'), { recursive: true });
    mkdirSync(join(dir, 'plans'), { recursive: true });
    const record = freshProjectRecord('synthetic-meshes-decision', now);
    record.stage = 'rigging';
    writeFileSync(join(dir, 'project.json'), `${JSON.stringify(record, null, 2)}\n`);
    cpSync(join(import.meta.dir, '../templates/example-chain/inputs/painting.png'), join(dir, 'inputs/painting.png'));
    writeFileSync(join(dir, 'plans/rigging.md'), '# Rigging\nKeep the torso meshed with the default bust, or exclude a rigid breastplate.\n');
    expect(planCommand(['propose', 'rigging', dir, '--file', 'plans/rigging.md', '--by', 'agent'], now).exit).toBe(0);

    const scratch = tempDir();
    const whyFile = join(scratch, 'why.md');
    const quoteFile = join(scratch, 'quote.txt');
    const valueFile = join(scratch, 'value.json');
    writeFileSync(whyFile, 'Follow the rigging plan.\n');
    writeFileSync(quoteFile, 'Keep the torso meshed');

    const projectPath = join(dir, 'project.json');
    const before = readFileSync(projectPath);

    for (const nonObject of ['banana', null, ['torso'], 42] as Json[]) {
      writeFileSync(valueFile, JSON.stringify(nonObject));
      for (const clock of [now, Date.parse(INTERVIEW_DECISION_VALUE_SINCE) - 60_000]) {
        let caught: unknown;
        try {
          interviewDecisionCommand(['meshes', dir, '--by', 'agent', '--reasoning-file', whyFile,
            '--value-file', valueFile, '--plan-quote-file', quoteFile], clock);
        } catch (error) {
          caught = error;
        }
        expect(caught).toMatchObject({ code: 'MESHES_KEY_UNKNOWN' });
        const message = String((caught as { message?: string }).message ?? '');
        expect(message).toContain('interview.waypoints[meshes].guide.agent_decision.value');
        expect(message).toContain('must be an object');
        expect(message).toContain(MESHES_READ_KEYS.join(', '));
        expect(readFileSync(projectPath).equals(before)).toBe(true);
      }
    }

    for (const [badKey, badObject] of [
      ['bend', { bend: 'smooth' }],
      ['meshes', { meshes: ['torso'], rigid: ['head'] }],
      ['extra', { bust: 'default', extra: true }],
    ] as const) {
      writeFileSync(valueFile, JSON.stringify(badObject));
      let caught: unknown;
      try {
        interviewDecisionCommand(['meshes', dir, '--by', 'agent', '--reasoning-file', whyFile,
          '--value-file', valueFile, '--plan-quote-file', quoteFile], now);
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code: 'MESHES_KEY_UNKNOWN' });
      const message = String((caught as { message?: string }).message ?? '');
      expect(message).toContain('interview.waypoints[meshes].guide.agent_decision.value');
      expect(message).toContain(JSON.stringify(badKey));
      expect(message).toContain(`read keys: ${MESHES_READ_KEYS.join(', ')}`);
      expect(readFileSync(projectPath).equals(before)).toBe(true);
    }

    let tick = now;
    for (const accepted of [
      {},
      { bust: 'default' },
      { bust: { excluded: true, reason: 'a rigid breastplate covers the chest' } },
    ] as Json[]) {
      tick += 1_000;
      writeFileSync(valueFile, JSON.stringify(accepted));
      const stored = JSON.parse(interviewDecisionCommand(['meshes', dir, '--by', 'agent', '--reasoning-file', whyFile,
        '--value-file', valueFile, '--plan-quote-file', quoteFile], tick)) as JsonObject;
      expect(obj(stored.agent_decision).value).toEqual(accepted);
      const report = checkProject(dir);
      expect(report.refusals.filter(f => f.code === 'MESHES_KEY_UNKNOWN' || BUST_CODES.has(f.code))).toEqual([]);
      expect(report.warnings.filter(f => f.code === 'MESHES_KEY_UNKNOWN')).toEqual([]);
    }
  });

  test('#1322 check refuses step-plan meshes unknown keys from INTERVIEW_DECISION_VALUE_SINCE, WARNs earlier, and leaves option-set/sentence guides untouched', () => {
    const beforeAt = new Date(Date.parse(INTERVIEW_DECISION_VALUE_SINCE) - 1_000).toISOString();
    const afterAt = INTERVIEW_DECISION_VALUE_SINCE;
    const planSha = 'a'.repeat(64);

    const stepPlanMeshes = (at: string | undefined, value: Json): Mutate => (p) => {
      obj(p.interview).step_plans = [{
        schema: STEP_PLAN_SCHEMA, step: 'rigging', path: 'plans/rigging.md',
        sha256: planSha, bytes: 10, inputs: [], by: 'agent', at: beforeAt, feedback: [],
      }];
      waypoint(p, 'meshes').guide = {
        delegated: true, by: 'agent', at: at ?? afterAt, source: STEP_PLAN_SOURCE,
        step_plan: { step: 'rigging', sha256: planSha }, plan_quote: 'Keep torso rigid.',
        asks: [{ id: 'bend', state: 'delegated' }, { id: 'rigid', state: 'delegated' }, { id: 'density', state: 'delegated' }],
        agent_decision: { by: 'agent', ...(at ? { at } : {}), reasoning: 'Plan value', value },
      };
    };

    const pre = checkProject(fixture(stepPlanMeshes(beforeAt, { bend: 'synthetic' })));
    expect(pre.refusals.filter(f => f.code === 'MESHES_KEY_UNKNOWN')).toEqual([]);
    expect(pre.warnings.filter(f => f.code === 'MESHES_KEY_UNKNOWN').map(f => f.path))
      .toEqual([`${PATH}.agent_decision.value`]);

    const post = checkProject(fixture(stepPlanMeshes(afterAt, { bend: 'synthetic' })));
    expect(post.refusals.filter(f => f.code === 'MESHES_KEY_UNKNOWN').map(f => f.path))
      .toEqual([`${PATH}.agent_decision.value`]);
    expect(post.warnings.filter(f => f.code === 'MESHES_KEY_UNKNOWN')).toEqual([]);

    const nonObj = checkProject(fixture(stepPlanMeshes(afterAt, 'free-text')));
    expect(nonObj.refusals.filter(f => f.code === 'MESHES_KEY_UNKNOWN').map(f => f.path))
      .toEqual([`${PATH}.agent_decision.value`]);

    const undated = checkProject(fixture(stepPlanMeshes(undefined, { extra: 1 })));
    expect(undated.refusals.filter(f => f.code === 'MESHES_KEY_UNKNOWN').map(f => f.path))
      .toEqual([`${PATH}.agent_decision.value`]);

    // Legacy sentence guides and per-ask choice guides keep descriptive producer keys without MESHES_KEY_UNKNOWN.
    const sentencePostSince = checkProject(fixture((p) => {
      obj(waypoint(p, 'meshes').guide).at = afterAt;
    }));
    expect(sentencePostSince.refusals.filter(f => f.code === 'MESHES_KEY_UNKNOWN')).toEqual([]);
    expect(sentencePostSince.warnings.filter(f => f.code === 'MESHES_KEY_UNKNOWN')).toEqual([]);
  });

  test('#1322 docs/INTERVIEW.md documents bust as the sole code-read meshes key', () => {
    const doc = readFileSync(join(import.meta.dir, '../docs/INTERVIEW.md'), 'utf8');
    const match = /- `x_deform`: Create's code reads only `([a-z_]+)` from a `meshes` value/.exec(doc);
    expect(match?.[1]).toBeDefined();
    expect([match![1]!]).toEqual([...MESHES_READ_KEYS]);
  });
});
