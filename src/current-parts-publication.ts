import { declaredPartsFiles, type PartsFile } from '@rig-c/parts/src/parts.ts';
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, type Finding } from './check-context.ts';
import {
  committedPartsPublication, currentPartsPublicationVersion, currentPartsPublications,
  readAcknowledgedPublication, retainedPartsPublications, validPartsDisplay,
  type AcknowledgedPartsDisplay, type AcknowledgedPublication, type PublishedPartsInventory,
} from './job-outbox.ts';
import { publicationIdentifier } from './interview-publication.ts';
import { ownerChatAuthorityFinding } from './owner-chat.ts';
import type { reviewedPartsAct } from './review-act.ts';
import type { JsonObject } from './templates.ts';
import { type FileBinding, currentRecordHash, hex64 } from './current-inventory.ts';
import { PARTS_MANIFEST, currentPartsManifestHash } from './current-assembly.ts';

export const CURRENT_PARTS_PUBLICATION_CHANGED = 'CURRENT_PARTS_PUBLICATION_CHANGED';

export function membershipDiff(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const beforeNames = new Set(before);
  const afterNames = new Set(after);
  return {
    added: after.filter(name => !beforeNames.has(name)).sort(),
    removed: before.filter(name => !afterNames.has(name)).sort(),
  };
}

function partImageName(path: string, role: string): string | undefined {
  const stem = /^parts\/([^/]+)\.png$/.exec(path)?.[1];
  if (stem && role === 'part') return stem;
  if (stem && role === 'alternate') return `alternate:${stem}`;
}

type PartsPublication = Pick<AcknowledgedPublication, 'jobId' | 'publicationId' | 'generation' | 'versionHash'> & { partsDisplay: AcknowledgedPartsDisplay };
export type RetainedPartsComparison = {
  manifestSha: string;
  images: Map<string, string>;
  reviewed?: NonNullable<ReturnType<typeof reviewedPartsAct>>;
  served?: Pick<AcknowledgedPublication, 'jobId' | 'publicationId' | 'generation' | 'partsDisplay'>;
};

export interface RigPartsMembership {
  finding: Finding;
  canPublish: boolean;
  imageEvidenceUnavailable?: true;
  publication?: PartsPublication;
  /** No Parts display or publication exists, so the agent repairs the two records without owner words. */
  agentOnly?: true;
}

export function displayedPartImages(display: PublishedPartsInventory): Map<string, string> | undefined {
  const images = new Map<string, string>();
  for (const image of display.images ?? []) {
    if (image.role !== 'part' && image.role !== 'alternate') continue;
    const name = partImageName(image.path, image.role);
    if (!name || images.has(name)) return;
    images.set(name, image.sha256);
  }
  return images.size ? images : undefined;
}

export function servedPartsComparison(dir: string, consumed: Map<string, string>): RetainedPartsComparison | undefined {
  const receipts = retainedPartsPublications(dir).sort((a, b) => {
    if (a.jobId === b.jobId) return b.generation - a.generation;
    return (b.partsDisplay ? Date.parse(b.partsDisplay.publishedAt ?? b.partsDisplay.observedAt) : 0)
      - (a.partsDisplay ? Date.parse(a.partsDisplay.publishedAt ?? a.partsDisplay.observedAt) : 0);
  });
  let matching: RetainedPartsComparison | undefined;
  for (const served of receipts) {
    const inventory = served.partsDisplay?.parts ?? committedPartsPublication(dir, served, PARTS_MANIFEST)?.inventory;
    if (!inventory || inventory.manifest.path !== PARTS_MANIFEST) continue;
    const images = displayedPartImages(inventory);
    if (!images) continue;
    const comparison = { manifestSha: inventory.manifest.sha256, images, served };
    if (!isDeepStrictEqual(images, consumed)) return comparison;
    matching ??= comparison;
  }
  return matching;
}

export function boundPartImages(manifest: PartsFile, consumedFile: (relative: string) => FileBinding | undefined): Map<string, string> | undefined {
  const images = new Map<string, string>();
  for (const image of declaredPartsFiles(manifest)) {
    if (image.role !== 'part' && image.role !== 'alternate') continue;
    const name = partImageName(image.path, image.role);
    const file = consumedFile(image.path);
    if (!name || !file || images.has(name)) return;
    images.set(name, file.sha256);
  }
  if (images.size) return images;
}

export function partsPublicationTime(receipt: PartsPublication): string {
  return receipt.partsDisplay.publishedAt ?? receipt.partsDisplay.observedAt;
}

function partsPublicationBinding(receipt: PartsPublication): JsonObject {
  const { sourceHash, publishedAt, observedAt, beforePublishAt, parts } = receipt.partsDisplay;
  return { job_id: receipt.jobId, publication_id: receipt.publicationId, source_sha256: sourceHash,
    generation: receipt.generation, version_sha256: receipt.versionHash,
    parts: { enumeratorVersion: parts.enumeratorVersion, manifest: { ...parts.manifest }, images: parts.images.map(image => ({ ...image })) },
    observed_at: observedAt, ...(publishedAt === undefined ? {} : { published_at: publishedAt }),
    ...(beforePublishAt === undefined ? {} : { before_publish_at: beforePublishAt }) };
}

/** Resolve an explicitly selected publication of the current Parts output. */
export function partsPublicationForSignoff(dir: string, project: JsonObject, id: string, saidAt: string): {
  binding: JsonObject;
} | { reason: string } {
  const found = currentPartsPublications(dir, project).filter(receipt => receipt.publicationId === id);
  const receipt = found.length === 1 ? found[0] : undefined;
  if (!receipt?.partsDisplay) return { reason: `publication ${JSON.stringify(id)} lacks a verified current Parts acknowledgment; publish current.parts in Review and use that publication id` };
  const resolved: PartsPublication = { ...receipt, partsDisplay: receipt.partsDisplay };
  const at = partsPublicationTime(resolved);
  if (!(Date.parse(saidAt) >= Date.parse(at))) {
    const clock = resolved.partsDisplay.publishedAt === undefined ? 'verified Review acknowledgment observed at' : 'Review publication at';
    return { reason: `the owner words at ${saidAt} predate the ${clock} ${at}; relay the owner's words spoken at or after that time` };
  }
  return { binding: partsPublicationBinding(resolved) };
}

function partsSignoffTarget(signoff: JsonObject, now?: number): JsonObject | undefined {
  const target = signoff.target;
  if (signoff.stage === 'parts-review' && signoff.checkpoint === null && signoff.draft_id === undefined
    && signoff.evidence === undefined && isObject(target) && target.subject === 'current.parts'
    && Object.keys(target).length === 3 && hex64(target.record_sha256) && hex64(target.files_sha256)
    && !ownerChatAuthorityFinding(signoff, 'signoffs.parts-review', signoff.verbatim)
    && (now === undefined || Date.parse(String(signoff.at)) <= now)) return target;
}

function partsSignoffMatches(target: JsonObject, node: JsonObject): boolean {
  return target.files_sha256 === node.files_sha256 && target.record_sha256 === currentRecordHash(node);
}

export function publicationRelayed(project: JsonObject, node: JsonObject, receipt: PartsPublication, now?: number): boolean {
  const binding = partsPublicationBinding(receipt);
  const threshold = Date.parse(partsPublicationTime(receipt));
  return asArray(project.signoffs).filter(isObject).some(signoff => {
    const target = partsSignoffTarget(signoff, now);
    return target !== undefined && partsSignoffMatches(target, node) && isDeepStrictEqual(signoff.parts_publication, binding)
      && Date.parse(String(signoff.said_at)) >= threshold;
  });
}

/** The signoff writer retains the verified receipt fields so a clone can read
 * owner authority after the private outbox is gone. */
function retainedSignoffPublication(signoff: JsonObject): PartsPublication | undefined {
  const binding = signoff.parts_publication;
  if (!isObject(binding) || !publicationIdentifier(binding.job_id) || !publicationIdentifier(binding.publication_id)
    || !Number.isSafeInteger(binding.generation) || Number(binding.generation) < 0 || !hex64(binding.version_sha256)) return;
  const display = { sourceHash: binding.source_sha256, parts: binding.parts, observedAt: binding.observed_at,
    publishedAt: binding.published_at, beforePublishAt: binding.before_publish_at };
  if (!validPartsDisplay(display)) return;
  const receipt: PartsPublication = { jobId: binding.job_id, publicationId: binding.publication_id,
    generation: Number(binding.generation), versionHash: binding.version_sha256, partsDisplay: display };
  if (isDeepStrictEqual(binding, partsPublicationBinding(receipt))
    && Date.parse(String(signoff.said_at)) >= Date.parse(partsPublicationTime(receipt))) return receipt;
}

function relayedPartsPublications(project: JsonObject, node: JsonObject, now: number | undefined): PartsPublication[] {
  const version = currentPartsPublicationVersion(project);
  return asArray(project.signoffs).filter(isObject).flatMap(signoff => {
    const target = partsSignoffTarget(signoff, now);
    if (!target || !partsSignoffMatches(target, node)) return [];
    const receipt = retainedSignoffPublication(signoff);
    return receipt && receipt.versionHash === version ? [receipt] : [];
  });
}

function laterPartsPublication(receipt: PartsPublication, previous: PartsPublication): boolean {
  if (receipt.jobId === previous.jobId) return receipt.generation > previous.generation;
  const freshAt = receipt.partsDisplay.publishedAt ?? receipt.partsDisplay.beforePublishAt;
  return Date.parse(freshAt ?? '') >= Date.parse(partsPublicationTime(previous));
}

export function currentPartsPublicationFinding(
  dir: string, project: JsonObject, parts: JsonObject,
  assembledPartComparison: (dir: string, project: JsonObject, binding: FileBinding) => RetainedPartsComparison | undefined,
  now?: number,
): Finding | undefined {
  if (parts.adopted !== undefined) return;
  const recordedAt = Date.parse(String(parts.at));
  type PartsAcknowledgment = AcknowledgedPublication & { partsDisplay: AcknowledgedPartsDisplay };
  let receipts: PartsAcknowledgment[] | undefined;
  const acknowledgments = (): PartsAcknowledgment[] => receipts ??= retainedPartsPublications(dir).flatMap(receipt =>
    receipt.partsDisplay ? [{ ...receipt, partsDisplay: receipt.partsDisplay }] : []);
  let prior: PartsPublication | undefined;
  for (const signoff of asArray(project.signoffs).filter(isObject)) {
    if (!(Date.parse(String(signoff.at)) < recordedAt)) continue;
    const target = partsSignoffTarget(signoff, now);
    if (!target || partsSignoffMatches(target, parts)) continue;
    const explicit = retainedSignoffPublication(signoff);
    if (explicit) {
      if (explicit.partsDisplay.parts.manifest.path === PARTS_MANIFEST && displayedPartImages(explicit.partsDisplay.parts)
        && (!prior || laterPartsPublication(explicit, prior))) prior = explicit;
    } else if (!prior && signoff.parts_publication === undefined) {
      // A standalone relay can establish the original display only. Resolve its
      // node from the acknowledgment's publication commit, never from today's files.
      const saidAt = Date.parse(String(signoff.said_at));
      prior = acknowledgments().find(receipt => {
        const display = receipt.partsDisplay.parts;
        const images = displayedPartImages(display);
        if (!images || display.manifest.path !== PARTS_MANIFEST || !(Date.parse(partsPublicationTime(receipt)) <= saidAt)) return false;
        const committed = committedPartsPublication(dir, receipt, PARTS_MANIFEST);
        return committed !== undefined && partsSignoffMatches(target, committed.node)
          && Date.parse(String(committed.node.at)) <= saidAt && isDeepStrictEqual(committed.inventory.manifest, display.manifest)
          && isDeepStrictEqual(displayedPartImages(committed.inventory), images);
      });
    }
  }
  const baseline = prior;
  if (!baseline) return;
  const manifestSha = currentPartsManifestHash(parts);
  const current = manifestSha && assembledPartComparison(dir, project, { path: PARTS_MANIFEST, sha256: manifestSha });
  const previous = displayedPartImages(baseline.partsDisplay.parts);
  if (!current || !previous || isDeepStrictEqual(previous, current.images)) return;

  const version = currentPartsPublicationVersion(project);
  const matches = (receipt: PartsPublication): boolean => {
    const display = receipt.partsDisplay.parts;
    return receipt.versionHash === version && laterPartsPublication(receipt, baseline)
      && isDeepStrictEqual(display.manifest, { path: PARTS_MANIFEST, sha256: current.manifestSha })
      && isDeepStrictEqual(displayedPartImages(display), current.images);
  };
  if (relayedPartsPublications(project, parts, now).some(matches)) return;
  const publication = acknowledgments().find(matches);
  const guidance = publication ? partsPublicationRelayRemedy(publication)
    : "Publish the changed set with rig-create job open --current parts, run rig-create structure-snapshot, then relay the owner's fresh words with rig-create signoff parts-review --parts-publication <id>.";
  const { added, removed } = membershipDiff([...previous.keys()], [...current.images.keys()]);
  const changed = [...previous].flatMap(([name, digest]) => current.images.has(name) && current.images.get(name) !== digest ? [name] : []).sort();
  return { code: CURRENT_PARTS_PUBLICATION_CHANGED, path: 'current.parts',
    message: `current.parts: Part images differ from the signed Parts publication ${baseline.publicationId}. Added (${added.length}): ${JSON.stringify(added)}. Removed (${removed.length}): ${JSON.stringify(removed)}. Changed pixels (${changed.length}): ${JSON.stringify(changed)}. ${guidance}` };
}

export function laterPartsDisplayCoversRig(
  dir: string, project: JsonObject, parts: JsonObject, prior: RetainedPartsComparison,
  assembled: FileBinding, built: FileBinding, consumed: Map<string, string>, now?: number,
): PartsPublication[] {
  if (built.sha256 !== assembled.sha256) return [];
  const { reviewed, served } = prior;
  let previous: AcknowledgedPublication | null = null;
  try { if (reviewed) previous = readAcknowledgedPublication(dir, reviewed.jobId, reviewed.publicationId); }
  catch { /* A malformed acknowledgment cannot establish generation order. */ }
  const available = [...currentPartsPublications(dir, project), ...relayedPartsPublications(project, parts, now)];
  return available.flatMap(receipt => {
    const display = receipt.partsDisplay;
    if (!display || receipt.publicationId === reviewed?.publicationId || !isDeepStrictEqual(display.parts.manifest, assembled)
      || !isDeepStrictEqual(displayedPartImages(display.parts), consumed)) return [];
    const publication: PartsPublication = { ...receipt, partsDisplay: display };
    // Generations order one job. Across jobs, require a fresh publication.
    // A legacy acknowledgment can recover its display from the publication
    // commit, but carries no clock that can order it against the new display.
    const freshAt = Date.parse(display.publishedAt ?? display.beforePublishAt ?? '');
    const later = reviewed
      ? freshAt >= Date.parse(reviewed.at) && (receipt.jobId !== reviewed.jobId || !previous || receipt.generation > previous.generation)
      : !served || (receipt.jobId === served.jobId ? receipt.generation > served.generation
        : Number.isFinite(freshAt) && (!served.partsDisplay || freshAt >= Date.parse(served.partsDisplay.publishedAt ?? served.partsDisplay.observedAt)));
    return later ? [publication] : [];
  }).sort((a, b) => Date.parse(partsPublicationTime(b)) - Date.parse(partsPublicationTime(a)));
}

export function partsPublicationRelayRemedy(publication: PartsPublication): string {
  return `Review acknowledged publication ${publication.publicationId}. Run rig-create structure-snapshot, then relay the owner's words with rig-create signoff parts-review --parts-publication ${publication.publicationId}. Use words spoken at or after ${partsPublicationTime(publication)}.`;
}
