import { posix } from 'node:path';
import { realpathSync } from './check-reads.ts';
import { publicationFile } from './job-publication-files.ts';
import { failPartsReceipt as fail, isPartsObject as object, isPartsSha256 as sha } from './parts-verdict-cli.ts';
import { comparePartsVerdictBindings, type FileBinding } from './parts-verdict.ts';
import { decodeRecordObject } from './record-json.ts';
import { Refusal } from './refusal.ts';
import type { JsonObject } from './templates.ts';

function partsBindingMismatch(draftId: string, verdictOnly: number, draftOnly: number): never {
  return fail('PARTS_VERDICT_DRAFT_MISMATCH', `CLI source hashes do not match draft ${draftId}: ${verdictOnly} unbound source file(s), ${draftOnly} missing part file(s)`);
}

/** Compare only recorded hashes. Output paths remain in Review's own frame. */
export function checkPartsReadDraft(
  root: string,
  project: JsonObject,
  verdict: JsonObject,
  draftId: string,
  options: { requireAvailable?: boolean; retainedManifest?: Buffer },
  jobHash: (bytes: Buffer) => string,
  draftFileUnavailable: (dir: string, path: string, root: string) => boolean,
): void {
  const drafts = Array.isArray(project.drafts) ? project.drafts.filter(d => object(d) && d.id === draftId) : [];
  const draft = drafts[0];
  if (drafts.length !== 1 || !object(draft) || !object(draft.parts) || !Array.isArray(draft.parts.files)
    || !draft.parts.files.length || !Array.from(draft.parts.files).every(file => object(file) && typeof file.path === 'string' && sha(file.sha256))
    || new Set((draft.parts.files as FileBinding[]).map(file => file.path)).size !== draft.parts.files.length) {
    return fail('PARTS_VERDICT_RECEIPT_INVALID', `draft ${draftId} needs unique recorded parts file hashes`);
  }
  const parts = draft.parts;
  const recorded = parts.files as FileBinding[];
  const manifest = recorded.find(file => file.path === `${parts.path}/parts.json`);
  if (!manifest) return fail('PARTS_VERDICT_RECEIPT_INVALID', `draft ${draftId} has no bound parts.json`);
  const reviewed = ((verdict.source as JsonObject).files as JsonObject[]).map((file, index) => ({ path: `source.files[${index}]`, sha256: String(file.sha256) }));
  const outputs = Array.isArray(draft.files) ? draft.files as FileBinding[] : [];
  const manifestUnavailable = draftFileUnavailable(root, manifest.path, `derived/drafts/${draftId}`);
  if (manifestUnavailable && (options.requireAvailable !== false || options.retainedManifest === undefined)) {
    if (options.requireAvailable === false && reviewed.some(file => file.sha256 === manifest.sha256)) {
      // An archive may have no manifest to identify the optional painting, but
      // every reviewed hash must still belong to a recorded part or output.
      const known = new Set([...recorded, ...outputs].map(file => file.sha256));
      const unbound = reviewed.filter(file => !known.has(file.sha256)).length;
      if (unbound > 0) partsBindingMismatch(draftId, unbound, 0);
      return;
    }
    return fail('PARTS_VERDICT_RECEIPT_INVALID', `draft ${draftId}'s parts.json is unavailable; restore its recorded bytes`);
  }
  const bytes = manifestUnavailable && options.retainedManifest !== undefined
    ? options.retainedManifest : publicationFile(realpathSync(root), manifest.path);
  if (jobHash(bytes) !== manifest.sha256) return fail('PARTS_VERDICT_RECEIPT_INVALID', `draft ${draftId}'s parts.json differs from its recorded hash`);
  let declared: JsonObject;
  try { declared = decodeRecordObject(bytes); }
  catch (error) {
    // Retain the CLI receipt reader's unavailable-response finding for corrupt manifests.
    if (error instanceof Refusal) throw new SyntaxError('parts.json contains duplicate JSON keys');
    throw error;
  }
  const painting = object(declared.painting_in_rig) ? declared.painting_in_rig.path : undefined;
  const paintingFile = typeof painting === 'string' ? recorded.find(file => file.path === posix.join(String(parts.path), painting)) : undefined;
  if (painting !== undefined && !paintingFile) return fail('PARTS_VERDICT_RECEIPT_INVALID', `draft ${draftId}'s declared painting has no recorded hash`);
  const reviewedHashes = new Set(reviewed.map(file => file.sha256));
  for (const file of [...recorded, ...outputs.filter(file => reviewedHashes.has(file.sha256))]) {
    if (options.requireAvailable === false && draftFileUnavailable(root, file.path, `derived/drafts/${draftId}`)) continue;
    if (jobHash(publicationFile(realpathSync(root), file.path)) !== file.sha256) {
      fail('PARTS_VERDICT_RECEIPT_INVALID', `draft ${draftId}'s reviewed file ${file.path} differs from its recorded hash`);
    }
  }
  // Review may repeat or omit painting occurrences. Keep enough of the shared hash
  // to cover required parts with byte-identical contents before ignoring any surplus.
  const required = recorded.filter(file => file !== paintingFile);
  let shared = paintingFile === undefined ? 0 : required.filter(file => file.sha256 === paintingFile.sha256).length;
  const comparable = paintingFile === undefined ? reviewed : reviewed.filter(file => {
    if (file.sha256 !== paintingFile.sha256) return true;
    if (shared === 0) return false;
    shared--;
    return true;
  });
  const { verdictOnly, draftOnly } = comparePartsVerdictBindings(comparable, required, outputs);
  if (verdictOnly.length || draftOnly.length) partsBindingMismatch(draftId, verdictOnly.length, draftOnly.length);
}
