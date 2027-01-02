import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { draftAmendmentTime } from './amend.ts';
import { draftFileUnavailable, draftInputUnavailable } from './drafts.ts';
import { relativeInventory } from './draft-reuse.ts';
import { checkPartsActEvidence, isRiggingDraftAct, partsActDraftHash, partsActFindings, partsCarryAmendment } from './parts-act.ts';
import { realpathSync } from './check-reads.ts';
import { draftPackageIdentity, publicationFile, publishedDraft } from './job-publication.ts';
import { jobHash } from './job-outbox.ts';
import { decodeReviewAct, reviewActFindings, type PartsVerdictAct } from './review-act.ts';
import { Refusal, refuse } from './refusal.ts';
import { ReviewReadError, storedReviewRead } from './review-read.ts';
import type { Finding } from './check-context.ts';
import { checkPartsReadDraft } from './parts-verdict-draft.ts';
import type { JsonObject } from './templates.ts';
import { assertPartsCliArgs, decodePartsRead, failPartsReceipt as fail, isPartsObject as object, isPartsSha256 as sha, partsVerdictNames } from './parts-verdict-cli.ts';

export { assertPartsCliArgs, decodePartsRead, partsVerdictNames } from './parts-verdict-cli.ts';

export const PARTS_CLI_RECEIPT = 'rig-create/parts-verdict-cli@1';
export const PARTS_VERDICT_LATEST_SINCE = '2026-11-08T00:00:00Z';

/** Bind a parts receipt's stdout through the shared stored-read validator, keeping this route's codes. */
function partsStdout(root: string, evidence: JsonObject, path: string): Buffer {
  try { return storedReviewRead(root, evidence); }
  catch (error) {
    if (!(error instanceof ReviewReadError)) throw error;
    if (error.reason === 'unavailable') return refuse('JOB_PUBLICATION_INVALID', `project.json: ${String(evidence.path)} must be a regular source without symlinks; restore its retained bytes`);
    return fail('PARTS_VERDICT_RECEIPT_INVALID', `${path}.evidence ${error.reason === 'changed' ? 'bytes changed' : error.why}`);
  }
}

/** Verify the retained verdict's file bindings against the selected draft. */
export function assertPartsReadDraft(root: string, project: JsonObject, verdict: JsonObject, draftId: string, options: { requireAvailable?: boolean; retainedManifest?: Buffer } = {}): void {
  checkPartsReadDraft(root, project, verdict, draftId, options, jobHash, draftFileUnavailable);
}

export function partsReadFindings(root: string, project: JsonObject): Finding[] {
  if (!Array.isArray(project.review_acts)) return [];
  const seen = new Set<string>();
  return project.review_acts.flatMap((entry, index) => {
    if (!object(entry) || entry.schema !== PARTS_CLI_RECEIPT) return [];
    const path = `review_acts[${index}]`;
    try {
      if (entry.kind !== 'parts-verdict' || entry.route !== 'cli' || typeof entry.draft_id !== 'string'
        || typeof entry.by !== 'string' || !entry.by.trim() || entry.by.toLowerCase() === 'agent'
        || typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))
        || !Array.isArray(entry.argv) || !entry.argv.length || !Array.from(entry.argv).every(arg => typeof arg === 'string')
        || !object(entry.evidence) || !sha(entry.evidence.sha256)
        || entry.evidence.path !== `evidence/review-reads/${entry.evidence.sha256}.json`) {
        fail('PARTS_VERDICT_RECEIPT_INVALID', `${path} has invalid CLI receipt metadata`);
      }
      assertPartsCliArgs(entry.argv as string[]);
      const evidence = entry.evidence as JsonObject;
      const verdict = decodePartsRead(partsStdout(root, evidence, path));
      const names = partsVerdictNames(verdict);
      if (entry.status !== verdict.status || !isDeepStrictEqual(entry.tool, verdict.tool)
        || !isDeepStrictEqual(entry.flagged, names.flagged) || !isDeepStrictEqual(entry.noted, names.noted)) {
        fail('PARTS_VERDICT_RECEIPT_INVALID', `${path} differs from its retained CLI response`);
      }
      assertPartsReadDraft(root, project, verdict, String(entry.draft_id), { requireAvailable: false });
      const key = JSON.stringify([entry.draft_id, evidence.sha256]);
      if (seen.has(key)) fail('PARTS_VERDICT_RECEIPT_INVALID', `${path} repeats an earlier CLI receipt`);
      seen.add(key);
      return [];
    } catch (error) {
      return [{ code: error instanceof Refusal ? error.code : 'PARTS_VERDICT_RECEIPT_INVALID', path,
        message: error instanceof Refusal ? error.message : `${path}: retained CLI response is unavailable; restore its exact bytes` }];
    }
  });
}

/** Both routes append to one ledger, so its order also determines the current verdict. */
export function latestPartsVerdictStatus(project: JsonObject, draftId: string): 'approved' | 'changes-requested' | 'pending' | undefined {
  const entry = latestPartsReceipt(project, draftId);
  if (!object(entry)) return;
  let status = entry.status;
  if (entry.schema !== PARTS_CLI_RECEIPT) {
    try { status = decodeReviewAct(String(entry.bytes), 'parts-verdict').value.verdict; }
    catch { return; } // The act reader reports malformed receipts.
  }
  return status === 'approved' || status === 'changes-requested' || status === 'pending' ? status : undefined;
}

export function latestPartsVerdictFinding(project: JsonObject, draftId: string, path: string): Finding | undefined {
  if (latestPartsVerdictStatus(project, draftId) === 'changes-requested') return { code: 'PARTS_VERDICT_LATEST_NOT_APPROVED', path,
    message: `${path}: draft ${draftId}'s latest parts verdict requests changes; numbered parts verdicts are read-only — restore an approved receipt or record current.parts with rig-create record parts --from <producer out> --config <rig config> and relay owner chat sign-off with rig-create signoff parts-review --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>` };
}

/** Legacy file bindings remain historical records without opening Review's saved files. */
export const PARTS_VERDICT_RECEIPT_SINCE = '2026-11-08T00:00:00Z';

/** The draft the receipt can sign. The receipt's own draft_id always names the reviewed source. */
export function partsReceiptDraftId(receipt: JsonObject): string | undefined {
  const target = receipt.schema === 'rig-create/review-act@1' && object(receipt.signoff_amendment)
    ? receipt.signoff_amendment.draft_id ?? receipt.draft_id : receipt.draft_id;
  return typeof target === 'string' ? target : undefined;
}

export function latestPartsReceipt(project: JsonObject, draftId: string): JsonObject | undefined {
  if (!Array.isArray(project.review_acts)) return;
  const amendedAt = draftAmendmentTime(project, draftId);
  return project.review_acts.filter(object).findLast(receipt => {
    if (partsReceiptDraftId(receipt) !== draftId || !isPartsReviewReceipt(receipt)) return false;
    if (amendedAt === -Infinity) return true;
    try {
      const at = receipt.schema === PARTS_CLI_RECEIPT ? String(receipt.at)
        : object(receipt.signoff_amendment) ? String(receipt.signoff_amendment.signed_at)
          : decodeReviewAct(String(receipt.bytes), 'parts-verdict').at;
      return Date.parse(at) > amendedAt;
    } catch { return false; } // The ledger validator reports malformed evidence.
  });
}

function retainedPartsAct(receipt: JsonObject): PartsVerdictAct | undefined {
  if (receipt.kind !== 'parts-verdict' || receipt.schema !== 'rig-create/review-act@1' || typeof receipt.bytes !== 'string') return;
  try { return decodeReviewAct(receipt.bytes, 'parts-verdict'); }
  catch { return; } // The ledger validator reports malformed evidence.
}

/** Resolve the explicit retained-act route without contacting Review. */
export function recordedPartsActReceipt(project: JsonObject, actId: string): JsonObject | undefined {
  if (!Array.isArray(project.review_acts)) return;
  const matches = project.review_acts.filter(object).filter(receipt => receipt.actId === actId);
  const receipt = matches.find(entry => entry.kind === 'parts-verdict' && entry.schema !== PARTS_CLI_RECEIPT);
  if (receipt && matches.length !== 1) fail('REVIEW_ACT_REPLAY_CONFLICT', `act ${actId} has ambiguous retained receipts`);
  return receipt;
}

export function isPartsReviewReceipt(receipt: JsonObject): boolean {
  if (receipt.kind !== 'parts-verdict') return false;
  if (receipt.schema === PARTS_CLI_RECEIPT) return true;
  const act = retainedPartsAct(receipt);
  return act !== undefined && receipt.draft_id === act.source.selector.id
    && (act.source.package.id === draftPackageIdentity(act.source.selector.id).id
      || (receipt.signoff_amendment !== undefined && isRiggingDraftAct(act)));
}

export function latestRiggingDraftFeedback(project: JsonObject, draftId: string): { act: PartsVerdictAct; evidence: JsonObject } | undefined {
  if (!Array.isArray(project.review_acts)) return;
  const amendedAt = draftAmendmentTime(project, draftId);
  for (const receipt of project.review_acts.slice().reverse()) {
    if (!object(receipt) || receipt.draft_id !== draftId || !object(receipt.evidence)) continue;
    const act = retainedPartsAct(receipt);
    if (act && isRiggingDraftAct(act) && act.source.selector.id === draftId && Date.parse(act.at) > amendedAt) {
      return { act, evidence: receipt.evidence };
    }
  }
}

export interface RecordedPartsVerdict {
  evidence: JsonObject;
  partsFile: string;
  carry?: { act: PartsVerdictAct; amendment: number };
}

/** Verify the target files independently of which draft Review displayed. */
function carriedPartsFile(root: string, project: JsonObject, draftId: string, requireAvailable: boolean): string {
  const target = publishedDraft(project, draftId);
  const parts = target.parts as JsonObject;
  const path = `drafts[${draftId}].parts.files`;
  const canonical = realpathSync(root);
  for (const binding of relativeInventory(parts, path)) {
    const file = `${parts.path}/${binding.path}`;
    try {
      if (!requireAvailable && draftFileUnavailable(canonical, file, `derived/drafts/${draftId}`)) continue;
      if (jobHash(publicationFile(canonical, file)) === binding.sha256) continue;
    } catch { /* Report the target binding rather than the file-reader error. */ }
    refuse('REVIEW_ACT_SOURCE_STALE', `${path}: ${file} is absent or changed; restore the amended draft's registered bytes`);
  }
  return resolve(root, String(parts.path), 'parts.json');
}

/** Shared by both writers and check. Reads only the response retained by parts-review. */
export function recordedPartsVerdict(root: string, project: JsonObject, draftId: unknown, evidence?: unknown, options: {
  requireAvailable?: boolean; requireApproval?: boolean; retainedManifest?: Buffer; carry?: { receipt: JsonObject; now: number };
} = {}): RecordedPartsVerdict {
  if (typeof draftId !== 'string' || !draftId) return fail('PARTS_VERDICT_RECEIPT_REQUIRED', 'signoffs.parts-review.draft_id needs a recorded draft id');
  const entries = Array.isArray(project.review_acts) ? project.review_acts : [];
  const receipt = options.carry?.receipt ?? (evidence === undefined ? latestPartsReceipt(project, draftId) : entries.find(entry => object(entry)
    && partsReceiptDraftId(entry) === draftId && object(entry.evidence) && object(evidence)
    && entry.evidence.path === evidence.path && entry.evidence.sha256 === evidence.sha256 && isPartsReviewReceipt(entry)));
  if (!object(receipt) || !object(receipt.evidence)) {
    const boundPath = object(evidence) && entries.some(entry => object(entry) && entry.kind === 'parts-verdict'
      && partsReceiptDraftId(entry) === draftId && object(entry.evidence) && entry.evidence.path === evidence.path);
    if (object(evidence) && (evidence.spec !== undefined || boundPath)) {
      return fail('PARTS_VERDICT_RECEIPT_INVALID', `signoffs.parts-review.evidence differs from its recorded receipt for draft ${draftId}`);
    }
    return fail('PARTS_VERDICT_RECEIPT_REQUIRED', `signoffs.parts-review.evidence needs a parts-review receipt for draft ${draftId}`);
  }
  const invalid = [...reviewActFindings(project), ...partsReadFindings(root, project), ...partsActFindings(root, project)][0];
  if (invalid) refuse(invalid.code, invalid.message);
  const binding = receipt.evidence;
  const bytes = receipt.schema === PARTS_CLI_RECEIPT ? partsStdout(root, binding, 'signoffs.parts-review')
    : publicationFile(realpathSync(root), String(binding.path));
  let partsFile: string;
  let spec: string;
  let carry: RecordedPartsVerdict['carry'];
  if (receipt.schema === PARTS_CLI_RECEIPT) {
    spec = PARTS_CLI_RECEIPT;
    if (evidence !== undefined && (!object(evidence) || evidence.kind !== 'parts-verdict'
      || (evidence.spec !== undefined && evidence.spec !== spec))) return fail('PARTS_VERDICT_RECEIPT_INVALID', 'signoffs.parts-review.evidence has an invalid receipt spec');
    const verdict = decodePartsRead(bytes);
    assertPartsReadDraft(root, project, verdict, draftId, options);
    if (options.requireApproval !== false && verdict.status !== 'approved') return fail('PARTS_VERDICT_NOT_APPROVED', `signoffs.parts-review.evidence for draft ${draftId} is not approved`);
    const draft = (project.drafts as JsonObject[]).find(draft => object(draft) && draft.id === draftId)!;
    partsFile = resolve(root, String((draft.parts as JsonObject).path), 'parts.json');
  } else {
    if (receipt.schema !== 'rig-create/review-act@1') return fail('PARTS_VERDICT_RECEIPT_INVALID', 'signoffs.parts-review.evidence names an unsupported receipt spec');
    const act = decodeReviewAct(bytes.toString('utf8'), 'parts-verdict');
    spec = act.schema;
    if (evidence !== undefined && (!object(evidence) || evidence.kind !== 'parts-verdict'
      || (evidence.spec !== undefined && evidence.spec !== spec))) return fail('PARTS_VERDICT_RECEIPT_INVALID', 'signoffs.parts-review.evidence has an invalid receipt spec');
    if (options.carry) {
      if (act.authority.reviewer.role !== 'owner') {
        fail('PARTS_VERDICT_NOT_APPROVED', `act ${act.actId} needs an owner approval to sign the amendment`);
      }
      carry = { act, amendment: partsCarryAmendment(project, draftId, act, receipt, options.carry.now) };
    }
    const carried = carry !== undefined || receipt.signoff_amendment !== undefined;
    const sourceId = act.source.selector.id;
    const draft = (project.drafts as JsonObject[]).find(draft => draft.id === sourceId);
    const draftRoot = `derived/drafts/${sourceId}`;
    const bound = object(draft) && object(draft.parts) ? [draft.config, ...(draft.parts.files as JsonObject[]), ...(draft.files as JsonObject[])] : [];
    const inputs = object(draft) && Array.isArray(draft.config_inputs) ? draft.config_inputs as JsonObject[] : [];
    const unavailable = options.requireAvailable === false && (bound.some(file => object(file)
      && typeof file.path === 'string' && draftFileUnavailable(root, file.path, draftRoot))
      || inputs.some(file => object(file) && typeof file.path === 'string' && draftInputUnavailable(root, file.path, draftRoot)));
    if (unavailable) {
      if (partsActDraftHash(project, act) !== receipt.version_hash) return fail('PARTS_VERDICT_RECEIPT_INVALID', `draft ${sourceId}'s recorded identity changed`);
      if (options.retainedManifest !== undefined && (act.source.parts.manifest.path !== `${String((draft?.parts as JsonObject | undefined)?.path)}/parts.json`
        || act.source.parts.manifest.sha256 !== jobHash(options.retainedManifest) || act.source.package.revision !== receipt.version_hash)) {
        return fail('PARTS_VERDICT_DRAFT_MISMATCH', `the retained act does not bind the reused parts manifest of draft ${draftId}`);
      }
      if (options.requireApproval !== false && act.value.verdict !== 'approved') return fail('PARTS_VERDICT_NOT_APPROVED', `signoffs.parts-review.evidence for draft ${draftId} is not approved`);
      partsFile = resolve(root, act.source.parts.manifest.path);
    } else partsFile = checkPartsActEvidence(root, bytes, String(binding.sha256), project, { ...options, carry: carried });
    if (carried) partsFile = carriedPartsFile(root, project, draftId, options.requireAvailable !== false);
  }
  return { evidence: { kind: 'parts-verdict', path: binding.path, sha256: binding.sha256, spec }, partsFile, ...(carry ? { carry } : {}) };
}

export function recordedPartsFinding(root: string, project: JsonObject, signoff: JsonObject, path: string): Finding | undefined {
  try {
    if (!object(signoff.evidence)) fail('PARTS_VERDICT_RECEIPT_REQUIRED', 'signoffs.parts-review.evidence needs a recorded API receipt');
    recordedPartsVerdict(root, project, signoff.draft_id, signoff.evidence, { requireAvailable: false });
  }
  catch (error) {
    const legacy = error instanceof Refusal && error.code === 'PARTS_VERDICT_RECEIPT_REQUIRED'
      && typeof signoff.at === 'string' && Date.parse(signoff.at) < Date.parse(PARTS_VERDICT_RECEIPT_SINCE);
    return { code: legacy ? 'PARTS_VERDICT_FILE_LEGACY' : error instanceof Refusal ? error.code : 'PARTS_VERDICT_RECEIPT_INVALID', path: `${path}.evidence`,
      message: legacy ? `${path}.evidence: legacy review-saved file binding is preserved; numbered parts verdicts are read-only — record current.parts with rig-create record parts --from <producer out> --config <rig config>, run rig-create structure-snapshot, and relay any owner chat sign-off with rig-create signoff parts-review --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`
        : error instanceof Refusal ? error.message : `${path}.evidence: retained API response is unavailable; restore the parts-review receipt and its response` };
  }
}
