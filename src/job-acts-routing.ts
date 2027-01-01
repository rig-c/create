import { JOB_COMMENT_ONLY_ACT_SCHEMA, type ActV3, type JobSelector } from '@rig-c/review/job-host';
import { asArray, isObject } from './review-versions.ts';
import { candidateCommentSubject } from './comment-record.ts';
import type { PendingJobAct } from './job-acts-output.ts';
import { LAST_NUMBERED_CREATE_RELEASE } from './numbered-retirement.ts';
import { shellWord } from './shell-word.ts';
import type { JsonObject } from './templates.ts';

function numberedActRetirement(actId: string): NonNullable<PendingJobAct['unavailable']> {
  return {
    code: 'NUMBERED_ACT_RETIRED',
    message: `project.json.review_acts: numbered act ${actId} is retired; adopt existing outputs with rig-create record <kind> --adopt, rig-create direction --adopt, or rig-create correction --adopt as applicable, or finish the numbered project on Create ${LAST_NUMBERED_CREATE_RELEASE}`,
  };
}

export function unIngestedJobActs(project: JsonObject, acts: readonly ActV3[]): ActV3[] {
  const ingested = new Set(asArray(project.review_acts).filter(isObject).map(row => JSON.stringify([row.jobId, row.actId])));
  const signoffs = asArray(project.signoffs).filter(isObject);
  const seen = new Set<string>();
  return acts.filter(act => {
    const key = JSON.stringify([act.jobId, act.actId]);
    if (seen.has(key) || ingested.has(key) || signoffs.some(row => row.source === `review act ${act.jobId}/${act.actId}`)) return false;
    seen.add(key);
    return true;
  });
}

export function routePendingAct(
  project: JsonObject, act: ActV3, root: string, isRiggingDraftAct: (act: Extract<ActV3, { kind: 'parts-verdict' }>) => boolean,
  stageOfStep: (phase: 'rig' | 'post', id: string) => string,
): PendingJobAct {
  let subject: string = act.kind;
  let args: string[] | null = null;
  let runnableArgs: string[] | undefined;
  let unavailable: PendingJobAct['unavailable'];
  switch (act.kind) {
    case 'comments': {
      // act@10 answers no ask: it is actionable on its own, whatever asks are pending (#982).
      const comments = act.schema === JOB_COMMENT_ONLY_ACT_SCHEMA ? act.value.comments.length : 0;
      const carriers = act.schema === JOB_COMMENT_ONLY_ACT_SCHEMA ? (act.value.carriers ?? []).map(row => row.kind) : [];
      subject = `${comments} comment(s)${carriers.length ? ` with ${carriers.join(', ')}` : ''}`;
      args = ['comment', root];
      if (act.schema === JOB_COMMENT_ONLY_ACT_SCHEMA && candidateCommentSubject(act)) args.push('--candidate-job', act.jobId);
      runnableArgs = ['comment', '--from-review', act.actId, ...args.slice(1)];
      if (act.schema === JOB_COMMENT_ONLY_ACT_SCHEMA && act.source.selector?.kind === 'rig'
        && act.value.carriers?.some(carrier => carrier.kind === 'chest-landmarks')) {
        runnableArgs.push('--config', '<project-relative editable copy of numbered rig registration.config_source matching its SHA-256 before edits>');
      }
      break;
    }
    case 'review-verdict': {
      const selector = act.source.selector as JobSelector | null;
      subject = act.value.stage;
      if (selector?.kind === 'draft' && act.value.stage === 'rig-review') {
        subject = `draft ${selector.id} / rig-review`;
      } else if (selector && (selector.kind === 'rig' || selector.kind === 'post')
        && act.value.stage === (selector.kind === 'rig' ? 'rig-review' : 'direction-review')) {
        subject = `${selector.kind} v${selector.version} / ${act.value.stage}`;
      }
      unavailable = numberedActRetirement(act.actId);
      break;
    }
    case 'parts-verdict': {
      const selector = act.source.selector;
      if (selector?.kind === 'draft') {
        const rigging = isRiggingDraftAct(act);
        subject = `${rigging ? 'rigging ' : ''}draft ${selector.id}`;
      }
      unavailable = numberedActRetirement(act.actId);
      break;
    }
    case 'interview-picks':
      subject = `question ${act.value.questionId}`;
      unavailable = {
        code: 'SIGNOFF_FROM_REVIEW_REMOVED',
        message: `project.json.interview: interview-answer --from-review was removed for act ${act.actId} (${subject}); use interview-answer ${act.value.questionId} ${shellWord(root)} --set <id> --sha256 <hash> --pick <option> --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`,
      };
      break;
    case 'reopen':
      return { actId: act.actId, ...(act.publicationId === undefined ? {} : { publicationId: act.publicationId }),
        kind: act.kind, subject: `stage ${act.value.stage}`, at: act.at, value: act.value, args: null, command: null,
        unavailable: { code: 'REOPEN_ACT_RETIRED',
          message: `project.json.review_acts: reopen act ${act.actId} is retired; correct an earlier answer with rig-create interview-options and interview-answer, then re-sign each stale approval. For an artifact change, use rig-create amend. Withdraw this act with rig-create job withdraw-act ${act.actId} and the owner’s relayed words` } };
    case 'signoff': {
      subject = `stage ${act.value.stage}`;
      if (act.value.stage === 'parts-review') {
        if (act.source.selector?.kind === 'draft') {
          unavailable = numberedActRetirement(act.actId);
        } else if (act.source.selector?.kind === 'current') {
          unavailable = {
            code: 'SIGNOFF_FROM_REVIEW_REMOVED',
            message: `project.json.signoffs: signoff ${act.value.stage} --from-review was removed for act ${act.actId} (${subject}); use signoff ${act.value.stage} ${shellWord(root)} --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`,
          };
        }
      } else {
        unavailable = {
          code: 'SIGNOFF_FROM_REVIEW_REMOVED',
          message: `project.json.signoffs: signoff ${act.value.stage} --from-review was removed for act ${act.actId} (${subject}); use signoff ${act.value.stage} ${shellWord(root)} --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`,
        };
      }
      break;
    }
    case 'checkpoint': {
      const step = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject).find(step => step.id === act.value.planStepId);
      subject = `checkpoint ${act.value.planStepId}`;
      if (step && (step.phase === 'rig' || step.phase === 'post')) {
        const stage = stageOfStep(step.phase, String(step.id));
        subject += ` / ${stage}`;
        unavailable = {
          code: 'SIGNOFF_FROM_REVIEW_REMOVED',
          message: `project.json.signoffs: checkpoint signoff from Review was removed for act ${act.actId} (${subject}); use signoff ${stage} ${shellWord(root)} --by <owner> --owner-chat <words file> --said-at <ISO date> --relayed-by <operator>`,
        };
      }
      break;
    }
  }
  if (args) args.push('--from-review', act.actId);
  return { actId: act.actId, ...(act.publicationId === undefined ? {} : { publicationId: act.publicationId }),
    kind: act.kind, subject, at: act.at, value: act.value, args,
    command: args ? ['rig-create', ...args].map(shellWord).join(' ') : null,
    ...(runnableArgs ? { runnable_command: ['rig-create', ...runnableArgs].map(shellWord).join(' ') } : {}),
    ...(args ? {} : { unavailable: unavailable ?? { code: 'JOB_ACTS_WRITER_UNAVAILABLE' as const,
      message: `project.json: act ${act.actId} (${subject}) has no current writer target; restore its plan step or use a supported Review subject before ingestion` } }) };
}
