import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asArray, checkProject, collectItems, collectionAnswer, isObject, loadCollection } from '../src/check.ts';
import { CHOICE_SPEC, choiceVerbatim, optionFile, selection, validateChoice } from '../src/choices.ts';
import { INTAKE_QUESTION, intakeItem } from '../src/intake.ts';
import { jobHash } from '../src/job-outbox.ts';
import { overrideFindings } from '../src/overrides.ts';
import { baselineOf } from '../src/refusal-baseline.ts';
import { refuse, USAGE_EXIT } from '../src/refusal.ts';
import {
  agentUnderOwner, assertActSubjectDeclared, decodeReviewAct, interviewFeedbackRoute, matchesActProjectSource, reviewActBy,
  reviewActFindings,
} from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';

export interface SeedInterviewPicksOptions {
  routeComments?: boolean;
  whyFile?: string;
  now?: number;
  checkProjectHash?: boolean;
  expectedQuestion?: string;
  extraFlags?: readonly string[];
}

export function seedStoredInterviewPicksInternal(
  dir: string,
  actInput: JsonObject | string,
  options: SeedInterviewPicksOptions = {},
): { receipt: JsonObject; answer: JsonObject; json: string } {
  if (options.extraFlags?.length) {
    refuse('INTERVIEW_OPTIONS_USAGE', 'interview: unexpected extra flags on historical act seed', USAGE_EXIT);
  }
  const bytes = typeof actInput === 'string' ? actInput : JSON.stringify(actInput);
  const act = decodeReviewAct(bytes, 'interview-picks');
  if (options.expectedQuestion !== undefined && act.value.questionId !== options.expectedQuestion) {
    refuse('REVIEW_ACT_INVALID', `project.json.review_acts: act question ${act.value.questionId} differs from ${options.expectedQuestion}`);
  }
  const projectPath = join(dir, 'project.json');
  const rawBytes = readFileSync(projectPath);
  const project = JSON.parse(rawBytes.toString('utf8')) as JsonObject;
  if (isObject(project.review_job) && typeof project.review_job.jobId === 'string' && act.jobId !== project.review_job.jobId) {
    refuse('REVIEW_ACT_INVALID', 'project.json.review_acts: act jobId differs from bound review_job');
  }
  const collection = loadCollection(dir, project);
  const findItem = (record: JsonObject) => act.value.questionId === INTAKE_QUESTION
    ? intakeItem(record)
    : collectItems(record, { collection }).find(candidate => candidate.id === act.value.questionId);
  const existing = asArray(project.review_acts).filter(isObject).find(entry => entry.jobId === act.jobId && entry.actId === act.actId);
  if (existing) {
    if (existing.kind !== 'interview-picks' || existing.bytes !== bytes || existing.sha256 !== jobHash(bytes)) {
      refuse('REVIEW_ACT_REPLAY_CONFLICT', 'project.json.review_acts: act replay bytes differ');
    }
    const ledgerFindings = reviewActFindings(project);
    if (ledgerFindings[0]) refuse(ledgerFindings[0].code, ledgerFindings[0].message);
    const currentItem = findItem(project);
    if (!currentItem) throw Error(`Unknown interview question ${act.value.questionId}`);
    const retained = [currentItem.raw, ...asArray(currentItem.record.history)].filter(isObject);
    const matched = retained.find(candidate => candidate.at === act.at && isObject(candidate.choice)
      && jobHash(JSON.stringify(candidate.choice)) === existing.version_hash) ?? (currentItem.raw as JsonObject);
    return { receipt: existing, answer: matched, json: JSON.stringify(matched) };
  }
  const now = options.now ?? Date.now();
  if (Date.parse(act.at) > now + 5_000) {
    refuse('REVIEW_ACT_INVALID', 'project.json.review_acts: act timestamp is in the future');
  }
  if (options.checkProjectHash && !matchesActProjectSource(act, rawBytes)) {
    refuse('REVIEW_ACT_SOURCE_STALE', 'project.json.review_acts: projectHash changed');
  }
  assertActSubjectDeclared(dir, act, 'project.json.review_acts');
  const by = reviewActBy(act);
  if (agentUnderOwner(act) || by.trim().toLowerCase() === 'agent') {
    refuse('INTERVIEW_CHOICE_INVALID', 'project.json.interview: --by must name a human reviewer');
  }
  const item = findItem(project);
  if (!item) throw Error(`Unknown interview question ${act.value.questionId}`);
  const sourceFile = 'optionSetFile' in act.source && act.source.optionSetFile ? act.source.optionSetFile : undefined;
  const pending = isObject(item.record.pending_options) ? item.record.pending_options : undefined;
  const setBinding = sourceFile
    ? { path: sourceFile.path, sha256: sourceFile.sha256 }
    : pending
      ? { path: String(pending.path), sha256: String(pending.sha256) }
      : undefined;
  if (!setBinding) refuse('INTERVIEW_OPTIONS_STALE', `${item.path}: pending option set is absent`);
  if (pending && (pending.path !== setBinding.path || pending.sha256 !== setBinding.sha256)) {
    refuse('INTERVIEW_OPTIONS_STALE', `${item.path}: displayed option set differs from pending_options`);
  }
  const { set } = optionFile(dir, setBinding);
  if (String(set.id) !== String(act.source.optionSet.id) || setBinding.sha256 !== String(act.source.optionSet.sha256)) {
    refuse('INTERVIEW_OPTIONS_STALE', `${item.path}: displayed option set id or sha256 differs from registered pending_options`);
  }
  const seenAsks = new Set<string>();
  const picks: JsonObject[] = act.value.selections.map(sel => {
    if (seenAsks.has(sel.itemId)) refuse('REVIEW_ACT_INVALID', `${item.path}: duplicate selection for ${sel.itemId}`);
    seenAsks.add(sel.itemId);
    const ask = asArray(set.asks).filter(isObject).find(candidate => candidate.id === sel.itemId);
    const option = ask ? asArray(ask.options).filter(isObject).find(candidate => candidate.id === sel.optionId) : undefined;
    if (!ask || !option) refuse('INTERVIEW_CHOICE_INVALID', `${item.path}: unknown option ${sel.itemId}=${sel.optionId}`);
    return {
      ask: sel.itemId,
      option_id: sel.optionId,
      shown: { label: option.label!, effect: option.effect! },
      ...(sel.otherText === null ? {} : { other_text: sel.otherText }),
    };
  });
  const choice: JsonObject = {
    spec: CHOICE_SPEC,
    set: setBinding,
    picks,
    ...(act.value.note !== undefined ? { note: act.value.note } : {}),
  };
  const projected = selection(set, choice);
  const answer: JsonObject = {
    delegated: projected.delegated,
    by,
    at: act.at,
    verbatim: choiceVerbatim(picks, choice.note),
    source: 'review questionnaire',
    choice,
    asks: projected.asks,
    ...(projected.value === undefined ? {} : { value: projected.value }),
    ...(projected.autos.length ? { agent_decision: { covers: projected.autos.join(',') } } : {}),
  };
  if (isObject(item.raw) && typeof item.raw.basis === 'string') {
    answer.basis = item.raw.basis === 'inherited' ? (item.state.state === 'silent' ? 'own' : 'overridden') : item.raw.basis;
  }
  if (answer.basis === 'overridden') {
    const prior = item.raw as JsonObject;
    const inherited = prior.basis === 'inherited'
      ? prior
      : prior.overrides === undefined
        ? asArray(item.record.history).filter(isObject).reverse().find(candidate => candidate.basis === 'inherited')
        : undefined;
    if (inherited !== undefined) {
      const from = isObject(inherited.from) ? inherited.from : {};
      const source = collection !== null && typeof from.question === 'string' ? collectionAnswer(collection, from.question) : undefined;
      answer.overrides = {
        collection: from.collection ?? null,
        question: from.question ?? null,
        collection_answer_at: isObject(source) ? source.at ?? null : null,
      };
    } else if (prior.overrides !== undefined) {
      answer.overrides = structuredClone(prior.overrides);
    }
    answer.why_verbatim = null;
    if (options.whyFile) {
      try { answer.why_verbatim = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(options.whyFile)); }
      catch { refuse('OVERRIDE_REASON_MISSING', `${item.path}: --why-file must be readable UTF-8`); }
    }
    const findings = overrideFindings(answer, collection, item.path);
    if (findings[0]) refuse(findings[0].code, findings[0].message);
  } else if (options.whyFile) {
    refuse('INTERVIEW_OPTIONS_USAGE', '--why-file applies only to a member override', USAGE_EXIT);
  }
  if (projected.autos.length || projected.pending.length) {
    answer.refusal_baseline = [...baselineOf(checkProject(dir, project, { now }))].map(([key, count]) => {
      const [code, path] = JSON.parse(key) as [string, string];
      return { code, path, count };
    });
  }
  validateChoice(dir, project, item, answer);
  if (isObject(item.raw)) {
    const prior = [item.raw];
    if (item.raw.basis === 'inherited' && (item.state.state === 'user' || item.state.state === 'delegated')) {
      prior.push(structuredClone(item.state.answer));
    }
    item.record.history = [...asArray(item.record.history), ...prior];
  }
  item.record[item.kind === 'framing' ? 'answer' : 'guide'] = answer;
  delete item.record.pending_options;
  const route = interviewFeedbackRoute(act);
  const receipt: JsonObject = {
    schema: 'rig-create/review-act@1',
    kind: 'interview-picks',
    jobId: act.jobId,
    actId: act.actId,
    question: act.value.questionId,
    bytes,
    sha256: jobHash(bytes),
    version_hash: jobHash(JSON.stringify(choice)),
    ...(options.routeComments !== false && route ? { feedback_route: route } : {}),
  };
  project.review_acts = [...asArray(project.review_acts), receipt];
  writeFileSync(projectPath, `${JSON.stringify(project, null, 2)}\n`);
  return { receipt, answer, json: JSON.stringify(answer) };
}
