import { syntheticReviewRunner } from '../tests/review-read-fixture.ts';
import { generatorArgs } from './generator-args.ts';
/** Consumer writer fixtures. Applied-and-checked is synthetic shape-only, never producer-gate proof. */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { correctionCommand } from '../src/correction-writers.ts';
import { HISTORICAL_STAGE_VALUES } from '../src/stages.ts';
import { correctionFixture } from '../tests/correction-fixture.ts';
import { testClock } from '../tests/clock.ts';

export function generateCorrectionFixture(dir:string): Record<string,Buffer> {
  if(existsSync(dir))throw Error('generation requires a fresh directory');
  const result:Record<string,Buffer>={};
  for(const kind of ['post','rig','parts'] as const){
    // The fixture helper moves the suite clock to its setup instant; give the caller's back.
    const callerClock=testClock.now();const root=join(dir,kind);const f=correctionFixture(root,kind);testClock.set(callerClock);
    // These correction records still use the historical review stages.
    f.project.stage_values = [...HISTORICAL_STAGE_VALUES];
    writeFileSync(join(root, 'project.json'), `${JSON.stringify(f.project, null, 2)}\n`);
    correctionCommand(['record',root,'--id','response','--path',kind==='rig'?'made':'described','--stage',kind==='post'?'direction-review':kind==='rig'?'rig-review':'parts-review','--by',kind==='rig'?'user':'reviewer',...f.args,...(kind==='rig'?['--feedback-file','evidence/feedback.json','--item','synthetic-apply']:['--verbatim-file',join(root,'words.txt')])], Date.parse('2026-11-04T09:10:00Z'),syntheticReviewRunner);
    correctionCommand(['resolve','response',root,...f.outcome,'--by','agent','--reasoning-file',join(root,'reasoning.txt')], Date.parse('2026-11-04T10:00:00Z'));
    const collect=(path:string,prefix:string):void=>{for(const name of readdirSync(path,{withFileTypes:true})){const key=`${prefix}/${name.name}`;if(name.isDirectory())collect(join(path,name.name),key);else result[key]=readFileSync(join(path,name.name));}};
    collect(root,kind);
  }
  return result;
}
function reconcileReviewReads(root: string, files: Record<string, Buffer>, check: boolean, directory: string): void {
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      reconcileReviewReads(root, files, check, path);
    } else if (!Object.hasOwn(files, path)) {
      if (check) throw Error(`${path}: unexpected file in correction fixture`);
      unlinkSync(join(root, path));
    }
  }
}

if (import.meta.main) {
  const { destination, check } = generatorArgs(import.meta.file, 'usage: generate-correction-fixture.ts <fresh directory> [--check]');
  const files = generateCorrectionFixture(resolve(destination));
  const root = join(import.meta.dir, '../tests/fixtures/correction-api-path');
  for (const [path, bytes] of Object.entries(files)) {
    const file = join(root, path);
    if (check) {
      if (!readFileSync(file).equals(bytes)) throw Error(`${path}: correction fixture differs`);
    } else {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
  }
  reconcileReviewReads(root, files, check, 'rig/evidence/review-reads');
  console.log('correction consumer records reproduce through writers; checked fixture is synthetic shape-only');
}
