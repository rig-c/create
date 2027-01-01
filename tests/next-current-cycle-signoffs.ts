import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { asArray, checkProject, isObject } from '../src/check.ts';
import { interviewAnswerCommand, interviewDecisionCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { sha256 } from '../src/current.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand } from '../src/progress-writers.ts';
import { Refusal } from '../src/refusal.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { signoffCommand } from '../src/signoff.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import { stepPlanCommand } from '../src/step-plans.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';
import { tempDir, treeDigest } from './helpers.ts';
import { commands } from './next-current-cycle-helpers.ts';

/** Keep the original receipts when preparing a checkpoint in a pre-migration example. */
function rewindCurrentExample(project: JsonObject, target: 'motion' | 'direction'): boolean {
  const moves = asArray(project.advances).filter(isObject);
  const canonical = moves.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === target);
  const legacyTarget = target === 'motion' ? 'rig-review' : 'post';
  const index = canonical >= 0 ? canonical : moves.findIndex(move => move.stage === legacyTarget);
  if (index < 0) throw new Error(`example has no arrival for ${target}`);
  project.advances = moves.slice(0, index + 1);
  project.stage = moves[index]!.stage!;
  return canonical >= 0;
}

export function registerSignoffTests(): void {
  test('#1062 a mid-walk relay signoff is still accepted, validated and bound, direction step plans are quoted, and accepted ignores lapsed optional signoffs', () => {
    const dir = join(tempDir(), 'current-midwalk-signoff');
    cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
    const recordPath = join(dir, 'project.json');
    const full = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    const now = EXAMPLE_ANCHOR + 90_000;

    const stripSignoffs = (record: JsonObject): JsonObject => {
      const copy = structuredClone(record);
      copy.signoffs = [];
      for (const adv of asArray(copy.advances).filter(isObject)) {
        adv.signoff = null;
        adv.signoffs_before = [];
      }
      delete (copy.interview as JsonObject).rigging_context;
      for (const step of asArray((copy.plan as JsonObject).steps).filter(isObject)) {
        step.checkpoint = null;
      }
      return copy;
    };
    for (const [id, name] of [
      ['post_composition', 'post_composition.json'],
    ] as const) {
      const optionPath = join(dir, 'evidence/interview', name);
      const optionSet = JSON.parse(readFileSync(optionPath, 'utf8')) as JsonObject;
      delete (optionSet.context as JsonObject).signoff_at;
      const bytes = `${JSON.stringify(optionSet, null, 2)}\n`;
      writeFileSync(optionPath, bytes);
      const item = asArray(((full.interview as JsonObject).post as JsonObject).items)
        .filter(isObject).find(entry => entry.id === id)!;
      (((item.guide as JsonObject).choice as JsonObject).set as JsonObject).sha256 =
        new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
    }

    // Mid-walk in motion, a volunteered relay signoff binds current.rig.
    const atRigReview = stripSignoffs(full);
    const hasMotionArrival = rewindCurrentExample(atRigReview, 'motion');
    const current = atRigReview.current as JsonObject;
    delete current.direction;
    (atRigReview.plan as JsonObject).steps = asArray((atRigReview.plan as JsonObject).steps).filter(s => isObject(s) && s.phase === 'rig');
    for (const item of asArray(((atRigReview.interview as JsonObject).post as JsonObject).items).filter(isObject)) item.guide = null;
    writeFileSync(recordPath, `${JSON.stringify(atRigReview, null, 2)}\n`);
    if (!hasMotionArrival) expect(advanceCommand(['motion', dir], now - 1000).exit).toBe(0);

    const beforeSign = nextProject(dir, now);
    expect(beforeSign.refusals).toEqual([]);
    expect(beforeSign.awaits).toEqual(['project.stage']);
    const progressMoves = (report: NextReport) => report.moves.filter(move => move.field === 'stage' || move.field === 'signoffs');
    expect(progressMoves(beforeSign).map(move => [move.role, move.field])).toEqual([
      ['agent', 'stage'],
    ]);

    const emptyWords = join(dir, 'scratch/empty.txt');
    mkdirSync(join(dir, 'scratch'), { recursive: true });
    writeFileSync(emptyWords, '   \n');
    expect(() => signoffCommand(['rig-review', dir, '--by', 'owner', '--owner-chat', emptyWords,
      '--said-at', new Date(now).toISOString(), '--relayed-by', 'operator'], now))
      .toThrow(expect.objectContaining({ code: 'OWNER_CHAT_INVALID' } satisfies Partial<Refusal>));

    const words = join(dir, 'scratch/rig-words.txt');
    writeFileSync(words, 'The synthetic rig looks good; keep going.\n');
    const saidAt = new Date(now - 500).toISOString();
    expect(signoffCommand(['rig-review', dir, '--by', 'owner', '--owner-chat', words,
      '--said-at', saidAt, '--relayed-by', 'operator'], now).exit).toBe(0);

    const signedProject = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    expect(asArray(signedProject.signoffs)).toHaveLength(1);
    expect(asArray(signedProject.signoffs)[0]).toMatchObject({
      stage: 'rig-review',
      by: 'owner',
      source: OWNER_CHAT_SOURCE,
      said_at: saidAt,
      relayed_by: 'operator',
      target: { subject: 'current.rig' },
    });

    const afterSign = nextProject(dir, now + 1000);
    expect(progressMoves(afterSign).map(move => [move.role, move.field])).toEqual([['agent', 'stage']]);
    expect(advanceCommand(['direction', dir], now + 2000).exit).toBe(0);
    const advanced = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
    expect(asArray(advanced.advances).at(-1)).toMatchObject({
      stage: 'direction', from_stage: 'motion',
      signoff: { stage: 'rig-review', checkpoint: null, at: new Date(now).toISOString() },
    });
    expect(checkProject(dir, undefined, { now: now + 2000, readOnly: true }).refusals.filter(r => r.code !== 'INTERVIEW_INCOMPLETE')).toEqual([]);

    // The direction plan coexists with the single owner composition choice.
    const atPostInterview = stripSignoffs(full);
    const hasDirectionArrival = rewindCurrentExample(atPostInterview, 'direction');
    delete (atPostInterview.current as JsonObject).direction;
    const interview = obj(atPostInterview.interview);
    interview.step_plans = arr(interview.step_plans).filter(plan => obj(plan).step !== 'direction');
    for (const step of asArray((atPostInterview.plan as JsonObject).steps).filter(isObject)) {
      if (step.phase === 'post') {
        step.status = 'pending';
        delete step.status_history;
      }
    }
    writeFileSync(recordPath, `${JSON.stringify(atPostInterview, null, 2)}\n`);
    if (!hasDirectionArrival) expect(advanceCommand(['direction', dir], now + 2500).exit).toBe(0);
    mkdirSync(join(dir, 'plans'), { recursive: true });
    const revisedPlanPath = 'plans/revised-direction.md';
    writeFileSync(join(dir, revisedPlanPath), 'Hold a fixed camera on the painted backdrop for one four-second loop.\n');
    expect(stepPlanCommand(['propose', 'direction', dir, '--file', revisedPlanPath, '--by', 'agent'], now + 3000).exit).toBe(0);
    const answeredPost = readFileSync(recordPath);
    const pendingPost = JSON.parse(answeredPost.toString()) as JsonObject;
    const postChoices = asArray(((pendingPost.interview as JsonObject).post as JsonObject).items).filter(isObject);
    for (const item of postChoices) item.guide = null;
    writeFileSync(recordPath, `${JSON.stringify(pendingPost, null, 2)}\n`);
    const pendingBytes = readFileSync(recordPath);
    const pendingReport = nextProject(dir, now + 4000);
    const choiceIds = ['post_composition'];
    for (const id of choiceIds) {
      const decision = [id, dir, '--by', 'agent', '--reasoning-file', words];
      for (const flags of [
        ['--value-file', words, '--plan-quote-file', join(dir, revisedPlanPath)],
        ['--fragment', `${id}=${words}`],
      ]) {
        expect(() => interviewDecisionCommand([...decision, ...flags], now + 4000))
          .toThrow(expect.objectContaining({ code: 'POST_OWNER_CHOICE_REQUIRED' } satisfies Partial<Refusal>));
        expect(readFileSync(recordPath)).toEqual(pendingBytes);
      }
      expect(commands(pendingReport, `rig-create interview-options ${id}`)).toHaveLength(1);
    }
    expect(commands(pendingReport, 'rig-create interview-decision')).toEqual([]);
    expect(commands(pendingReport, 'rig-create advance accepted')).toEqual([]);
    writeFileSync(recordPath, answeredPost);

    // 3. At accepted with 0 signoffs or with a reopened historical optional signoff, next offers no missing-signoff move.
    const acceptedZero = stripSignoffs(full);
    writeFileSync(recordPath, `${JSON.stringify(acceptedZero, null, 2)}\n`);
    expect(checkProject(dir, undefined, { now: now + 10_000, readOnly: true })).toMatchObject({ refusals: [], warnings: [] });
    expect(nextProject(dir, now + 10_000)).toMatchObject({
      stage: 'accepted',
      effective_stage: 'accepted',
      accepted: true,
      awaits: [],
      moves: [{ command: `rig-create handoff ${dir} --json` }],
    });
    expect(nextCommand([dir], now + 10_000).stdout).toContain('rig-create handoff ');

    const acceptedUnsigned = stripSignoffs(full);
    const directionSignoff = asArray(full.signoffs).filter(isObject).find(s => s.stage === 'direction-review')!;
    acceptedUnsigned.signoffs = [directionSignoff];
    const acceptance = asArray(full.advances).filter(isObject).findLast(move => move.stage === 'accepted')!;
    const reopenAt = new Date(Date.parse(String(acceptance.at)) - 1).toISOString();
    acceptedUnsigned.reopens = [{
      id: 'reopen-direction-review',
      stage: 'direction-review',
      from_stage: 'direction-review',
      by: 'owner',
      at: reopenAt,
      verbatim: 'Revisit the direction review.\n',
      source: OWNER_CHAT_SOURCE,
      said_at: reopenAt,
      relayed_by: 'operator',
      steps_before: [],
    }];
    writeFileSync(recordPath, `${JSON.stringify(acceptedUnsigned, null, 2)}\n`);
    expect(checkProject(dir, undefined, { now: now + 10_000, readOnly: true }).refusals).toEqual([]);
    const acceptedNext = nextProject(dir, now + 10_000);
    expect(acceptedNext).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', accepted: true, awaits: [], moves: [{ command: `rig-create handoff ${dir} --json` }] });
    expect(acceptedNext.warnings?.map(w => w.code)).toEqual(['REOPEN_SIGNOFF_LAPSED']);
    const acceptedText = nextCommand([dir], now + 10_000).stdout;
    expect(acceptedText).toStartWith('next: example-current — stage: accepted\n');
    expect(acceptedText).toContain('rig-create handoff ');

    // 4. A replacement pick has the same repair and write guard with either signoff state.
    assertCompositionRepick(true);
    assertCompositionRepick(false);
  });
}

function assertCompositionRepick(withSignoff: boolean): void {
  const dir = join(tempDir(), 'superseded-composition');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const read = (path: string): JsonObject => JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  const put = (path: string, value: JsonObject): string => {
    const bytes = JSON.stringify(value);
    writeFileSync(join(dir, path), bytes);
    return sha256(bytes);
  };
  const project = read('project.json');
  const hasDirectionArrival = rewindCurrentExample(project, 'direction');
  project.signoffs = asArray(project.signoffs).filter(raw => obj(raw).stage !== 'direction-review');
  delete obj(project.current).direction;
  if (!withSignoff) {
    const optionalStage = hasDirectionArrival ? 'parts-review' : 'post-interview';
    const keep = (raw: Json) => obj(raw).stage !== optionalStage;
    project.signoffs = arr(project.signoffs).filter(keep);
    for (const move of arr(project.advances).map(obj)) {
      if (isObject(move.signoff) && !keep(move.signoff)) move.signoff = null;
      move.signoffs_before = arr(move.signoffs_before).filter(keep);
    }
    for (const row of arr(obj(project.plan).steps).map(obj).filter(row => row.phase === 'post')) row.checkpoint = null;
  }
  put('project.json', project);
  if (!hasDirectionArrival) {
    expect(advanceCommand(['direction', dir], EXAMPLE_ANCHOR + 118_000).exit).toBe(0);
    const path = 'plans/direction.md';
    writeFileSync(join(dir, path), 'Keep the camera fixed on the synthetic composition.\n');
    expect(commands(nextProject(dir, EXAMPLE_ANCHOR + 118_000), 'rig-create plan propose direction')).toHaveLength(1);
    expect(stepPlanCommand(['propose', 'direction', dir, '--file', path, '--by', 'agent'], EXAMPLE_ANCHOR + 119_000).exit).toBe(0);
  }
  const sceneSpec = 'specs/direction/scene.json';
  const sceneSource = 'specs/direction/compose-scene.json';
  const intentPath = 'specs/direction/intent.json';
  unlinkSync(join(dir, sceneSpec));

  let now = EXAMPLE_ANCHOR + 120_000;
  const question = 'post_composition';
  const restsOn = ['--rests-on', question];
  expect(planCommand(['add', 'framing', dir, '--by', 'agent', '--phase', 'post', '--order', '10', '--does', 'Check framing',
    '--produces', 'A reviewed frame', ...restsOn, '--bar', 'Use the chosen canvas'], now += 1000).exit).toBe(0);
  const initial = nextProject(dir, now);
  expect(commands(initial, 'rig-create scene write'), JSON.stringify(initial)).toHaveLength(1);
  const beforePick = read('project.json');
  const completed = step(beforePick, 'composition');
  const predatesFirstAnswer = structuredClone(beforePick);
  const firstAnswer = obj(asArray(obj(obj(beforePick.interview).post).items).find(row => obj(row).id === 'post_composition'));
  step(predatesFirstAnswer, 'composition').drafted_at = new Date(Date.parse(String(obj(firstAnswer.guide).at)) - 1).toISOString();
  expect(checkProject(dir, predatesFirstAnswer, { now, readOnly: true }).refusals.map(({ code, path }) => [code, path]))
    .toEqual([['PLAN_STEP_PREDATES_ANSWER', 'plan.steps[composition]']]);

  const set = read('evidence/interview/post_composition.json');
  set.id = 'composition-follow-up';
  set.drafted_at = new Date(now += 1000).toISOString();
  const choice = obj(arr(obj(arr(set.asks)[0]).options)[1]);
  const compose = obj(obj(choice.fragment).compose);
  obj(compose.canvas).width = 160;
  const setPath = 'evidence/interview/composition-follow-up.json';
  const digest = put(setPath, set);
  interviewOptionsCommand([question, dir, '--file', setPath], now);
  const words = join(dir, 'synthetic-owner.txt');
  writeFileSync(words, 'Choose the wider synthetic composition.');
  const answer = JSON.parse(interviewAnswerCommand([question, dir, '--set', setPath, '--sha256', digest,
    '--pick', `${question}=alternative`, '--by', 'owner', '--owner-chat', words, '--said-at', new Date(now).toISOString(),
    '--relayed-by', 'agent'], now += 1000)) as JsonObject;

  const next = nextProject(dir, now);
  const reviseComposition = `rig-create plan revise composition ${dir} --by agent --reason '<why this step fits the recorded answer>'`;
  const reviseFraming = `rig-create plan revise framing ${dir} --by agent --rests-on ${question} --reason '<why the revised row fits the current answer>'`;
  expect(commands(next, 'rig-create plan revise composition')).toEqual([reviseComposition]);
  expect(commands(next, 'rig-create plan replace composition')).toEqual([]);
  expect(commands(next, 'rig-create plan revise framing')).toEqual([reviseFraming]);
  const parseShellWords = (command: string): string[] => {
    const out: string[] = [];
    let current = '', quote = '', started = false;
    for (let i = 0; i < command.length; i++) {
      const ch = command[i]!;
      if (quote) {
        if (ch === quote) quote = '';
        else current += ch;
        started = true;
      } else if (ch === "'" || ch === '"') { quote = ch; started = true; }
      else if (ch === '\\') { current += command[++i]!; started = true; }
      else if (/\s/.test(ch)) { if (started) { out.push(current); current = ''; started = false; } }
      else { current += ch; started = true; }
    }
    if (started) out.push(current);
    return out;
  };
  const beforePaste = treeDigest(dir);
  for (const offered of [reviseComposition, reviseFraming]) {
    expect(() => planCommand(parseShellWords(offered).slice(2), now + 500)).toThrow(
      expect.objectContaining({ code: 'PLAN_OPTION_INVALID' }),
    );
    expect(treeDigest(dir)).toEqual(beforePaste);
  }
  expect(commands(next, 'rig-create scene write')).toEqual([]);
  expect(commands(next, 'rig-create direction write')).toEqual([]);
  expect(checkProject(dir, undefined, { now, readOnly: true }).refusals).toEqual([]);

  const source = read(sceneSource);
  source.canvas = compose.canvas!;
  obj(arr(source.characters)[0]).offset = obj(compose.character).offset!;
  put(sceneSource, source);
  expect(sceneCommand(['write', dir, '--compose-scene', sceneSource], now += 1000).exit).toBe(0);
  const intent = read(intentPath);
  obj(obj(intent.citations).composition).quote = answer.verbatim!;
  put(intentPath, intent);
  const write = () => directionCommand(['write', dir, '--file', intentPath], now += 1000);
  const priorBytes = treeDigest(dir);
  const refusal = 'DIRECTION_PLAN_ANSWER_SUPERSEDED';
  expect(write).toThrow(expect.objectContaining({ code: refusal, message: expect.stringContaining(reviseComposition) }));
  expect(write).toThrow(expect.objectContaining({ code: refusal, message: expect.stringContaining(reviseFraming) }));
  expect(treeDigest(dir)).toEqual(priorBytes);

  const reason = 'The composition step still records a valid take on the wider canvas.';
  expect(planCommand(parseShellWords(reviseComposition.replace('<why this step fits the recorded answer>', reason)).slice(2),
    now += 1000).exit).toBe(0);
  const revisedAt = new Date(now).toISOString();
  expect(write).toThrow(expect.objectContaining({ code: refusal, message: expect.stringContaining(reviseFraming) }));
  const framing = parseShellWords(reviseFraming.replace('<why the revised row fits the current answer>', 'Check the wider canvas.')).slice(2);
  expect(planCommand([...framing, '--does', 'Check the wider frame'], now += 1000).exit).toBe(0);
  const repaired = read('project.json');
  expect(arr(obj(repaired.plan).replaced)).toContainEqual(expect.objectContaining({ step: completed, action: 'revised', reason, at: revisedAt }));
  const revised: JsonObject = { ...completed, drafted_at: revisedAt };
  delete revised.status;
  expect(step(repaired, 'composition')).toEqual(revised);
  const fresh = nextProject(dir, now);
  expect(commands(fresh, 'rig-create plan revise composition')).toEqual([]);
  expect(commands(fresh, 'rig-create plan revise framing')).toEqual([]);
  expect(commands(fresh, 'rig-create direction write')).toHaveLength(1);
  expect(write().exit).toBe(0);
}
