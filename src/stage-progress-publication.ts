import { hasValidGeneratorProvenance } from './generator-provenance.ts';
import { isDirectionPublicationCitation, type DirectionPublicationCitation } from './job-outbox-direction.ts';
import type { ProgressFinding } from './stage-progress-history.ts';
import type { JsonObject } from './templates.ts';

export const ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED = 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED';

export function checkAcceptedDirectionPublication(
  ctx: { project: JsonObject; refusals: ProgressFinding[]; warnings: ProgressFinding[] },
  move: JsonObject | undefined, forwardWrite: boolean, verified: (citation: DirectionPublicationCitation) => boolean,
): void {
  const citation = move?.direction_publication;
  if (isDirectionPublicationCitation(citation)) {
    if (citation.seeded === true && !hasValidGeneratorProvenance(ctx.project)) {
      const path = 'generator_provenance';
      ctx.refusals.unshift({ code: 'ADVANCE_ACCEPTED_SEEDED_PUBLICATION_REFUSED', path,
        message: `${path}: a seeded direction receipt requires the worked example’s generator provenance bound to its registered painting. Publish current direction with a live Review job, or regenerate the worked example.` });
      return;
    }
    if (verified(citation)) return;
  }
  const path = 'current.direction';
  // A stamped acceptance names the direction it accepted. Any other recorded direction, including one
  // recorded after acceptance, is not accepted until it is published and accepted again.
  const stale = !forwardWrite && isDirectionPublicationCitation(citation);
  const refused = forwardWrite || citation !== undefined;
  const finding = { code: ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED, path,
    message: stale
      ? `${path}: the recorded direction is not the direction this acceptance's Review publication names, so the acceptance does not cover it. Publish it with rig-create job open --current direction, then run rig-create advance accepted.`
      : refused
        ? `${path}: acceptance needs a verified Review acknowledgment of the exact recorded direction in the writer-bound job. Run rig-create job open --current direction, then rig-create advance accepted.`
        // An earlier release accepted without recording a publication; nothing is wrong with the project.
        : `${path}: the acceptance was written by an earlier release, which did not record a publication of the direction. The acceptance stands; publishing the direction with rig-create job open --current direction and running rig-create advance accepted again binds one.` };
  if (refused) ctx.refusals.push(finding);
  else ctx.warnings.push(finding);
}
