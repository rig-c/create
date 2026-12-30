import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CORRECTION_LEGACY_VIEW_SINCE, CORRECTION_VIEW_STAMP, correctionApprovalFindings } from '../src/corrections.ts';
import { plantLegacyReopen, fixture as projectFixture } from './fixtures.ts';
import { Refusal } from '../src/refusal.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, assertCorrectionApproval, correctionCommand, testClock } from './clock.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { retainedCorrectionCommand } from './retained-correction-writer.ts';
import { nextProject } from '../src/next.ts';
import { legacyViewSince, roots, fixture, load, check, rejected, recordPartsCorrection, closePartsCorrection, retainedCorrection, openCorrection, resetCorrections } from './corrections-fixture.ts';

afterEach(resetCorrections);

test('stored stage-1 draft descriptions bind the corrected approval draft',()=>{
 const dir=projectFixture();roots.push(join(dir,'..'));testClock.set(new Date('2026-12-01T07:00:00Z'));writeFileSync(join(dir,'words.txt'),'Refine the draft mesh.');writeFileSync(join(dir,'reasoning.txt'),'Declared corrected draft, not a measured build.');plantLegacyReopen(dir, 'parts-review', { by: 'reviewer', wordsFile: join(dir,'words.txt') });correctionCommand(['--adopt',dir]);
 const draft=(id:string,hour:string)=>{const root=`derived/drafts/${id}`;mkdirSync(join(dir,root,'input/parts'),{recursive:true});mkdirSync(join(dir,root,'out'),{recursive:true});for(const[path,bytes]of Object.entries({'config.json':'{}','input/parts.json':'{}','input/recomposite_rig.png':'synthetic stack bytes','input/parts/piece.png':'synthetic bytes','out/rig.json':'{}','out/motion.json':'{}','out/mesh_report.json':'{}','out/skeleton.model.json':JSON.stringify({synthetic:id})}))writeFileSync(join(dir,root,path),bytes);testClock.set(new Date(`2026-12-01T${hour}:00:00Z`));seedRetainedDraft([id,dir,'--config',`${root}/config.json`,'--from',`${root}/out`,'--parts',`${root}/input`],testClock.now());};
 draft('before','08');testClock.set(new Date('2026-12-01T09:00:00Z'));retainedCorrectionCommand(['record',dir,'--id','draft-fix','--path','described','--stage','parts-review','--draft','before','--by','reviewer','--verbatim-file',join(dir,'words.txt')]);draft('after','10');testClock.set(new Date('2026-12-01T11:00:00Z'));retainedCorrectionCommand(['resolve','draft-fix',dir,'--draft','after','--by','agent','--reasoning-file',join(dir,'reasoning.txt')]);const p=load(dir);expect(check(dir).refusals).toEqual([]);expect(correctionApprovalFindings(p,'parts-review',{draft_id:'before',at:'2026-12-01T12:00:00Z'}).map(f=>f.code)).toEqual(['CORRECTION_OUTCOME']);expect(correctionApprovalFindings(p,'parts-review',{draft_id:'after',at:'2026-12-01T12:00:00Z'})).toEqual([]);
 const draftIdentity = (p.corrections as JsonObject[])[0]!.on;
 writeFileSync(join(dir, 'evidence/draft-identity.json'), JSON.stringify(draftIdentity));
 rejected(dir, 'CORRECTION_SOURCE', () => recordPartsCorrection(dir, ['--parts-file', 'evidence/draft-identity.json']));
});

test('a stored ordinary correction may name the historical version actually inspected', () => {
  const f = retainedCorrection('post');
  const open = { ...openCorrection(f.correction), at: '2026-11-04T10:00:00Z' };
  expect(check(f.dir, { ...f.project, corrections: [open] }).refusals).toEqual([]);
});

test('a stored replacement must cite the latest source at capture', () => {
  const f = retainedCorrection('post');
  const replacement: JsonObject = { ...openCorrection(f.correction), id: 'new', resolves: 'response',
    at: '2026-11-04T10:05:00Z' };
  const project = { ...f.project, corrections: [f.correction, replacement] };
  expect(check(f.dir, project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_SOURCE']);
  replacement.on = f.correction.outcome!;
  expect(check(f.dir, project).refusals).toEqual([]);
});

/** Synthetic retained draft/parts bytes, recorded through the public writers; no producer is run. */
function mixedStageOne(source:'parts'|'draft', target:'parts'|'draft', partsChanged:boolean, modelChanged:boolean) {
  const dir=projectFixture();roots.push(join(dir,'..'));
  testClock.set(new Date('2026-12-01T07:00:00Z'));
  writeFileSync(join(dir,'words.txt'),'Correct the reviewed parts or mesh.');
  writeFileSync(join(dir,'reasoning.txt'),'Declare the corrected output.');
  plantLegacyReopen(dir, 'parts-review', { by: 'reviewer', wordsFile: join(dir,'words.txt') });
  correctionCommand(['--adopt',dir]);
  const draft=(id:string,hour:string,part:string,model:string)=>{
    const root=`derived/drafts/${id}`;
    mkdirSync(join(dir,root,'input/parts'),{recursive:true});mkdirSync(join(dir,root,'out'),{recursive:true});
    const files={'config.json':'{}','input/parts.json':'{}','input/recomposite_rig.png':'synthetic stack bytes','input/parts/piece.png':part,'out/rig.json':'{}','out/motion.json':'{}','out/mesh_report.json':'{}','out/skeleton.model.json':model};
    for(const[path,bytes]of Object.entries(files))writeFileSync(join(dir,root,path),bytes);
    testClock.set(new Date(`2026-12-01T${hour}:00:00Z`));
    seedRetainedDraft([id,dir,'--config',`${root}/config.json`,'--from',`${root}/out`,'--parts',`${root}/input`],testClock.now());
    const entry=(load(dir).drafts as JsonObject[]).find(d=>d.id===id)!;
    const parts=entry.parts as JsonObject;
    const inventory=(parts.files as JsonObject[]).slice();
    const manifest=inventory.find(f=>String(f.path).endsWith('/parts.json'))!;
    // Writer validation requires codepoint order, independent of locale.
    inventory.sort((a,b)=>String(a.path)<String(b.path)?-1:1);
    const path=`evidence/${id}-inventory.json`;
    writeFileSync(join(dir,path),JSON.stringify({kind:'parts',manifest,files:inventory}));
    return path;
  };
  const before=draft('before','08','synthetic original part','{"synthetic":"original model"}');
  testClock.set(new Date('2026-12-01T09:00:00Z'));
  retainedCorrectionCommand(['record',dir,'--id','mixed-fix','--path','described','--stage','parts-review','--by','reviewer','--verbatim-file',join(dir,'words.txt'),...(source==='parts'?['--parts-file',before]:['--draft','before'])]);
  const after=draft('after','10',partsChanged?'synthetic changed part':'synthetic original part',modelChanged?'{}':'{"synthetic":"original model"}');
  const resolve=()=>{testClock.set(new Date('2026-12-01T11:00:00Z'));return retainedCorrectionCommand(['resolve','mixed-fix',dir,'--by','agent','--reasoning-file',join(dir,'reasoning.txt'),...(target==='parts'?['--parts-file',after]:['--draft','after'])]);};
  return { dir, resolve, afterInventory: after };
}

test.each([['parts','draft'],['draft','parts']] as const)('%s → %s with identical inventories refuses closure and leaves approval pending',(source,target)=>{
  const f=mixedStageOne(source,target,false,true);
  rejected(f.dir,'CORRECTION_OUTCOME',f.resolve);
  rejected(f.dir,'CORRECTION_PENDING',()=>assertCorrectionApproval(f.dir,load(f.dir),'parts-review',{draft_id:'after',at:'2026-12-01T12:00:00Z'}));
});
test.each([['parts','draft'],['draft','parts']] as const)('%s → %s with a changed part closes',(source,target)=>{
  const f=mixedStageOne(source,target,true,false);f.resolve();expect(check(f.dir).refusals).toEqual([]);
});
test('public draft correction closure and Parts replacement refuse at the retired-view cutoff', () => {
  const { dir, afterInventory } = mixedStageOne('draft', 'parts', true, false);
  const parts = ['--parts-file', afterInventory];
  // Only a retired-view capture stamped by this release's writer is held read-only.
  const project = load(dir);
  (project.corrections as JsonObject[])[0]![CORRECTION_VIEW_STAMP] = true;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  testClock.set(legacyViewSince);

  rejected(dir, 'CORRECTION_LEGACY_VIEW_READ_ONLY', () => closePartsCorrection(dir, parts, 'mixed-fix'));
  rejected(dir, 'CORRECTION_LEGACY_VIEW_READ_ONLY', () => recordPartsCorrection(dir, parts, 'current-fix', ['--resolves', 'mixed-fix']));
});

test('an earlier release\'s open draft correction dated after the retired-view instant warns and resolves onto Parts', () => {
  const { dir, afterInventory } = mixedStageOne('draft', 'parts', true, false);
  // The 2.8.0 writer stored the capture without the stamp; move its time past the instant a still-pinned project could reach.
  const project = load(dir);
  const stored = (project.corrections as JsonObject[])[0]!;
  expect(Object.hasOwn(stored, CORRECTION_VIEW_STAMP)).toBe(false);
  stored.at = CORRECTION_LEGACY_VIEW_SINCE;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
  testClock.set(legacyViewSince + 60_000);

  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.filter(w => w.path === 'corrections[0]')).toEqual([expect.objectContaining({ code: 'CORRECTION_OPEN', path: 'corrections[0]' }),
    expect.objectContaining({ code: 'CORRECTION_LEGACY_PENDING', path: 'corrections[0]',
      message: expect.stringContaining('captured by an earlier release') })]);
  expect(nextProject(dir, testClock.now()).refusals.filter(f => /^corrections/.test(String(f.field)))).toEqual([]);

  expect(closePartsCorrection(dir, ['--parts-file', afterInventory], 'mixed-fix').exit).toBe(0);
  expect(load(dir).corrections).toEqual([expect.objectContaining({
    id: 'mixed-fix', on: expect.objectContaining({ kind: 'draft' }), outcome: expect.objectContaining({ kind: 'parts' }),
    closure: expect.objectContaining({ at: testClock.iso() }),
  })]);
  const closed = checkProject(dir);
  expect(closed.refusals).toEqual([]);
  expect(closed.warnings.filter(w => String(w.path).startsWith('corrections'))).toEqual([]);
});

test('an earlier release\'s open draft correction is replaced by a current Parts capture after the retired-view instant', () => {
  const { dir, afterInventory } = mixedStageOne('draft', 'parts', true, false);
  testClock.set(legacyViewSince + 60_000);
  expect(recordPartsCorrection(dir, ['--parts-file', afterInventory], 'current-fix', ['--resolves', 'mixed-fix']).exit).toBe(0);
  const replacement = (load(dir).corrections as JsonObject[]).find(row => row.id === 'current-fix')!;
  expect(replacement).toMatchObject({ resolves: 'mixed-fix', on: { kind: 'parts' }, [CORRECTION_VIEW_STAMP]: true });
  expect(checkProject(dir).refusals).toEqual([]);
});

test('public draft correction can close onto standalone Parts before the retired-view cutoff', () => {
  const { dir, afterInventory } = mixedStageOne('draft', 'parts', true, false);
  testClock.set(legacyViewSince - 1);

  expect(closePartsCorrection(dir, ['--parts-file', afterInventory], 'mixed-fix').exit).toBe(0);
  expect(load(dir).corrections).toEqual([expect.objectContaining({
    id: 'mixed-fix', on: expect.objectContaining({ kind: 'draft' }), outcome: expect.objectContaining({ kind: 'parts' }),
    closure: expect.objectContaining({ at: testClock.iso() }),
  })]);
});
test('draft → draft with identical model and parts refuses closure',()=>{const f=mixedStageOne('draft','draft',false,false);rejected(f.dir,'CORRECTION_OUTCOME',f.resolve);});
test('draft → draft with a different model closes',()=>{const f=mixedStageOne('draft','draft',false,true);f.resolve();expect(check(f.dir).refusals).toEqual([]);});
test('draft → draft with unchanged model but changed parts closes',()=>{const f=mixedStageOne('draft','draft',true,false);f.resolve();expect(check(f.dir).refusals).toEqual([]);});
test('capture is refused on a record whose stage check stopped early',()=>{const f=fixture('parts');const p=load(f.dir);p.stage='no-such-stage';writeFileSync(join(f.dir,'project.json'),JSON.stringify(p));const before=readFileSync(join(f.dir,'project.json'));let caught:unknown;try{recordPartsCorrection(f.dir,f.args);}catch(e){caught=e;}expect(caught).toBeInstanceOf(Refusal);expect((caught as Refusal).code).toBe('STAGE_UNKNOWN');expect(readFileSync(join(f.dir,'project.json'))).toEqual(before);});
