import { collectReopens, liveSignoff } from './reopen.ts';
import { RIG_REVIEW } from './stages.ts';
import type { JsonObject } from './templates.ts';
import { parseVersions, type ReviewCtx, type Versions } from './review-versions.ts';

export { acceptedReviewVerdict, humanReviewVerdicts, latestAccepted, type Acceptance, type PostVersion, type ReviewCtx, type RigVersion, type Still, type Versions } from './review-versions.ts';
export type { Handoff } from './review-handoff.ts';

/**
 * The two reviews and the hand-off between them (rig-c/create#8,
 * docs/PROJECT.md § Stages, § The rig review,
 * § The hand-off to post-production).
 *
 * On the current path, handoff reads the recorded current.rig after the
 * project advances past rig-review.
 *
 * The numbered path binds post work to the rig version its verdict accepts.
 * What is recorded where:
 *
 * - **Which rig version was accepted** is the human `accepted` verdict with
 *   `review: "rig-review"` on that `versions[]` entry (kind `rig`). The
 *   `{ stage: "rig-review" }` sign-off moves the stage; the verdict names the
 *   version. Both are written in the same turn.
 * - **Historical still evidence** is a `kind: "still"` entry in that
 *   version's `evidence[]`: `path`, `sha256`, `camera: "fixed"`, `frame`.
 * - **Which rig the post work is on** is a post version's `rig_version`, and
 *   `rig-create handoff` is what post tooling asks before it runs.
 *
 * `checkReviews` runs inside `interview --check`; handoff lives in `review-handoff.ts`.
 * Both read the record only: nothing is rendered or signed here.
 */
export function readVersions(project: JsonObject): Versions {
  const reopens = collectReopens(project, []);
  return parseVersions(project, RIG_REVIEW, (stage, at) => liveSignoff(reopens, stage, at));
}

// ------------------------------------------------------- interview --check

/** Append structural findings for version records and historical still evidence. */
export function checkReviews(ctx: ReviewCtx): void {
  const versions = readVersions(ctx.project);
  const push = (code: string, path: string, message: string): void => {
    ctx.refusals.push({ code, path, message });
  };
  for (const m of versions.malformed) push('VERSION_MALFORMED', m.path, `${m.path}: ${m.why}`);

  for (const rig of versions.rigs) {
    for (const m of rig.malformedStills) {
      const path = `${rig.path}.evidence[${m.index}]`;
      push('STILL_MALFORMED', path, `${path}: a still-frame record is { kind: "still", path, sha256, camera: "fixed", frame }; ${m.why}`);
    }
  }
}
