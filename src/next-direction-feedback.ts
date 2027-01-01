import { outputRoot } from './current.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { shellWord } from './job-acts.ts';
import { PAUSED_STAGE } from './stages.ts';
import { CURRENT_SCENE_PATH } from './scene.ts';
import type { NextMove, NextReport } from './next-report.ts';
import type { FeedbackSummary } from './feedback.ts';

const directionField = 'current.direction';

export function directionFeedbackMoves(baseDirectionRecord: NextMove, openDirectionVerdicts: FeedbackSummary[],
  from = `${outputRoot('direction')}.next`) {
  const leftPairs: string[] = [];
  const dispositionFlags = openDirectionVerdicts.map(feedback => {
    const pair = `${feedback.version}:${feedback.index}`;
    const leave = feedback.left_open_by_current_direction;
    if (!leave) return `--answers-feedback ${pair}`;
    leftPairs.push(pair);
    return `--leaves-feedback ${shellWord(`${pair}=${leave.next}:${leave.reason}`)}`;
  });
  const answerHints = leftPairs.map(pair =>
    `If this take answers ${pair}, replace its --leaves-feedback flag with --answers-feedback ${pair}.`).join(' ');
  const recordCommand = [baseDirectionRecord.command?.replace(` --from ${outputRoot('direction')}.next `, ` --from ${from} `),
    ...dispositionFlags].join(' ');
  const directionRecord = { ...baseDirectionRecord, command: recordCommand,
    act: [baseDirectionRecord.act.replace(`${outputRoot('direction')}.next`, from), answerHints].filter(Boolean).join(' ') };
  const recordAfterCompose = [answerHints, `After compose succeeds, run\n    ${recordCommand}`].filter(Boolean).join(' ');
  const pendingDirection: NextMove = { role: 'agent', field: directionField, awaits: directionField, command: null,
    act: `Prepare the current rig and motion first. Run next again for the scene and direction writers, then compose the revised take. ${recordAfterCompose}` };
  return { directionRecord, pendingDirection, recordAfterCompose };
}

export function withDirectionRevision(next: NextReport, feedbackFields: string[], adoptedInputs: boolean,
  { pendingDirection, recordAfterCompose }: ReturnType<typeof directionFeedbackMoves>): NextReport {
  const feedbackAct = `Use the owner's recorded feedback in ${feedbackFields.map(field => `project.json.${field}`).join(', ')} for the replacement take.`;
  const isDirectionMove = (move: NextMove) => [directionField, CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH].includes(move.field);
  const needsPending = !next.moves.some(isDirectionMove);
  const waiting: NextMove = adoptedInputs ? { ...pendingDirection, act: `Resolve the upstream output findings, then run next for direction. ${recordAfterCompose}` } : pendingDirection;
  const forward = next.moves.filter(move => move.field !== 'stage' || !move.command?.startsWith('rig-create advance accepted '));
  const moves = needsPending ? [...forward, waiting] : forward;
  return {
    ...next, accepted: false,
    awaits: [...new Set([...next.awaits.filter(target => target !== 'project.stage' || forward.some(move => move.awaits === target)),
      ...(needsPending ? [directionField] : [])])],
    moves: moves.map(move => isDirectionMove(move) ? { ...move, act: `${feedbackAct} ${move.act}` } : move),
  };
}

export function withOpenDirectionFeedback(dir: string, next: NextReport, openDirectionVerdicts: FeedbackSummary[]): NextReport {
  if (!openDirectionVerdicts.length || next.stage === PAUSED_STAGE) return next;
  const deferred = openDirectionVerdicts.flatMap((feedback): NextMove[] => {
    const leave = feedback.left_open_by_current_direction;
    if (!leave) return [];
    const pair = `${feedback.version}:${feedback.index}`;
    const withdraw = `rig-create feedback withdraw ${pair} ${shellWord(dir)} --by owner --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`;
    const action = leave.next === 'owner'
      ? `The owner can reply in chat so the agent can redo the take. If the owner says it can stay, the agent relays that withdrawal with ${withdraw}.`
      : `Plan the remaining change and record a new take with --answers-feedback ${pair} when it addresses the verdict.`;
    return [{ role: leave.next === 'owner' ? 'human' : 'agent', field: feedback.verdict, awaits: feedback.verdict, command: null,
      act: `Direction feedback remains open. Agent's reason: ${JSON.stringify(leave.reason)}. ${action}` }];
  });
  const moves = next.moves.filter(move => move.field !== 'stage' || !move.command?.startsWith('rig-create advance accepted '));
  return { ...next, accepted: false, moves: [...moves, ...deferred],
    awaits: [...new Set([...next.awaits.filter(target => target !== 'project.stage' || moves.some(move => move.awaits === target)),
      ...deferred.map(move => move.awaits)])] };
}
