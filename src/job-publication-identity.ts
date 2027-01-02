import { realpathSync } from './check-reads.ts';
import { isDeepStrictEqual } from 'node:util';
import { partsFileReferences } from '@rig-c/parts/src/parts.ts';
import partsPackage from '@rig-c/parts/package.json';
import { JOB_ACT_SCHEMA, JOB_API_SCHEMA } from '@rig-c/review/job-host';
import { asArray, isObject, type Finding } from './check-context.ts';
import { relativeInventory } from './draft-reuse.ts';
import { isAssembleOnlyDraft } from './draft-layout.ts';
import { latestPartsApproval } from './structure.ts';
import { shellWord } from './job-acts.ts';
import { type JobIdentity } from './job-outbox.ts';
import { Refusal } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export const JOB_READER_ID = 'rig-create/publication-reader/2';
export const JOB_BINDING_ID = 'rig-create/writer-binding/1';
export const JOB_ENUMERATOR_ID = 'rig-create/parts-file-references/1';
export const partsEnumerator = { version: partsPackage.version, enumerate: partsFileReferences };
export const CURRENT_LIVE_MANIFEST = 'review-live.json';
export const CURRENT_RIG_CONFIG_UNAVAILABLE = 'CURRENT_RIG_CONFIG_UNAVAILABLE';

export const CURRENT_DIRECTION_SCENE_REPORT = 'outputs/direction/scene.json';
const DRAFT_PACKAGE_ID_PREFIX = 'create-draft-';
const RIGGING_DRAFT_PACKAGE_ID_PREFIX = 'create-rigging-draft-';

export function draftPackageIdentity(id: string, rigging = false): { id: string; path: string } {
  return rigging
    ? { id: `${RIGGING_DRAFT_PACKAGE_ID_PREFIX}${id}`, path: `review-rigging-draft-${id}.json` }
    : { id: `${DRAFT_PACKAGE_ID_PREFIX}${id}`, path: `review-draft-${id}.json` };
}

type RiggingDraftOutput = { kind: 'compiled'; model: { path: string; sha256: string } } | { kind: 'mesh' };

export function riggingDraftOutput(draft: JsonObject): RiggingDraftOutput | undefined {
  const files = asArray(draft.files).filter(isObject);
  const models = files.filter(file => typeof file.path === 'string' && file.path.endsWith('/skeleton.model.json'));
  if (models.length) {
    const [{ path, sha256 }] = models;
    if (models.length === 1 && !isAssembleOnlyDraft(draft) && typeof path === 'string'
      && typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256)) {
      return { kind: 'compiled', model: { path, sha256 } };
    }
    return undefined;
  }
  const paths = files.map(file => String(file.path));
  const rigs = paths.filter(path => path.endsWith('/rig.json'));
  if (rigs.length === 1 && paths.includes(rigs[0].replace(/rig\.json$/, 'mesh_report.json'))) return { kind: 'mesh' };
}

export function eligibleRigDraftModel(draft: JsonObject): { path: string; sha256: string } | undefined {
  const output = riggingDraftOutput(draft);
  return output?.kind === 'compiled' ? output.model : undefined;
}

/** Compare the two recorded inventories in their own parts roots. */
export function riggingDraftPartsChange(root: string, project: JsonObject, draft: JsonObject, stage: string | null): (Finding & { command: string }) | undefined {
  // The legacy changed-draft route keyed off the recorded stage, even after a redo or pause.
  if (stage !== 'rigging' || project.stage !== 'rigging') return undefined;
  if (typeof draft.id !== 'string' || riggingDraftOutput(draft)?.kind !== 'mesh') return undefined;
  const approvedId = latestPartsApproval(project)?.draft_id;
  if (typeof approvedId !== 'string' || approvedId === draft.id) return undefined;
  const approved = asArray(project.drafts).filter((row): row is JsonObject => isObject(row) && row.id === approvedId);
  const approvedParts = approved[0]?.parts;
  if (approved.length !== 1 || !isObject(approvedParts) || !isObject(draft.parts)) return undefined;
  const approvedPath = `drafts[${approvedId}].parts.files`;
  const path = `drafts[${draft.id}].parts.files`;
  try {
    if (isDeepStrictEqual(relativeInventory(approvedParts, approvedPath), relativeInventory(draft.parts, path))) return undefined;
  } catch (error) {
    // The existing record and publication checks report malformed inventories.
    if (error instanceof Refusal && error.code === 'DRAFT_REUSE_MISMATCH') return undefined;
    throw error;
  }
  const manifest = `${draft.parts.path}/parts.json`;
  const command = `npx -y @rig-c/create@2.8.0 amend parts-review ${shellWord(root)} --kind draft --target ${shellWord(draft.id)} --change ${shellWord(manifest)} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`;
  return { code: 'RIGGING_DRAFT_PARTS_CHANGED', path, command,
    message: `${path}: recorded parts differ from parts-review approval for drafts[${approvedId}]; run ${command}` };
}

export function reviewPackageIdentity(version: number, row: JsonObject) {
  return { path: `derived/review/v${version}/${String(row.path)}`, sha256: row.sha256 };
}

export function currentJobIdentity(saved: Pick<JobIdentity, 'root' | 'stateDir' | 'fingerprint' | 'reviewer' | 'publicationMode'>, root: string): JobIdentity {
  return { ...saved, root: realpathSync(root), readerId: JOB_READER_ID, bindingId: JOB_BINDING_ID,
    partsEnumeratorId: JOB_ENUMERATOR_ID, apiSchema: JOB_API_SCHEMA, actSchema: JOB_ACT_SCHEMA,
    enumeratorVersion: partsEnumerator.version };
}
