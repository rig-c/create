import { isDeepStrictEqual } from 'node:util';
import type { JsonObject } from './templates.ts';

type RetainedPartsComparison = import('./current-parts-publication.ts').RetainedPartsComparison;
type DisplayReaders = Pick<typeof import('./current-parts-publication.ts'), 'displayedPartImages' | 'servedPartsComparison'>
  & Pick<typeof import('./review-act.ts'), 'reviewedPartsAct'>;

export function priorPartsDisplay(
  dir: string, project: JsonObject, manifest: string, consumed: Map<string, string>, prior: RetainedPartsComparison | undefined,
  { displayedPartImages, servedPartsComparison, reviewedPartsAct }: DisplayReaders,
): RetainedPartsComparison | undefined {
  // A comment on the matching new display does not replace the relayed words.
  if (prior?.reviewed && isDeepStrictEqual(prior.images, consumed)) {
    const earlier = reviewedPartsAct(project, manifest, act => {
      const images = act.source.parts && displayedPartImages(act.source.parts);
      return !!images && !isDeepStrictEqual(images, consumed);
    });
    const earlierParts = earlier?.source.parts;
    const earlierImages = earlierParts && displayedPartImages(earlierParts);
    if (earlier && earlierParts && earlierImages) {
      prior = { reviewed: earlier, images: earlierImages, manifestSha: earlierParts.manifest.sha256 };
    }
  }
  if (!prior?.reviewed || isDeepStrictEqual(prior.images, consumed)) {
    const served = servedPartsComparison(dir, consumed);
    if (served && (!prior || !isDeepStrictEqual(served.images, consumed))) prior = served;
  }
  return prior;
}

export function comparePartImages(
  prior: RetainedPartsComparison, consumed: Map<string, string>, builtSha: string,
  membershipDiff: typeof import('./current-parts-publication.ts').membershipDiff,
) {
  const { reviewed, served, images: shown, manifestSha } = prior;
  const { added, removed } = membershipDiff([...shown.keys()], [...consumed.keys()]);
  const changed = [...shown].flatMap(([name, digest]) => consumed.has(name) && consumed.get(name) !== digest ? [name] : []).sort();
  const reference = reviewed ? 'the older retained Parts display'
    : served ? `the retained Parts publication ${served.publicationId}` : 'the recorded current Parts assembly';
  const hashes = `${reviewed ? 'the owner saw' : `${reference} binds`} Parts manifest ${manifestSha} and the recorded rig consumed ${builtSha}.`;
  const count = reviewed ? `Reviewed ${shown.size} parts` : served ? `Published ${shown.size} parts` : `Recorded current Parts has ${shown.size} parts`;
  const changes = added.length || removed.length || changed.length
    ? `Added (${added.length}): ${JSON.stringify(added)}. Removed (${removed.length}): ${JSON.stringify(removed)}. Changed pixels (${changed.length}): ${JSON.stringify(changed)}.`
    : undefined;
  return { reference, hashes, count, changes };
}

export const RIG_PARTS_MEMBERSHIP_AGENT_REMEDY = 'No Parts publication exists, so the agent repairs this without owner words: record the Parts the rig was built from with rig-create record parts, or rebuild the rig from the recorded Parts and record it with rig-create record rig.';

export const RIG_PARTS_MEMBERSHIP_REMEDY = "To keep the earlier Parts, rebuild from that set. To use changed Parts, verify the rig's bound images, record matching Parts, publish with rig-create job open --current parts, run rig-create structure-snapshot, then relay the owner's words with rig-create signoff parts-review --parts-publication before recording or advancing.";
