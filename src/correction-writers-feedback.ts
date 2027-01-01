/** Keep the selected Review feedback, CLI receipt and human words together. */
import { isDeepStrictEqual } from 'node:util';
import { CorrectionError, isObject } from './corrections-evidence.ts';
import { usage } from './correction-writers-options.ts';
import { readVerbatim } from './record-input.ts';
import type { JsonObject } from './templates.ts';

export type FeedbackReader = (file: string, itemId: string, draft: boolean) => {
  file: JsonObject; receipt: JsonObject; items: JsonObject[];
};

export function captureArtifact(
  opts: Record<string, string>, on: JsonObject, read: FeedbackReader,
): { artifact: JsonObject; verbatim: string } {
  if (opts['--path'] === 'described') {
    if (opts['--patch-file'] || opts['--feedback-file'] || opts['--item'] || !opts['--verbatim-file']) {
      usage('described requires only verbatim text, not producer artifact flags');
    }
    return { artifact: { kind: 'description' }, verbatim: readVerbatim(opts['--verbatim-file']) };
  }
  if (opts['--by'] !== 'user') throw new CorrectionError('CORRECTION_MALFORMED', 'made requires --by user');
  if (Boolean(opts['--patch-file']) === Boolean(opts['--feedback-file'])) usage('made requires exactly one patch-file or feedback-file');
  const itemId = opts['--item'];
  if (!itemId || opts['--verbatim-file']) usage('API capture requires item and uses its summary verbatim');
  const { file, receipt, items } = read(opts['--feedback-file'] ?? opts['--patch-file'], itemId, false);
  const item = items[0];
  if (items.length !== 1 || !item || typeof item.summary !== 'string' || !isObject(item.context) || !isObject(item.context.applied)) {
    throw new CorrectionError('CORRECTION_APPLIED_INVALID', 'session needs exactly one applied item');
  }
  const applied = item.context.applied;
  if (opts['--patch-file'] && applied.schema !== 'rig-review-applied/2') {
    throw new CorrectionError('CORRECTION_APPLIED_INVALID', 'patch-file requires a config patch applied through Review');
  }
  if (applied.schema === 'rig-review-applied/2' && on.kind !== 'post') {
    return { verbatim: item.summary, artifact: { kind: 'config-patch', state: 'preview/pending',
      feedback: { file, item_id: itemId }, review_read: receipt } };
  }
  const operation = applied.schema === 'rig-review-applied/3' ? 'mesh-delta'
    : String(applied.op).includes('retarget') ? 'retarget' : String(applied.op).includes('key') ? 'keyed-animation' : 'other';
  return { verbatim: item.summary, artifact: { kind: 'unsupported', operation,
    reason: 'No checked create adapter for this producer-owned operation', files: [file],
    producer_schema: String(applied.schema), review_read: receipt } };
}

/** A later Apply may replace the preview's evidence only for the same patch and words. */
export function attachApply(
  opts: Record<string, string>, record: JsonObject, artifact: JsonObject, read: FeedbackReader,
  retained: (artifact: JsonObject) => { item: JsonObject; applied: JsonObject },
): JsonObject | undefined {
  if (opts['--applied-feedback']) {
    const previousPatch = artifact.review_read === undefined ? undefined : retained(artifact).applied.patch;
    const itemId = opts['--feedback-id'];
    const { file, receipt, items } = read(opts['--applied-feedback'], itemId, isObject(record.on) && record.on.kind === 'draft');
    const selected = items.length === 1 && isObject(items[0]?.context) ? items[0].context.applied : undefined;
    if (previousPatch !== undefined && (!isObject(selected) || !isDeepStrictEqual(previousPatch, selected.patch))) {
      throw new CorrectionError('CORRECTION_APPLIED_INVALID', 'selected Apply patch differs from the captured correction');
    }
    artifact.feedback = { file, item_id: itemId };
    artifact.review_read = receipt;
  }
  const { item, applied } = retained(artifact);
  if (record.verbatim !== item.summary) {
    throw new CorrectionError('CORRECTION_APPLIED_INVALID', 'selected feedback summary differs from retained human correction');
  }
  artifact.state = 'applied-and-checked';
  return isObject(applied.check) && isObject(applied.check.bars) ? applied.check : undefined;
}
