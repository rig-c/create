import { postRebuildWarning, type PostRebuild } from './post-rebuild.ts';
import { composableOptions } from './compose-value.ts';
import {
  ChoiceError,
  compositionOptionText,
  hasPendingOther,
  isUndecidedDelegation,
  optionFile,
  pendingInterviewOptions,
  pendingInterviewOptionsPath,
  recommendedValueOption,
  selection,
} from './choices.ts';
import { readFileSync } from './check-reads.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { optionPublicationStage } from './job-publication.ts';
import { join } from 'node:path';
import { asArray, collectItems, isObject, loadCollection, type Item } from './check.ts';
import { shellWord } from './job-acts.ts';
import { stageIndex } from './stages.ts';
import type { JsonObject } from './templates.ts';
import { CURRENT_POST_QUESTION, SECTIONLESS_POST_ITEMS } from './waypoints.ts';
import { CURRENT_SCENE_PATH } from './scene.ts';
import { postCompositionSetOffersScene } from './scene-authority.ts';
import type { NextMove, NextReport } from './next.ts';
import { OPEN_REVIEW_HOST, OWNER_CHAT_COMMAND_FLAGS, optionCommand } from './next-layers-parts.ts';

const SCENE_OTHER_FOLLOW_UP = 'use the recorded Other words to draft concrete scene options with fragment.scene. Write the option text in the owner’s declared language. Register the new set for an owner pick, then cite that pick in scene write';
const COMPOSE_OTHER_FOLLOW_UP = 'use the recorded Other words to draft concrete composition options with fragment.compose. Start from the retained compose options and preserve the physics-only clip declarations in fragment.compose.character.with_idle when present. Write the prompts, labels, effects and recommendation reasons in the owner’s declared language. Register the new set, relay a concrete pick, then run next for the scene writer';

export function pendingComposeOther(dir: string, item: Item): boolean {
  if (item.id !== CURRENT_POST_QUESTION || !hasPendingOther(item)) return false;
  const choice = isObject(item.raw) && isObject(item.raw.choice) ? item.raw.choice : undefined;
  try {
    return composableOptions(optionFile(dir, choice?.set).set).some(option => option.askId === item.id);
  } catch (error) {
    if (!(error instanceof ChoiceError)) throw error;
    return false;
  }
}

export function postCompositionOtherFollowUp(dir: string, item: Item): string {
  return pendingComposeOther(dir, item) ? COMPOSE_OTHER_FOLLOW_UP : SCENE_OTHER_FOLLOW_UP;
}

export const SCENE_OPTIONS_REPAIR_ACT = 'register a post_composition option set whose value options carry value.scene, then have the owner answer it before scene write';
export const POST_RIG_REASK_PREFIX = 'The replaced rig was shown by';

function delegatedAsks(dir: string, item: Item): string[] {
  const answer = item.state.state === 'user' || item.state.state === 'delegated' ? item.state.answer : null;
  if (answer) {
    const fromAsks = asArray(answer.asks)
      .filter((a): a is JsonObject => isObject(a) && a.state === 'delegated' && typeof a.id === 'string')
      .map(a => String(a.id));
    if (fromAsks.length > 0) return fromAsks;
    if (isObject(answer.agent_decision) && typeof answer.agent_decision.covers === 'string') {
      const covers = answer.agent_decision.covers.split(',').map(s => s.trim()).filter(Boolean);
      if (covers.length > 0) return covers;
    }
    if (isObject(answer.choice) && isObject(answer.choice.set)) {
      try {
        const { set } = optionFile(dir, answer.choice.set);
        const selected = selection(set, answer.choice);
        if (selected.autos.length > 0) return selected.autos;
      } catch { /* Fall back to question id. */ }
    }
  }
  return [item.id];
}

function decisionCommand(dir: string, item: Item): string {
  const fragments = delegatedAsks(dir, item)
    .map(ask => ` --fragment ${shellWord(`${ask}=<json>`)}`)
    .join('');
  return `rig-create interview-decision ${shellWord(item.id)} ${shellWord(dir)} --by agent --reasoning-file '<file>'${fragments}`;
}

interface PendingQuestionMove {
  stage: string;
  questionId: string;
  optionSetId: string;
}

// Keep the original move identity until the stage can group its pending questions.
const pendingQuestionMoves = new WeakMap<NextMove, PendingQuestionMove>();

function ownerChatPickMoves(dir: string, project: JsonObject, move: NextMove, question: string): NextMove[] {
  const item = collectItems(project, { collection: loadCollection(dir) }).find(item => item.id === question);
  const binding = item?.record.pending_options;
  if (!isObject(binding) || typeof binding.path !== 'string' || typeof binding.sha256 !== 'string') return [move];
  try {
    const { set } = optionFile(dir, binding);
    const asks = asArray(set.asks).filter(isObject);
    const picks = asks.map(ask => ` --pick ${shellWord(`${String(ask.id)}=<option-id>`)}`).join('');
    const options = question === CURRENT_POST_QUESTION ? asks.flatMap(ask => asArray(ask.options).filter(isObject).filter(option => option.kind !== 'auto').map(option => {
      const { label, effect, reason } = compositionOptionText(dir, project, option);
      return [`  ${String(option.id)} — ${label}`, effect, reason].filter(Boolean).join(' ');
    })) : [];
    const compositionAsk = question === CURRENT_POST_QUESTION ? asks.find(ask => ask.id === question) : undefined;
    const compositionOptions = asArray(compositionAsk?.options).filter(isObject);
    const auto = compositionOptions.find(option => option.kind === 'auto');
    const delegation = typeof auto?.id === 'string' && recommendedValueOption(compositionOptions)
      ? `. If the owner hands the choice back, pass the set's auto option id with --pick ${shellWord(`${question}=${auto.id}`)} to select the recommended option.`
      : '';
    const other = compositionOptions.find(option => option.kind === 'other');
    const relay = `rig-create interview-answer ${shellWord(question)} ${shellWord(dir)} --set ${shellWord(binding.path)} --sha256 ${shellWord(binding.sha256)} ${OWNER_CHAT_COMMAND_FLAGS}`;
    const ask = options.length ? { ...move, act: [move.act, ...options].join('\n') } : move;
    return [ask, {
      ...move,
      command: `${relay}${picks}`,
      act: `relay the owner chat answer for ${question} and explicit option ids from the displayed set${delegation}`,
      review_act: undefined,
    }, ...(typeof other?.id === 'string' && composableOptions(set).length > 0 ? [{
      ...move,
      command: `${relay} --pick ${shellWord(`${question}=${other.id}`)} --other ${shellWord(`${question}=<words file>`)}`,
      act: 'If the owner chose Other, use the same file of their exact words for both placeholders, then run next for the redraft.',
      review_act: undefined,
    }] : [])];
  } catch { /* The check's named option-file refusal supplies the repair route. */ }
  return [move];
}

function candidatePreviewMove(dir: string, project: JsonObject, move: NextMove, meta: PendingQuestionMove): NextMove[] {
  if (!isObject(project.current)
    || !isObject(project.current.rig) || !isObject(project.current.motion)) return [];
  const item = collectItems(project, { collection: loadCollection(dir) }).find(item => item.kind === 'post' && item.id === meta.questionId);
  const binding = item && pendingInterviewOptions(item);
  if (!binding) return [];
  try {
    const { set } = optionFile(dir, binding);
    if (set.stage !== 'post-interview' || composableOptions(set).length === 0) return [];
  } catch { return []; }
  return [{
    role: 'agent',
    field: move.field,
    awaits: move.awaits,
    command: `rig-create candidate open ${shellWord(dir)} --question ${shellWord(meta.questionId)} --set ${shellWord(meta.optionSetId)} --reviewer '<reviewer>' --role owner`,
    act: 'Open the candidate previews for this option set so the owner can look before choosing in chat. Run the first open in the background and share the preview URLs once. It runs until answered.',
  }];
}

function chatQuestionMoves(dir: string, project: JsonObject, move: NextMove, meta: PendingQuestionMove): NextMove[] {
  return [
    ...candidatePreviewMove(dir, project, move, meta),
    ...ownerChatPickMoves(dir, project, move, meta.questionId),
  ];
}

function questionCommands(dir: string, project: JsonObject, move: NextMove, meta: PendingQuestionMove): NextMove[] {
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

function stageQuestionCommands(dir: string, project: JsonObject, questions: { move: NextMove; meta: PendingQuestionMove }[]): NextMove[] {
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

export function interviewQuestionMoves(dir: string, stageItems: Item[], effectiveStage: string): NextMove[] {
  const moves: NextMove[] = [];
  for (const item of stageItems) {
    const answerField = item.path;
    const questionPath = item.path.replace(/\.(answer|guide)$/, '');
    const pendingOpts = pendingInterviewOptions(item);
    if (pendingOpts !== undefined || item.state.state === 'silent' || hasPendingOther(item)) {
      if (pendingOpts !== undefined) {
        let optSetId = typeof pendingOpts.id === 'string' ? pendingOpts.id : '';
        if (!optSetId && typeof pendingOpts.path === 'string') {
          try {
            const rawSet = JSON.parse(readFileSync(join(dir, pendingOpts.path), 'utf8')) as JsonObject;
            if (typeof rawSet.id === 'string') optSetId = rawSet.id;
          } catch {
            optSetId = pendingOpts.path;
          }
        }
        const move: NextMove = {
          role: 'human',
          field: pendingInterviewOptionsPath(item),
          awaits: answerField,
          command: null,
          act: `ask the owner in chat for ${questionPath} (option set ${optSetId}), then relay the answer with interview-answer --owner-chat`,
        };
        pendingQuestionMoves.set(move, { stage: effectiveStage, questionId: item.id, optionSetId: optSetId });
        moves.push(move);
      } else if (hasPendingOther(item)) {
        const followUp = item.id === 'post_composition'
          ? postCompositionOtherFollowUp(dir, item)
          : `redraft the option-set file for ${item.id} with a tailored value option and register it for an owner pick, or re-answer with --other-fragment`;
        moves.push({
          role: 'agent',
          field: answerField,
          awaits: answerField,
          command: optionCommand(item.id, dir),
          act: `${answerField} has a pending Other (INTERVIEW_CHOICE_REQUIRED): ${followUp}`,
          unanswered_by_record: answerField,
        });
      } else {
        const placement = item.id === CURRENT_POST_QUESTION
          ? '. Set fragment.compose.character.offset to [x, y] in pixels from the top-left of the output canvas sized by fragment.compose.canvas, placing the character rig stage’s top-left there (x right, y down).'
            + ' Keep the bounds of the assembled part boxes inside the canvas unless the owner requested otherwise.'
            + ' Keep fragment.compose.character.scale at 1 because compose may refuse other scales, and if the owner asks to resize the character in frame, explain that this release has no supported resize and offer an offset adjustment.'
          : '';
        moves.push({
          role: 'agent',
          field: answerField,
          awaits: answerField,
          command: optionCommand(item.id, dir),
          act: `draft an option-set file for ${item.id}, then register it for the owner's pick in chat${placement}`,
          unanswered_by_record: pendingInterviewOptionsPath(item),
        });
      }
    } else if (isUndecidedDelegation(item)) {
      const decisionField = `${answerField}.agent_decision`;
      // interview-decision refuses answers without an adopted choice (choice-writers.ts), so a
      // preserved sentence-format delegation keeps the authored-record move it had before.
      const adopted = isObject(item.raw) && isObject(item.raw.choice);
      if (adopted && SECTIONLESS_POST_ITEMS.includes(item.id)) {
        moves.push({
          role: 'agent', field: answerField, awaits: answerField,
          command: optionCommand(item.id, dir),
          act: `register a fresh option set for ${item.id}, ask the owner in chat for a concrete choice, then relay it with interview-answer --owner-chat`,
          unanswered_by_record: decisionField,
        });
        continue;
      }
      moves.push(adopted ? {
        role: 'agent',
        field: answerField,
        awaits: decisionField,
        command: decisionCommand(dir, item),
        act: `record agent decision and rationale for ${decisionField}. For each Auto ask, write the decision fragment to a JSON file. In --fragment ASK=<json>, replace <json> with the path to that file.`,
        unanswered_by_record: decisionField,
      } : {
        role: 'human',
        field: answerField,
        awaits: decisionField,
        command: null,
        act: `unanswered by record: ${decisionField} requires authored decision and rationale`,
        unanswered_by_record: decisionField,
      });
    }
  }
  return moves;
}

export function runnableNextMoves(dir: string, project: JsonObject, effectiveStage: string, moves: NextMove[]): NextMove[] {
  const stageQuestions = moves.flatMap(move => {
    const meta = pendingQuestionMoves.get(move);
    return meta && meta.stage === effectiveStage && !move.unanswered_by_record ? [{ move, meta }] : [];
  });
  const groupedQuestions = stageQuestions.length > 1 ? new Set(stageQuestions.map(entry => entry.move)) : null;
  return moves.flatMap(move => {
    if (groupedQuestions?.has(move)) {
      return move === stageQuestions[0]!.move ? stageQuestionCommands(dir, project, stageQuestions) : [];
    }
    const questionMeta = pendingQuestionMoves.get(move);
    if (questionMeta) {
      return questionMeta.stage === effectiveStage && !move.unanswered_by_record
        ? questionCommands(dir, project, move, questionMeta)
        : [move];
    }
    return [move];
  });
}

export function withReplacedRigPostAnswers(dir: string, project: JsonObject, items: Item[], next: NextReport, now: number,
  rebuild: PostRebuild, compositionReady: boolean): NextReport {
  const warning = postRebuildWarning(rebuild);
  if (warning) next = { ...next, warnings: [...(next.warnings ?? []), warning] };
  const repairs = items.flatMap((item): NextMove[] => {
    if (item.kind !== 'post' || item.id !== CURRENT_POST_QUESTION) return [];
    const choice = rebuild.choices.get(item.id);
    if (!compositionReady || !choice?.reask) return [];
    if (choice.reask.code === 'INTERVIEW_REASK_PENDING') {
      const questions = interviewQuestionMoves(dir, [item], next.effective_stage);
      if (optionPublicationStage(project, next.effective_stage, now) === 'post-interview') {
        return runnableNextMoves(dir, project, next.effective_stage, questions);
      }
      return questions.flatMap(move => {
        const meta = pendingQuestionMoves.get(move);
        return meta ? chatQuestionMoves(dir, project, move, meta) : [move];
      });
    }
    return [{ role: 'agent', field: item.path, awaits: item.path, command: optionCommand(item.id, dir),
      act: `${POST_RIG_REASK_PREFIX} ${choice.setPath}. Draft post_composition options using post_option_context and register the new set. Use candidate open to render the previews, then relay the owner's pick in chat. Cite only the new composition in direction write. ${choice.reask.code}: ${choice.reask.message}` }];
  });
  if (repairs.length === 0) {
    // A rebuilt take still needs recording even when the old project is accepted.
    if (stageIndex(next.effective_stage) < stageIndex('post')) return next;
    const moves = next.moves.filter(move => move.field !== 'stage'
      || !/^rig-create advance (?:direction|accepted) /.test(move.command ?? ''));
    return { ...next, accepted: false, moves,
      awaits: next.awaits.filter(target => target !== 'project.stage' || moves.some(move => move.awaits === target)) };
  }

  const awaiting = new Set(repairs.map(move => move.awaits));
  const removed = new Set<string>();
  const moves = next.moves.filter(move => {
    const usesDirection = [CURRENT_SCENE_PATH, CURRENT_DIRECTION_PATH, 'current.direction', 'stage'].includes(move.field);
    if (!usesDirection && !move.awaits.split(', ').some(target => awaiting.has(target))) return true;
    removed.add(move.awaits);
    return false;
  });
  const { direction_intent_follow_up: _followUp, ...rest } = next;
  return { ...rest, accepted: false, awaits: [...new Set([...awaiting,
    ...next.awaits.filter(target => !removed.has(target) || moves.some(move => move.awaits === target))])], moves: [...repairs, ...moves] };
}

export function postAnswerNewerThan(items: Item[], at: number): boolean {
  return items.some(item => item.kind === 'post' && !pendingInterviewOptions(item)
    && (item.state.state === 'user' || item.state.state === 'delegated')
    && Date.parse(String(item.state.answer.at)) > at);
}

function answeredPostCompositionSetLacksScene(dir: string, item: Item | undefined): boolean {
  if (!item || (item.state.state !== 'user' && item.state.state !== 'delegated')) return false;
  const answer = item.state.answer;
  const resolved = item.state.state === 'delegated' && isObject(answer.agent_decision)
    ? answer.agent_decision.value
    : answer.value;
  if (isObject(resolved) && isObject(resolved.scene)) return false;
  if (!isObject(answer.choice) || !isObject(answer.choice.set)) return false;
  try {
    const { set } = optionFile(dir, answer.choice.set);
    return !postCompositionSetOffersScene(set);
  } catch {
    return false;
  }
}

export function postCompositionSceneRepairMoves(
  dir: string,
  project: JsonObject,
  item: Item | undefined,
  effectiveStage: string,
  now: number,
): NextMove[] {
  if (!item || !answeredPostCompositionSetLacksScene(dir, item)) return [];
  const pending = pendingInterviewOptions(item);
  if (pending !== undefined) {
    if (optionPublicationStage(project, effectiveStage, now) === 'post-interview') {
      return interviewQuestionMoves(dir, [item], effectiveStage);
    }
    let optSetId = typeof pending.id === 'string' ? pending.id : '';
    if (!optSetId && typeof pending.path === 'string') {
      try {
        const rawSet = JSON.parse(readFileSync(join(dir, pending.path), 'utf8')) as JsonObject;
        if (typeof rawSet.id === 'string') optSetId = rawSet.id;
      } catch {
        optSetId = pending.path;
      }
    }
    const questionPath = item.path.replace(/\.(answer|guide)$/, '');
    const humanMove: NextMove = {
      role: 'human',
      field: pendingInterviewOptionsPath(item),
      awaits: item.path,
      command: null,
      act: `ask the owner in chat for ${questionPath} (option set ${optSetId}), then relay the answer with interview-answer --owner-chat`,
    };
    return chatQuestionMoves(dir, project, humanMove, { stage: effectiveStage, questionId: item.id, optionSetId: optSetId });
  }
  return [{
    role: 'agent',
    field: item.path,
    awaits: item.path,
    command: optionCommand(item.id, dir),
    act: SCENE_OPTIONS_REPAIR_ACT,
  }];
}
