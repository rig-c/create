import { AMEND_HELP, amendCommand } from './amend-writer.ts';
import { CANDIDATE_HELP, candidateCommand } from './candidate-command.ts';
import { CHECKPOINT_EVIDENCE_HELP, checkpointEvidenceCommand, checkpointTableCommand } from './checkpoint-evidence-writer.ts';
import { CHOICE_HELP, interviewAnswerCommand, interviewDecisionCommand, interviewOptionsCommand } from './choice-writers.ts';
import { INIT_HELP, initCommand } from './cli-init.ts';
import { HISTORY_USAGE, OWNER_LANGUAGE_USAGE, PACKAGES_USAGE } from './cli-help.ts';
import { COLLECTION_BINDING_HELP, collectionBindingCommand } from './collection-binding.ts';
import { COMMENT_HELP, commentCommand } from './comment-act.ts';
import { CORRECTION_HELP, correctionCommand } from './correction-writers.ts';
import { DIFF_CLASSES_HELP, diffClassesCommand } from './diff-classes.ts';
import { DIRECTION_HELP, directionCommand } from './direction-writers.ts';
import { FEEDBACK_HELP, feedbackCommand } from './feedback-writers.ts';
import { LEDGER_HELP, ledgerCommand } from './fix-ledger.ts';
import { historyCommand } from './history.ts';
import { INPUT_HELP, inputCommand } from './inputs.ts';
import { INTAKE_HELP, intakeCommand, intakeReportCommand } from './intake.ts';
import { INTERVIEW_HELP, interviewCommand, type CommandResult } from './interview.ts';
import { NEXT_HELP, nextCommand } from './next.ts';
import type { NumberedWriterRetirement } from './numbered-retirement.ts';
import { ownerLanguageCommand } from './owner-language-writer.ts';
import { packagesCommand } from './packages-upgrade.ts';
import { PAUSE_HELP, pauseCommand, resumeCommand } from './pause.ts';
import { COLLECTION_HELP, collectionCommand } from './pins-check.ts';
import { PLAN_HELP, planCommand } from './plan-writers.ts';
import { DERIVED_HELP, derivedCommand } from './prepared-inputs.ts';
import { PROGRESS_HELP, advanceCommand, stepStatusCommand } from './progress-writers.ts';
import { RECORD_HELP, recordCommand } from './record.ts';
import { RESTART_HELP, restartCommand } from './restart.ts';
import { HANDOFF_HELP, handoffCommand } from './review-handoff.ts';
import { SCENE_HELP, sceneCommand } from './scene-writers.ts';
import { SIGNOFF_HELP, signoffCommand } from './signoff.ts';
import { SPLIT_CAPTIONS_HELP, splitCaptionsCommand } from './split-captions.ts';
import { STRUCTURE_SNAPSHOT_HELP, structureSnapshotCommand } from './structure-snapshot.ts';

/**
 * A command prints what it returns; a string exits 0, a CommandResult chooses its exit code (a report with refusals exits 1).
 * `now` is the instant the command runs at, which every written date and every "not in the future" check uses.
 */
export type Command = (args: string[], now: number) => string | number | CommandResult;

/** Subcommands by name. */
export const COMMANDS: Record<string, { run: Command; help: string }> = {
  candidate: { run: candidateCommand, help: CANDIDATE_HELP },
  packages: { run: packagesCommand, help: PACKAGES_USAGE },
  input: { run: inputCommand, help: INPUT_HELP },
  init: { run: initCommand, help: INIT_HELP },
  'owner-language': { run: ownerLanguageCommand, help: OWNER_LANGUAGE_USAGE },
  intake: { run: intakeCommand, help: INTAKE_HELP },
  'intake-report': { run: intakeReportCommand, help: INTAKE_HELP },
  interview: { run: interviewCommand, help: INTERVIEW_HELP },
  next: { run: nextCommand, help: NEXT_HELP },
  history: { run: historyCommand, help: HISTORY_USAGE },
  'interview-options': { run: interviewOptionsCommand, help: CHOICE_HELP },
  'interview-answer': { run: interviewAnswerCommand, help: CHOICE_HELP },
  'interview-decision': { run: interviewDecisionCommand, help: CHOICE_HELP },
  handoff: { run: handoffCommand, help: HANDOFF_HELP },
  record: { run: recordCommand, help: RECORD_HELP },
  collection: { run: collectionCommand, help: COLLECTION_HELP },
  'collection-binding': { run: collectionBindingCommand, help: COLLECTION_BINDING_HELP },
  signoff: { run: signoffCommand, help: SIGNOFF_HELP },
  comment: { run: commentCommand, help: COMMENT_HELP },
  feedback: { run: feedbackCommand, help: FEEDBACK_HELP },
  'diff-classes': { run: diffClassesCommand, help: DIFF_CLASSES_HELP },
  plan: { run: planCommand, help: PLAN_HELP },
  'checkpoint-evidence': { run: checkpointEvidenceCommand, help: CHECKPOINT_EVIDENCE_HELP },
  'checkpoint-table': { run: checkpointTableCommand, help: CHECKPOINT_EVIDENCE_HELP },
  pause: { run: pauseCommand, help: PAUSE_HELP },
  resume: { run: resumeCommand, help: PAUSE_HELP },
  advance: { run: advanceCommand, help: PROGRESS_HELP },
  'step-status': { run: stepStatusCommand, help: PROGRESS_HELP },
  amend: { run: amendCommand, help: AMEND_HELP },
  ledger: { run: ledgerCommand, help: LEDGER_HELP },
  restart: { run: restartCommand, help: RESTART_HELP },
  'structure-snapshot': { run: structureSnapshotCommand, help: STRUCTURE_SNAPSHOT_HELP },
  correction: { run: correctionCommand, help: CORRECTION_HELP },
  scene: { run: sceneCommand, help: SCENE_HELP },
  direction: { run: directionCommand, help: DIRECTION_HELP },
  derived: { run: derivedCommand, help: DERIVED_HELP },
  'split-captions': { run: splitCaptionsCommand, help: SPLIT_CAPTIONS_HELP },
};

export const CLI_COMMAND_NAMES = Object.freeze(Object.keys(COMMANDS));
export const JOB_SUBCOMMANDS = ['open', 'acts', 'reconcile', 'withdraw-act', 'close'] as const;

/**
 * Retired numbered subcommands and their current-path replacements, checked before UNKNOWN_COMMAND.
 * Kept mutable so retirement tests can register and remove synthetic entries.
 */
export const RETIRED_NUMBERED_COMMANDS: Record<string, string | NumberedWriterRetirement> = {
  review: 'use rig-create job open --current rig|direction to inspect in Review, rig-create comment --from-review <actId> to record comments, and rig-create record <kind> --adopt or rig-create correction --adopt to migrate existing numbered outputs',
  'parts-review': 'use rig-create record parts --from <producer out> --config <rig config> (or --adopt) and rig-create job open --current parts to inspect in Review',
  'draft-rig': {
    path: 'project.json.drafts',
    replacement: 'use rig-create record parts --from <dir> --config <file> or rig-create record rig --from <dir> --config <file>',
  },
  'review-package': {
    path: 'project.json.versions',
    replacement: 'use rig-create record rig --from <dir> --config <file>',
  },
  'rig-version': {
    path: 'project.json.versions',
    replacement: 'use rig-create record rig --from <dir> --config <file> and rig-create record motion --from <dir>',
  },
};
