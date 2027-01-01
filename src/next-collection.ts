import { join } from 'node:path';
import { liveCurrentMemberProblem } from './collection-member-path.ts';
import { shellWord } from './shell-word.ts';
import type { NextCollectionMember, NextCollectionRefusal } from './next-report.ts';

// A verified historical pin can outlive a safe path to the live project.
export function memberCommands(root: string, names: readonly string[]) {
  const refusals: NextCollectionRefusal[] = [];
  const members = names.flatMap((name): NextCollectionMember[] => {
    const problem = liveCurrentMemberProblem(root, { name, registeredPath: `members/${name}/project.json` });
    if (problem) {
      const path = `members[${name}]`;
      const remedy = 'Use a single folder name and restore members/<name>/project.json without symbolic links.';
      refusals.push({ code: 'MEMBER_MALFORMED', path, message: `${path}: ${problem}. ${remedy}`, remedy });
      return [];
    }
    return [{ name, command: `rig-create next ${shellWord(join(root, 'members', name))}` }];
  });
  return { members, refusals };
}
