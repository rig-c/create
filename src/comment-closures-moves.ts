import type { CommentFileBinding, NextComment } from './comment-closures-bindings.ts';
import { shellWord } from './shell-word.ts';

const COMMENT_OTHER_GUIDANCE = "If the comment asks for a change, relay the owner's words as the Other answer for that question";
export function closeCommand(dir: string, comment: number, digest: string, replaces?: number, quote = shellWord): string {
  return `rig-create comment --close ${comment} ${quote(dir)} --act-sha256 ${digest}${replaces === undefined ? '' : ` --replaces ${replaces}`}`;
}

export function closureCommands(command: string, digest: string): [string, string] {
  return [
    `${command} --after '<path>=<sha256>'`,
    `${command} --no-change --reason '<reason>' --answers-comment ${digest} --by '<owner>' --owner-chat '<file>' --said-at '<ISO>' --relayed-by '<operator>'`,
  ];
}

export interface OptionSetCommentGuidance {
  readonly replyOptional: boolean;
  readonly relayedOther: boolean;
  readonly relay?: CommentFileBinding & { readonly questionId: string };
}

// Shared by the open warning and next without adding fields to the comment view.
export const optionSetCommentGuidance = new WeakMap<NextComment, OptionSetCommentGuidance>();

export function commentCloseMoves(
  relayUsage: string,
  dir: string, view: NextComment, quote: (value: string) => string, replaces?: number, replyOptional = false,
) {
  if (view.closed || view.act_sha256 === null) return [];
  if (view.status === 'earlier' && view.subject?.kind === 'candidate') return [];
  const optionSet = optionSetCommentGuidance.get(view);
  const canKeepAsAgent = optionSet?.replyOptional ?? replyOptional;
  const field = `comments[${view.comment}]`;
  const close = closeCommand(dir, view.comment, view.act_sha256, replaces, quote);
  const [changed, kept] = closureCommands(close, view.act_sha256);
  const move = { role: 'agent' as const, field, awaits: field };
  const output = optionSet ? 'displayed options' : 'output';
  const reason = optionSet ? 'why the displayed options were kept' : 'why the output was kept';
  const keep = {
    ...move,
    command: canKeepAsAgent ? `${close} --no-change --reason '<reason>'` : kept,
    act: canKeepAsAgent
      ? `If the comment asks for no change, record ${reason}. An owner reply can be added with ${relayUsage}.`
      : `If the owner answers comment ${view.comment} (project.json.${field}) and asks to keep the ${output}, relay their exact reply to close it. For --reason, write a brief explanation of ${reason}, based on that reply. Put the exact reply in the --owner-chat file.`,
  };
  if (optionSet) {
    if (optionSet.relay) {
      const { questionId, path, sha256 } = optionSet.relay;
      const answer = `rig-create interview-answer ${quote(questionId)} ${quote(dir)} --set ${quote(path)} --sha256 ${quote(sha256)} --pick ${quote(`${questionId}=other`)} --other ${quote(`${questionId}=<words file>`)} --by '<owner>' --owner-chat '<words file>' --said-at '<ISO>' --relayed-by '<operator>'`;
      return [{ ...keep, act: `${keep.act} ${COMMENT_OTHER_GUIDANCE}. Use the same file of exact words for --other and --owner-chat. Then run next for this project's redraft. After the redraft, use the keep command above and explain in --reason that the owner's words went to Other.\n${answer}` }];
    }
    const followUp = optionSet.relayedOther
      ? "An Other answer is already recorded for this option set. Follow next for any remaining redraft, then use the keep command above. If that answer carried this comment, explain in --reason that the owner's words went to Other."
      : 'Use the current interview guidance in next for any change the comment requests.';
    return [{ ...keep, act: `${keep.act} ${followUp}` }];
  }
  // Candidate saw paths identify files inside the published package. Changed
  // closures require project-relative evidence from the viewed output.
  if (view.subject?.kind === 'candidate') {
    return [{
      ...keep,
      act: `${keep.act} ${COMMENT_OTHER_GUIDANCE} with rig-create interview-answer <question> … --pick '<question>=other' --other …, then run next for the redraft. Answering retires this candidate and marks this comment earlier.`,
    }];
  }

  const action = view.status === 'earlier'
    ? `Check the current output against comment ${view.comment} (project.json.${field}).`
    : `Read comment ${view.comment} and act on it (project.json.${field}).`;
  const after = "For --after, use a changed project-relative file from the comment's saw list with its current SHA-256, or a file and SHA-256 bound by a later recorded rebuild of the same output. Omit project.json and review-live.json. For a Parts mark-only comment, use the marked layer files from saw. Repeat --after for each file.";
  const physics = ' For a request to change physics motion, tune inertia, strength, damping, mass, wind, gravity or mix on the affected physics constraints in the rig config.';
  return [{
    ...move,
    command: changed,
    act: `${action} ${after}${physics}`,
  }, keep];
}
