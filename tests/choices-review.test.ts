import { obj, arr } from './fixtures.ts';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/choices.ts';
import { decodeReviewResponse, fetchReviewAct, reviewActFindings } from '../src/review-act.ts';
import { PARTS_CLI_RECEIPT, partsReadFindings } from '../src/parts-verdict-record.ts';
import { recordPartsReceipt } from './parts-receipt-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { interviewAnswerCommand, interviewOptionsCommand, testClock } from './clock.ts';
import { load, code, working, answer, bindReview, reviewAnswer } from './choices-fixture.ts';

afterEach(() => testClock.reset());

test('job picks round trip equals flags byte for byte, including exact Unicode note',()=>{
  const a=working('reference'),b=working('reference');const note='끝 줄\n e\u0301  \n';writeFileSync(join(a.dir,'note.txt'),note);
  const at=new Date(testClock.now()).toISOString();const payload={schema:'rig-review/interview-picks@1',set:{path:b.path,sha256:b.hash},picks:[{ask:'reference',option_id:'keep'}],note,by:'user',at};
  const left=interviewAnswerCommand(['reference',a.dir,'--set',a.path,'--sha256',a.hash,'--by','user','--pick','reference=keep','--note-file',join(a.dir,'note.txt')]);
  const right=reviewAnswer(b,payload);
  expect(right).toBe(left);expect(obj(JSON.parse(right)).verbatim).toBe(String(obj(arr(obj(arr(b.set.asks)[0]).options)[0]).label)+'\n'+String(obj(arr(obj(arr(b.set.asks)[0]).options)[0]).effect)+'\n'+note);
});
test('removed picks file route refuses without changing project bytes',()=>{
  const w=working('reference');const before=readFileSync(join(w.dir,'project.json'));
  for(const flags of [['--picks-file','missing.json'],['--picks-file','missing.json','--pick','reference=keep']]) {
    expect(code(()=>interviewAnswerCommand(['reference',w.dir,...flags]))).toBe('INTERVIEW_PICKS_FILE_REMOVED');
    expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  }
});
test('stale, invalid, duplicate and conflicting job selections refuse byte-identically',()=>{
  const w=working('reference');bindReview(w);
  const payload:JsonObject={set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'keep'}],at:new Date(testClock.now()).toISOString()};
  const cases:[string,(p:JsonObject)=>void][]=[
    ['INTERVIEW_OPTIONS_STALE',p=>{obj(p.set).sha256='0'.repeat(64);}],
    ['INTERVIEW_CHOICE_INVALID',p=>{obj(arr(p.picks)[0]).option_id='missing';}],
    ['REVIEW_ACT_INVALID',p=>{arr(p.picks).push(structuredClone(arr(p.picks)[0]));}],
    ['REVIEW_ACT_INVALID',p=>{p.at='2099-01-01T00:00:00Z';}],
  ];
  for(const [expected,mutate] of cases){
    const value=structuredClone(payload);mutate(value);const before=readFileSync(join(w.dir,'project.json'));
    expect(code(()=>reviewAnswer(w,value))).toBe(expected);expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  }
  const before=readFileSync(join(w.dir,'project.json'));
  expect(code(()=>reviewAnswer(w,payload,['--pick','reference=keep']))).toBe('INTERVIEW_OPTIONS_USAGE');
  expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
});
test('job receipt binds API bytes and supports identical replay',()=>{
  const w=working('reference');const payload:JsonObject={set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'keep'}],at:new Date(testClock.now()).toISOString()};
  const answer=reviewAnswer(w,payload);const before=readFileSync(join(w.dir,'project.json'));
  const receipt=obj(arr(load(w.dir).review_acts).find(entry=>obj(entry).kind==='interview-picks'));expect(receipt.sha256).toBe(sha256(Buffer.from(String(receipt.bytes))));
  expect(reviewActFindings(load(w.dir))).toEqual([]);
  const changed=load(w.dir);obj(arr(changed.review_acts).find(entry=>obj(entry).kind==='interview-picks')).question='missing';
  expect(reviewActFindings(changed).map(f=>f.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID']);
  expect(reviewAnswer(w,payload)).toBe(answer);expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  payload.note='changed';expect(code(()=>reviewAnswer(w,payload))).toBe('REVIEW_ACT_REPLAY_CONFLICT');
  expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
});
test('interview transport consumes the JSON job API response through its fetch adapter',async()=>{
  const w=working('reference');const payload:JsonObject={set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'keep'}],at:new Date(testClock.now()).toISOString()};
  reviewAnswer(w,payload);const receipt=obj(arr(load(w.dir).review_acts).find(entry=>obj(entry).kind==='interview-picks'));const act=JSON.parse(String(receipt.bytes));
  const calls:string[]=[];
  const adapter=(async(input: string | URL | Request, init?:RequestInit)=>{
    calls.push(String(input));const request=JSON.parse(String(init?.body));
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer synthetic-read-grant');
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
    expect(request.verb).toBe('fetch-act');expect(request.actId).toBe(act.actId);
    return Response.json({schema:'rig-review/job-api@2',verb:'fetch-act',ok:true,jobId:act.jobId,requestId:request.requestId,value:act});
  }) as typeof fetch;
  const result=await fetchReviewAct({origin:'http://127.0.0.1:43123',jobId:act.jobId,actId:act.actId,fetchCapability:'synthetic-read-grant',kind:'interview-picks'},adapter);
  expect(result.bytes).toBe(String(receipt.bytes));expect(result.act.kind).toBe('interview-picks');expect(calls).toHaveLength(1);
  expect(code(()=>decodeReviewResponse(JSON.stringify({schema:'rig-review/job-api@2',verb:'fetch-act',ok:true,jobId:act.jobId,requestId:'wrong',value:act}),act.jobId,act.actId,'request','interview-picks'))).toBe('REVIEW_ACT_INVALID');
});
test('malformed API acts preserve the interview record',()=>{
  const w=working('reference');bindReview(w);
  const payload:JsonObject={set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'keep'}],at:new Date(testClock.now()).toISOString()};
  const cases:[string,(act:JsonObject)=>void][]=[
    ['REVIEW_ACT_INVALID',act=>{act.jobId='other-job';}],
    ['REVIEW_ACT_INVALID',act=>{obj(act.value).questionId='other-question';}],
    ['REVIEW_ACT_KIND_MISMATCH',act=>{act.kind='parts-verdict';}],
    ['REVIEW_ACT_INVALID',act=>{obj(act.authority).channel='agent';}],
    ['REVIEW_ACT_INVALID',act=>{obj(act.value).note=null;}],
    ['INTERVIEW_OPTIONS_STALE',act=>{obj(obj(act.source).optionSet).id='other-set';}],
  ];
  for(const [expected,edit] of cases){
    const before=readFileSync(join(w.dir,'project.json'));expect(code(()=>reviewAnswer(w,payload,[],edit))).toBe(expected);
    expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);
  }
});
test('interview ledger validates optional intake answers through the same branch',()=>{
  const w=working('reference');const payload:JsonObject={set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'keep'}],at:new Date(testClock.now()).toISOString()};
  const answer=JSON.parse(reviewAnswer(w,payload));const project=load(w.dir);
  const receipt=obj(arr(project.review_acts).find(entry=>obj(entry).kind==='interview-picks'));const act=JSON.parse(String(receipt.bytes));
  act.value.questionId='intake_suitability';receipt.question='intake_suitability';
  receipt.bytes=JSON.stringify(act);receipt.sha256=sha256(Buffer.from(String(receipt.bytes)));
  project.intake={choice:{answer}};expect(reviewActFindings(project)).toEqual([]);
  obj(obj(project.intake).choice).answer=null;
  expect(reviewActFindings(project).map(f=>f.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID']);
});
test('job selections preserve Other text and delegate authority and replay history',()=>{
  const w=working('reference');const words='  Exact Other words\n끝  ';
  const payload:JsonObject={set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'other',other_text:words}],note:'  note\n',at:new Date(testClock.now()).toISOString()};
  const delegate=(act:JsonObject):void=>{obj(obj(act.authority).reviewer).role='delegate';};
  const first=reviewAnswer(w,payload,[],delegate);const selected=JSON.parse(first);
  expect(selected.by).toBe('delegate');expect(selected.choice.picks[0].other_text).toBe(words);expect(selected.choice.note).toBe(payload.note);
  interviewOptionsCommand(['reference',w.dir,'--file',w.path]);answer(w,['reference=keep']);
  const before=readFileSync(join(w.dir,'project.json'));expect(reviewAnswer(w,payload,[],delegate)).toBe(first);
  expect(readFileSync(join(w.dir,'project.json'))).toEqual(before);expect(reviewActFindings(load(w.dir))).toEqual([]);
});
test('merged ledger records picks after a parts CLI receipt and runs the picks branch',()=>{
  const w=working('reference');const root=realpathSync(w.dir);
  const draft=obj(arr(load(root).drafts)[0]);
  recordPartsReceipt(root, String(draft.id), testClock.now(), 'approved');
  expect(obj(arr(load(root).review_acts)[0]).schema).toBe(PARTS_CLI_RECEIPT);
  expect(partsReadFindings(root,load(root))).toEqual([]);
  const payload:JsonObject={set:{path:w.path,sha256:w.hash},picks:[{ask:'reference',option_id:'keep'}],at:new Date(testClock.now()).toISOString()};
  reviewAnswer(w,payload);const project=load(root);
  expect(arr(project.review_acts)).toHaveLength(3);expect(reviewActFindings(project)).toEqual([]);
  expect(partsReadFindings(root,project)).toEqual([]);
  obj(arr(project.review_acts).find(entry=>obj(entry).kind==='interview-picks')).question='missing';
  const findings=reviewActFindings(project);
  expect(findings.map(f=>f.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID']);
  expect(findings[0].path).toBe('review_acts[2]');expect(findings[0].message).toContain('recorded interview answer differs');
});
