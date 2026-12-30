import { retainSignoffs, fixture, obj, arr, waypoint } from './fixtures.ts';
import { readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { sha256, optionContext, type ChoiceError } from '../src/choices.ts';
import { stageIndex } from '../src/stages.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { JOB_BINDING_FILE, writePrivateJson } from '../src/job-outbox.ts';
import { Refusal } from '../src/refusal.ts';
import { seedStoredInterviewPicksAnswer } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { interviewAnswerCommand, interviewOptionsCommand, testClock } from './clock.ts';

// Fresh test acts follow the complete generated narrative (at most two minutes).
export const sourceDraftAt=EXAMPLE_ANCHOR+3*60_000;
export const riggingDraftAt=sourceDraftAt+60_000;
export const load=(dir:string):JsonObject=>JSON.parse(readFileSync(join(dir,'project.json'),'utf8'));
export const save=(dir:string,p:JsonObject):void=>writeFileSync(join(dir,'project.json'),JSON.stringify(p,null,2)+'\n');
export const current=(p:JsonObject,q:string)=>collectItems(p,{collection:null}).find(i=>i.id===q)!;
export function code(action:()=>unknown):string {try{action();return 'NO_REFUSAL';}catch(e){return (e as Refusal|ChoiceError).code;}}
export function working(question='motion', draftedAt?: number): {dir:string;set:JsonObject;path:string;hash:string} {
  const source=['rig_type','reference','assemble','seethrough'].includes(question);
  const dir=fixture(p=>{
    p.stage=source?'interview':'rigging-interview';p.versions=[];p.scenes=[];delete p.direction_contract;
    retainSignoffs(p, s => stageIndex(String(obj(s).stage))<(source?stageIndex('interview'):stageIndex('rigging-interview')));
    for(const s of arr(obj(p.plan).steps).map(obj))if(source||!['seethrough','assemble'].includes(String(s.id)))s.status='pending';
    for(const item of arr(obj(obj(p.interview).post).items).map(obj))item.guide=null;
    if(source)for(const id of ['bones','meshes','constraints','turn','motion'])waypoint(p,id).guide=null;
  },'example-numbered/example-project.json');
  return registerReask(dir, question, `test-${question}`, draftedAt ?? (source ? sourceDraftAt : riggingDraftAt));
}
export function registerReask(dir: string, question: string, id: string, draftedAt: number, encode = (set: JsonObject) => JSON.stringify(set, null, 2)) {
  const p=load(dir);const item=current(p,question);const original=obj(obj(item.raw).choice).set as JsonObject;
  const set=JSON.parse(readFileSync(join(dir,String(original.path)),'utf8')) as JsonObject;
  set.id=id;set.drafted_at=new Date(draftedAt).toISOString();
  set.context=optionContext(p,String(set.stage),Date.parse(set.drafted_at as string));
  const path=`evidence/interview/${id}.json`;const bytes=encode(set)+'\n';writeFileSync(join(dir,path),bytes);
  testClock.set(draftedAt+1_000);
  interviewOptionsCommand([question,dir,'--file',path]);
  return{dir,set,path,hash:sha256(Buffer.from(bytes))};
}
export function answer(w:ReturnType<typeof working>, picks?:string[]):string {
  return interviewAnswerCommand([String(w.set.question),w.dir,'--set',w.path,'--sha256',w.hash,'--by','user',...(picks??arr(w.set.asks).map(a=>`${String(obj(a).id)}=keep`)).flatMap(p=>['--pick',p])]);
}
export function rewriteSet(w:ReturnType<typeof working>,edit:(s:JsonObject)=>void):void{
  edit(w.set);const bytes=JSON.stringify(w.set,null,2)+'\n';writeFileSync(join(w.dir,w.path),bytes);w.hash=sha256(Buffer.from(bytes));
  const p=load(w.dir);current(p,String(w.set.question)).record.pending_options={path:w.path,sha256:w.hash};save(w.dir,p);
}

/** Synthetic finalized acts enter through the injected job fetch adapter. */
export function bindReview(w: {dir:string}): void {
  const project=load(w.dir);const jobId='synthetic-interview-job';
  const origin='http://127.0.0.1:43123';
  const identity=currentJobIdentity({root:w.dir,stateDir:'unused-private-state',fingerprint:'synthetic',reviewer:{id:'synthetic-owner',role:'owner'}},w.dir);
  writePrivateJson(join(realpathSync(w.dir),JOB_BINDING_FILE),{schema:'rig-create/job-binding@1',identity,jobId,origin,fetchCapability:'synthetic-read-grant'},true);
  project.review_job={jobId,origin};save(w.dir,project);
}
export function reviewAnswer(w: {dir:string;path:string;hash:string}, payload: JsonObject, extra: string[] = [], editAct?: (act: JsonObject) => void): string {
  bindReview(w);
  const set=JSON.parse(readFileSync(join(w.dir,w.path),'utf8')) as JsonObject;
  const jobId='synthetic-interview-job',actId=`pick-${String(set.id)}`;
  const act={schema:'rig-review/act@2',kind:'interview-picks',jobId,actId,askId:'synthetic-ask',publicationId:'synthetic-publication',at:payload.at,
    authority:{actor:'human',channel:'review-ui',reviewer:{id:'synthetic-owner',role:'owner'}},
    source:{sourceHash:'1'.repeat(64),projectHash:'2'.repeat(64),package:{id:'synthetic-package',revision:'one'},
      parts:{enumeratorVersion:'2.30.1'},optionSet:{id:set.id,sha256:obj(payload.set).sha256}},
    value:{questionId:set.question,selections:arr(payload.picks).map(raw=>({itemId:obj(raw).ask,optionId:obj(raw).option_id,otherText:obj(raw).other_text??null})),note:payload.note??''}};
  editAct?.(act as JsonObject);
  let whyFile: string | undefined;
  let remaining = [...extra];
  const whyIdx = remaining.indexOf('--why-file');
  if (whyIdx >= 0 && remaining[whyIdx + 1]) {
    whyFile = remaining[whyIdx + 1];
    remaining = [...remaining.slice(0, whyIdx), ...remaining.slice(whyIdx + 2)];
  }
  return seedStoredInterviewPicksAnswer(realpathSync(w.dir), act as JsonObject, {
    now: testClock.now(),
    expectedQuestion: String(set.question),
    whyFile,
    extraFlags: remaining,
  });
}
