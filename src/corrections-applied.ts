/** Validation of Review-applied config-patch corrections and producer check summaries. */
import { isObject, type Finding } from './check.ts';
import { configInputBindings, configInputsLegacy } from './config-inputs.ts';
import { draftHandoffFiles, rigHandoffFiles } from './corrections-handoff.ts';
import {
  PRODUCER_CHECK_STATUSES, bindings, closed, correctionFinding, draftRecord, fail, hex, sameHash, text, versionRecord,
} from './corrections-identity.ts';
import { validateAppliedReport } from './corrections-reports.ts';
import { reviewConfigInputs, reviewHandoffInputs } from './review-package.ts';
import { ReviewReadError, retainedReviewRead, reviewSessionSource, selectedReviewFeedback } from './review-read.ts';
import type { JsonObject } from './templates.ts';

export function correctionApplied(dir: string, artifact: JsonObject): { feedback: JsonObject; item: JsonObject; applied: JsonObject } {
  const binding = artifact.feedback;
  if (!isObject(binding) || !closed(binding, ['file', 'item_id']) || !text(binding.item_id)) {
    return fail('CORRECTION_APPLIED_INVALID', 'feedback requires file and item_id');
  }
  let feedback: JsonObject;
  try { feedback = retainedReviewRead(dir, artifact.review_read, binding.file); }
  catch (error) { if (error instanceof ReviewReadError) return fail(error.code, error.message); throw error; }
  const matches = selectedReviewFeedback(feedback, binding.item_id as string);
  const item = matches[0];
  if (reviewSessionSource(feedback) === null || matches.length !== 1 || !isObject(item) || !text(item.summary) || !isObject(item.context) || !isObject(item.context.applied)) {
    return fail('CORRECTION_APPLIED_INVALID', 'expected one session feedback item with context.applied');
  }
  const applied = item.context.applied;
  validateAppliedReport(applied);
  return { feedback, item, applied };
}

export function validateApplied(
  dir: string, project: JsonObject, record: JsonObject, artifact: JsonObject, on: JsonObject,
  warnings: Finding[], path: string,
): void {
  const { feedback, item, applied } = correctionApplied(dir, artifact);
  if (record.verbatim !== item.summary || record.by !== 'user') fail('CORRECTION_APPLIED_INVALID', 'made human fields must retain summary and by:user');
  if (!isObject(on.config) || on.config.sha256 !== applied.configHash || !isObject(on.model)) fail('CORRECTION_APPLIED_INVALID', 'Apply does not bind source config/model');
  const reviewed = feedback.reviewedSource as JsonObject;
  const handoff = reviewed.handoff;
  if (!isObject(reviewed.rig) || reviewed.rig.sha256 !== on.model.sha256 || reviewed.motion !== null || !isObject(handoff) || !sameHash(handoff.config, on.config) || !Array.isArray(handoff.files) || !Array.isArray(handoff.missing) || handoff.missing.length !== 0) {
    fail('CORRECTION_APPLIED_INVALID', 'feedback reviewed source/handoff differs');
  }
  const requireNamed = (named: JsonObject[], files: JsonObject[], from = ''): void => {
    for (const input of named) {
      const matches = files.filter(f => f.path === input.path);
      if (matches.length && (!hex(input.sha256) || matches.length !== 1 || matches[0]!.sha256 !== input.sha256)) {
        fail('CORRECTION_APPLIED_INVALID', `config-named input ${String(input.path)} has an altered hash`);
      }
      if (!matches.length) {
        const reason = `config-named input ${String(input.path)} is missing from handoff${from}`;
        if (!configInputsLegacy(record.at)) fail('CORRECTION_APPLIED_INVALID', reason);
        warnings.push(correctionFinding('CORRECTION_APPLIED_INVALID', path, `${reason}; legacy input omission`));
      }
    }
  };
  if (on.kind === 'rig') {
    const version = versionRecord(project, on.n);
    const pkg = version.review_package as JsonObject;
    const packageIssue = (reason: string, at: unknown): void => {
      if (!configInputsLegacy(at)) fail('CORRECTION_APPLIED_INVALID', reason);
      warnings.push(correctionFinding('CORRECTION_APPLIED_INVALID', path, reason));
    };
    const named = reviewConfigInputs(pkg, dir, Number(on.n), name => packageIssue(`config-named input ${name} is missing from source package`, version.at), error => packageIssue(error.message, record.at));
    const inputs = reviewHandoffInputs(pkg, dir, Number(on.n), named);
    const files = rigHandoffFiles(handoff.files);
    requireNamed(named.filter(f => hex(f.sha256)), files);
    for (const input of named.filter(f => !hex(f.sha256))) if (files.some(f => f.path === input.path)) fail('CORRECTION_APPLIED_INVALID', `config-named input ${String(input.path)} has no frozen package hash`);
    const required = inputs.filter(f => !named.some(n => n.path === f.path));
    if (files.length !== handoff.files.length || !required.every(f => files.some(h => h.path === f.path && h.sha256 === f.sha256)) || !files.every(h => inputs.some(f => f.path === h.path && f.sha256 === h.sha256)) || new Set(files.map(f => f.path)).size !== files.length) {
      fail('CORRECTION_APPLIED_INVALID', 'feedback input inventory differs from source package');
    }
  } else if (on.kind === 'draft') {
    const draft = draftRecord(project, on.id);
    const named = configInputBindings(dir, String((draft.config as JsonObject).path), true, error => {
      if (!configInputsLegacy(record.at)) fail('CORRECTION_APPLIED_INVALID', error.message);
      warnings.push(correctionFinding('CORRECTION_APPLIED_INVALID', path, error.message));
    }).map(input => {
      // A missing directory input names its directory; its binding is the receipt that stands for it.
      const bound = bindings(draft.config_inputs).find(f => f.path === input.path || f.directory === input.path);
      if (bound && input.sha256 === null) return bound;
      return input;
    });
    for (const input of bindings(draft.config_inputs)) {
      if (!named.some(f => f.path === input.path && f.sha256 === input.sha256)) fail('CORRECTION_APPLIED_INVALID', `config-named input ${String(input.path)} differs from draft binding`);
    }
    const { base, files } = draftHandoffFiles(artifact, handoff.files);
    requireNamed(named, files, ` (handoff paths read relative to package ${base})`);
    const expected = [draft.config, ...bindings(isObject(draft.parts) ? draft.parts.files : undefined), ...bindings(draft.files), ...named];
    const required = expected.filter(x => isObject(x) && (x === draft.config || String(x.path).endsWith('/parts.json') || String(x.path).includes('/parts/') || /\/(rig|motion|mesh_report)\.json$/.test(String(x.path))));
    if (files.length !== handoff.files.length || !required.every(x => files.some(f => sameHash(x, f))) || !files.every(f => expected.some(x => sameHash(x, f)))) {
      fail('CORRECTION_APPLIED_INVALID', 'draft handoff contains foreign inputs');
    }
  } else fail('CORRECTION_APPLIED_INVALID', 'config patch Apply requires rig or reviewed draft');
  const summary = applied.check;
  if (artifact.state === 'applied-and-checked') {
    if (!isObject(summary) || summary.schema !== 'rig-review-check-summary/1' || summary.pass !== true || summary.exitCode !== 0 || summary.gate !== true || !text(summary.line) || !isObject(summary.bars) || (summary.source !== undefined && (typeof summary.source !== 'string' || !['remesh', 'retune', 'check'].includes(summary.source)))) {
      fail('CORRECTION_APPLIED_INVALID', 'claimed checked Apply lacks a passing producer check summary');
    }
    const bars = summary.bars as JsonObject;
    for (const [name, status] of Object.entries(bars)) {
      if (status === 'FAIL' || typeof status !== 'string' || !PRODUCER_CHECK_STATUSES.has(status)) {
        fail('CORRECTION_APPLIED_INVALID', `check bar ${name} has invalid status ${String(status)}`);
      }
    }
    if (!Object.values(bars).includes('PASS')) fail('CORRECTION_APPLIED_INVALID', `check bars ${Object.keys(bars).join(', ') || '(empty)'} contain no PASS bar`);
    // parts 2.16.0 src/check.ts:3069–3071 prints coverage's skipped names.
    // Report-only SKIPs need not appear there, so compare only names the line supplies.
    const coverage = /\b\d+ of \d+ bar\(s\) measured, \d+ skipped \(([^)]*)\)/.exec(String(summary.line));
    for (const name of coverage?.[1]?.split(', ') ?? []) {
      if (Object.hasOwn(bars, name) && bars[name] === 'PASS') fail('CORRECTION_APPLIED_INVALID', `check bar ${name} is PASS but the producer line names it skipped`);
    }
    if (!isObject(record.outcome) || !sameHash(record.outcome.model, { sha256: applied.modelHash })) fail('CORRECTION_OUTCOME', 'checked Apply outcome differs from applied.modelHash');
  }
}
