import { shellWord } from './job-acts.ts';
import { inspectCollection } from './pins-check.ts';
import { type NextCollectionReport } from './next-report.ts';
import { memberCommands } from './next-collection.ts';
import { remedyForFinding } from './next-remedies.ts';

export function nextCollection(collectionDirArg: string): NextCollectionReport {
  const { report: checked, hasCurrentMembers } = inspectCollection(collectionDirArg);
  const { members, refusals } = memberCommands(checked.collection_dir, checked.members);
  return {
    kind: 'collection',
    collection_dir: checked.collection_dir,
    stage: checked.stage,
    effective_stage: checked.effective_stage,
    refusals: checked.refusals.map(r => ({
      code: r.code,
      path: r.path,
      message: r.message,
      remedy: remedyForFinding(r.code, r.message),
    })).concat(refusals),
    members,
    ...(hasCurrentMembers ? { moves: [{
      role: 'agent' as const, field: 'versions[].pins', awaits: 'collection pin',
      command: `rig-create collection pin ${shellWord(checked.collection_dir)}`,
      act: 'Run after recording and committing the current member rigs and preparing the collection output.',
    }] } : {}),
  };
}
