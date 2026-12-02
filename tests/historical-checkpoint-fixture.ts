import { checkpointGeneration } from '../src/plan-history.ts';
import { signoffIdentity } from '../src/stage-progress.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj, step } from './fixtures.ts';

export function seedStoredCheckpointSignoff(project: JsonObject, stage: string, id: string, words: {
  at: number; by: string; verbatim: string;
}): JsonObject {
  const signoff = { stage, checkpoint: id, ...words, at: new Date(words.at).toISOString() };
  arr(project.signoffs).push(signoff);
  return signoff;
}

/** Seed the event shape from before the checkpoint writer was retired. */
export function seedStoredCheckpointProgress(project: JsonObject, id: string, at: number, signoff?: JsonObject): void {
  const row = step(project, id);
  const event = { by: 'agent', at: new Date(at).toISOString(), checkpoint_required: true, signoff: null };
  const events: JsonObject[] = [
    { ...event, from_status: row.status ?? 'pending', status: 'in-progress' },
    { ...event, from_status: 'in-progress', status: 'at-checkpoint' },
  ];
  if (signoff !== undefined) events.push({ ...event, from_status: 'at-checkpoint', status: 'done', signoff: signoffIdentity(signoff) });
  row.status_history = [...arr(row.status_history ?? []), ...events];
  row.status = events.at(-1)!.status!;
}

export function seedStoredCheckpointWithdrawal(project: JsonObject, id: string, words: {
  at: number; by: string; reason: string; verbatim: string;
}): void {
  const plan = obj(project.plan);
  const row = step(project, id);
  plan.checkpoint_withdrawals = [...arr(plan.checkpoint_withdrawals ?? []), {
    schema: 'rig-create/checkpoint-withdrawal@1', step: structuredClone(row), sha256: stepHash(row),
    generation: checkpointGeneration(project, id), ...words, at: new Date(words.at).toISOString(),
  }];
}
