import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JOB_COMMENTS_ACT_SCHEMA, startJobHost, type JobOwnerHost } from '@rig-c/review/job-host';
import { checkProject } from '../src/check.ts';
import { openCreateJob } from '../src/job-host.ts';
import { prepareDraftManifest, readPublished } from '../src/job-publication.ts';
import { acknowledgePublication, enqueuePublication, jobHostStateRoot, readWriterBinding, reconcilePublication } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { baselineOf, newFindings } from '../src/refusal-baseline.ts';
import { agentCall } from '../src/job-acts.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { Refusal, USAGE_EXIT } from '../src/refusal.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { stepStatusCommand, amendCommand, signoffCommand, testClock } from './clock.ts';
import { readHistoricalRigV1Approval, seedHistoricalPendingAsk, seedHistoricalVerdictAct, seedStoredPartsVerdictAct, seedStoredVerdict } from './historical-review-fixture.ts';
import { plantLegacyReopen, arr, fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDirectionPost, seedRetainedDraft, seedRetainedRigVersion, seedRetainedScene } from './numbered-seed.ts';
import { recordPartsReceipt } from './parts-receipt-fixture.ts';
import { seedStoredCheckpointSignoff } from './historical-checkpoint-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHAIN_DIR, CHECKPOINTS_DIR, REMESH_DIR, CHAIN_NOW, historicalAdvance, sha256, runMainCapture, printedArgs, expectRetiredVerdict, expectNumberedPostReadOnly } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

describe('Frozen Bar 5 — Plants (lapsed approval, changed bound input DRAFT_RIG_FILE, accepted project)', () => {
  test('plant 1: a lapsed approval appears as a human re-approval item naming the lapse (reopens[] and amendments[])', () => {
    const dir = join(tempDir(), 'reopened');
    cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), dir, { recursive: true });
    const words = join(dir, 'words.txt');
    writeFileSync(words, 'Reopen the synthetic project to parts.\n');
    const reopenAt = Date.parse('2026-11-06T02:00:00Z');
    testClock.set(new Date(reopenAt));
    plantLegacyReopen(dir, 'parts', { by: 'owner', wordsFile: words });

    const report = nextProject(dir, reopenAt);
    expect(report.refusals).toEqual([]);
    const lapseMoves = report.moves.filter(m => m.lapse !== undefined);
    expect(lapseMoves.map(m => [m.role, m.field, m.lapse?.code, m.lapse?.target_field])).toEqual([
      ['human', 'reopens[0]', 'REOPEN_SIGNOFF_LAPSED', 'signoffs[2]'],
      ['human', 'reopens[0]', 'REOPEN_SIGNOFF_LAPSED', 'signoffs[3]'],
      ['human', 'reopens[0]', 'REOPEN_SIGNOFF_LAPSED', 'signoffs[4]'],
      ['human', 'reopens[0]', 'REOPEN_SIGNOFF_LAPSED', 'signoffs[6]'],
    ]);
    for (const move of lapseMoves) {
      expect(move.act).toContain('reopens[0]');
      expect(move.act).toContain(move.lapse!.code);
    }
    const [checkpointLapse, ...stageLapses] = lapseMoves;
    expect(checkpointLapse?.awaits).toBe('signoffs[checkpoint=assemble]');
    expect(checkpointLapse?.review_act).toBeUndefined();
    expect(checkpointLapse?.command).toBeNull();
    expect(checkpointLapse).toMatchObject({
      lapse: { code: 'REOPEN_SIGNOFF_LAPSED' },
      act: expect.stringContaining('retain the lapsed signature and use step-status to continue progress'),
    });
    for (const move of stageLapses) expect(move.command).toBeNull();
    expectRetiredVerdict(report, 'signoffs[stage=parts-review]');

    // The remesh example retains its accepted stage while resuming at parts-review.
    const remeshReport = nextProject(REMESH_DIR, CHAIN_NOW);
    expect(remeshReport).toMatchObject({ refusals: [], stage: 'accepted', effective_stage: 'parts' });
    const remeshLapses = remeshReport.moves.filter(m => m.lapse?.code === 'AMENDED_STEP');
    expect(remeshLapses.length).toBeGreaterThan(0);
    for (const move of remeshLapses) {
      expect(move.role).toBe('human');
      expect(move.field).toBe('amendments[0]');
      expect(move.command).toBeNull();
    }

    // Also verify an amendment lapse plant.
    const amendDir = fixture();
    const amendAt = Date.parse('2026-11-20T00:00:00Z');
    testClock.set(new Date(amendAt));
    writeFileSync(join(amendDir, 'replacement.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    writeFileSync(join(amendDir, 'words.txt'), 'Amend synthetic part.\n');
    amendCommand([
      'parts',
      amendDir,
      '--kind',
      'part',
      '--target',
      'panel',
      '--change',
      'replacement.svg',
      '--by',
      'owner',
      '--verbatim-file',
      join(amendDir, 'words.txt'),
    ]);
    const amendReport = nextProject(amendDir, amendAt);
    const amendLapses = amendReport.moves.filter(m => m.lapse?.code === 'AMENDED_STEP');
    expect(amendLapses.length).toBeGreaterThan(0);
    expect(amendLapses[0]?.role).toBe('human');
    expect(amendLapses[0]?.field).toBe('amendments[0]');
    expect(amendLapses[0]?.awaits).toBe('signoffs[checkpoint=assemble]');
    expect(amendLapses[0]?.command).toBeNull();
    expect(amendLapses[0]?.act).toContain('Create 2.8.0');
  });

  test('#755 later current re-signoffs of the same stage or checkpoint heal an amendment lapse in next', () => {
    const dir = fixture();
    const words = join(dir, 'words.txt');
    writeFileSync(join(dir, 'replacement.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    writeFileSync(words, 'Re-approve the synthetic stage after the amendment.\n');

    const beforeAmendAt = Date.parse('2026-11-19T00:00:00Z');
    testClock.set(new Date(beforeAmendAt));
    signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words]);

    const amendAt = Date.parse('2026-11-20T00:00:00Z');
    testClock.set(new Date(amendAt));
    amendCommand([
      'rigging',
      dir,
      '--kind',
      'part',
      '--target',
      'panel',
      '--change',
      'replacement.svg',
      '--by',
      'owner',
      '--verbatim-file',
      words,
    ]);
    expect(nextProject(dir, amendAt).moves.filter(m => m.lapse?.code === 'AMENDED_STEP').map(m => [m.awaits, m.command === null])).toEqual([
      ['signoffs[checkpoint=constraints]', true],
      ['signoffs[stage=post-interview]', true],
    ]);

    testClock.set(new Date(amendAt + 60_000));
    signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words]);
    testClock.set(new Date(amendAt + 120_000));
    signoffCommand(['post-interview', dir, '--by', 'owner', '--verbatim-file', words]);
    const remainingLapses = nextProject(dir, amendAt + 120_000).moves.filter(m => m.lapse?.code === 'AMENDED_STEP');
    expect(remainingLapses.map(m => m.awaits)).toEqual([
      'signoffs[checkpoint=constraints]',
    ]);
    const checkpointLapse = remainingLapses[0]!;
    expect(checkpointLapse).toMatchObject({ role: 'human', field: 'amendments[0]' });
    expect(checkpointLapse.review_act).toBeUndefined();
    expect(checkpointLapse.command).toBeNull();
    expect(checkpointLapse.act).toContain('Create 2.8.0');

    const recordPath = join(dir, 'project.json');
    const retained = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    const first = seedStoredCheckpointSignoff(retained, 'rigging', 'constraints', {
      by: 'owner', at: amendAt + 180_000, verbatim: readFileSync(words, 'utf8'),
    });
    Object.assign(first, { source: OWNER_CHAT_SOURCE, said_at: first.at, relayed_by: 'synthetic-relay' });
    seedStoredCheckpointSignoff(retained, 'rigging', 'constraints', {
      by: 'owner', at: amendAt + 240_000, verbatim: readFileSync(words, 'utf8'),
    });
    writeFileSync(recordPath, JSON.stringify(retained));
    expect(nextProject(dir, amendAt + 240_000).moves.filter(m => m.lapse?.code === 'AMENDED_STEP')).toEqual([]);

    const checked = checkProject(dir, undefined, { now: amendAt + 240_000 });
    expect(checked.refusals).toEqual([]);
    expect(checked.amendments?.[0]?.lapsed.filter(a => a.stage === 'post-interview')).toHaveLength(2);
    expect(checked.amendments?.[0]?.lapsed.filter(a => a.checkpoint === 'constraints')).toHaveLength(2);

    const healed = nextProject(dir, amendAt + 240_000);
    expect(healed.refusals).toEqual([]);
    expect(healed.moves.filter(m => m.lapse !== undefined)).toEqual([]);
    expect(healed.moves.some(m => m.act.startsWith('re-approve '))).toBe(false);
  });

  test('#1239 next keeps a re-signed constraints checkpoint live through a motion-track amendment', () => {
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    const replacement = 'replacement.json';
    const words = join(dir, 'words.txt');
    writeFileSync(join(dir, replacement), '{}\n');
    writeFileSync(words, 'Update the synthetic rig and approve the revised constraints.\n');
    const signoffAwait = 'signoffs[checkpoint=constraints]';
    const owner = ['--by', 'owner', '--verbatim-file', words];

    testClock.set(EXAMPLE_NOW);
    expect(amendCommand(['rigging', dir, '--kind', 'config-field', '--target', '/constraints', '--change', replacement, ...owner]).exit).toBe(0);
    const lapsed = nextProject(dir, testClock.now());
    expect(lapsed.awaits).toContain(signoffAwait);
    expect(lapsed.moves).toContainEqual(expect.objectContaining({
      awaits: signoffAwait, lapse: expect.objectContaining({ code: 'AMENDED_STEP', source_field: 'amendments[0]' }),
    }));
    testClock.set(EXAMPLE_NOW + 60_000);
    expect(stepStatusCommand(['constraints', 'in-progress', dir, '--by', 'agent']).exit).toBe(0);
    const path = join(dir, 'project.json');
    const project = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
    const constraints = arr(obj(project.plan).steps).map(obj).find(step => step.id === 'constraints')!;
    const at = testClock.iso();
    constraints.status = 'at-checkpoint';
    constraints.status_history = [...arr(constraints.status_history), { from_status: 'in-progress',
      status: 'at-checkpoint', by: 'agent', at, checkpoint_required: true, signoff: null }];
    project.signoffs = [...arr(project.signoffs), { stage: 'rigging', checkpoint: 'constraints', by: 'owner',
      at, verbatim: readFileSync(words, 'utf8') }];
    writeFileSync(path, JSON.stringify(project));
    const replacementSignoff = `signoffs[${arr(project.signoffs).length - 1}]`;
    expect(nextProject(dir, testClock.now()).awaits).not.toContain(signoffAwait);

    testClock.set(EXAMPLE_NOW + 120_000);
    expect(amendCommand(['rigging', dir, '--kind', 'motion-track', '--target', 'idle', '--change', replacement, ...owner]).exit).toBe(0);
    const checked = checkProject(dir, undefined, { now: testClock.now() });
    expect(checked.refusals).toEqual([]);
    expect(checked.amendments?.[1]?.keep_by_binding).toEqual([expect.objectContaining({
      path: replacementSignoff, stage: 'rigging', checkpoint: 'constraints',
    })]);
    const next = nextProject(dir, testClock.now());
    expect(next.refusals).toEqual([]);
    expect(next.awaits).not.toContain(signoffAwait);
    expect(next.moves.some(move => move.awaits === signoffAwait)).toBe(false);
    expect(next.moves).toContainEqual(expect.objectContaining({
      field: 'plan.steps[constraints].status', command: `rig-create step-status constraints done ${dir} --by agent`,
    }));
  });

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
  ])('#846/#856 next shows only open interview comments and executable moves ($state)', ({ accepted }) => {
    const dir = join(realpathSync(tempDir()), 'routed interview comments');
    cpSync(accepted ? CHAIN_DIR : join(CHECKPOINTS_DIR, '3-rig-review'), dir, { recursive: true });
    const file = join(dir, 'project.json');
    if (!accepted) {
      const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
      const bounce = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/historical-review/main/chained-mesh-v1-bounce.json'), 'utf8')) as JsonObject;
      arr(obj(arr(project.versions)[0]).verdicts).push(bounce);
      writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
    }
    const original = readFileSync(file, 'utf8');
    const project = JSON.parse(original) as JsonObject;
    const originalReceipts = arr(project.review_acts);
    const receiptPath = `review_acts[${originalReceipts.length}]`;
    const question = 'motion';
    const waypoint = arr(obj(project.interview).waypoints).map(obj).find(row => row.id === question)!;
    const answer = obj(waypoint.guide);
    const choice = obj(answer.choice);
    const set = obj(choice.set);
    const setFile = { path: String(set.path), sha256: String(set.sha256) };
    const setId = String(JSON.parse(readFileSync(join(dir, setFile.path), 'utf8')).id);
    const record = { path: 'project.json', sha256: sha256(original) };
    const binding = {
      record,
      selection: { kind: 'option-set', questionId: question, setId },
      inputs: [],
      optionSet: { id: setId, sha256: setFile.sha256 },
      optionSetFile: setFile,
      plan: null,
      subjects: [{ kind: 'interview-picks', questionId: question, setId }],
      files: [setFile, record],
    };
    // Use #838's synthetic record-act envelope, with a source and survey bound to this chain's answer.
    const envelope = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/record-acts/picks.json'), 'utf8')) as JsonObject;
    const act4 = {
      ...envelope,
      at: answer.at!,
      source: { sourceHash: sha256(JSON.stringify({ schema: 'rig-review-job-record-source/1', ...binding })),
        projectHash: record.sha256, subject: 'option-set', ...binding },
      value: {
        questionId: question,
        note: choice.note ?? '',
        selections: arr(choice.picks).map(obj).map(pick => ({
          itemId: pick.ask!, optionId: pick.option_id!, otherText: pick.other_text ?? null,
        })),
      },
    };
    const comments: { text: string; anchor?: { name: string } }[] = [
      { text: '  General owner comment.\r\n' },
      { text: 'At the edge.\n끝', anchor: { name: 'painting.png' } },
    ];
    const act6 = { ...act4, schema: JOB_COMMENTS_ACT_SCHEMA, value: { ...act4.value, comments } };
    const saveReceipt = (act: JsonObject, feedbackRoute?: JsonObject) => {
      const bytes = JSON.stringify(act);
      project.review_acts = [...originalReceipts, {
        schema: 'rig-create/review-act@1', kind: 'interview-picks', question,
        jobId: envelope.jobId!, actId: envelope.actId!, bytes, sha256: sha256(bytes),
        version_hash: sha256(JSON.stringify(choice)),
        ...(feedbackRoute === undefined ? {} : { feedback_route: feedbackRoute }),
      }];
      writeFileSync(file, JSON.stringify(project));
    };
    const check = () => checkProject(dir, undefined, { now: CHAIN_NOW, readOnly: true });
    const nextText = () => nextCommand([dir], CHAIN_NOW);
    const nextJson = () => nextCommand([dir, '--json'], CHAIN_NOW);
    const baseline = { check: check(), text: nextText(), json: nextJson() };

    saveReceipt(act4);
    expect(check()).toEqual(baseline.check);
    expect(nextText()).toEqual(baseline.text);
    expect(nextJson()).toEqual(baseline.json);

    saveReceipt(act6);
    const legacy = check();
    expect(legacy.refusals).toEqual([]);
    expect(legacy.warnings).toHaveLength(baseline.check.warnings.length + 1);
    expect(legacy.warnings).toContainEqual(expect.objectContaining({ code: 'REVIEW_ANSWER_COMMENTS_UNROUTED', path: receiptPath }));
    expect(nextJson()).toEqual(baseline.json);
    expect(nextText()).toEqual(baseline.text);

    const route = { question, comments: comments.map((comment, index) => ({ order: index + 1, ...comment })) };
    saveReceipt(act6, route);
    const routedCheck = check();
    expect(routedCheck).toEqual(baseline.check);
    const feedbackOpen = () => check().warnings.filter(w => w.code === 'FEEDBACK_OPEN');
    const beforeFeedbackOpen = feedbackOpen();
    expect(beforeFeedbackOpen).toHaveLength(accepted ? 0 : 1);
    const json = nextJson();
    expect(json.exit).toBe(0);
    const baseReport = JSON.parse(baseline.json.stdout) as NextReport;
    const report = JSON.parse(json.stdout) as NextReport;
    expect(report).toMatchObject({ accepted, refusals: [] });
    const commentPaths = comments.map((_, index) => `${receiptPath}.feedback_route.comments[${index}]`);
    const routedWarnings = (report: NextReport) => (report.warnings ?? []).filter(w => w.code === 'REVIEW_ANSWER_COMMENT_ROUTED');
    const warnings = routedWarnings(report);
    expect(warnings.map(({ code, path }) => ({ code, path }))).toEqual(commentPaths.map(path => ({
      code: 'REVIEW_ANSWER_COMMENT_ROUTED', path,
    })));
    for (const [index, warning] of warnings.entries()) {
      const comment = comments[index]!;
      expect(warning.message).toContain(`project.json.${warning.path}`);
      expect(warning.message).toContain(`interview answer ${question}, owner comment ${index + 1}`);
      expect(warning.message).toContain(comment.text);
      if (comment.anchor) expect(warning.message).toContain(JSON.stringify(comment.anchor));
    }
    const text = nextText();
    expect(text.stdout).toContain(warnings.map(w => `  WARN [${w.code}]: ${w.message}\n`).join(''));
    const commentMoves = report.moves.slice(baseReport.moves.length);
    expect(commentMoves).toHaveLength(2);
    expect(report.moves).toEqual([...baseReport.moves, ...commentMoves]);
    expect(report.awaits).toEqual([...baseReport.awaits, ...commentPaths]);

    const reasonFile = join(dir, 'comment reason.txt');
    const reason = 'The synthetic guide already covers this comment.';
    writeFileSync(reasonFile, reason);
    const executeMove = (index: number) => {
      const move = commentMoves[index]!;
      expect(move).toMatchObject({ role: 'agent', field: commentPaths[index], awaits: commentPaths[index] });
      expect(move.act).toContain('--resolved-by-answer');
      const argv = printedArgs(move.command!);
      expect(argv).toEqual(['rig-create', 'interview-answer', question, dir, '--close-comment',
        '--job', String(envelope.jobId), '--act', String(envelope.actId), '--order', String(index + 1), '--by', 'agent', '--reason-file', '<file>']);
      expect(runMainCapture(argv.slice(1).map(arg => arg === '<file>' ? reasonFile : arg), CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
    };
    executeMove(0);
    const closed = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    expect(closed.interview_comment_closures).toEqual([{
      jobId: envelope.jobId, actId: envelope.actId, question, order: 1, by: 'agent', at: new Date(CHAIN_NOW).toISOString(),
      reason, resolution: { kind: 'no-change' },
    }]);
    const partial = JSON.parse(nextJson().stdout) as NextReport;
    expect(routedWarnings(partial)).toEqual([warnings[1]!]);
    expect(partial.moves).toEqual([...baseReport.moves, commentMoves[1]!]);
    expect(partial.awaits).toEqual([...baseReport.awaits, commentPaths[1]!]);
    expect(nextText().stdout).toContain(comments[1]!.text);
    expect(nextText().stdout).not.toContain(comments[0]!.text);
    expect(feedbackOpen()).toEqual(beforeFeedbackOpen);
    executeMove(1);
    expect(nextJson()).toEqual(baseline.json);
    expect(nextText()).toEqual(baseline.text);
    expect(feedbackOpen()).toEqual(beforeFeedbackOpen);

    saveReceipt(act6, { ...route, question: 'bones' });
    const refused = JSON.parse(nextJson().stdout) as NextReport;
    expect(refused.refusals).toContainEqual(expect.objectContaining({ code: 'REVIEW_FEEDBACK_ROUTE_INVALID', field: receiptPath }));
    expect(refused.warnings).toEqual([
      expect.objectContaining({ code: 'CREATE_PIN_MISMATCH', path: 'package.json.dependencies[@rig-c/create]' }),
    ]);
    expect(refused.warnings).toEqual(baseReport.warnings);
  });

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

  test('plant 5 (parts-verdict receipts): legacy CLI approval retains snapshot repair; API approval follows prepared evidence', async () => {
    // Route 1: CLI parts-verdict receipt (`rig-create/parts-verdict-cli@1`, uses `status: "approved"`).
    const cliDir = join(tempDir(), 'parts-cli-route');
    cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), cliDir, { recursive: true });
    recordPartsReceipt(cliDir, 'chain', CHAIN_NOW, 'approved');

    const cliReport = nextProject(cliDir, CHAIN_NOW);
    const cliSnapshotMove = cliReport.moves.find(
      m => m.role === 'agent' && m.command?.startsWith('rig-create structure-snapshot'),
    );
    expect(cliSnapshotMove).toMatchObject({
      role: 'agent',
      field: 'drafts[chain]',
      awaits: 'evidence/structure-chain.json',
      command: `rig-create structure-snapshot ${cliDir} --draft chain`,
    });
    const cliScratch = join(tempDir(), 'parts-cli-scratch');
    cpSync(cliDir, cliScratch, { recursive: true });
    const cliRun = runMainCapture(
      printedArgs(cliSnapshotMove!.command!).slice(1).map(arg => arg === cliDir ? cliScratch : arg),
      CHAIN_NOW,
    );
    expect(cliRun.stderr).toBe('');
    expect(cliRun.code).toBe(0);
    expect(checkProject(cliScratch, undefined, { now: CHAIN_NOW, readOnly: true }).refusals).toEqual([]);

    // Route 2: API parts-verdict receipt (`rig-create/review-act@1`, uses serialized `bytes`).
    const apiDir = realpathSync(mkdtempSync(join(tmpdir(), 'create-next-parts-api-')));
    let host: JobOwnerHost | undefined;
    try {
      cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), apiDir, { recursive: true });
      cpSync(join(CHAIN_DIR, 'evidence/diff-components.json'), join(apiDir, 'evidence/diff-components.json'));
      const proj = JSON.parse(readFileSync(join(apiDir, 'project.json'), 'utf8')) as Record<string, unknown>;
      proj.drafts = [];
      writeFileSync(join(apiDir, 'project.json'), `${JSON.stringify(proj, null, 2)}\n`);

      host = await openCreateJob(apiDir, { id: 'synthetic-owner', role: 'owner' }, Date.now(), options => startJobHost({
        ...options,
        readPublished: async input => {
          const context = await readPublished(input);
          const sel = input.result.selector;
          return sel?.kind === 'draft' && 'id' in sel
            ? { ...context, subjects: [{ kind: 'parts-verdict', draftId: sel.id }] }
            : context;
        },
      }));
      expect(seedRetainedDraft([
        'chain',
        apiDir,
        '--config',
        'derived/drafts/chain/config.json',
        '--from',
        'derived/drafts/chain/out',
        '--parts',
        'derived/drafts/chain/input',
        '--json',
      ], Date.now()).exit).toBe(0);

      for (const args of [
        ['structure-snapshot', apiDir, '--draft', 'chain', '--out', 'evidence/structure-chain.json'],
        ['diff-classes', apiDir, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'],
      ]) {
        const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), join(REPO, 'src/cli.ts'), ...args],
          { cwd: apiDir, stdout: 'pipe', stderr: 'pipe' });
        const [stderr, exit] = await Promise.all([new Response(child.stderr).text(), child.exited, new Response(child.stdout).text()]);
        expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' });
      }
      historicalAdvance(apiDir, 'parts-review', Date.now());
      const apiProj = JSON.parse(readFileSync(join(apiDir, 'project.json'), 'utf8')) as JsonObject;
      const draftResult = { path: prepareDraftManifest(apiDir, apiProj, 'chain'), selector: { kind: 'draft' as const, id: 'chain' } };
      const binding = readWriterBinding(apiDir)!;
      const outboxEntry = enqueuePublication(apiDir, binding, draftResult);
      const pubReqId = randomUUID();
      await reconcilePublication(apiDir, outboxEntry, async pending => {
        const reply = await agentCall(host!, {
          schema: binding.identity.apiSchema,
          verb: 'publish',
          requestId: pubReqId,
          idempotencyKey: pubReqId,
          expectedGeneration: host!.session.status().generation,
          result: draftResult,
          freeze: { kind: 'producer-held', holdId: pending.id, record: { path: 'project.json', sha256: pending.recordHash } },
        });
        expect(reply.ok).toBe(true);
        const pub = host!.session.status().publication!;
        acknowledgePublication(pending, pub.publicationId, pub.generation, pubReqId, [{ kind: 'parts-verdict', draftId: 'chain' }]);
      });
      const publication = host.session.status().publication!;
      const ask = seedHistoricalPendingAsk(host, publication.publicationId, { kind: 'parts-verdict', draftId: 'chain' });
      const committed = seedHistoricalVerdictAct(host, ask.askId, {
        verdict: 'approved', comments: [{ text: 'Synthetic API parts review.\n' }],
      });

      seedStoredPartsVerdictAct(apiDir, committed as unknown as JsonObject, {
        now: Date.now(),
        checkProjectHash: true,
        checkArrival: true,
      });

      const apiNow = Date.now();
      const apiReport = nextProject(apiDir, apiNow);
      expect(apiReport.moves.some(move => move.command?.startsWith('rig-create structure-snapshot'))).toBe(false);
      expect(apiReport.moves.some(move => move.review_act?.kind === 'signoff' && move.review_act.stage === 'parts-review')).toBe(false);
      const recorded = JSON.parse(readFileSync(join(apiDir, 'project.json'), 'utf8')) as JsonObject;
      expect(arr(recorded.signoffs).map(obj)).toContainEqual(expect.objectContaining({ stage: 'parts-review', draft_id: 'chain' }));
      expect(checkProject(apiDir, undefined, { now: apiNow, readOnly: true }).refusals.map(f => f.code)).toEqual([]);
    } finally {
      host?.stop();
      rmSync(jobHostStateRoot(apiDir), { recursive: true, force: true });
      rmSync(apiDir, { recursive: true, force: true });
    }
  }, 30_000);

  test('#674 numbered rig and direction feedback remain visible without authoring moves', () => {
    // rig-review: accepted followed by changes-requested
    const rigDir = join(tempDir(), 'rig-withdrawn');
    cpSync(join(CHECKPOINTS_DIR, '3-rig-review'), rigDir, { recursive: true });
    const bounceWords = join(rigDir, 'bounce.txt');
    writeFileSync(bounceWords, 'Please adjust the shoulder pivot.\n');
    testClock.set(new Date(CHAIN_NOW));
    const rigFile = join(rigDir, 'project.json');
    const rig = JSON.parse(readFileSync(rigFile, 'utf8')) as JsonObject;
    arr(obj(arr(rig.versions)[0]).verdicts).push(readHistoricalRigV1Approval().verdict);
    writeFileSync(rigFile, `${JSON.stringify(rig, null, 2)}\n`);
    // After acceptance alone, review-verdict is no longer awaited.
    const acceptedRig = nextProject(rigDir, CHAIN_NOW);
    expect(acceptedRig.awaits).toEqual(['signoffs[stage=rig-review]']);
    expectRetiredVerdict(acceptedRig, 'signoffs[stage=rig-review]');

    // Now a human changes-requested (bounced) verdict withdraws the earlier acceptance.
    testClock.set(new Date(CHAIN_NOW + 1000));
    seedStoredVerdict(rigDir, 1, {
      review: 'rig-review',
      verdict: 'bounced',
      by: 'user',
      at: CHAIN_NOW + 1000,
      verbatim: readFileSync(bounceWords, 'utf8'),
      source: 'synthetic bounce',
      on_items: [{ id: 'bones', answer_was: 'user' }],
    });
    const rigReport = nextProject(rigDir, CHAIN_NOW + 1000);
    expect(rigReport.refusals).toEqual([]);
    expectRetiredVerdict(rigReport, 'versions[n=1].verdicts[review=rig-review]');
    expect(rigReport.moves.some(move => move.field.startsWith('current.') || /\brig-version\b/.test(move.command ?? ''))).toBe(false);
    // Reuse the existing synthetic registration cohort, with no producer run.
    cpSync(join(REPO, 'tests/fixtures/rig-registration'), join(rigDir, 'rebuild-source'), { recursive: true });
    const putRebuild = (path: string, value: unknown): void => writeFileSync(join(rigDir, 'rebuild-source', path),
      typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
    putRebuild('config.json', { key: 'synthetic', requirements: 'requirements.json' });
    putRebuild('requirements.json', { spec: 'spine-parts-requirements/1', fps: 4, requirements: [], setup_painting: { required: true } });
    putRebuild('adapter.json', []);
    putRebuild('check.json', { spec: 'rig-parts-check/1', bar_outcomes: { gate: { status: 'PASS' } },
      build: { model_sha256: sha256(readFileSync(join(rigDir, 'rebuild-source/build/skeleton.model.json'))) } });
    cpSync(join(rigDir, 'derived/drafts/chain/input'), join(rigDir, 'rebuild-source/parts'), { recursive: true });
    putRebuild('run.json', { spec: 'rigc-run/1', package: { name: 'rig-c', version: '3.4.1' }, command: 'build',
      started_at: '2026-11-06T20:44:40.000Z', finished_at: '2026-11-06T20:44:41.000Z',
      inputs: [{ role: 'rig', path: '../rig/rig.json', sha256: '1'.repeat(64) }, { role: 'motion', path: '../rig/motion.json', sha256: '2'.repeat(64) }],
      outputs: [{ path: '../compile-report.json', sha256: '3'.repeat(64) }, { path: 'skeleton.model.json', sha256: '4'.repeat(64) }] });
    const bindings: Record<string, string> = { '--parts': 'parts', '--rig': 'rig', '--build': 'build', '--idle': 'idle',
      '--config': 'config.json', '--path-adapter': 'adapter.json', '--compile-report': 'compile-report.json', '--check-report': 'check.json',
      '--toolchain-lock': 'package-lock.json', '--run-record': 'run.json', '--at-source': 'at-source.json' };
    const rigArgs = ['2', rigDir,
      ...Object.entries(bindings).flatMap(([flag, file]) => [flag, `rebuild-source/${file}`]),
      '--at-pointer', '/finished_at', '--by', 'registrant', '--answers', '1:1'];
    const beforeRigRebuild = checkProject(rigDir, undefined, { now: CHAIN_NOW + 1000, readOnly: true });
    expect(seedRetainedRigVersion(rigArgs, CHAIN_NOW + 1000).exit).toBe(0);
    const afterRigRebuild = checkProject(rigDir, undefined, { now: CHAIN_NOW + 1000, readOnly: true });
    expect(newFindings(baselineOf(beforeRigRebuild), afterRigRebuild.refusals)).toEqual([]);
    expect(afterRigRebuild.refusals).toEqual([]);


    // direction-review: accepted followed by changes-requested (bounced) on post v2
    const postDir = join(tempDir(), 'post-withdrawn');
    cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), postDir, { recursive: true });
    for (const rel of [
      'inputs/background.png',
      'evidence/scene-citations.json',
      'evidence/direction-input.json',
    ]) {
      cpSync(join(CHAIN_DIR, rel), join(postDir, rel));
    }
    testClock.set(new Date(CHAIN_NOW));
    expect(
      runMainCapture(
        [
          'input',
          'add',
          'inputs/background.png',
          '--origin',
          'synthetic background plate, generated by generateExampleParts',
          postDir,
        ],
        CHAIN_NOW,
      ).code,
    ).toBe(0);
    expect(
      seedRetainedScene(
        [
          'write',
          postDir,
          '--rig',
          '1',
          '--background',
          'inputs/background.png',
          '--citations-file',
          'evidence/scene-citations.json',
        ],
        CHAIN_NOW,
      ).exit,
    ).toBe(0);
    expect(
      seedRetainedDirectionPost(
        ['write', '2', postDir, '--file', 'evidence/direction-input.json', '--rig', '1'],
        CHAIN_NOW,
      ).exit,
    ).toBe(0);
    expect(runMainCapture(['direction', 'check', '2', postDir, '--json'], CHAIN_NOW).code).toBe(0);
    historicalAdvance(postDir, 'direction-review', CHAIN_NOW);

    seedStoredVerdict(postDir, 2, {
      review: 'direction-review',
      verdict: 'accepted',
      by: 'user',
      at: CHAIN_NOW,
      verbatim: readFileSync(join(postDir, 'evidence/approval.txt'), 'utf8'),
      source: 'synthetic example',
    });
    const acceptedPost = nextProject(postDir, CHAIN_NOW);
    expectNumberedPostReadOnly(acceptedPost);

    const postBounceWords = join(postDir, 'bounce-post.txt');
    writeFileSync(postBounceWords, 'Tighten the final camera hold.\n');
    testClock.set(new Date(CHAIN_NOW + 2000));
    seedStoredVerdict(postDir, 2, {
      review: 'direction-review',
      verdict: 'bounced',
      by: 'user',
      at: CHAIN_NOW + 2000,
      verbatim: readFileSync(postBounceWords, 'utf8'),
      source: 'synthetic direction bounce',
      on_items: [{ id: 'camera_depth', answer_was: 'user' }],
    });

    // The numbered bounce remains recorded and next leaves the retained outputs in place.
    const beforeRebuildBytes = readFileSync(join(postDir, 'project.json'));
    const closedReport = nextProject(postDir, CHAIN_NOW + 2000);
    expect(closedReport.moves.some(move => move.command?.startsWith('rig-create amend '))).toBe(false);
    expect(closedReport.moves.some(move => move.command?.startsWith('rig-create reopen '))).toBe(false);
    expect(readFileSync(join(postDir, 'project.json'))).toEqual(beforeRebuildBytes);
    const postReport = nextProject(postDir, CHAIN_NOW + 3000);
    expect(postReport.refusals).toEqual([]);
    expectNumberedPostReadOnly(postReport);
    const rebuiltArgs = ['write', '3', postDir, '--file', 'evidence/direction-input.json',
      '--rig', '1', '--answers', '2:1'];
    const beforeRebuild = checkProject(postDir, undefined, { now: CHAIN_NOW + 3000, readOnly: true });
    expect(seedRetainedDirectionPost(rebuiltArgs, CHAIN_NOW + 3000).exit).toBe(0);
    const afterRebuild = checkProject(postDir, undefined, { now: CHAIN_NOW + 3000, readOnly: true });
    expect(newFindings(baselineOf(beforeRebuild), afterRebuild.refusals)).toEqual([]);
    expect(afterRebuild.refusals).toEqual([]);
  });

  test('plant 7 (build/rig + build/render draft layout with inside figure mask): reuses draft diff-components report when sha matches and carries stack + --figure when re-run is required', () => {
    const dir = join(tempDir(), 'draft-build-layout');
    cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), dir, { recursive: true });
    testClock.set(new Date(CHAIN_NOW));
    historicalAdvance(dir, 'parts-review', CHAIN_NOW);

    // Construct a draft shaped like real draft output (`build/rig/` + `build/render/`).
    const draftId = 'scene-draft';
    const draftRoot = join(dir, 'derived/drafts', draftId);
    const buildRig = join(draftRoot, 'build/rig');
    const buildRender = join(draftRoot, 'build/render');
    const buildOut = join(draftRoot, 'build/out');
    mkdirSync(join(buildRig, 'parts'), { recursive: true });
    mkdirSync(buildRender, { recursive: true });
    cpSync(join(dir, 'derived/drafts/chain/config.json'), join(draftRoot, 'config.json'));
    cpSync(
      join(dir, 'derived/drafts/chain/interview-requirements.json'),
      join(draftRoot, 'interview-requirements.json'),
    );
    cpSync(join(dir, 'derived/drafts/chain/out'), buildOut, { recursive: true });
    cpSync(join(dir, 'derived/drafts/chain/input/parts'), join(buildRig, 'parts'), { recursive: true });
    cpSync(
      join(dir, 'derived/drafts/chain/input/painting_in_rig.png'),
      join(buildRig, 'painting_in_rig.png'),
    );
    // The stack sits ONLY in build/render/, not beside parts.json in build/rig/.
    cpSync(
      join(dir, 'derived/drafts/chain/input/recomposite_rig.png'),
      join(buildRender, 'recomposite_rig.png'),
    );

    // Generate a binary figure_rig.png mask (128x128: top half opaque white, bottom half opaque black).
    const load = createRequire(import.meta.url);
    const { encodePng } = load('@rig-c/core/plate') as {
      encodePng: (w: number, h: number, rgba: Uint8Array) => Uint8Array;
    };
    const W = 128;
    const H = 128;
    const figureRgba = new Uint8Array(W * H * 4);
    const expectedInside = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) {
      const inside = p < (W * H) / 2 ? 1 : 0;
      expectedInside[p] = inside;
      const v = inside === 1 ? 255 : 0;
      figureRgba[p * 4] = v;
      figureRgba[p * 4 + 1] = v;
      figureRgba[p * 4 + 2] = v;
      figureRgba[p * 4 + 3] = 255;
    }
    const expectedInsideSha = sha256(expectedInside);
    const figurePng = encodePng(W, H, figureRgba);
    writeFileSync(join(buildRender, 'figure_rig.png'), figurePng);
    writeFileSync(join(buildRig, 'figure_rig.png'), figurePng);

    const partsManifest = JSON.parse(
      readFileSync(join(dir, 'derived/drafts/chain/input/parts.json'), 'utf8'),
    ) as Record<string, unknown>;
    partsManifest.scene = {
      figure_alpha_above: 128,
      figure_px: (W * H) / 2,
      figure_mask: 'figure_rig.png',
    };
    writeFileSync(join(buildRig, 'parts.json'), `${JSON.stringify(partsManifest, null, 2)}\n`);

    // Seed the retained draft record on disk.
    const recordRes = seedRetainedDraft(
      [
        draftId,
        dir,
        '--config',
        `derived/drafts/${draftId}/config.json`,
        '--from',
        `derived/drafts/${draftId}/build/out`,
        '--parts',
        `derived/drafts/${draftId}/build/rig`,
      ],
      CHAIN_NOW + 1000,
    );
    expect(recordRes.exit).toBe(0);

    // Produce the draft's own diff-components report using the installed rig-parts CLI.
    const rigPartsBin = join(REPO, 'node_modules/@rig-c/parts/bin/rig-parts.cjs');
    const draftDiffRun = Bun.spawnSync(
      [
        process.execPath,
        rigPartsBin,
        'diff-components',
        '--stack',
        `derived/drafts/${draftId}/build/render/recomposite_rig.png`,
        '--painting',
        'inputs/painting.png',
        '--parts',
        `derived/drafts/${draftId}/build/rig/parts.json`,
        '--figure',
        `derived/drafts/${draftId}/build/render/figure_rig.png`,
        '--floor',
        '2',
        '--threshold',
        '40',
        '--out',
        `derived/drafts/${draftId}/diff-components.json`,
      ],
      { cwd: dir, stdout: 'pipe', stderr: 'pipe' },
    );
    expect(draftDiffRun.exitCode).toBe(0);

    const beforeCheck = checkProject(dir, undefined, { now: CHAIN_NOW + 1000, readOnly: true });
    expect(beforeCheck.refusals).toEqual([]);

    mkdirSync(join(dir, `evidence/parts-${draftId}`), { recursive: true });
    // Route 1: Draft's own report exists over the same stack and painting sha256 -> move points at it.
    const reportWithOwnDiff = nextProject(dir, CHAIN_NOW + 1000);
    const copyMove = reportWithOwnDiff.moves.find(m => m.field === `drafts[${draftId}].parts`);
    expect(copyMove).toMatchObject({
      role: 'producer',
      field: `drafts[${draftId}].parts`,
      awaits: `evidence/parts-${draftId}/diff-components.json`,
      command: `cp ${dir}/derived/drafts/${draftId}/diff-components.json ${dir}/evidence/parts-${draftId}/diff-components.json`,
    });

    const copyExec = Bun.spawnSync(copyMove!.command!.split(/\s+/), {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(copyExec.exitCode).toBe(0);
    const copiedReport = JSON.parse(
      readFileSync(join(dir, `evidence/parts-${draftId}/diff-components.json`), 'utf8'),
    ) as { definition: { inside_sha256: string | null } };
    expect(copiedReport.definition.inside_sha256).toBe(expectedInsideSha);
    expect(nextProject(dir, CHAIN_NOW + 1000).awaits).not.toContain(`evidence/parts-${draftId}/diff-components.json`);
    const afterCopyCheck = checkProject(dir, undefined, { now: CHAIN_NOW + 1000, readOnly: true });
    expect(afterCopyCheck.refusals).toEqual(beforeCheck.refusals);

    // Route 2: Without the draft's own report, next emits rig-parts diff-components with the real stack path and --figure.
    rmSync(join(dir, `evidence/parts-${draftId}/diff-components.json`));
    rmSync(join(draftRoot, 'diff-components.json'));

    const reportWithoutOwnDiff = nextProject(dir, CHAIN_NOW + 1000);
    const rerunMove = reportWithoutOwnDiff.moves.find(m => m.field === `drafts[${draftId}].parts`);
    expect(rerunMove).toMatchObject({
      role: 'producer',
      field: `drafts[${draftId}].parts`,
      awaits: `evidence/parts-${draftId}/diff-components.json`,
      command: `rig-parts diff-components --stack ${dir}/derived/drafts/${draftId}/build/render/recomposite_rig.png --painting ${dir}/inputs/painting.png --parts ${dir}/derived/drafts/${draftId}/build/rig/parts.json --figure ${dir}/derived/drafts/${draftId}/build/render/figure_rig.png --floor 2 --threshold 40 --out ${dir}/evidence/parts-${draftId}/diff-components.json`,
    });

    const rerunArgs = rerunMove!.command!.slice('rig-parts '.length).split(/\s+/);
    const rerunExec = Bun.spawnSync([process.execPath, rigPartsBin, ...rerunArgs], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(rerunExec.exitCode).toBe(0);
    const rerunReport = JSON.parse(
      readFileSync(join(dir, `evidence/parts-${draftId}/diff-components.json`), 'utf8'),
    ) as { definition: { inside_sha256: string | null } };
    expect(rerunReport.definition.inside_sha256).toBe(expectedInsideSha);
    expect(nextProject(dir, CHAIN_NOW + 1000).awaits).not.toContain(`evidence/parts-${draftId}/diff-components.json`);
    const afterRerunCheck = checkProject(dir, undefined, { now: CHAIN_NOW + 1000, readOnly: true });
    expect(afterRerunCheck.refusals).toEqual(beforeCheck.refusals);
  });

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
