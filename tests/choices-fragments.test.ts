import { plantLegacyReopen, resignAfterChange, fixture, obj, arr, framing } from './fixtures.ts';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CHOICE_SPEC, CHOICE_ORDER_SPEC, sha256, checkChoiceConstraints } from '../src/choices.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { checkProject, interviewAnswerCommand, interviewOptionsCommand, interviewDecisionCommand, interviewCommand, planCommand, signoffCommand, testClock } from './clock.ts';
import { sourceDraftAt, riggingDraftAt, load, save, current, code, working, registerReask, answer, rewriteSet } from './choices-fixture.ts';

afterEach(() => testClock.reset());

test('Other with multiline Unicode and explicit fragment preserves text; unresolved Other is pending until a fresh explicit pick',()=>{
  const w=working('reference');const words='첫 줄\nSecond line  \ne\u0301';writeFileSync(join(w.dir,'other.txt'),words);writeFileSync(join(w.dir,'fragment.json'),JSON.stringify('custom'));
  const other=JSON.parse(interviewAnswerCommand(['reference',w.dir,'--set',w.path,'--sha256',w.hash,'--by','user','--pick','reference=other','--other',`reference=${join(w.dir,'other.txt')}`]));
  expect(other.value).toBeNull();expect(other.asks).toEqual([{id:'reference',state:'other-pending'}]);expect(other.choice.picks[0].other_text).toBe(words);
  const before=readFileSync(join(w.dir,'project.json'));testClock.set(sourceDraftAt+30_000);const snapshot=readFileSync(join(w.dir,'project.json'));writeFileSync(join(w.dir,'yes.txt'),'Approve');
  expect(code(()=>signoffCommand(['interview',w.dir,'--by','user','--verbatim-file',join(w.dir,'yes.txt')]))).toBe('INTERVIEW_CHOICE_REQUIRED');expect(readFileSync(join(w.dir,'project.json'))).toEqual(snapshot);
  // A new tailored option preserves the pending record as history; its date is not rewritten.
  const next=structuredClone(w.set);next.id='resolved-reference';next.drafted_at=new Date(sourceDraftAt+2_000).toISOString();obj(arr(obj(arr(next.asks)[0]).options)[0]).label=words;obj(arr(obj(arr(next.asks)[0]).options)[0]).fragment='custom';obj(arr(obj(arr(next.asks)[0]).options)[0]).effect=`As answered on ${String(other.at)} in review questionnaire`;
  const path='evidence/interview/resolved-reference.json';const bytes=JSON.stringify(next);writeFileSync(join(w.dir,path),bytes);testClock.set(sourceDraftAt+3_000);interviewOptionsCommand(['reference',w.dir,'--file',path]);
  const resolved=JSON.parse(interviewAnswerCommand(['reference',w.dir,'--set',path,'--sha256',sha256(Buffer.from(bytes)),'--by','user','--pick','reference=keep']));expect(resolved.value).toBe('custom');expect(arr(current(load(w.dir),'reference').record.history)).toContainEqual(other);expect(before.length).toBeGreaterThan(0);
});
test('mixed auto needs exact ordered fragments/covers and blocks approval until decided',()=>{
  const w=working('meshes');const selected=JSON.parse(answer(w,['bend=keep','rigid=keep','density=auto']));expect(selected.delegated).toBe(false);expect(selected.agent_decision).toEqual({covers:'density'});
  // Review the step against the recorded pick before isolating the unresolved delegation gate.
  expect(planCommand(['revise', 'meshes', w.dir, '--by', 'agent',
    '--reason', 'The mesh definition still covers the recorded choices and pending density decision.']).exit).toBe(0);
  writeFileSync(join(w.dir,'yes.txt'),'Approve');const before=readFileSync(join(w.dir,'project.json'));
  expect(code(()=>signoffCommand(['rigging-interview',w.dir,'--by','user','--verbatim-file',join(w.dir,'yes.txt')]))).toBe('DELEGATION_UNDECIDED');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  writeFileSync(join(w.dir,'density.json'),JSON.stringify({density:'synthetic density on the approved parts'}));writeFileSync(join(w.dir,'reason.txt'),'Use the offered density.');
  const decision=JSON.parse(interviewDecisionCommand(['meshes',w.dir,'--by','agent','--reasoning-file',join(w.dir,'reason.txt'),'--fragment',`density=${join(w.dir,'density.json')}`]));expect(decision.covers).toBe('density');expect(decision.fragments).toEqual([{ask:'density',fragment:{density:'synthetic density on the approved parts'}}]);
  expect(checkProject(w.dir).refusals).toEqual([]);
});
test('constraint tuples check ordinary, Other and landed auto contributions without silent adjustment',()=>{
  const w=working('assemble');const bad=['projection=keep','ground=alternative',...arr(w.set.asks).slice(2).map(a=>`${String(obj(a).id)}=keep`)];const before=readFileSync(join(w.dir,'project.json'));
  expect(code(()=>answer(w,bad))).toBe('INTERVIEW_CHOICE_CONSTRAINT');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  answer(w,['projection=alternative','ground=alternative',...bad.slice(2)]);expect(obj(obj(current(load(w.dir),'assemble').raw).value).ground).toBe('busy');
  const choice:JsonObject={spec:CHOICE_SPEC,set:{path:w.path,sha256:w.hash},picks:arr(w.set.asks).map(a=>({ask:obj(a).id as Json,option_id:obj(a).id==='ground'?'other':'keep',shown:{label:'',effect:''}}))};
  const fragments=new Map<string,Json>([['projection',{project:'core'}],['ground',{ground:'novel'}]]);
  expect(code(()=>checkChoiceConstraints(w.set,choice,fragments))).toBe('INTERVIEW_CHOICE_CONSTRAINT');
});
test.each(['other', 'auto'] as const)('#1084 a constrained %s fragment still matches its offered negative zero after storage', kind => {
  const { dir } = working('assemble');
  const w = registerReask(dir, 'assemble', `signed-zero-${kind}`, testClock.now(), set => {
    const options = arr(obj(arr(set.asks)[0]).options).map(obj);
    options.find(option => option.id === 'keep')!.fragment = { project: 'core', offset: ['negative-zero-fixture'] };
    set.constraints = [{ asks: ['projection', String(obj(arr(set.asks)[1]).id)], allowed: [['keep', 'keep']] }];
    return JSON.stringify(set).replace('"negative-zero-fixture"', '-0.0');
  });
  const words = join(dir, 'words.txt');
  const fragment = join(dir, 'fragment.json');
  writeFileSync(words, 'Keep the offered projection.');
  writeFileSync(fragment, '{"project":"core","offset":[-0.0]}');
  const picks = ['projection=' + kind, ...arr(w.set.asks).slice(1).map(ask => `${String(obj(ask).id)}=keep`)];
  if (kind === 'other') {
    interviewAnswerCommand(['assemble', dir, '--set', w.path, '--sha256', w.hash, '--by', 'user',
      ...picks.flatMap(pick => ['--pick', pick]), '--other', `projection=${words}`, '--other-fragment', `projection=${fragment}`]);
  } else {
    answer(w, picks);
    testClock.set(testClock.now() + 1_000);
    interviewDecisionCommand(['assemble', dir, '--by', 'agent', '--reasoning-file', words, '--fragment', `projection=${fragment}`]);
  }
  expect(interviewCommand(['--check', dir]).exit).toBe(0);
});

test('#1084 a constraint keeps the exact zero option and refuses a fragment that would change IDs on write', () => {
  const { dir } = working('assemble');
  const w = registerReask(dir, 'assemble', 'two-signed-zero-options', testClock.now(), set => {
    const options = arr(obj(arr(set.asks)[0]).options).map(obj);
    options.find(option => option.id === 'keep')!.fragment = { project: 'core', offset: [0] };
    options.find(option => option.id === 'alternative')!.fragment = { project: 'core', offset: ['negative-zero-fixture'] };
    set.asks = arr(set.asks).filter(ask => obj(ask).id !== 'ground');
    set.constraints = [{ asks: ['projection', String(obj(arr(set.asks)[1]).id)], allowed: [['keep', 'keep'], ['alternative', 'keep']] }];
    return JSON.stringify(set).replace('"negative-zero-fixture"', '-0.0');
  });
  const words = join(dir, 'words.txt');
  const fragment = join(dir, 'fragment.json');
  writeFileSync(words, 'Keep this projection.');
  const select = () => interviewAnswerCommand(['assemble', dir, '--set', w.path, '--sha256', w.hash, '--by', 'user',
    '--pick', 'projection=other', ...arr(w.set.asks).slice(1).flatMap(ask => ['--pick', `${String(obj(ask).id)}=keep`]),
    '--other', `projection=${words}`, '--other-fragment', `projection=${fragment}`]);
  const projectFile = join(dir, 'project.json');
  const before = readFileSync(projectFile);
  writeFileSync(fragment, '{"project":"core","offset":[-0.0]}');
  expect(code(select)).toBe('INTERVIEW_CHOICE_CONSTRAINT');
  expect(readFileSync(projectFile)).toEqual(before);
  writeFileSync(fragment, '{"project":"core","offset":[0]}');
  expect(code(select)).toBe('NO_REFUSAL');
  expect(interviewCommand(['--check', dir]).exit).toBe(0);
});
test('retained bytes, shown text, value, coverage and note tampering are named refusals',()=>{
  const edits:((a:JsonObject)=>void)[]=[a=>{a.value={wrong:true};},a=>{obj(obj(arr(obj(a.choice).picks)[0]).shown).label='changed';},a=>{a.verbatim='paraphrase';},a=>{a.asks=[];},a=>{obj(a.choice).note='not in verbatim';}];
  for(const edit of edits){const w=working('reference');answer(w);const p=load(w.dir);edit(obj(current(p,'reference').raw));save(w.dir,p);expect(checkProject(w.dir).refusals.map(f=>f.code)).toContain('INTERVIEW_CHOICE_INVALID');}
  const w=working('reference');answer(w);writeFileSync(join(w.dir,w.path),JSON.stringify(w.set));expect(checkProject(w.dir).refusals.map(f=>f.code)).toContain('INTERVIEW_OPTIONS_FILE');
});
test('changed context bytes, reopened context and unavailable viewed draft refuse a new selection',()=>{
  const w=working();const before=readFileSync(join(w.dir,'project.json'));const parts=obj(obj(w.set.context).parts);const image=obj(arr(parts.files).find(f=>String(obj(f).path).endsWith('.png')));writeFileSync(join(w.dir,String(image.path)),'changed');
  expect(code(()=>answer(w))).toBe('INTERVIEW_OPTIONS_STALE');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  const missing=working();rmSync(join(missing.dir,'derived/drafts'),{recursive:true});expect(code(()=>answer(missing))).toBe('INTERVIEW_OPTIONS_STALE');
});
test('future-dated unadopted answers stay legacy; explicit adoption preserves answer bytes',()=>{
  const dir=fixture(p=>{obj(obj(p.interview).order).spec='rig-create/stage-order@1';delete obj(obj(p.interview).order).choices_adopted_at;framing(p,'reference').answer={delegated:false,by:'user',at:'2026-11-22T00:00:00Z',verbatim:'None.',value:'none',source:'chat'};},'example-numbered/example-project.json');
  const before=JSON.stringify(current(load(dir),'reference').raw);testClock.set(new Date('2026-12-01T00:00:00Z'));interviewOptionsCommand(['--adopt',dir]);
  expect(obj(obj(load(dir).interview).order).spec).toBe(CHOICE_ORDER_SPEC);expect(JSON.stringify(current(load(dir),'reference').raw)).toBe(before);resignAfterChange(dir);expect(checkProject(dir).refusals).toEqual([]);expect(checkProject(dir).warnings.map(f=>f.code)).toContain('CHOICE_ANSWERS_LEGACY');
});

test('constrained auto validates its own landed fragment before approval and refuses novel values byte-identically',()=>{
  const w=working('assemble');const picks=arr(w.set.asks).map(a=>`${String(obj(a).id)}=${obj(a).id==='projection'?'auto':'keep'}`);answer(w,picks);
  writeFileSync(join(w.dir,'reason.txt'),'Use the offered projection.');writeFileSync(join(w.dir,'projection.json'),JSON.stringify({project:'novel'}));const before=readFileSync(join(w.dir,'project.json'));
  const decide=()=>interviewDecisionCommand(['assemble',w.dir,'--by','agent','--reasoning-file',join(w.dir,'reason.txt'),'--fragment',`projection=${join(w.dir,'projection.json')}`]);
  expect(code(decide)).toBe('INTERVIEW_CHOICE_CONSTRAINT');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  writeFileSync(join(w.dir,'projection.json'),JSON.stringify({project:'core'}));expect(JSON.parse(decide()).value).toEqual({project:'core'});expect(checkProject(w.dir).refusals).toEqual([]);
});

test('landed constrained Other is checked even when another constrained ask is still auto',()=>{
  const w=working('assemble');const choice:JsonObject={spec:CHOICE_SPEC,picks:arr(w.set.asks).map(a=>({ask:obj(a).id as Json,option_id:obj(a).id==='projection'?'auto':obj(a).id==='ground'?'other':'keep',shown:{label:'',effect:''}}))};
  expect(code(()=>checkChoiceConstraints(w.set,choice,new Map([['ground',{ground:'novel'}]])))).toBe('INTERVIEW_CHOICE_CONSTRAINT');
  rewriteSet(w,s=>{const options=arr(obj(arr(s.asks)[1]).options);obj(options[1]).fragment={ground:'plain'};});
  expect(code(()=>checkChoiceConstraints(w.set,choice,new Map([['ground',{ground:'plain'}]])))).toBe('INTERVIEW_CHOICE_CONSTRAINT');
});
test('a later reopen preserves the historical choice but refuses selecting its stale set again',()=>{
  const w=working();answer(w);testClock.set(riggingDraftAt+2_000);writeFileSync(join(w.dir,'words.txt'),'Review parts again.');
  plantLegacyReopen(w.dir, 'parts', { by: 'user', wordsFile: join(w.dir,'words.txt') });expect(checkProject(w.dir).refusals).toEqual([]);
  const before=readFileSync(join(w.dir,'project.json'));expect(code(()=>interviewOptionsCommand(['motion',w.dir,'--file',w.path]))).toBe('INTERVIEW_OPTIONS_STALE');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
});
test('option registration distinguishes a future draft from a stale source binding', () => {
  const w = working('reference');
  const record = join(w.dir, 'project.json');
  const before = readFileSync(record);
  const path = 'evidence/interview/replacement-reference.json';
  const now = testClock.now();
  const at = new Date(now).toISOString();
  const future = new Date(now + 1).toISOString();
  const set: JsonObject = { ...w.set, id: 'replacement-reference', drafted_at: future };
  writeFileSync(join(w.dir, path), JSON.stringify(set));
  const register = () => interviewOptionsCommand(['reference', w.dir, '--file', path]);
  expect(register).toThrow(expect.objectContaining({
    code: 'INTERVIEW_OPTIONS_FUTURE_DRAFT',
    message: expect.stringContaining(`\`drafted_at\` ${future} is after the write time \`at\` ${at}; the timestamp is in the future`),
  }));
  expect(readFileSync(record)).toEqual(before);
  set.drafted_at = at;
  obj(arr(obj(set.context).files)[0]).sha256 = '0'.repeat(64);
  writeFileSync(join(w.dir, path), JSON.stringify(set));
  expect(register).toThrow(expect.objectContaining({ code: 'INTERVIEW_OPTIONS_STALE' }));
  expect(readFileSync(record)).toEqual(before);
});

test('later append-only source declarations keep historical selections readable and stale a new writer',()=>{
  const w=working('reference');answer(w);const p=load(w.dir);const bytes='later immutable input';writeFileSync(join(w.dir,'inputs/later.txt'),bytes);arr(p.inputs).push({path:'inputs/later.txt',sha256:sha256(Buffer.from(bytes)),origin:'synthetic later source'});save(w.dir,p);
  expect(checkProject(w.dir).refusals).toEqual([]);const before=readFileSync(join(w.dir,'project.json'));expect(code(()=>interviewOptionsCommand(['reference',w.dir,'--file',w.path]))).toBe('INTERVIEW_OPTIONS_STALE');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
});

test('Other with an explicit fragment uses the normal value and coverage validators',()=>{
  const w=working('reference');writeFileSync(join(w.dir,'other.txt'),'별도 참조\n');writeFileSync(join(w.dir,'fragment.json'),JSON.stringify('custom'));
  const selected=JSON.parse(interviewAnswerCommand(['reference',w.dir,'--set',w.path,'--sha256',w.hash,'--by','user','--pick','reference=other','--other',`reference=${join(w.dir,'other.txt')}`,'--other-fragment',`reference=${join(w.dir,'fragment.json')}`]));expect(selected.value).toBe('custom');expect(selected.asks).toEqual([{id:'reference',state:'user'}]);expect(selected.choice.picks[0].other_text).toBe('별도 참조\n');
});

test('multiple auto asks retain per-ask fragments and concatenate in set order',()=>{
  const w=working();rewriteSet(w,s=>{s.assembly={rule:'concat'};for(const a of arr(s.asks).map(obj))for(const o of arr(a.options).map(obj))if(o.kind==='value')o.fragment=[{ask:a.id as Json,variant:o.id as Json}];});
  const chosen=JSON.parse(answer(w,arr(w.set.asks).map(a=>`${String(obj(a).id)}=auto`)));expect(chosen.delegated).toBe(true);expect('value'in chosen).toBe(false);
  const flags:string[]=[];const expected:Json[]=[];for(const a of arr(w.set.asks).map(obj)){const fragment=[{ask:a.id as Json,variant:'keep'}];const path=join(w.dir,`fragment-${String(a.id)}.json`);writeFileSync(path,JSON.stringify(fragment));flags.push('--fragment',`${String(a.id)}=${path}`);expected.push(...fragment);}
  writeFileSync(join(w.dir,'reason.txt'),'Use the offered contributions.');const decision=JSON.parse(interviewDecisionCommand(['motion',w.dir,'--by','agent','--reasoning-file',join(w.dir,'reason.txt'),...flags]));expect(decision.value).toEqual(expected);expect(decision.covers).toBe(arr(w.set.asks).map(a=>obj(a).id).join(','));
  expect(planCommand(['revise', 'motion', w.dir, '--by', 'agent',
    '--reason', 'The motion definition still fits the recorded delegation and assembled contributions.']).exit).toBe(0);
  expect(checkProject(w.dir).refusals).toEqual([]);
});
test('a mixed decision cannot overwrite a user fragment through merge',()=>{
  const w=working('meshes');answer(w,['bend=keep','rigid=keep','density=auto']);writeFileSync(join(w.dir,'density.json'),JSON.stringify({bend:'overwrite'}));writeFileSync(join(w.dir,'reason.txt'),'This is a planted collision.');const before=readFileSync(join(w.dir,'project.json'));
  expect(code(()=>interviewDecisionCommand(['meshes',w.dir,'--by','agent','--reasoning-file',join(w.dir,'reason.txt'),'--fragment',`density=${join(w.dir,'density.json')}`]))).toBe('INTERVIEW_CHOICE_INVALID');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
});
