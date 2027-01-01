import { expect } from 'bun:test';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JOB_COMMENTS_ACT_SCHEMA } from '@rig-c/review/job-host';
import { checkProject } from '../src/check.ts';
import { baselineOf, newFindings } from '../src/refusal-baseline.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { testClock } from './clock.ts';
import { readHistoricalRigV1Approval, seedStoredVerdict } from './historical-review-fixture.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDirectionPost, seedRetainedRigVersion, seedRetainedScene } from './numbered-seed.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHAIN_DIR, CHECKPOINTS_DIR, CHAIN_NOW, historicalAdvance, sha256, runMainCapture, printedArgs, expectRetiredVerdict, expectNumberedPostReadOnly } from './next-test-helpers.ts';

export function checkInterviewComments({ accepted }: { accepted: boolean }): void {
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
}

export function checkNumberedFeedback(): void {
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
}
