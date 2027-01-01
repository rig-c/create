import { asArray, isObject } from './review-versions.ts';
import type { ProgressFinding } from './stage-progress-history.ts';
import type { JsonObject } from './templates.ts';

/** Dates the post authoring requirement on a post → direction-review move by the advance's own `at`. */
export const DIRECTION_REVIEW_ADVANCE_SINCE = '2026-11-18T00:00:00Z';

export interface DirectionReviewPostState {
  readonly ready: boolean;
  readonly latestPost: JsonObject | undefined;
  readonly postN: number | null;
  readonly nextPostN: number;
  readonly composed: boolean;
  readonly currentScene: JsonObject | undefined;
  readonly missingScene: boolean;
  readonly missing: string[];
}

export function numberedPostState(
  project: JsonObject, latestPost: JsonObject | undefined, nextPostN: number,
  composed: boolean, currentScene: JsonObject | undefined, sceneSince: string,
): DirectionReviewPostState {
  const postN = typeof latestPost?.n === 'number' ? latestPost.n : null;
  const contract = isObject(project.direction_contract) ? project.direction_contract : null;
  const explicit = latestPost !== undefined && isObject(latestPost.provenance) && latestPost.provenance.direction !== undefined;
  const grandfathered = latestPost !== undefined && (
    Boolean(contract && asArray(contract.grandfathered_posts).includes(latestPost.n as number))
    || (!explicit && !contract && Date.parse(String(latestPost.at)) < Date.parse(sceneSince))
  );
  const missingScene = !composed && !grandfathered && currentScene === undefined;
  const missing: string[] = [];
  if (!grandfathered && !isObject(project.direction_contract)) missing.push('direction_contract');
  if (missingScene) missing.push('scenes[n=1]');
  if (postN === null) missing.push(`versions[n=${nextPostN}]`);
  return {
    ready: missing.length === 0,
    latestPost,
    postN,
    nextPostN,
    composed,
    currentScene,
    missingScene,
    missing,
  };
}

export function checkDirectionMove(
  ctx: { project: JsonObject; refusals: ProgressFinding[]; warnings: ProgressFinding[] },
  forwardWrite: boolean, currentOrder: string, postAt: (at: number, historical: boolean) => DirectionReviewPostState,
): void {
  const advances = asArray(ctx.project.advances);
  let moveIndex = -1;
  for (let i = advances.length - 1; i >= 0; i--) {
    const entry = advances[i];
    if (isObject(entry) && entry.order !== currentOrder && entry.from_stage === 'post' && entry.stage === 'direction-review') {
      moveIndex = i;
      break;
    }
  }
  const latest = advances.at(-1);
  if (moveIndex < 0 && (!forwardWrite || (isObject(latest) && latest.order === currentOrder))) return;
  const path = moveIndex >= 0 ? `advances[${moveIndex}]` : 'stage';
  const entry = moveIndex >= 0 ? (advances[moveIndex] as JsonObject) : undefined;
  const atMove = forwardWrite && moveIndex === advances.length - 1;
  const since = Date.parse(DIRECTION_REVIEW_ADVANCE_SINCE);
  const movedAt = entry === undefined ? NaN : Date.parse(String(entry.at));
  const state = postAt(Number.isFinite(movedAt) ? movedAt : Infinity, !atMove);
  if (state.ready) return;
  const missing = state.missing.join(', ');
  const remedy = 'restore the original evidence; for current work, build and record a direction with rig-create record direction before rig-create advance accepted';
  if (atMove || !(movedAt < since)) {
    ctx.refusals.push({
      code: 'DIRECTION_REVIEW_POST_MISSING',
      path,
      message: `${path}: post → direction-review needs ${missing}; ${remedy}`,
    });
  } else {
    ctx.warnings.push({
      code: 'DIRECTION_REVIEW_POST_MISSING',
      path,
      message: `${path}: the post → direction-review move predates ${DIRECTION_REVIEW_ADVANCE_SINCE} and lacks ${missing}; preserve the historical move or ${remedy}`,
    });
  }
}
