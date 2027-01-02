import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPEARANCE_IN_MOTION_PHRASES, appearanceBarWarnings, STAGE_ORDER_LEGACY_FINDING, type CheckReport } from '../src/check.ts';
import { readTemplate, type Json, type JsonObject } from '../src/templates.ts';
import { checkProject } from './clock.ts';
import { materializeFixture, rehashSignoffs, resignAfterChange, supersede } from './fixtures.ts';
import { cli, gitEnv, tempDir } from './helpers.ts';
import { arr, byId, codes, dropSignoffs, fixture, obj, signoffs, step, waypoint, withCode } from './interview-check-fixture.ts';

describe('collection members', () => {
  function member(collectionMotion: Json): string {
    const root = tempDir();
    const col = join(root, 'harbour');
    mkdirSync(join(col, 'members'), { recursive: true });
    const collection = readTemplate('collection.json');
    collection.name = 'harbour';
    byId(arr(obj(collection.interview).waypoints), 'motion').guide = collectionMotion;
    writeFileSync(join(col, 'collection.json'), JSON.stringify(collection, null, 2));
    const dir = join(col, 'members', 'keeper');
    // The shared materializer creates the project directory and freezes packages before mutation.
    return materializeFixture(dir, project => {
      supersede(waypoint(project, 'motion'), 'guide', { basis: 'inherited', from: { collection: 'harbour', question: 'motion' }, by: 'interviewer', at: '2026-11-12T10:00:00Z' });
    }, 'legacy-example-project.json');
  }

  test('a legacy inherited answer resolves against the collection and passes', () => {
    const report = checkProject(resignAfterChange(member({ delegated: false, by: 'user', at: '2026-11-04T14:00:00Z', verbatim: 'Breath and blink.', value: [{ motion: 'breath' }, { motion: 'blink' }], source: 'interview, chat' })));
    expect(codes(report)).toEqual([]);
  });

  test('current inherited coverage is checked on the resolved collection guide', () => {
    const guide = obj(waypoint(readTemplate('legacy-example-project.json'), 'motion').guide);
    expect(withCode(checkProject(member(guide)), 'GUIDE_ASK_UNANSWERED')).toEqual([]);
    guide.asks = arr(guide.asks).filter((entry) => obj(entry).id !== 'speed');
    expect(withCode(checkProject(member(guide)), 'GUIDE_ASK_UNANSWERED').map((f) => f.path)).toEqual(['interview.waypoints[motion].guide.asks[speed]']);
  });

  test('an inherited answer pointing at a null collection answer is silence', () => {
    const report = checkProject(member(null));
    const found = withCode(report, 'WAYPOINT_SILENT');
    expect(found.map((f) => f.path)).toEqual(['interview.waypoints[motion].guide']);
    expect(found[0]?.message).toContain("collection 'harbour' answer 'motion' is null");
  });

  test('an inherited answer outside a collection is unresolved', () => {
    const report = checkProject(fixture((p) => { waypoint(p, 'motion').guide = { basis: 'inherited', from: { collection: 'harbour', question: 'motion' }, by: 'interviewer', at: '2026-11-12T10:00:00Z' }; }));
    expect(withCode(report, 'INHERITED_UNRESOLVED').map((f) => f.path)).toEqual(['interview.waypoints[motion].guide']);
  });
});

describe('the command', () => {
  test('--json prints the report as one object', () => {
    const result = cli(['interview', '--check', '--json', fixture((p) => { waypoint(p, 'bones').guide = null; })], tempDir(), gitEnv());
    expect(result.code).toBe(1);
    const report = JSON.parse(result.stdout) as CheckReport;
    expect(report.ok).toBe(false);
    expect(report.refusals.map((f) => [f.code, f.path])).toContainEqual(['WAYPOINT_SILENT', 'interview.waypoints[bones].guide']);
    expect(report.derived?.waypoints).toContain('bones');
  });

  test('defaults to the current directory', () => {
    const dir = fixture();
    expect(cli(['interview', '--check'], dir, gitEnv()).code).toBe(0);
  });

  test('a folder with no project.json is refused by path', () => {
    const dir = tempDir();
    const result = cli(['interview', '--check', dir], dir, gitEnv());
    expect(result.code).toBe(1);
    expect(result.stdout).toContain(`PROJECT_JSON_MISSING: ${join(dir, 'project.json')}`);
  });

  test('usage errors exit 2', () => {
    expect(cli(['interview'], tempDir(), gitEnv())).toMatchObject({ code: 2, stderr: expect.stringContaining('INTERVIEW_MODE_MISSING') });
    expect(cli(['interview', '--check', '--loud'], tempDir(), gitEnv())).toMatchObject({ code: 2, stderr: expect.stringContaining('UNKNOWN_OPTION') });
    expect(cli(['interview', '--check', 'a', 'b'], tempDir(), gitEnv())).toMatchObject({ code: 2, stderr: expect.stringContaining('INTERVIEW_TOO_MANY_ARGUMENTS') });
  });

  test('--help lists interview --check', () => {
    expect(cli(['--help'], tempDir(), gitEnv()).stdout).toContain('rig-create interview --check [<project dir>] [--json]');
  });
});

describe('review fixes: an agent decision is real and dated', () => {
  test('an empty agent_decision is not a decision', () => {
    const report = checkProject(fixture((p) => { obj(waypoint(p, 'seethrough').guide).agent_decision = {}; }));
    expect(withCode(report, 'DELEGATION_UNDECIDED').map((f) => f.path)).toEqual(['interview.waypoints[seethrough].guide']);
  });

  test('a delegated checkpoint needs a boolean decision', () => {
    const report = checkProject(
      fixture((p) => {
        const checkpointed = arr(obj(p.plan).steps).map(obj).find((s) => obj(s.checkpoint).delegated === true);
        if (checkpointed === undefined) throw new Error('example has no delegated checkpoint');
        obj(checkpointed.checkpoint).agent_decision = {};
      }),
    );
    expect(withCode(report, 'DELEGATION_UNDECIDED').length).toBe(1);
    expect(withCode(report, 'DELEGATION_UNDECIDED')[0]?.path).toEndWith('.checkpoint');
  });
});

describe('pilot sign-off and step status gaps', () => {
  test('a redraft signed again preserves the earlier approval as history', () => {
    const report = checkProject(fixture((p) => {
      const latest = signoffs(p).filter(s => s.stage === 'plan-approved').at(-1)!;
      obj(p.plan).drafted_at = new Date(Date.parse(String(latest.at)) - 1).toISOString();
    }));
    expect(withCode(report, 'SIGNOFF_BEFORE_PLAN')).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test('an interview signature may predate the plan draft', () => {
    expect(withCode(checkProject(fixture()), 'SIGNOFF_BEFORE_PLAN')).toEqual([]);
  });

  test('planned is an unknown status even under a signed plan', () => {
    const report = checkProject(fixture((p) => { step(p, 'bones').status = 'planned'; }));
    const found = withCode(report, 'STEP_STATUS_UNKNOWN');
    expect(found.map((f) => f.path)).toEqual(['plan.steps[bones].status']);
    expect(found[0]?.message).toContain('"planned"');
    expect(found[0]?.message).toContain('pending');
  });

  test('a non-string explicit status is unknown', () => {
    const report = checkProject(fixture((p) => { step(p, 'bones').status = 1; }));
    expect(withCode(report, 'STEP_STATUS_UNKNOWN')).toHaveLength(1);
  });
});

describe('partial guide delegation', () => {
  test('a partial decision must name the remainder it covers', () => {
    const report = checkProject(fixture((p) => {
      delete obj(obj(waypoint(p, 'assemble').guide).agent_decision).covers;
    }));
    const found = withCode(report, 'GUIDE_PARTIAL_UNMARKED');
    expect(found.map((f) => f.path)).toEqual(['interview.waypoints[assemble].guide']);
    expect(found[0]?.message).toContain('covers');
  });

  test('whitespace is no coverage description', () => {
    const report = checkProject(fixture((p) => {
      obj(obj(waypoint(p, 'assemble').guide).agent_decision).covers = '  ';
    }));
    expect(withCode(report, 'GUIDE_PARTIAL_UNMARKED')).toHaveLength(1);
  });

  test('a named remainder needs a real decision before approval', () => {
    const report = checkProject(fixture((p) => {
      const decision = obj(obj(waypoint(p, 'assemble').guide).agent_decision);
      delete decision.reasoning;
    }));
    expect(withCode(report, 'DELEGATION_UNDECIDED').map((f) => f.path)).toEqual(['interview.waypoints[assemble].guide']);
  });

  test('a partial decision may wait while the plan is unsigned', () => {
    const report = checkProject(fixture((p) => {
      dropSignoffs(p, (s) => s.stage !== 'plan-approved');
      delete obj(obj(waypoint(p, 'assemble').guide).agent_decision).reasoning;
    }));
    expect(withCode(report, 'DELEGATION_UNDECIDED')).toEqual([]);
  });

  test('per-ask delegation names the remainder even with no agent_decision', () => {
    const report = checkProject(fixture((p) => {
      delete obj(waypoint(p, 'assemble').guide).agent_decision;
    }));
    expect(withCode(report, 'GUIDE_PARTIAL_UNMARKED').map((f) => f.path)).toEqual(['interview.waypoints[assemble].guide']);
  });
});

describe('appearance calls go to a person, not a step bar', () => {
  test.each(APPEARANCE_IN_MOTION_PHRASES)('warns on %s without changing the refusal verdict', (phrase) => {
    const report = checkProject(fixture((p) => { step(p, 'motion').bar = phrase; rehashSignoffs(p); }));
    expect(report.ok).toBe(true);
    expect(report.refusals).toEqual([]);
    expect(report.warnings).toEqual([expect.objectContaining({ code: 'QUESTION_SET_STALE', path: 'interview.question_set' }), expect.objectContaining({ code: 'PARTS_VERDICT_FILE_LEGACY', path: 'signoffs[3].evidence' }), expect.objectContaining({
      code: 'STEP_APPEARANCE_REVIEW', path: 'plan.steps[motion].bar',
      message: expect.stringContaining("person's rig-review"),
    }), expect.objectContaining({ code: 'RIGGING_INTERVIEW_PAINTING_LEGACY', path: 'painting' }), STAGE_ORDER_LEGACY_FINDING, expect.objectContaining({code:'INPUT_WRITER_MISSING',path:'inputs[0]'}), expect.objectContaining({code:'CHOICE_ANSWERS_LEGACY'}), expect.objectContaining({code:'CORRECTION_PATH_LEGACY',path:'corrections_contract'})]);
  });

  test('post wording names direction-review and remains an exit-0 warning through the CLI', () => {
    const project = readTemplate('legacy-example-project.json');
    const post = arr(obj(project.plan).steps).map(obj).find((s) => s.phase === 'post');
    if (post === undefined) throw new Error('example needs a post step');
    const dir = fixture((p) => { step(p, post.id as string).bar = 'Looks RIGHT in the loop'; rehashSignoffs(p); });
    const result = cli(['interview', '--check', dir], tempDir(), gitEnv());
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('warning STEP_APPEARANCE_REVIEW');
    expect(result.stdout).toContain("person's direction-review");
  });

  const warnings = (bar: Json | undefined, phase = 'rig', extra: JsonObject = {}) =>
    appearanceBarWarnings({ plan: { steps: [{ id: 'motion', phase, bar: bar ?? null, status: 'pending', ...extra }] } });

  test.each([
    'VISIBLE AT 1x', 'seen at 1x in the loop', 'looks right\n  in the loop',
    'smooth motion; version 2.4.1',
    'smooth motion; `render --fps 24 --at 4s --out v2.png`',
    'smooth motion; https://example.com/2px',
    'smooth motion; take 2',
  ])('does not mistake scales, commands or identifiers for a reading: %s', (bar) => {
    expect(warnings(bar)).toHaveLength(1);
  });

  test.each([
    'tip jump <= 2', 'tip jump ≤ .5', '0 < tip jump',
    'tip jump = -0.5', 'peak 2 px', 'peak 2pixels', 'peak 3 mm',
    'peak 1 cm', 'peak 1 m', 'peak 3 deg', 'peak 2 degrees',
    'peak 0.2 rad', 'peak 0.2 radians', 'peak 3°', 'area 5%',
    'duration 40 ms', 'duration 1 s', 'duration 2 seconds',
    'over 2 frames', 'peak 2 world units', 'peak 2 units',
  ])('recognizes numeric prose in a mixed bar: %s', (reading) => {
    expect(warnings(`perceived motion; ${reading}`)).toEqual([]);
  });

  test('reads only bar, warns before approval, and emits once for multiple phrases', () => {
    expect(warnings('smooth motion; perceived jiggle')).toHaveLength(1);
    expect(warnings('tip jump <= 2', 'rig', { note: 'smooth motion' })).toEqual([]);
    for (const bar of [undefined, null, 7, {}, []]) expect(warnings(bar)).toEqual([]);
    expect(warnings('smooth motion', 'unknown')).toEqual([]);
    expect(appearanceBarWarnings({ plan: { steps: [null, {}, 'smooth motion'] } })).toEqual([]);
  });

  test('measures the heuristic boundary with labeled false positives and negatives', () => {
    // These are deliberate limits, not a claim to judge appearance or parse all prose.
    const corpus = [
      { bar: 'perceived jiggle size', shouldWarn: true },
      { bar: 'looks right in the loop', shouldWarn: true },
      { bar: 'tip jump <= 2', shouldWarn: false },
      { bar: 'The bar is not "smooth motion"; count tip displacement', shouldWarn: false },
      { bar: 'The bounce feels believable', shouldWarn: true },
      { bar: 'smooth motion; unrelated duration 2 seconds', shouldWarn: true },
    ];
    const fp = corpus.filter((c) => !c.shouldWarn && warnings(c.bar).length > 0);
    const fn = corpus.filter((c) => c.shouldWarn && warnings(c.bar).length === 0);
    expect(fp.map((c) => c.bar)).toEqual(['The bar is not "smooth motion"; count tip displacement']);
    expect(fn.map((c) => c.bar)).toEqual(['The bounce feels believable', 'smooth motion; unrelated duration 2 seconds']);
  });
});
