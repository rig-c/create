import { pendingInterviewOptionsPath } from './choices.ts';
import { ChoiceError, optionFile } from './choices-files.ts';
import type { Item } from './check-context.ts';
import { shellWord } from './shell-word.ts';
import { OPEN_REVIEW_HOST } from './next-move-commands.ts';
import type { NextMove } from './next-report.ts';
import type { JsonObject } from './templates.ts';

export interface PendingQuestionMove {
  stage: string;
  questionId: string;
  optionSetId: string;
}

// Keep the original move identity until the stage can group its pending questions.
export const pendingQuestionMoves = new WeakMap<NextMove, PendingQuestionMove>();

type ChatQuestionMoves = (dir: string, project: JsonObject, move: NextMove, meta: PendingQuestionMove) => NextMove[];

export function pendingQuestionMove(dir: string, item: Item, binding: JsonObject): { move: NextMove; optionSetId: string } {
  let optionSetId = typeof binding.id === 'string' ? binding.id : '';
  if (typeof binding.path === 'string') {
    try {
      const { set } = optionFile(dir, binding);
      if (typeof set.id === 'string') optionSetId = set.id;
    } catch (error) {
      // Check reports the named refusal. The move can identify the binding without reading unverified content.
      if (!(error instanceof ChoiceError)) throw error;
      if (!optionSetId) optionSetId = binding.path;
    }
  }
  const questionPath = item.path.replace(/\.(answer|guide)$/, '');
  return { optionSetId, move: {
    role: 'human',
    field: pendingInterviewOptionsPath(item),
    awaits: item.path,
    command: null,
    act: `ask the owner in chat for ${questionPath} (option set ${optionSetId}), then relay the answer with interview-answer --owner-chat`,
  } };
}

function questionCommands(dir: string, project: JsonObject, move: NextMove, meta: PendingQuestionMove, chatQuestionMoves: ChatQuestionMoves): NextMove[] {
  const root = shellWord(dir);
  return [
    ...chatQuestionMoves(dir, project, move, meta),
    {
      role: 'agent',
      field: move.field,
      awaits: move.awaits,
      command: `rig-create job open ${root} --question ${shellWord(meta.questionId)} --reviewer '<reviewer>' --role owner`,
      act: `optional: publish option set ${meta.optionSetId} to Review to show its images for looking and commenting; ${OPEN_REVIEW_HOST}`,
    },
  ];
}

function stageQuestionCommands(dir: string, project: JsonObject, questions: { move: NextMove; meta: PendingQuestionMove }[], chatQuestionMoves: ChatQuestionMoves): NextMove[] {
  const root = shellWord(dir);
  const names = questions.map(({ meta }) => meta.questionId).join(', ');
  const awaits = questions.map(({ move }) => move.awaits).join(', ');
  return [
    ...questions.flatMap(({ move, meta }) => chatQuestionMoves(dir, project, move, meta)),
    {
      role: 'agent',
      field: 'interview',
      awaits,
      command: `rig-create job open ${root} --questions --reviewer '<reviewer>' --role owner`,
      act: `optional: publish the pending sets for ${names} on one Review page to show their images for looking and commenting; ${OPEN_REVIEW_HOST}`,
    },
  ];
}

export function routeQuestionMoves(dir: string, project: JsonObject, effectiveStage: string, moves: NextMove[], chatQuestionMoves: ChatQuestionMoves): NextMove[] {
  const stageQuestions = moves.flatMap(move => {
    const meta = pendingQuestionMoves.get(move);
    return meta && meta.stage === effectiveStage && !move.unanswered_by_record ? [{ move, meta }] : [];
  });
  const groupedQuestions = stageQuestions.length > 1 ? new Set(stageQuestions.map(entry => entry.move)) : null;
  return moves.flatMap(move => {
    if (groupedQuestions?.has(move)) {
      return move === stageQuestions[0]!.move ? stageQuestionCommands(dir, project, stageQuestions, chatQuestionMoves) : [];
    }
    const questionMeta = pendingQuestionMoves.get(move);
    if (questionMeta) {
      return questionMeta.stage === effectiveStage && !move.unanswered_by_record
        ? questionCommands(dir, project, move, questionMeta, chatQuestionMoves)
        : [move];
    }
    return [move];
  });
}
