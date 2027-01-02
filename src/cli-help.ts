import { AMEND_HELP } from './amend-writer.ts';
import { CANDIDATE_HELP } from './candidate-command.ts';
import { CHECKPOINT_EVIDENCE_HELP } from './checkpoint-evidence-writer.ts';
import { CHOICE_HELP } from './choice-writers.ts';
import { COLLECTION_BINDING_HELP } from './collection-binding.ts';
import { COMMENT_HELP } from './comment-act.ts';
import { CORRECTION_HELP } from './correction-writers.ts';
import { DIFF_CLASSES_HELP } from './diff-classes.ts';
import { DIRECTION_HELP } from './direction-writers.ts';
import { FEEDBACK_HELP } from './feedback-writers.ts';
import { LEDGER_HELP } from './fix-ledger.ts';
import { INTAKE_HELP } from './intake.ts';
import { INTERVIEW_HELP } from './interview.ts';
import { NEXT_HELP } from './next.ts';
import { OWNER_CHAT_USAGE } from './owner-chat.ts';
import { PAUSE_HELP } from './pause.ts';
import { COLLECTION_HELP } from './pins-check.ts';
import { PLAN_HELP } from './plan-writers.ts';
import { DERIVED_HELP } from './prepared-inputs.ts';
import { PROGRESS_HELP } from './progress-writers.ts';
import { RECORD_HELP } from './record.ts';
import { RESTART_HELP } from './restart.ts';
import { HANDOFF_HELP } from './review-handoff.ts';
import { SCENE_HELP } from './scene-writers.ts';
import { SIGNOFF_HELP } from './signoff.ts';
import { SPLIT_CAPTIONS_HELP } from './split-captions.ts';
import { STRUCTURE_SNAPSHOT_HELP } from './structure-snapshot.ts';
import { INIT_COLLECTION_USAGE, INIT_OPTIONS, INIT_PAINTING_USAGE, INIT_PROJECT_USAGE } from './cli-init.ts';
import { INPUT_HELP } from './inputs.ts';

const INPUT_CLI = `  rig-create input add <path> [<dir>] --origin <words>
                                                    register immutable raw source bytes
`;

export const BOUND_WRITE_HELP = 'Keep the job host up across bound writes; if it stopped, run job open again, then job reconcile.';

export const JOB_USAGE = `  rig-create job open [<dir>] --reviewer <id> --role owner|delegate [--draft <id> | --rig <n> | --current parts|rig|direction | --questions | --question <question>...]
  rig-create job acts [<dir>] [--json [--omit-images]] [--wait [--timeout-ms N]]
                                              list finalized acts and their ingest commands
                                              wait 1–600000 ms (default 600000), timeout exit 3
  rig-create job reconcile [<dir>]
  rig-create job withdraw-act <actId> [<dir>] ${OWNER_CHAT_USAGE}
  rig-create job close [<dir>] [--retire-refused]
  rig-create job close [<dir>] --discard-acts <reason> --by agent
  rig-create job close [<dir>] --discard-acts --by <owner> --owner-chat <file> --said-at <ISO> --relayed-by <operator>`;
export const OWNER_LANGUAGE_USAGE = `  rig-create owner-language set <tag> [<dir>]       declare the owner's language before live publication`;
export const HISTORY_USAGE = `  rig-create history [<project dir>] [--json]       list Create's step-data commits and their back commands
  rig-create history baseline [<project dir>] --by <operator> [--json]
                                                    commit pending shared record files with unverified attribution`;
export const PACKAGES_USAGE = `  rig-create packages upgrade [<dir>] --by <operator> [--json]
                                                    update release pins with checked history
  rig-create packages upgrade [<dir>] --rehearsal [--by <operator>] [--json]
                                                    check what an upgrade would change without modifying the project`;
export const JOB_OPTIONS = `job open:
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

export const JOB_HELP = `${JOB_USAGE}

${JOB_OPTIONS}`;

export const HELP = `rig-create — create and run a rig project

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
