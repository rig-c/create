import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, collectItems, loadCollection, isObject } from './check.ts';
import { refuse } from './refusal.ts';
import { optionPublicationRemedy, optionPublicationStage, publicationFile, readRecordPublished, type RecordPublicationResult } from './job-publication.ts';
import { jobHash, type PublicationSubject } from './job-outbox.ts';
import { shellWord } from './job-acts.ts';
import type { JsonObject } from './templates.ts';
import { requireOwnerLanguage } from './owner-language.ts';
import { hasStageOrder, interviewStageOfGuide } from './stages.ts';
import { pendingInterviewOptionsPath } from './choices.ts';

/** A single --question, repeated --question values, or --questions for the stage. */
export type QuestionSelection = string | readonly string[] | true;

/** Resolve the requested current record subjects before opening a host. */
export function requestedRecordResult(root: string, question?: QuestionSelection, plan = false, now = Date.now()): RecordPublicationResult | undefined {
  return requestedRecordPublication(root, question, plan, now)?.result;
}

export function requestedRecordPublication(root: string, question: QuestionSelection | undefined, plan: boolean, now: number): {
  result: RecordPublicationResult;
  recordHash: string;
  subjects: readonly PublicationSubject[];
} | undefined {
  if (question === undefined && !plan) return undefined;
  if (question !== undefined && plan) refuse('JOB_BINDING_INVALID', 'project.json: choose one of --question, --questions or --plan');
  const bytes = readFileSync(join(root, 'project.json'));
  const project = JSON.parse(bytes.toString('utf8')) as JsonObject;
  requireOwnerLanguage(project);
  let result: RecordPublicationResult = { kind: 'plan' };
  if (question !== undefined) {
    const items = collectItems(project, { collection: loadCollection(root, project) });
    let questions: readonly string[];
    if (question === true) {
      const effectiveStage = checkProject(root, project, { now, readOnly: true, recordPublication: true, rawStageReport: true }).effective_stage;
      const stage = optionPublicationStage(project, effectiveStage, now);
      questions = items.filter(item => item.record.pending_options !== undefined
        && interviewStageOfGuide(item.id, item.kind === 'post', hasStageOrder(project)) === stage).map(item => item.id);
    } else {
      questions = typeof question === 'string' ? [question] : question;
    }
    const check = `rig-create interview --check ${shellWord(root)} --json`;
    if (questions.length === 0) {
      refuse('JOB_RECORD_SUBJECT_INVALID', `project.json.interview: no pending option sets selected for publication; run ${check} to inspect the current stage and questions`);
    }
    if (questions.length > 64) {
      refuse('JOB_RECORD_SUBJECT_INVALID', `project.json.interview: select at most 64 current pending sets per publication with repeated --question on rig-create job open`);
    }
    const sets = questions.map(questionId => {
      const matches = items.filter(item => item.id === questionId);
      if (matches.length !== 1) {
        refuse('JOB_RECORD_SUBJECT_INVALID', `project.json.interview: requested question ${JSON.stringify(questionId)} is absent or ambiguous; run ${check} and select an existing, uniquely recorded question`);
      }
      const item = matches[0]!;
      const path = `project.json.${pendingInterviewOptionsPath(item)}`;
      const binding = item.record.pending_options;
      if (binding === undefined) {
        const stage = checkProject(root, project, { now, readOnly: true, recordPublication: true, rawStageReport: true }).effective_stage;
        refuse('JOB_RECORD_SUBJECT_INVALID', `${path}: no pending option set at effective stage ${stage ?? 'unknown'}; ${optionPublicationRemedy(root, project, item, stage, now)}`);
      }
      if (!isObject(binding) || typeof binding.path !== 'string') {
        refuse('JOB_RECORD_SUBJECT_INVALID', `${path}: invalid pending option set binding; run ${check} and restore the retained binding`);
      }
      const set = JSON.parse(publicationFile(root, binding.path).toString('utf8')) as JsonObject;
      if (typeof set.id !== 'string') refuse('JOB_RECORD_SUBJECT_INVALID', `${path}: pending option set has no id; run ${check} and restore its original identity`);
      return { questionId, setId: set.id };
    });
    result = { kind: 'option-set', ...sets[0]!, ...(sets.length > 1 ? { sets } : {}) };
  }
  const recordHash = jobHash(bytes);
  const { subjects } = readRecordPublished({ root, record: { path: 'project.json', sha256: recordHash }, result, phase: 'inventory' }, now);
  return { result, recordHash, subjects };
}
