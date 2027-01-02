import { join } from 'node:path';
import { isObject, type CheckReport } from './check-context.ts';
import { spawnCommandSync } from './git-spawn.ts';
import { jobRuntimeExecArgv } from './job-writer.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

type UpgradeCheck = CheckReport & { waypoint_configs: Record<string, string[]> | null };
const PARTS_IN_QUESTION_SET = /@rig-c\/parts \d+\.\d+\.\d+/;
/** The question set moves with the parts it names; a string naming no parts version is left for the warning. */
export function questionSetMove(project: JsonObject, parts: string): { from: string; to: string } | null {
  const from = isObject(project.interview) ? project.interview.question_set : undefined;
  if (typeof from !== 'string') return null;
  const to = from.replace(PARTS_IN_QUESTION_SET, `@rig-c/parts ${parts}`);
  return to === from ? null : { from, to };
}
/** Record waypoints whose config[] is not the set the installed parts places there, matched as the check matches them. */
export function waypointConfigMoves(project: JsonObject, placed: Record<string, string[]> | null): { index: number; id: string; from: string[]; to: string[] }[] {
  const waypoints = isObject(project.interview) && Array.isArray(project.interview.waypoints) ? project.interview.waypoints : [];
  return Object.entries(placed ?? {}).flatMap(([id, to]) => {
    const index = waypoints.findIndex(w => isObject(w) && w.id === id);
    if (index < 0) return [];
    const raw = (waypoints[index] as JsonObject).config;
    const from = (Array.isArray(raw) ? raw : []).filter((c): c is string => typeof c === 'string');
    return [...from].sort().join(',') === [...to].sort().join(',') ? [] : [{ index, id, from, to }];
  });
}
export function checked(dir: string, project: JsonObject, now: number, installDir?: string): UpgradeCheck {
  const child = spawnCommandSync([process.execPath, ...jobRuntimeExecArgv(), join(import.meta.dir, 'packages-upgrade-check.ts')], { stdin: Buffer.from(JSON.stringify({ dir, project, now, installDir })) });
  if (child.exitCode !== 0) refuse('PACKAGE_UPGRADE_CHECK_FAILED', 'project.json: check process failed; restore the installed packages and retry packages upgrade');
  return JSON.parse(child.stdout.toString()) as UpgradeCheck;
}

export function assertNoAddedRefusals(before: CheckReport, after: CheckReport, subjectLabel: string): void {
  const counts = new Map<string, number>();
  const key = (finding: CheckReport['refusals'][number]) => JSON.stringify(finding);
  for (const finding of before.refusals) counts.set(key(finding), (counts.get(key(finding)) ?? 0) + 1);
  for (const finding of after.refusals) {
    const count = counts.get(key(finding)) ?? 0;
    if (!count) refuse('PACKAGE_UPGRADE_REFUSAL', `project.json: ${finding.code} at ${finding.path} changed after upgrading ${subjectLabel}; keep the original pins and resolve this finding before retrying (${finding.message})`);
    counts.set(key(finding), count - 1);
  }
}
