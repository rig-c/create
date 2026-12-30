import type { Json, JsonObject } from './templates.ts';

export type Move = { record: JsonObject; path: string; advance: boolean; index: number };

interface MoveOrder {
  stepsMove: (move: Move) => boolean;
  paused: string;
  canonical: (stage: Json | undefined) => string | undefined;
  stepIndex: (stage: string) => number;
  stageIndex: (stage: string) => number;
}

export const eventTime = (value: Json | undefined): number => Date.parse(String(value));

export function checkMoveLinkage(
  moves: readonly Move[],
  signatures: readonly { stage: string; at: number }[],
  { stepsMove, paused, canonical, stepIndex, stageIndex }: MoveOrder,
  push: (code: string, path: string, why: string, after: number) => void,
): void {

  let latestAdvance = -Infinity;
  for (const move of moves.filter(m => m.advance)) {
    const at = eventTime(move.record.at);
    if (at < latestAdvance) push('STAGE_MOVE_UNLINKED', move.path, 'is dated before an earlier advances[] entry', latestAdvance);
    latestAdvance = Math.max(latestAdvance, at);
  }
  // Time order; on a tie, prefer the move that links, then advances before reopens as checkStageProgress does.
  const queue = [...moves].sort((a, b) => eventTime(a.record.at) - eventTime(b.record.at) || Number(b.advance) - Number(a.advance) || a.index - b.index);
  let stage = 'interview';
  let stepCursor = false;
  let previous = -Infinity;
  const links = (move: Move): boolean => {
    const from = move.record.from_stage;
    if (from === stage || from === paused) return true;
    return stepsMove(move) !== stepCursor && canonical(stage) !== undefined
      && canonical(from) === canonical(stage);
  };
  while (queue.length > 0) {
    const at = eventTime(queue[0]!.record.at);
    const tied = queue.filter(m => eventTime(m.record.at) === at);
    const move = tied.find(links) ?? tied[0]!;
    queue.splice(queue.indexOf(move), 1);
    if (!links(move)) {
      const index = stepsMove(move) ? stepIndex : stageIndex;
      const from = index(String(move.record.from_stage));
      const before = signatures.filter(s => index(s.stage) < from && s.at <= at);
      const furthest = Math.max(...before.map(s => index(s.stage)));
      const arrival = Math.max(-Infinity, ...before.filter(s => index(s.stage) === furthest).map(s => s.at));
      push('STAGE_MOVE_UNLINKED', move.path, `from_stage ${String(move.record.from_stage)} does not follow ${stage}, the stage its previous recorded move left`, Math.max(previous, arrival));
    }
    stage = String(move.record.stage);
    stepCursor = stepsMove(move);
    previous = at;
  }
}
