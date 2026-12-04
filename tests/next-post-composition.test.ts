import { expect, test } from 'bun:test';
import { cpSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, collectItems } from '../src/check.ts';
import { interviewAnswerCommand, interviewDecisionCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { currentCompositionChoice } from '../src/direction-compose.ts';
import { directionCommand } from '../src/direction-writers.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { resolveAnswerValue } from '../src/scene-authority.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import { shellWord } from '../src/shell-word.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj, step } from './fixtures.ts';
import { ownerChatArgs, tempDir } from './helpers.ts';

function motionProject() {
  const dir = join(tempDir(), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const read = (): JsonObject => JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;
  const project = read();
  const advances = arr(project.advances).map(obj);
  const now = Date.parse(String(advances.at(-1)!.at)) + 120_000;
  const motionArrival = advances.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === 'motion');
  expect(motionArrival).toBeGreaterThanOrEqual(0);
  project.stage = 'motion';
  project.advances = advances.slice(0, motionArrival + 1);
  project.signoffs = arr(project.signoffs).filter(signature =>
    !['rig-review', 'post-interview', 'direction-review'].includes(String(obj(signature).stage)));
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(plan => obj(plan).step !== 'direction');
  const post = obj(interview.post);
  const composition = arr(post.items).map(obj).find(item => item.id === 'post_composition')!;
  const retired = ['camera_depth', 'post_timing'].map(id => ({ id, guide: null }));
  post.items = [{ ...composition, guide: null }, ...retired];
  const rigSteps = arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'rig');
  obj(project.plan).steps = rigSteps;
  // Rewind to the in-progress motion step before its render was recorded.
  const motion = rigSteps.find(step => step.id === 'motion')!;
  if (motion.status_history !== undefined) {
    const history = arr(motion.status_history);
    expect(history.at(-1)).toMatchObject({ from_status: 'in-progress', status: 'done' });
    motion.status_history = history.slice(0, -1);
  }
  if (motion.status_history === undefined) {
    // Exercise the retained explicit completion gate on the otherwise compact fixture.
    Object.assign(motion, { does: 'Render the motion.', produces: 'Verified motion frames.', status: 'pending' });
    motion.status_history = [stepStatusEntry(motion, 'in-progress', 'agent', now - 1)];
  }
  motion.status = 'in-progress';
  writeFileSync(recordPath, JSON.stringify(project));
  return { dir, now, read };
}

test('#1305 a retained three-answer current project checks and stays accepted', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 1000;
  expect(collectItems(project, { collection: null }).filter(item => item.kind === 'post' && item.state.state === 'user')
    .map(item => item.id)).toEqual(['camera_depth', 'post_timing', 'post_composition']);
  expect(checkProject(dir, undefined, { now, readOnly: true })).toMatchObject({
    ok: true, stage: 'accepted', refusals: [],
    warnings: [
      { code: 'AGENT_GUIDE_STALE', path: 'AGENTS.md' },
      { code: 'QUESTION_SET_STALE', path: 'interview.question_set' },
      { code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' },
      { code: 'PLANNED_RIG_PHYSICS_UNDECLARED', path: 'plan.steps[constraints].physics_required' },
      { code: 'DIRECTION_MOTION_SEAMS_MISSING', path: 'current.direction.motion_seams' },
    ],
  });
  expect(nextProject(dir, now)).toMatchObject({
    accepted: true, awaits: [], moves: [{ field: 'current.rig' }], refusals: [],
  });
});

test('#1305 the rig publication move tells the agent to share the link once before advancing to direction', () => {
  const { dir, now } = motionProject();
  const before = nextProject(dir, now);
  expect(before.stage).toBe('motion');
  expect(before.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);

  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);
  const report = nextProject(dir, now + 2);
  const opens = report.moves.filter(move => move.command?.includes('--current rig'));
  expect(opens).toHaveLength(1);
  expect(opens[0]?.act).toContain('Check the owner chat for this rig’s link and send it once');
  expect(report.awaits).toEqual(['project.stage']);
  const advance = report.moves.findIndex(move => move.command?.startsWith('rig-create advance direction '));
  expect(advance).toBeGreaterThan(report.moves.indexOf(opens[0]!));

  expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);
  const after = nextProject(dir, now + 3);
  expect(after.stage).toBe('direction');
  expect(after.moves.some(move => move.command?.includes('--current rig'))).toBe(false);
  expect(after.awaits).not.toContain('current.rig');
});

test('#1305 advance requires a published motion output without a planned motion step', () => {
  const { dir, now, read } = motionProject();
  expect(planCommand(['remove', 'motion', dir, '--by', 'agent'], now).exit).toBe(0);
  expect(arr(obj(read().plan).steps).map(obj).some(step => step.id === 'motion')).toBe(false);
  const recordPath = join(dir, 'project.json');
  const beforeAdvance = readFileSync(recordPath);
  expect(() => advanceCommand(['direction', dir], now + 1)).toThrow(expect.objectContaining({
    code: 'JOB_PUBLICATION_INVALID', message: expect.stringContaining('current.motion:'),
  }));
  expect(readFileSync(recordPath)).toEqual(beforeAdvance);

  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 2).exit).toBe(0);
  expect(advanceCommand(['direction', dir], now + 3).exit).toBe(0);
});

test('#1305 records motion before entering direction, then offers one composition choice and preserves the chat pick binding', () => {
  const { dir, now, read } = motionProject();
  const before = nextProject(dir, now);
  expect(before.moves.find(move => move.field === 'current.motion')?.command).toContain('rigc render');
  expect(before.moves.some(move => move.command?.startsWith('rig-create plan propose direction '))).toBe(false);
  expect(before.moves.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);
  expect(before.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(false);
  const recordPath = join(dir, 'project.json');
  const beforeAdvance = readFileSync(recordPath);
  expect(() => advanceCommand(['direction', dir], now)).toThrow(expect.objectContaining({
    code: 'PLANNED_STEP_INCOMPLETE', message: expect.stringContaining('plan.steps[motion].status'),
  }));
  expect(readFileSync(recordPath)).toEqual(beforeAdvance);
  expect(() => stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now)).toThrow(expect.objectContaining({
    code: 'PLANNED_MOTION_RENDER_MISSING', message: expect.stringContaining('plan.steps[motion]'),
  }));
  expect(readFileSync(recordPath)).toEqual(beforeAdvance);

  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(nextProject(dir, now + 1).moves.find(move => move.field === 'current.motion')?.command).toStartWith('rig-create record motion ');
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);

  const motionRecorded = nextProject(dir, now + 2);
  expect(motionRecorded.moves.some(move => move.command?.startsWith('rig-create advance direction '))).toBe(true);
  expect(motionRecorded.moves.some(move => move.command?.startsWith('rig-create interview-options '))).toBe(false);
  expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);
  const entered = nextProject(dir, now + 3);
  expect(entered.stage).toBe('direction');
  expect(entered.moves.some(move => move.command?.startsWith('rig-create plan propose direction '))).toBe(true);
  const plan = 'plans/direction.md';
  writeFileSync(join(dir, plan), 'Keep the painted framing and use the idle loop.\n');
  expect(planCommand(['propose', 'direction', dir, '--file', plan, '--by', 'agent'], now + 3).exit).toBe(0);

  const ready = nextProject(dir, now + 4);
  const registrations = ready.moves.filter(move => move.command?.startsWith('rig-create interview-options '));
  expect(registrations.map(move => move.command!.split(' ')[2])).toEqual(['post_composition']);
  expect(ready.moves.some(move => move.field === 'stage')).toBe(false);

  const draftText = nextCommand([dir], now + 4).stdout;
  expect(draftText).toContain(`rig-create next ${dir} --json`);
  expect(draftText).not.toContain(JSON.stringify(ready.post_option_context));
  const draftJson = JSON.parse(nextCommand([dir, '--json'], now + 4).stdout) as NextReport;
  expect(draftJson.post_option_context).toEqual(optionContext(read(), 'post-interview', now + 4, dir));

  const path = 'evidence/interview/post_composition.json';
  const set = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  set.drafted_at = new Date(now + 4).toISOString();
  set.context = optionContext(read(), 'post-interview', now + 4, dir);
  const bytes = JSON.stringify(set);
  writeFileSync(join(dir, path), bytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4))).toEqual({ path, sha256: sha256(bytes) });
  expect(readFileSync(join(dir, path), 'utf8')).toBe(bytes);

  const pending = nextProject(dir, now + 5);
  expect(nextCommand([dir], now + 5).stdout).not.toContain('post_option_context');
  const preview = pending.moves.findIndex(move => move.command?.startsWith('rig-create candidate open '));
  const chat = pending.moves.findIndex(move => move.role === 'human' && move.act.includes('ask the owner in chat'));
  expect(preview).toBeGreaterThanOrEqual(0);
  expect(chat).toBeGreaterThan(preview);
  expect(pending.moves[chat]?.act).toContain('Fixed camera · 4 s');
  expect(pending.moves[chat]?.act).not.toContain('auto —');
  expect(pending.moves[chat]?.act).not.toContain('Ask the agent to decide.');
  const answer = pending.moves.find(move => move.command?.startsWith('rig-create interview-answer post_composition '));
  expect(answer?.command).toContain('--sha256 ' + sha256(bytes));
  expect(answer?.command).toContain('--owner-chat');
  expect(pending.moves.some(move => /(?:camera_depth|post_timing)/.test(move.command ?? ''))).toBe(false);

  const words = join(dir, 'owner.txt');
  writeFileSync(words, 'Keep the painted framing and use the idle loop.\n');
  const beforePick = readFileSync(recordPath);
  expect(() => interviewAnswerCommand(
    ['post_composition', dir, '--set', path, '--sha256', sha256(bytes), '--pick', 'post_composition=keep',
      '--by', 'owner', ...ownerChatArgs(words, new Date(now + 3).toISOString())], now + 5))
    .toThrow(expect.objectContaining({ code: 'INTERVIEW_PICK_PREDATES_OPTIONS' }));
  expect(readFileSync(recordPath)).toEqual(beforePick);
  const picked = obj(JSON.parse(interviewAnswerCommand(
    ['post_composition', dir, '--set', path, '--sha256', sha256(bytes), '--pick', 'post_composition=keep',
      '--by', 'owner', ...ownerChatArgs(words, new Date(now + 5).toISOString())], now + 5)));
  expect('owner_delegated' in picked).toBe(false);
  expect(arr(obj(picked.choice).picks).map(obj)[0]?.option_id).toBe('keep');

  const workRows = (at: number) => nextProject(dir, at).moves
    .filter(move => move.command?.startsWith('rig-create plan add '));
  const works = workRows(now + 6);
  const [work] = works;
  expect(works).toHaveLength(1);
  const addComposition = ['add', 'composition', dir, '--by', 'agent'];
  expect(work?.command).toBe(`rig-create plan ${addComposition.map(shellWord).join(' ')}`);

  const beforeScene = nextProject(dir, now + 7);
  expect(beforeScene.stage).toBe('direction');
  expect(beforeScene.moves.some(move => move.field === 'stage')).toBe(false);
  expect(workRows(now + 7)).toEqual([expect.objectContaining({ command: work?.command })]);
  expect(beforeScene.moves.some(move => move.command?.startsWith('rig-create direction write '))).toBe(false);

  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json'], now + 7).exit).toBe(0);
  const intent = 'specs/direction/intent.json';
  const { take } = obj(JSON.parse(readFileSync(join(dir, intent), 'utf8')));
  writeFileSync(join(dir, intent), JSON.stringify({ take,
    citations: { composition: { guide: 'post_composition', asks: ['post_composition'], quote: picked.verbatim } } }));
  const beforeWrite = readFileSync(join(dir, 'project.json'));
  expect(() => directionCommand(['write', dir, '--file', intent], now + 8)).toThrow(expect.objectContaining({
    code: 'DIRECTION_CITATION', message: expect.stringContaining('plan.steps[composition]'),
  }));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(beforeWrite);

  expect(planCommand(addComposition, now + 8).exit).toBe(0);
  expect(step(read(), 'composition')).toMatchObject({ phase: 'post', rests_on: ['post_composition'] });
  expect(directionCommand(['write', dir, '--file', intent], now + 9).exit).toBe(0);
}, 10_000);

test('#1324 hides auto from the owner option list, resolves delegated picks to recommended, refuses unrecommended sets, and feeds concrete id downstream', () => {
  const { dir, now, read } = motionProject();
  renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
  expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
  expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);
  expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);
  const plan = 'plans/direction.md';
  writeFileSync(join(dir, plan), 'Keep the painted framing and use the idle loop.\n');
  expect(planCommand(['propose', 'direction', dir, '--file', plan, '--by', 'agent'], now + 3).exit).toBe(0);

  const path = 'evidence/interview/post_composition.json';
  const set = JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
  set.drafted_at = new Date(now + 4).toISOString();
  set.context = optionContext(read(), 'post-interview', now + 4, dir);
  const bytes = JSON.stringify(set);
  writeFileSync(join(dir, path), bytes);
  const setSha = sha256(bytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4))).toEqual({ path, sha256: setSha });

  // 1. next hides auto from the owner option list and explains it on the relay move in text and JSON.
  const nextText = nextCommand([dir], now + 5).stdout;
  const nextJson = JSON.parse(nextCommand([dir, '--json'], now + 5).stdout) as NextReport;
  expect(nextText).toContain('keep — Keep the proposed post_composition (Fixed camera · 4 s)');
  expect(nextText).toContain('alternative — Change the proposed post_composition (Fixed camera · 4 s)');
  expect(nextText).toContain('other — Other');
  expect(nextText).not.toContain('auto —');
  expect(nextText).not.toContain('Ask the agent to decide.');
  const humanMove = nextJson.moves.find(move => move.role === 'human' && move.field === 'interview.post.items[post_composition].pending_options');
  expect(humanMove?.act).toContain('keep — Keep the proposed post_composition (Fixed camera · 4 s)');
  expect(humanMove?.act).toContain('other — Other');
  expect(humanMove?.act).not.toContain('auto —');
  expect(humanMove?.act).not.toContain('Delegate');
  expect(humanMove?.act).not.toContain('Ask the agent to decide.');
  const relayMove = nextJson.moves.find(move => move.command?.startsWith('rig-create interview-answer post_composition '));
  const delegationHint = /If the owner hands the choice back.*--pick .*post_composition=auto.*recommended option/;
  expect(relayMove?.act).toMatch(delegationHint);
  expect(nextText).toMatch(delegationHint);

  // 2. A stored set without a recommended option refuses a delegated pick with POST_DELEGATION_NO_RECOMMENDED and leaves project.json unchanged.
  const recordPath = join(dir, 'project.json');
  const words = join(dir, 'owner.txt');
  const ownerWords = '  You decide.\r\n';
  writeFileSync(words, ownerWords);
  const noRecPath = 'evidence/interview/post_composition-no-rec.json';
  const noRecSet = structuredClone(set);
  noRecSet.id = 'current-post-composition-no-rec';
  for (const option of arr(obj(arr(noRecSet.asks)[0]).options).map(obj)) {
    option.recommended = false;
    delete option.reason;
  }
  const noRecBytes = JSON.stringify(noRecSet);
  const noRecSha = sha256(noRecBytes);
  writeFileSync(join(dir, noRecPath), noRecBytes);
  const savedProjectBytes = readFileSync(recordPath);
  const withNoRecPending = read();
  arr(obj(obj(withNoRecPending.interview).post).items).map(obj)
    .find(item => item.id === 'post_composition')!.pending_options = { path: noRecPath, sha256: noRecSha };
  const beforeNoRec = `${JSON.stringify(withNoRecPending, null, 2)}\n`;
  writeFileSync(recordPath, beforeNoRec);
  const noRecText = nextCommand([dir], now + 5).stdout;
  const noRecReport = JSON.parse(nextCommand([dir, '--json'], now + 5).stdout) as NextReport;
  expect(noRecReport.refusals).toContainEqual(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_INVALID' }));
  expect(noRecReport.moves.some(move => delegationHint.test(move.act))).toBe(false);
  expect(noRecText).not.toMatch(delegationHint);
  let noRecFailure: unknown;
  try {
    interviewAnswerCommand(
      ['post_composition', dir, '--set', noRecPath, '--sha256', noRecSha, '--pick', 'post_composition=auto',
        '--by', 'owner', ...ownerChatArgs(words, new Date(now + 5).toISOString())], now + 5);
  } catch (error) {
    noRecFailure = error;
  }
  expect(noRecFailure).toMatchObject({ code: 'POST_DELEGATION_NO_RECOMMENDED' });
  expect((noRecFailure as Error).message).toMatch(/keep.*alternative.*other/);
  expect((noRecFailure as Error).message).toContain('concrete pick');
  expect(readFileSync(recordPath, 'utf8')).toBe(beforeNoRec);
  writeFileSync(recordPath, savedProjectBytes);

  // 3. interview-decision on post_composition and an unrelayed auto pick both refuse with POST_OWNER_CHOICE_REQUIRED, leaving project.json unchanged.
  expect(() => interviewDecisionCommand(['post_composition', dir, '--by', 'agent', '--reasoning-file', words, '--fragment', `post_composition=${join(dir, path)}`], now + 5))
    .toThrow(expect.objectContaining({
      code: 'POST_OWNER_CHOICE_REQUIRED',
      message: expect.stringContaining('interview-decision cannot decide post_composition'),
    }));
  expect(readFileSync(recordPath)).toEqual(savedProjectBytes);

  let noChatFailure: unknown;
  try {
    interviewAnswerCommand(['post_composition', dir, '--set', path, '--sha256', setSha, '--pick', 'post_composition=auto', '--by', 'owner'], now + 5);
  } catch (error) {
    noChatFailure = error;
  }
  expect(noChatFailure).toMatchObject({ code: 'POST_OWNER_CHOICE_REQUIRED' });
  expect((noChatFailure as Error).message).toContain("a delegated pick must be relayed with the owner's words");
  expect(readFileSync(recordPath)).toEqual(savedProjectBytes);

  // 4. Relaying the set's auto option id resolves to the recommended option id, stores owner_delegated: true, and checks clean.
  const delegated = obj(JSON.parse(interviewAnswerCommand(
    ['post_composition', dir, '--set', path, '--sha256', setSha, '--pick', 'post_composition=auto',
      '--by', 'owner', ...ownerChatArgs(words, new Date(now + 5).toISOString())], now + 5)));
  expect(delegated.delegated).toBe(false);
  expect(delegated.owner_delegated).toBe(true);
  expect(delegated.owner_words).toBe(ownerWords);
  expect(delegated.verbatim).toBe(ownerWords);
  expect(arr(obj(delegated.choice).picks)).toEqual([{
    ask: 'post_composition',
    option_id: 'keep',
    shown: { label: 'Keep the proposed post_composition', effect: 'Use the proposed value.' },
  }]);
  expect(delegated.asks).toEqual([{ id: 'post_composition', state: 'user' }]);
  expect(checkProject(dir, undefined, { now: now + 5, readOnly: true })).toMatchObject({
    ok: true, refusals: [], warnings: [],
  });

  // 5. Check accepts owner_delegated only as true on post_composition with the recommended option id.
  const afterDelegated = read();
  const item = collectItems(afterDelegated, { collection: null }).find(item => item.id === 'post_composition')!;
  expect(item.raw).toEqual(delegated);
  const citation = { guide: 'post_composition', asks: ['post_composition'], quote: ownerWords };
  const resolved = { value: delegated.value, valuePath: `${item.path}.value` };
  expect(resolveAnswerValue(dir, item.path, obj(item.raw), citation)).toEqual(resolved);

  const legacy = structuredClone(afterDelegated);
  const legacyItem = collectItems(legacy, { collection: null }).find(item => item.id === 'post_composition')!;
  const legacyGuide = obj(legacyItem.raw);
  const legacyQuote = 'Keep the proposed post_composition\nUse the proposed value.';
  legacyGuide.verbatim = legacyQuote;
  expect(checkProject(dir, legacy, { now: now + 5, readOnly: true })).toMatchObject({
    ok: true, refusals: [], warnings: [],
  });
  expect(resolveAnswerValue(dir, item.path, legacyGuide, { ...citation, quote: legacyQuote })).toEqual(resolved);
  expect(() => resolveAnswerValue(dir, item.path, { ...delegated, verbatim: ownerWords.trim() }, citation))
    .toThrow(expect.objectContaining({ code: 'SCENE_CHOICE_MISSING' }));

  const nonRecCandidate = structuredClone(afterDelegated);
  const nonRecGuide = obj(arr(obj(obj(nonRecCandidate.interview).post).items).map(obj).find(i => i.id === 'post_composition')!.guide);
  const altOption = arr(obj(arr(set.asks)[0]).options).map(obj).find(o => o.id === 'alternative')!;
  obj(arr(obj(nonRecGuide.choice).picks)[0]).option_id = 'alternative';
  obj(arr(obj(nonRecGuide.choice).picks)[0]).shown = { label: altOption.label!, effect: altOption.effect! };
  nonRecGuide.verbatim = `${String(altOption.label)}\n${String(altOption.effect)}`;
  nonRecGuide.value = altOption.fragment!;
  expect(checkProject(dir, nonRecCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.post.items[post_composition].guide' }));

  const falseFlagCandidate = structuredClone(afterDelegated);
  obj(arr(obj(obj(falseFlagCandidate.interview).post).items).map(obj).find(i => i.id === 'post_composition')!.guide).owner_delegated = false;
  expect(checkProject(dir, falseFlagCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.post.items[post_composition].guide' }));

  const wrongItemCandidate = structuredClone(afterDelegated);
  obj(arr(obj(wrongItemCandidate.interview).framing).map(obj).find(i => i.id === 'rig_type')!.answer).owner_delegated = true;
  expect(checkProject(dir, wrongItemCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.framing[rig_type].answer' }));

  const missingOwnerWordsCandidate = structuredClone(afterDelegated);
  const strippedGuide = obj(arr(obj(obj(missingOwnerWordsCandidate.interview).post).items).map(obj).find(i => i.id === 'post_composition')!.guide);
  delete strippedGuide.owner_words;
  delete strippedGuide.said_at;
  delete strippedGuide.relayed_by;
  strippedGuide.source = 'review questionnaire';
  expect(checkProject(dir, missingOwnerWordsCandidate, { now: now + 5, readOnly: true }).refusals)
    .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.post.items[post_composition].guide' }));

  for (const field of ['owner_words', 'said_at', 'relayed_by'] as const) {
    const partialChatCandidate = structuredClone(afterDelegated);
    delete obj(arr(obj(obj(partialChatCandidate.interview).post).items).map(obj).find(i => i.id === 'post_composition')!.guide)[field];
    expect(checkProject(dir, partialChatCandidate, { now: now + 5, readOnly: true }).refusals)
      .toContainEqual(expect.objectContaining({ code: 'INTERVIEW_CHOICE_INVALID', path: 'interview.post.items[post_composition].guide' }));
  }

  // Custom auto option ids (kind: 'auto' with id !== 'auto') also stay hidden in next and resolve to recommended.
  const customAutoPath = 'evidence/interview/post_composition-delegate.json';
  const customAutoSet = structuredClone(set);
  customAutoSet.id = 'current-post-composition-delegate';
  customAutoSet.drafted_at = new Date(now + 5).toISOString();
  arr(obj(arr(customAutoSet.asks)[0]).options).map(obj).find(o => o.kind === 'auto')!.id = 'let_agent_pick';
  const customAutoBytes = JSON.stringify(customAutoSet);
  const customAutoSha = sha256(customAutoBytes);
  writeFileSync(join(dir, customAutoPath), customAutoBytes);
  expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', customAutoPath], now + 5)))
    .toEqual({ path: customAutoPath, sha256: customAutoSha });
  const customAutoNext = nextCommand([dir], now + 5).stdout;
  expect(customAutoNext).not.toContain('let_agent_pick —');
  expect(customAutoNext).toContain("--pick 'post_composition=let_agent_pick'");
  const reDelegated = obj(JSON.parse(interviewAnswerCommand(
    ['post_composition', dir, '--set', customAutoPath, '--sha256', customAutoSha, '--pick', 'post_composition=let_agent_pick',
      '--by', 'owner', ...ownerChatArgs(words, new Date(now + 5).toISOString())], now + 5)));
  expect(reDelegated.owner_delegated).toBe(true);
  expect(reDelegated.verbatim).toBe(ownerWords);
  expect(arr(obj(reDelegated.choice).picks).map(obj)[0]?.option_id).toBe('keep');

  // 6. Downstream readers (next answers, currentCompositionChoice, scene write, direction write, record direction) see only the concrete id.
  const afterNext = nextProject(dir, now + 6);
  expect(afterNext.answers?.find(row => row.question_id === 'post_composition')?.picks).toEqual([
    { ask: 'post_composition', option_id: 'keep', label: 'Keep the proposed post_composition' },
  ]);
  expect(currentCompositionChoice(dir, read())?.picked).toEqual({ setPath: customAutoPath, optionId: 'keep' });

  expect(planCommand(['add', 'composition', dir, '--by', 'agent', '--phase', 'post', '--order', '20',
    '--does', 'Compose the selected view.', '--produces', 'A looping take.', '--rests-on', 'post_composition',
    '--bar', 'Use the selected framing and recorded rig idle.'], now + 6).exit).toBe(0);
  expect(stepStatusCommand(['composition', 'in-progress', dir, '--by', 'agent'], now + 7).exit).toBe(0);
  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json'], now + 8).exit).toBe(0);
  const intent = 'specs/direction/intent.json';
  const { take } = obj(JSON.parse(readFileSync(join(dir, intent), 'utf8')));
  writeFileSync(join(dir, intent), JSON.stringify({ take,
    citations: { composition: { guide: 'post_composition', asks: ['post_composition'], quote: delegated.verbatim } } }));
  expect(directionCommand(['write', dir, '--file', intent], now + 9).exit).toBe(0);
  renameSync(join(dir, 'outputs/direction'), join(dir, 'outputs/direction.next'));
  expect(recordCommand(['direction', dir, '--from', 'outputs/direction.next', '--direction', 'specs/direction/direction.json'], now + 10).exit).toBe(0);
  expect(stepStatusCommand(['composition', 'done', dir, '--by', 'agent'], now + 11).exit).toBe(0);
  expect(advanceCommand(['accepted', dir], now + 12).exit).toBe(0);
  expect(checkProject(dir, undefined, { now: now + 13, readOnly: true })).toMatchObject({
    ok: true, stage: 'accepted', refusals: [], warnings: [],
  });
}, 15_000);
