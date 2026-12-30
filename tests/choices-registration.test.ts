import { fixture, obj, arr } from './fixtures.ts';
import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { sha256, optionContext, validateSet, assembleFragments, choiceVerbatim } from '../src/choices.ts';
import { FRAMING_IDS } from '../src/waypoints.ts';
import { GUIDE_INTERVIEW, hasStageOrder } from '../src/stages.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import { assertPlanSignoffCandidate } from '../src/signoff.ts';
import { seedStoredSignoffAct } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { tempDir, ownerChatArgs } from './helpers.ts';
import { checkProject, interviewAnswerCommand, interviewOptionsCommand, interviewDecisionCommand, interviewCommand, planCommand, signoffCommand, testClock } from './clock.ts';
import { sourceDraftAt, load, current, code, working, registerReask, answer, bindReview, reviewAnswer } from './choices-fixture.ts';

afterEach(() => testClock.reset());

test('every framing id explicitly belongs to the source interview',()=>{for(const id of FRAMING_IDS)expect(GUIDE_INTERVIEW[id]).toBe('interview');});
test('the frozen numbered example is 0/0, and @1 still has split semantics',()=>{
  const r=checkProject(fixture(()=>{},'example-numbered/example-project.json'));expect(r.refusals).toEqual([]);expect(r.warnings).toEqual([]);
  expect(hasStageOrder({interview:{order:{spec:'rig-create/stage-order@1'}}})).toBe(true);
});

test('#670 next names every current-stage set and offers one grouped question page before signoff', () => {
  const w = working('reference');
  const { dir } = w;
  const priorValue = obj(current(load(dir), 'reference').raw).value;
  const unrelayed = obj(JSON.parse(answer(w, ['reference=auto'])));
  expect(unrelayed.verbatim).toBe(choiceVerbatim(arr(obj(unrelayed.choice).picks).map(obj)));
  expect(unrelayed.owner_words).toBeUndefined();
  const fragment = join(dir, 'reference-fragment.json');
  const reasoning = join(dir, 'reference-reasoning.txt');
  writeFileSync(fragment, JSON.stringify(priorValue));
  writeFileSync(reasoning, 'Keep the previous source choice.');
  testClock.set(testClock.now() + 1_000);
  interviewDecisionCommand(['reference', dir, '--by', 'agent', '--reasoning-file', reasoning, '--fragment', `reference=${fragment}`]);
  expect(current(load(dir), 'reference').state).toMatchObject({ state: 'delegated', decided: true });
  registerReask(dir, 'reference', 'test-reference-reask', testClock.now());
  registerReask(dir, 'seethrough', 'test-seethrough', testClock.now());
  expect(obj(obj(current(load(dir), 'seethrough').raw).agent_decision).reasoning).toBeTruthy();
  const report = nextProject(dir, testClock.now());
  expect(report.moves.filter(move => move.role === 'human' && move.command === null)).toEqual([
    expect.objectContaining({ role: 'human', command: null, field: 'interview.framing[reference].pending_options',
      awaits: 'interview.framing[reference].answer',
      act: expect.stringContaining('ask the owner in chat for interview.framing[reference] (option set test-reference-reask)') }),
    expect.objectContaining({ role: 'human', command: null, field: 'interview.waypoints[seethrough].pending_options',
      awaits: 'interview.waypoints[seethrough].guide',
      act: expect.stringContaining('ask the owner in chat for interview.waypoints[seethrough] (option set test-seethrough)') }),
  ]);
  expect(report.moves.filter(move => move.command?.includes('--owner-chat')).map(move => move.field)).toEqual([
    'interview.framing[reference].pending_options',
    'interview.waypoints[seethrough].pending_options',
  ]);
  const opens = report.moves.filter(move => move.command?.startsWith('rig-create job open '));
  expect(opens).toHaveLength(1);
  expect(opens[0]!.command).toEndWith(" --questions --reviewer '<reviewer>' --role owner");
  expect(report.moves.some(move => move.command?.includes('--from-review') || move.command?.startsWith('rig-create job acts '))).toBe(false);
  expect(report.awaits).not.toContain('signoffs[stage=interview]');
  expect(report.moves.some(move => move.review_act?.kind === 'signoff' && move.review_act.stage === 'interview')).toBe(false);
  expect(report.moves.some(move => move.command?.startsWith('rig-create signoff interview '))).toBe(false);
});

test('#670 interview check warns on a decided answer and clears after a Review pick of the same option', () => {
  const w = working('reference');
  const initial = current(load(w.dir), 'reference');
  expect(initial.state.state).toBe('user');
  const result = interviewCommand(['--check', w.dir, '--json']);
  const { refusals, warnings } = JSON.parse(result.stdout) as ReturnType<typeof checkProject>;
  expect(result.exit).toBe(0);
  expect(refusals).toEqual([]);
  expect(warnings.filter(warning => warning.code === 'INTERVIEW_REASK_PENDING')).toEqual([
    expect.objectContaining({ path: 'interview.framing[reference].pending_options', message: expect.stringContaining('reference') }),
  ]);
  testClock.set(testClock.now() + 1_000);
  const pick = JSON.parse(reviewAnswer(w, { set: { path: w.path, sha256: w.hash },
    picks: [{ ask: 'reference', option_id: 'keep' }], at: testClock.iso() }));
  expect(pick.value).toEqual(obj(initial.raw).value);
  const cleared = current(load(w.dir), 'reference');
  expect(cleared.record.pending_options).toBeUndefined();
  expect(arr(cleared.record.history).at(-1)).toEqual(initial.raw);
  expect(checkProject(w.dir).warnings.some(warning => warning.code === 'INTERVIEW_REASK_PENDING')).toBe(false);
  const signoffs = nextProject(w.dir, testClock.now()).moves.filter(move => move.awaits === 'signoffs[stage=interview]');
  expect(signoffs.map(move => [move.role, move.command, move.review_act?.kind ?? null])).toEqual([
    ['human', `rig-create signoff interview ${w.dir} --by '<owner>' --owner-chat '<words file>' --said-at '<ISO date>' --relayed-by '<operator>'`, null],
  ]);
  expect(signoffs[0]!.act).toBe('Relay the owner chat signoff with exact words, owner date and relay identity.');
});

test('#670 an earlier-stage set does not block the current rigging interview signoff', () => {
  const w = working('motion');
  registerReask(w.dir, 'reference', 'test-reference-earlier-stage', testClock.now());
  const next = () => nextProject(w.dir, testClock.now());
  const wordsFile = join(w.dir, 'approval.txt');
  writeFileSync(wordsFile, 'I approve the rigging interview.');
  const sign = () => signoffCommand(['rigging-interview', w.dir, '--by', 'user', ...ownerChatArgs(wordsFile)]);
  expect(next().moves.filter(move => move.role === 'human' && move.command === null).map(move => move.field)).toEqual([
    'interview.waypoints[motion].pending_options',
  ]);
  expect(code(sign)).toBe('SIGNOFF_REASK_PENDING');

  answer(w);
  expect(planCommand(['revise', 'motion', w.dir, '--by', 'agent',
    '--reason', 'The motion definition still fits the recorded rigging-interview choice.']).exit).toBe(0);
  expect(current(load(w.dir), 'reference').record.pending_options).toBeDefined();
  const signoffs = next().moves.filter(move => move.awaits === 'signoffs[stage=rigging-interview]');
  expect(signoffs.map(move => [move.role, move.command, move.review_act?.kind ?? null])).toEqual([
    ['human', `rig-create signoff rigging-interview ${w.dir} --by '<owner>' --owner-chat '<words file>' --said-at '<ISO date>' --relayed-by '<operator>'`, null],
  ]);
  expect(sign().exit).toBe(0);
});

test.each(['review', 'owner-chat'] as const)('#670 %s signoff refuses with identical bytes and succeeds after picks', route => {
  const w = working('reference');
  const words = 'I approve the interview.';
  const wordsFile = join(w.dir, 'approval.txt');
  writeFileSync(wordsFile, words);
  bindReview(w);
  const actId = 'sign-reask-interview';
  let actAt = testClock.iso();
  const sign = () => route === 'owner-chat'
    ? signoffCommand(['interview', w.dir, '--by', 'user', ...ownerChatArgs(wordsFile)])
    : (() => {
      seedStoredSignoffAct(realpathSync(w.dir), 'interview', {
        schema: 'rig-review/act@2', kind: 'signoff', jobId: 'synthetic-interview-job', actId, askId: 'synthetic-ask', publicationId: 'synthetic-publication',
        at: actAt, authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
        source: { sourceHash: '1'.repeat(64), projectHash: '2'.repeat(64), package: { id: 'synthetic-package', revision: 'one' },
          selector: null, model: null, direction: null, optionSet: null, appliedResult: null, plan: null, parts: { enumeratorVersion: '2.45.0' } },
        value: { stage: 'interview', decision: 'approved', words },
      }, { now: testClock.now() });
      return { exit: 0 };
    })();
  const file = join(w.dir, 'project.json');
  const before = readFileSync(file);
  const refusal = code(sign);
  expect({ code: refusal, unchanged: readFileSync(file).equals(before) }).toEqual({ code: 'SIGNOFF_REASK_PENDING', unchanged: true });
  expect(() => assertPlanSignoffCandidate(w.dir, load(w.dir), 'interview', testClock.now())).not.toThrow();
  expect(readFileSync(file)).toEqual(before);

  testClock.set(testClock.now() + 1_000);
  reviewAnswer(w, { set: { path: w.path, sha256: w.hash }, picks: [{ ask: 'reference', option_id: 'keep' }], at: testClock.iso() });
  expect(current(load(w.dir), 'reference').record.pending_options).toBeUndefined();
  actAt = testClock.iso();
  expect(sign().exit).toBe(0);
  const signed = obj(arr(load(w.dir).signoffs).at(-1));
  expect(signed).toMatchObject({ stage: 'interview', verbatim: words });
  expect(obj(signed.answer_hashes).reference).toBeString();
  if (route === 'review') {
    registerReask(w.dir, 'reference', 'test-reference-again', testClock.now());
    const replayRecord = readFileSync(file);
    expect(sign().exit).toBe(0);
    expect(readFileSync(file)).toEqual(replayRecord);
  }
});
test('single leaves a framing scalar unchanged; concat and merge are mechanical',()=>{
  const w=working('rig_type');const selected=JSON.parse(answer(w));expect(selected.value).toBe('character.idle');
  expect(assembleFragments('concat',[[1],[2,3]])).toEqual([1,2,3]);expect(assembleFragments('merge',[{a:1},{b:2}])).toEqual({a:1,b:2});
  expect(code(()=>assembleFragments('merge',[{a:1},{a:2}]))).toBe('INTERVIEW_CHOICE_INVALID');
  expect(code(()=>assembleFragments('arbitrary',[]))).toBe('INTERVIEW_OPTIONS_INVALID');
});
test('#1380 an unknown reference pick names every displayed option and leaves the record unchanged', () => {
  const dir = join(tempDir('rig-create-reference-pick-'), 'project');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const set = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-interview-options/example-reference.json'), 'utf8')) as JsonObject;
  set.drafted_at = testClock.iso();
  set.context = optionContext(load(dir), 'interview', testClock.now(), dir);
  const path = 'evidence/interview/test-reference-options.json';
  mkdirSync(join(dir, 'evidence/interview'), { recursive: true });
  const bytes = Buffer.from(`${JSON.stringify(set)}\n`);
  writeFileSync(join(dir, path), bytes);
  interviewOptionsCommand(['reference', dir, '--file', path]);
  const wordsFile = join(dir, 'owner-words.txt');
  writeFileSync(wordsFile, 'Use the unlisted reference.');
  const record = join(dir, 'project.json');
  const before = readFileSync(record);

  expect(() => interviewAnswerCommand(['reference', dir, '--set', path, '--sha256', sha256(bytes), '--pick', 'reference=unlisted',
    '--by', 'owner', ...ownerChatArgs(wordsFile)])).toThrow(expect.objectContaining({
    code: 'INTERVIEW_CHOICE_INVALID',
    message: expect.stringMatching(/\[reference\].*"keep", "alternative", "other", "auto"/),
  }));
  expect(readFileSync(record)).toEqual(before);
});
test('#1084 an accepted nested negative zero rereads without rewriting the record or set', () => {
  const { dir } = working('reference');
  const set = registerReask(dir, 'reference', 'signed-zero-reference', testClock.now(), draft => {
    const keep = arr(obj(arr(draft.asks)[0]).options).map(obj).find(option => option.id === 'keep')!;
    keep.fragment = { offset: ['negative-zero-fixture', 2] };
    return JSON.stringify(draft).replace('"negative-zero-fixture"', '-0.0');
  });
  const retainedSet = readFileSync(join(dir, set.path));
  expect(JSON.parse(answer(set)).value).toEqual({ offset: [0, 2] });
  expect(obj(current(load(dir), 'reference').raw).value).toEqual({ offset: [0, 2] });
  const record = readFileSync(join(dir, 'project.json'));

  const next = nextCommand([dir], testClock.now());
  const check = interviewCommand(['--check', dir]);
  process.stdout.write(`#1084 next (exit ${next.exit})\n${next.stdout.replaceAll(dir, '<project>')}\n#1084 interview --check (exit ${check.exit})\n${check.stdout.replaceAll(dir, '<project>')}\n`);
  expect(next.stdout).not.toContain('INTERVIEW_CHOICE_INVALID');
  expect(check.stdout).not.toContain('INTERVIEW_CHOICE_INVALID');
  expect(check.exit).toBe(0);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(record);
  expect(readFileSync(join(dir, set.path))).toEqual(retainedSet);
});
test('per-ask cardinality, recommendation, special options, applicable asks and single are closed',()=>{
  const w=working();const p=load(w.dir);const item=current(p,'motion');
  const mutations:((s:JsonObject)=>void)[]=[s=>{s.assembly={rule:'single'};},s=>{arr(s.asks).pop();},s=>{obj(arr(s.asks)[0]).id='unknown';},s=>{obj(arr(obj(arr(s.asks)[0]).options)[1]).recommended=true;},s=>{obj(arr(obj(arr(s.asks)[0]).options)[0]).reason='';},s=>{arr(obj(arr(s.asks)[0]).options).pop();},s=>{obj(arr(obj(arr(s.asks)[0]).options)[1]).id='keep';}];
  for(const mutate of mutations){const s=structuredClone(w.set);mutate(s);expect(code(()=>validateSet(p,item,s))).toBe('INTERVIEW_OPTIONS_INVALID');}
});
test('#699 option id format refuses with INTERVIEW_OPTION_ID_INVALID and missing fields name only missing fields',()=>{
  const w=working('reference');const p=load(w.dir);const item=current(p,'reference');const before=readFileSync(join(w.dir,'project.json'));
  const badId=structuredClone(w.set);obj(arr(obj(arr(badId.asks)[0]).options)[1]).id='3.3s';
  expect(()=>validateSet(p,item,badId)).toThrow(expect.objectContaining({
    code:'INTERVIEW_OPTION_ID_INVALID',
    message:'options[1].id ("3.3s") must match /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/',
  }));
  const badIdPath=join(w.dir,'evidence/interview/bad-id.json');writeFileSync(badIdPath,JSON.stringify(badId,null,2)+'\n');
  expect(()=>interviewOptionsCommand(['reference',w.dir,'--file','evidence/interview/bad-id.json'])).toThrow(expect.objectContaining({
    code:'INTERVIEW_OPTION_ID_INVALID',
    message:expect.stringContaining('options[1].id ("3.3s") must match /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/'),
  }));
  expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);

  const missingRecommended=structuredClone(w.set);delete obj(arr(obj(arr(missingRecommended.asks)[0]).options)[0]).recommended;
  expect(()=>validateSet(p,item,missingRecommended)).toThrow(expect.objectContaining({
    code:'INTERVIEW_OPTIONS_INVALID',
    message:'options[0] needs explicit recommended boolean',
  }));
  const missingTwo=structuredClone(w.set);delete obj(arr(obj(arr(missingTwo.asks)[0]).options)[1]).id;obj(arr(obj(arr(missingTwo.asks)[0]).options)[1]).label='   ';
  expect(()=>validateSet(p,item,missingTwo)).toThrow(expect.objectContaining({
    code:'INTERVIEW_OPTIONS_INVALID',
    message:'options[1] needs id, label',
  }));

  const valid4s=structuredClone(w.set);valid4s.id='test-reference-4s';valid4s.drafted_at=new Date(sourceDraftAt+2_000).toISOString();
  obj(arr(obj(arr(valid4s.asks)[0]).options)[1]).id='4s';
  expect(code(()=>validateSet(p,item,valid4s))).toBe('NO_REFUSAL');
  const validPath='evidence/interview/test-reference-4s.json';const validBytes=JSON.stringify(valid4s,null,2)+'\n';
  writeFileSync(join(w.dir,validPath),validBytes);testClock.set(sourceDraftAt+3_000);
  expect(code(()=>interviewOptionsCommand(['reference',w.dir,'--file',validPath]))).toBe('NO_REFUSAL');
  const picked=JSON.parse(interviewAnswerCommand(['reference',w.dir,'--set',validPath,'--sha256',sha256(Buffer.from(validBytes)),'--by','user','--pick','reference=4s']));
  expect(obj(arr(obj(picked.choice).picks)[0]).option_id).toBe('4s');
  expect(checkProject(w.dir).refusals).toEqual([]);
});
test('missing/duplicate picks and unknown options refuse without changing project bytes',()=>{
  const w=working();const before=readFileSync(join(w.dir,'project.json'));
  expect(code(()=>answer(w,['tracks=keep']))).toBe('INTERVIEW_CHOICE_INVALID');
  expect(code(()=>answer(w,arr(w.set.asks).map(a=>`${String(obj(a).id)}=bad`)))).toBe('INTERVIEW_CHOICE_INVALID');
  expect(code(()=>answer(w,['tracks=keep','tracks=keep']))).toBe('INTERVIEW_OPTIONS_USAGE');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
});

test.each([
  ['', 'INTERVIEW_OPTIONS_USAGE'],
  ['   ', 'INTERVIEW_CHOICE_INVALID'],
  ['keep=auto', 'INTERVIEW_CHOICE_INVALID'],
] as const)('#1684 refuses option "%s" without replacing the pending set', (value, finding) => {
  const w = working();
  const file = join(w.dir, 'project.json');
  const before = readFileSync(file);
  const picks = arr(w.set.asks).map((ask, index) => String(obj(ask).id) + '=' + (index === 0 ? value : 'keep'));
  expect(code(() => answer(w, picks))).toBe(finding);
  expect(readFileSync(file)).toEqual(before);
});
