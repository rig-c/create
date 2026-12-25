#!/usr/bin/env bun
import { CANDIDATE_HELP, candidateCommand } from './candidate-command.ts';
import { OWNER_CHAT_FLAGS, OWNER_CHAT_USAGE } from './owner-chat.ts';
import { packagesCommand } from './packages-upgrade.ts';
import { DIFF_CLASSES_HELP, diffClassesCommand } from './diff-classes.ts';
import { CHECKPOINT_EVIDENCE_HELP, checkpointEvidenceCommand, checkpointTableCommand } from './checkpoint-evidence-writer.ts';
import { INTAKE_HELP, intakeCommand, intakeReportCommand } from './intake.ts';
import { DIRECTION_HELP, directionCommand } from './direction-writers.ts';
import { SCENE_HELP, sceneCommand } from './scene-writers.ts';
import { join } from 'node:path';
import { commandExitCode } from './git-spawn.ts';
import { runningCreateVersion } from './pins.ts';

import { CHOICE_HELP, interviewOptionsCommand, interviewAnswerCommand, interviewDecisionCommand } from './choice-writers.ts';
import { CORRECTION_HELP, correctionCommand } from './correction-writers.ts';
import { LEDGER_HELP, ledgerCommand } from './fix-ledger.ts';
import { RESTART_HELP, restartCommand } from './restart.ts';
import { STRUCTURE_SNAPSHOT_HELP, structureSnapshotCommand } from './structure-snapshot.ts';
import { collectionInitCommand } from './collection.ts';
import { COLLECTION_BINDING_HELP, collectionBindingCommand } from './collection-binding.ts';
import { describeInit, initProject } from './init.ts';
import { INTERVIEW_HELP, interviewCommand, type CommandResult } from './interview.ts';
import { COLLECTION_HELP, collectionCommand } from './pins-check.ts';
import { Refusal, formatRefusal, refuse, USAGE_EXIT } from './refusal.ts';
import { refuseNumberedWriter, type NumberedWriterRetirement } from './numbered-retirement.ts';
import { PROGRESS_HELP, advanceCommand, stepStatusCommand } from './progress-writers.ts';
import { PAUSE_HELP, pauseCommand, resumeCommand } from './pause.ts';
import { AMEND_HELP, amendCommand } from './amend-writer.ts';
import { SIGNOFF_HELP, signoffCommand } from './signoff.ts';
import { COMMENT_HELP, commentCommand } from './comment-act.ts';
import { FEEDBACK_HELP, feedbackCommand } from './feedback-writers.ts';
import { PLAN_HELP, planCommand } from './plan-writers.ts';
import { HANDOFF_HELP, handoffCommand } from './review.ts';
import { RECORD_HELP, recordCommand } from './record.ts';
import { DERIVED_HELP, derivedCommand } from './prepared-inputs.ts';
import { SPLIT_CAPTIONS_HELP, splitCaptionsCommand } from './split-captions.ts';
import { jobRuntimeCommand, takePendingNotices, takePublishedLines } from './job-writer.ts';
import { NEXT_HELP, nextCommand } from './next.ts';
import { historyCommand } from './history.ts';
import { parseOwnerLanguage } from './owner-language.ts';
import { ownerLanguageCommand } from './owner-language-writer.ts';

// Input registration is kept in its own CLI block.
import { INPUT_HELP, inputCommand } from './inputs.ts';

const INPUT_CLI = `  rig-create input add <path> [<dir>] --origin <words>
                                                    register immutable raw source bytes
`;

export const BOUND_WRITE_HELP = 'Keep the job host up across bound writes; if it stopped, run job open again, then job reconcile.';

const JOB_USAGE = `  rig-create job open [<dir>] --reviewer <id> --role owner|delegate [--draft <id> | --rig <n> | --current parts|rig|direction | --questions | --question <question>...]
  rig-create job acts [<dir>] [--json [--omit-images]] [--wait [--timeout-ms N]]
                                              list finalized acts and their ingest commands
                                              wait 1–600000 ms (default 600000), timeout exit 3
  rig-create job reconcile [<dir>]
  rig-create job withdraw-act <actId> [<dir>] ${OWNER_CHAT_USAGE}
  rig-create job close [<dir>] [--retire-refused]
  rig-create job close [<dir>] --discard-acts <reason> --by agent
  rig-create job close [<dir>] --discard-acts --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>`;
const INIT_PROJECT_USAGE = `  rig-create init <dir> [--no-install]              create a project folder, its repository and pinned packages`;
const OWNER_LANGUAGE_USAGE = `  rig-create owner-language set <tag> [<dir>]       declare the owner's language before live publication`;
const INIT_PAINTING_USAGE = `  rig-create init <dir> --painting <file> --origin <words> [--projects-root <dir>] [--same-artwork-reason <file>]
                                                    also register the painting; refuse a second project for one artwork`;
const INIT_COLLECTION_USAGE = `  rig-create init --collection <dir> [--no-install] create a collection folder, its repository and pinned packages
  rig-create init --member <collection dir> <name> [--owner-language <tag>]
                                                    create members/<name>/ in a collection, inheriting its answers`;
const HISTORY_USAGE = `  rig-create history [<project dir>] [--json]       list Create's step-data commits and their back commands
  rig-create history baseline [<project dir>] --by <operator> [--json]
                                                    commit pending shared record files with unverified attribution`;
const PACKAGES_USAGE = `  rig-create packages upgrade [<dir>] --by <operator> [--json]
                                                    update release pins with checked history
  rig-create packages upgrade [<dir>] --rehearsal [--by <operator>] [--json]
                                                    check what an upgrade would change without modifying the project`;
const JOB_OPTIONS = `job open:
  --rig <n>      selects a registered rig OR post version; the flag name is shared
  ${BOUND_WRITE_HELP}
  --current <parts|rig|direction>
                 publishes current.<output> in review-live.json for looking and commenting

job acts:
  --json           include the original inline PNG bodies
  --omit-images    omit inline PNG bodies from --json output and retain crop metadata
  --include-images accepted for compatibility with --json

job reconcile:
  ${BOUND_WRITE_HELP}`;
const INIT_OPTIONS = `init:
  <dir>          an empty or missing folder; a non-empty one is refused
  --no-install   do not run bun install (offline, tests); run it yourself afterwards
  --owner-language <tag>
                 record the owner's declared language (e.g. ko or en-US)
  --painting <file> --origin <words>
                 copy the painting into inputs/, register it and declare project.painting; refused (INIT_ARTWORK_EXISTS) when a
                 project directly under --projects-root (default: the parent folder) binds the same sha256.
                 Continue there as a new version; restart keeps its correction ledger.
                 A new project is for different artwork or a different rig kind only.
  --same-artwork-reason <file>
                 record why this artwork needs a second project (a different rig kind)`;

const INIT_HELP = `${INIT_PROJECT_USAGE}
${INIT_PAINTING_USAGE}
${INIT_COLLECTION_USAGE}

${INIT_OPTIONS}`;

const JOB_HELP = `${JOB_USAGE}

${JOB_OPTIONS}`;

const HELP = `rig-create — create and run a rig project

Usage:
${CANDIDATE_HELP}
${JOB_USAGE}
${INPUT_CLI}${INIT_PROJECT_USAGE}
${OWNER_LANGUAGE_USAGE}
${INIT_PAINTING_USAGE}
  rig-create restart [<dir>] --by <human> --owner-chat <file> --said-at <ISO> --relayed-by <operator>
                                                    restart the record at v1, keeping inputs and the fix ledger
  rig-create ledger add|retire <id> [<dir>] --by <who> …
                                                    record or retire an owner fix every version inherits
${INIT_COLLECTION_USAGE}
  rig-create collection answer|pin|--check [<dir>]         pin member builds; refuse stale pins
  rig-create collection-binding [<member dir>] [--out <path>]
                                                    write and bind the member's collection interview snapshot
  rig-create scene write --background <path> --citations-file <file> [<dir>]
  rig-create scene write --compose-scene <Parts scene file> [<dir>]
                                                    bind the current rig and motion in specs/direction/scene.json
  rig-create scene write --from-composition [--canvas-clip] [<dir>]
                                                    seal the scene and direction from the relayed composition pick
  rig-create scene stage-compose --compose-scene <Parts scene file> [<dir>]
                                                    stage the recorded Parts and rig inputs for compose
  rig-create direction write [<dir>] --file <retained intent JSON>
                                                    write specs/direction/direction.json
  rig-create derived add [<dir>] --source <file> --file <file> --operation <text>
                                                    record external preparation and both file hashes
  rig-create interview --check [<project dir>] [--json]
                                                    refuse by name every hole the interview and plan still have
  rig-create next [<project dir>] [--json]          derive the next moves and whose they are from project.json
${HISTORY_USAGE}
  rig-create handoff [<project dir>] [--rig <n>] [--json]
                                                    name the accepted rig version post work runs on, or refuse
  rig-create diff-classes [<dir>] --diff-report <path> [--triage-file <file> | --component '<id>=<status>:<why>'] [--by agent]
                                                    read measured component classes or record agent classification
  rig-create comment --from-review <actId> [<dir>] [--config <path>] [--json]
                                                    record a Review comment-only act in comments[]; it pins nothing
  rig-create comment --close <index> [<dir>] --act-sha256 <sha256> --after <path>=<sha256>...
                                                    record a comment closure with the changed file hashes
  rig-create feedback withdraw <N>:<K> [<dir>] ${OWNER_CHAT_USAGE}
                                                    relay the owner's withdrawal of an open direction verdict
  rig-create signoff <stage> --by <who> [--steps <id,id,...>] [--verbatim-file <file>] [<project dir>]
                                                    record a signature without moving the stage
  rig-create signoff parts-review [<dir>] ${OWNER_CHAT_USAGE} [--structure-file <path>]
                                                    approve current.parts with a retained structure snapshot
  rig-create plan propose <step> --file <plan.md> --by <drafter> [<project dir>]
                                                    propose one plan for a whole step; feedback attaches with plan feedback
  rig-create plan add|revise|remove|replace <id> --by <drafter> [<project dir>]
                                                    draft steps and retain replaced definitions
  rig-create advance <stage> [<project dir>]
                                                    record an advance to parts, rigging, motion, direction or accepted
                                                    no sign-off is required
  rig-create step-status <step> <status> --by <who> [<project dir>] [--note-file <path>]
                                                    record an audited forward step status
  rig-create pause --by <who> [--verbatim-file <file>] [<project dir>]
                                                    pause work and record the stage it left
  rig-create resume <stage> --by <who> [--verbatim-file <file>] [<project dir>]
                                                    return a paused project to the stage it was paused from
  rig-create amend <stage> --kind <kind> --target <id> --change <file> --by <who> [<project dir>]
                                                    record a forward amendment and name lapsed approvals
  rig-create structure-snapshot [<dir>] [--draft <id>] [--out <path>]
                                                    snapshot current.parts, or prepare the named draft's snapshot before the verdict
  rig-create record parts [<dir>] --from <producer out> --config <rig config> [--ledger-report <file>]
                                                    record the current parts output and rename it into outputs/parts/
                                                    --ledger-report binds the project's producer fix-ledger check report for this build
  rig-create record parts [<dir>] --from <producer out> --replacement-record <receipt> [--ledger-report <file>]
                                                    record a checked Parts set derived from the recorded parts
  rig-create record rig [<dir>] --from <producer out> --config <rig config>
                                                    record the current rig output and rename it into outputs/rig/
  rig-create record motion [<dir>] --from <render out>
                                                    record the current motion output and rename it into outputs/motion/
  rig-create record direction [<dir>] --from <compose out> --direction specs/direction/direction.json
                                                    record the green compose output and rename it into outputs/direction/
  rig-create split-captions [<project dir|project.json>] [--config <file>]
                                                    generate caption data from the config and split.parts
${PACKAGES_USAGE}
  rig-create --help                                 show this help
  rig-create --version                              show the version

${JOB_OPTIONS}

bound writers:
  ${BOUND_WRITE_HELP}
  A stopped host leaves a committed publication pending: the writer exits 0 with WARN JOB_PUBLISH_PENDING on stderr, and later bound writes refuse until job reconcile runs against the live host.

${INIT_OPTIONS}

${RESTART_HELP}

${LEDGER_HELP}

${INPUT_HELP}

${INTERVIEW_HELP}

${NEXT_HELP}

${CHOICE_HELP}

${INTAKE_HELP}

${HANDOFF_HELP}
${COLLECTION_HELP}

${COLLECTION_BINDING_HELP}

${SIGNOFF_HELP}

${COMMENT_HELP}

${FEEDBACK_HELP}

${DIFF_CLASSES_HELP}

${PLAN_HELP}

${CHECKPOINT_EVIDENCE_HELP}

${PROGRESS_HELP}

${PAUSE_HELP}

${AMEND_HELP}

${STRUCTURE_SNAPSHOT_HELP}

${CORRECTION_HELP}

${SCENE_HELP}

${DIRECTION_HELP}

${DERIVED_HELP}

${RECORD_HELP}

${SPLIT_CAPTIONS_HELP}
`;

/**
 * A command prints what it returns; a string exits 0, a CommandResult chooses its exit code (a report with refusals exits 1).
 * `now` is the instant the command runs at, which every written date and every "not in the future" check uses.
 */
type Command = (args: string[], now: number) => string | number | CommandResult;

function initCommand(args: string[], now: number): string | CommandResult {
  if (args.includes('--collection') || args.includes('--member')) {
    const made = collectionInitCommand(args, now);
    if (made.installError !== null) {
      process.stdout.write(`${made.stdout}\n`);
      refuse('INIT_INSTALL_FAILED', `bun install failed in ${made.dir}; the collection and its first commit are in place. Run bun install there, then commit bun.lock.\n${made.installError}`);
    }
    return made.stdout;
  }
  let install = true;
  let ownerLanguage: string | undefined;
  const positional: string[] = [];
  const artwork: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--no-install') install = false;
    else if (arg === '--owner-language') {
      if (ownerLanguage !== undefined) refuse('OWNER_LANGUAGE_USAGE', 'project.json.owner.language: pass --owner-language once', USAGE_EXIT);
      ownerLanguage = parseOwnerLanguage(args[++i]);
    }
    else if (['--painting', '--origin', '--projects-root', '--same-artwork-reason'].includes(arg)) {
      const value = args[++i];
      if (value === undefined || value.startsWith('--') || value.trim() === '' || artwork[arg] !== undefined) refuse('INIT_ARTWORK_USAGE', `init: ${arg} needs one value`, USAGE_EXIT);
      artwork[arg] = value;
    } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `init does not take ${arg}`, USAGE_EXIT);
    else positional.push(arg);
  }
  if (Object.keys(artwork).length > 0 && (artwork['--painting'] === undefined || artwork['--origin'] === undefined)) {
    refuse('INIT_ARTWORK_USAGE', 'init: --origin, --projects-root and --same-artwork-reason go with --painting <file> --origin <words>', USAGE_EXIT);
  }
  if (positional.length === 0) refuse('INIT_DIR_MISSING', 'init needs a folder: rig-create init <dir>', USAGE_EXIT);
  if (positional.length > 1) {
    refuse('INIT_TOO_MANY_ARGUMENTS', `init takes one folder, got ${positional.join(' ')}`, USAGE_EXIT);
  }
  const painting = artwork['--painting'] === undefined ? undefined : {
    file: artwork['--painting'], origin: artwork['--origin']!, projectsRoot: artwork['--projects-root'], sameArtworkReason: artwork['--same-artwork-reason'],
  };
  const result = initProject(positional[0] as string, { install, now,
    ...(ownerLanguage === undefined ? {} : { ownerLanguage }), ...(painting === undefined ? {} : { painting }) });
  const stdout = describeInit(result);
  if (result.installError !== null) {
    process.stdout.write(`${stdout}\n`);
    if (result.paintingWarning) process.stderr.write(`${result.paintingWarning}\n`);
    refuse(
      'INIT_INSTALL_FAILED',
      `bun install failed in ${result.dir}; the project and its first commit are in place. Run bun install there, then commit bun.lock.\n${result.installError}`,
    );
  }
  return result.paintingWarning ? { stdout, stderr: result.paintingWarning, exit: 0 } : stdout;
}

/** Subcommands by name. */
const COMMANDS: Record<string, { run: Command; help: string }> = {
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

/** Retired numbered subcommands and their current-path replacements, checked before UNKNOWN_COMMAND. */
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

/**
 * Run one command at `now` (ms since the epoch). The process entry below is the
 * only place create reads the wall clock; tests and scripts pass a fixed instant
 * (docs/CLOCK.md "The clock").
 */
export function main(argv: string[], now: number): number {
  const [first, ...rest] = argv;
  try {
    const command = first !== undefined && Object.hasOwn(COMMANDS, first) ? COMMANDS[first] : undefined;
    const help = first === 'job' ? JOB_HELP : command?.help;
    if (help !== undefined && (rest.includes('--help') || rest.includes('-h'))) {
      process.stdout.write(`${help}\n`);
      return 0;
    }
    if (first === 'job') {
      const [action, ...args] = rest;
      if (!JOB_SUBCOMMANDS.includes(action as typeof JOB_SUBCOMMANDS[number])) refuse('JOB_BINDING_INVALID', 'project.json: use job open|acts|reconcile|withdraw-act|close', USAGE_EXIT);
      const positional: string[] = [];
      const options: Record<string, string> = {};
      const questions: string[] = [];
      for (let index = 0; index < args.length; index++) {
        const arg = args[index]!;
        if (action === 'open' && arg === '--question') {
          const value = args[++index];
          if (!value || value.startsWith('-')) refuse('JOB_BINDING_INVALID', 'project.json: job open requires a value for each --question', USAGE_EXIT);
          questions.push(value);
          options[arg] = value;
        } else if (action === 'open' && ['--reviewer', '--role', '--draft', '--rig', '--current'].includes(arg)) {
          const value = args[++index];
          if (!value || value.startsWith('-') || options[arg]) refuse('JOB_BINDING_INVALID', 'project.json: job open requires one value for each reviewer option', USAGE_EXIT);
          options[arg] = value;
        } else if (action === 'open' && (arg === '--plan' || arg.startsWith('--plan='))) {
          refuse('JOB_BINDING_INVALID', 'project.json.plan: job open --plan was removed; read the plan in project.json and share it in chat', USAGE_EXIT);
        } else if (action === 'open' && arg === '--questions' && !options[arg]) options[arg] = 'true';
        else if (action === 'close' && arg === '--retire-refused' && !options[arg]) options[arg] = 'true';
        else if ((action === 'close' || action === 'withdraw-act') && ['--by', ...OWNER_CHAT_FLAGS].includes(arg) && options[arg] === undefined) {
          const value = args[++index];
          if (!value || value.startsWith('-') || !value.trim()) refuse('JOB_BINDING_INVALID', `project.json.review_acts: ${arg} requires a value; see job ${action} help`, USAGE_EXIT);
          options[arg] = value;
        }
        else if (action === 'close' && arg === '--discard-acts' && options[arg] === undefined) {
          const next = args[index + 1];
          if (next !== undefined && !next.startsWith('-')) {
            if (!next.trim()) refuse('JOB_BINDING_INVALID', 'project.json: job close --discard-acts requires a non-empty reason', USAGE_EXIT);
            options[arg] = next;
            index++;
          } else {
            options[arg] = '';
          }
        } else if (action === 'close' && arg === '--reason' && options[arg] === undefined) {
          const value = args[++index];
          if (!value || value.startsWith('-') || !value.trim()) refuse('JOB_BINDING_INVALID', 'project.json: job close --discard-acts requires a non-empty reason', USAGE_EXIT);
          options[arg] = value;
        }
        else if (action === 'acts' && ['--json', '--omit-images', '--include-images', '--wait'].includes(arg) && !options[arg]) options[arg] = 'true';
        else if (action === 'acts' && arg === '--timeout-ms' && options[arg] === undefined) {
          const value = args[++index] ?? '';
          if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 600_000) {
            refuse('JOB_BINDING_INVALID', 'project.json: job acts --timeout-ms requires an integer from 1 to 600000', USAGE_EXIT);
          }
          options[arg] = value;
        }
        else if (arg.startsWith('-')) refuse('JOB_BINDING_INVALID', 'project.json: unsupported job option; see help', USAGE_EXIT);
        else positional.push(arg);
      }
      if (options['--timeout-ms'] !== undefined && !options['--wait']) {
        refuse('JOB_BINDING_INVALID', 'project.json: --timeout-ms requires job acts --wait', USAGE_EXIT);
      }
      if (options['--include-images'] && !options['--json']) {
        refuse('JOB_BINDING_INVALID', 'project.json: --include-images requires job acts --json', USAGE_EXIT);
      }
      if (options['--omit-images'] && !options['--json']) {
        refuse('JOB_BINDING_INVALID', 'project.json: --omit-images requires job acts --json', USAGE_EXIT);
      }
      const timeoutMs = options['--wait'] ? Number(options['--timeout-ms'] ?? '600000') : undefined;
      if (action === 'withdraw-act') {
        if (positional.length === 0 || positional.length > 2 || !positional[0]!.trim()) {
          refuse('JOB_BINDING_INVALID', 'project.json.review_acts: job withdraw-act needs <actId>, one optional project directory and --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>', USAGE_EXIT);
        }
        if (!options['--by'] || OWNER_CHAT_FLAGS.some(flag => !options[flag])) {
          refuse('OWNER_CHAT_INVALID', 'project.json.review_acts: job withdraw-act requires --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>', USAGE_EXIT);
        }
      }
      if (options['--reason'] !== undefined) {
        if (options['--discard-acts'] !== '') refuse('JOB_BINDING_INVALID', 'project.json: --reason goes with job close --discard-acts', USAGE_EXIT);
        options['--discard-acts'] = options['--reason'];
      }
      if (options['--discard-acts'] === '' && !OWNER_CHAT_FLAGS.some(flag => options[flag] !== undefined)) {
        refuse('JOB_BINDING_INVALID', 'project.json.review_acts: job close --discard-acts requires a reason or relayed owner words', USAGE_EXIT);
      }
      if (action !== 'withdraw-act' && options['--discard-acts'] === undefined && ['--by', ...OWNER_CHAT_FLAGS].some(flag => options[flag] !== undefined)) {
        refuse('JOB_BINDING_INVALID', 'project.json.review_acts: discard attribution flags require job close --discard-acts', USAGE_EXIT);
      }
      if ((action !== 'withdraw-act' && positional.length > 1) || action === 'open' && (!options['--reviewer'] || !['owner', 'delegate'].includes(options['--role'] ?? ''))) {
        refuse('JOB_BINDING_INVALID', 'project.json: job open needs --reviewer <id> --role owner|delegate and one optional directory', USAGE_EXIT);
      }
      if (['--draft', '--rig', '--current', '--question', '--questions'].filter(flag => options[flag] !== undefined).length > 1) {
        refuse('JOB_BINDING_INVALID', 'project.json: job open takes one of --draft, --rig, --current, --question or --questions; choose one recorded result', USAGE_EXIT);
      }
      if (options['--current'] !== undefined && !['parts', 'rig', 'direction'].includes(options['--current'])) {
        refuse('JOB_BINDING_INVALID', 'project.json: job open --current expects parts, rig or direction', USAGE_EXIT);
      }
      const rootArg = action === 'withdraw-act' ? (positional[1] ?? process.cwd()) : (positional[0] ?? process.cwd());
      const question = options['--questions'] ? true : questions.length > 1 ? questions : questions[0];
      const stdin = Buffer.from(JSON.stringify({ root: rootArg, actId: action === 'withdraw-act' ? positional[0] : undefined, reviewer: options['--reviewer'], role: options['--role'], draft: options['--draft'], rig: options['--rig'], current: options['--current'], question, json: options['--json'] === 'true', omitImages: options['--omit-images'] === 'true', timeoutMs, retireRefused: options['--retire-refused'] === 'true', discardActs: action === 'withdraw-act' || options['--discard-acts'] !== undefined ? options : undefined, now }));
      const runtime = join(import.meta.dir, 'job-runtime.ts');
      if (action === 'open' || timeoutMs !== undefined) {
        const child = Bun.spawn(jobRuntimeCommand(action, runtime), {
          stdin, stdout: 'inherit', stderr: 'inherit',
        });
        const forward = (signal: 'SIGINT' | 'SIGTERM') => {
          if (child.exitCode === null && child.signalCode === null) child.kill(signal);
        };
        const onSigint = () => forward('SIGINT');
        const onSigterm = () => forward('SIGTERM');
        process.on('SIGINT', onSigint);
        process.on('SIGTERM', onSigterm);
        void child.exited.then(code => {
          process.off('SIGINT', onSigint);
          process.off('SIGTERM', onSigterm);
          process.exitCode = code;
        });
        return 0;
      }
      const child = Bun.spawnSync(jobRuntimeCommand(action!, runtime), {
        stdin, stdout: 'inherit', stderr: 'inherit',
      });
      return commandExitCode(child);
    }
    if (first === undefined || first === '--help' || first === '-h' || first === 'help') {
      process.stdout.write(HELP);
      return 0;
    }
    if (first === '--version' || first === '-v') {
      process.stdout.write(`${runningCreateVersion()}\n`);
      return 0;
    }
    if (command === undefined) {
      if (Object.hasOwn(RETIRED_NUMBERED_COMMANDS, first)) {
        refuseNumberedWriter(first, RETIRED_NUMBERED_COMMANDS[first]);
      }
      refuse('UNKNOWN_COMMAND', `no command named ${first} (see rig-create --help)`, USAGE_EXIT);
    }
    takePublishedLines();
    takePendingNotices();
    const result = command.run(rest, now);
    if (typeof result === 'number') return result;
    const jobLines = takePublishedLines();
    const text = typeof result === 'string' ? result : result.stdout;
    const output = !rest.includes('--json') && jobLines.length ? `${text}\n${jobLines.join('\n')}` : text;
    if (output || first !== 'history') process.stdout.write(`${output}\n`);
    if (typeof result !== 'string' && result.stderr) process.stderr.write(`${result.stderr}\n`);
    // A committed record whose publication is pending is a success with a named WARN (create#844).
    const pending = takePendingNotices();
    if (pending.length) process.stderr.write(`${pending.join('\n')}\n`);
    return typeof result === 'string' ? 0 : result.exit;
  } catch (error) {
    const jobLines = takePublishedLines();
    const pending = takePendingNotices();
    if (error instanceof Refusal) {
      if (!rest.includes('--json') && jobLines.length) process.stdout.write(`${jobLines.join('\n')}\n`);
      if (pending.length) process.stderr.write(`${pending.join('\n')}\n`);
      process.stderr.write(`${formatRefusal(error)}\n`);
      return error.exitCode;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), Date.now());
}
