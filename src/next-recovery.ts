import { pendingCandidateComments } from './candidate-command.ts';
import { BASELINE_PATHS, projectStepDirtyPaths } from './project-step-commit.ts';
import type { Finding } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import { pendingPublications } from './job-outbox.ts';
import { Refusal } from './refusal.ts';
import { withCurrentComments } from './comment-closures.ts';
import type { NextMove, NextReport } from './next-report.ts';
import type { NextProjectState } from './next-project-state.ts';

function publicationRecoveryMove(dir: string, holes: readonly Finding[]): NextMove | undefined {
  const publication = holes.find(hole => hole.code === 'JOB_PUBLISH_PENDING' || hole.code === 'JOB_PUBLICATION_STALE');
  if (!publication) return;
  try {
    if (!pendingPublications(dir).some(entry => entry.failure)) return;
  } catch {
    // Keep the check's findings if the outbox cannot be read again.
    return;
  }
  return {
    role: 'agent', field: publication.path, awaits: publication.path,
    command: `rig-create job close ${shellWord(dir)} --retire-refused`,
    act: 'To abandon the failed publications, archive their receipts. If any unfailed publications remain, reconcile them on the same job.',
  };
}

export function withProjectRecovery(state: NextProjectState, combined: NextReport): NextReport {
  const { dir, project, report, now, currentPath, openVerdicts, openComments } = state;
  const finished = combined.accepted && combined.refusals.length === 0
    && (!currentPath || (openVerdicts.size === 0 && openComments.length === 0));
  const directionComments = report.feedback.flatMap(feedback => feedback.open_direction_comment ?? []);
  let result = withCurrentComments(dir, project, {
    ...combined, accepted: finished,
    ...(directionComments.length ? { open_direction_comments: directionComments } : {}),
  }, shellWord, now, currentPath);
  const candidateComments = pendingCandidateComments(dir).flatMap((comment): NextMove[] => comment.command ? [{
    role: 'agent', field: 'comments', awaits: 'comments', command: comment.command,
    ...(comment.runnable_command === undefined ? {} : { runnable_command: comment.runnable_command }),
    act: 'Record the Review comment.',
  }] : []);
  if (candidateComments.length) result = { ...result, moves: [...result.moves, ...candidateComments] };
  const recovery = publicationRecoveryMove(dir, report.holes ?? []);
  if (recovery) {
    result = { ...result, moves: [recovery, ...result.moves], awaits: [...new Set([recovery.awaits, ...result.awaits])] };
  }
  let pendingGitPaths: string[] = [];
  try {
    pendingGitPaths = projectStepDirtyPaths(dir, BASELINE_PATHS);
  } catch (error) {
    if (!(error instanceof Refusal) || error.code !== 'PROJECT_COMMIT_FAILED') throw error;
    const warning = { code: error.code, path: 'project.json', message: error.message };
    result = { ...result, warnings: [...(result.warnings ?? []), warning] };
  }
  if (pendingGitPaths.length > 0) {
    const field = 'git.baseline';
    const move: NextMove = {
      role: 'agent', field, awaits: field,
      command: `rig-create history baseline ${shellWord(dir)} --by '<operator>'`,
      act: `Review pending edits to ${pendingGitPaths.join(', ')} before committing them as a baseline with unverified attribution.`,
    };
    result = { ...result, moves: [move, ...result.moves], awaits: [field, ...result.awaits] };
  }
  return result;
}
