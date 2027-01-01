import { afterEach, describe, expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { Refusal, USAGE_EXIT } from '../src/refusal.ts';
import { signoffCommand, testClock } from './clock.ts';
import { fixture } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { CHAIN_DIR, CHECKPOINTS_DIR, CHAIN_NOW, historicalAdvance, runMainCapture, printedArgs, expectRetiredVerdict } from './next-test-helpers.ts';
import { checkLapsedApprovals, checkRenewedSignoffs, checkMotionAmendment } from './next-frozen-plants-lapses.ts';
import { checkInterviewComments, checkNumberedFeedback } from './next-frozen-plants-feedback.ts';
import { checkPartsVerdictReceipts, checkDraftDiffComponents } from './next-frozen-plants-parts.ts';

afterEach(() => testClock.reset());

describe('Frozen Bar 5 — Plants (lapsed approval, changed bound input DRAFT_RIG_FILE, accepted project)', () => {
  test('plant 1: a lapsed approval appears as a human re-approval item naming the lapse (reopens[] and amendments[])', checkLapsedApprovals);

  test('#755 later current re-signoffs of the same stage or checkpoint heal an amendment lapse in next', checkRenewedSignoffs);

  test('#1239 next keeps a re-signed constraints checkpoint live through a motion-track amendment', checkMotionAmendment);

  test('plant 2: a changed bound input appears as its DRAFT_RIG_FILE refusal with CHECKS.md fix ahead of every forward move', () => {
    const dir = join(tempDir(), 'tampered-draft');
    cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), dir, { recursive: true });
    const boundFile = join(dir, 'derived/drafts/chain/input/parts.json');
    writeFileSync(boundFile, `${readFileSync(boundFile, 'utf8')}\n`);

    const report = nextProject(dir, CHAIN_NOW);
    expect(report.refusals.length).toBeGreaterThan(0);
    expect(report.refusals[0]?.code).toBe('DRAFT_RIG_FILE');
    expect(report.refusals[0]?.field).toBe('drafts[0]');
    expect(report.refusals[0]?.fix).toBe('restore its frozen config, parts and output files');
    // A project that does not check clean has no forward move.
    expect(report.moves).toEqual([]);
    expect(report.awaits).toEqual([]);

    const text = nextCommand([dir], CHAIN_NOW);
    expect(text.exit).toBe(0);
    expect(text.stdout).toContain('[DRAFT_RIG_FILE]');
    expect(text.stdout).toContain('no forward move (resolve refusals first)');
  });

  test('plant 3: an accepted numbered project retains acceptance without offering migration', () => {
    for (const dir of [CHAIN_DIR, fixture(() => {}, 'example-numbered/example-project.json')]) {
      const jsonRes = nextCommand([dir, '--json'], CHAIN_NOW);
      expect(jsonRes.exit).toBe(0);
      const report = JSON.parse(jsonRes.stdout) as NextReport;
      expect(report.accepted).toBe(true);
      expect(report.refusals).toEqual([]);
      expect(report.awaits).toEqual([]);
      expect(report.moves).toEqual([]);

      const textRes = nextCommand([dir], CHAIN_NOW);
      expect(textRes.exit).toBe(0);
      expect(textRes.stdout).toContain('no remaining move (project is accepted)');
    }
  });

  test.each([
    { state: 'accepted project', accepted: true },
    { state: 'bounced rig', accepted: false },
  ])('#846/#856 next shows only open interview comments and executable moves ($state)', checkInterviewComments);

  test('plant 4 (lagging stage): after human signoff the resolving advance is emitted as an agent move that leaves a clean scratch copy (#981: lag is no finding)', () => {
    const dir = join(tempDir(), 'stage-lagging');
    cpSync(join(CHECKPOINTS_DIR, '0b-plan-pending'), dir, { recursive: true });
    testClock.set(new Date(CHAIN_NOW));
    signoffCommand(['plan-approved', dir, '--by', 'user', '--verbatim-file', join(dir, 'evidence/approval.txt')]);

    const report = nextProject(dir, CHAIN_NOW);
    expect(report.refusals).toEqual([]);
    const advanceMove = report.moves.find(m => m.role === 'agent');
    expect(advanceMove).toMatchObject({
      role: 'agent',
      field: 'stage',
      awaits: 'project.stage',
      command: `rig-create advance parts ${dir}`,
    });

    const scratch = join(tempDir(), 'stage-lagging-scratch');
    cpSync(dir, scratch, { recursive: true });
    const argv = printedArgs(advanceMove!.command!).slice(1);
    const run = runMainCapture(argv.map(arg => arg === dir ? scratch : arg), CHAIN_NOW);
    expect(run.stderr).toBe('');
    expect(run.code).toBe(0);
    const afterCheck = checkProject(scratch, undefined, { now: CHAIN_NOW, readOnly: true });
    expect(afterCheck.refusals).toEqual([]);
  });

  test('plant 5 (parts-verdict receipts): legacy CLI approval retains snapshot repair; API approval follows prepared evidence', checkPartsVerdictReceipts, 30_000);

  test('#674 numbered rig and direction feedback remain visible without authoring moves', checkNumberedFeedback);

  test('plant 7 (build/rig + build/render draft layout with inside figure mask): reuses draft diff-components report when sha matches and carries stack + --figure when re-run is required', checkDraftDiffComponents);

  test('plant 8 (parts-review agent diff-classes move): missing map withholds the fresh human verdict until evidence is ready', () => {
    const dir = join(tempDir(), 'diff-classes-move');
    cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), dir, { recursive: true });
    cpSync(join(CHAIN_DIR, 'evidence/diff-components.json'), join(dir, 'evidence/diff-components.json'));
    testClock.set(new Date(CHAIN_NOW));
    historicalAdvance(dir, 'parts-review', CHAIN_NOW);

    const report = nextProject(dir, CHAIN_NOW + 1000);
    expect(report.awaits).toContain('diff_map');
    const diffMove = report.moves.find(m => m.field === 'diff_map');
    expect(diffMove).toEqual({
      role: 'agent',
      field: 'diff_map',
      awaits: 'diff_map',
      act: 'record agent component classification for evidence/diff-components.json in diff_map',
      command:
        `rig-create diff-classes ${dir} --diff-report evidence/diff-components.json --by agent`,
    });
    expect(report.moves.some(m => m.review_act?.kind === 'parts-verdict')).toBe(false);
    expect(report.moves.some(m => m.review_act?.kind === 'signoff')).toBe(false);
    const snapshot = report.moves.find(m => m.command?.startsWith('rig-create structure-snapshot'))!;
    expect(runMainCapture(printedArgs(snapshot.command!).slice(1), CHAIN_NOW + 1000)).toMatchObject({ code: 0, stderr: '' });

    const execArgs = printedArgs(diffMove!.command!).slice(1);
    const execRes = runMainCapture(execArgs, CHAIN_NOW + 1000);
    expect(execRes.stderr).toBe('');
    expect(execRes.code).toBe(0);

    const afterReport = nextProject(dir, CHAIN_NOW + 1000);
    expect(afterReport.awaits).not.toContain('diff_map');
    expect(afterReport.moves.find(m => m.field === 'diff_map')).toBeUndefined();
    expectRetiredVerdict(afterReport, 'review_acts[kind=parts-verdict,draft_id=chain]');
    expect(afterReport.moves.some(m => m.review_act?.kind === 'signoff')).toBe(false);
  });

  test('usage errors refuse with NEXT_USAGE and exit 2', () => {
    expect(() => nextCommand(['--bogus'], CHAIN_NOW)).toThrow(Refusal);
    try {
      nextCommand(['--bogus'], CHAIN_NOW);
    } catch (err) {
      expect(err).toBeInstanceOf(Refusal);
      expect((err as Refusal).code).toBe('NEXT_USAGE');
      expect((err as Refusal).exitCode).toBe(USAGE_EXIT);
    }
    const cliRes = runMainCapture(['next', 'a', 'b'], CHAIN_NOW);
    expect(cliRes.code).toBe(USAGE_EXIT);
    expect(cliRes.stderr).toContain('NEXT_USAGE');
  });
});
