import { asArray, isObject } from './check-context.ts';
import { SIGNOFF_TARGET_KINDS } from './review-act.ts';
import type { Versions } from './review-versions.ts';
import type { JsonObject } from './templates.ts';

export function numberedReviewKind(stage: string): 'rig' | 'post' | undefined {
  return Object.hasOwn(SIGNOFF_TARGET_KINDS, stage) ? SIGNOFF_TARGET_KINDS[stage] : undefined;
}

export function signoffAt(project: JsonObject, path: string): JsonObject | undefined {
  const match = /^signoffs\[(\d+)\]$/.exec(path);
  const signoff = match ? asArray(project.signoffs)[Number(match[1])] : undefined;
  return isObject(signoff) ? signoff : undefined;
}

export function historicalApprovals(parsedVersions: Versions) {
  const isHistoryVersion = (n: number, kind?: 'rig' | 'post'): boolean => {
    const pool = kind === 'rig' ? parsedVersions.rigs : kind === 'post' ? parsedVersions.posts
      : [...parsedVersions.rigs, ...parsedVersions.posts];
    const matches = pool.filter(version => version.n === n);
    return matches.length > 0 && matches.every(version => !version.live);
  };
  const hasHistorySignoffTarget = (targetStage: string, signoffEntry: JsonObject | undefined): boolean => {
    const kind = numberedReviewKind(targetStage);
    if (kind === undefined) return false;
    const targetVersion = isObject(signoffEntry?.target) && typeof signoffEntry.target.version === 'number'
      ? signoffEntry.target.version
      : undefined;
    if (targetVersion !== undefined) return isHistoryVersion(targetVersion, kind);
    const pool = kind === 'rig' ? parsedVersions.rigs : parsedVersions.posts;
    const signedAt = Date.parse(String(signoffEntry?.at ?? ''));
    const candidates = Number.isFinite(signedAt)
      ? pool.filter(v => Date.parse(String(v.at ?? '')) <= signedAt)
      : pool;
    return candidates.length > 0 && candidates.every(v => !v.live);
  };
  return { isHistoryVersion, hasHistorySignoffTarget };
}
