import { CORRECTION_SPEC, closed, date, fail, id, isObject, text } from './corrections-evidence.ts';
import type { Json, JsonObject } from './templates.ts';

/** Stamped by this release's correction record writer; earlier releases did not apply the retired-view rule. */
export const CORRECTION_VIEW_STAMP = 'legacy_view_checked';

export function readCorrectionRow(
  raw: Json, seen: Map<string, JsonObject>, now: number, stages: readonly string[], directionSpec: string,
) {
  const partImage = isObject(raw) && isObject(raw.artifact) && raw.artifact.kind === 'part-image';
  const meshDelta = isObject(raw) && isObject(raw.artifact) && raw.artifact.kind === 'mesh-delta';
  if (!isObject(raw)
    || !closed(raw, ['schema', 'id', 'path', 'by', 'at', 'verbatim', 'stage', 'on', 'artifact', 'outcome', 'resolves'],
      ['source', 'closure', 'verdict', CORRECTION_VIEW_STAMP])
    || raw.schema !== CORRECTION_SPEC && raw.schema !== directionSpec
    || !id(raw.id) || seen.has(raw.id) || raw.path !== 'described' && raw.path !== 'made'
    || (partImage ? raw.by !== 'agent' || raw.verbatim !== null
      : !text(raw.by) || raw.by.toLowerCase() === 'agent' || !(text(raw.verbatim) || meshDelta && raw.verbatim === null))
    || !Number.isFinite(date(raw.at)) || date(raw.at) > now || typeof raw.stage !== 'string' || !stages.includes(raw.stage)
    || (raw.source !== undefined && typeof raw.source !== 'string')
    || (raw.verdict !== undefined && raw.verdict !== 'withdrawn')
    || (raw[CORRECTION_VIEW_STAMP] !== undefined && raw[CORRECTION_VIEW_STAMP] !== true)) {
    fail('CORRECTION_MALFORMED', 'invalid common fields, duplicate id or human timestamp');
  }
  if (raw.resolves !== null) {
    const prior = typeof raw.resolves === 'string' && seen.get(raw.resolves);
    if (!prior || prior.stage !== raw.stage || date(prior.at) >= date(raw.at)) {
      fail('CORRECTION_MALFORMED', 'replacement must name an earlier same-stage record');
    }
  }
  seen.set(raw.id, raw);
  return { record: raw, partImage, meshDelta };
}

/** Historical reads predate CLI receipts and can retain more than one file. */
export function validateApiArtifact(record: JsonObject, art: JsonObject, on: JsonObject, legacy: boolean): void {
  if (record.by !== 'user') fail('CORRECTION_MALFORMED', 'made requires by:user');
  if (art.kind === 'unsupported') {
    if (!closed(art, ['kind', 'operation', 'reason', 'files', 'producer_schema'], legacy ? [] : ['review_read'])
      || typeof art.operation !== 'string' || !['mesh-delta', 'retarget', 'keyed-animation', 'other'].includes(art.operation)
      || !text(art.reason) || !text(art.producer_schema) || !Array.isArray(art.files)
      || (legacy ? !art.files.length : art.files.length !== 1 || !Object.hasOwn(art.files, 0))) {
      fail('CORRECTION_MALFORMED', legacy ? 'invalid historical unsupported artifact' : 'invalid unsupported artifact');
    }
    if (record.outcome !== null) fail('CORRECTION_UNSUPPORTED_OUTCOME', 'unsupported operations cannot claim completion');
    return;
  }
  if (art.kind !== 'config-patch'
    || !(legacy ? closed(art, ['kind', 'state', 'feedback'], ['patch']) : closed(art, ['kind', 'state', 'feedback', 'review_read']))
    || art.state !== 'preview/pending' && art.state !== 'applied-and-checked'
    || on.kind === 'post' || on.kind === 'parts'
    || legacy && record.outcome !== null && art.state !== 'applied-and-checked') {
    fail('CORRECTION_MALFORMED', legacy ? 'invalid historical config patch artifact' : 'config patch needs rig/draft and known state');
  }
}
