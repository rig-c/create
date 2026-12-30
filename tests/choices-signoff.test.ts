import { plantHistoricalAdvance, obj, arr } from './fixtures.ts';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems, type Finding } from '../src/check.ts';
import { CHOICE_SPEC, sha256 } from '../src/choices.ts';
import { readRecordPublished, type RecordPlanContext } from '../src/job-publication.ts';
import { jobHash } from '../src/job-outbox.ts';
import { REVIEW_ACT_ACTOR_SINCE, reviewActFindings } from '../src/review-act.ts';
import { nextProject } from '../src/next.ts';
import { seedStoredSignoffAct } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { advanceCommand, checkProject, planCommand, signoffCommand, testClock } from './clock.ts';
import { sourceDraftAt, riggingDraftAt, load, save, current, code, working, registerReask, answer, bindReview, reviewAnswer } from './choices-fixture.ts';

afterEach(() => testClock.reset());

function syntheticPick(w: ReturnType<typeof working>, recorded = true): void {
  const raw = obj(current(load(w.dir), String(w.set.question)).raw);
  const picks = arr(obj(raw.choice).picks).map(value => ({ ask: obj(value).ask, option_id: obj(value).option_id === 'auto' ? 'keep' : obj(value).option_id }));
  if (recorded) reviewAnswer(w, { set: { path: w.path, sha256: w.hash }, picks, at: new Date(testClock.now()).toISOString() });
  else answer(w, picks.map(pick => `${pick.ask}=${pick.option_id}`));
}

test.each([true, false])('#701 source plan with all picks = %s', allPicked => {
  const first = working('rig_type');
  const { dir } = first;
  const questions = ['rig_type', 'reference', 'seethrough', 'assemble'];
  for (const [index, question] of questions.entries()) {
    const w = index === 0 ? first : registerReask(dir, question, `test-${question}`, sourceDraftAt + 2_000 * index);
    syntheticPick(w, allPicked || index !== questions.length - 1);
  }
  const lastPickAt = new Date(testClock.now()).toISOString();
  testClock.set(testClock.now() + 2_000);
  const record = join(dir, 'project.json');
  const before = readFileSync(record);
  const next = () => nextProject(dir, testClock.now());
  if (!allPicked) {
    expect(code(() => signoffCommand(['interview', dir, '--from-picks']))).toBe('SIGNOFF_PICKS_REQUIRED');
    expect(readFileSync(record)).toEqual(before);
    expect(next().moves.some(move => move.act.includes('job open --plan'))).toBe(false);
    const publication = readRecordPublished({ root: dir, record: { path: 'project.json', sha256: jobHash(before) },
      result: { kind: 'plan' }, phase: 'inventory' }, testClock.now()) as RecordPlanContext;
    expect(publication.subjects).toEqual([]);
    expect(checkProject(dir).refusals).toEqual([]);
    expect(checkProject(dir).warnings).toEqual([]);
    return;
  }
  const project = load(dir);
  const plan = obj(project.plan);
  const steps = plan.steps;
  plan.steps = arr(steps).filter(step => obj(step).id !== 'assemble');
  save(dir, project);
  const incomplete = readFileSync(record);
  expect(code(() => signoffCommand(['interview', dir, '--from-picks']))).toBe('SIGNOFF_PICKS_PLAN_INCOMPLETE');
  expect(readFileSync(record)).toEqual(incomplete);
  plan.steps = steps;
  plan.drafted_at = new Date(testClock.now() - 1_000).toISOString();
  save(dir, project);
  for (const stage of ['interview', 'plan-approved']) {
    const moves = next().moves;
    expect(moves.some(move => move.act.includes('job open --plan') || move.command?.includes('job open --plan'))).toBe(false);
    expect(moves.some(move => move.command?.includes(`signoff ${stage}`) && move.command.endsWith('--from-picks'))).toBe(true);
    expect(signoffCommand([stage, dir, '--from-picks']).exit).toBe(0);
    expect(arr(load(dir).signoffs).at(-1)).toMatchObject({
      stage, by: 'synthetic-owner', at: new Date(testClock.now()).toISOString(),
      evidence: { from: 'picks', act_id: 'pick-test-assemble', said_at: lastPickAt, picks: expect.any(Array) },
    });
    const staged = load(dir);
    plantHistoricalAdvance(dir, staged, stage === 'interview' ? 'plan-approved' : 'parts', testClock.now());
    save(dir, staged);
  }
  expect(checkProject(dir).refusals).toEqual([]);
  expect(checkProject(dir).warnings).toEqual([]);
});


test('#701 all rigging picks reach rigging without a plan publication', () => {
  const first = working('bones');
  const { dir } = first;
  for (const [index, question] of ['bones', 'meshes', 'constraints', 'turn', 'motion'].entries()) {
    syntheticPick(index === 0 ? first : registerReask(dir, question, `rig-${question}`, riggingDraftAt + 2_000 * index));
  }
  const lastPickAt = new Date(testClock.now()).toISOString();
  testClock.set(testClock.now() + 2_000);
  for (const id of ['bones', 'meshes', 'constraints', 'motion']) {
    expect(planCommand(['revise', id, dir, '--by', 'agent',
      '--reason', `The ${id} definition still fits the recorded synthetic picks.`]).exit).toBe(0);
  }
  const moves = nextProject(dir, testClock.now()).moves;
  expect(moves.some(move => move.command?.endsWith('--from-picks'))).toBe(true);
  expect(moves.some(move => move.act.includes('job open --plan') || move.command?.includes('job open --plan'))).toBe(false);
  expect(signoffCommand(['rigging-interview', dir, '--from-picks']).exit).toBe(0);
  expect(arr(load(dir).signoffs).at(-1)).toMatchObject({
    stage: 'rigging-interview', by: 'synthetic-owner',
    evidence: { from: 'picks', act_id: 'pick-rig-motion', said_at: lastPickAt, picks: expect.any(Array) },
  });
  const tampered = load(dir);
  obj(obj(arr(tampered.signoffs).at(-1)).evidence).act_id = 'unrecorded';
  expect(reviewActFindings(tampered).map(finding => finding.code)).toContain('REVIEW_ACT_LEDGER_INVALID');
  expect(nextProject(dir, testClock.now()).moves.some(move => move.command?.includes('advance rigging '))).toBe(true);
  advanceCommand(['rigging', dir]);
  expect(checkProject(dir).refusals).toEqual([]);
  expect(checkProject(dir).warnings).toEqual([]);
});

/** #828: a historical Review signoff act on the interview stage. */
function reviewSignoff(w: {dir:string}, actId: string, at: string, words: string, reviewer: JsonObject = { id: 'synthetic-owner', role: 'owner' }) {
  seedStoredSignoffAct(realpathSync(w.dir), 'interview', {
    schema: 'rig-review/act@2', kind: 'signoff', jobId: 'synthetic-interview-job', actId, askId: 'synthetic-ask', publicationId: 'synthetic-publication',
    at, authority: { actor: 'human', channel: 'review-ui', reviewer },
    source: { sourceHash: '1'.repeat(64), projectHash: '2'.repeat(64), package: { id: 'synthetic-package', revision: 'one' },
      selector: null, model: null, direction: null, optionSet: null, appliedResult: null, plan: null, parts: { enumeratorVersion: '2.45.0' } },
    value: { stage: 'interview', decision: 'approved', words },
  }, { now: testClock.now() });
  return { exit: 0 };
}
const agentReviewer = (act: JsonObject): void => { obj(obj(act.authority).reviewer).id = 'agent'; };
function rehash(receipt: JsonObject, edit: (act: JsonObject) => void): void {
  const act = JSON.parse(String(receipt.bytes)) as JsonObject; edit(act);
  receipt.bytes = JSON.stringify(act); receipt.sha256 = sha256(Buffer.from(String(receipt.bytes)));
}

test('#828 the owner acting under an owner host keeps the owner pick and signoff record bytes', () => {
  const w = working('reference');
  testClock.set(testClock.now() + 1_000);
  const pickAt = testClock.iso();
  const pick = reviewAnswer(w, { set: { path: w.path, sha256: w.hash }, picks: [{ ask: 'reference', option_id: 'keep' }], at: pickAt });
  const shown = obj(obj(arr(obj(arr(w.set.asks)[0]).options)[0]));
  const asks = JSON.stringify(obj(JSON.parse(pick)).asks);
  expect(pick).toBe(`{"delegated":false,"by":"user","at":"${pickAt}","verbatim":${JSON.stringify(`${String(shown.label)}\n${String(shown.effect)}\n`)},"source":"review questionnaire","choice":{"spec":"${CHOICE_SPEC}","set":{"path":"${w.path}","sha256":"${w.hash}"},"picks":[{"ask":"reference","option_id":"keep","shown":{"label":${JSON.stringify(shown.label)},"effect":${JSON.stringify(shown.effect)}}}],"note":""},"asks":${asks},"value":${JSON.stringify(obj(JSON.parse(pick)).value)}}`);
  testClock.set(testClock.now() + 1_000);
  const signAt = testClock.iso();
  bindReview(w);
  expect(reviewSignoff(w, 'owner-sign', signAt, 'I approve the interview.').exit).toBe(0);
  const signed = obj(arr(load(w.dir).signoffs).at(-1));
  expect(JSON.stringify(signed)).toBe(`{"stage":"interview","checkpoint":null,"by":"user","at":"${signAt}","verbatim":"I approve the interview.","source":"review act synthetic-interview-job/owner-sign","answer_hashes":${JSON.stringify(signed.answer_hashes)}}`);
  expect(reviewActFindings(load(w.dir))).toEqual([]);
});

test('#828 the ledger keeps an earlier agent act recorded as user with a WARN and refuses one from REVIEW_ACT_ACTOR_SINCE', () => {
  const w = working('reference');
  testClock.set(testClock.now() + 1_000);
  reviewAnswer(w, { set: { path: w.path, sha256: w.hash }, picks: [{ ask: 'reference', option_id: 'keep' }], at: testClock.iso() });
  testClock.set(testClock.now() + 1_000);
  bindReview(w);
  expect(reviewSignoff(w, 'owner-sign', testClock.iso(), 'I approve the interview.').exit).toBe(0);
  const recorded = load(w.dir);
  const receipts = (project: JsonObject) => arr(project.review_acts).map(obj).filter(entry => ['interview-picks', 'signoff'].includes(String(entry.kind)));
  const current = structuredClone(recorded);
  for (const receipt of receipts(current)) rehash(receipt, agentReviewer);
  expect(reviewActFindings(current).map(f => f.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID', 'REVIEW_ACT_LEDGER_INVALID']);
  const earlier = structuredClone(recorded);
  const at = new Date(Date.parse(REVIEW_ACT_ACTOR_SINCE) - 60_000).toISOString();
  for (const receipt of receipts(earlier)) {
    const was = String(JSON.parse(String(receipt.bytes)).at);
    rehash(receipt, act => { agentReviewer(act); act.at = at; });
    if (receipt.kind === 'signoff') {
      receipt.version_hash = jobHash(JSON.stringify({ stage: 'interview', checkpoint: null, at }));
      obj(arr(earlier.signoffs).map(obj).find(row => row.at === was)).at = at;
    } else obj(collectItems(earlier, { collection: null }).find(item => item.id === 'reference')!.raw).at = at;
  }
  const warnings: Finding[] = [];
  expect(reviewActFindings(earlier, warnings)).toEqual([]);
  expect(warnings.map(f => [f.code, f.path])).toEqual([['REVIEW_ACT_ACTOR_LEGACY', expect.any(String)], ['REVIEW_ACT_ACTOR_LEGACY', expect.any(String)]]);
});

test('#828 an agent act under an owner host records the agent, so it refuses as a pick or signoff and writes nothing', () => {
  const w = working('reference');
  const file = join(w.dir, 'project.json');
  testClock.set(testClock.now() + 1_000);
  const payload = { set: { path: w.path, sha256: w.hash }, picks: [{ ask: 'reference', option_id: 'keep' }], at: testClock.iso() };
  bindReview(w);
  let before = readFileSync(file);
  expect(code(() => reviewAnswer(w, payload, [], agentReviewer))).toBe('INTERVIEW_CHOICE_INVALID');
  expect(readFileSync(file)).toEqual(before);
  reviewAnswer(w, payload);
  testClock.set(testClock.now() + 1_000);
  before = readFileSync(file);
  expect(code(() => reviewSignoff(w, 'agent-sign', testClock.iso(), 'I approve the interview.', { id: 'agent', role: 'owner' }))).toBe('SIGNOFF_NOT_HUMAN');
  expect(readFileSync(file)).toEqual(before);
});
