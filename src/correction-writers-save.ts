/** Shared record, stage-guard, and commit helpers for correction writers. */
import { relative, resolve, sep } from 'node:path';
import { asArray, checkProject, collectSignoffs, isObject, type Finding } from './check.ts';
import { replaceCorrectionRecord } from './correction-writers-files.ts';
import { usage } from './correction-writers-options.ts';
import {
  CorrectionError, checkCorrections, correctionBytes, correctionFinding, correctionJson, validateCorrectionIdentity,
} from './corrections.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { refuse } from './refusal.ts';
import { baselineOf, newFindings } from './refusal-baseline.ts';
import type { JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';

export function objects(v: JsonObject[string]): JsonObject[] {
  return asArray(v).filter(isObject);
}

export function partsInventoryIdentity(dir: string, project: JsonObject, file: string | undefined, stage: string): JsonObject {
  if (!file) usage('supply --parts-file with a parts inventory');
  const value = correctionJson(correctionBytes(dir, file));
  if (value.kind !== 'parts') {
    throw new CorrectionError('CORRECTION_SOURCE', 'use --parts-file with a parts inventory, or record a described correction on current.direction');
  }
  return validateCorrectionIdentity(dir, project, value, stage);
}

/** Only first adoption may initialize an absent list. Never overwrite a partial record. */
export function correctionList(project: JsonObject) {
  if (!Array.isArray(project.corrections)) {
    const why = project.corrections === undefined ? 'adopted contract needs an explicit list' : 'expected list';
    const finding = correctionFinding('CORRECTION_MALFORMED', 'corrections', why);
    refuse(finding.code, finding.message);
  }
  return project.corrections;
}

export function localValidation(dir: string, project: JsonObject, now: number): Finding[] {
  const refusals: Finding[] = [];
  checkCorrections({ dir, project, refusals, warnings: [] }, now);
  return refusals;
}

/** Like choice ingestion, tolerate unrelated pre-existing holes but never a new finding or this record's own invalidity. */
export function saveCorrectionRecord(
  dir: string, file: string, beforeBytes: Buffer, original: JsonObject, next: JsonObject, now: number, subject: string,
  assets: readonly string[] = [],
): void {
  const own = localValidation(dir, next, now)[0];
  if (own) refuse(own.code, own.message);
  const fresh = newFindings(baselineOf(checkProject(dir, original, { now })), checkProject(dir, next, { now }).refusals)[0];
  if (fresh) refuse(fresh.code, fresh.message);
  // Refuse concurrent record replacement rather than overwriting another writer.
  if (!correctionBytes(dir, 'project.json').equals(beforeBytes)) {
    refuse('CORRECTION_SOURCE', 'project.json: changed during capture; retry against the current record');
  }
  const bound = eligibleBoundPaths(assets.map(p => relative(dir, resolve(dir, p)).split(sep).join('/')));
  assertCleanProjectStep(dir, ['project.json']);
  assertCleanProjectStep(dir, bound, true);
  replaceCorrectionRecord(file, next);
  commitToolWrite(dir, 'correction', ['project.json', ...bound], beforeBytes, subject);
}

export function openStage(project: JsonObject, stage: string): void {
  const reopens = collectReopens(project, []);
  if (collectSignoffs(project, []).some(s => s.stage === stage && s.checkpoint === null && liveSignoff(reopens, stage, s.at))
    || objects(project.versions).some(v => objects(v.verdicts).some(d => d.review === stage && d.verdict === 'accepted' && liveSignoff(reopens, stage, Date.parse(String(d.at)))))) {
    throw new CorrectionError('CORRECTION_SOURCE', `approval for ${stage} is still live; record a human amendment with amend ${stage} before changing its corrections`);
  }
}

export function rethrowCorrectionError(error: unknown): never {
  if (error instanceof CorrectionError) {
    const finding = correctionFinding(error.code, 'corrections', error.message);
    refuse(finding.code, finding.message);
  }
  throw error;
}
