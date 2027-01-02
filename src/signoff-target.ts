/** Review signatures bind a current output or a numbered review and its retained inputs. */
import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject, type Finding } from './check-context.ts';
import { collectSignoffs } from './check-signoffs.ts';
import { currentDirectionRun, currentOutputSupersedesSignoff, currentPartsRun, currentRecordHash, currentRigRun, currentShapeFindings, hasNumberedOutputs, isRunRecordFile, outputRoot, outputSetHash, treeFiles } from './current.ts';
import { directionBinding } from './direction.ts';
import { assembleOnlyDraftTarget, assembleOnlyVersionFinding, assertDraftHasRig, draftRigRequired, isAssembleOnlyDraft } from './draft-layout.ts';
import { checkFigureMask } from './figure-mask.ts';
import { isPublicationTime } from './job-outbox.ts';
import { OWNER_CHAT_SOURCE, ownerChatAuthorityFinding, ownerChatFinding } from './owner-chat.ts';
import { withProjectRestore } from './project-carry.ts';
import { refuse, Refusal } from './refusal.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { SIGNOFF_TARGET_KINDS } from './review-act.ts';
import { checkReviewPackages } from './review-package.ts';
import { readVersions } from './review.ts';
import { signoffPairFinding } from './signoff-pair.ts';
import { currentRemedy, hex64, literalOutputDirectory, outputSetDrift, selectCurrentSignoffTarget, signoffTargetFormat, validateCurrentSignoffTarget, type CurrentTargetKind } from './signoff-target-current.ts';
import { checkNumberedSignoffTarget, selectNumberedSignoffTarget } from './signoff-target-numbered.ts';
import { assertRecordedCurrentPartsStructure, retainedCurrentPartsStructure } from './structure.ts';
import type { JsonObject } from './templates.ts';

export { isCurrentPartsSignoff, signoffTargetFormat } from './signoff-target-current.ts';
export { outputsHash, reviewPackageHash } from './signoff-target-numbered.ts';

export const SIGNOFF_TARGET_SINCE = '2026-11-06T00:00:00Z';
export const SIGNOFF_PARTS_PUBLICATION_SINCE = '2026-12-04T12:00:00Z';

function reviewTargetKind(stage: string): 'rig' | 'post' | undefined {
  return Object.hasOwn(SIGNOFF_TARGET_KINDS, stage) ? SIGNOFF_TARGET_KINDS[stage] : undefined;
}

export function currentTargetFor(dir: string, project: JsonObject, kind: CurrentTargetKind, signedAt?: number) {
  const subject = `current.${kind}` as const;
  if (!isObject(project.current)) throw Error('current is missing or malformed');
  const node = project.current[kind];
  if (node === undefined) throw Error(`${subject} is missing`);
  const problem = currentShapeFindings(kind, node)[0];
  if (problem) throw Error(`${problem.path} is malformed`);
  if (!isObject(node) || !hex64(node.files_sha256)) throw Error(`${subject}.files_sha256 is malformed`);
  if (signedAt !== undefined && !(Date.parse(String(node.at)) <= signedAt)) throw Error(`${subject} was recorded after the signing time or the signing time is invalid`);
  const root = outputRoot(kind);
  const missingOrChanged = `${root} is missing or differs from ${subject}.files_sha256`;
  if (!literalOutputDirectory(dir, root)) throw Error(missingOrChanged);
  let files: ReturnType<typeof treeFiles>;
  try { files = treeFiles(dir, root); }
  catch { throw Error(missingOrChanged); }
  if (outputSetHash(files) !== node.files_sha256) throw Error(outputSetDrift(root, node, files, isRunRecordFile) ?? missingOrChanged);
  return { subject, record_sha256: currentRecordHash(node), files_sha256: node.files_sha256 };
}

/** Check a resolved target against its own receipt, including retained signatures that still bind this node. */
export function currentSignoffTimingFinding(dir: string, project: JsonObject, signoff: JsonObject, path: string): Finding | undefined {
  const target = signoff.target;
  if (!isObject(target) || !isObject(project.current) || signoff.source !== OWNER_CHAT_SOURCE
    || ownerChatFinding(signoff, path)) return;
  const kind = (['parts', 'rig', 'direction'] as const).find(kind => target.subject === `current.${kind}`);
  if (!kind) return;
  const node = project.current[kind];
  // An output replacement can reuse the same receipt path. The signed node must match first.
  if (!isObject(node) || target.record_sha256 !== currentRecordHash(node) || target.files_sha256 !== node.files_sha256) return;
  const receipt = kind === 'parts' ? currentPartsRun(dir, node)
    : kind === 'rig' ? currentRigRun(dir, project) : currentDirectionRun(dir, node);
  const finish = receipt?.record.finished_at;
  if (!receipt || typeof finish !== 'string' || !(Date.parse(String(signoff.said_at)) < Date.parse(finish))) return;
  const field = `${path}.said_at`;
  return { code: 'SIGNOFF_PREDATES_OUTPUT', path: field,
    message: `${field}: ${String(signoff.said_at)} is before the signed current.${kind} output's finish ${finish} in ${receipt.path}. Relay approval the owner gave after seeing this output, with the actual --said-at.` };
}

/** Same resolution is used by the reader and by the writer before its commit point. */
export function checkSignoffTarget(dir: string, project: JsonObject, signoff: JsonObject, path: string, refusals: Finding[], warnings: Finding[]): void {
  const stage = signoff.stage;
  if (typeof stage !== 'string') return;
  const versionKind = reviewTargetKind(stage);
  const target = signoff.target;
  const format = signoffTargetFormat(target);
  const currentParts = stage === 'parts-review' && (format === 'current' || format === 'mixed'
    || (format === undefined && !hasNumberedOutputs(project) && signoff.source === OWNER_CHAT_SOURCE
      && signoff.draft_id === undefined && signoff.evidence === undefined));
  if (!currentParts && versionKind === undefined) return;
  const current = format === 'current' || format === 'mixed' || (format === undefined && project.current !== undefined);
  const kind = currentParts ? 'parts' : versionKind === 'rig' ? 'rig' : 'direction';
  if (!currentParts) {
    const draft = asArray(project.drafts).filter(isObject).find(d => d.id === signoff.draft_id)
      ?? assembleOnlyDraftTarget(project, !current && isObject(target) ? target.version : undefined);
    if (isAssembleOnlyDraft(draft)) {
      refusals.push(draftRigRequired(`${path}.target`, draft?.id));
      return;
    }
  }
  const missing = target === undefined || target === null;
  let reason = missing ? 'target missing' : '';
  const signedAt = Date.parse(String(signoff.at));
  const historical = current && signoff.checkpoint === null
    && typeof signoff.by === 'string' && typeof signoff.verbatim === 'string'
    && currentOutputSupersedesSignoff(project, kind, signedAt);
  if (!missing) {
    try {
      if (current) {
        validateCurrentSignoffTarget(target, signoff, kind, historical, at => currentTargetFor(dir, project, kind, at));
      } else if (versionKind !== undefined) {
        const problem = checkNumberedSignoffTarget(dir, project, stage, versionKind, target, path, {
          assembleOnlyVersionFinding, directionBinding,
        });
        if (problem) {
          refusals.push(problem);
          return;
        }
      }
    } catch (error) { reason = error instanceof Error ? error.message : String(error); }
  }
  if (!reason) {
    if (current) {
      const timing = currentSignoffTimingFinding(dir, project, signoff, path);
      if (timing) {
        if (signoff.relay_chronology_checked !== undefined) refusals.push(timing);
        else warnings.push({ ...timing,
          message: `${timing.path}: this signoff was relayed by an earlier release without this chronology check. The signoff stands; no action is needed.` });
      }
    }
    if (currentParts) {
      const authority = ownerChatAuthorityFinding(signoff, path, signoff.verbatim);
      // The generic owner-chat scan already reports malformed relay fields.
      if (authority?.code === 'OWNER_CHAT_REQUIRED') refusals.push(authority);
      const publication = signoff.parts_publication;
      if (!authority && isObject(publication) && typeof publication.publication_id === 'string') {
        const clock = publication.published_at === undefined ? 'observed_at' : 'published_at';
        const publicationAt = publication[clock];
        if (isPublicationTime(publicationAt) && Date.parse(String(signoff.said_at)) < Date.parse(publicationAt)) {
          const field = `${path}.parts_publication`;
          (signedAt < Date.parse(SIGNOFF_PARTS_PUBLICATION_SINCE) ? warnings : refusals).push({
            code: 'SIGNOFF_PARTS_PUBLICATION_INVALID', path: field,
            message: `${field}: the owner words at ${String(signoff.said_at)} predate publication ${JSON.stringify(publication.publication_id)} (${clock} ${publicationAt}); relay the owner's words spoken at or after that time.`,
          });
        }
      }
      checkCurrentPartsStructure(dir, project, signoff, path, refusals, historical);
      return;
    }
    const pair = current ? undefined : signoffPairFinding(project, signoff, path);
    if (pair) (pair.code.endsWith('_LEGACY') ? warnings : refusals).push(pair);
    return;
  }
  const legacy = Date.parse(String(signoff.at)) < Date.parse(SIGNOFF_TARGET_SINCE);
  const code = `SIGNOFF_TARGET_${missing ? 'MISSING' : 'STALE'}${legacy ? '_LEGACY' : ''}`;
  const at = `${path}.target`;
  const remedy = current ? currentRemedy(kind, stage) : `numbered ${stage} signatures are read-only — restore the signed target and reviewed inputs, or record current.${kind} with rig-create record ${kind} and relay owner chat sign-off with rig-create signoff ${stage} --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`;
  const fix = historical ? 'restore the original signature and its bound evidence' : remedy;
  if (current && !historical && !missing) {
    (legacy ? warnings : refusals).push(withProjectRestore(code, at, reason,
      `Restore the matching reviewed current.${kind} record with its signed bytes. If rebuilding, use rig-create record ${kind} and relay a new ${stage} signoff.`));
    return;
  }
  (legacy ? warnings : refusals).push({ code, path: at, message: `${at}: ${reason}; ${fix}` });
}

function checkCurrentPartsStructure(dir: string, project: JsonObject, signoff: JsonObject, path: string, refusals: Finding[], historical: boolean): void {
  const at = `${path}.structure`;
  const remedy = 'run structure-snapshot on the current parts and relay the owner approval again';
  const binding = signoff.structure;
  if (binding === undefined) {
    refusals.push({ code: 'STRUCTURE_DECISIONS_MISSING', path: at, message: `${at}: current.parts needs a bound snapshot; ${remedy}` });
    return;
  }
  try {
    if (historical) {
      const snapshot = retainedCurrentPartsStructure(dir, binding);
      if (!isDeepStrictEqual(snapshot.target, signoff.target)) {
        refuse('STRUCTURE_DECISIONS_INVALID', 'the retained snapshot binds a different parts target; restore the original signature and snapshot');
      }
    } else {
      assertRecordedCurrentPartsStructure(dir, project, binding, Date.parse(String(signoff.at)));
    }
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    refusals.push({ code: error.code, path: at, message: `${at}: ${error.message}` });
  }
}

export function selectSignoffTarget(dir: string, project: JsonObject, stage: string, requested?: string): JsonObject | undefined {
  const currentParts = stage === 'parts-review' && project.current !== undefined;
  const versionKind = reviewTargetKind(stage);
  if (currentParts || (versionKind !== undefined && project.current !== undefined)) {
    const kind = currentParts ? 'parts' : versionKind === 'rig' ? 'rig' : 'direction';
    return selectCurrentSignoffTarget(project, kind, stage, requested, outputRoot(kind), () => currentTargetFor(dir, project, kind));
  }
  if (versionKind !== undefined) {
    assertDraftHasRig(assembleOnlyDraftTarget(project, requested), 'project.json.signoffs.target');
    const reopens = collectReopens(project, []);
    const signed = collectSignoffs(project, []).filter(s => s.stage === stage && liveSignoff(reopens, stage, s.at));
    // A reopen or amendment can make an accepted rig historical (#243).
    const history = new Set(stage === 'rig-review' ? readVersions(project).rigs.filter(r => !r.live).map(r => r.n) : []);
    return selectNumberedSignoffTarget(dir, project, stage, versionKind, requested, {
      assembleOnlyVersionFinding, directionBinding, signed, history,
      checkPackage(ctx) { checkReviewPackages(ctx); checkFigureMask(ctx); },
    });
  }
  if (requested !== undefined) refuse('SIGNOFF_OPTION_INVALID', 'signoffs.target: --version requires rig-review or direction-review; remove --version');
}
