import { RIG_PARTS_MEMBERSHIP_CHANGED, type RigPartsMembership } from './current.ts';
import { isProjectStage, PAUSED_STAGE, STAGE_VALUES } from './stages.ts';
import { type NextMove, type NextReport } from './next-report.ts';
import { type NextProjectState } from './next-project-state.ts';
import type { JsonObject } from './templates.ts';

interface MembershipMoveReaders {
  currentOpenCommand(dir: string, kind: 'parts'): string;
  currentPartsSnapshotMove(dir: string, project: JsonObject, now: number): NextMove | undefined;
  partsPublicationMoves(dir: string, membership: RigPartsMembership, snapshot?: NextMove): NextMove[];
  rigPartsMembershipMoves(dir: string, project: JsonObject, report: NextProjectState['report'], now: number,
    flattenedPainting?: string, agentOnly?: boolean): NextMove[];
}

export function withPartsMembership(state: NextProjectState, result: NextReport, stagedRig: string,
  stagedMembership: RigPartsMembership | undefined, partsMembership: RigPartsMembership | undefined,
  flattenedPainting: string | undefined, readers: MembershipMoveReaders): NextReport {
  const { currentOpenCommand, currentPartsSnapshotMove, partsPublicationMoves, rigPartsMembershipMoves } = readers;
  const { dir, project, report, now, currentPath, projectStage, stale } = state;
  const pendingMembership = stagedMembership ?? partsMembership;
  if (result.stage !== PAUSED_STAGE && pendingMembership) {
    const snapshot = currentPath && pendingMembership.publication !== undefined && !pendingMembership.agentOnly && !stale('parts')
      ? currentPartsSnapshotMove(dir, project, now) : undefined;
    // Without any Parts publication the two records disagree only with each other: no publish or relay move.
    const actions = pendingMembership.agentOnly ? [] : partsPublicationMoves(dir, pendingMembership, snapshot);
    const repairs = pendingMembership.canPublish && !pendingMembership.agentOnly ? []
      : rigPartsMembershipMoves(dir, project, report, now, flattenedPainting, pendingMembership.agentOnly);
    const commands = new Set([...actions, ...repairs].flatMap(move => move.command ?? []));
    // The publication action owns this command even when its evidence is pending.
    commands.add(currentOpenCommand(dir, 'parts'));
    const removed = new Set<string>();
    const ordinaryMoves = result.moves.filter(move => move.field !== snapshot?.field && !commands.has(move.command ?? ''));
    const moves = [...actions, ...repairs, ...ordinaryMoves].filter(move => {
      if (!move.command) return true;
      const stagedRecord = stagedMembership && move.command.startsWith('rig-create record rig ')
        && move.command.includes(` --from ${stagedRig} `);
      const target = partsMembership && /^rig-create advance (\S+) /.exec(move.command)?.[1];
      const forward = target !== PAUSED_STAGE && isProjectStage(target) && STAGE_VALUES.indexOf(target) > STAGE_VALUES.indexOf(projectStage);
      if (!stagedRecord && !forward) return true;
      removed.add(move.awaits);
      return false;
    });
    const awaits = result.awaits.filter(target => !removed.has(target) || moves.some(move => move.awaits === target));
    result = { ...result, moves, awaits };
    if (stagedMembership && ![...result.refusals, ...(result.warnings ?? [])].some(finding => finding.message === stagedMembership.finding.message)) {
      const finding = { ...stagedMembership.finding, path: stagedRig,
        message: stagedMembership.finding.message.replace(/^current\.rig:/, `${stagedRig}:`).replace('the recorded rig consumed', 'the staged rig consumed') };
      result = { ...result, warnings: [...(result.warnings ?? []), finding] };
    }
  } else if (result.stage !== PAUSED_STAGE && [...report.warnings, ...report.refusals].some(finding => finding.code === RIG_PARTS_MEMBERSHIP_CHANGED)) {
    const remedies = rigPartsMembershipMoves(dir, project, report, now, flattenedPainting);
    const commands = new Set(remedies.flatMap(move => move.command ?? []));
    result = { ...result, moves: [...remedies, ...result.moves.filter(move => !commands.has(move.command ?? ''))] };
  }
  return result;
}
