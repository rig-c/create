import type { NextComment } from './comment-closures.ts';
import type { AmendmentSummary } from './amend.ts';
import { readFileSync, type CheckRead } from './check-reads.ts';
import type { LedgerSummary } from './fix-ledger.ts';
import type { InvariantsDocument } from './invariants.ts';
import type { ProvenanceSummary } from './provenance.ts';
import type { FeedbackSummary } from './feedback.ts';
import { stageIndex } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

export interface Finding {
  readonly code: string;
  /** The object refused, as a path into project.json: `interview.waypoints[bones].guide`, `plan.steps[assemble]`, `signoffs[2]`, `stage`. */
  readonly path: string;
  readonly message: string;
  /** When present, use this finding-specific remedy in next instead of the code catalogue. */
  readonly remedy?: string;
}

export interface CheckReport {
  readonly ok: boolean;
  readonly project_dir: string;
  readonly stage: string | null;
  /** The stage the checks were applied as, including paused and numbered amendment resume rules. */
  readonly effective_stage: string | null;
  readonly parts: { version: string; read_from: string; dir: string } | null;
  readonly derived: { waypoints: string[]; post_items: string[] } | null;
  /** Current guide translation, not a rig check or a stored project field. */
  readonly invariants: InvariantsDocument | null;
  /** Per version built from a config: whether the config file was read to list its sections (docs/CHECKS.md § Provenance). */
  readonly provenance: ProvenanceSummary[];
  /** Verified numbered co-registration for adopted current motion, including eligible records without a stored marker. */
  readonly current_motion_provenance?: JsonObject;
  /** Project-relative folder verified against the Layers run bound to the painting. */
  readonly bound_layers?: string;
  /** Per human bounced verdict: its items counted by cause, and the versions that answer it (docs/CHECKS.md § Polish feedback). */
  readonly feedback: FeedbackSummary[];
  /** Present only on amended records, preserving the report shape of older projects. */
  readonly amendments?: AmendmentSummary[];
  /** Per draft bound to a ledger report: fixes, known regressions and accepted failures (docs/CHECKS.md § Fix ledger). */
  readonly ledger?: LedgerSummary[];
  /** Current-output comments with their live `current` / `earlier` status and closure flag (#1064). */
  readonly comments?: NextComment[];
  readonly refusals: Finding[];
  readonly warnings: Finding[];
  /** Local delivery gaps, distinct from record-validation refusals. */
  readonly holes?: Finding[];
  /** Present only with `recordReads`: every project file the check read, as `{path, sha256}` sorted by path (src/check-reads.ts). */
  readonly reads?: readonly CheckRead[];
}

type Phase = 'rig' | 'post';

export type AnswerState =
  | { state: 'silent'; via?: string }
  | { state: 'user'; answer: JsonObject }
  | { state: 'delegated'; answer: JsonObject; decided: boolean }
  | { state: 'not_applicable'; answer: JsonObject }
  | { state: 'malformed'; why: string }
  | { state: 'unresolved'; why: string };

export interface Item {
  readonly id: string;
  readonly path: string;
  readonly kind: 'framing' | 'waypoint' | 'post';
  readonly record: JsonObject;
  readonly raw: Json;
  readonly state: AnswerState;
}

export interface Signoff {
  readonly index: number;
  readonly stage: string;
  readonly checkpoint: string | null;
  readonly at: number;
  /** For a plan re-sign: the steps re-approved; `null` means every step. */
  readonly steps: string[] | null;
  /** The record as written, for the fields one stage reads (`parts-review`'s `evidence`). */
  readonly record: JsonObject;
}

export interface Step {
  readonly index: number;
  readonly id: string;
  readonly path: string;
  readonly phase: Phase;
  readonly record: JsonObject;
}

export interface Ctx {
  readonly dir: string;
  readonly project: JsonObject;
  readonly refusals: Finding[];
  readonly warnings: Finding[];
  readonly items: Item[];
  readonly signoffs: Signoff[];
  readonly steps: Step[];
  readonly stage: string;
  readonly effectiveStage: string;
  readonly collection: JsonObject | null;
  /**
   * Set when the project passed `plan-approved` before `parts` and
   * `parts-review` existed (src/stages.ts `PARTS_REVIEW_SINCE`): the date of
   * its first `plan-approved` sign-off. Such a project is warned about, not
   * refused, and its parts steps' checkpoints may name `rigging`, as they were
   * signed then.
   */
  readonly predatesPartsReview: string | null;
}

// ---------------------------------------------------------------- JSON access

export function isObject(v: Json | undefined): v is JsonObject {
  return v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v);
}
export function asArray(v: Json | undefined): Json[] {
  return Array.isArray(v) ? v : [];
}
export function asString(v: Json | undefined): string | null {
  return typeof v === 'string' ? v : null;
}
export function time(v: Json | undefined): number {
  const s = asString(v);
  if (s === null) return Number.NaN;
  return Date.parse(s);
}

type ReadJson = { ok: true; value: JsonObject } | { ok: false; error: string };

export function readJsonObject(file: string): ReadJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'not a JSON object' };
  return { ok: true, value: parsed as JsonObject };
}

export function collectSteps(project: JsonObject, refusals: Finding[]): Step[] {
  const plan = isObject(project.plan) ? project.plan : {};
  const steps: Step[] = [];
  asArray(plan.steps).forEach((s, index) => {
    const path = `plan.steps[${index}]`;
    if (!isObject(s) || asString(s.id) === null) {
      refusals.push({ code: 'STEP_MALFORMED', path, message: `${path}: a step is an object with a string id` });
      return;
    }
    const id = s.id as string;
    if (s.phase !== 'rig' && s.phase !== 'post') {
      refusals.push({ code: 'STEP_MALFORMED', path: `plan.steps[${id}]`, message: `plan.steps[${id}]: phase is 'rig' or 'post', got ${JSON.stringify(s.phase ?? null)}` });
      return;
    }
    steps.push({ index, id, path: `plan.steps[${id}]`, phase: s.phase, record: s });
  });
  return steps;
}

export function effectiveIndex(ctx: Ctx): number {
  return stageIndex(ctx.effectiveStage);
}
export function stepFor(ctx: Ctx, id: string): Step | undefined {
  return ctx.steps.find((s) => s.id === id);
}
