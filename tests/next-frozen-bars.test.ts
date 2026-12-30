import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { canonicalProjectStage } from '../src/stages.ts';
import { baselineOf, newFindings } from '../src/refusal-baseline.ts';
import { NEXT_SCHEMA, nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { testClock } from './clock.ts';
import { fixture } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';
import { REPO, CHAIN_DIR, CHECKPOINTS_DIR, REMESH_DIR, CHAIN_NOW, sha256, runMainCapture, isRecordAdoption, expectRetiredVerdict, expectNumberedPostReadOnly, expectOwnerChatSignoff, preparePrintedOptions } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

interface CheckpointSpec {
  schema: string;
  stage: string;
  name: string;
  chain_step: number;
  pending: {
    act: string;
    commands: string[];
    command_roles: string[];
    awaits: string[];
  };
}

describe('Frozen Bar 1 — The chain is the answer key (example-chain checkpoints)', () => {
  const specFiles = readdirSync(CHECKPOINTS_DIR)
    .filter(name => name.endsWith('.json'))
    .sort();

  test('all six example-chain checkpoints exist and are compared dynamically against their pending blocks', () => {
    expect(specFiles).toEqual([
      '0a-interview-options.json',
      '0b-plan-pending.json',
      '1-parts-verdict.json',
      '2-rigging-answers.json',
      '3-rig-review.json',
      '4-direction-post.json',
    ]);
  });

  for (const file of specFiles) {
    const spec = JSON.parse(readFileSync(join(CHECKPOINTS_DIR, file), 'utf8')) as CheckpointSpec;
    const cpDir = join(CHECKPOINTS_DIR, spec.name);

    test(`checkpoint ${spec.name} (${spec.stage}): compares next --json with pending block and verifies record-decided differences`, () => {
      const res = nextCommand([cpDir, '--json'], CHAIN_NOW);
      expect(res.exit).toBe(0);
      const report = JSON.parse(res.stdout) as NextReport;
      const allMoves = report.moves;
      // The checkpoint recipes predate the Review workflow and owner-chat commands.
      const chatMoves=report.moves.filter(move=>move.command?.includes('--owner-chat'));
      for(const move of chatMoves){
        expect(move.role).toBe('human');expect(move.command).toContain('--said-at');expect(move.command).toContain('--relayed-by');
      }
      report.moves = report.moves.filter(move => !move.command?.startsWith('rig-create job ')
        && !move.command?.includes('--from-review') && !move.command?.includes('--owner-chat'));
      const project = JSON.parse(readFileSync(join(cpDir, 'project.json'), 'utf8')) as Record<string, unknown>;

      expect(report.schema).toBe(NEXT_SCHEMA);
      expect(report.stage).toBe(canonicalProjectStage(project.stage)!);

      if (spec.name === '0a-interview-options') {
        // The question's registered set takes precedence over the frozen signoff move.
        expect(report.awaits).toEqual(spec.pending.awaits.filter(field => field !== 'signoffs[stage=interview]'));
        // 4 INTERVIEW_INCOMPLETE refusals come first, matching the 4 unanswered questions.
        expect(report.refusals.map(r => [r.code, r.field])).toEqual([
          ['INTERVIEW_INCOMPLETE', 'interview.framing[rig_type].answer'],
          ['INTERVIEW_INCOMPLETE', 'interview.framing[reference].answer'],
          ['INTERVIEW_INCOMPLETE', 'interview.waypoints[seethrough].guide'],
          ['INTERVIEW_INCOMPLETE', 'interview.waypoints[assemble].guide'],
        ]);
        // Disagreement 1: interview.framing[0] (rig_type) has pending_options in project.json,
        // so its moves are the human chat question step, owner-chat relay, and optional Review display.
        const interview = project.interview as { framing: Record<string, unknown>[]; waypoints: Record<string, unknown>[] };
        expect(interview.framing[0]?.pending_options).toBeDefined();
        expect(chatMoves.map(m => m.field)).toEqual(['interview.framing[rig_type].pending_options']);
        expect(report.moves[0]).toMatchObject({
          role: 'human',
          field: 'interview.framing[rig_type].pending_options',
          awaits: 'interview.framing[rig_type].answer',
          command: null,
          act: expect.stringContaining('ask the owner in chat for interview.framing[rig_type] (option set chain-rig_type)'),
        });
        expect(report.moves[0]?.review_act).toBeUndefined();
        // Disagreement 2: reference, seethrough, assemble have no pending_options in project.json,
        // and plan.steps is [], so next names those missing fields in unanswered_by_record instead of guessing.
        expect(interview.framing[1]?.pending_options).toBeUndefined();
        expect(report.moves[1]?.unanswered_by_record).toBe('interview.framing[reference].pending_options');
        expect(report.moves[2]?.unanswered_by_record).toBe('interview.waypoints[seethrough].pending_options');
        expect(report.moves[3]?.unanswered_by_record).toBe('interview.waypoints[assemble].pending_options');
        expect((project.plan as { steps: unknown[] }).steps).toEqual([]);
        expect(report.moves.some(move => move.review_act?.kind === 'signoff' && move.review_act.stage === 'interview')).toBe(false);
      } else if (spec.name === '0b-plan-pending') {
        expect(report.awaits).toEqual(spec.pending.awaits);
        expect(report.moves).toEqual([]);
        expectOwnerChatSignoff(allMoves, 'plan-approved', cpDir);
      } else if (spec.name === '1-parts-verdict') {
        // The frozen checkpoint predates #557: evidence now comes before the
        // advance, and the owner is asked only after that advance is recorded.
        expect(project.review_acts ?? []).toEqual([]);
        expect(report.moves.find(m => m.role === 'agent')).toMatchObject({
          field: 'drafts[chain]', awaits: 'evidence/structure-chain.json',
          command: `rig-create structure-snapshot ${cpDir} --draft chain`,
        });
        expect(report.moves.find(m => m.role === 'producer')?.command).toBe(
          `rig-parts diff-components --stack ${cpDir}/derived/drafts/chain/input/recomposite_rig.png --painting ${cpDir}/inputs/painting.png --parts ${cpDir}/derived/drafts/chain/input/parts.json --floor 2 --threshold 40 --out ${cpDir}/evidence/diff-components.json`,
        );
        expect(report.moves.some(m => m.command?.startsWith('rig-create advance rigging '))).toBe(false);
        expect(report.moves.some(m => m.review_act?.kind === 'parts-verdict')).toBe(false);
        expect(report.moves.some(m => m.review_act?.kind === 'signoff')).toBe(false);
      } else if (spec.name === '2-rigging-answers') {
        expect(report.awaits).toEqual(spec.pending.awaits.filter(field => field !== 'signoffs[stage=rigging-interview]'));
        expect(report.refusals.map(r => [r.code, r.field])).toEqual([
          ['INTERVIEW_INCOMPLETE', 'interview.waypoints[bones].guide'],
          ['INTERVIEW_INCOMPLETE', 'interview.waypoints[meshes].guide'],
          ['INTERVIEW_INCOMPLETE', 'interview.waypoints[constraints].guide'],
          ['INTERVIEW_INCOMPLETE', 'interview.waypoints[turn].guide'],
          ['INTERVIEW_INCOMPLETE', 'interview.waypoints[motion].guide'],
        ]);
        // bones has pending_options in project.json; meshes, constraints, motion do not.
        expect(chatMoves.map(m => m.field)).toEqual(['interview.waypoints[bones].pending_options']);
        expect(report.moves[0]).toMatchObject({
          role: 'human',
          field: 'interview.waypoints[bones].pending_options',
          awaits: 'interview.waypoints[bones].guide',
          command: null,
          act: expect.stringContaining('ask the owner in chat for interview.waypoints[bones] (option set chain-bones)'),
        });
        expect(report.moves[0]?.review_act).toBeUndefined();
        expect(report.moves[1]?.unanswered_by_record).toBe('interview.waypoints[meshes].pending_options');
        expect(report.moves[2]?.unanswered_by_record).toBe('interview.waypoints[constraints].pending_options');
        expect(report.moves[3]?.unanswered_by_record).toBe('interview.waypoints[turn].pending_options');
        expect(report.moves[4]?.unanswered_by_record).toBe('interview.waypoints[motion].pending_options');
      } else if (spec.name === '3-rig-review') {
        expect(project.current).toBeUndefined();
        expect(report.refusals).toEqual([]);
        expect(report.awaits).toEqual(['versions[n=1].verdicts[review=rig-review]']);
        expectRetiredVerdict({ ...report, moves: allMoves }, 'versions[n=1].verdicts[review=rig-review]');
      } else if (spec.name === '4-direction-post') {
        expect(project.current).toBeUndefined();
        expect(allMoves.some(move => isRecordAdoption(move.command))).toBe(false);
        expect(report.refusals).toEqual([]);
        expectNumberedPostReadOnly({ ...report, moves: allMoves });
        expect(project.scenes).toBeUndefined();
      }
    });
  }
});

describe('Frozen Bar 2 — No suggested agent move refuses on a scratch copy', () => {
  test('recognizes record adoption with the project directory before or after the flag', () => {
    expect(isRecordAdoption("rig-create record rig --adopt 'project with spaces'")).toBe(true);
    expect(isRecordAdoption("rig-create record rig 'project with spaces' --adopt")).toBe(true);
    expect(isRecordAdoption('rig-create direction --adopt project')).toBe(false);
  });

  test('every standalone agent move executes with exit 0, no new refusals, and clean inputs stay clean', () => {
    const targets: { name: string; dir: string; now: number }[] = [
      ...readdirSync(CHECKPOINTS_DIR)
        .filter(name => !name.endsWith('.json'))
        .sort()
        .map(name => ({ name: `checkpoint:${name}`, dir: join(CHECKPOINTS_DIR, name), now: CHAIN_NOW })),
      { name: 'example-chain', dir: CHAIN_DIR, now: CHAIN_NOW },
      { name: 'example-remesh', dir: REMESH_DIR, now: CHAIN_NOW },
      { name: 'example-numbered', dir: fixture(() => {}, 'example-numbered/example-project.json'), now: CHAIN_NOW },
    ];

    // Also include an open-step project in `parts` where `step-status` is an agent move.
    const openStepDir = join(tempDir(), 'open-step-parts');
    cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), openStepDir, { recursive: true });
    const openStepProj = JSON.parse(readFileSync(join(openStepDir, 'project.json'), 'utf8')) as {
      plan: { steps: { id: string; status: string; status_history?: unknown[] }[] };
    };
    openStepProj.plan.steps[0]!.status = 'pending';
    openStepProj.plan.steps[0]!.status_history = [];
    writeFileSync(join(openStepDir, 'project.json'), `${JSON.stringify(openStepProj, null, 2)}\n`);
    targets.push({ name: 'open-step-parts', dir: openStepDir, now: CHAIN_NOW });

    let executedCount = 0;
    for (const target of targets) {
      const report = nextProject(target.dir, target.now);
      const agentMoves = report.moves.filter(m => m.role === 'agent');
      for (const [moveIndex, move] of agentMoves.entries()) {
        // Review workflows require one live host and a human export between commands;
        // their complete ordered execution is covered in job-acts-picks.test.ts (#502).
        if (move.command?.startsWith('rig-create job ') || move.command?.includes('--from-review')) continue;
        // Adoption is offered as an explicit migration and verified by its own read-only next tests.
        if (isRecordAdoption(move.command)) continue;
        if (move.act.startsWith('NUMBERED_ACT_RETIRED:')) {
          expect(move.command).toBeNull();
          continue;
        }
        expect(typeof move.command).toBe('string');
        expect(move.command!.startsWith('rig-create ')).toBe(true);
        const scratch = join(tempDir(), 'scratch');
        cpSync(target.dir, scratch, { recursive: true });
        const printed = nextProject(scratch, target.now).moves.filter(m => m.role === 'agent')[moveIndex]!.command!;
        const argv = preparePrintedOptions(scratch, printed, target.now);
        const run = runMainCapture(argv, target.now);
        expect(run.stderr, `${target.name} -> ${move.command}`).toBe('');
        expect(run.code, `${target.name} -> ${move.command}`).toBe(0);
        const afterCheck = checkProject(scratch, undefined, { now: target.now, readOnly: true });
        const beforeCheck = checkProject(target.dir, undefined, { now: target.now, readOnly: true });
        expect(newFindings(baselineOf(beforeCheck), afterCheck.refusals), `${target.name} -> ${move.command} new refusals`).toEqual([]);
        if (beforeCheck.refusals.length === 0) expect(afterCheck.refusals).toEqual([]);
        executedCount++;
      }
    }
    expect(executedCount).toBeGreaterThanOrEqual(3);
  });
});

describe('Frozen Bar 3 — Agent commands never invent human acts', () => {
  const FORBIDDEN_WRITERS = [
    /^rig-create\s+signoff\b(?!.*--from-review\b)/,
    /^rig-create\s+review\b(?!.*--from-review\b)/,
    /^rig-create\s+parts-review\b(?!.*--from-review\b)/,
    /^rig-create\s+interview-answer\b(?!.*--from-review\b)/,
    /^rig-create\s+reopen\b/,
    /^rig-create\s+pause\b/,
    /^rig-create\s+resume\b/,
    /^rig-create\s+amend\b/,
    /--by\s+user\b/,
    /--by\s+owner\b/,
  ];

  test('agent moves never record human acts and ordinary Review acts retain tool routing', () => {
    const dirs = [
      ...readdirSync(CHECKPOINTS_DIR)
        .filter(name => !name.endsWith('.json'))
        .sort()
        .map(name => join(CHECKPOINTS_DIR, name)),
      CHAIN_DIR,
      REMESH_DIR,
      fixture(() => {}, 'example-numbered/example-project.json'),
    ];

    for (const dir of dirs) {
      const report = nextProject(dir, CHAIN_NOW);
      for (const move of report.moves) {
        if (move.role === 'agent' || move.role === 'producer') {
          if (move.command === null) {
            expect(move.role).toBe('agent');
            expect(move.field).toMatch(/^(?:drafts|versions)$/);
            expect(move.awaits).toBe(move.field);
            expect(move.act).toMatch(/^NUMBERED_ACT_RETIRED: Numbered (?:drafts|rig registrations|scenes and posts) are read-only\./);
            continue;
          }
          expect(typeof move.command).toBe('string');
          for (const pattern of FORBIDDEN_WRITERS) {
            expect(move.command!).not.toMatch(pattern);
          }
        } else {
          expect(move.role).toBe('human');
          if(move.command!==null){
            expect(move.command).toMatch(/^rig-create (?:interview-answer|signoff) /);
            for(const flag of ['--owner-chat','--said-at','--relayed-by'])expect(move.command).toContain(flag);
            expect(move.command).not.toContain('--from-review');
          } else expect(move.command).toBeNull();
          expect(move.act).not.toMatch(/--by\s+user\b/);
        }
      }
    }
  });
});

describe('Frozen Bar 4 — Read-only and deterministic across every example', () => {
  test('project.json and the directory tree are byte-identical before and after next and next --json', () => {
    const dirs = [
      ...readdirSync(CHECKPOINTS_DIR)
        .filter(name => !name.endsWith('.json'))
        .sort()
        .map(name => join(CHECKPOINTS_DIR, name)),
      CHAIN_DIR,
      REMESH_DIR,
      fixture(() => {}, 'example-numbered/example-project.json'),
    ];

    for (const dir of dirs) {
      const beforeProjectHash = sha256(readFileSync(join(dir, 'project.json')));
      const beforeTree = treeDigest(dir);

      const text1 = nextCommand([dir], CHAIN_NOW);
      const text2 = nextCommand([dir], CHAIN_NOW);
      const json1 = nextCommand([dir, '--json'], CHAIN_NOW);
      const json2 = nextCommand([dir, '--json'], CHAIN_NOW);

      expect(text1.exit).toBe(0);
      expect(text1.stdout).toBe(text2.stdout);
      expect(json1.exit).toBe(0);
      expect(json1.stdout).toBe(json2.stdout);

      const afterProjectHash = sha256(readFileSync(join(dir, 'project.json')));
      const afterTree = treeDigest(dir);

      expect(afterProjectHash).toBe(beforeProjectHash);
      expect([...afterTree.entries()]).toEqual([...beforeTree.entries()]);
    }
  });
});

test('#1549 every printed placeholder command has a note in current and frozen examples', () => {
  const dirs = [
    join(REPO, 'templates/example-current'),
    CHAIN_DIR,
    REMESH_DIR,
    join(REPO, 'templates/example-numbered/example-direction'),
    fixture(() => {}, 'example-numbered/example-project.json'),
    ...readdirSync(CHECKPOINTS_DIR, { withFileTypes: true }).filter(entry => entry.isDirectory())
      .map(entry => join(CHECKPOINTS_DIR, entry.name)),
  ];
  let placeholderCommands = 0;
  for (const dir of dirs) {
    const plain = nextCommand([dir], CHAIN_NOW);
    expect(plain.exit).toBe(0);
    const json = nextCommand([dir, '--json'], CHAIN_NOW);
    expect(json.exit).toBe(0);
    const { moves } = JSON.parse(json.stdout) as NextReport;
    const rendered = plain.stdout.split(/^  \[(?:agent|human|producer)\] \(/m).slice(1);
    expect(rendered).toHaveLength(moves.length);
    for (const [index, move] of moves.entries()) {
      const command = move.runnable_command ?? move.command;
      if (command === null || !/<[^<>\r\n]+>/.test(command)) continue;
      const headline = `${move.field} -> ${move.awaits}) ${command}`;
      expect(rendered[index]!.startsWith(headline)).toBe(true);
      const detail = rendered[index]!.slice(headline.length).match(/^(?:\n {4}[^\n]*)*/)?.[0] ?? '';
      const note = detail.split('\n').some(line => line.startsWith('    ')
        && !/^    (?:Accepted value for |unanswered by record: |lapse \[)/.test(line));
      placeholderCommands++;
      expect(note, `${dir}\n${headline}`).toBe(true);
    }
  }
  expect(placeholderCommands).toBeGreaterThan(0);
});
