import { plantHistoricalAdvance, obj, arr, framing } from './fixtures.ts';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync, mkdirSync, rmSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { validateSet } from '../src/choices.ts';
import { interviewAnswerCommand as rawInterviewAnswer } from '../src/choice-writers.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { generateExampleChoices } from '../scripts/generate-example-choices.ts';
import { tempDir, ownerChatArgs } from './helpers.ts';
import { advanceCommand, checkProject, interviewAnswerCommand, interviewOptionsCommand, interviewDecisionCommand, signoffCommand, testClock } from './clock.ts';
import { sourceDraftAt, load, save, current, code, working, answer, rewriteSet, reviewAnswer } from './choices-fixture.ts';

afterEach(() => testClock.reset());

test('the public-writer consumer fixture and raw option files reproduce exactly',()=>{
  const outputs=generateExampleChoices(join(tempDir(),'choice-generation'));
  for(const[path,bytes]of Object.entries(outputs))expect(readFileSync(join(import.meta.dir,'../templates',path),'utf8')).toBe(bytes);
  const entry=JSON.parse(outputs['example-interview-choice.json'] as string);expect(entry.scenarios.find((s:{name:string})=>s.name==='constraint').refused).toBe('INTERVIEW_CHOICE_CONSTRAINT');expect(entry.scenarios.find((s:{name:string})=>s.name==='other-pending-picks-file').approval_refusal).toBe('INTERVIEW_CHOICE_REQUIRED');expect(entry.scenarios.find((s:{name:string})=>s.name==='fullscreen-gates').refusals.length).toBeGreaterThan(0);expect(entry.scenarios.find((s:{name:string})=>s.name==='character-gates').cg_refusals).toEqual([]);
}, 30_000);

test('member-local choices preserve the inherited words and never write the parent collection',()=>{
  const w=working('reference');const root=tempDir();const members=join(root,'members');mkdirSync(members);const member=join(members,'example');renameSync(w.dir,member);w.dir=member;
  const prior={delegated:false,by:'user',at:'2026-11-09T00:00:00Z',verbatim:'A previous reference decision.',value:'none',source:'collection interview'};
  const parent={schema:'rig-create/collection@0',name:'synthetic',interview:{framing:[{id:'reference',answer:prior,history:[]}]}};const parentFile=join(root,'collection.json');writeFileSync(parentFile,JSON.stringify(parent));const before=readFileSync(parentFile);
  const p=load(member);framing(p,'reference').answer={basis:'inherited',from:{collection:'synthetic',question:'reference'},by:'rig-create',at:'2026-11-10T14:00:00Z'};save(member,p);
  const why='This member needs a separate reference.  \ne\u0301\n';const reason=join(member,'why.txt');writeFileSync(reason,why);
  const selected=JSON.parse(interviewAnswerCommand(['reference',member,'--set',w.path,'--sha256',w.hash,'--by','user','--pick','reference=keep','--why-file',reason]));
  expect(selected.basis).toBe('overridden');expect(selected.overrides).toEqual({collection:'synthetic',question:'reference',collection_answer_at:prior.at});expect(selected.why_verbatim).toBe(why);
  expect(arr(framing(load(member),'reference').history)).toContainEqual(prior);expect(readFileSync(parentFile)).toEqual(before);expect(checkProject(member).refusals).toEqual([]);
});

test('pending Other is legal for rig_type and a projection-bearing guide until question approval',()=>{
  for(const question of ['rig_type','assemble']){
    const w=working(question);writeFileSync(join(w.dir,'words.txt'),'A different choice.');const ask=question==='assemble'?'cut':'rig_type';
    const flags=arr(w.set.asks).flatMap(a=>['--pick',`${String(obj(a).id)}=${obj(a).id===ask?'other':'keep'}`]);
    const selected=JSON.parse(interviewAnswerCommand([question,w.dir,'--set',w.path,'--sha256',w.hash,'--by','user',...flags,'--other',`${ask}=${join(w.dir,'words.txt')}`]));expect(selected.value).toBeNull();expect(checkProject(w.dir).refusals).toEqual([]);
    testClock.set(sourceDraftAt+30_000);const before=readFileSync(join(w.dir,'project.json'));expect(code(()=>signoffCommand(['interview',w.dir,'--by','user','--verbatim-file',join(w.dir,'words.txt')]))).toBe('INTERVIEW_CHOICE_REQUIRED');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  }
});

test('an inherited game-logic rig_type chooses state asks instead of character tracks',()=>{
  const w=working();const root=tempDir();mkdirSync(join(root,'members'));const member=join(root,'members','example');renameSync(w.dir,member);w.dir=member;
  const p=load(member);framing(p,'rig_type').answer={basis:'inherited',from:{collection:'synthetic',question:'rig_type'},by:'rig-create',at:'2026-11-10T00:00:00Z'};save(member,p);
  const collection:JsonObject={name:'synthetic',interview:{framing:[{id:'rig_type',answer:{delegated:false,by:'user',at:'2026-11-09T00:00:00Z',verbatim:'Game states.',value:'fullscreen.game_logic'}}]}};writeFileSync(join(root,'collection.json'),JSON.stringify(collection));
  const item=current(p,'motion');expect(code(()=>validateSet(p,item,w.set,collection))).toBe('INTERVIEW_OPTIONS_INVALID');
  const asks=arr(w.set.asks).map(obj);const tracks=asks[0]!;tracks.id='states';const transitions=structuredClone(tracks);transitions.id='transitions';w.set.asks=[tracks,transitions,...asks.filter(a=>!['states','blink'].includes(String(a.id)))];
  expect(code(()=>validateSet(p,item,w.set,collection))).toBe('NO_REFUSAL');
});

test.each(['plain','busy'])('visible config accepts pending auto ground, blocks approval, and validates landed %s or missing ground',ground=>{
  const w=working('assemble');rewriteSet(w,s=>{delete s.constraints;});
  expect(checkProject(w.dir).refusals).toEqual([]);
  const picks=arr(w.set.asks).map(a=>`${String(obj(a).id)}=${obj(a).id==='projection'?'alternative':obj(a).id==='ground'?'auto':'keep'}`);
  const selected=JSON.parse(answer(w,picks));expect(selected.asks).toContainEqual({id:'ground',state:'delegated'});
  writeFileSync(join(w.dir,'config.json'),JSON.stringify({assemble:{project:'visible',ground}}));
  expect(checkProject(w.dir).refusals).toEqual([]);
  writeFileSync(join(w.dir,'words.txt'),'Approve this direction.');testClock.set(sourceDraftAt+30_000);
  signoffCommand(['interview',w.dir,'--by','user','--verbatim-file',join(w.dir,'words.txt')]);
  expect(checkProject(w.dir).refusals).toEqual([]);
  const staged = load(w.dir);
  plantHistoricalAdvance(w.dir, staged, 'plan-approved', testClock.now());
  save(w.dir, staged);
  const beforeApproval=readFileSync(join(w.dir,'project.json'));
  expect(code(()=>signoffCommand(['plan-approved',w.dir,'--by','user','--verbatim-file',join(w.dir,'words.txt')]))).toBe('DELEGATION_UNDECIDED');
  expect(readFileSync(join(w.dir,'project.json'))).toEqual(beforeApproval);
  writeFileSync(join(w.dir,'reason.txt'),'Use the explicitly selected ground decision.');
  const fragment=join(w.dir,'ground-fragment.json');writeFileSync(fragment,JSON.stringify({unrelated:'no ground value'}));
  const decide=()=>interviewDecisionCommand(['assemble',w.dir,'--by','agent','--reasoning-file',join(w.dir,'reason.txt'),'--fragment',`ground=${fragment}`]);
  expect(code(decide)).toBe('ASSEMBLE_GROUND_UNANSWERED');expect(readFileSync(join(w.dir,'project.json'))).toEqual(beforeApproval);
  writeFileSync(fragment,JSON.stringify({ground}));expect(JSON.parse(decide()).value).toEqual({ground});expect(checkProject(w.dir).refusals).toEqual([]);
  signoffCommand(['plan-approved',w.dir,'--by','user','--verbatim-file',join(w.dir,'words.txt')]);
  expect(checkProject(w.dir).refusals).toEqual([]);
  advanceCommand(['parts',w.dir]);
  expect(checkProject(w.dir).refusals).toEqual([]);
});

function inheritedWorking(): ReturnType<typeof working> & {parentFile:string; parent:JsonObject; why:string; reason:string} {
  const w=working('reference'); const root=tempDir(); mkdirSync(join(root,'members')); const member=join(root,'members/example');renameSync(w.dir,member);w.dir=member;
  const source={delegated:false,by:'user',at:'2026-11-09T00:00:00Z',verbatim:'A collection reference.',value:'none',source:'collection interview'};
  const parent:JsonObject={schema:'rig-create/collection@0',name:'synthetic',interview:{framing:[{id:'reference',answer:source,history:[]}]}};
  const parentFile=join(root,'collection.json');writeFileSync(parentFile,JSON.stringify(parent));
  const p=load(member);framing(p,'reference').answer={basis:'inherited',from:{collection:'synthetic',question:'reference'},by:'interviewer',at:'2026-11-10T14:00:00Z'};save(member,p);
  const why='A separate reference for this member.  \ne\u0301\n';const reason=join(member,'why.txt');writeFileSync(reason,why);
  return {...w,parentFile,parent,why,reason};
}
function overrideAnswer(w:ReturnType<typeof inheritedWorking>, extra:string[]=[]):string {
  return interviewAnswerCommand(['reference',w.dir,'--set',w.path,'--sha256',w.hash,'--by','user','--pick','reference=keep',...extra]);
}
test('OVERRIDE_REASON_MISSING writer guard refuses missing/blank reasons byte-identically, never inferring a note',()=>{
  const w=inheritedWorking();const before=readFileSync(join(w.dir,'project.json'));const parent=readFileSync(w.parentFile);
  expect(code(()=>overrideAnswer(w))).toBe('OVERRIDE_REASON_MISSING');
  expect(code(()=>overrideAnswer(w,['--note-file',w.reason]))).toBe('OVERRIDE_REASON_MISSING');
  writeFileSync(w.reason,' \n\t');expect(code(()=>overrideAnswer(w,['--why-file',w.reason]))).toBe('OVERRIDE_REASON_MISSING');
  writeFileSync(w.reason,Buffer.from([0xff,0xfe]));expect(code(()=>overrideAnswer(w,['--why-file',w.reason]))).toBe('OVERRIDE_REASON_MISSING');
  expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);expect(readFileSync(w.parentFile)).toEqual(parent);
});
test('override job picks and fresh replacement require exact reasons, preserve the old collection reference and check at 0/0',()=>{
  const w=inheritedWorking();const parent=readFileSync(w.parentFile);
  const payload={schema:'rig-review/interview-picks@1',set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'keep'}],by:'user',at:new Date(testClock.now()).toISOString()};
  const selected=JSON.parse(reviewAnswer(w,payload,['--why-file',w.reason]));
  expect(selected.overrides).toEqual({collection:'synthetic',question:'reference',collection_answer_at:'2026-11-09T00:00:00Z'});expect(selected.why_verbatim).toBe(w.why);
  expect(readFileSync(w.parentFile)).toEqual(parent);expect(checkProject(w.dir).refusals).toEqual([]);expect(checkProject(w.dir).warnings).toEqual([]);
  const q=obj(arr(obj(w.parent.interview).framing)[0]);q.history=[q.answer as Json];q.answer={...obj(q.answer),at:new Date(sourceDraftAt+2_000).toISOString()};writeFileSync(w.parentFile,JSON.stringify(w.parent));const changedParent=readFileSync(w.parentFile);
  testClock.set(sourceDraftAt+3_000);interviewOptionsCommand(['reference',w.dir,'--file',w.path]);
  const before=readFileSync(join(w.dir,'project.json'));expect(code(()=>overrideAnswer(w))).toBe('OVERRIDE_REASON_MISSING');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  writeFileSync(w.reason,'A newly stated reason.\n');const replacement=JSON.parse(overrideAnswer(w,['--why-file',w.reason]));
  expect(replacement.overrides).toEqual(selected.overrides);expect(replacement.why_verbatim).toBe('A newly stated reason.\n');expect(arr(framing(load(w.dir),'reference').history)).toContainEqual(selected);
  expect(readFileSync(w.parentFile)).toEqual(changedParent);expect(checkProject(w.dir).ok).toBe(true);expect(checkProject(w.dir).refusals).toEqual([]);expect(checkProject(w.dir).warnings).toEqual([]);
});
test('a member override can delegate and complete a decision without losing its reference or reason',()=>{
  const w=inheritedWorking();const parent=readFileSync(w.parentFile);
  const selected=JSON.parse(interviewAnswerCommand(['reference',w.dir,'--set',w.path,'--sha256',w.hash,'--by','user','--pick','reference=auto','--why-file',w.reason]));
  writeFileSync(join(w.dir,'reasoning.txt'),'Use the approved reference.');writeFileSync(join(w.dir,'fragment.json'),JSON.stringify('none'));
  interviewDecisionCommand(['reference',w.dir,'--by','agent','--reasoning-file',join(w.dir,'reasoning.txt'),'--fragment',`reference=${join(w.dir,'fragment.json')}`]);
  const current=obj(framing(load(w.dir),'reference').answer);expect(current.overrides).toEqual(selected.overrides);expect(current.why_verbatim).toBe(w.why);expect(readFileSync(w.parentFile)).toEqual(parent);expect(checkProject(w.dir).refusals).toEqual([]);expect(checkProject(w.dir).warnings).toEqual([]);
});

test('legacy override without metadata recovers its inherited history through the writer',()=>{
  const w=inheritedWorking();const p=load(w.dir);const record=framing(p,'reference');const inherited=structuredClone(obj(record.answer));
  const parentQuestion=obj(arr(obj(w.parent.interview).framing)[0]);const source=obj(parentQuestion.answer);source.at='2026-11-04T12:00:00Z';inherited.at='2026-11-04T13:00:00Z';writeFileSync(w.parentFile,JSON.stringify(w.parent));
  const legacy:JsonObject={basis:'overridden',delegated:false,by:'user',at:'2026-11-05T00:00:00Z',verbatim:'Use this member reference.',value:'none',source:'interview'};
  record.history=[inherited,structuredClone(source)];record.answer=legacy;save(w.dir,p);const parent=readFileSync(w.parentFile);
  let selected:JsonObject={};expect(code(()=>{selected=JSON.parse(overrideAnswer(w,['--why-file',w.reason]));})).toBe('NO_REFUSAL');
  expect(selected.basis).toBe('overridden');expect(selected.overrides).toEqual({collection:'synthetic',question:'reference',collection_answer_at:source.at});expect(selected.why_verbatim).toBe(w.why);
  expect(arr(framing(load(w.dir),'reference').history)).toContainEqual(legacy);expect(readFileSync(w.parentFile)).toEqual(parent);expect(checkProject(w.dir).refusals).toEqual([]);
});

for(const state of ['withdrawn','per-member'] as const)for(const input of ['flags','job'] as const){
  test(`inherited ${state} shared answer becomes own via ${input} without a reason`,()=>{
    const w=inheritedWorking();const q=obj(arr(obj(w.parent.interview).framing)[0]);const original=q.answer as Json;
    q.history=[original];q.answer=state==='withdrawn'?null:{...obj(original),value:'per-member'};writeFileSync(w.parentFile,JSON.stringify(w.parent));const parent=readFileSync(w.parentFile);
    expect(collectItems(load(w.dir),{collection:w.parent}).find(i=>i.id==='reference')!.state.state).toBe('silent');
    let selected:JsonObject={};
    if(input==='flags')expect(code(()=>{selected=JSON.parse(overrideAnswer(w));})).toBe('NO_REFUSAL');
    else{
      const payload={schema:'rig-review/interview-picks@1',set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'keep'}],by:'user',at:new Date(testClock.now()).toISOString()};
      expect(code(()=>{selected=JSON.parse(reviewAnswer(w,payload));})).toBe('NO_REFUSAL');
    }
    expect(selected.basis).toBe('own');expect(selected).not.toHaveProperty('overrides');expect(selected).not.toHaveProperty('why_verbatim');expect(readFileSync(w.parentFile)).toEqual(parent);expect(checkProject(w.dir).refusals).toEqual([]);
  });
}
for(const decided of [false,true]){
  test(`inherited shared delegation stays overridden when decided=${decided}`,()=>{
    const w=inheritedWorking();const q=obj(arr(obj(w.parent.interview).framing)[0]);
    const shared:JsonObject={delegated:true,by:'user',at:'2026-11-09T00:00:00Z',verbatim:'Choose the collection reference.',source:'collection interview'};
    if(decided)shared.agent_decision={by:'agent',at:'2026-11-09T01:00:00Z',reasoning:'Retain the collection choice.',value:'per-member'};
    q.answer=shared;writeFileSync(w.parentFile,JSON.stringify(w.parent));const parent=readFileSync(w.parentFile);const before=readFileSync(join(w.dir,'project.json'));
    expect(collectItems(load(w.dir),{collection:w.parent}).find(i=>i.id==='reference')!.state.state).toBe('delegated');
    expect(code(()=>overrideAnswer(w))).toBe('OVERRIDE_REASON_MISSING');expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
    const selected=JSON.parse(overrideAnswer(w,['--why-file',w.reason]));expect(selected.basis).toBe('overridden');expect(selected.overrides).toEqual({collection:'synthetic',question:'reference',collection_answer_at:shared.at});expect(selected.why_verbatim).toBe(w.why);expect(readFileSync(w.parentFile)).toEqual(parent);expect(checkProject(w.dir).refusals).toEqual([]);
  });
}

test('a new non-correction choice answer on a member with a live stage signoff succeeds while keeping other INTERVIEW_CHOICE_INVALID guards', () => {
  const w = inheritedWorking();
  const q = obj(arr(obj(w.parent.interview).framing)[0]);
  q.answer = { ...obj(q.answer), value: 'per-member' };
  writeFileSync(w.parentFile, JSON.stringify(w.parent));
  const parentBytes = readFileSync(w.parentFile);

  // Clear pending_options briefly to record a live stage signoff while reference is silent (non-correction).
  const p = load(w.dir);
  const pending = framing(p, 'reference').pending_options;
  delete framing(p, 'reference').pending_options;
  p.current = {};
  save(w.dir, p);
  const signWords = join(w.dir, 'sign.txt');
  writeFileSync(signWords, 'Stage signoff in chat.\n');
  testClock.set(sourceDraftAt + 2_000);
  expect(signoffCommand(['interview', w.dir, '--by', 'owner', ...ownerChatArgs(signWords)]).exit).toBe(0);

  // Restore the registered pending option set for reference.
  const signed = load(w.dir);
  framing(signed, 'reference').pending_options = pending;
  save(w.dir, signed);
  expect(collectItems(load(w.dir), { collection: w.parent }).find(i => i.id === 'reference')!.state.state).toBe('silent');

  // Missing parent collection still refuses INTERVIEW_CHOICE_INVALID byte-identically.
  rmSync(w.parentFile);
  const before = readFileSync(join(w.dir, 'project.json'));
  expect(code(() => overrideAnswer(w))).toBe('INTERVIEW_CHOICE_INVALID');
  expect(readFileSync(join(w.dir, 'project.json'))).toEqual(before);
  writeFileSync(w.parentFile, parentBytes);

  // Unknown option and agent-authored relay still refuse INTERVIEW_CHOICE_INVALID byte-identically.
  const chatWords = join(w.dir, 'pick.txt');
  writeFileSync(chatWords, 'Keep the shown reference.\n');
  testClock.set(sourceDraftAt + 4_000);
  expect(code(() => interviewAnswerCommand(['reference', w.dir, '--set', w.path, '--sha256', w.hash, '--by', 'user', '--pick', 'reference=missing']))).toBe('INTERVIEW_CHOICE_INVALID');
  expect(code(() => rawInterviewAnswer(['reference', w.dir, '--set', w.path, '--sha256', w.hash, '--by', 'agent', '--pick', 'reference=keep', ...ownerChatArgs(chatWords)], testClock.now()))).toBe('INTERVIEW_CHOICE_INVALID');
  expect(readFileSync(join(w.dir, 'project.json'))).toEqual(before);

  // The non-correction choice answer records cleanly despite the live interview signoff.
  const selected = JSON.parse(rawInterviewAnswer(['reference', w.dir, '--set', w.path, '--sha256', w.hash, '--by', 'owner', '--pick', 'reference=keep', ...ownerChatArgs(chatWords)], testClock.now()));
  expect(selected.basis).toBe('own');
  expect(selected.owner_words).toBe('Keep the shown reference.\n');
  expect(readFileSync(w.parentFile)).toEqual(parentBytes);
  const report = checkProject(w.dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toEqual([]);
});
