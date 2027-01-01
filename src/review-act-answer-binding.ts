import type { JobAct, RecordAct } from '@rig-c/review/job-host';
import { asArray, isObject as object } from './review-versions.ts';
import type { JsonObject } from './templates.ts';

type PickAct = Extract<JobAct | RecordAct, { kind: 'interview-picks' }>;

export function checkDerivedPickSignoffs(project: JsonObject, ownerPickActs: ReadonlyMap<string, PickAct>, stages: readonly string[],
  add: (code: string, path: string, detail: string) => void,
): void {
  for (const [index, row] of asArray(project.signoffs).entries()) {
    if (!object(row) || !object(row.evidence) || row.evidence.from !== 'picks') continue;
    const evidence = row.evidence;
    const sources = Array.from(asArray(evidence.picks), ref =>
      object(ref) ? ownerPickActs.get(JSON.stringify([ref.job_id, ref.act_id])) : undefined);
    const last = ownerPickActs.get(JSON.stringify([evidence.job_id, evidence.act_id]));
    if (!last || !sources.includes(last) || row.checkpoint !== null
        || !(typeof row.stage === 'string' && stages.includes(row.stage))
        || evidence.said_at !== last.at || !(Date.parse(String(row.at)) >= Date.parse(last.at))
        || new Set(sources.map(act => act?.value.questionId)).size !== sources.length
        || sources.some(act => !act || act.authority.reviewer.role !== 'owner'
          || act.authority.reviewer.id !== row.by || Date.parse(act.at) > Date.parse(last.at)
          || !object(row.answer_hashes) || !Object.hasOwn(row.answer_hashes, act.value.questionId)
          || act.value.selections.some(selection => selection.otherText !== null))) {
      add('REVIEW_ACT_LEDGER_INVALID', `signoffs[${index}].evidence`, 'derived pick signoff differs from its owner pick receipts');
    }
  }
}
