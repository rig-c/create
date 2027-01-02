/** Option-set publication selection, bounce stage mapping, and user remedies. */
import type { PublishResultV3, RecordPicksSubject } from '@rig-c/review/job-host';
import { asArray, isObject, type Item } from './check.ts';
import { choiceAdoption } from './choices.ts';
import { withdrawnDirectionVerdicts } from './feedback.ts';
import { refuse } from './refusal.ts';
import { collectReopens, liveSignoff } from './reopen.ts';
import { humanReviewVerdicts } from './review.ts';
import { shellWord } from './shell-word.ts';
import { PAUSED_STAGE, canonicalProjectStage, hasStageOrder, interviewStageOfGuide, stageIndex } from './stages.ts';
import type { JsonObject } from './templates.ts';

export type OptionSetRef = Pick<RecordPicksSubject, 'questionId' | 'setId'>;
export type RecordOptionResult = Extract<PublishResultV3, { kind: 'option-set' }>;
export type RecordPublicationResult = RecordOptionResult | Extract<PublishResultV3, { kind: 'plan' }>;

export function recordOptionSets(result: RecordOptionResult): readonly OptionSetRef[] {
  const sets = result.sets;
  if (sets === undefined) return [{ questionId: result.questionId, setId: result.setId }];
  if (!Array.isArray(sets) || sets.length < 2 || sets.length > 64
    || sets[0]?.questionId !== result.questionId || sets[0]?.setId !== result.setId) {
    refuse('JOB_RECORD_SUBJECT_INVALID', 'project.json: an option-set publication must name 2 to 64 sets and lead with its primary set; select the current sets with --questions or --question');
  }
  const seen = new Set<string>();
  for (let index = 0; index < sets.length; index++) {
    if (!Object.hasOwn(sets, index)) {
      refuse('JOB_RECORD_SUBJECT_INVALID', `project.json: option set ${index} needs a question and set id; select the current sets with --questions`);
    }
    const set = sets[index];
    if (!set || typeof set !== 'object' || Array.isArray(set) || !Object.hasOwn(set, 'questionId') || !Object.hasOwn(set, 'setId')
      || typeof set.questionId !== 'string' || !set.questionId || typeof set.setId !== 'string' || !set.setId) {
      refuse('JOB_RECORD_SUBJECT_INVALID', `project.json: option set ${index} needs a question and set id; select the current sets with --questions`);
    }
    const key = JSON.stringify([set.questionId, set.setId]);
    if (seen.has(key)) {
      refuse('JOB_OPTION_SET_DUPLICATE', `project.json: option set ${set.questionId}/${set.setId} is named twice; select each pending set once`);
    }
    seen.add(key);
  }
  return sets;
}

/** The live direction bounce reopens post questions without moving the project stage. */
export function optionPublicationStage(project: JsonObject, stage: string | null, now: number): string | null {
  if (stage !== 'direction-review' || project.stage === PAUSED_STAGE) return stage;
  const reopens = collectReopens(project, []).filter(reopen => reopen.at <= now);
  const post = asArray(project.versions).findLast(version => {
    if (!isObject(version) || version.kind !== 'post') return false;
    const at = typeof version.at === 'string' ? Date.parse(version.at) : NaN;
    return Number.isFinite(at) && at <= now && liveSignoff(reopens, 'post', at);
  });
  if (!isObject(post)) return stage;
  const verdict = humanReviewVerdicts(post.verdicts, stage).findLast(({ record }) => {
    const at = typeof record.at === 'string' ? Date.parse(record.at) : NaN;
    return Number.isFinite(at) && at <= now && liveSignoff(reopens, stage, at);
  });
  if (verdict?.record.verdict !== 'bounced') return stage;
  return withdrawnDirectionVerdicts(project, now).has(`${String(post.n)}:${verdict.index}`) ? stage : 'post-interview';
}

export function optionPublicationRemedy(root: string, project: JsonObject, item: Item, stage: string | null, now: number, registered = false): string {
  const split = hasStageOrder(project);
  const post = item.kind === 'post';
  const interview = interviewStageOfGuide(item.id, post, split);
  const dir = shellWord(root);
  const question = shellWord(item.id);
  const check = `rig-create interview --check ${dir} --json`;
  const publicationStage = optionPublicationStage(project, stage, now);
  if (interview === publicationStage) {
    if (!registered && !Number.isFinite(choiceAdoption(project, item))) {
      return `run ${check} and confirm the project's interview choice adoption before registering options`;
    }
    const publish = `rig-create job open ${dir} --reviewer '<owner>' --role owner --question ${question}`;
    const ask = registered ? `publish the current registered set with ${publish}`
      : `register a fresh set with rig-create interview-options ${question} ${dir} --file '<option-set.json>', then run ${publish}`;
    if (stage !== 'direction-review') return ask;
    const answer = `rig-create interview-answer ${question} ${dir} --set '<path>' --sha256 '<sha>' --by '<owner>' --pick '<ask>=<option>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`;
    const amend = `rig-create amend post-interview ${dir} --kind interview-answer --target ${question} --change '<project-relative change>' --by '<owner>' --verbatim-file '<words file>'`;
    return `${ask}. On this direction bounce, record the owner's new pick with ${answer}, then record the owner's amendment with ${amend}, replan the affected steps and re-sign post-interview`;
  }
  const publicationIndex = publicationStage === null ? -1 : stageIndex(publicationStage);
  const interviewIndex = stageIndex(interview);
  if (publicationIndex > interviewIndex) {
    const register = `rig-create interview-options ${question} ${dir} --file '<option-set.json>'`;
    const answer = `rig-create interview-answer ${question} ${dir} --set '<path>' --sha256 '<sha>' --by '<owner>' --pick '<ask>=<option>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`;
    const chat = `Review publication is not available at this stage. For an owner-chat correction, register a fresh set with ${register}, show it to the owner in chat, record their pick with ${answer}, then re-sign the approvals named by rig-create next ${dir}`;
    return `run ${check} to inspect the current record and its stage requirements. ${chat}`;
  }
  if (publicationIndex >= 0 && publicationIndex < interviewIndex) {
    const targetStage = post ? 'direction' : canonicalProjectStage(interview) ?? interview;
    return `run ${check} and complete the current stage before asking this question in ${targetStage}`;
  }
  return `run ${check} to inspect the current record and its stage requirements`;
}
