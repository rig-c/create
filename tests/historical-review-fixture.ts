import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { JobComment, JobOwnerHost, JobSubject, RecordCheckpointSubject } from '@rig-c/review/job-host';
import { asArray, isObject, type Finding } from '../src/check.ts';
import { jobHash, type PublicationSubject } from '../src/job-outbox.ts';
import { latestPartsVerdictFinding, recordedPartsVerdict } from '../src/parts-verdict-record.ts';
import { refuse } from '../src/refusal.ts';
import { assertCorrectionApproval } from '../src/correction-writers.ts';
import { checkDiffMap } from '../src/diff-map.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { selectSignoffTarget } from '../src/signoff-target.ts';
import { hasStageOrder } from '../src/stages.ts';
import { checkStructure, structurePathIsIgnored } from '../src/structure.ts';
import type { JsonObject } from '../src/templates.ts';
import * as hostActs from './historical-review-fixture-host.ts';
import { seedStoredInterviewPicksInternal, type SeedInterviewPicksOptions } from './historical-review-fixture-interview.ts';
import * as parts from './historical-review-fixture-parts.ts';
import * as review from './historical-review-fixture-review.ts';
import {
  assertHistoricalRigReviewSignable, checkHistoricalDirectionTarget, seedStoredSignoffAct as storeSignoffAct,
  type SignoffActOptions,
} from './historical-review-fixture-signoff.ts';

export function selectHistoricalSignoffTarget(
  dir: string,
  project: JsonObject,
  stage: string,
  requested?: string,
  now = Date.now(),
): JsonObject | undefined {
  if (project.current === undefined) {
    if (stage === 'direction-review') checkHistoricalDirectionTarget(dir, project, now);
    if (stage === 'rig-review') assertHistoricalRigReviewSignable(project, `signoffs[${asArray(project.signoffs).length}]`);
  }
  return selectSignoffTarget(dir, project, stage, requested);
}

/** The 1.0.0 verdict and signoff for example-chain's rig-review checkpoint. */
export function readHistoricalRigV1Approval(): { verdict: JsonObject; signoff: JsonObject } {
  return JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/historical-review/main/rig-review-v1-accepted-signed.json'), 'utf8'));
}

/** Seed a historical pending ask against the retained publication without calling the removed ask verb. */
export function seedHistoricalPendingAsk(
  host: JobOwnerHost,
  publicationId: string,
  subject: JobSubject | PublicationSubject,
) {
  return hostActs.seedHistoricalPendingAsk(host, publicationId, subject);
}

/** Seed a finalized verdict and optional still, then exercise Review's real readers. */
export function seedHistoricalVerdictAct(host: JobOwnerHost, askId: string, value: object, options: object = {}) {
  return hostActs.seedHistoricalVerdictAct(host, askId, value, options);
}

/** Seed a retired checkpoint ask against the real retained publication. */
export function seedHistoricalCheckpointAsk(host: JobOwnerHost, publicationId: string, subject: RecordCheckpointSubject): string {
  return hostActs.seedHistoricalCheckpointAsk(host, publicationId, subject);
}

/** Store the answered ask and finalized event as Review did before retiring checkpoint submissions. */
export function seedHistoricalCheckpointAct(host: JobOwnerHost, askId: string, outcome: 'pass' | 'fail',
  content: { words: string } | { comments: readonly JobComment[] },
  options: { actId?: string; at?: string } = {}) {
  return hostActs.seedHistoricalCheckpointAct(host, askId, outcome, content, options);
}

function isoOf(value?: string | number): string {
  if (typeof value === 'number') return new Date(value).toISOString();
  return value ?? new Date().toISOString();
}

/** Seed a historical human verdict directly in versions[n].verdicts[] for check/reader tests. */
export function seedStoredVerdict(
  dir: string,
  n: number,
  entry: {
    review: 'rig-review' | 'direction-review';
    verdict: 'accepted' | 'bounced' | 'provisional';
    by?: string;
    at?: string | number;
    verbatim: string;
    source?: string;
    on_items?: JsonObject[];
    answers_feedback?: JsonObject[];
  },
): JsonObject {
  const projectPath = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(projectPath, 'utf8')) as JsonObject;
  const version = asArray(project.versions).filter(isObject).find(candidate => candidate.n === n);
  if (!version) throw Error(`Missing version ${n} in ${projectPath}`);
  const row: JsonObject = {
    by: entry.by ?? 'user',
    at: isoOf(entry.at),
    review: entry.review,
    verdict: entry.verdict,
    verbatim: entry.verbatim,
    source: entry.source ?? 'synthetic review',
    on_items: entry.on_items ?? [],
  };
  version.verdicts = [...asArray(version.verdicts), row];
  if (entry.answers_feedback !== undefined) {
    version.answers_feedback = [...asArray(version.answers_feedback), ...entry.answers_feedback];
  }
  writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
  return row;
}

/** Seed a historical numbered version signoff using selectSignoffTarget for check/reader tests. */
export function seedStoredVersionSignoff(
  dir: string,
  stage: 'rig-review' | 'direction-review',
  version: number,
  options: { by?: string; at?: string | number; verbatim: string; source?: string },
): JsonObject {
  const projectPath = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(projectPath, 'utf8')) as JsonObject;
  const at = isoOf(options.at);
  const target = selectSignoffTarget(dir, project, stage, String(version));
  if (!target) throw Error(`Missing signoff target for ${stage} v${version}`);
  const signoff: JsonObject = {
    stage,
    checkpoint: null,
    by: options.by ?? 'user',
    at,
    verbatim: options.verbatim,
    ...(options.source === undefined ? {} : { source: options.source }),
    target,
  };
  const answerHashes = selectAnswerHashes(dir, project, signoff);
  if (answerHashes !== undefined) signoff.answer_hashes = answerHashes;
  project.signoffs = [...asArray(project.signoffs), signoff];
  writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
  return signoff;
}

/** Seed a historical draft parts-review signoff validated through recordedPartsVerdict and checkStructure. */
export function seedStoredPartsSignoff(
  dir: string,
  draftId: string,
  options: { by?: string; at?: string | number; verbatim: string; structureFile?: string; explicitStructure?: boolean; source?: string },
): JsonObject {
  const projectPath = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(projectPath, 'utf8')) as JsonObject;
  const at = isoOf(options.at);
  const path = `signoffs[${asArray(project.signoffs).length}]`;
  const latestProblem = latestPartsVerdictFinding(project, draftId, `${path}.draft_id`);
  if (latestProblem) refuse(latestProblem.code, latestProblem.message);
  const verdict = recordedPartsVerdict(dir, project, draftId);
  const signoff: JsonObject = {
    stage: 'parts-review',
    checkpoint: null,
    by: options.by ?? 'user',
    at,
    verbatim: options.verbatim,
    ...(options.source === undefined ? {} : { source: options.source }),
  };
  const answerHashes = selectAnswerHashes(dir, project, signoff);
  if (answerHashes !== undefined) signoff.answer_hashes = answerHashes;
  signoff.evidence = verdict.evidence;
  signoff.draft_id = draftId;
  const diffErrors: Finding[] = [];
  checkDiffMap(dir, signoff, path, verdict.partsFile, diffErrors, [], project);
  if (diffErrors[0]) refuse(diffErrors[0].code, diffErrors[0].message);
  const structureFile = options.explicitStructure
    ? options.structureFile
    : (options.structureFile ?? `evidence/structure-${draftId}.json`);
  if (hasStageOrder(project) || structureFile !== undefined) {
    if (structureFile !== undefined) {
      try {
        if (structurePathIsIgnored(dir, structureFile)) {
          throw new Error('structure snapshots must survive a clone; retain the file outside ignored roots, for example evidence/');
        }
        const canonical = realpathSync(resolve(dir, structureFile));
        const rel = relative(realpathSync(dir), canonical).split(sep).join('/');
        if (isAbsolute(structureFile)) throw new Error('pass the project-relative path, for example evidence/structure-<id>.json');
        if (rel === '' || rel === '..' || rel.startsWith('../')) throw new Error('structure file must stay under the project');
        signoff.structure = { path: rel, sha256: jobHash(readFileSync(canonical)) };
      } catch (error) {
        refuse('STRUCTURE_DECISIONS_INVALID', `signoffs.structure: ${error instanceof Error ? error.message : String(error)}; retain the structure snapshot under the project`);
      }
    }
    const errors: Finding[] = [];
    checkStructure(dir, project, signoff, path, errors);
    if (errors[0]) refuse(errors[0].code, errors[0].message);
  }
  assertCorrectionApproval(dir, project, 'parts-review', Date.parse(at), signoff);
  project.signoffs = [...asArray(project.signoffs), signoff];
  writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
  return signoff;
}

/** Seed a historical interview-picks answer and its review_acts[] receipt for check/reader tests. */
export function seedStoredInterviewPicks(
  dir: string,
  actInput: JsonObject | string,
  options: SeedInterviewPicksOptions = {},
): JsonObject {
  return seedStoredInterviewPicksInternal(dir, actInput, options).receipt;
}

/** Seed a historical interview-picks answer and return the serialized answer record JSON. */
export function seedStoredInterviewPicksAnswer(
  dir: string,
  actInput: JsonObject | string,
  options: SeedInterviewPicksOptions = {},
): string {
  return seedStoredInterviewPicksInternal(dir, actInput, options).json;
}

/** Seed a historical signoff act and its review_acts[] receipt for check/reader tests. */
export function seedStoredSignoffAct(
  dir: string,
  stage: string,
  actInput: JsonObject | string,
  options: SignoffActOptions = {},
): JsonObject {
  return storeSignoffAct(dir, stage, actInput, options);
}

/** Seed a historical parts-verdict act, evidence file, receipt, and optional folded parts-review signoff. */
export function seedStoredPartsVerdictAct(
  dir: string,
  actInput: JsonObject | string,
  options: parts.PartsVerdictOptions = {},
) {
  return parts.seedStoredPartsVerdictAct(dir, actInput, options);
}

/** Seed a historical numbered review-verdict act, sidecar file, verdict row, receipt, and optional folded rig signoff. */
export function seedStoredReviewVerdictAct(
  dir: string,
  n: number,
  actInput: JsonObject | string,
  options: review.ReviewVerdictOptions = {},
) {
  return review.seedStoredReviewVerdictAct(dir, n, actInput, options);
}
